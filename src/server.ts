#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type DefaultLogger,
  type GetCandlesRequest,
  type WebsocketMessageEvent,
} from '@siebly/hyperliquid-api';

export type SupportedInterval = GetCandlesRequest['interval'];

export interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const INTERVAL_MS: Record<SupportedInterval, number> = {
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

interface CliConfig {
  port: number;
  host: string;
  testnet: boolean;
}

function parseCliArgs(argv: string[]): CliConfig {
  let port = Number.parseInt(process.env.PORT ?? '3080', 10) || 3080;
  let host = process.env.HOST ?? '127.0.0.1';
  let testnet = process.env.HYPERLIQUID_TESTNET === 'true';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = Number.parseInt(argv[++i], 10) || port;
    } else if (arg === '--host' && argv[i + 1]) {
      host = argv[++i];
    } else if (arg === '--testnet') {
      testnet = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: hyperliquid-live-chart [options]

Start a local real-time Hyperliquid candlestick and L2 order book web UI.
No API keys required.

Options:
  --port <n>    HTTP port to listen on (default: 3080, or PORT env)
  --host <ip>   Bind host (default: 127.0.0.1, or HOST env)
  --testnet     Connect to Hyperliquid testnet
  -h, --help    Show this help message
`);
      process.exit(0);
    }
  }

  return { port, host, testnet };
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

async function main(): Promise<void> {
  const config = parseCliArgs(process.argv.slice(2));
  const restClient = new RestClient({ testnet: config.testnet });

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const publicHtmlPath = path.resolve(__dirname, '../public/index.html');
  const htmlContent = await fs.readFile(publicHtmlPath, 'utf8');

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlContent);
        return;
      }

      if (reqUrl.pathname === '/api/health') {
        sendJson(res, 200, { ok: true, testnet: config.testnet });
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

        sendJson(res, 200, { coin, interval, testnet: config.testnet, candles });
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

        writeEvent('ready', { coin, interval, testnet: config.testnet });

        const wsClient = new WebsocketClient(
          {
            testnet: config.testnet,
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

  server.listen(config.port, config.host, () => {
    const netLabel = config.testnet ? 'testnet' : 'mainnet';
    console.log(`hyperliquid-live-chart (${netLabel}) listening on http://${config.host}:${config.port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
