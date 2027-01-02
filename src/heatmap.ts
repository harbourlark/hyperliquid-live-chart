import type { PerpAsset, PerpMetaAndAssetContexts } from '@siebly/hyperliquid-api';

export const HEATMAP_SORTS = ['volume', 'openInterest', 'gainers', 'losers', 'funding', 'lowestFunding'] as const;
export type HeatmapSort = typeof HEATMAP_SORTS[number];

export interface HeatmapClient {
  getPerpAssetContexts(params?: { dex?: string }): Promise<PerpMetaAndAssetContexts>;
}

export interface HeatmapOptions {
  dex?: string;
  sort?: HeatmapSort;
  limit?: number;
  minVolume?: number;
}

export interface HeatmapMarket {
  coin: PerpAsset['name'];
  markPrice: number | null;
  previousDayPrice: number | null;
  changePercent: number | null;
  volume24h: number;
  openInterest: number | null;
  openInterestNotional: number | null;
  fundingRate1h: number | null;
  fundingAprPct: number | null;
  maxLeverage: number;
}

export interface MarketHeatmap {
  fetchedAt: string;
  dex: string;
  collateralToken: number;
  sort: HeatmapSort;
  matched: number;
  excludedDelisted: number;
  summary: {
    advancing: number;
    declining: number;
    unchanged: number;
    unknownChange: number;
    totalVolume24h: number;
    totalOpenInterestNotional: number;
  };
  markets: HeatmapMarket[];
}

export class MarketHeatmapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MarketHeatmapError';
  }
}

function numeric(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function positive(raw: string | null | undefined): number | null {
  const n = numeric(raw);
  return n !== null && n > 0 ? n : null;
}

export function validateHeatmapOptions(options: HeatmapOptions): Required<HeatmapOptions> {
  const dex = options.dex ?? '';
  const sort = options.sort ?? 'volume';
  const limit = options.limit ?? 100;
  const minVolume = options.minVolume ?? 0;
  if (dex !== '' && !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(dex)) {
    throw new MarketHeatmapError('dex must be a lower-case HIP-3 DEX name, such as xyz, or empty for the default DEX.');
  }
  if (!HEATMAP_SORTS.includes(sort)) throw new MarketHeatmapError('sort must be one of ' + HEATMAP_SORTS.join(', ') + '.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new MarketHeatmapError('limit must be an integer between 1 and 500.');
  if (!Number.isFinite(minVolume) || minVolume < 0) throw new MarketHeatmapError('minVolume must be a non-negative finite number.');
  return { dex, sort, limit, minVolume };
}

export function buildMarketHeatmap(
  data: PerpMetaAndAssetContexts,
  options: HeatmapOptions = {},
  fetchedAt = new Date().toISOString(),
): MarketHeatmap {
  const o = validateHeatmapOptions(options);
  if (!Array.isArray(data) || !data[0] || !Array.isArray(data[0].universe) || !Array.isArray(data[1])) {
    throw new Error('Hyperliquid returned invalid perpetual market data.');
  }
  const [meta, contexts] = data;
  let excludedDelisted = 0;
  const markets: HeatmapMarket[] = [];
  meta.universe.forEach((asset: PerpAsset, i: number) => {
    if (asset.isDelisted) {
      excludedDelisted++;
      return;
    }
    const ctx = contexts[i];
    if (!ctx) throw new Error('Hyperliquid returned no market context for ' + asset.name + '.');
    const markPrice = positive(ctx.markPx);
    const previousDayPrice = positive(ctx.prevDayPx);
    const volume = numeric(ctx.dayNtlVlm);
    const oi = numeric(ctx.openInterest);
    const openInterest = oi !== null && oi >= 0 ? oi : null;
    const fundingRate1h = numeric(ctx.funding);
    const volume24h = volume !== null && volume >= 0 ? volume : 0;
    if (volume24h < o.minVolume) return;
    markets.push({
      coin: asset.name,
      markPrice,
      previousDayPrice,
      changePercent: markPrice !== null && previousDayPrice !== null ? (markPrice / previousDayPrice - 1) * 100 : null,
      volume24h,
      openInterest,
      openInterestNotional: openInterest !== null && markPrice !== null ? openInterest * markPrice : null,
      fundingRate1h,
      fundingAprPct: fundingRate1h === null ? null : fundingRate1h * 24 * 365 * 100,
      maxLeverage: asset.maxLeverage,
    });
  });

  const key = (m: HeatmapMarket): number | null => {
    switch (o.sort) {
      case 'openInterest': return m.openInterestNotional;
      case 'gainers': return m.changePercent;
      case 'losers': return m.changePercent === null ? null : -m.changePercent;
      case 'funding': return m.fundingAprPct;
      case 'lowestFunding': return m.fundingAprPct === null ? null : -m.fundingAprPct;
      default: return m.volume24h;
    }
  };
  markets.sort((a, b) => {
    const x = key(a), y = key(b);
    if (x === null) return y === null ? a.coin.localeCompare(b.coin) : 1;
    if (y === null) return -1;
    return y - x || a.coin.localeCompare(b.coin);
  });

  return {
    fetchedAt,
    dex: o.dex,
    collateralToken: meta.collateralToken,
    sort: o.sort,
    matched: markets.length,
    excludedDelisted,
    summary: {
      advancing: markets.filter(m => m.changePercent !== null && m.changePercent > 0).length,
      declining: markets.filter(m => m.changePercent !== null && m.changePercent < 0).length,
      unchanged: markets.filter(m => m.changePercent === 0).length,
      unknownChange: markets.filter(m => m.changePercent === null).length,
      totalVolume24h: markets.reduce((sum, m) => sum + m.volume24h, 0),
      totalOpenInterestNotional: markets.reduce((sum, m) => sum + (m.openInterestNotional ?? 0), 0),
    },
    markets: markets.slice(0, o.limit),
  };
}

export async function loadMarketHeatmap(client: HeatmapClient, options: HeatmapOptions = {}): Promise<MarketHeatmap> {
  const o = validateHeatmapOptions(options);
  const data = await client.getPerpAssetContexts(o.dex ? { dex: o.dex } : undefined);
  return buildMarketHeatmap(data, o);
}

function cell(value: string | number | null): string {
  if (value === null) return '';
  const raw = String(value);
  const safe = typeof value === 'string' && /^[=+@-]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function marketHeatmapToCsv(heatmap: MarketHeatmap): string {
  const rows: (string | number | null)[][] = [[
    'dex', 'coin', 'mark_price', 'previous_day_price', 'change_percent', 'volume_24h',
    'open_interest', 'open_interest_notional', 'funding_rate_1h', 'funding_apr_pct', 'max_leverage',
  ]];
  for (const m of heatmap.markets) {
    rows.push([
      heatmap.dex, m.coin, m.markPrice, m.previousDayPrice, m.changePercent, m.volume24h,
      m.openInterest, m.openInterestNotional, m.fundingRate1h, m.fundingAprPct, m.maxLeverage,
    ]);
  }
  return rows.map(row => row.map(cell).join(',')).join('\n') + '\n';
}
