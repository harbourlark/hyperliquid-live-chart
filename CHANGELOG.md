# Changelog

## 0.2.0

- Added pure, zero-network analytics module (`src/analytics.ts`, exported from root and `hyperliquid-live-chart/analytics` subpath): `computeOrderBookImbalance`, `summariseCandles`, `computeVwapSeries` (Lightweight Charts `LineSeries` format), and `computeFundingAnnualised`.
- Added `GET /api/analytics` endpoint returning live OHLCV summary, cumulative VWAP points, L2 order book depth imbalance, and annualised Hyperliquid funding rate via `@siebly/hyperliquid-api`.
- Exported `createLiveChartServer` and server helpers from `src/index.ts` with `realpathSync` CLI entrypoint guard, `--flag=value` support, `-v/--version`, strict port validation (exit code 2), and graceful `SIGINT`/`SIGTERM` shutdown.
- Added zero-network `node:test` unit test suite (`test/analytics.test.mjs`) wired into `npm test`, `prepublishOnly`, and GitHub Actions CI (Node 20 and 22).
- Extended live mainnet smoke test (`examples/smoke-sse.mjs`) to verify `/api/analytics` alongside `/`, `/api/health`, `/api/candles`, and live SSE streaming.
- Updated `README.md` with programmatic analytics usage, `/api/analytics` docs, and the complete 10-SDK Siebly ecosystem table.

## 0.1.1

- Expanded `README.md` with architecture overview, CLI/environment configuration table, full HTTP and SSE API payload reference, security guidance, troubleshooting, and ecosystem links.
- Added runnable end-to-end live mainnet smoke test (`examples/smoke-sse.mjs`, `npm run smoke`).
- Added `SECURITY.md`, `CONTRIBUTING.md`, and `CHANGELOG.md`.

## 0.1.0

- Initial release: real-time Hyperliquid perpetuals candlestick + volume chart (TradingView Lightweight Charts v5) and 10-level L2 order book ladder powered by `@siebly/hyperliquid-api`.
