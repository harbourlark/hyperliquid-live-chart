import { RestClient } from '@siebly/hyperliquid-api';
import { INTERVAL_MS, resolveCoin } from '../dist/index.js';
import { loadAccountChart } from '../dist/account.js';

const user = process.env.HYPERLIQUID_ACCOUNT;
if (!user) {
  console.error('Set HYPERLIQUID_ACCOUNT to a public account address.');
  process.exit(1);
}
const client = new RestClient({ testnet: process.env.HYPERLIQUID_TESTNET === 'true' });
const { coin, kind } = await resolveCoin(client, process.argv[2] ?? 'ETH');
if (kind !== 'perp' && kind !== 'hip3' && kind !== 'spot') {
  throw new Error('Account charts support perpetual, HIP-3 and spot markets.');
}
const chart = await loadAccountChart(client, {
  user, coin, kind, interval: '1h', intervalMs: INTERVAL_MS['1h'], bars: 24,
});
console.log(JSON.stringify({
  coin: chart.coin,
  position: chart.position,
  spotBalances: chart.spotBalances,
  openOrders: chart.orders.length,
  history: chart.history,
  summary: chart.summary,
}, null, 2));
