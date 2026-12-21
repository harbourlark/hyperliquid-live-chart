#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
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

export function normaliseCoin(raw: string | null | undefined, fallback = 'BTC'): string {
  const cleaned = (raw ?? fallback).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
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

export interface LiveChartRestClient {
  getCandles(params: GetCandlesRequest): Promise<Candle[]>;
  getOrderBook(params: GetOrderBookRequest): Promise<OrderBookResponse | null>;
  getPerpAssetContexts(params?: { dex?: string }): Promise<PerpMetaAndAssetContexts>;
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

  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlContent);
        return;
      }

      if (reqUrl.pathname === '/api/health') {
        sendJson(res, 200, { ok: true, testnet });
        return;
      }

      if (reqUrl.pathname === '/api/candles') {
        const coin = normaliseCoin(reqUrl.searchParams.get('coin'));
        const rawInterval = reqUrl.searchParams.get('interval') ?? '1m';
        const interval: SupportedInterval = isSupportedInterval(rawInterval) ? rawInterval : '1m';
        const barsRaw = Number.parseInt(reqUrl.searchParams.get('bars') ?? '200', 10);
        const bars = Math.min(500, Math.max(10, Number.isFinite(barsRaw) ? barsRaw : 200));

        const endTime = Date.now();
        const startTime = endTime - bars * INTERVAL_MS[interval];

        const rawCandles = await restClient.getCandles({
          coin,
          interval,
          startTime,
          endTime,
        });

        const candles = rawCandles
          .map(toChartCandle)
          .sort((a, b) => a.time - b.time);

        sendJson(res, 200, { coin, interval, testnet, candles });
        return;
      }

      if (reqUrl.pathname === '/api/analytics') {
        const coin = normaliseCoin(reqUrl.searchParams.get('coin'));
        const rawInterval = reqUrl.searchParams.get('interval') ?? '1m';
        const interval: SupportedInterval = isSupportedInterval(rawInterval) ? rawInterval : '1m';
        const barsRaw = Number.parseInt(reqUrl.searchParams.get('bars') ?? '200', 10);
        const bars = Math.min(500, Math.max(10, Number.isFinite(barsRaw) ? barsRaw : 200));
        const depthRaw = Number.parseInt(reqUrl.searchParams.get('levels') ?? '10', 10);
        const levels = Math.min(20, Math.max(1, Number.isFinite(depthRaw) ? depthRaw : 10));

        const endTime = Date.now();
        const startTime = endTime - bars * INTERVAL_MS[interval];

        const [rawCandles, book, metaAndCtxs] = await Promise.all([
          restClient.getCandles({ coin, interval, startTime, endTime }),
          restClient.getOrderBook({ coin }),
          restClient.getPerpAssetContexts(),
        ]);

        const candles = rawCandles.map(toChartCandle).sort((a, b) => a.time - b.time);
        const summary = summariseCandles(candles);
        const vwapPoints = computeVwapSeries(candles);
        const [bids, asks] = book?.levels ?? [[], []];
        const orderBook = computeOrderBookImbalance(bids, asks, levels);

        const [meta, contexts] = metaAndCtxs;
        const assetIdx = meta.universe.findIndex((u) => u.name.toUpperCase() === coin);
        let funding: FundingAnalytics | null = null;
        if (assetIdx >= 0 && contexts[assetIdx]) {
          const ctx = contexts[assetIdx];
          funding = computeFundingAnnualised(ctx.funding, ctx.markPx, ctx.openInterest);
        }

        sendJson(res, 200, {
          coin,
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
        const coin = normaliseCoin(reqUrl.searchParams.get('coin'));
        const rawInterval = reqUrl.searchParams.get('interval') ?? '1m';
        const interval: SupportedInterval = isSupportedInterval(rawInterval) ? rawInterval : '1m';

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        const writeEvent = (eventName: string, data: unknown) => {
          if (res.writableEnded) return;
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        writeEvent('ready', { coin, interval, testnet });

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
          }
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
      sendJson(res, 500, { error: formatErrorMessage(err) });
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
