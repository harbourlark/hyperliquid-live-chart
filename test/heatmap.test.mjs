import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { buildMarketHeatmap, loadMarketHeatmap, marketHeatmapToCsv, createLiveChartServer } from '../dist/index.js';

function context(mark, previous, volume, funding = '0.00001') {
  return { markPx: String(mark), prevDayPx: String(previous), dayNtlVlm: String(volume), dayBaseVlm: '1', openInterest: '2', funding, midPx: String(mark), oraclePx: String(mark), premium: null, impactPxs: null };
}
const data = [
  { collateralToken: 0, marginTables: [], universe: [
    { name: 'BTC', maxLeverage: 40 }, { name: 'ETH', maxLeverage: 25 },
    { name: 'OLD', maxLeverage: 3, isDelisted: true }, { name: 'SOL', maxLeverage: 20 },
  ] },
  [context(110, 100, 1000), context(90, 100, 2000, '-0.00001'), context(0, 0, 0), context(100, 100, 0)],
];

it('builds a perpetual heatmap and summarises filtered markets before limiting', () => {
  const h = buildMarketHeatmap(data, { limit: 2 });
  assert.deepEqual(h.markets.map(m => m.coin), ['ETH', 'BTC']);
  assert.equal(h.excludedDelisted, 1);
  assert.equal(h.matched, 3);
  assert.deepEqual(h.summary, { advancing: 1, declining: 1, unchanged: 1, unknownChange: 0, totalVolume24h: 3000, totalOpenInterestNotional: 600 });
  assert.equal(h.markets[1].openInterestNotional, 220);
  assert.ok(Math.abs(h.markets[1].changePercent - 10) < 1e-8);
  assert.equal(buildMarketHeatmap(data, { sort: 'funding' }).markets[0].coin, 'BTC');
  assert.equal(buildMarketHeatmap(data, { sort: 'losers' }).markets[0].coin, 'ETH');
  assert.equal(buildMarketHeatmap(data, { minVolume: 1500 }).matched, 1);
  assert.equal(marketHeatmapToCsv(h).trim().split('\n').length, 3);
});

it('loads HIP-3 markets and rejects invalid options', async () => {
  const calls = [];
  const client = { async getPerpAssetContexts(p) { calls.push(p); return data; } };
  await loadMarketHeatmap(client, { dex: 'xyz' });
  assert.deepEqual(calls, [{ dex: 'xyz' }]);
  await assert.rejects(loadMarketHeatmap(client, { dex: '../bad' }), /dex/);
  assert.throws(() => buildMarketHeatmap(data, { limit: 0 }), /limit/);
  assert.throws(() => buildMarketHeatmap([data[0], [] ]), /no market context/);
});

it('serves the heatmap page, cached JSON, CSV and validation errors', async () => {
  let calls = 0;
  const server = await createLiveChartServer({
    htmlContent: '<html></html>',
    restClient: {
      async getCandles() { return []; },
      async getOrderBook() { return null; },
      async getPerpAssetContexts() { calls++; return data; },
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const page = await fetch(base + '/heatmap');
    assert.equal(page.status, 200);
    const html = await fs.readFile(new URL('../public/heatmap.html', import.meta.url), 'utf8');
    new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
    const json = await (await fetch(base + '/api/heatmap?sort=gainers')).json();
    assert.equal(json.markets[0].coin, 'BTC');
    const csv = await fetch(base + '/api/heatmap?format=csv&limit=1');
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.equal((await csv.text()).trim().split('\n').length, 2);
    assert.equal(calls, 1);
    for (const query of ['sort=bad', 'limit=0', 'minVolume=-1', 'format=xml', 'minVolume=']) {
      assert.equal((await fetch(base + '/api/heatmap?' + query)).status, 400, query);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
