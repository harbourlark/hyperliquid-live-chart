#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import {
  AccountChartError,
  accountFillsToCsv,
  isAccountChartClient,
  loadAccountChart,
  normaliseAccountAddress,
  type AccountChart,
  type AccountChartClient,
} from './account.js';
import { computeVolumeProfile, volumeProfileToCsv, type VolumeProfile } from './volume-profile.js';
import { fetchVwap, parseVwapOptions, planVwap, vwapToCsv, VwapInputError, type VwapOptions, type VwapReport } from './vwap.js';
import { buildMarketHeatmap, marketHeatmapToCsv, MarketHeatmapError, validateHeatmapOptions, type HeatmapSort } from './heatmap.js';
import { compareMarkets, comparisonToCsv, ComparisonError, type ComparisonMarket } from './compare.js';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type DefaultLogger,
  type GetCandlesRequest,
  type GetOrderBookRequest,
  type OrderBookResponse,
  type PerpMetaAndAssetContexts,
  type ResolvedAsset,
  type Trade,
  type WebsocketMessageEvent,
} from '@siebly/hyperliquid-api';
import {
  computeFundingAnnualised,
  computeOrderBookImbalance,
  computeVwapSeries,
  summariseCandles,
  type ChartCandle,
  type FundingAnalytics,
} from './analytics.js';

import {
  FUNDING_DAY_MS,
  fundingHistoryToCsv,
  loadFundingHistory,
  unsupportedFundingHistory,
  type FundingHistoryClient,
} from './funding.js';

import {
  candlesToCsv,
  computeChartIndicators,
  mergeChartTrades,
  summariseChartTrades,
  toChartTrade,
  tradesToCsv,
} from './indicators.js';

class InvalidQueryError extends Error {}

function parseFormat(raw: string | null): 'json' | 'csv' {
  if (raw === null || raw === 'json') return 'json';
  if (raw === 'csv') return 'csv';
  throw new InvalidQueryError('format must be json or csv.');
}

function sendCsv(res: http.ServerResponse, coin: string, name: string, body: string): void {
  const filename = ('hyperliquid-' + coin + '-' + name + '.csv').replace(/[^A-Za-z0-9_.-]/g, '_');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + filename + '"',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export type SupportedInterval = GetCandlesRequest['interval'];
export type { ChartCandle };

export const INTERVAL_MS: Record<SupportedInterval, number> = {
  '1m': 60_000,
  '3m': 3 * 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '2h': 2 * 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '8h': 8 * 60 * 60_000,
  '12h': 12 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
  '3d': 3 * 24 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
  '1M': 30 * 24 * 60 * 60_000,
};

const silentLogger: DefaultLogger = {
  trace: () => {},
  info: () => {},
  error: (...params: unknown[]) => {
    console.error(...params);
  },
};

export function isSupportedInterval(value: string): value is SupportedInterval {
  return Object.prototype.hasOwnProperty.call(INTERVAL_MS, value);
}

/**
 * Clean a requested coin name. Keeps the characters Hyperliquid coin names use:
 * "/" in spot pairs such as PURR/USDC, "@" in spot index names such as @107,
 * ":" in HIP-3 names such as xyz:TSLA and "#" in outcome names.
 * Plain lower-case input is upper-cased (btc -> BTC); mixed-case names such as
 * kPEPE and HIP-3 dex prefixes are kept as typed. Use resolveCoin() to map the
 * result to the canonical name Hyperliquid expects.
 */
export function normaliseCoin(raw: string | null | undefined, fallback = 'BTC'): string {
  const cleaned = (raw ?? fallback).trim().replace(/[^A-Za-z0-9_:@#/.-]/g, '');
  if (cleaned.length === 0) return fallback;
  return cleaned === cleaned.toLowerCase() ? cleaned.toUpperCase() : cleaned;
}

export type CoinKind = ResolvedAsset['kind'];

export interface ResolvedCoin {
  /** Canonical name used on the wire, for example kPEPE, @107 or xyz:TSLA. */
  coin: string;
  kind: CoinKind | null;
}

/** Thrown when a requested coin is not a known Hyperliquid market. */
export class UnknownCoinError extends Error {
  constructor(readonly requested: string) {
    super(
      `Unknown Hyperliquid coin "${requested}". Use a perpetual ticker such as BTC or kPEPE, a spot pair such as PURR/USDC or HYPE/USDC, a spot index such as @107, or a HIP-3 coin such as xyz:TSLA.`,
    );
    this.name = 'UnknownCoinError';
  }
}

/** Thrown when an interval is not one of the supported candle intervals. */
export class InvalidIntervalError extends Error {
  constructor(readonly requested: string) {
    super(
      `Unsupported interval "${requested}". Supported intervals: ${Object.keys(INTERVAL_MS).join(', ')}.`,
    );
    this.name = 'InvalidIntervalError';
  }
}

type CoinResolver = Pick<RestClient, 'nameToCoin'> & Partial<Pick<RestClient, 'resolveAsset'>>;

function isCoinResolver(client: LiveChartRestClient): client is LiveChartRestClient & CoinResolver {
  return 'nameToCoin' in client && typeof client.nameToCoin === 'function';
}

/**
 * Map a requested coin to its canonical Hyperliquid name through the SDK
 * nameToCoin(), so KPEPE -> kPEPE, XYZ:TSLA -> xyz:TSLA and HYPE/USDC -> @107.
 * Throws UnknownCoinError for unknown names. If the client cannot resolve names
 * (for example a stub) or metadata cannot be loaded, the requested name is kept.
 */
export async function resolveCoin(client: LiveChartRestClient, requested: string): Promise<ResolvedCoin> {
  if (!isCoinResolver(client)) return { coin: requested, kind: null };
  let coin: string;
  try {
    coin = await client.nameToCoin(requested);
  } catch (err) {
    if (err instanceof RangeError) throw new UnknownCoinError(requested);
    return { coin: requested, kind: null };
  }
  let kind: CoinKind | null = null;
  if (typeof client.resolveAsset === 'function') {
    try {
      kind = (await client.resolveAsset(coin)).kind;
    } catch {
      kind = null;
    }
  }
  if (kind === null) {
    if (coin.startsWith('@') || coin.includes('/')) kind = 'spot';
    else if (coin.includes(':')) kind = 'hip3';
    else if (coin.startsWith('#')) kind = 'outcome';
    else kind = 'perp';
  }
  return { coin, kind };
}

function parseInterval(raw: string | null): SupportedInterval {
  const value = raw ?? '1m';
  if (!isSupportedInterval(value)) throw new InvalidIntervalError(value);
  return value;
}

/** Sort candles by time and drop duplicate open times, keeping the latest copy. */
export function dedupeCandles(candles: readonly ChartCandle[]): ChartCandle[] {
  const byTime = new Map<number, ChartCandle>();
  for (const candle of candles) {
    if (Number.isFinite(candle.time)) byTime.set(candle.time, candle);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function toChartCandle(candle: Candle): ChartCandle {
  return {
    time: Math.floor(candle.t / 1000),
    open: Number(candle.o),
    high: Number(candle.h),
    low: Number(candle.l),
    close: Number(candle.c),
    volume: Number(candle.v),
  };
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'error' in err) {
    const inner = (err as { error?: unknown }).error;
    if (inner instanceof Error) return inner.message;
  }
  return String(err);
}

export interface CliConfig {
  port: number;
  host: string;
  testnet: boolean;
  showHelp: boolean;
  showVersion: boolean;
}

export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliConfig {
  const envPort = env.PORT !== undefined ? Number.parseInt(env.PORT, 10) : 3080;
  let port = Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535 ? envPort : 3080;
  let host = env.HOST ?? '127.0.0.1';
  let testnet = env.HYPERLIQUID_TESTNET === 'true';
  let showHelp = false;
  let showVersion = false;

  const parsePort = (raw: string): number => {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
      throw new Error(`Invalid --port value: "${raw}" (expected 0..65535)`);
    }
    return parsed;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1] !== undefined) {
      port = parsePort(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      port = parsePort(arg.slice('--port='.length));
    } else if (arg === '--host' && argv[i + 1] !== undefined) {
      host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else if (arg === '--testnet') {
      testnet = true;
    } else if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--version' || arg === '-v') {
      showVersion = true;
    }
  }

  return { port, host, testnet, showHelp, showVersion };
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export interface LiveChartRestClient extends Partial<Omit<AccountChartClient, 'getCandles'>> {
  getCandles(params: GetCandlesRequest): Promise<Candle[]>;
  getOrderBook(params: GetOrderBookRequest): Promise<OrderBookResponse | null>;
  getPerpAssetContexts(params?: { dex?: string }): Promise<PerpMetaAndAssetContexts>;
  /** Optional: recent public trades. Provided by the SDK RestClient. */
  getRecentTrades?(params: { coin: string }): Promise<Trade[]>;
  /** Optional: historical perpetual funding rates. Provided by the SDK RestClient. */
  getFundingHistory?: FundingHistoryClient['getFundingHistory'];
  /** Optional: canonical coin lookup. Provided by the SDK RestClient. */
  nameToCoin?(name: string): Promise<string>;
  /** Optional: asset kind lookup (perp, spot, hip3, outcome). Provided by the SDK RestClient. */
  resolveAsset?(identifier: string): Promise<ResolvedAsset>;
}

/**
 * Funding analytics for a perp. HIP-3 coins (dex:COIN) read contexts from their
 * own HIP-3 DEX; other perps use the default DEX.
 */
async function loadPerpFunding(
  restClient: LiveChartRestClient,
  coin: string,
  kind: CoinKind | null,
): Promise<FundingAnalytics | null> {
  const dex = kind === 'hip3' && coin.includes(':') ? coin.slice(0, coin.indexOf(':')) : undefined;
  const [meta, contexts] = await restClient.getPerpAssetContexts(dex ? { dex } : undefined);
  const assetIdx = meta.universe.findIndex((u) => u.name === coin || u.name.toUpperCase() === coin.toUpperCase());
  const ctx = assetIdx >= 0 ? contexts[assetIdx] : undefined;
  return ctx ? computeFundingAnnualised(ctx.funding, ctx.markPx, ctx.openInterest) : null;
}

export interface CreateServerOptions {
  testnet?: boolean;
  restClient?: LiveChartRestClient;
  htmlContent?: string;
}

export async function createLiveChartServer(options: CreateServerOptions = {}): Promise<http.Server> {
  const testnet = options.testnet ?? false;
  const restClient: LiveChartRestClient = options.restClient ?? new RestClient({ testnet });

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const publicHtmlPath = path.resolve(__dirname, '../public/index.html');
  const htmlContent = options.htmlContent ?? (await fs.readFile(publicHtmlPath, 'utf8'));

  type ComparisonResponse = {
    interval: SupportedInterval;
    bars: number;
    closed: boolean;
    startTime: number;
    endTime: number;
    testnet: boolean;
    failures: { requestedCoin: string; error: string }[];
    comparison: ReturnType<typeof compareMarkets>;
  };
  const comparisonCache = new Map<string, { expires: number; value: Promise<ComparisonResponse> }>();

  type ProfileCandles = { candles: Candle[]; startTime: number; endTime: number };
  const profileCache = new Map<string, { expires: number; value: Promise<ProfileCandles> }>();

  const vwapCache = new Map<string, { expires: number; value: Promise<VwapReport> }>();
  const accountCache = new Map<string, { expires: number; value: Promise<AccountChart> }>();
  const heatmapCache = new Map<string, { expires: number; value: Promise<{ data: PerpMetaAndAssetContexts; fetchedAt: string }> }>();

  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlContent);
        return;
      }

      if (reqUrl.pathname === '/assets/analytics.js' || reqUrl.pathname === '/assets/indicators.js') {
        const asset = reqUrl.pathname === '/assets/analytics.js' ? 'analytics.js' : 'indicators.js';
        const body = await fs.readFile(path.resolve(__dirname, asset), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(body);
        return;
      }

      if (reqUrl.pathname === '/compare') {
        const body = await fs.readFile(path.resolve(__dirname, '../public/compare.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(body);
        return;
      }

      if (reqUrl.pathname === '/api/compare') {
        const format = parseFormat(reqUrl.searchParams.get('format'));
        const coins = (reqUrl.searchParams.get('coins') ?? 'BTC,ETH,SOL,HYPE').split(',').map((c) => c.trim());
        if (coins.length < 2 || coins.length > 6 || coins.some((c) => !/^[A-Za-z0-9_:@#/.-]{1,64}$/.test(c))) {
          throw new InvalidQueryError('coins must contain 2 to 6 comma-separated market names.');
        }
        const interval = parseInterval(reqUrl.searchParams.get('interval') ?? '1h');
        const barsRaw = reqUrl.searchParams.get('bars') ?? '200';
        const bars = Number(barsRaw);
        if (!/^[0-9]+$/.test(barsRaw) || !Number.isInteger(bars) || bars < 2 || bars > 500) {
          throw new InvalidQueryError('bars must be an integer between 2 and 500.');
        }
        const closedRaw = reqUrl.searchParams.get('closed') ?? 'true';
        if (closedRaw !== 'true' && closedRaw !== 'false') {
          throw new InvalidQueryError('closed must be true or false.');
        }
        const closed = closedRaw === 'true';
        const resolved = await Promise.all(coins.map(async (requestedCoin) => ({
          requestedCoin,
          coin: (await resolveCoin(restClient, normaliseCoin(requestedCoin))).coin,
        })));
        if (new Set(resolved.map((r) => r.coin)).size !== resolved.length) {
          throw new InvalidQueryError('coins must refer to distinct markets.');
        }
        const key = JSON.stringify([resolved, interval, bars, closed]);
        const now = Date.now();
        let entry = comparisonCache.get(key);
        if (!entry || entry.expires <= now) {
          const endTime = now;
          const startTime = endTime - (bars + 1) * INTERVAL_MS[interval];
          const value = (async (): Promise<ComparisonResponse> => {
            const results = await Promise.allSettled(resolved.map((r) => restClient.getCandles({
              coin: r.coin, interval, startTime, endTime,
            })));
            const markets: ComparisonMarket[] = [];
            const failures: ComparisonResponse['failures'] = [];
            results.forEach((result, i) => {
              const r = resolved[i];
              if (result.status === 'rejected') {
                failures.push({ requestedCoin: r.requestedCoin, error: formatErrorMessage(result.reason) });
                return;
              }
              const unique = new Map<number, Candle>();
              for (const c of result.value) {
                if (c.t >= startTime && c.t <= endTime && (!closed || c.T < endTime)) unique.set(c.t, c);
              }
              const selected = [...unique.values()].sort((a, b) => a.t - b.t).slice(-bars);
              if (!selected.some((c) => Number.isFinite(Number(c.c)) && Number(c.c) > 0)) {
                failures.push({ requestedCoin: r.requestedCoin, error: 'No usable candles returned.' });
                return;
              }
              markets.push({ ...r, candles: selected });
            });
            if (markets[0]?.coin !== resolved[0].coin) {
              throw new Error('Unable to load benchmark ' + resolved[0].requestedCoin + ': ' + (failures[0]?.error ?? 'no data'));
            }
            if (markets.length < 2) {
              throw new Error('Fewer than two markets returned data. ' + failures.map((f) => f.requestedCoin + ': ' + f.error).join('; '));
            }
            return {
              interval, bars, closed, startTime, endTime, testnet, failures,
              comparison: compareMarkets(markets, INTERVAL_MS[interval]),
            };
          })();
          entry = { expires: now + 15_000, value };
          comparisonCache.delete(key);
          comparisonCache.set(key, entry);
          while (comparisonCache.size > 30) {
            const first = comparisonCache.keys().next().value;
            if (first === undefined) break;
            comparisonCache.delete(first);
          }
          const created = entry;
          void value.then((data) => {
            if (data.failures.length && comparisonCache.get(key) === created) comparisonCache.delete(key);
          }, () => {
            if (comparisonCache.get(key) === created) comparisonCache.delete(key);
          });
        }
        const data = await entry.value;
        if (format === 'csv') {
          sendCsv(res, 'markets', interval + '-comparison', comparisonToCsv(data.comparison));
          return;
        }
        sendJson(res, 200, data);
        return;
      }

      if (reqUrl.pathname === '/volume-profile') {
        const body = await fs.readFile(path.resolve(__dirname, '../public/volume-profile.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(body);
        return;
      }

      if (reqUrl.pathname === '/api/volume-profile') {
        const q = reqUrl.searchParams;
        const format = parseFormat(q.get('format'));
        const requested = (q.get('coin') ?? 'BTC').trim();
        if (!/^[A-Za-z0-9_:@#/.-]{1,64}$/.test(requested)) {
          throw new InvalidQueryError('coin must be a single market name, such as BTC or HYPE/USDC.');
        }
        const interval = parseInterval(q.get('interval') ?? '1h');
        const integer = (name: string, fallback: number, min: number, max: number): number => {
          const raw = q.get(name);
          if (raw === null) return fallback;
          const value = Number(raw);
          if (!/^[0-9]+$/.test(raw) || !Number.isInteger(value) || value < min || value > max) {
            throw new InvalidQueryError(name + ' must be an integer between ' + min + ' and ' + max + '.');
          }
          return value;
        };
        const bars = integer('bars', 200, 1, 1000);
        const bins = integer('bins', 30, 5, 100);
        const valueArea = integer('valueArea', 70, 1, 100);
        const closedRaw = q.get('closed') ?? 'true';
        if (closedRaw !== 'true' && closedRaw !== 'false') {
          throw new InvalidQueryError('closed must be true or false.');
        }
        const closed = closedRaw === 'true';
        const { coin, kind } = await resolveCoin(restClient, normaliseCoin(requested));
        const key = JSON.stringify([coin, interval, bars, closed]);
        const now = Date.now();
        let entry = profileCache.get(key);
        if (!entry || entry.expires <= now) {
          const endTime = now;
          const startTime = endTime - (bars + 1) * INTERVAL_MS[interval];
          const value = (async () => {
            const raw = await restClient.getCandles({ coin, interval, startTime, endTime });
            const unique = new Map<number, Candle>();
            for (const candle of raw) {
              if (candle.t >= startTime && candle.t <= endTime && (!closed || candle.T < endTime)) {
                unique.set(candle.t, candle);
              }
            }
            return {
              candles: [...unique.values()].sort((a, b) => a.t - b.t).slice(-bars),
              startTime, endTime,
            };
          })();
          entry = { expires: now + 15_000, value };
          profileCache.delete(key);
          profileCache.set(key, entry);
          while (profileCache.size > 30) {
            const first = profileCache.keys().next().value;
            if (first === undefined) break;
            profileCache.delete(first);
          }
          const created = entry;
          void value.catch(() => {
            if (profileCache.get(key) === created) profileCache.delete(key);
          });
        }
        const data = await entry.value;
        const profile: VolumeProfile = computeVolumeProfile(data.candles, { bins, valueAreaPercent: valueArea });
        if (format === 'csv') {
          sendCsv(res, coin, interval + '-volume-profile', volumeProfileToCsv(profile));
          return;
        }
        sendJson(res, 200, { coin, requestedCoin: requested, kind, interval, bars, closed, testnet, profile });
        return;
      }

      if (reqUrl.pathname === '/account') {
        const body = await fs.readFile(path.resolve(__dirname, '../public/account.html'), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(body);
        return;
      }

      if (reqUrl.pathname === '/api/account') {
        const q = reqUrl.searchParams;
        for (const name of ['user', 'coin', 'interval', 'bars', 'format']) {
          if (q.getAll(name).length > 1) throw new InvalidQueryError(name + ' must be specified only once.');
        }
        const user = normaliseAccountAddress(q.get('user'));
        const format = parseFormat(q.get('format'));
        const requested = (q.get('coin') ?? 'BTC').trim();
        if (!/^[A-Za-z0-9_:@#/.-]{1,64}$/.test(requested)) {
          throw new InvalidQueryError('coin must be a single market name, such as BTC or HYPE/USDC.');
        }
        const interval = parseInterval(q.get('interval') ?? '1h');
        const barsRaw = q.get('bars') ?? '200';
        const bars = Number(barsRaw);
        if (!/^[0-9]+$/.test(barsRaw) || !Number.isInteger(bars) || bars < 1 || bars > 500) {
          throw new InvalidQueryError('bars must be an integer between 1 and 500.');
        }
        if (!isAccountChartClient(restClient)) {
          sendJson(res, 501, { error: 'The configured REST client does not support account charts.' });
          return;
        }
        const { coin, kind } = await resolveCoin(restClient, normaliseCoin(requested));
        if (kind === 'outcome' || coin.startsWith('#')) {
          throw new InvalidQueryError('Account charts support perpetual, HIP-3 and spot markets.');
        }
        const marketKind = kind ?? (coin.startsWith('@') || coin.includes('/') ? 'spot' : coin.includes(':') ? 'hip3' : 'perp');
        const key = JSON.stringify([user, coin, marketKind, interval, bars]);
        const now = Date.now();
        let entry = accountCache.get(key);
        if (!entry || entry.expires <= now) {
          const value = loadAccountChart(restClient, {
            user, coin, kind: marketKind, interval,
            intervalMs: INTERVAL_MS[interval], bars, endTime: now,
          });
          entry = { expires: now + 15_000, value };
          accountCache.delete(key);
          accountCache.set(key, entry);
          while (accountCache.size > 30) {
            const first = accountCache.keys().next().value;
            if (first === undefined) break;
            accountCache.delete(first);
          }
          const created = entry;
          void value.catch(() => {
            if (accountCache.get(key) === created) accountCache.delete(key);
          });
        }
        const data = await entry.value;
        if (format === 'csv') {
          sendCsv(res, coin, interval + '-account-fills', accountFillsToCsv(data));
          return;
        }
        sendJson(res, 200, { ...data, requestedCoin: requested, testnet });
        return;
      }

      if (reqUrl.pathname === '/vwap') {
        const body = await fs.readFile(path.resolve(__dirname, '../public/vwap.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(body);
        return;
      }

      if (reqUrl.pathname === '/api/vwap') {
        const q = reqUrl.searchParams;
        const allowed = new Set(['symbols', 'modes', 'interval', 'periods', 'anchor', 'window', 'count', 'bands', 'source', 'end', 'format']);
        for (const key of q.keys()) {
          if (!allowed.has(key)) throw new InvalidQueryError('Unknown VWAP parameter: ' + key);
          if (q.getAll(key).length > 1) throw new InvalidQueryError('Duplicate VWAP parameter: ' + key);
        }
        const format = parseFormat(q.get('format'));
        let vwapOptions: VwapOptions;
        let vwapKey: string;
        try {
          vwapOptions = parseVwapOptions(name => q.has(name) ? q.get(name)! : undefined);
          const plan = planVwap(vwapOptions);
          vwapKey = JSON.stringify([plan.options, plan.start, plan.end]);
        } catch (error) {
          if (error instanceof VwapInputError) throw new InvalidQueryError(error.message);
          throw error;
        }
        for (const [key, entry] of vwapCache) {
          if (entry.expires <= Date.now()) vwapCache.delete(key);
        }
        let entry = vwapCache.get(vwapKey);
        if (!entry) {
          const value = fetchVwap(
            restClient,
            async symbol => (await resolveCoin(restClient, normaliseCoin(symbol))).coin,
            vwapOptions,
          );
          entry = { expires: Date.now() + 15_000, value };
          vwapCache.set(vwapKey, entry);
          while (vwapCache.size > 30) {
            const first = vwapCache.keys().next().value;
            if (first === undefined) break;
            vwapCache.delete(first);
          }
          const created = entry;
          void value.then(report => {
            if (report.markets.some(m => m.status === 'error') && vwapCache.get(vwapKey) === created) {
              vwapCache.delete(vwapKey);
            }
          }, () => {
            if (vwapCache.get(vwapKey) === created) vwapCache.delete(vwapKey);
          });
        }
        const report = await entry.value;
        if (format === 'csv') {
          sendCsv(res, vwapOptions.symbols.join('_'), 'vwap', vwapToCsv(report));
          return;
        }
        sendJson(res, report.markets.every(m => m.status === 'error') ? 502 : 200, { ...report, testnet });
        return;
      }

      if (reqUrl.pathname === '/heatmap') {
        const body = await fs.readFile(path.resolve(__dirname, '../public/heatmap.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(body);
        return;
      }

      if (reqUrl.pathname === '/api/heatmap') {
        const q = reqUrl.searchParams;
        const format = parseFormat(q.get('format'));
        const number = (name: string, fallback: number): number => {
          const raw = q.get(name);
          if (raw === null) return fallback;
          if (!/^(?:[0-9]+(?:[.][0-9]+)?)$/.test(raw)) throw new InvalidQueryError(name + ' must be a non-negative number.');
          return Number(raw);
        };
        const options = validateHeatmapOptions({
          dex: q.get('dex') ?? '',
          sort: (q.get('sort') ?? 'volume') as HeatmapSort,
          limit: number('limit', 100),
          minVolume: number('minVolume', 0),
        });
        let entry = heatmapCache.get(options.dex);
        if (!entry || entry.expires <= Date.now()) {
          const value = restClient.getPerpAssetContexts(options.dex ? { dex: options.dex } : undefined)
            .then(data => ({ data, fetchedAt: new Date().toISOString() }));
          entry = { expires: Date.now() + 10_000, value };
          heatmapCache.delete(options.dex);
          heatmapCache.set(options.dex, entry);
          while (heatmapCache.size > 30) {
            const first = heatmapCache.keys().next().value;
            if (first === undefined) break;
            heatmapCache.delete(first);
          }
          const created = entry;
          void value.catch(() => {
            if (heatmapCache.get(options.dex) === created) heatmapCache.delete(options.dex);
          });
        }
        const { data, fetchedAt } = await entry.value;
        const heatmap = buildMarketHeatmap(data, options, fetchedAt);
        if (format === 'csv') {
          sendCsv(res, options.dex || 'perps', 'heatmap', marketHeatmapToCsv(heatmap));
          return;
        }
        sendJson(res, 200, { ...heatmap, testnet });
        return;
      }

      if (reqUrl.pathname === '/api/health') {
        sendJson(res, 200, { ok: true, testnet });
        return;
      }

      if (reqUrl.pathname === '/api/candles') {
        const format = parseFormat(reqUrl.searchParams.get('format'));
        const requested = normaliseCoin(reqUrl.searchParams.get('coin'));
        const interval = parseInterval(reqUrl.searchParams.get('interval'));
        const barsRaw = Number.parseInt(reqUrl.searchParams.get('bars') ?? '200', 10);
        const bars = Math.min(500, Math.max(10, Number.isFinite(barsRaw) ? barsRaw : 200));
        const { coin, kind } = await resolveCoin(restClient, requested);

        const endTime = Date.now();
        const startTime = endTime - bars * INTERVAL_MS[interval];

        const rawCandles = await restClient.getCandles({
          coin,
          interval,
          startTime,
          endTime,
        });

        const candles = dedupeCandles(rawCandles.map(toChartCandle));

        if (format === 'csv') {
          sendCsv(res, coin, interval + '-candles', candlesToCsv(candles, coin, interval));
          return;
        }
        sendJson(res, 200, { coin, requestedCoin: requested, kind, interval, testnet, candles });
        return;
      }

      if (reqUrl.pathname === '/api/indicators') {
        const requested = normaliseCoin(reqUrl.searchParams.get('coin'));
        const interval = parseInterval(reqUrl.searchParams.get('interval'));
        const barsRaw = Number.parseInt(reqUrl.searchParams.get('bars') ?? '200', 10);
        const bars = Math.min(500, Math.max(10, Number.isFinite(barsRaw) ? barsRaw : 200));
        const { coin, kind } = await resolveCoin(restClient, requested);
        const endTime = Date.now();
        const raw = await restClient.getCandles({ coin, interval, startTime: endTime - bars * INTERVAL_MS[interval], endTime });
        const indicators = computeChartIndicators(dedupeCandles(raw.map(toChartCandle)));
        sendJson(res, 200, { coin, requestedCoin: requested, kind, interval, testnet, indicators });
        return;
      }

      if (reqUrl.pathname === '/api/trades') {
        const format = parseFormat(reqUrl.searchParams.get('format'));
        const requested = normaliseCoin(reqUrl.searchParams.get('coin'));
        const limitRaw = reqUrl.searchParams.get('limit') ?? '100';
        const limit = Number(limitRaw);
        if (!/^\d+$/.test(limitRaw) || !Number.isInteger(limit) || limit < 1 || limit > 500) {
          throw new InvalidQueryError('limit must be an integer between 1 and 500.');
        }
        const minRaw = reqUrl.searchParams.get('minValue') ?? '0';
        const minValue = Number(minRaw);
        if (!minRaw.trim() || !Number.isFinite(minValue) || minValue < 0) {
          throw new InvalidQueryError('minValue must be a finite number greater than or equal to 0.');
        }
        const { coin, kind } = await resolveCoin(restClient, requested);
        if (!restClient.getRecentTrades) {
          sendJson(res, 501, { error: 'The configured REST client does not implement getRecentTrades().' });
          return;
        }
        const raw = await restClient.getRecentTrades({ coin });
        const trades = mergeChartTrades([], raw.filter((t) => t.coin === coin).map(toChartTrade))
          .filter((t) => t.value >= minValue)
          .slice(0, limit);
        if (format === 'csv') {
          sendCsv(res, coin, 'trades', tradesToCsv(trades));
          return;
        }
        sendJson(res, 200, {
          coin, requestedCoin: requested, kind, testnet,
          trades, summary: summariseChartTrades(trades),
        });
        return;
      }

      if (reqUrl.pathname === '/api/funding') {
        const format = parseFormat(reqUrl.searchParams.get('format'));
        const requested = normaliseCoin(reqUrl.searchParams.get('coin'));
        const daysRaw = reqUrl.searchParams.get('days') ?? '7';
        const days = Number(daysRaw);
        if (!/^\d+$/.test(daysRaw) || !Number.isInteger(days) || days < 1 || days > 30) {
          throw new InvalidQueryError('days must be an integer between 1 and 30.');
        }
        const group = reqUrl.searchParams.get('group') ?? 'hour';
        if (group !== 'hour' && group !== 'day') {
          throw new InvalidQueryError('group must be hour or day.');
        }
        const { coin, kind } = await resolveCoin(restClient, requested);
        const endRaw = reqUrl.searchParams.get('end');
        const now = Date.now();
        let endTime = now;
        if (endRaw !== null) {
          if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(endRaw)) {
            throw new InvalidQueryError('end must be an ISO 8601 UTC timestamp.');
          }
          endTime = Date.parse(endRaw);
          if (!Number.isFinite(endTime) || endTime > now || new Date(endTime).toISOString().slice(0, 19) !== endRaw.slice(0, 19)) {
            throw new InvalidQueryError('end must be a valid UTC timestamp that is not in the future.');
          }
        }
        const startTime = endTime - days * FUNDING_DAY_MS;
        let history;
        if (kind === 'spot' || kind === 'outcome') {
          history = unsupportedFundingHistory(coin, startTime, endTime);
        } else {
          const fetchFunding = restClient.getFundingHistory;
          if (!fetchFunding) {
            sendJson(res, 501, { error: 'The configured REST client does not implement getFundingHistory().' });
            return;
          }
          history = await loadFundingHistory(
            { getFundingHistory: (params) => fetchFunding.call(restClient, params) },
            coin, startTime, endTime,
          );
        }
        if (format === 'csv') {
          if (group === 'day') {
            const lines = ['date,count,funding_rate,average_funding_rate',
              ...history.daily.map((d) => [d.date, d.count, d.fundingRate, d.averageFundingRate].join(','))];
            sendCsv(res, coin, days + 'd-funding-daily', lines.join('\n') + '\n');
          } else {
            sendCsv(res, coin, days + 'd-funding', fundingHistoryToCsv(history));
          }
          return;
        }
        sendJson(res, 200, { ...history, requestedCoin: requested, kind, testnet });
        return;
      }

      if (reqUrl.pathname === '/api/analytics') {
        const requested = normaliseCoin(reqUrl.searchParams.get('coin'));
        const interval = parseInterval(reqUrl.searchParams.get('interval'));
        const barsRaw = Number.parseInt(reqUrl.searchParams.get('bars') ?? '200', 10);
        const bars = Math.min(500, Math.max(10, Number.isFinite(barsRaw) ? barsRaw : 200));
        const { coin, kind } = await resolveCoin(restClient, requested);
        const depthRaw = Number.parseInt(reqUrl.searchParams.get('levels') ?? '10', 10);
        const levels = Math.min(20, Math.max(1, Number.isFinite(depthRaw) ? depthRaw : 10));

        const endTime = Date.now();
        const startTime = endTime - bars * INTERVAL_MS[interval];

        const [rawCandles, book] = await Promise.all([
          restClient.getCandles({ coin, interval, startTime, endTime }),
          restClient.getOrderBook({ coin }),
        ]);

        const candles = dedupeCandles(rawCandles.map(toChartCandle));
        const summary = summariseCandles(candles);
        const vwapPoints = computeVwapSeries(candles);
        const [bids, asks] = book?.levels ?? [[], []];
        const orderBook = computeOrderBookImbalance(bids, asks, levels);

        const funding = kind === 'spot' || kind === 'outcome'
          ? null
          : await loadPerpFunding(restClient, coin, kind);

        sendJson(res, 200, {
          coin,
          requestedCoin: requested,
          kind,
          interval,
          testnet,
          summary,
          vwapPoints,
          orderBook,
          funding,
        });
        return;
      }

      if (reqUrl.pathname === '/api/stream') {
        const tradesParam = reqUrl.searchParams.get('trades');
        if (tradesParam !== null && tradesParam !== '0' && tradesParam !== '1') {
          throw new InvalidQueryError('trades must be 0 or 1.');
        }
        const includeTrades = tradesParam === '1';
        const requested = normaliseCoin(reqUrl.searchParams.get('coin'));
        const interval = parseInterval(reqUrl.searchParams.get('interval'));
        // Resolve before sending SSE headers so unknown coins get a JSON 400 response.
        const { coin, kind } = await resolveCoin(restClient, requested);

        res.writeHead(200, {
          'X-Accel-Buffering': 'no',
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        const writeEvent = (eventName: string, data: unknown) => {
          if (res.writableEnded) return;
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        writeEvent('ready', { coin, requestedCoin: requested, kind, interval, testnet });

        const wsClient = new WebsocketClient(
          {
            testnet,
            connectionTimeout: 10_000,
            pongTimeout: 5_000,
          },
          silentLogger,
        );

        wsClient.on('message', (event: WebsocketMessageEvent) => {
          if (event.channel === 'candle') {
            writeEvent('candle', toChartCandle(event.data));
          } else if (event.channel === 'trades' && includeTrades) {
            const trades = mergeChartTrades([], event.data.filter((t) => t.coin === coin).map(toChartTrade));
            if (trades.length > 0) writeEvent('trades', { coin, trades });
          } else if (event.channel === 'l2Book') {
            const [bids, asks] = event.data.levels;
            writeEvent('l2Book', {
              coin: event.data.coin,
              time: event.data.time,
              bids: bids.slice(0, 10),
              asks: asks.slice(0, 10),
            });
          } else if (event.channel === 'activeAssetCtx') {
            const { ctx } = event.data;
            writeEvent('ctx', {
              coin: event.data.coin,
              markPx: ctx.markPx,
              oraclePx: ctx.oraclePx,
              funding: ctx.funding,
              openInterest: ctx.openInterest,
              dayNtlVlm: ctx.dayNtlVlm,
            });
          } else if (event.channel === 'activeSpotAssetCtx') {
            // Spot markets have no funding, oracle price or open interest.
            const { ctx } = event.data;
            writeEvent('ctx', {
              coin: event.data.coin,
              markPx: ctx.markPx,
              oraclePx: null,
              funding: null,
              openInterest: null,
              dayNtlVlm: ctx.dayNtlVlm,
            });
          }
        });

        wsClient.on('reconnected', () => {
          // The SDK restores cached subscriptions; tell the browser so it can reload history.
          writeEvent('reconnected', { coin, interval });
        });

        wsClient.on('exception', (err: unknown) => {
          writeEvent('error', { message: formatErrorMessage(err) });
        });

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 20_000);

        const cleanup = () => {
          clearInterval(keepAlive);
          wsClient.closeAll();
        };

        req.on('close', cleanup);
        res.on('close', cleanup);

        try {
          await wsClient.subscribe([
            { type: 'candle', coin, interval },
            { type: 'l2Book', coin, fast: true },
            { type: 'activeAssetCtx', coin },
            ...(includeTrades ? [{ type: 'trades' as const, coin }] : []),
          ]);
        } catch (err) {
          writeEvent('error', { message: formatErrorMessage(err) });
          cleanup();
          if (!res.writableEnded) res.end();
        }
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof UnknownCoinError || err instanceof InvalidIntervalError || err instanceof InvalidQueryError || err instanceof ComparisonError || err instanceof AccountChartError || err instanceof MarketHeatmapError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      sendJson(res, 502, { error: formatErrorMessage(err) });
    }
  });
}

async function readPackageVersion(): Promise<string> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const pkgPath = path.resolve(__dirname, '../package.json');
  const raw = await fs.readFile(pkgPath, 'utf8');
  const parsed = JSON.parse(raw) as { version?: string };
  return parsed.version ?? '0.0.0';
}

async function main(): Promise<void> {
  let config: CliConfig;
  try {
    config = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(formatErrorMessage(err));
    process.exit(2);
  }

  if (config.showVersion) {
    console.log(await readPackageVersion());
    process.exit(0);
  }

  if (config.showHelp) {
    console.log(`Usage: hyperliquid-live-chart [options]

Start a local real-time Hyperliquid candlestick and L2 order book web UI.
No API keys required.

Options:
  --port <n>    HTTP port to listen on (default: 3080, or PORT env)
  --host <ip>   Bind host (default: 127.0.0.1, or HOST env)
  --testnet     Connect to Hyperliquid testnet
  -v, --version Show package version and exit
  -h, --help    Show this help message
`);
    process.exit(0);
  }

  const server = await createLiveChartServer({ testnet: config.testnet });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.listen(config.port, config.host, () => {
    const netLabel = config.testnet ? 'testnet' : 'mainnet';
    console.log(`hyperliquid-live-chart (${netLabel}) listening on http://${config.host}:${config.port}`);
  });
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
