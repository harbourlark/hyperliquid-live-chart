import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEmaSeries,
  candlesToCsv,
  computeChartIndicators,
  createLiveChartServer,
  mergeChartTrades,
  summariseChartTrades,
  toChartTrade,
  tradesToCsv,
} from '../dist/index.js';

const base = 1700000000;
const candles = Array.from({ length: 60 }, (_, i) => {
  const close = 100 + i;
  return { time: base + i * 60, open: close, high: close, low: close, close, volume: 2 };
});
const rawTrade = (i, patch = {}) => ({
  coin: '@107', hash: '0x' + i, px: String(10 + i), sz: '2', side: i % 2 ? 'A' : 'B',
  tid: i, time: (base + i) * 1000, users: ['buyer', 'seller'], ...patch,
});

describe('chart indicators, public trades and CSV', () => {
  it('calculates indicators and leaves warm-up periods empty', () => {
    const data = computeChartIndicators([...candles].reverse());
    assert.equal(data.ema20.length, 41);
    assert.equal(data.ema20[0].value, 109.5);
    assert.ok(Math.abs(data.ema20[1].value - 120 * (2 / 21) - 109.5 * (1 - 2 / 21)) < 1e-10);
    assert.equal(data.ema50[0].time, candles[49].time);
    assert.ok(Math.abs(data.bollinger.upper[0].value - (109.5 + 2 * Math.sqrt(33.25))) < 1e-10);
    assert.equal(data.rsi14.length, 46);
    assert.equal(data.rsi14[0].value, 100);

    const falling = candles.map((c, i) => ({ ...c, close: 200 - i }));
    assert.equal(computeChartIndicators(falling).rsi14.at(-1).value, 0);
    const flat = candles.map((c) => ({ ...c, close: 100 }));
    const f = computeChartIndicators(flat);
    assert.equal(f.rsi14.at(-1).value, 50);
    assert.equal(f.bollinger.upper.at(-1).value, 100);
    assert.equal(computeChartIndicators(candles.slice(0, 10)).ema20.length, 0);
    assert.throws(() => computeEmaSeries(candles, 0));
  });

  it('deduplicates reconnect snapshots and summarises buy and sell trades', () => {
    const trades = [0, 1, 2].map((i) => toChartTrade(rawTrade(i)));
    const merged = mergeChartTrades(trades.slice(0, 2), [trades[2], ...trades]);
    assert.deepEqual(merged.map((t) => t.tid), [2, 1, 0]);
    assert.equal(mergeChartTrades(merged, [], 2).length, 2);
    assert.equal('users' in merged[0], false);
    assert.deepEqual(summariseChartTrades(merged), {
      count: 3, buyValue: 44, sellValue: 22, totalValue: 66, deltaValue: 22,
      vwap: 11, firstTime: base * 1000, lastTime: (base + 2) * 1000,
    });
    assert.equal(summariseChartTrades([]).vwap, null);
  });

  it('exports timestamps, indicator columns and spreadsheet-safe CSV', () => {
    const csv = candlesToCsv(candles.slice(0, 21), 'BTC', '1m').trim().split('\n');
    assert.equal(csv.length, 22);
    assert.match(csv[0], /ema_20,ema_50,bollinger_upper_20/);
    assert.equal(csv[1].split(',')[0], new Date(base * 1000).toISOString());
    assert.equal(csv[1].split(',')[9], '');
    assert.equal(csv[20].split(',')[9], '109.5');
    assert.match(tradesToCsv([{ ...toChartTrade(rawTrade(0)), hash: '=1+1' }]), /'=1\+1/);
    assert.match(tradesToCsv([{ ...toChartTrade(rawTrade(0)), hash: 'a,"b"' }]), /"a,""b"""/);
  });

  it('serves indicator and trade endpoints in JSON and CSV and validates queries', async () => {
    const stub = {
      async getCandles() {
        return candles.map((c) => ({
          t: c.time * 1000, T: c.time * 1000 + 59999, s: '@107', i: '1m',
          o: String(c.open), h: String(c.high), l: String(c.low), c: String(c.close), v: String(c.volume), n: 1,
        }));
      },
      async getOrderBook() { return null; },
      async getPerpAssetContexts() { throw new Error('unused'); },
      async nameToCoin() { return '@107'; },
      async getRecentTrades({ coin }) {
        assert.equal(coin, '@107');
        return [rawTrade(0), rawTrade(1), rawTrade(2)];
      },
    };
    const server = await createLiveChartServer({ restClient: stub, htmlContent: '<html></html>' });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    try {
      const indicators = await (await fetch(baseUrl + '/api/indicators?coin=HYPE/USDC')).json();
      assert.equal(indicators.coin, '@107');
      assert.equal(indicators.indicators.ema50.length, 11);

      const trades = await (await fetch(baseUrl + '/api/trades?coin=HYPE/USDC&minValue=22&limit=1')).json();
      assert.deepEqual(trades.trades.map((t) => t.tid), [2]);
      assert.equal(trades.summary.buyValue, 24);

      for (const endpoint of ['/api/candles', '/api/trades']) {
        const res = await fetch(baseUrl + endpoint + '?coin=HYPE/USDC&format=csv');
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /^text\/csv/);
        assert.match(res.headers.get('content-disposition'), /attachment; filename="hyperliquid-.*\.csv"/);
        assert.ok((await res.text()).includes("@107"));
      }
      for (const query of [
        '/api/trades?limit=0', '/api/trades?limit=501', '/api/trades?limit=1.5',
        '/api/trades?minValue=-1', '/api/trades?minValue=', '/api/trades?minValue=Infinity',
        '/api/candles?format=xml', '/api/indicators?interval=2m', '/api/stream?trades=yes',
      ]) {
        assert.equal((await fetch(baseUrl + query)).status, 400, query);
      }
      for (const file of ['analytics.js', 'indicators.js']) {
        const res = await fetch(baseUrl + '/assets/' + file);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /^text\/javascript/);
        assert.doesNotMatch(await res.text(), /from ['"]@siebly/);
      }
      assert.equal((await fetch(baseUrl + '/assets/server.js')).status, 404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const { getRecentTrades, ...legacy } = stub;
    const legacyServer = await createLiveChartServer({ restClient: legacy, htmlContent: '' });
    await new Promise((resolve) => legacyServer.listen(0, '127.0.0.1', resolve));
    try {
      const res = await fetch('http://127.0.0.1:' + legacyServer.address().port + '/api/trades');
      assert.equal(res.status, 501);
    } finally {
      await new Promise((resolve) => legacyServer.close(resolve));
    }
  });
});
