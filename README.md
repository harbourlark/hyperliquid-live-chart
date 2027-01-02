# hyperliquid-live-chart

[![npm version](https://img.shields.io/npm/v/hyperliquid-live-chart.svg)](https://www.npmjs.com/package/hyperliquid-live-chart)
[![CI](https://github.com/harbourlark/hyperliquid-live-chart/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/hyperliquid-live-chart/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

A real-time Hyperliquid candlestick chart, L2 order book ladder, and market-data analytics library built in TypeScript with [TradingView Lightweight Charts v5](https://github.com/tradingview/lightweight-charts) and [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api). It charts perpetual markets, spot pairs such as `PURR/USDC` and `HYPE/USDC`, and HIP-3 markets such as `xyz:TSLA`.

No API keys, no frontend bundler, and no hardcoded exchange URLs. The Node.js server loads historical OHLCV bars, L2 depth, and funding contexts via `RestClient` and streams live `candle`, `l2Book`, and `activeAssetCtx` updates over `WebsocketClient` into the browser via Server-Sent Events (SSE).

## Architecture

```text
Hyperliquid Mainnet / Testnet
  |-- REST: RestClient.getCandles(), getOrderBook(), getPerpAssetContexts(), nameToCoin()
  |-- WS:   WebsocketClient.subscribe() (candle, l2Book, activeAssetCtx)
        |
        v
Node.js HTTP + SSE Server (src/server.ts) + Analytics (src/analytics.ts)
  |-- GET /                 Single-page Lightweight Charts v5 + L2 book UI
  |-- GET /api/candles      Historical OHLCV bars formatted for Lightweight Charts
  |-- GET /api/analytics    OHLCV summary, cumulative VWAP points, L2 imbalance, annualised funding
  |-- GET /api/stream       Server-Sent Events (ready, candle, l2Book, ctx, reconnected, error)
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
- Public account chart with fills, positions, open orders, spot balances, funding payments and CSV or JSON exports
- Live public trades with a minimum-value filter and buy/sell value totals
- Optional EMA 20 and 50, Bollinger Bands, VWAP and RSI 14 indicators that update with live candles
- CSV downloads for candles with indicators and for the filtered trade list
- Live mark price, 1h funding rate, open interest, and 24h notional volume header
- Perpetual, spot (`PURR/USDC`, `HYPE/USDC`, `@107`) and HIP-3 (`xyz:TSLA`) markets, with coin names resolved through the SDK `nameToCoin()`
- Page links such as `/?coin=HYPE/USDC&interval=5m` open a specific market and interval
- Pure zero-network analytics subpath (`hyperliquid-live-chart/analytics`) for L2 order book imbalance, OHLCV summaries, Lightweight Charts `LineSeries` VWAP overlays, and annualised funding rates
- Embeddable `createLiveChartServer()` factory for custom Node.js apps
- All 14 Hyperliquid candle intervals, from `1m` to `1M`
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

Open `http://127.0.0.1:3080` in your browser. Pick a market from the list, or type any coin name into the "Other coin" box and press **Load**. Change the interval with the interval list. The address bar updates to `/?coin=...&interval=...`, so you can bookmark or share a specific chart.

Examples:

- `http://127.0.0.1:3080/?coin=ETH&interval=15m`
- `http://127.0.0.1:3080/?coin=kPEPE&interval=1h`
- `http://127.0.0.1:3080/?coin=HYPE/USDC&interval=5m`
- `http://127.0.0.1:3080/?coin=xyz:TSLA&interval=4h`

## Configuration

| CLI flag | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `--port <n>` / `--port=<n>` | `PORT` | `3080` | HTTP port to bind (`0..65535`) |
| `--host <ip>` / `--host=<ip>` | `HOST` | `127.0.0.1` | Interface address to bind |
| `--testnet` | `HYPERLIQUID_TESTNET=true` | `false` | Connect to Hyperliquid testnet |
| `-v`, `--version` | | | Print package version and exit |
| `-h`, `--help` | | | Print usage help and exit |

Invalid `--port` values exit with code 2. An invalid `PORT` environment value falls back to `3080`. CLI flags take precedence over environment variables.

Examples:

```bash
node dist/server.js --port=4000 --host=127.0.0.1
node dist/server.js --testnet
PORT=8080 HOST=0.0.0.0 hyperliquid-live-chart
```

### Page URL parameters

| Parameter | Default | Description |
| --- | --- | --- |
| `coin` | `BTC` | Market to open, using any coin name from the notes below (for example `ETH`, `kPEPE`, `PURR/USDC`, `xyz:TSLA`) |
| `interval` | `1m` | Candle interval; ignored if it is not one of the supported intervals |
| `indicators` | none | Comma-separated indicators to enable: `ema`, `bollinger`, `vwap`, `rsi` |

## Indicators, live trades and CSV export

Use the checkboxes above the chart to enable indicators. The page URL records the selection, so `/?coin=ETH&interval=15m&indicators=ema,bollinger,rsi` opens the same view.

- EMA 20 and EMA 50 use closing prices. Each starts with a simple average of its first 20 or 50 closes.
- Bollinger Bands show a 20-period simple moving average and bands two population standard deviations above and below it.
- VWAP accumulates from the first candle loaded on the page.
- RSI 14 uses Wilder's smoothing and appears in a separate pane below the price chart.

Indicators start once enough candles are available. The RSI pane returns 50 for completely flat prices.

The **Trades** tab combines recent trades from REST with the WebSocket `trades` stream and retains the latest 500 trades. Green prices are taker buys and red prices are taker sells. Enter a minimum value to filter by price multiplied by size. Values are in the market's quote asset, such as USDC. The summary covers only the retained trades that pass the filter, not the whole day. After a reconnect, the page reloads recent trades and removes duplicates using the coin, timestamp and trade ID.

**Candles CSV** downloads the candles currently loaded on the page together with all indicator values. **Trades CSV** downloads the retained trades that match the current filter. Both use UTC timestamps.

The same calculations are available without starting a server:

```ts
import { computeChartIndicators, candlesToCsv } from 'hyperliquid-live-chart/indicators';

const indicators = computeChartIndicators(candles);
const csv = candlesToCsv(candles, 'BTC', '15m');
```

See the [Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/) for the underlying `getRecentTrades()`, `getCandles()` and WebSocket APIs.

## Compare several markets

Open the [comparison page](http://127.0.0.1:3080/compare?coins=BTC,ETH,SOL,HYPE&interval=1h&bars=200) or select **Compare markets** in the main chart. The page supports 2 to 6 perpetual, spot and HIP-3 markets, for example `coins=BTC,HYPE/USDC,xyz:TSLA`.

- Every series starts at 100 on the first timestamp shared by all available markets.
- The first market is the benchmark. The table shows change, relative performance, maximum closing-price drawdown, per-bar volatility, correlation and beta.
- Hide individual lines, inspect values with the pointer or arrow keys, copy a shareable link, refresh every 60 seconds or download aligned data as CSV.
- Only closed candles are used by default. Select **Include current candle** to include live values.
- If a market other than the benchmark is unavailable, the page reports it and compares the remaining markets when at least two are available.

The same calculations are available without network access from `hyperliquid-live-chart/compare`:

```ts
import { RestClient } from '@siebly/hyperliquid-api';
import { compareMarkets } from 'hyperliquid-live-chart/compare';

const client = new RestClient();
const endTime = Date.now();
const markets = await Promise.all(['BTC', 'ETH'].map(async (coin) => ({
  coin,
  requestedCoin: coin,
  candles: await client.getCandles({ coin, interval: '1h', startTime: endTime - 48 * 3600000, endTime }),
})));
console.log(compareMarkets(markets, 3600000));
```

See [Siebly](https://siebly.com/) and the [Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/) for the underlying data clients.

## Volume profile

Open [Hyperliquid volume profile](http://127.0.0.1:3080/volume-profile?coin=BTC&interval=1h&bars=200) or select **Volume profile** in the main chart. The page supports perpetual, spot and HIP-3 markets, optional automatic refresh and CSV downloads.

The profile distributes each candle's volume evenly between its low and high prices. It calculates the point of control (the price bin with the most volume), a contiguous value area, total volume, estimated notional and VWAP. Colours distinguish rising, falling and unchanged candles; they do not distinguish buying and selling.

```bash
curl 'http://127.0.0.1:3080/api/volume-profile?coin=ETH&interval=4h&bars=200&bins=30&valueArea=70'
curl -OJ 'http://127.0.0.1:3080/api/volume-profile?coin=HYPE/USDC&interval=1d&format=csv'
```

| Parameter | Default | Description |
| --- | --- | --- |
| `coin` | `BTC` | Perpetual, spot or HIP-3 market |
| `interval` | `1h` | Any supported candle interval |
| `bars` | 200 | Most recent candles, 1 to 1000 |
| `bins` | 30 | Price bins, 5 to 100; a constant price produces one bin |
| `valueArea` | 70 | Target percentage of volume in the value area, 1 to 100 |
| `closed` | `true` | Use only closed candles; `false` includes the current candle |
| `format` | `json` | `json` or `csv` |

Candle responses are cached for 15 seconds. Changing only the number of price bins or the value area percentage reuses the cached candles.

Calculate the same profile from your own SDK data with the offline function:

```typescript
import { computeVolumeProfile } from 'hyperliquid-live-chart/volume-profile';
import type { Candle } from '@siebly/hyperliquid-api';

export function profile(candles: Candle[]) {
  return computeVolumeProfile(candles, { bins: 30, valueAreaPercent: 70 });
}
```

Data comes from [@siebly/hyperliquid-api](https://docs.siebly.com/hyperliquid/). See [Siebly](https://siebly.com/) for more exchange SDKs.

## Public account chart

Open [Hyperliquid account chart](http://127.0.0.1:3080/account?coin=ETH&interval=1h&bars=200) or select **Account chart** in the main chart, then enter a public account, subaccount or vault address. The page plots buy and sell fills on candlesticks and marks the current perpetual position's entry and liquidation prices and open orders, including nested trigger orders. It supports default perpetuals, HIP-3 markets and spot pairs. Spot markets show the base and quote token balances.

The server only reads public data and needs no wallet connection, private key or API key. The page adds the public address to its URL after loading, so anyone you share the URL with will see which account you viewed.

```bash
export HYPERLIQUID_ACCOUNT=0x1111111111111111111111111111111111111111
curl -G 'http://127.0.0.1:3080/api/account' --data-urlencode "user=$HYPERLIQUID_ACCOUNT" -d coin=ETH -d interval=1h -d bars=200
curl -OJ -G 'http://127.0.0.1:3080/api/account' --data-urlencode "user=$HYPERLIQUID_ACCOUNT" -d coin=xyz:TSLA -d format=csv
```

| Parameter | Default | Description |
| --- | --- | --- |
| `user` | Required | Public address: `0x` followed by 40 hexadecimal characters |
| `coin` | `BTC` | Perpetual, spot or HIP-3 market |
| `interval` | `1h` | Any supported candle interval |
| `bars` | `200` | Most recent candles, 1 to 500, including the current candle |
| `format` | `json` | `json` for the complete view or `csv` for fills |

Fills and funding payments cover the period from the first displayed candle to the time of the request. The server caches each result for 15 seconds. Positions, balances and open orders are current snapshots. The summary includes volume-weighted average buy and sell prices, buy and sell notionals, closed PnL as reported by Hyperliquid, and net funding payments. Closed PnL does not deduct transaction costs or include funding.

The server retrieves fills from newest to oldest, with up to five requests each for fills and funding. Each history request covers all markets, and the results are then filtered to the selected market. `history.fillsComplete` and `history.fundingComplete` are `false` if pagination stops before reaching the end of the returned history. Hyperliquid only provides the 10,000 most recent fills for an account, so older periods may omit fills even when pagination finishes. Use a shorter period for highly active accounts.

Load the same data in TypeScript:

```typescript
import { RestClient } from '@siebly/hyperliquid-api';
import { INTERVAL_MS, resolveCoin } from 'hyperliquid-live-chart';
import { accountFillsToCsv, loadAccountChart } from 'hyperliquid-live-chart/account';

const client = new RestClient({});
const { coin, kind } = await resolveCoin(client, 'ETH');
if (kind === 'perp' || kind === 'hip3' || kind === 'spot') {
  const chart = await loadAccountChart(client, {
    user: process.env.HYPERLIQUID_ACCOUNT ?? '',
    coin,
    kind,
    interval: '1h',
    intervalMs: INTERVAL_MS['1h'],
    bars: 100,
  });
  console.log(chart.position, chart.summary);
  console.log(accountFillsToCsv(chart));
}
```

See `examples/account-chart.mjs` for a runnable example. Data comes from [`@siebly/hyperliquid-api`](https://docs.siebly.com/hyperliquid/). Visit [Siebly](https://siebly.io/) for the other exchange SDKs.

## Perpetual market heatmap

Open [Hyperliquid market heatmap](http://127.0.0.1:3080/heatmap) or select **Market heatmap** on the main chart. The page displays active perpetual markets as a treemap. Tile area represents 24-hour volume or open interest, or all tiles can have equal area. Colour represents the change from the previous day's price to the current mark price, or annualised funding. Select a tile to open that market's chart. The page refreshes every 15 seconds unless auto-refresh is disabled.

```bash
curl 'http://127.0.0.1:3080/api/heatmap?sort=volume&limit=60&minVolume=100000'
curl -OJ 'http://127.0.0.1:3080/api/heatmap?dex=xyz&sort=openInterest&format=csv'
```

| Parameter | Default | Description |
| --- | --- | --- |
| `dex` | Default DEX | Lower-case HIP-3 DEX name, such as `xyz` |
| `sort` | `volume` | `volume`, `openInterest`, `gainers`, `losers`, `funding` or `lowestFunding` |
| `limit` | `100` | Number of markets returned, 1 to 500 |
| `minVolume` | `0` | Minimum 24-hour notional volume |
| `format` | `json` | `json` or `csv` |

Delisted markets are excluded. The JSON summary counts advancing, declining and unchanged markets and sums volume and open interest across all markets matching `minVolume`, before applying `limit`. Open interest notional is the open interest multiplied by the mark price. Funding APR is the current hourly rate multiplied by 8,760. Values are in the DEX's collateral currency, identified by `collateralToken`. The server caches market data for 10 seconds per DEX.

```typescript
import { RestClient } from '@siebly/hyperliquid-api';
import { loadMarketHeatmap, marketHeatmapToCsv } from 'hyperliquid-live-chart/heatmap';

const heatmap = await loadMarketHeatmap(new RestClient({}), { sort: 'gainers', limit: 20 });
console.table(heatmap.markets);
console.log(marketHeatmapToCsv(heatmap));
```

Data comes from [`@siebly/hyperliquid-api`](https://docs.siebly.com/hyperliquid/). See [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com) for other exchange SDKs.

## VWAP charts

Open [Hyperliquid VWAP charts](http://127.0.0.1:3080/vwap) or select **VWAP charts** on the main chart. The page overlays daily, weekly, monthly, anchored and rolling VWAP for up to five perpetual, Spot or HIP-3 markets. Each market has its own chart with candlesticks, volume, standard deviation bands and crossover markers. Move the pointer over a chart to read the values for a candle.

Choose the calculations and interval, then select **Apply**. Anchored VWAP starts at the UTC time in **Anchor**. The optional end time is exclusive. The page stores its settings in the URL and refreshes every minute unless auto-refresh is disabled. **Download CSV** exports every calculated candle.

```sh
curl 'http://127.0.0.1:3080/api/vwap?symbols=BTC,ETH&modes=daily,weekly&interval=1h'
curl -o vwap.csv 'http://127.0.0.1:3080/api/vwap?symbols=BTC&modes=anchored&anchor=2026-12-01&interval=4h&format=csv'
```

| Parameter | Default | Description |
| --- | --- | --- |
| `symbols` | `BTC` | One to five comma-separated markets |
| `modes` | `daily` | Comma-separated `daily`, `weekly`, `monthly`, `anchored` and `rolling`, or `all` |
| `interval` | Automatic | `1m`, `5m`, `15m`, `30m`, `1h`, `4h` or `1d` |
| `periods` | `3`, or `1` for monthly | Number of daily, weekly or monthly periods, from 1 to 12 |
| `anchor` | None | UTC start for anchored VWAP, aligned to the candle interval |
| `window` | `20` | Number of candles for rolling VWAP |
| `count` | `100` | Number of rolling VWAP candles returned |
| `bands` | `1,2` | Up to four standard deviation multipliers |
| `source` | `typical` | `typical`, `close` or `ohlc4` |
| `end` | Current time | Exclusive UTC end time |
| `format` | `json` | `json` or `csv` |

Calculations use closed candles. Missing candles make the affected values `partial`. Responses are cached for 15 seconds. The same parameters can be used on `/vwap`. See `examples/vwap.mjs` for programmatic use with `hyperliquid-live-chart/vwap`.

## Coin names

Every `coin` value is cleaned and then resolved to the canonical Hyperliquid name with the SDK `nameToCoin()`. Responses include the canonical `coin`, the cleaned `requestedCoin`, and the market `kind` (`perp`, `spot`, `hip3` or `outcome`).

| Market | Accepted names | Canonical name |
| --- | --- | --- |
| Perpetuals | `BTC`, `btc`, `ETH` | `BTC`, `ETH` |
| Perpetuals with a lower-case prefix | `kPEPE`, `KPEPE`, `kpepe` | `kPEPE` |
| Spot, canonical pair | `PURR/USDC`, `purr/usdc` | `PURR/USDC` |
| Spot, other pairs | `HYPE/USDC`, `@107` | `@107` |
| HIP-3 perps | `xyz:TSLA`, `XYZ:TSLA`, `xyz:GOLD` | `xyz:TSLA`, `xyz:GOLD` |

- Most spot pairs are named `@<index>` on Hyperliquid, where the index is the pair's position in the spot metadata. `PURR/USDC` is the exception and keeps its pair name. Passing the `BASE/QUOTE` pair name also works, because `nameToCoin()` maps it to the `@index` name.
- HIP-3 names use the form `dex:COIN`, where `dex` is the HIP-3 perp DEX (for example `xyz`). Funding for HIP-3 coins is read from that DEX.
- Spot markets have no funding rate, oracle price or open interest, so those fields are `null` and the UI shows `-`.
- Unknown coins return HTTP 400 with a message that lists the accepted formats, instead of an empty chart.

## Supported intervals

`1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `8h`, `12h`, `1d`, `3d`, `1w`, `1M`.

Intervals are case-sensitive (`1M` is one month, `1m` is one minute). An unsupported interval returns HTTP 400. Hyperliquid keeps roughly the latest 5000 candles per market and interval, so requests for many bars of a short interval only return what is available.

## Live updates and reconnects

- Each browser tab that opens `/api/stream` gets its own `WebsocketClient` connection to Hyperliquid, subscribed to `candle`, `l2Book` (fast updates) and `activeAssetCtx` for the requested market. The connection is closed when the tab disconnects.
- The server sends an SSE comment (`: ping`) every 20 seconds to keep idle connections open through proxies.
- If the upstream WebSocket drops, `@siebly/hyperliquid-api` reconnects and restores the cached subscriptions automatically. After a reconnect the server sends a `reconnected` event, and the page reloads recent candles from `/api/candles` to fill any gap. Updates missed while disconnected are not replayed.
- If the SSE connection between the browser and the server drops, the browser's `EventSource` reconnects automatically and opens a fresh upstream subscription.
- Candle updates older than the latest bar on the chart are ignored, and duplicate candle open times are merged, so Lightweight Charts always receives strictly ascending times.

## Programmatic usage

```ts
import { createLiveChartServer } from 'hyperliquid-live-chart';

const server = await createLiveChartServer({ testnet: false });
server.listen(3080, '127.0.0.1');
```

`createLiveChartServer()` accepts `testnet`, an optional `restClient` (useful for tests) and optional `htmlContent` to serve a custom page. `resolveCoin()`, `normaliseCoin()`, `dedupeCandles()`, `isSupportedInterval()`, `parseCliArgs()` and `toChartCandle()` are exported from the package root.

### Programmatic analytics (`hyperliquid-live-chart/analytics`)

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

Serves the single-page Lightweight Charts v5 + 10-level L2 order book UI (`public/index.html`). Accepts the `coin` and `interval` page URL parameters described above.

### `GET /api/health`

Returns server status and active network:

```json
{ "ok": true, "testnet": false }
```

### `GET /api/candles`

Returns historical OHLCV candles sorted ascending by Unix timestamp (seconds), ready for Lightweight Charts `setData()`.

| Query param | Default | Allowed values |
| --- | --- | --- |
| `coin` | `BTC` | Any Hyperliquid perpetual, spot or HIP-3 coin name (see [Coin names](#coin-names)) |
| `interval` | `1m` | `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `8h`, `12h`, `1d`, `3d`, `1w`, `1M` |
| `bars` | `200` | Integer clamped to `10..500` |
| `format` | `json` | `json` or `csv`; CSV includes indicator columns |

Example (spot pair, captured from public mainnet data on 27 Dec 2026):

```bash
curl -s "http://127.0.0.1:3080/api/candles?coin=HYPE/USDC&interval=5m&bars=10"
```

```json
{ "coin": "@107", "requestedCoin": "HYPE/USDC", "kind": "spot", "interval": "5m", "testnet": false, "candles": [{ "time": 1798386300, "open": 69.514, "high": 69.522, "low": 69.444, "close": 69.464, "volume": 775.62 }] }
```

Unknown coin (HTTP 400):

```json
{ "error": "Unknown Hyperliquid coin \"BTCC\". Use a perpetual ticker such as BTC or kPEPE, a spot pair such as PURR/USDC or HYPE/USDC, a spot index such as @107, or a HIP-3 coin such as xyz:TSLA." }
```

### `GET /api/indicators`

Accepts the same `coin`, `interval` and `bars` parameters as `/api/candles`. Returns the market metadata and an `indicators` object containing `ema20`, `ema50`, `bollinger` (`upper`, `middle`, `lower`), `rsi14` and `vwap`. Each series is an array of `{ time, value }` points.

```bash
curl -s "http://127.0.0.1:3080/api/indicators?coin=BTC&interval=15m&bars=200"
curl -s "http://127.0.0.1:3080/api/candles?coin=BTC&interval=15m&bars=200&format=csv" -o btc-candles.csv
```

### `GET /api/trades`

Returns recent public trades from the SDK's `getRecentTrades()`, newest first.

| Query param | Default | Allowed values |
| --- | --- | --- |
| `coin` | `BTC` | Any supported coin name |
| `limit` | `100` | Integer from `1` to `500` |
| `minValue` | `0` | Minimum trade value (price multiplied by size) in the quote asset |
| `format` | `json` | `json` or `csv` |

The filter applies to the latest 500 returned trades, then `limit` is applied. JSON contains market metadata, `trades` and `summary`. Each trade has `coin`, `hash`, `px`, `sz`, `tid`, `time` (milliseconds), `side` (`buy` or `sell`) and `value`. The summary contains counts and totals for the returned trades. If an embedded server uses a custom REST client without `getRecentTrades()`, this endpoint returns HTTP 501; the browser can still display WebSocket trades.

```bash
curl -s "http://127.0.0.1:3080/api/trades?coin=HYPE/USDC&limit=50&minValue=1000"
```

### `GET /api/analytics`

Returns an OHLCV summary, cumulative VWAP points (`{ time, value }[]`), L2 order book spread/imbalance stats, and annualised hourly funding rate for `coin`. `funding` is `null` for spot markets.

| Query param | Default | Allowed values |
| --- | --- | --- |
| `coin` | `BTC` | Any Hyperliquid perpetual, spot or HIP-3 coin name |
| `interval` | `1m` | Same intervals as `/api/candles` |
| `bars` | `200` | Integer clamped to `10..500` |
| `levels` | `10` | L2 order book levels per side (`1..20`) |

Example (HIP-3 market, `vwapPoints` omitted, captured from public mainnet data on 27 Dec 2026):

```bash
curl -s "http://127.0.0.1:3080/api/analytics?coin=xyz:TSLA&interval=15m&bars=20&levels=10"
```

```json
{
  "coin": "xyz:TSLA",
  "requestedCoin": "xyz:TSLA",
  "kind": "hip3",
  "interval": "15m",
  "testnet": false,
  "summary": { "count": 20, "firstTime": 1798371000, "lastTime": 1798388100, "open": 391.55, "high": 392.9, "low": 391.5, "close": 392.7, "changeAbs": 1.15, "changePct": 0.2937, "totalVolume": 862.192, "vwap": 392.483869, "averageRangePct": 0.0551 },
  "orderBook": { "bestBid": 392.69, "bestAsk": 392.71, "midPrice": 392.7, "spreadAbs": 0.02, "spreadBps": 0.5093, "bidVolume": 84.726, "askVolume": 142.397, "bidNotional": 33263.59, "askNotional": 55930.36, "imbalanceRatio": -0.25392, "levelsUsed": 10 },
  "funding": { "hourlyRate": 0.00000625, "hourlyPct": 0.000625, "dailyPct": 0.015, "annualisedPct": 5.48, "direction": "longs-pay", "openInterestNotional": 55708155.28 }
}
```

Output fields:

| Field | Meaning |
| --- | --- |
| `summary.changeAbs`, `summary.changePct` | Change from the first open to the last close in the window |
| `summary.vwap` | Volume-weighted average of typical price `(high + low + close) / 3` |
| `summary.averageRangePct` | Average candle range `(high - low) / open` as a percentage |
| `orderBook.spreadBps` | Best ask minus best bid, in basis points of the best bid |
| `orderBook.imbalanceRatio` | `(bidVolume - askVolume) / (bidVolume + askVolume)` over the requested levels, from -1 to 1 |
| `funding.hourlyRate` | Hourly funding rate as a decimal; `dailyPct` and `annualisedPct` scale it by 24 and 24 x 365 |
| `funding.direction` | `longs-pay`, `shorts-pay` or `neutral` |
| `funding.openInterestNotional` | Open interest multiplied by mark price |

### `GET /api/funding`

Returns paginated historical funding for a perpetual market, including HIP-3 markets, with summary statistics and daily UTC totals. Rates are fractions: `0.0001` means 0.01%.

```sh
curl 'http://127.0.0.1:3080/api/funding?coin=BTC&days=7'
curl -o funding.csv 'http://127.0.0.1:3080/api/funding?coin=xyz:TSLA&days=30&format=csv&group=day'
```

| Parameter | Meaning |
| --- | --- |
| `coin` | Market name. Defaults to BTC |
| `days` | Number of days, from 1 to 30. Defaults to 7 |
| `end` | Optional ISO 8601 UTC end time, for example `2026-12-01T00:00:00Z`. Defaults to now |
| `format` | `json` (default) or `csv` |
| `group` | CSV grouping: `hour` (default) or `day`. JSON always includes both hourly `points` and `daily` totals |

The response's `complete` field is false if the pagination limit prevented the server from retrieving the whole period. Spot and outcome markets return `supported: false` and empty records. The annualised rate is a simple extrapolation of the average hourly rate.

Open the chart with `/?coin=BTC&panel=funding&fundingDays=30` to show the Funding panel directly. Use `loadFundingHistory()` from the package root to retrieve the same report in your own application.

### `GET /api/compare`

Returns aligned, normalised candle data as JSON. The corresponding browser page is `GET /compare`.

| Parameter | Default | Description |
| --- | --- | --- |
| `coins` | `BTC,ETH,SOL,HYPE` | 2 to 6 distinct comma-separated markets; the first is the benchmark |
| `interval` | `1h` | Supported candle interval |
| `bars` | `200` | Latest bars per market, from 2 to 500 |
| `closed` | `true` | Exclude unfinished candles; use `false` to include them |
| `format` | `json` | `json` or `csv` |

The JSON response contains `comparison`, `failures`, the network and the requested time range. CSV rows contain `time_utc,coin,close,index_100`. Complete responses are cached for up to 15 seconds, so a subsequent CSV download usually uses the same data. Missing timestamps are excluded rather than interpolated. Volatility, correlation and beta are calculated from logarithmic returns across consecutive intervals and are `null` when there is insufficient data or the variance makes them undefined.

```bash
curl 'http://127.0.0.1:3080/api/compare?coins=BTC,ETH,SOL&interval=4h&bars=100'
curl -OJ 'http://127.0.0.1:3080/api/compare?coins=BTC,ETH&interval=1d&format=csv'
```

### `GET /api/stream`

Server-Sent Events (`text/event-stream`) endpoint that opens a dedicated `WebsocketClient` subscription for `coin` and `interval` and cleans up all sockets automatically when the client disconnects. Unknown coins and unsupported intervals return a JSON HTTP 400 response before the stream starts.

| Query param | Default | Allowed values |
| --- | --- | --- |
| `coin` | `BTC` | Any Hyperliquid perpetual, spot or HIP-3 coin name |
| `interval` | `1m` | Same intervals as `/api/candles` |
| `trades` | `0` | `1` to include public trades, or `0` to omit them |

| Event name | Payload fields |
| --- | --- |
| `ready` | `{ coin, requestedCoin, kind, interval, testnet }` |
| `candle` | `{ time, open, high, low, close, volume }` |
| `l2Book` | `{ coin, time, bids: [{ px, sz, n }], asks: [{ px, sz, n }] }` (top 10 levels each side) |
| `ctx` | `{ coin, markPx, oraclePx, funding, openInterest, dayNtlVlm }` (`oraclePx`, `funding` and `openInterest` are `null` for spot) |
| `trades` | `{ coin, trades }`, only with `trades=1`; trade fields match `/api/trades` |
| `reconnected` | `{ coin, interval }`, sent after the upstream WebSocket reconnects and resubscribes |
| `error` | `{ message }` |

Example (spot stream, captured from public mainnet data on 27 Dec 2026):

```bash
curl -N "http://127.0.0.1:3080/api/stream?coin=PURR/USDC&interval=1m"
```

```text
event: ready
data: {"coin":"PURR/USDC","requestedCoin":"PURR/USDC","kind":"spot","interval":"1m","testnet":false}

event: ctx
data: {"coin":"PURR/USDC","markPx":"0.075208","oraclePx":null,"funding":null,"openInterest":null,"dayNtlVlm":"253660.1389810001"}
```

### `GET /api/volume-profile`

Returns an estimated volume profile as JSON or CSV. See [Volume profile](#volume-profile) for parameters. The corresponding browser page is `GET /volume-profile`.

### `GET /api/account`

Returns a read-only account chart as JSON, or account fills as CSV. See [Public account chart](#public-account-chart) for parameters. The corresponding browser page is `GET /account`.

### `GET /api/vwap`

Returns VWAP series as JSON or `format=csv` as CSV. See [VWAP charts](#vwap-charts) for parameters. The corresponding browser page is `GET /vwap`.

### Errors

| Status | When |
| --- | --- |
| 400 | Unknown coin, unsupported interval or invalid query parameter |
| 404 | Unknown path |
| 501 | Custom REST client does not implement the requested history, trade or account methods |
| 502 | Hyperliquid REST request failed |

## Deployment

The app needs a Node.js process, because the server proxies Hyperliquid REST and WebSocket data to the browser. Static hosting such as GitHub Pages cannot run it on its own, since `public/index.html` calls `/api/candles` and `/api/stream` on the same origin.

- **Server or VM**: run `HOST=0.0.0.0 PORT=3080 npx hyperliquid-live-chart` under a process manager such as systemd, and keep the port behind a reverse proxy if it is public.
- **Reverse proxy (nginx)**: disable response buffering for `/api/stream` (`proxy_buffering off;` or rely on the `X-Accel-Buffering: no` header the server sends) and allow long-lived HTTP connections.
- **Containers and PaaS hosts**: set `HOST=0.0.0.0` and use the `PORT` value provided by the platform.
- Each open chart holds one upstream WebSocket connection, so size the host for the number of concurrent viewers.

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

This application is strictly read-only and connects to public Hyperliquid market-data and account endpoints without any credentials.

If you fork or extend this project to submit signed orders:

- Start on testnet (`--testnet`) before pointing anything at mainnet.
- Use a dedicated Hyperliquid API (agent) wallet with no withdrawal permission and only the minimum permissions needed for trading.
- Keep private keys and API credentials out of source control and browser code (sign only on the server).
- When integrating centralised exchange API keys alongside Hyperliquid, always enforce strict IP whitelists and minimum-privilege permissions on every key.
- The default bind address is `127.0.0.1`. Only bind to `0.0.0.0` behind a reverse proxy or firewall you control.

See [`SECURITY.md`](./SECURITY.md) for vulnerability reporting.

## Troubleshooting

- **`EADDRINUSE` on startup**: Another process is using port 3080. Start with `--port=4000` or set `PORT=4000`.
- **Blank chart behind a strict proxy/firewall**: Ensure outbound HTTPS and WSS connections are permitted from the Node.js host, and that your reverse proxy disables response buffering (`X-Accel-Buffering: no`) for `/api/stream`.
- **`Unknown Hyperliquid coin`**: Check the spelling in [Coin names](#coin-names). Spot pairs other than `PURR/USDC` can be requested by pair name (`HYPE/USDC`) or `@index` (`@107`), and HIP-3 coins need the DEX prefix (`xyz:TSLA`). Also confirm the market exists on the selected network (mainnet vs `--testnet`).
- **`Unsupported interval`**: Use one of the intervals listed in [Supported intervals](#supported-intervals), with the correct case (`1m` vs `1M`).
- **Funding, open interest or oracle price show `-`**: Expected for spot markets, which do not have these fields.
- **Status dot is grey**: The live stream is connecting or reconnecting. It turns green when the server sends `ready`.
- **Chart stops updating after the laptop sleeps**: The browser reconnects the stream when the network returns; reload the page if it does not.

### FAQ

- **Does it need API keys?** No. It only reads public market data.
- **Can I chart spot markets?** Yes. Use `PURR/USDC`, a pair name such as `HYPE/USDC`, or an `@index` name such as `@107`.
- **Can I chart HIP-3 markets?** Yes. Use the `dex:COIN` form, for example `xyz:TSLA` or `xyz:GOLD`.
- **Can I host it on GitHub Pages?** Not by itself, because the page needs the Node.js server. See [Deployment](#deployment).
- **Can I embed the server in my own app?** Yes. Use `createLiveChartServer()` and call `listen()` on the returned `http.Server`.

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
