import { RestClient } from '@siebly/hyperliquid-api';
import { fetchVwap } from '../dist/vwap.js';

const client = new RestClient({});
const report = await fetchVwap(
  client,
  async symbol => (await client.resolveAsset(symbol)).canonicalName,
  { symbols: ['BTC', 'ETH'], modes: ['daily', 'weekly'], interval: '1h' },
);
console.table(report.markets.flatMap(m => m.series.map(s => ({
  symbol: m.symbol, mode: s.mode, close: s.latest?.close, vwap: s.latest?.vwap,
}))));
