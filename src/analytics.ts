import type { OrderBookLevel as HyperliquidOrderBookLevel } from '@siebly/hyperliquid-api';

export interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface OrderBookLevelInput {
  px: string | number;
  sz: string | number;
  n?: number;
}

export type AnyOrderBookLevel = HyperliquidOrderBookLevel | OrderBookLevelInput;

export interface OrderBookImbalance {
  bestBid: number | null;
  bestAsk: number | null;
  midPrice: number | null;
  spreadAbs: number | null;
  spreadBps: number | null;
  bidVolume: number;
  askVolume: number;
  bidNotional: number;
  askNotional: number;
  imbalanceRatio: number;
  levelsUsed: number;
}

export interface CandleSummary {
  count: number;
  firstTime: number;
  lastTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  changeAbs: number;
  changePct: number;
  totalVolume: number;
  vwap: number;
  averageRangePct: number;
}

export interface VwapPoint {
  time: number;
  value: number;
}

export type FundingDirection = 'longs-pay' | 'shorts-pay' | 'neutral';

export interface FundingAnalytics {
  hourlyRate: number;
  hourlyPct: number;
  dailyPct: number;
  annualisedPct: number;
  direction: FundingDirection;
  openInterestNotional: number | null;
}

function toFiniteNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function round(value: number, decimals = 6): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Compute top-of-book spread and cumulative bid/ask depth imbalance for a
 * Hyperliquid L2 order book snapshot.
 */
export function computeOrderBookImbalance(
  bids: readonly AnyOrderBookLevel[],
  asks: readonly AnyOrderBookLevel[],
  levels = 10,
): OrderBookImbalance {
  const depth = Math.max(1, Math.floor(Number.isFinite(levels) ? levels : 10));
  const topBids = bids.slice(0, depth);
  const topAsks = asks.slice(0, depth);

  let bidVolume = 0;
  let bidNotional = 0;
  let bestBid: number | null = null;

  for (const lvl of topBids) {
    const px = toFiniteNumber(lvl.px);
    const sz = toFiniteNumber(lvl.sz);
    if (px === null || sz === null || px <= 0 || sz < 0) continue;
    if (bestBid === null || px > bestBid) bestBid = px;
    bidVolume += sz;
    bidNotional += px * sz;
  }

  let askVolume = 0;
  let askNotional = 0;
  let bestAsk: number | null = null;

  for (const lvl of topAsks) {
    const px = toFiniteNumber(lvl.px);
    const sz = toFiniteNumber(lvl.sz);
    if (px === null || sz === null || px <= 0 || sz < 0) continue;
    if (bestAsk === null || px < bestAsk) bestAsk = px;
    askVolume += sz;
    askNotional += px * sz;
  }

  const midPrice =
    bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const spreadAbs =
    bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
  const spreadBps =
    spreadAbs !== null && midPrice !== null && midPrice > 0
      ? round((spreadAbs / midPrice) * 10_000, 4)
      : null;

  const totalVolume = bidVolume + askVolume;
  const imbalanceRatio =
    totalVolume > 0 ? round((bidVolume - askVolume) / totalVolume, 6) : 0;

  return {
    bestBid,
    bestAsk,
    midPrice: midPrice !== null ? round(midPrice, 6) : null,
    spreadAbs: spreadAbs !== null ? round(spreadAbs, 6) : null,
    spreadBps,
    bidVolume: round(bidVolume, 6),
    askVolume: round(askVolume, 6),
    bidNotional: round(bidNotional, 2),
    askNotional: round(askNotional, 2),
    imbalanceRatio,
    levelsUsed: Math.max(topBids.length, topAsks.length),
  };
}

/**
 * Summarise an array of Lightweight Charts OHLCV candles: period open/high/low/close,
 * change percentage, total volume, typical-price VWAP, and average bar range percentage.
 */
export function summariseCandles(candles: readonly ChartCandle[]): CandleSummary | null {
  if (candles.length === 0) return null;

  const sorted = [...candles].sort((a, b) => a.time - b.time);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  let high = -Infinity;
  let low = Infinity;
  let totalVolume = 0;
  let pvSum = 0;
  let rangePctSum = 0;
  let validRangeCount = 0;

  for (const bar of sorted) {
    if (bar.high > high) high = bar.high;
    if (bar.low < low) low = bar.low;
    const vol = Math.max(0, bar.volume);
    const typical = (bar.high + bar.low + bar.close) / 3;
    totalVolume += vol;
    pvSum += typical * vol;
    if (bar.low > 0) {
      rangePctSum += ((bar.high - bar.low) / bar.low) * 100;
      validRangeCount += 1;
    }
  }

  const changeAbs = last.close - first.open;
  const changePct = first.open > 0 ? (changeAbs / first.open) * 100 : 0;
  const vwap = totalVolume > 0 ? pvSum / totalVolume : (high + low + last.close) / 3;
  const averageRangePct = validRangeCount > 0 ? rangePctSum / validRangeCount : 0;

  return {
    count: sorted.length,
    firstTime: first.time,
    lastTime: last.time,
    open: first.open,
    high,
    low,
    close: last.close,
    changeAbs: round(changeAbs, 6),
    changePct: round(changePct, 4),
    totalVolume: round(totalVolume, 6),
    vwap: round(vwap, 6),
    averageRangePct: round(averageRangePct, 4),
  };
}

/**
 * Compute cumulative VWAP series formatted as { time, value } points ready
 * for TradingView Lightweight Charts LineSeries.setData().
 */
export function computeVwapSeries(candles: readonly ChartCandle[]): VwapPoint[] {
  if (candles.length === 0) return [];
  const sorted = [...candles].sort((a, b) => a.time - b.time);

  let cumulativePv = 0;
  let cumulativeVol = 0;
  const points: VwapPoint[] = [];

  for (const bar of sorted) {
    const vol = Math.max(0, bar.volume);
    const typical = (bar.high + bar.low + bar.close) / 3;
    cumulativePv += typical * vol;
    cumulativeVol += vol;
    const value = cumulativeVol > 0 ? cumulativePv / cumulativeVol : typical;
    points.push({
      time: bar.time,
      value: round(value, 6),
    });
  }

  return points;
}

/**
 * Convert Hyperliquid's hourly perpetual funding rate into daily and annualised
 * percentages (24h/day, 8,760h/year), plus optional open-interest notional.
 */
export function computeFundingAnnualised(
  hourlyFundingRate: number | string,
  markPx?: number | string,
  openInterest?: number | string,
): FundingAnalytics {
  const rate = toFiniteNumber(hourlyFundingRate) ?? 0;
  const mark = toFiniteNumber(markPx);
  const oi = toFiniteNumber(openInterest);

  const direction: FundingDirection =
    rate > 0 ? 'longs-pay' : rate < 0 ? 'shorts-pay' : 'neutral';

  const openInterestNotional =
    mark !== null && oi !== null && mark >= 0 && oi >= 0
      ? round(mark * oi, 2)
      : null;

  return {
    hourlyRate: rate,
    hourlyPct: round(rate * 100, 6),
    dailyPct: round(rate * 24 * 100, 4),
    annualisedPct: round(rate * 24 * 365 * 100, 2),
    direction,
    openInterestNotional,
  };
}
