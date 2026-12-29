import type { Trade } from '@siebly/hyperliquid-api';
import { computeVwapSeries, type ChartCandle, type VwapPoint } from './analytics.js';

export type IndicatorPoint = VwapPoint;

export interface ChartIndicators {
  ema20: IndicatorPoint[];
  ema50: IndicatorPoint[];
  bollinger: {
    upper: IndicatorPoint[];
    middle: IndicatorPoint[];
    lower: IndicatorPoint[];
  };
  rsi14: IndicatorPoint[];
  vwap: IndicatorPoint[];
}

export type ChartTrade = Omit<Trade, 'side' | 'users'> & {
  side: 'buy' | 'sell';
  value: number;
};

export interface TradeSummary {
  count: number;
  buyValue: number;
  sellValue: number;
  totalValue: number;
  deltaValue: number;
  vwap: number | null;
  firstTime: number | null;
  lastTime: number | null;
}

function orderedCandles(candles: readonly ChartCandle[]): ChartCandle[] {
  const byTime = new Map<number, ChartCandle>();
  for (const c of candles) {
    if ([c.time, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite)) byTime.set(c.time, c);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Exponential moving average of closes, seeded with the first period's simple average. */
export function computeEmaSeries(candles: readonly ChartCandle[], period: number): IndicatorPoint[] {
  if (!Number.isInteger(period) || period < 1) throw new RangeError('EMA period must be a positive integer.');
  const bars = orderedCandles(candles);
  if (bars.length < period) return [];
  const alpha = 2 / (period + 1);
  let ema = bars.slice(0, period).reduce((sum, c) => sum + c.close, 0) / period;
  const points: IndicatorPoint[] = [{ time: bars[period - 1].time, value: ema }];
  for (let i = period; i < bars.length; i++) {
    ema += alpha * (bars[i].close - ema);
    points.push({ time: bars[i].time, value: ema });
  }
  return points;
}

/** EMA 20 and 50, Bollinger Bands (20 closes, 2 population standard deviations), Wilder's RSI 14 and VWAP. */
export function computeChartIndicators(candles: readonly ChartCandle[]): ChartIndicators {
  const bars = orderedCandles(candles);
  const bollinger: ChartIndicators['bollinger'] = { upper: [], middle: [], lower: [] };
  for (let i = 19; i < bars.length; i++) {
    const window = bars.slice(i - 19, i + 1);
    const mean = window.reduce((sum, c) => sum + c.close, 0) / 20;
    const deviation = Math.sqrt(window.reduce((sum, c) => sum + (c.close - mean) ** 2, 0) / 20);
    const time = bars[i].time;
    bollinger.upper.push({ time, value: mean + 2 * deviation });
    bollinger.middle.push({ time, value: mean });
    bollinger.lower.push({ time, value: mean - 2 * deviation });
  }

  const rsi14: IndicatorPoint[] = [];
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < bars.length; i++) {
    const change = bars[i].close - bars[i - 1].close;
    if (i <= 14) {
      gain += Math.max(change, 0) / 14;
      loss += Math.max(-change, 0) / 14;
    } else {
      gain = (gain * 13 + Math.max(change, 0)) / 14;
      loss = (loss * 13 + Math.max(-change, 0)) / 14;
    }
    if (i >= 14) {
      const value = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
      rsi14.push({ time: bars[i].time, value });
    }
  }

  return {
    ema20: computeEmaSeries(bars, 20),
    ema50: computeEmaSeries(bars, 50),
    bollinger,
    rsi14,
    vwap: computeVwapSeries(bars),
  };
}

/** The side in Hyperliquid's public trade feed is the aggressor's side: B is buy, A is sell. */
export function toChartTrade(trade: Trade): ChartTrade {
  const price = Number(trade.px);
  const size = Number(trade.sz);
  return {
    coin: trade.coin,
    hash: trade.hash,
    px: trade.px,
    sz: trade.sz,
    tid: trade.tid,
    time: trade.time,
    side: trade.side === 'B' ? 'buy' : 'sell',
    value: price * size,
  };
}

/** Merge trades, remove duplicates from reconnect snapshots, and keep the newest trades first. */
export function mergeChartTrades(
  existing: readonly ChartTrade[],
  incoming: readonly ChartTrade[],
  limit = 500,
): ChartTrade[] {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Trade limit must be a positive integer.');
  const merged = new Map<string, ChartTrade>();
  for (const trade of [...existing, ...incoming]) {
    if (![trade.time, trade.tid, trade.value, Number(trade.px), Number(trade.sz)].every(Number.isFinite)) continue;
    merged.set(JSON.stringify([trade.coin, trade.time, trade.tid]), trade);
  }
  return [...merged.values()]
    .sort((a, b) => b.time - a.time || b.tid - a.tid)
    .slice(0, limit);
}

/** Summarise trade value in the market's quote asset. */
export function summariseChartTrades(trades: readonly ChartTrade[]): TradeSummary {
  let buyValue = 0;
  let sellValue = 0;
  let volume = 0;
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  for (const trade of trades) {
    if (trade.side === 'buy') buyValue += trade.value;
    else sellValue += trade.value;
    volume += Number(trade.sz);
    firstTime = firstTime === null ? trade.time : Math.min(firstTime, trade.time);
    lastTime = lastTime === null ? trade.time : Math.max(lastTime, trade.time);
  }
  const totalValue = buyValue + sellValue;
  return {
    count: trades.length,
    buyValue,
    sellValue,
    totalValue,
    deltaValue: buyValue - sellValue,
    vwap: volume > 0 ? totalValue / volume : null,
    firstTime,
    lastTime,
  };
}

type CsvCell = string | number | null | undefined;

function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const safe = !/^@\d+$/.test(value) && /^[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function toCsv(rows: CsvCell[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

/** Export candles and their indicators in ascending time order. Warm-up cells are empty. */
export function candlesToCsv(candles: readonly ChartCandle[], coin: string, interval: string): string {
  const bars = orderedCandles(candles);
  const indicators = computeChartIndicators(bars);
  const lookup = (points: IndicatorPoint[]) => new Map(points.map((p) => [p.time, p.value]));
  const columns = [
    indicators.ema20,
    indicators.ema50,
    indicators.bollinger.upper,
    indicators.bollinger.middle,
    indicators.bollinger.lower,
    indicators.rsi14,
    indicators.vwap,
  ].map(lookup);
  return toCsv([
    ['open_time_utc', 'time_seconds', 'coin', 'interval', 'open', 'high', 'low', 'close', 'volume',
      'ema_20', 'ema_50', 'bollinger_upper_20', 'bollinger_middle_20', 'bollinger_lower_20', 'rsi_14', 'vwap'],
    ...bars.map((c) => [
      new Date(c.time * 1000).toISOString(), c.time, coin, interval, c.open, c.high, c.low, c.close, c.volume,
      ...columns.map((column) => column.get(c.time)),
    ]),
  ]);
}

/** Export public trades with the exchange's original price and size strings. */
export function tradesToCsv(trades: readonly ChartTrade[]): string {
  return toCsv([
    ['time_utc', 'time_ms', 'coin', 'side', 'price', 'size', 'value', 'trade_id', 'hash'],
    ...trades.map((t) => [
      new Date(t.time).toISOString(), t.time, t.coin, t.side, t.px, t.sz, t.value, t.tid, t.hash,
    ]),
  ]);
}
