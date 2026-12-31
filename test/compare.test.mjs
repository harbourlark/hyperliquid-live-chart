import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { compareMarkets, comparisonToCsv, createLiveChartServer } from '../dist/index.js';

const hour = 3600000;
function series(coin, closes, start = Date.UTC(2026, 11, 1)) {
  return closes.map((c, i) => ({
    s: coin, i: '1h', t: start + i * hour, T: start + (i + 1) * hour - 1,
    o: String(c), h: String(c), l: String(c), c: String(c), v: '1', n: 1,
  }));
}
const market = (coin, closes) => ({ coin, requestedCoin: coin, candles: series(coin, closes) });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, String(a) + ' != ' + String(b));

describe('market comparison', () => {
  it('aligns shared timestamps and calculates benchmark statistics', () => {
    const btc = market('BTC', [100, 110, 110, 99, 121]);
    const eth = market('ETH', [5, 10, 10, 9, 12.1]);
    eth.candles.shift();
    const data = compareMarkets([btc, eth], hour);
    assert.equal(data.alignedBars, 4);
    assert.equal(data.availableUnionBars, 5);
    assert.equal(data.series[0].points[0].index, 100);
    close(data.series[0].changePct, 10);
    close(data.series[1].changePct, 21);
    close(data.series[1].relativePct, 10);
    close(data.series[0].maxDrawdownPct, -10);
    close(data.series[0].correlation, 1);
    close(data.series[0].beta, 1);
    assert.equal(comparisonToCsv(data).trim().split(String.fromCharCode(10)).length, 9);
  });

  it('returns undefined statistics for constant benchmarks and handles gaps', () => {
    const a = market('BTC', [10, 10, 10, 10, 10]);
    const b = market('ETH', [20, 21, 22, 23, 24]);
    const data = compareMarkets([a, b], hour);
    assert.equal(data.series[1].correlation, null);
    assert.equal(data.series[1].beta, null);
    close(data.series[0].volatilityPct, 0);
    const gap = compareMarkets([market('BTC', [10, 11, 12]), { ...b, candles: [b.candles[0], b.candles[2]] }], hour);
    assert.equal(gap.series[0].volatilityPct, null);
    assert.throws(() => compareMarkets([a, market('ETH', [])], hour), /No usable candles/);
  });

  it('serves the comparison page, JSON, CSV and validation errors', async () => {
    const start = Math.floor(Date.now() / hour) * hour - 5 * hour;
    let calls = 0;
    const server = await createLiveChartServer({
      htmlContent: '<html></html>',
      restClient: {
        async getCandles(p) {
          calls++;
          if (p.coin === 'FAIL') throw new Error('upstream unavailable');
          return series(p.coin, [100, 102, 101, 104, 105, 200], start);
        },
        async getOrderBook() { return null; },
        async getPerpAssetContexts() { throw new Error('unused'); },
        async nameToCoin(name) {
          if (name === 'UNKNOWN') throw new RangeError('unknown');
          return name === 'HYPE/USDC' ? '@107' : name;
        },
      },
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
      const page = await fetch(base + '/compare');
      assert.equal(page.status, 200);
      const html = await page.text();
      const script = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(script);
      new vm.Script(script[1]);

      const q = '/api/compare?coins=BTC,HYPE%2FUSDC&interval=1h&bars=10';
      const r = await fetch(base + q);
      assert.equal(r.status, 200);
      const data = await r.json();
      assert.equal(data.comparison.alignedBars, 5);
      assert.equal(data.comparison.series[1].coin, '@107');
      const csv = await fetch(base + q + '&format=csv');
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      assert.equal((await csv.text()).trim().split(String.fromCharCode(10)).length, 11);
      assert.equal(calls, 2);

      const open = await (await fetch(base + q + '&closed=false')).json();
      assert.equal(open.comparison.alignedBars, 6);
      const partial = await (await fetch(base + '/api/compare?coins=BTC,ETH,FAIL')).json();
      assert.equal(partial.comparison.series.length, 2);
      assert.equal(partial.failures[0].requestedCoin, 'FAIL');
      assert.equal((await fetch(base + '/api/compare?coins=FAIL,BTC')).status, 502);
      for (const query of ['coins=BTC', 'coins=BTC,', 'coins=BTC,btc', 'coins=HYPE%2FUSDC,@107', 'coins=BTC,UNKNOWN', 'bars=1', 'bars=501', 'bars=2.5', 'closed=yes', 'interval=bad', 'format=xml', 'coins=A,B,C,D,E,F,G']) {
        assert.equal((await fetch(base + '/api/compare?' + query)).status, 400, query);
      }
      const main = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
      assert.match(main, /id="compare-link"/);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
