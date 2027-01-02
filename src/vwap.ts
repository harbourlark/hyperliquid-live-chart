import type { Candle, GetCandlesRequest, RestClient } from "@siebly/hyperliquid-api";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const VWAP_INTERVALS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": HOUR,
  "4h": 4 * HOUR,
  "1d": DAY,
} as const satisfies Partial<Record<GetCandlesRequest["interval"], number>>;

export const VWAP_MODES = ["daily", "weekly", "monthly", "anchored", "rolling"] as const;
export type VwapMode = (typeof VWAP_MODES)[number];
export type VwapInterval = keyof typeof VWAP_INTERVALS;
export type VwapSource = "typical" | "close" | "ohlc4";

export class VwapInputError extends Error {}

export interface VwapOptions {
  symbols: string[];
  modes?: VwapMode[];
  interval?: VwapInterval;
  periods?: number;
  anchor?: string;
  window?: number;
  count?: number;
  bands?: number[];
  source?: VwapSource;
  /** Exclusive end time. Only candles closed by this time are used. */
  end?: string;
}

export interface VwapBand {
  multiplier: number;
  lower: number;
  upper: number;
}

export interface VwapPoint {
  time: string;
  periodStart: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  cumulativeVolume: number;
  vwap: number | null;
  standardDeviation: number | null;
  bands: VwapBand[];
  distancePercent: number | null;
  cross: "above" | "below" | null;
  missingCandles: number;
  partial: boolean;
}

interface Range {
  start: number;
  outputStart: number;
  end: number;
}

export interface NormalisedVwapOptions {
  symbols: string[];
  modes: VwapMode[];
  interval: VwapInterval;
  periods?: number;
  anchor?: string;
  window: number;
  count: number;
  bands: number[];
  source: VwapSource;
  end?: string;
}

const iso = (time: number): string => new Date(time).toISOString();

export function parseVwapTime(raw: string, label: string): number {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  if (!date && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/.test(raw)) {
    throw new VwapInputError(label + " must be a UTC date or an ISO timestamp ending in Z.");
  }
  const value = Date.parse(raw);
  const day = Date.parse(raw.slice(0, 10));
  if (!Number.isFinite(value) || value < 0 || !Number.isFinite(day) ||
      iso(day).slice(0, 10) !== raw.slice(0, 10)) {
    throw new VwapInputError(label + " is not a valid UTC time.");
  }
  return value;
}

function startOfPeriod(time: number, mode: VwapMode): number {
  const day = Math.floor(time / DAY) * DAY;
  const date = new Date(time);
  if (mode === "weekly") return day - ((date.getUTCDay() + 6) % 7) * DAY;
  if (mode === "monthly") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return day;
}

function checkInteger(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new VwapInputError(name + " must be an integer between " + min + " and " + max + ".");
  }
}

export function planVwap(options: VwapOptions, now = Date.now()) {
  const symbols = [...new Set(options.symbols.map(s => s.trim()))];
  if (!symbols.length || symbols.length > 5 || symbols.some(s => !s || s.length > 64)) {
    throw new VwapInputError("Specify between 1 and 5 Hyperliquid symbols.");
  }
  const modes = [...new Set(options.modes ?? ["daily"])] as VwapMode[];
  if (!modes.length || modes.some(m => !VWAP_MODES.includes(m))) {
    throw new VwapInputError("Modes must be daily, weekly, monthly, anchored or rolling.");
  }
  const interval: VwapInterval = options.interval ??
    (modes.includes("monthly") ? "4h" : modes.length === 1 && modes[0] === "daily" ? "15m" : "1h");
  if (!Object.hasOwn(VWAP_INTERVALS, interval)) {
    throw new VwapInputError("Interval must be one of " + Object.keys(VWAP_INTERVALS).join(", ") + ".");
  }
  const periodic = modes.some(m => m === "daily" || m === "weekly" || m === "monthly");
  if (options.periods !== undefined) {
    checkInteger("periods", options.periods, 1, 12);
    if (!periodic) throw new VwapInputError("periods applies to daily, weekly or monthly VWAP.");
  }
  if (options.anchor !== undefined && !modes.includes("anchored")) {
    throw new VwapInputError("anchor requires anchored mode.");
  }
  if ((options.window !== undefined || options.count !== undefined) && !modes.includes("rolling")) {
    throw new VwapInputError("window and count require rolling mode.");
  }
  const window = options.window ?? 20;
  const count = options.count ?? 100;
  checkInteger("window", window, 1, 500);
  checkInteger("count", count, 1, 1000);
  const bands = [...new Set(options.bands ?? [1, 2])];
  if (!bands.length || bands.length > 4 || bands.some(b => !Number.isFinite(b) || b <= 0 || b > 10)) {
    throw new VwapInputError("Specify between 1 and 4 bands greater than 0 and no greater than 10.");
  }
  const source = options.source ?? "typical";
  if (!["typical", "close", "ohlc4"].includes(source)) {
    throw new VwapInputError("Source must be typical, close or ohlc4.");
  }
  const step = VWAP_INTERVALS[interval];
  const requestedEnd = options.end === undefined ? now : parseVwapTime(options.end, "end");
  if (requestedEnd > now) throw new VwapInputError("end must not be in the future.");
  const end = Math.floor(requestedEnd / step) * step;
  if (end <= 0) throw new VwapInputError("end must be after 1970.");

  const ranges: Partial<Record<VwapMode, Range>> = {};
  for (const mode of modes) {
    let start: number;
    let outputStart: number;
    if (mode === "anchored") {
      if (options.anchor === undefined) throw new VwapInputError("Anchored VWAP requires an anchor time.");
      start = parseVwapTime(options.anchor, "anchor");
      if (start % step !== 0) throw new VwapInputError("anchor must align to the " + interval + " candle interval.");
      outputStart = start;
    } else if (mode === "rolling") {
      outputStart = end - count * step;
      start = outputStart - (window - 1) * step;
    } else {
      start = startOfPeriod(end - step, mode);
      const periods = options.periods ?? (mode === "monthly" ? 1 : 3);
      for (let i = 1; i < periods; i++) start = startOfPeriod(start - step, mode);
      outputStart = start;
    }
    if (start < 0 || start >= end) throw new VwapInputError("The VWAP start must be before the end.");
    ranges[mode] = { start, outputStart, end };
  }
  const values = Object.values(ranges) as Range[];
  const start = Math.min(...values.map(r => r.start));
  if ((end - start) / step > 4500) {
    throw new VwapInputError("This selection requires more than 4,500 candles per market. Use a longer interval or fewer periods.");
  }
  const normalised: NormalisedVwapOptions = {
    symbols, modes, interval, window, count, bands, source,
    ...(options.periods !== undefined ? { periods: options.periods } : {}),
    ...(options.anchor !== undefined ? { anchor: options.anchor } : {}),
    ...(options.end !== undefined ? { end: options.end } : {}),
  };
  return { options: normalised, ranges, start, end, step };
}

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  price: number;
}

class Accumulator {
  weight = 0;
  mean = 0;
  m2 = 0;
  private initial = 0;
  private changed = false;

  add(price: number, volume: number): void {
    if (volume === 0) return;
    if (this.weight === 0) {
      this.weight = volume;
      this.mean = price;
      this.initial = price;
      return;
    }
    if (price !== this.initial) this.changed = true;
    const total = this.weight + volume;
    if (this.changed) {
      const delta = price - this.mean;
      this.mean += delta * volume / total;
      this.m2 += volume * delta * (price - this.mean);
    }
    this.weight = total;
  }
}

function number(raw: string | number): number {
  return typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "") ? Number(raw) : NaN;
}

export function buildVwap(
  candles: readonly Candle[],
  plan: ReturnType<typeof planVwap>,
  mode: VwapMode,
) {
  const range = plan.ranges[mode];
  if (!range) throw new VwapInputError("Mode was not included in the VWAP plan.");
  const { step } = plan;
  const bars = new Map<number, Bar>();
  for (const c of candles) {
    if (c.t < range.start || c.t >= range.end || c.T >= range.end) continue;
    const open = number(c.o), high = number(c.h), low = number(c.l);
    const close = number(c.c), volume = number(c.v);
    if (![c.t, open, high, low, close, volume].every(Number.isFinite) ||
        c.t % step !== 0 || low <= 0 || high < low || open < low || open > high ||
        close < low || close > high || volume < 0) {
      throw new Error("Hyperliquid returned a candle with invalid price, volume or time data.");
    }
    const source = plan.options.source;
    const price = source === "close" ? close :
      source === "ohlc4" ? (open + high + low + close) / 4 : (high + low + close) / 3;
    bars.set(c.t, { time: c.t, open, high, low, close, volume, price });
  }

  const points: VwapPoint[] = [];
  let acc = new Accumulator();
  let period = -1;
  let missing = 0;
  let previous: { time: number; period: number; close: number; vwap: number | null } | undefined;

  for (let time = range.start; time < range.end; time += step) {
    const bar = bars.get(time);
    if (mode === "rolling") {
      period = Math.max(range.start, time - (plan.options.window - 1) * step);
      if (time < range.outputStart) continue;
      acc = new Accumulator();
      missing = 0;
      for (let t = period; t <= time; t += step) {
        const item = bars.get(t);
        if (item) acc.add(item.price, item.volume);
        else missing++;
      }
    } else {
      const next = mode === "anchored" ? range.start : startOfPeriod(time, mode);
      if (next !== period) {
        period = next;
        acc = new Accumulator();
        missing = 0;
      }
      if (bar) acc.add(bar.price, bar.volume);
      else missing++;
    }
    if (!bar) continue;
    const vwap = acc.weight > 0 ? acc.mean : null;
    const deviation = acc.weight > 0 ? Math.sqrt(Math.max(0, acc.m2 / acc.weight)) : null;
    let cross: VwapPoint["cross"] = null;
    if (previous && previous.time + step === time && previous.vwap !== null && vwap !== null &&
        (mode === "rolling" || previous.period === period)) {
      if (previous.close <= previous.vwap && bar.close > vwap) cross = "above";
      else if (previous.close >= previous.vwap && bar.close < vwap) cross = "below";
    }
    points.push({
      time: iso(time),
      periodStart: iso(period),
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      cumulativeVolume: acc.weight,
      vwap,
      standardDeviation: deviation,
      bands: vwap !== null && deviation !== null ? plan.options.bands.map(multiplier => ({
        multiplier,
        lower: vwap - multiplier * deviation,
        upper: vwap + multiplier * deviation,
      })) : [],
      distancePercent: vwap !== null ? (bar.close / vwap - 1) * 100 : null,
      cross,
      missingCandles: missing,
      partial: missing > 0,
    });
    previous = { time, period, close: bar.close, vwap };
  }
  const periods = new Map<string, VwapPoint>();
  if (mode !== "rolling") for (const point of points) periods.set(point.periodStart, point);
  const expected = Math.round((range.end - range.start) / step);
  return {
    mode,
    startTime: iso(range.outputStart),
    endTime: iso(range.end),
    latest: points.at(-1) ?? null,
    periods: [...periods.values()],
    missingCandles: expected - bars.size,
    crosses: points.filter(p => p.cross !== null).map(p => ({
      time: p.time, direction: p.cross, close: p.close, vwap: p.vwap,
    })),
    points,
  };
}

export type VwapSeries = ReturnType<typeof buildVwap>;

export interface VwapMarket {
  requestedSymbol: string;
  symbol: string;
  status: "ok" | "partial" | "error";
  series: VwapSeries[];
  error?: string;
}

export interface VwapReport {
  interval: VwapInterval;
  source: VwapSource;
  endTime: string;
  markets: VwapMarket[];
  warnings: string[];
  notes: string;
}

export async function fetchVwap(
  client: Pick<RestClient, "getCandles">,
  resolve: (symbol: string) => Promise<string>,
  options: VwapOptions,
  now = Date.now(),
): Promise<VwapReport> {
  const plan = planVwap(options, now);
  const seen = new Set<string>();
  const markets: VwapMarket[] = [];
  const settled = await Promise.all(plan.options.symbols.map(async requestedSymbol => {
    let symbol = requestedSymbol;
    try {
      symbol = await resolve(requestedSymbol);
      const candles = await client.getCandles({
        coin: symbol,
        interval: plan.options.interval,
        startTime: plan.start,
        endTime: plan.end - 1,
      });
      if (!Array.isArray(candles)) throw new Error("Hyperliquid returned an invalid candle response.");
      const series = plan.options.modes.map(mode => buildVwap(candles, plan, mode));
      const market: VwapMarket = {
        requestedSymbol,
        symbol,
        status: series.every(s => s.latest === null) ? "error" :
          series.some(s => s.missingCandles > 0) ? "partial" : "ok",
        series,
      };
      if (market.status === "error") market.error = "No closed candles were returned for " + symbol + ".";
      return market;
    } catch (error) {
      return {
        requestedSymbol,
        symbol,
        status: "error" as const,
        series: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }));
  const warnings: string[] = [];
  for (const market of settled) {
    if (market.status !== "error" || market.series.length) {
      if (seen.has(market.symbol)) continue;
      seen.add(market.symbol);
    }
    markets.push(market);
    if (market.error) warnings.push(market.requestedSymbol + ": " + market.error);
    else {
      const missing = Math.max(0, ...market.series.map(s => s.missingCandles));
      if (missing) warnings.push(market.symbol + ": " + missing +
        " candles are missing. Affected VWAP values are marked partial; try a longer interval if the requested history is unavailable.");
    }
  }
  return {
    interval: plan.options.interval,
    source: plan.options.source,
    endTime: iso(plan.end),
    markets,
    warnings,
    notes: "Estimated from closed candles. Daily VWAP resets at 00:00 UTC, weekly VWAP on Monday at 00:00 UTC and monthly VWAP on the first day of the month at 00:00 UTC.",
  };
}

export function parseVwapOptions(
  get: (name: string) => string | undefined,
  defaultSymbols: string[] = ["BTC"],
): VwapOptions {
  const list = (raw: string): string[] => raw.split(",").map(s => s.trim());
  const int = (name: string): number | undefined => {
    const raw = get(name);
    if (raw === undefined) return undefined;
    if (!/^\d+$/.test(raw)) throw new VwapInputError(name + " must be a positive integer.");
    return Number(raw);
  };
  const symbolsRaw = get("symbols");
  const options: VwapOptions = { symbols: symbolsRaw === undefined ? defaultSymbols : list(symbolsRaw) };
  const modes = get("modes");
  if (modes !== undefined) {
    const selected = modes === "all" ? [...VWAP_MODES].filter(m => m !== "anchored" || get("anchor") !== undefined) : list(modes);
    if (selected.some(m => !(VWAP_MODES as readonly string[]).includes(m))) {
      throw new VwapInputError("Modes must be daily, weekly, monthly, anchored or rolling.");
    }
    options.modes = selected as VwapMode[];
  }
  const interval = get("interval");
  if (interval !== undefined) {
    if (!Object.hasOwn(VWAP_INTERVALS, interval)) {
      throw new VwapInputError("Interval must be one of " + Object.keys(VWAP_INTERVALS).join(", ") + ".");
    }
    options.interval = interval as VwapInterval;
  }
  const source = get("source");
  if (source !== undefined) {
    if (source !== "typical" && source !== "close" && source !== "ohlc4") {
      throw new VwapInputError("Source must be typical, close or ohlc4.");
    }
    options.source = source;
  }
  for (const name of ["periods", "window", "count"] as const) {
    const value = int(name);
    if (value !== undefined) options[name] = value;
  }
  const anchor = get("anchor"), end = get("end"), bands = get("bands");
  if (anchor !== undefined) options.anchor = anchor;
  if (end !== undefined) options.end = end;
  if (bands !== undefined) {
    options.bands = list(bands).map(v => {
      if (v === "" || !Number.isFinite(Number(v))) throw new VwapInputError("bands must contain comma-separated numbers.");
      return Number(v);
    });
  }
  return options;
}

export function vwapToCsv(report: VwapReport, summary = false): string {
  const rows: (string | number | boolean | null)[][] = [[
    "symbol", "mode", "interval", "time", "period_start", "close", "volume",
    "cumulative_volume", "vwap", "standard_deviation", "distance_percent",
    "cross", "missing_candles", "partial", "bands",
  ]];
  for (const market of report.markets) {
    for (const series of market.series) {
      const points = summary
        ? (series.mode === "rolling" ? (series.latest ? [series.latest] : []) : series.periods)
        : series.points;
      for (const p of points) {
        rows.push([
          market.symbol, series.mode, report.interval, p.time, p.periodStart, p.close,
          p.volume, p.cumulativeVolume, p.vwap, p.standardDeviation, p.distancePercent,
          p.cross, p.missingCandles, p.partial, JSON.stringify(p.bands),
        ]);
      }
    }
  }
  return rows.map(row => row.map(value => {
    if (value === null) return "";
    const s = String(value);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  }).join(",")).join("\n") + "\n";
}
