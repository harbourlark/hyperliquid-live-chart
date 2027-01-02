# Changelog

## Unreleased

- Added VWAP charts at `/vwap`, `/api/vwap` with JSON and CSV output, and the `hyperliquid-live-chart/vwap` library entry point. Displays daily, weekly, monthly, anchored and rolling VWAP with bands and crossovers for up to five markets.

- Added a perpetual market heatmap at `/heatmap`, `/api/heatmap` with JSON and CSV output, and the `hyperliquid-live-chart/heatmap` library entry point. Supports the default DEX and HIP-3 DEXs.

- Added a read-only public account chart at `/account`, `/api/account` with JSON and CSV output, and the `hyperliquid-live-chart/account` library entry point. Shows fills, positions, spot balances, open orders and funding for perpetual, HIP-3 and spot markets.

- Added a multi-market comparison page at `/compare`, `/api/compare` with JSON and CSV output, and the `hyperliquid-live-chart/compare` library entry point.


- Added a Funding panel and `/api/funding` for paginated historical funding on perpetual and HIP-3 markets, with daily UTC totals and CSV exports.

- Added live public trades to the chart UI, with value filtering, buy/sell summaries and duplicate removal after reconnects.
- Added optional EMA, Bollinger Bands, VWAP and RSI indicators, shareable through the `indicators` page URL parameter.
- Added `/api/indicators`, `/api/trades`, optional `trades=1` SSE events, and CSV exports through the UI and HTTP API.
- Exported indicator, trade and CSV helpers from the package root and `hyperliquid-live-chart/indicators`.

- Coin names are resolved through the SDK `nameToCoin()`, so lower-case tickers, `kPEPE`, spot pairs (`PURR/USDC`, `HYPE/USDC`, `@107`) and HIP-3 coins (`xyz:TSLA`) load candles, order books and live streams. Responses add `requestedCoin` and `kind`.
- Unknown coins and unsupported intervals return HTTP 400 with a clear message instead of HTTP 500 with SDK-internal text or a silent fallback to `1m`.
- Spot `activeSpotAssetCtx` updates are forwarded as `ctx` events; HIP-3 funding analytics read the HIP-3 DEX.
- Upstream WebSocket reconnects emit a `reconnected` SSE event and the page reloads recent candles; stale candle updates are ignored and duplicate candle times merged.
- UI: coin input for any market, spot and HIP-3 entries, all 14 intervals, `?coin=&interval=` page links, and an error banner.
- README and llms.txt: quick start links, configuration and URL parameters, coin name notes, supported intervals, live updates and reconnects, deployment notes, troubleshooting and FAQ.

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
