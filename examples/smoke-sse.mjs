#!/usr/bin/env node
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, '../dist/server.js');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not allocate ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server did not become healthy within ${timeoutMs}ms`);
}

async function readSseEvents(url, neededEvents, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const seen = new Map();

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok || !res.body) {
      throw new Error(`SSE endpoint returned HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';

      for (const chunk of chunks) {
        let eventName = 'message';
        let dataLine = '';
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          if (line.startsWith('data:')) dataLine = line.slice(5).trim();
        }
        if (!dataLine) continue;
        if (!seen.has(eventName)) {
          seen.set(eventName, JSON.parse(dataLine));
        }
        if (neededEvents.every((name) => seen.has(name))) {
          controller.abort();
          return seen;
        }
      }
    }
  } catch (err) {
    if (!(err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
  } finally {
    clearTimeout(timer);
  }

  return seen;
}

async function run() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [serverEntry, '--port', String(port), '--host', '127.0.0.1'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d.toString();
  });

  try {
    const health = await waitForHealth(baseUrl);
    if (!health.ok) throw new Error('Health check returned ok=false');
    console.log('[ok] GET /api/health ->', JSON.stringify(health));

    const htmlRes = await fetch(`${baseUrl}/`);
    const html = await htmlRes.text();
    if (!htmlRes.ok || !html.includes('lightweight-charts')) {
      throw new Error('Root HTML missing lightweight-charts bundle reference');
    }
    console.log(`[ok] GET / -> HTTP ${htmlRes.status} (${html.length} bytes, Lightweight Charts v5)`);

    const candlesRes = await fetch(`${baseUrl}/api/candles?coin=BTC&interval=1m&bars=20`);
    const candlesJson = await candlesRes.json();
    if (!candlesRes.ok || !Array.isArray(candlesJson.candles) || candlesJson.candles.length < 10) {
      throw new Error(`Unexpected /api/candles response: ${JSON.stringify(candlesJson).slice(0, 200)}`);
    }
    const lastBar = candlesJson.candles[candlesJson.candles.length - 1];
    console.log(
      `[ok] GET /api/candles -> ${candlesJson.candles.length} BTC 1m bars (latest close=${lastBar.close})`,
    );

    const analyticsRes = await fetch(`${baseUrl}/api/analytics?coin=BTC&interval=1m&bars=20&levels=10`);
    const analyticsJson = await analyticsRes.json();
    if (
      !analyticsRes.ok ||
      !analyticsJson.summary ||
      !Array.isArray(analyticsJson.vwapPoints) ||
      analyticsJson.vwapPoints.length < 10 ||
      analyticsJson.orderBook?.bestBid === null
    ) {
      throw new Error(`Unexpected /api/analytics response: ${JSON.stringify(analyticsJson).slice(0, 240)}`);
    }
    console.log(
      `[ok] GET /api/analytics -> vwap=${analyticsJson.summary.vwap}, spreadBps=${analyticsJson.orderBook.spreadBps}, imbalance=${analyticsJson.orderBook.imbalanceRatio}, fundingAnnual=${analyticsJson.funding?.annualisedPct}%`,
    );

    const needed = ['ready', 'l2Book', 'ctx'];
    const events = await readSseEvents(`${baseUrl}/api/stream?coin=BTC&interval=1m`, needed, 15_000);
    for (const name of needed) {
      if (!events.has(name)) {
        throw new Error(`Did not receive expected SSE event "${name}" within timeout`);
      }
    }
    const book = events.get('l2Book');
    const ctx = events.get('ctx');
    const topBid = book.bids?.[0]?.px;
    const topAsk = book.asks?.[0]?.px;
    console.log(
      `[ok] GET /api/stream -> received ready, l2Book (bid=${topBid}, ask=${topAsk}), ctx (markPx=${ctx.markPx}, funding=${ctx.funding})`,
    );
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 2000);
    });
  }

  if (stderr.trim().length > 0) {
    console.error('[warn] server stderr:', stderr.trim());
  }
  console.log('Smoke test passed.');
}

run().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exit(1);
});
