import type { Candle } from '@siebly/hyperliquid-api';

export interface ComparisonMarket {
  coin: string;
  requestedCoin: string;
  candles: readonly Candle[];
}

export interface ComparisonPoint {
  /** Candle open time in seconds. */
  time: number;
  close: number;
  /** Closing price indexed to 100 at the first shared timestamp. */
  index: number;
}

export interface ComparisonSeries {
  coin: string;
  requestedCoin: string;
  changePct: number;
  relativePct: number;
  maxDrawdownPct: number;
  /** Sample standard deviation of log returns between consecutive intervals, not annualised. */
  volatilityPct: number | null;
  correlation: number | null;
  beta: number | null;
  availableCandles: number;
  points: ComparisonPoint[];
}

export interface MarketComparison {
  benchmark: string;
  alignedBars: number;
  availableUnionBars: number;
  points: { time: number }[];
  series: ComparisonSeries[];
}

export class ComparisonError extends Error {}

function valid(c: Candle): boolean {
  return Number.isFinite(c.t) && Number.isFinite(Number(c.c)) && Number(c.c) > 0;
}

function mean(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function covariance(a: readonly number[], b: readonly number[]): number {
  const ma = mean(a), mb = mean(b);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - ma) * (b[i] - mb);
  return sum / (a.length - 1);
}

/**
 * Compare markets on timestamps shared by all series. The first market is the
 * benchmark. Prices are never carried forward across missing candles.
 */
export function compareMarkets(
  markets: readonly ComparisonMarket[],
  intervalMs: number,
): MarketComparison {
  if (markets.length < 2) throw new ComparisonError('At least two markets are required.');
  const maps = markets.map((market) => {
    const map = new Map<number, number>();
    for (const c of market.candles) {
      if (valid(c)) map.set(Math.floor(c.t / 1000), Number(c.c));
    }
    return map;
  });
  for (let i = 0; i < maps.length; i++) {
    if (maps[i].size === 0) throw new ComparisonError('No usable candles for ' + markets[i].coin + '.');
  }
  const times = [...maps[0].keys()].filter((t) => maps.every((m) => m.has(t))).sort((a, b) => a - b);
  if (times.length < 2) {
    throw new ComparisonError('The selected markets have fewer than two shared candles. Try a different interval or more bars.');
  }
  const union = new Set<number>();
  for (const m of maps) for (const t of m.keys()) union.add(t);

  // Use only consecutive intervals so gaps do not distort per-interval statistics.
  const returnIndexes: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const consecutive = (times[i] - times[i - 1]) * 1000 === intervalMs;
    if (consecutive) returnIndexes.push(i);
  }
  const prices = maps.map((m) => times.map((t) => m.get(t)!));
  const returns = prices.map((p) => returnIndexes.map((i) => Math.log(p[i] / p[i - 1])));
  const changes = prices.map((p) => (p[p.length - 1] / p[0] - 1) * 100);

  const series = markets.map((market, m): ComparisonSeries => {
    const p = prices[m], r = returns[m];
    let peak = p[0], drawdown = 0;
    for (const value of p) {
      peak = Math.max(peak, value);
      drawdown = Math.min(drawdown, (value / peak - 1) * 100);
    }
    let volatilityPct: number | null = null;
    let correlation: number | null = null;
    let beta: number | null = null;
    if (r.length >= 2) {
      const variance = covariance(r, r);
      const baseVariance = covariance(returns[0], returns[0]);
      const cov = covariance(r, returns[0]);
      volatilityPct = Math.sqrt(Math.max(0, variance)) * 100;
      if (baseVariance > 0) beta = cov / baseVariance;
      if (variance > 0 && baseVariance > 0) {
        correlation = Math.max(-1, Math.min(1, cov / Math.sqrt(variance * baseVariance)));
      }
    }
    return {
      coin: market.coin,
      requestedCoin: market.requestedCoin,
      changePct: changes[m],
      relativePct: (p[p.length - 1] / p[0]) / (prices[0][prices[0].length - 1] / prices[0][0]) * 100 - 100,
      maxDrawdownPct: drawdown,
      volatilityPct,
      correlation,
      beta,
      availableCandles: maps[m].size,
      points: times.map((time, i) => ({ time, close: p[i], index: p[i] / p[0] * 100 })),
    };
  });
  return { benchmark: markets[0].coin, alignedBars: times.length, availableUnionBars: union.size, points: times.map((time) => ({ time })), series };
}

function csvCell(value: string | number): string {
  const text = String(value);
  // Prevent spreadsheet formulae in text cells.
  const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export function comparisonToCsv(data: MarketComparison): string {
  const rows: (string | number)[][] = [['time_utc', 'coin', 'close', 'index_100']];
  for (let i = 0; i < data.points.length; i++) {
    for (const s of data.series) {
      const p = s.points[i];
      rows.push([new Date(p.time * 1000).toISOString(), s.coin, p.close, p.index]);
    }
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
