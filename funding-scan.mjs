#!/usr/bin/env node
/**
 * funding-scan.mjs —— 资金费率 + 持仓量扫描器（AI Builder Skill 原型）
 *
 * 逻辑：
 *  资金费率是永续合约的「多空持仓成本」。极端负值 = 空头拥挤、有被挤空风险；
 *  极端正值 = 多头拥挤、有被压回风险。叠加持仓量变化，可以区分「拥挤」和「真趋势」。
 *
 * 产品化价值：交易者每天要看 560 个合约的资金费率，没人手算。这就是需求。
 *
 * 用法: node funding-scan.mjs [--top 20] [--concurrency 8]
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};

const TOP = Number(arg('top', 20));
const CONC = Number(arg('concurrency', 8));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131';
const PROXY = 'http://127.0.0.1:27890';

async function get(url) {
  try {
    const { stdout } = await run('curl.exe', ['-s', '-m', '15', '--proxy', PROXY, '-H', `User-Agent: ${UA}`, url],
      { maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' });
    return JSON.parse(stdout);
  } catch { return null; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('拉取永续合约列表…');
const inst = await get('https://www.okx.com/api/v5/public/instruments?instType=SWAP');
if (!inst?.data) { console.log('拿不到合约列表'); process.exit(1); }

const swaps = inst.data
  .filter((x) => x.state === 'live' && String(x.instId).endsWith('-USDT-SWAP'))
  .map((x) => x.instId);
console.log(`USDT 本位永续: ${swaps.length} 个\n`);

const results = [];
let done = 0;

async function worker(queue) {
  while (queue.length) {
    const id = queue.shift();
    const [fr, oi] = await Promise.all([
      get(`https://www.okx.com/api/v5/public/funding-rate?instId=${id}`),
      get(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${id}`),
    ]);
    if (fr?.data?.[0]) {
      const f = fr.data[0];
      const o = oi?.data?.[0];
      results.push({
        inst: id,
        rate: Number(f.fundingRate),
        next: Number(f.nextFundingTime),
        oiUsd: o ? Number(o.oiUsd) : null,
      });
    }
    done++;
    if (done % 50 === 0) process.stdout.write(`\r  已扫 ${done}/${swaps.length}`);
    await sleep(60);
  }
}

const queue = [...swaps];
await Promise.all(Array.from({ length: CONC }, () => worker(queue)));
process.stdout.write('\n\n');

const pct = (x) => (x * 100).toFixed(4) + '%';
const pctAnnual = (x) => (x * 3 * 365 * 100).toFixed(1) + '%';

// 资金费率最高（多头付钱）
const high = [...results].sort((a, b) => b.rate - a.rate).slice(0, TOP);
// 资金费率最低（空头付钱）
const low = [...results].sort((a, b) => a.rate - b.rate).slice(0, TOP);

console.log(`扫描完成: ${results.length} 个合约有数据\n`);

console.log('=== 资金费率最高（多头拥挤，需付高费）===');
console.log('合约'.padEnd(22), '当期'.padEnd(11), '年化'.padEnd(12), '持仓量($)');
for (const r of high) {
  console.log(
    r.inst.padEnd(22),
    pct(r.rate).padEnd(11),
    pctAnnual(r.rate).padEnd(12),
    r.oiUsd ? '$' + (r.oiUsd / 1e6).toFixed(1) + 'M' : '-'
  );
}

console.log('\n=== 资金费率最低（空头拥挤，有挤空风险）===');
console.log('合约'.padEnd(22), '当期'.padEnd(11), '年化'.padEnd(12), '持仓量($)');
for (const r of low) {
  console.log(
    r.inst.padEnd(22),
    pct(r.rate).padEnd(11),
    pctAnnual(r.rate).padEnd(12),
    r.oiUsd ? '$' + (r.oiUsd / 1e6).toFixed(1) + 'M' : '-'
  );
}

// 异常信号：极端费率 + 大持仓
const extreme = results.filter((r) => Math.abs(r.rate) > 0.0005 && (r.oiUsd ?? 0) > 20e6);
console.log(`\n=== 极端信号：|费率|>0.05% 且 OI>$20M（${extreme.length} 个）===`);
for (const r of extreme.sort((a, b) => Math.abs(b.rate) - Math.abs(a.rate)).slice(0, 12)) {
  console.log(
    r.inst.padEnd(22),
    pct(r.rate).padEnd(11),
    r.rate < 0 ? '空头付费' : '多头付费',
    r.oiUsd ? 'OI $' + (r.oiUsd / 1e6).toFixed(0) + 'M' : ''
  );
}

const avg = results.reduce((a, r) => a + r.rate, 0) / results.length;
console.log(`\n全市场平均资金费率: ${pct(avg)}（年化 ${pctAnnual(avg)}）`);
console.log(`市场情绪: ${avg > 0.0002 ? '偏多（多头拥挤）' : avg < -0.0002 ? '偏空（空头拥挤）' : '中性'}`);
