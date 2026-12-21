import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOrderBookImbalance,
  summariseCandles,
  computeVwapSeries,
  computeFundingAnnualised,
} from '../dist/analytics.js';
import {
  createLiveChartServer,
  isSupportedInterval,
  normaliseCoin,
  parseCliArgs,
  toChartCandle,
} from '../dist/index.js';

describe('hyperliquid-live-chart/analytics', () => {
  it('computes L2 order book spread and bid-heavy imbalance', () => {
    const bids = [
      { px: '100.0', sz: '6', n: 2 },
      { px: '99.5', sz: '4', n: 1 },
    ];
    const asks = [
      { px: '100.2', sz: '2', n: 1 },
      { px: '100.5', sz: '3', n: 2 },
    ];
    const res = computeOrderBookImbalance(bids, asks, 10);
    assert.equal(res.bestBid, 100);
    assert.equal(res.bestAsk, 100.2);
    assert.equal(res.midPrice, 100.1);
    assert.equal(res.spreadAbs, 0.2);
    assert.ok(res.spreadBps !== null && res.spreadBps > 19.9 && res.spreadBps < 20.1);
    assert.equal(res.bidVolume, 10);
    assert.equal(res.askVolume, 5);
    assert.ok(Math.abs(res.imbalanceRatio - 1 / 3) < 0.0001);
    assert.equal(res.levelsUsed, 2);
  });

  it('handles empty order books safely', () => {
    const res = computeOrderBookImbalance([], [], 5);
    assert.equal(res.bestBid, null);
    assert.equal(res.bestAsk, null);
    assert.equal(res.midPrice, null);
    assert.equal(res.spreadBps, null);
    assert.equal(res.imbalanceRatio, 0);
  });

  it('respects custom depth limit when computing imbalance', () => {
    const bids = [
      { px: '100', sz: '1' },
      { px: '99', sz: '50' },
    ];
    const asks = [
      { px: '101', sz: '1' },
      { px: '102', sz: '50' },
    ];
    const res = computeOrderBookImbalance(bids, asks, 1);
    assert.equal(res.bidVolume, 1);
    assert.equal(res.askVolume, 1);
    assert.equal(res.imbalanceRatio, 0);
    assert.equal(res.levelsUsed, 1);
  });

  it('summarises unsorted OHLCV candles accurately', () => {
    const candles = [
      { time: 1700000060, open: 102, high: 105, low: 101, close: 104, volume: 20 },
      { time: 1700000000, open: 100, high: 103, low: 99, close: 102, volume: 10 },
    ];
    const summary = summariseCandles(candles);
    assert.ok(summary);
    assert.equal(summary.count, 2);
    assert.equal(summary.firstTime, 1700000000);
    assert.equal(summary.lastTime, 1700000060);
    assert.equal(summary.open, 100);
    assert.equal(summary.high, 105);
    assert.equal(summary.low, 99);
    assert.equal(summary.close, 104);
    assert.equal(summary.changeAbs, 4);
    assert.equal(summary.changePct, 4);
    assert.equal(summary.totalVolume, 30);
    assert.ok(summary.vwap > 102 && summary.vwap < 104);
    assert.ok(summary.averageRangePct > 3);
  });

  it('returns null for empty candle summary', () => {
    assert.equal(summariseCandles([]), null);
  });

  it('computes Lightweight Charts compatible VWAP series', () => {
    const candles = [
      { time: 200, open: 102, high: 108, low: 102, close: 105, volume: 30 },
      { time: 100, open: 100, high: 103, low: 97, close: 100, volume: 10 },
    ];
    const points = computeVwapSeries(candles);
    assert.equal(points.length, 2);
    assert.equal(points[0].time, 100);
    assert.equal(points[0].value, 100);
    assert.equal(points[1].time, 200);
    assert.equal(points[1].value, 103.75);
  });

  it('computes annualised Hyperliquid hourly funding and OI notional', () => {
    const positive = computeFundingAnnualised('0.0000125', '100000', '250');
    assert.equal(positive.direction, 'longs-pay');
    assert.equal(positive.hourlyPct, 0.00125);
    assert.equal(positive.dailyPct, 0.03);
    assert.equal(positive.annualisedPct, 10.95);
    assert.equal(positive.openInterestNotional, 25_000_000);

    const negative = computeFundingAnnualised(-0.0001);
    assert.equal(negative.direction, 'shorts-pay');
    assert.equal(negative.openInterestNotional, null);

    const neutral = computeFundingAnnualised(0);
    assert.equal(neutral.direction, 'neutral');
  });
});

describe('server helpers and CLI parsing', () => {
  it('validates intervals and normalises coin symbols', () => {
    assert.equal(isSupportedInterval('1m'), true);
    assert.equal(isSupportedInterval('1M'), true);
    assert.equal(isSupportedInterval('2m'), false);
    assert.equal(normaliseCoin('  eth! '), 'ETH');
    assert.equal(normaliseCoin(''), 'BTC');
    assert.equal(normaliseCoin(undefined, 'HYPE'), 'HYPE');
  });

  it('converts Hyperliquid SDK Candle into Lightweight Charts bar', () => {
    const bar = toChartCandle({
      t: 1700000000000,
      T: 1700000059999,
      s: 'BTC',
      i: '1m',
      o: '90000.5',
      c: '90100.25',
      h: '90200',
      l: '89950',
      v: '12.5',
      n: 42,
    });
    assert.deepEqual(bar, {
      time: 1700000000,
      open: 90000.5,
      high: 90200,
      low: 89950,
      close: 90100.25,
      volume: 12.5,
    });
  });

  it('parses CLI flags including --flag=value and rejects invalid ports', () => {
    const cfg = parseCliArgs(['--port=4040', '--host=0.0.0.0', '--testnet'], {});
    assert.equal(cfg.port, 4040);
    assert.equal(cfg.host, '0.0.0.0');
    assert.equal(cfg.testnet, true);
    assert.equal(cfg.showHelp, false);
    assert.equal(cfg.showVersion, false);

    assert.throws(() => parseCliArgs(['--port=99999'], {}), /Invalid --port/);
    assert.throws(() => parseCliArgs(['--port', 'abc'], {}), /Invalid --port/);
  });
});

describe('HTTP endpoints (zero-network stubbed RestClient)', () => {
  it('serves /api/health, /api/candles, /api/analytics, and 404 cleanly', async () => {
    const stubRestClient = {
      async getCandles() {
        return [
          { t: 1700000000000, T: 1700000059999, s: 'BTC', i: '1m', o: '100', h: '105', l: '99', c: '104', v: '10', n: 5 },
          { t: 1700000060000, T: 1700000119999, s: 'BTC', i: '1m', o: '104', h: '108', l: '103', c: '106', v: '20', n: 8 },
        ];
      },
      async getOrderBook() {
        return {
          coin: 'BTC',
          time: 1700000120000,
          levels: [
            [{ px: '105.9', sz: '5', n: 2 }],
            [{ px: '106.1', sz: '3', n: 1 }],
          ],
        };
      },
      async getPerpAssetContexts() {
        return [
          { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 50 }] },
          [{ funding: '0.0000125', markPx: '106.0', openInterest: '1000', oraclePx: '106.0', dayNtlVlm: '1000000', prevDayPx: '100', midPx: '106.0', impactPxs: ['105.9', '106.1'], premium: '0', dayBaseVlm: '9000' }],
        ];
      },
    };

    const server = await createLiveChartServer({
      testnet: false,
      restClient: stubRestClient,
      htmlContent: '<html><body>lightweight-charts</body></html>',
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const health = await (await fetch(`${baseUrl}/api/health`)).json();
      assert.deepEqual(health, { ok: true, testnet: false });

      const candles = await (await fetch(`${baseUrl}/api/candles?coin=btc&interval=1m&bars=20`)).json();
      assert.equal(candles.coin, 'BTC');
      assert.equal(candles.candles.length, 2);

      const analytics = await (await fetch(`${baseUrl}/api/analytics?coin=btc&interval=1m&bars=20&levels=5`)).json();
      assert.equal(analytics.coin, 'BTC');
      assert.equal(analytics.summary.count, 2);
      assert.equal(analytics.vwapPoints.length, 2);
      assert.equal(analytics.orderBook.bestBid, 105.9);
      assert.equal(analytics.orderBook.bestAsk, 106.1);
      assert.equal(analytics.funding.direction, 'longs-pay');
      assert.equal(analytics.funding.annualisedPct, 10.95);

      const notFound = await fetch(`${baseUrl}/api/unknown`);
      assert.equal(notFound.status, 404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
