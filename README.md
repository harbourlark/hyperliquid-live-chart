# hyperliquid-live-chart

A lightweight, real-time Hyperliquid perpetuals candlestick and L2 order book web app built in TypeScript with [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) and [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api).

No API keys, no bundler, and no hardcoded exchange URLs. The Node.js server loads historical OHLCV bars via `RestClient.getCandles` and streams live `candle`, `l2Book`, and `activeAssetCtx` updates over `WebsocketClient` into the browser via Server-Sent Events (SSE).

## Features

- Live candlestick chart + volume histogram powered by Lightweight Charts v5
- Real-time 10-level L2 order book ladder with top-of-book spread in bps
- Live mark price, 1h funding rate, open interest, and 24h notional volume header
- Switch coins (`BTC`, `ETH`, `SOL`, `HYPE`, `ARB`, `DOGE`) and intervals (`1m` to `1d`) on the fly
- Optional `--testnet` mode for Hyperliquid testnet

## Install from npm

Run it straight away with `npx`:

```bash
npx hyperliquid-live-chart
```

Or install it globally to get the `hyperliquid-live-chart` command:

```bash
npm install -g hyperliquid-live-chart
hyperliquid-live-chart
```

## Quick start

Requires Node.js 20+.

```bash
git clone https://github.com/harbourlark/hyperliquid-live-chart.git
cd hyperliquid-live-chart
npm install
npm run build
npm start
```

Open `http://127.0.0.1:3080` in your browser.

### Options

```bash
node dist/server.js --port 4000 --host 127.0.0.1
node dist/server.js --testnet
```

## Endpoints

- `GET /`: Single-page Lightweight Charts + L2 order book UI
- `GET /api/candles?coin=BTC&interval=1m&bars=240`: Historical OHLCV candles formatted for Lightweight Charts
- `GET /api/stream?coin=BTC&interval=1m`: SSE stream emitting `candle`, `l2Book`, and `ctx` events
- `GET /api/health`: Health check

## Security

This app is read-only and connects to public Hyperliquid market-data endpoints without credentials. If you extend it to submit signed orders, use a dedicated Hyperliquid API wallet with zero withdrawal permissions, minimum required privileges, and strict IP allowlists where applicable.

## Links

- Hyperliquid TypeScript SDK: [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) ([docs](https://docs.siebly.com/hyperliquid/), [siebly.com](https://siebly.com))
- Charting library: [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)

## Licence

MIT
