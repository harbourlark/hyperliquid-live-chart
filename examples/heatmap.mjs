import { RestClient } from '@siebly/hyperliquid-api';
import { loadMarketHeatmap } from '../dist/heatmap.js';

const dex = process.argv[2] ?? '';
const heatmap = await loadMarketHeatmap(new RestClient({}), { dex, limit: 20 });
console.log(heatmap.summary);
console.table(heatmap.markets);
