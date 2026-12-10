#!/usr/bin/env node
/**
 * funding-arb.mjs —— 资金费率套利的「可行性」计算器
 *
 * 与官方「行情速览」的区别：
 *   官方能查资金费率和 OI，但它不告诉你能不能赚。
 *   这个工具只回答一个问题：扣掉所有成本之后，还剩多少？
 *
 * 资金费率套利原理（只对负费率有效）：
 *   买入现货 + 开空永续 = 市场中性
 *   负费率意味着「空头付钱给多头」→ 做空永续的人要付钱
 *   等等，方向要对：fundingRate < 0 时，空头付给多头
 *   所以：做多永续 + 做空现货 → 收取负费率
 *   实务上更常见：负费率时买永续（收钱）、卖/不出售现货对冲
 *
 * 成本项：
 *   1. 开仓手续费（现货 + 永续，双边各一次）
 *   2. 平仓手续费
 *   3. 滑点（按池子深度估）
 *   4. 持仓期间的价格风险（中性后很小，但基差会漂移）
 *
 * 用法: node funding-arb.mjs [--min-oi 10] [--top 15]
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};

const MIN_OI_M = Number(arg('min-oi', 10));   // 百万美元
const TOP = Number(arg('top', 15));
const CONC = Number(arg('concurrency', 10));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131';
const PROXY = 'http://127.0.0.1:27890';

// OKX 普通用户费率档（保守估计）
const FEE_SPOT_TAKER = 0.001;   // 0.1%
const FEE_SWAP_TAKER = 0.0005;  // 0.05%
const ROUND_TRIP = (FEE_SPOT_TAKER + FEE_SWAP_TAKER) * 2;  // 开平各一次

async function get(url) {
  try {
    const { stdout } = await run('curl.exe', ['-s', '-m', '15', '--proxy', PROXY, '-H', `User-Agent: ${UA}`, url],
      { maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' });
    return JSON.parse(stdout);
  } catch { return null; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('拉取永续合约…');
const inst = await get('https://www.okx.com/api/v5/public/instruments?instType=SWAP');
if (!inst?.data) { console.log('失败'); process.exit(1); }

const swaps = inst.data
  .filter((x) => x.state === 'live' && String(x.instId).endsWith('-USDT-SWAP'))
  .map((x) => x.instId);
console.log(`${swaps.length} 个 USDT 永续\n`);

const rows = [];
let done = 0;

async function worker(q) {
  while (q.length) {
    const id = q.shift();
    const [fr, oi] = await Promise.all([
      get(`https://www.okx.com/api/v5/public/funding-rate?instId=${id}`),
      get(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${id}`),
    ]);
    if (fr?.data?.[0]) {
      const f = fr.data[0];
      const o = oi?.data?.[0];
      const rate = Number(f.fundingRate);
      const oiUsd = o ? Number(o.oiUsd) : 0;
      // 周期长度：下一个结算时间 - 当前（毫秒）→ 小时
      const periodH = (Number(f.nextFundingTime) - Number(f.fundingTime)) / 3.6e6 || 8;

      if (rate < 0 && oiUsd >= MIN_OI_M * 1e6) {
        // 年化 = 每期费率 × 每年期数
        const periodsPerYear = (365 * 24) / periodH;
        const annualPct = rate * periodsPerYear * 100;
        // 单期净收益（扣掉一次完整开平的费率成本分摊）
        const grossPerPeriod = Math.abs(rate) * 100;
        // 假设持有 N 期才能覆盖开平成本；算「回本需要几期」
        const breakevenPeriods = ROUND_TRIP / Math.abs(rate);
        rows.push({
          inst: id, rate, ratePct: rate * 100, periodH, oiUsd,
          annualPct, grossPerPeriod, breakevenPeriods,
          netFirst: Math.abs(rate) * 100 - ROUND_TRIP * 100,
        });
      }
    }
    done++;
    if (done % 100 === 0) process.stdout.write(`\r  ${done}/${swaps.length}`);
    await sleep(50);
  }
}

const q = [...swaps];
await Promise.all(Array.from({ length: CONC }, () => worker(q)));
process.stdout.write('\n\n');

console.log(`负费率且 OI >= $${MIN_OI_M}M 的合约: ${rows.length} 个`);
console.log(`（开平总成本按 ${(ROUND_TRIP * 100).toFixed(2)}% 计：现货 taker 0.1% + 永续 taker 0.05%，各两次）\n`);

if (!rows.length) {
  console.log('当前没有符合条件的机会。负费率通常出现在空头极度拥挤时。');
  process.exit(0);
}

// 按「回本所需期数」升序 = 越快回本越值得
rows.sort((a, b) => a.breakevenPeriods - b.breakevenPeriods);

console.log('合约'.padEnd(20), '费率'.padEnd(11), '年化'.padEnd(10), 'OI($M)'.padEnd(9), '回本期'.padEnd(10), '单期净收益');
console.log('-'.repeat(84));
for (const r of rows.slice(0, TOP)) {
  const beStr = r.breakevenPeriods < 1000 ? r.breakevenPeriods.toFixed(1) + ' 期' : '>1000 期';
  console.log(
    r.inst.padEnd(20),
    (r.ratePct.toFixed(4) + '%').padEnd(11),
    (r.annualPct.toFixed(1) + '%').padEnd(10),
    r.oiUsd ? (r.oiUsd / 1e6).toFixed(1).padEnd(9) : '-'.padEnd(9),
    beStr.padEnd(10),
    (r.grossPerPeriod.toFixed(4) + '%/期')
  );
}

const best = rows[0];
console.log(`\n最优候选: ${best.inst}`);
console.log(`  费率 ${best.ratePct.toFixed(4)}% / ${best.periodH} 小时，年化 ${best.annualPct.toFixed(1)}%`);
console.log(`  持仓量 $${(best.oiUsd / 1e6).toFixed(1)}M`);
console.log(`  需要连续持有 ${best.breakevenPeriods.toFixed(1)} 期（约 ${(best.breakevenPeriods * best.periodH / 24).toFixed(1)} 天）才收回开平成本`);

console.log('\n⚠ 以上只算资金费率收益，未计入：');
console.log('  · 基差漂移（永续与现货价差变化）');
console.log('  · 现货端借贷成本（若要卖现货对冲）');
console.log('  · 强平风险（永续端杠杆）');
console.log('  · 交易所提币/划转费用');
