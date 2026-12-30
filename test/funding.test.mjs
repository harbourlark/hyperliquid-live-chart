import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveChartServer, fundingHistoryToCsv, loadFundingHistory } from '../dist/index.js';

describe('funding history', () => {
  it('paginates, sorts and summarises hourly and daily funding', async () => {
    const start = Date.UTC(2026, 11, 1);
    const all = Array.from({ length: 720 }, (_, i) => ({
      coin: 'BTC', time: start + i * 3600000,
      fundingRate: i % 2 === 0 ? '0.0001' : '-0.0002', premium: '0.00001',
    }));
    const calls = [];
    const client = {
      async getFundingHistory(params) {
        calls.push(params);
        const page = all.filter(r => r.time >= params.startTime && r.time <= params.endTime).slice(0, 500);
        return page.reverse();
      },
    };
    const data = await loadFundingHistory(client, 'BTC', start, start + 30 * 86400000);
    assert.equal(calls.length, 2);
    assert.equal(data.complete, true);
    assert.equal(data.points.length, 720);
    assert.equal(data.daily.length, 30);
    assert.equal(data.summary.positive, 360);
    assert.equal(data.summary.negative, 360);
    assert.ok(Math.abs(data.summary.cumulativeFundingRate - (-0.036)) < 1e-10);
    assert.ok(Math.abs(data.summary.annualisedFundingRate - (-0.00005 * 8760)) < 1e-10);
    assert.equal(fundingHistoryToCsv(data).trim().split('\n').length, 721);
  });

  it('serves perpetual funding and handles spot and invalid requests', async () => {
    const requests = [];
    const server = await createLiveChartServer({
      htmlContent: '<html></html>',
      restClient: {
        async getCandles() { return []; },
        async getOrderBook() { return null; },
        async getPerpAssetContexts() { throw new Error('unused'); },
        async nameToCoin(name) { return name === 'HYPE/USDC' ? '@107' : name; },
        async getFundingHistory(params) {
          requests.push(params);
          return [{ coin: params.coin, time: params.endTime - 1000, fundingRate: '0.00001', premium: '0' }];
        },
      },
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
      const response = await fetch(base + '/api/funding?coin=xyz:TSLA&days=14&end=2026-12-01T00:00:00Z');
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.coin, 'xyz:TSLA');
      assert.equal(data.endTime, Date.parse('2026-12-01T00:00:00Z'));
      const csv = await fetch(base + '/api/funding?coin=BTC&format=csv&group=day');
      assert.match(await csv.text(), /^date,count,funding_rate,average_funding_rate/);
      const spot = await (await fetch(base + '/api/funding?coin=HYPE%2FUSDC')).json();
      assert.equal(spot.supported, false);
      assert.equal(requests.length, 2);
      for (const query of ['days=0', 'days=31', 'days=1.5', 'group=week', 'format=xml', 'end=bad', 'end=2026-02-30T00:00:00Z']) {
        assert.equal((await fetch(base + '/api/funding?' + query)).status, 400, query);
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
