import type { Candle } from '@siebly/hyperliquid-api';

export interface VolumeProfileOptions {
  bins?: number;
  valueAreaPercent?: number;
}

export interface VolumeProfileBin {
  low: number;
  high: number;
  midpoint: number;
  volume: number;
  estimatedNotional: number;
  risingCandleVolume: number;
  fallingCandleVolume: number;
  flatCandleVolume: number;
  estimatedTrades: number;
  sharePercent: number;
  inValueArea: boolean;
}

export interface VolumeProfile {
  candleCount: number;
  ignoredCandles: number;
  firstOpenTime: number | null;
  lastCloseTime: number | null;
  low: number | null;
  high: number | null;
  lastClose: number | null;
  totalVolume: number;
  estimatedNotional: number;
  vwap: number | null;
  pointOfControl: number | null;
  valueAreaLow: number | null;
  valueAreaHigh: number | null;
  requestedValueAreaPercent: number;
  actualValueAreaPercent: number | null;
  lastCloseLocation: 'above' | 'below' | 'inside' | null;
  bins: VolumeProfileBin[];
}

function numeric(raw: string | number): number {
  return typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : NaN;
}

/**
 * Estimate volume by price from OHLCV candles. Each candle's volume is spread
 * uniformly across its high to low range. This cannot distinguish buyer and
 * seller initiated trades; colour groups reflect candle direction only.
 */
export function computeVolumeProfile(
  candles: readonly Candle[],
  options: VolumeProfileOptions = {},
): VolumeProfile {
  const binCount = options.bins ?? 30;
  const target = options.valueAreaPercent ?? 70;
  if (!Number.isInteger(binCount) || binCount < 5 || binCount > 100) {
    throw new RangeError('bins must be an integer between 5 and 100.');
  }
  if (!Number.isFinite(target) || target < 1 || target > 100) {
    throw new RangeError('valueArea must be between 1 and 100.');
  }

  const unique = new Map<number, Candle>();
  for (const c of candles) unique.set(c.t, c);
  let ignoredCandles = 0;
  const rows: { t: number; end: number; o: number; h: number; l: number; c: number; v: number; n: number }[] = [];
  for (const candle of unique.values()) {
    const o = numeric(candle.o), h = numeric(candle.h), l = numeric(candle.l);
    const c = numeric(candle.c), v = numeric(candle.v), n = numeric(candle.n);
    if (
      ![candle.t, candle.T, o, h, l, c, v, n].every(Number.isFinite) ||
      l <= 0 || h < l || o < l || o > h || c < l || c > h || v < 0 || n < 0 ||
      candle.T < candle.t
    ) {
      ignoredCandles++;
      continue;
    }
    rows.push({ t: candle.t, end: candle.T, o, h, l, c, v, n });
  }
  rows.sort((a, b) => a.t - b.t);

  const empty: VolumeProfile = {
    candleCount: rows.length,
    ignoredCandles,
    firstOpenTime: rows[0]?.t ?? null,
    lastCloseTime: rows.length ? rows[rows.length - 1].end : null,
    low: null, high: null, lastClose: rows.length ? rows[rows.length - 1].c : null,
    totalVolume: 0, estimatedNotional: 0, vwap: null, pointOfControl: null,
    valueAreaLow: null, valueAreaHigh: null, requestedValueAreaPercent: target,
    actualValueAreaPercent: null, lastCloseLocation: null, bins: [],
  };
  if (!rows.length) return empty;

  let low = Infinity, high = -Infinity;
  for (const r of rows) {
    low = Math.min(low, r.l);
    high = Math.max(high, r.h);
  }
  const count = high === low ? 1 : binCount;
  const width = count === 1 ? 0 : (high - low) / count;
  const bins: VolumeProfileBin[] = Array.from({ length: count }, (_, i) => {
    const a = low + i * width;
    const b = i === count - 1 ? high : low + (i + 1) * width;
    return {
      low: a, high: b, midpoint: a + (b - a) / 2,
      volume: 0, estimatedNotional: 0, risingCandleVolume: 0,
      fallingCandleVolume: 0, flatCandleVolume: 0, estimatedTrades: 0,
      sharePercent: 0, inValueArea: false,
    };
  });
  // Locate the boundary bin. Exact upper boundaries belong to the next bin.
  const find = (price: number): number => {
    if (count === 1) return 0;
    let a = 0, b = count - 1;
    while (a < b) {
      const mid = Math.ceil((a + b) / 2);
      if (bins[mid].low <= price) a = mid;
      else b = mid - 1;
    }
    return a;
  };

  for (const r of rows) {
    if (r.h === r.l || count === 1) {
      add(bins[find(r.l)], 1, r, r.l);
      continue;
    }
    const range = r.h - r.l;
    const parts: { bin: VolumeProfileBin; fraction: number; price: number }[] = [];
    for (let i = find(r.l); i < count && bins[i].low < r.h; i++) {
      const a = Math.max(r.l, bins[i].low);
      const b = Math.min(r.h, bins[i].high);
      if (b > a) parts.push({ bin: bins[i], fraction: (b - a) / range, price: a + (b - a) / 2 });
    }
    for (const part of parts) add(part.bin, part.fraction, r, part.price);
  }

  function add(bin: VolumeProfileBin, fraction: number, r: typeof rows[number], price: number) {
    const volume = r.v * fraction;
    bin.volume += volume;
    bin.estimatedNotional += volume * price;
    bin.estimatedTrades += r.n * fraction;
    if (r.c > r.o) bin.risingCandleVolume += volume;
    else if (r.c < r.o) bin.fallingCandleVolume += volume;
    else bin.flatCandleVolume += volume;
  }

  const totalVolume = bins.reduce((s, b) => s + b.volume, 0);
  const estimatedNotional = bins.reduce((s, b) => s + b.estimatedNotional, 0);
  const result: VolumeProfile = {
    ...empty, low, high, totalVolume, estimatedNotional, bins,
    vwap: totalVolume > 0 ? estimatedNotional / totalVolume : null,
  };
  if (totalVolume === 0) return result;
  for (const bin of bins) bin.sharePercent = bin.volume / totalVolume * 100;

  const lastClose = rows[rows.length - 1].c;
  let poc = 0;
  for (let i = 1; i < bins.length; i++) {
    if (
      bins[i].volume > bins[poc].volume ||
      (bins[i].volume === bins[poc].volume &&
        Math.abs(bins[i].midpoint - lastClose) < Math.abs(bins[poc].midpoint - lastClose))
    ) poc = i;
  }
  let left = poc, right = poc, included = bins[poc].volume;
  const required = totalVolume * target / 100;
  while (included < required - totalVolume * 1e-12 && (left > 0 || right < bins.length - 1)) {
    const below = left > 0 ? bins[left - 1].volume : -1;
    const above = right < bins.length - 1 ? bins[right + 1].volume : -1;
    if (above > below) included += bins[++right].volume;
    else included += bins[--left].volume;
  }
  for (let i = left; i <= right; i++) bins[i].inValueArea = true;
  result.pointOfControl = bins[poc].midpoint;
  result.valueAreaLow = bins[left].low;
  result.valueAreaHigh = bins[right].high;
  result.actualValueAreaPercent = Math.min(100, included / totalVolume * 100);
  result.lastCloseLocation =
    lastClose < result.valueAreaLow ? 'below' :
    lastClose > result.valueAreaHigh ? 'above' : 'inside';
  return result;
}

export function volumeProfileToCsv(profile: VolumeProfile): string {
  const header = [
    'price_low', 'price_high', 'price_midpoint', 'volume', 'estimated_notional',
    'rising_candle_volume', 'falling_candle_volume', 'flat_candle_volume',
    'estimated_trades', 'share_percent', 'in_value_area',
  ];
  const rows = profile.bins.map((b) => [
    b.low, b.high, b.midpoint, b.volume, b.estimatedNotional,
    b.risingCandleVolume, b.fallingCandleVolume, b.flatCandleVolume,
    b.estimatedTrades, b.sharePercent, b.inValueArea,
  ].join(','));
  return [header.join(','), ...rows].join('\n') + '\n';
}
