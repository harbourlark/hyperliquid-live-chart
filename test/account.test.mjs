import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { accountFillsToCsv, loadAccountChart, createLiveChartServer } from '../dist/index.js';

const hour = 3600000;
const user = '0x1111111111111111111111111111111111111111';

function fixture(coin = 'BTC') {
  const current = Math.floor(Date.now() / hour) * hour;
  const start = current - 2 * hour;
  const calls = [];
  const fill = (id, time, side = 'B', px = '100', sz = '2', extra = {}) => ({
    coin, time, tid: id, oid: id + 1000, hash: '0xabc', side, px, sz,
    dir: side === 'B' ? 'Open Long' : 'Close Long', closedPnl: side === 'A' ? '4' : '0',
    startPosition: '0', crossed: true, fee: '0', feeToken: 'USDC', ...extra,
  });
  let fills = [
    fill(1, start + 10, 'B', '100', '2'),
    fill(2, start + 20, 'B', '110', '1'),
    fill(3, start + hour + 10, 'A', '112', '1'),
    fill(4, start + hour + 20, 'B', '1', '1', { coin: 'OTHER' }),
  ];
  const order = {
    coin, oid: 10, side: 'A', limitPx: '120', sz: '2', origSz: '2', timestamp: start,
    orderType: 'Limit', reduceOnly: true, isTrigger: false, isPositionTpsl: false,
    triggerCondition: '', triggerPx: '0',
    children: [{
      coin, oid: 11, side: 'A', limitPx: '89', sz: '2', origSz: '2', timestamp: start,
      orderType: 'Stop Market', reduceOnly: true, isTrigger: true, isPositionTpsl: false,
      triggerCondition: 'Price below 90', triggerPx: '90',
    }],
  };
  const client = {
    async nameToCoin(name) {
      if (name === 'UNKNOWN') throw new RangeError('unknown');
      return coin;
    },
    async resolveAsset() {
      return { canonicalName: coin, kind: coin.includes(':') ? 'hip3' : coin.startsWith('@') || coin.includes('/') ? 'spot' : 'perp', assetId: 0 };
    },
    async getCandles(p) {
      calls.push(['candles', p]);
      return [0, 1, 2].map(i => ({
        s: coin, i: p.interval, t: start + i * hour, T: start + (i + 1) * hour - 1,
        o: '100', c: '105', h: '120', l: '90', v: '10', n: 2,
      }));
    },
    async getOrderBook() { return null; },
    async getPerpAssetContexts() { throw new Error('unused'); },
    async getPerpAccountSummary(p) {
      calls.push(['position', p]);
      return { assetPositions: [{ type: 'oneWay', position: {
        coin, szi: '-2', entryPx: '105', liquidationPx: null, positionValue: '210',
        unrealizedPnl: '-3', marginUsed: '21', leverage: { type: 'cross', value: 10 },
      } }] };
    },
    async getFrontendOpenOrders(p) {
      calls.push(['orders', p]);
      return [order, ...order.children, { ...order, oid: 99, coin: 'OTHER', children: [] }];
    },
    async getUserFillsByTime(p) {
      calls.push(['fills', p]);
      return fills.filter(f => f.time >= p.startTime && f.time <= p.endTime)
        .sort((a, b) => b.time - a.time).slice(0, 2000);
    },
    async getUserFundingHistory(p) {
      calls.push(['funding', p]);
      return [
        { time: start + 100, hash: '0x0', delta: { type: 'funding', coin, usdc: '-1.5', fundingRate: '0.0001', szi: '-2', nSamples: null } },
        { time: start + 100, hash: '0x0', delta: { type: 'funding', coin: 'OTHER', usdc: '20', fundingRate: '0.0001', szi: '1', nSamples: null } },
      ].filter(f => f.time >= p.startTime && f.time <= p.endTime);
    },
    async getSpotBalances(p) {
      calls.push(['spot', p]);
      return { balances: [{ coin: 'HYPE', token: 1, total: '12', hold: '2', entryNtl: '100' }] };
    },
    async getSpotMetadata() {
      return {
        universe: [{ name: '@107', index: 107, tokens: [1, 0], isCanonical: false }],
        tokens: [{ index: 0, name: 'USDC' }, { index: 1, name: 'HYPE' }],
      };
    },
  };
  return {
    client, calls, start, current, fill,
    setFills(value) { fills = value; },
    options: { user, coin, kind: coin.includes(':') ? 'hip3' : coin.startsWith('@') ? 'spot' : 'perp', interval: '1h', intervalMs: hour, bars: 3, endTime: current + hour / 2 },
  };
}

it('combines market fills, positions, nested orders and funding and exports CSV', async () => {
  const f = fixture('xyz:TSLA');
  const d = await loadAccountChart(f.client, f.options);
  assert.equal(d.position.side, 'short');
  assert.equal(d.position.liquidationPrice, null);
  assert.deepEqual(f.calls.find(c => c[0] === 'position')[1], { user, dex: 'xyz' });
  assert.deepEqual(f.calls.find(c => c[0] === 'orders')[1], { user, dex: 'xyz' });
  assert.equal(d.fills.length, 3);
  assert.deepEqual(d.fills.map(x => x.candleTime), [f.start, f.start, f.start + hour]);
  assert.deepEqual(d.orders.map(o => [o.orderId, o.parentOrderId]), [[10, null], [11, 10]]);
  assert.equal(d.orders[1].triggerPrice, 90);
  assert.equal(d.summary.buySize, 3);
  assert.equal(d.summary.averageBuyPrice, 310 / 3);
  assert.equal(d.summary.averageSellPrice, 112);
  assert.equal(d.summary.closedPnl, 4);
  assert.equal(d.summary.netFunding, -1.5);
  assert.deepEqual(d.history, { fillsComplete: true, fundingComplete: true });
  const csv = accountFillsToCsv(d).trim().split('\n');
  assert.equal(csv.length, 4);
  d.fills[0].direction = '=1+1';
  assert.match(accountFillsToCsv(d), /"'=1\+1"/);
});

it('loads spot balances without requesting perpetual account or funding data', async () => {
  const f = fixture('@107');
  const d = await loadAccountChart(f.client, f.options);
  assert.deepEqual(d.spotBalances, [
    { token: 'HYPE', total: '12', hold: '2' },
    { token: 'USDC', total: '0', hold: '0' },
  ]);
  assert.equal(d.position, null);
  assert.equal(f.calls.some(c => c[0] === 'position' || c[0] === 'funding'), false);
});

it('paginates newest fills first, deduplicates timestamp boundaries and reports truncation', async () => {
  const f = fixture();
  const fills = Array.from({ length: 4100 }, (_, i) => f.fill(i + 1, f.start + Math.floor(i / 2) * 1000));
  f.setFills(fills);
  const full = await loadAccountChart(f.client, f.options);
  assert.equal(full.fills.length, 4100);
  assert.equal(new Set(full.fills.map(x => x.tradeId)).size, 4100);
  assert.equal(full.history.fillsComplete, true);
  const limited = await loadAccountChart(f.client, { ...f.options, maxPages: 1 });
  assert.equal(limited.fills.length, 2000);
  assert.equal(limited.fills.at(-1).tradeId, 4100);
  assert.equal(limited.history.fillsComplete, false);
});

it('serves the account page and cached JSON and CSV, rejects invalid requests and retries failures', async () => {
  const f = fixture();
  const server = await createLiveChartServer({ htmlContent: '<html></html>', restClient: f.client, testnet: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const query of [
      '', 'user=bad', 'user=' + user + '&bars=501', 'user=' + user + '&interval=bad',
      'user=' + user + '&format=xml', 'user=' + user + '&coin=UNKNOWN',
      'user=' + user + '&user=' + user,
    ]) {
      assert.equal((await fetch(base + '/api/account?' + query)).status, 400, query);
    }
    assert.equal(f.calls.length, 0);
    const original = f.client.getPerpAccountSummary;
    f.client.getPerpAccountSummary = async () => { throw new Error('upstream unavailable'); };
    const url = base + '/api/account?user=' + user + '&coin=BTC&interval=1h&bars=3';
    assert.equal((await fetch(url)).status, 502);
    f.client.getPerpAccountSummary = original;
    const r = await fetch(url);
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.equal(d.testnet, true);
    assert.equal(d.fills.length, 3);
    const count = f.calls.length;
    const csv = await fetch(url + '&format=csv');
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.equal((await csv.text()).trim().split('\n').length, 4);
    assert.equal(f.calls.length, count);
    const page = await fetch(base + '/account');
    assert.equal(page.status, 200);
    const html = await fs.readFile(new URL('../public/account.html', import.meta.url), 'utf8');
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) new vm.Script(match[2]);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
