# OKX Funding Radar

OKX 永续合约资金费率与持仓量扫描工具，可通过 MCP 协议接入 AI Agent。

## 它解决什么问题

OKX 有 545 个 USDT 本位永续合约。资金费率是永续多空的持仓成本：

- 极端正值 → 多头拥挤，多头持续付钱给空头
- 极端负值 → 空头拥挤，存在挤空风险

没人会手算 545 个合约。本工具数十秒扫完全市场，并且只挑出**真正可交易**的信号。

## 关键判据：极端费率必须叠加持仓量

| 合约 | 当期费率 | 年化 | 持仓量 | 可用性 |
|---|---|---|---|---|
| LA-USDT-SWAP | -0.8776% | -961% | $0.6M | 能看不能用（流动性太差）|
| STRN-USDT-SWAP | -0.6332% | -693% | $1.1M | 同上 |
| PEPE-USDT-SWAP | -0.0534% | -58% | $30M | 真实可交易信号 |

筛选公式：

```
Math.abs(rate) > 0.0005  &&  oiUsd > 20e6
```

前两行是典型的误判陷阱：年化 -961% 看起来惊人，但 $0.6M 的持仓量根本吃不下仓位。

## 输出内容

- 资金费率最高 Top N（多头拥挤）
- 资金费率最低 Top N（空头拥挤，挤空风险）
- 极端信号（费率与持仓量双条件同时满足）
- 全市场平均费率与情绪判断

## 数据来源

OKX 公开 REST API，无需 API Key：

- `GET /api/v5/public/instruments?instType=SWAP`
- `GET /api/v5/public/funding-rate?instId=<id>`
- `GET /api/v5/public/open-interest?instType=SWAP&instId=<id>`

## MCP 接入

基于 `@okx_ai/okx-trade-mcp`，可暴露为 MCP 工具供 AI Agent 直接调用。

## 免责声明

本工具仅提供公开市场数据整理，不构成投资建议。
