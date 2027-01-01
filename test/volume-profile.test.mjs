import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { computeVolumeProfile, volumeProfileToCsv, createLiveChartServer } from '../dist/index.js';

const hour = 3600000;
function candle(t, l, h, v, o = l, c = h) {
  return { s: 'BTC', i: '1h', t, T: t + hour - 1, l: String(l), h: String(h), o: String(o), c: String(c), v: String(v), n: 10 };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, String(a) + ' != ' + String(b));

it('distributes candle volume across prices and calculates the value area', () => {
  const t = Date.UTC(2026, 11, 1);
  const p = computeVolumeProfile([
    candle(t, 100, 110, 10),
    candle(t + hour, 102, 104, 30, 104, 102),
  ], { bins: 5, valueAreaPercent: 70 });
  assert.deepEqual(p.bins.map(b => b.volume), [2, 32, 2, 2, 2]);
  near(p.totalVolume, 40);
  near(p.pointOfControl, 103);
  near(p.valueAreaLow, 102);
  near(p.valueAreaHigh, 104);
  near(p.actualValueAreaPercent, 80);
  near(p.estimatedNotional, 10 * 105 + 30 * 103);
  near(p.bins.reduce((s, b) => s + b.fallingCandleVolume, 0), 30);
  near(p.bins.reduce((s, b) => s + b.estimatedTrades, 0), 20);
  assert.equal(p.lastCloseLocation, 'inside');
  assert.equal(volumeProfileToCsv(p).trim().split('\n').length, 6);
});

it('handles constant prices, empty data, zero volume and invalid candles', () => {
  const t = Date.UTC(2026, 11, 1);
  const constant = computeVolumeProfile([candle(t, 5, 5, 3, 5, 5), candle(t + hour, 8, 2, 1)]);
  assert.equal(constant.bins.length, 1);
  assert.equal(constant.pointOfControl, 5);
  assert.equal(constant.bins[0].flatCandleVolume, 3);
  assert.equal(constant.ignoredCandles, 1);
  assert.equal(computeVolumeProfile([]).pointOfControl, null);
  const zero = computeVolumeProfile([candle(t, 1, 2, 0)]);
  assert.equal(zero.valueAreaLow, null);
  const replaced = computeVolumeProfile([candle(t, 1, 2, 4), candle(t, 1, 2, 6)]);
  near(replaced.totalVolume, 6);
  assert.throws(() => computeVolumeProfile([], { bins: 2 }), RangeError);
});

it('serves the volume profile page, JSON, CSV and validation errors', async () => {
  const start = Math.floor(Date.now() / hour) * hour;
  let calls = 0;
  const server = await createLiveChartServer({
    htmlContent: '<html></html>',
    restClient: {
      async getCandles() {
        calls++;
        return [candle(start - 2 * hour, 100, 110, 10), candle(start - hour, 105, 115, 20), candle(start, 100, 200, 100)];
      },
      async getOrderBook() { return null; },
      async getPerpAssetContexts() { throw new Error('unused'); },
      async nameToCoin(name) { return name; },
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const first = await (await fetch(base + '/api/volume-profile?coin=BTC')).json();
    assert.equal(first.profile.candleCount, 2);
    near(first.profile.totalVolume, 30);
    const csv = await fetch(base + '/api/volume-profile?coin=BTC&bins=10&format=csv');
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.equal((await csv.text()).trim().split('\n').length, 11);
    assert.equal(calls, 1);
    const open = await (await fetch(base + '/api/volume-profile?coin=BTC&closed=false')).json();
    near(open.profile.totalVolume, 130);
    for (const query of ['bins=4', 'bars=0', 'bars=1.5', 'valueArea=101', 'closed=x', 'format=xml', 'interval=bad', 'coin=']) {
      const r = await fetch(base + '/api/volume-profile?' + query);
      assert.equal(r.status, 400, query);
    }
    const page = await fetch(base + '/volume-profile');
    assert.equal(page.status, 200);
    for (const name of ['volume-profile.html', 'index.html']) {
      const html = await fs.readFile(new URL('../public/' + name, import.meta.url), 'utf8');
      for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
        if (!match[1].includes('src') && !match[1].includes('module')) new vm.Script(match[2]);
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
