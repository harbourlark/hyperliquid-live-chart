# hyperliquid-live-chart

[![npm version](https://img.shields.io/npm/v/hyperliquid-live-chart.svg)](https://www.npmjs.com/package/hyperliquid-live-chart)
[![CI](https://github.com/harbourlark/hyperliquid-live-chart/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/hyperliquid-live-chart/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

A real-time Hyperliquid perpetuals candlestick chart, L2 order book ladder, and market-data analytics library built in TypeScript with [TradingView Lightweight Charts v5](https://github.com/tradingview/lightweight-charts) and [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api).

No API keys, no frontend bundler, and no hardcoded exchange URLs. The Node.js server loads historical OHLCV bars, L2 depth, and funding contexts via `RestClient` and streams live `candle`, `l2Book`, and `activeAssetCtx` updates over `WebsocketClient` into the browser via Server-Sent Events (SSE).

## Architecture

```text
Hyperliquid Mainnet / Testnet
  |-- REST: RestClient.getCandles(), getOrderBook(), getPerpAssetContexts()
  |-- WS:   WebsocketClient.subscribe() (candle, l2Book, activeAssetCtx)
        |
        v
Node.js HTTP + SSE Server (src/server.ts) + Analytics (src/analytics.ts)
  |-- GET /                 Single-page Lightweight Charts v5 + L2 book UI
  |-- GET /api/candles      Historical OHLCV bars formatted for Lightweight Charts
  |-- GET /api/analytics    OHLCV summary, cumulative VWAP points, L2 imbalance, annualised funding
  |-- GET /api/stream       Server-Sent Events (ready, candle, l2Book, ctx, error)
  |-- GET /api/health       JSON health probe
        |
        v
Browser (public/index.html, zero build step)
  |-- CandlestickSeries + HistogramSeries volume overlay
  |-- 10-level L2 bid/ask ladder with live spread in bps
  |-- Mark price, 1h funding rate, open interest, and 24h notional volume header
```

## Features

- Live candlestick chart + volume histogram powered by Lightweight Charts v5
- Real-time 10-level L2 order book ladder with top-of-book spread in bps
- Live mark price, 1h funding rate, open interest, and 24h notional volume header
- Pure zero-network analytics subpath (`hyperliquid-live-chart/analytics`) for L2 order book imbalance, OHLCV summaries, Lightweight Charts `LineSeries` VWAP overlays, and annualised funding rates
- Embeddable `createLiveChartServer()` factory for custom Node.js apps
- Switch coins (`BTC`, `ETH`, `SOL`, `HYPE`, `ARB`, `DOGE`, or any valid Hyperliquid perpetual symbol) and intervals (`1m` to `1M`) on the fly
- Optional `--testnet` mode for Hyperliquid testnet
- Zero API keys required and zero hardcoded exchange endpoints (transport and base URLs are managed by `@siebly/hyperliquid-api`)

## Quick start

Requires Node.js 20+.

### Run directly with npx

```bash
npx hyperliquid-live-chart
```

### Install globally or as a dependency

```bash
npm install hyperliquid-live-chart
npx hyperliquid-live-chart
```

### Run from source

```bash
git clone https://github.com/harbourlark/hyperliquid-live-chart.git
cd hyperliquid-live-chart
npm install
npm run build
npm start
```

Open `http://127.0.0.1:3080` in your browser.

## Configuration

| CLI flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--port <n>` / `--port=<n>` | `PORT` | `3080` | HTTP port to bind (`0..65535`) |
| `--host <ip>` / `--host=<ip>` | `HOST` | `127.0.0.1` | Interface address to bind |
| `--testnet` | `HYPERLIQUID_TESTNET=true` | `false` | Connect to Hyperliquid testnet |
| `-v`, `--version` | | | Print package version and exit |
| `-h`, `--help` | | | Print usage help and exit |

Examples:

```bash
node dist/server.js --port=4000 --host=127.0.0.1
node dist/server.js --testnet
PORT=8080 HOST=0.0.0.0 hyperliquid-live-chart
```

## Programmatic analytics (`hyperliquid-live-chart/analytics`)

Import the pure zero-network analytics helpers directly to compute Lightweight Charts overlays, order book imbalance, and annualised funding rates without starting the HTTP server:

```ts
import {
  computeOrderBookImbalance,
  computeVwapSeries,
  summariseCandles,
  computeFundingAnnualised,
} from 'hyperliquid-live-chart/analytics';

const vwapPoints = computeVwapSeries(candles);
// Pass vwapPoints directly to Lightweight Charts:
// vwapLineSeries.setData(vwapPoints);

const summary = summariseCandles(candles);
const bookStats = computeOrderBookImbalance(bids, asks, 10);
const funding = computeFundingAnnualised('0.0000125', '100000', '250');
```

## HTTP & SSE API reference

### `GET /`

Serves the single-page Lightweight Charts v5 + 10-level L2 order book UI (`public/index.html`).

### `GET /api/health`

Returns server status and active network:

```json
{ "ok": true, "testnet": false }
```

### `GET /api/candles`

Returns historical OHLCV candles sorted ascending by Unix timestamp (seconds), ready for Lightweight Charts `setData()`.

| Query param | Default | Allowed values |
| --- | --- | --- |
| `coin` | `BTC` | Any Hyperliquid perpetual symbol (e.g. `BTC`, `ETH`, `SOL`, `HYPE`) |
| `interval` | `1m` | `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `8h`, `12h`, `1d`, `3d`, `1w`, `1M` |
| `bars` | `200` | Integer clamped to `10..500` |

Example:

```bash
curl -s "http://127.0.0.1:3080/api/candles?coin=ETH&interval=5m&bars=50"
```

### `GET /api/analytics`

Returns an OHLCV summary, cumulative VWAP points (`{ time, value }[]`), L2 order book spread/imbalance stats, and annualised hourly funding rate for `coin`.

| Query param | Default | Allowed values |
| --- | --- | --- |
| `coin` | `BTC` | Any Hyperliquid perpetual symbol |
| `interval` | `1m` | Same intervals as `/api/candles` |
| `bars` | `200` | Integer clamped to `10..500` |
| `levels` | `10` | L2 order book levels per side (`1..20`) |

Example:

```bash
curl -s "http://127.0.0.1:3080/api/analytics?coin=BTC&interval=5m&bars=100&levels=10"
```

### `GET /api/stream`

Server-Sent Events (`text/event-stream`) endpoint that opens a dedicated `WebsocketClient` subscription for `coin` and `interval` and cleans up all sockets automatically when the client disconnects.

| Event name | Payload fields |
| --- | --- |
| `ready` | `{ coin, interval, testnet }` |
| `candle` | `{ time, open, high, low, close, volume }` |
| `l2Book` | `{ coin, time, bids: [{ px, sz, n }], asks: [{ px, sz, n }] }` (top 10 levels each side) |
| `ctx` | `{ coin, markPx, oraclePx, funding, openInterest, dayNtlVlm }` |
| `error` | `{ message }` |

Example:

```bash
curl -N "http://127.0.0.1:3080/api/stream?coin=BTC&interval=1m"
```

## Testing & live smoke verification

Run the zero-network unit test suite (`node:test`):

```bash
npm test
```

Run the end-to-end live mainnet smoke script to boot the server locally and verify `/`, `/api/health`, `/api/candles`, `/api/analytics`, and live SSE events (`ready`, `l2Book`, `ctx`):

```bash
npm run smoke
```

## Security

This application is strictly read-only and connects to public Hyperliquid market-data endpoints without any credentials.

If you fork or extend this project to submit signed orders:

- Use a dedicated Hyperliquid API (agent) wallet with zero withdrawal permissions and only the minimum privileges needed for trading.
- Keep private keys and API credentials out of source control and browser code (sign only on the server).
- When integrating centralised exchange API keys alongside Hyperliquid, always enforce strict IP whitelists and minimum-privilege permissions on every key.

See [`SECURITY.md`](./SECURITY.md) for vulnerability reporting.

## Troubleshooting

- **`EADDRINUSE` on startup**: Another process is using port 3080. Start with `--port=4000` or set `PORT=4000`.
- **Blank chart behind a strict proxy/firewall**: Ensure outbound HTTPS and WSS connections are permitted from the Node.js host, and that your reverse proxy disables response buffering (`X-Accel-Buffering: no`) for `/api/stream`.
- **No data for a symbol**: Confirm the symbol exists on the selected network (mainnet vs `--testnet`).

## Siebly TypeScript SDK ecosystem

Built with [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) ([Hyperliquid docs](https://docs.siebly.com/hyperliquid/)). All 10 active Siebly crypto exchange SDKs share consistent TypeScript conventions across [siebly.io](https://siebly.io), [siebly.com](https://siebly.com), and [docs.siebly.com](https://docs.siebly.com/):

| Exchange | npm package | GitHub | Docs |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) | [docs.siebly.com/hyperliquid/](https://docs.siebly.com/hyperliquid/) |
| Binance | `binance` | [sieblyio/binance](https://github.com/sieblyio/binance) | [docs.siebly.com/binance/](https://docs.siebly.com/binance/) |
| Bybit | `bybit-api` | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) | [docs.siebly.com/bybit/](https://docs.siebly.com/bybit/) |
| OKX | `okx-api` | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) | [docs.siebly.com/okx/](https://docs.siebly.com/okx/) |
| Bitget | `bitget-api` | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) | [docs.siebly.com/bitget/](https://docs.siebly.com/bitget/) |
| KuCoin | `kucoin-api` | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) | [docs.siebly.com/kucoin/](https://docs.siebly.com/kucoin/) |
| Gate.io | `gateio-api` | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) | [docs.siebly.com/gateio/](https://docs.siebly.com/gateio/) |
| Coinbase | `coinbase-api` | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) | [docs.siebly.com/coinbase/](https://docs.siebly.com/coinbase/) |
| Kraken | `@siebly/kraken-api` | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) | [docs.siebly.com/kraken/](https://docs.siebly.com/kraken/) |
| HTX | `@siebly/htx-api` | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) | [docs.siebly.com/htx/](https://docs.siebly.com/htx/) |

## License

MIT
