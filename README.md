# hyperliquid-live-chart

[![npm version](https://img.shields.io/npm/v/hyperliquid-live-chart.svg)](https://www.npmjs.com/package/hyperliquid-live-chart)
[![CI](https://github.com/harbourlark/hyperliquid-live-chart/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/hyperliquid-live-chart/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

A real-time Hyperliquid perpetuals candlestick and L2 order book web app built in TypeScript with [TradingView Lightweight Charts v5](https://github.com/tradingview/lightweight-charts) and [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api).

No API keys, no frontend bundler, and no hardcoded exchange URLs. The Node.js server loads historical OHLCV bars via `RestClient.getCandles` and streams live `candle`, `l2Book`, and `activeAssetCtx` updates over `WebsocketClient` into the browser via Server-Sent Events (SSE).

## Architecture

```text
Hyperliquid Mainnet / Testnet
  |-- REST: RestClient.getCandles()        (@siebly/hyperliquid-api)
  |-- WS:   WebsocketClient.subscribe()    (candle, l2Book, activeAssetCtx)
        |
        v
Node.js HTTP + SSE Server (src/server.ts)
  |-- GET /                 Single-page Lightweight Charts v5 + L2 book UI
  |-- GET /api/candles      Historical OHLCV bars formatted for Lightweight Charts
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
- Switch coins (`BTC`, `ETH`, `SOL`, `HYPE`, `ARB`, `DOGE`, or any valid Hyperliquid perpetual symbol) and intervals (`1m` to `1M`) on the fly
- Optional `--testnet` mode for Hyperliquid testnet
- Zero API keys required and zero hardcoded exchange endpoints (transport and base URLs are managed by `@siebly/hyperliquid-api`)

## Quick start

Requires Node.js 20+.

### Run directly with npx

```bash
npx hyperliquid-live-chart
```

### Install globally

```bash
npm install -g hyperliquid-live-chart
hyperliquid-live-chart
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
| `--port <n>` | `PORT` | `3080` | HTTP port to bind |
| `--host <ip>` | `HOST` | `127.0.0.1` | Interface address to bind |
| `--testnet` | `HYPERLIQUID_TESTNET=true` | `false` | Connect to Hyperliquid testnet |
| `-h`, `--help` | | | Print usage help and exit |

Examples:

```bash
node dist/server.js --port 4000 --host 127.0.0.1
node dist/server.js --testnet
PORT=8080 HOST=0.0.0.0 hyperliquid-live-chart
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

## Live smoke verification

Run the included end-to-end smoke script to boot the server locally and verify `/`, `/api/health`, `/api/candles`, and live mainnet SSE events (`ready`, `l2Book`, `ctx`):

```bash
npm run build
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

- **`EADDRINUSE` on startup**: Another process is using port 3080. Start with `--port 4000` or set `PORT=4000`.
- **Blank chart behind a strict proxy/firewall**: Ensure outbound HTTPS and WSS connections are permitted from the Node.js host, and that your reverse proxy disables response buffering (`X-Accel-Buffering: no`) for `/api/stream`.
- **No data for a symbol**: Confirm the symbol exists on the selected network (mainnet vs `--testnet`).

## Related projects & Siebly SDK ecosystem

- Hyperliquid TypeScript SDK: [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) ([Hyperliquid docs](https://docs.siebly.com/hyperliquid/), [siebly.io](https://siebly.io), [siebly.com](https://siebly.com))
- Hyperliquid MCP server: [`harbourlark/hyperliquid-api-mcp`](https://github.com/harbourlark/hyperliquid-api-mcp) (10 read-only Hyperliquid tools for Claude, Cursor, and VS Code)
- Multi-exchange MCP server: [`harbourlark/crypto-exchange-mcp-server`](https://github.com/harbourlark/crypto-exchange-mcp-server) covering all 10 active Siebly SDKs: [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api), [`binance`](https://github.com/tiagosiebler/binance), [`bybit-api`](https://github.com/tiagosiebler/bybit-api), [`okx-api`](https://github.com/tiagosiebler/okx-api), [`bitget-api`](https://github.com/tiagosiebler/bitget-api), [`kucoin-api`](https://github.com/tiagosiebler/kucoin-api), [`gateio-api`](https://github.com/tiagosiebler/gateio-api), [`coinbase-api`](https://github.com/tiagosiebler/coinbase-api), [`@siebly/kraken-api`](https://github.com/sieblyio/kraken-api), and [`@siebly/htx-api`](https://github.com/sieblyio/htx-api) ([full docs](https://docs.siebly.com/))
- Charting library: [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)

## Contributing

Contributions are welcome. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for local setup and PR guidelines.

## Licence

MIT (see [`LICENSE`](./LICENSE)).
