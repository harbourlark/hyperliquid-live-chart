import type {
  Candle,
  FrontendOpenOrder,
  GetCandlesRequest,
  PerpPosition,
  ResolvedAsset,
  RestClient,
} from '@siebly/hyperliquid-api';

export type AccountChartClient = Pick<
  RestClient,
  | 'getCandles'
  | 'getPerpAccountSummary'
  | 'getFrontendOpenOrders'
  | 'getUserFillsByTime'
  | 'getUserFundingHistory'
  | 'getSpotBalances'
  | 'getSpotMetadata'
>;

export class AccountChartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountChartError';
  }
}

export function normaliseAccountAddress(raw: string | null | undefined): string {
  const value = (raw ?? '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new AccountChartError('user must be a public Hyperliquid address: 0x followed by 40 hexadecimal characters.');
  }
  return value.toLowerCase();
}

export interface AccountChartOptions {
  user: string;
  coin: string;
  kind: Exclude<ResolvedAsset['kind'], 'outcome'>;
  interval: GetCandlesRequest['interval'];
  intervalMs: number;
  bars?: number;
  endTime?: number;
  maxPages?: number;
}

export interface AccountCandle {
  time: number;
  endTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface AccountFill {
  time: number;
  tradeId: number;
  orderId: number;
  hash: string;
  side: 'buy' | 'sell';
  direction: string;
  price: number;
  size: number;
  notional: number;
  closedPnl: number;
  crossed: boolean;
  candleTime: number | null;
}

export interface AccountOrder {
  orderId: number;
  parentOrderId: number | null;
  side: 'buy' | 'sell';
  type: string;
  limitPrice: number;
  size: number;
  originalSize: number;
  reduceOnly: boolean;
  isTrigger: boolean;
  triggerPrice: number | null;
  triggerCondition: string | null;
  timestamp: number;
}

export interface AccountPosition {
  side: 'long' | 'short';
  size: PerpPosition['szi'];
  entryPrice: number | null;
  liquidationPrice: number | null;
  positionValue: number;
  unrealisedPnl: number;
  marginUsed: number;
  leverage: number;
  marginMode: 'cross' | 'isolated';
}

export interface AccountSpotBalance {
  token: string;
  total: string;
  hold: string;
}

export interface AccountFundingPayment {
  time: number;
  amount: number;
  fundingRate: number;
  positionSize: number;
}

export interface AccountChart {
  user: string;
  coin: string;
  kind: AccountChartOptions['kind'];
  interval: AccountChartOptions['interval'];
  startTime: number;
  endTime: number;
  candles: AccountCandle[];
  position: AccountPosition | null;
  spotBalances: AccountSpotBalance[];
  orders: AccountOrder[];
  fills: AccountFill[];
  funding: AccountFundingPayment[];
  history: {
    fillsComplete: boolean;
    fundingComplete: boolean;
  };
  summary: {
    fillCount: number;
    buySize: number;
    sellSize: number;
    buyNotional: number;
    sellNotional: number;
    averageBuyPrice: number | null;
    averageSellPrice: number | null;
    closedPnl: number;
    fundingPayments: number;
    netFunding: number;
  };
}

function num(value: string | number, field: string): number {
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
  if (!Number.isFinite(n)) throw new Error('Hyperliquid returned an invalid account value for ' + field + '.');
  return n;
}

function nullableNum(value: string | null | undefined, field: string): number | null {
  return value === null || value === undefined || value === '' ? null : num(value, field);
}

function side(value: 'A' | 'B'): 'buy' | 'sell' {
  return value === 'B' ? 'buy' : 'sell';
}

async function paginate<T extends { time: number }>(
  load: (startTime: number, endTime: number) => Promise<T[]>,
  key: (row: T) => string,
  startTime: number,
  endTime: number,
  maxPages: number,
  name: string,
  newestFirst = false,
): Promise<{ rows: T[]; complete: boolean }> {
  const unique = new Map<string, T>();
  let cursor = newestFirst ? endTime : startTime;
  let complete = false;
  for (let page = 0; page < maxPages; page++) {
    const rows = newestFirst ? await load(startTime, cursor) : await load(cursor, endTime);
    if (!Array.isArray(rows)) throw new Error('Hyperliquid returned an invalid ' + name + ' history.');
    let added = 0;
    let boundary = newestFirst ? Infinity : -Infinity;
    for (const row of rows) {
      if (!Number.isFinite(row.time)) throw new Error('Hyperliquid returned an invalid ' + name + ' timestamp.');
      boundary = newestFirst ? Math.min(boundary, row.time) : Math.max(boundary, row.time);
      if (row.time < startTime || row.time > endTime) continue;
      const id = key(row);
      if (!unique.has(id)) {
        unique.set(id, row);
        added++;
      }
    }
    // A time-range response with fewer than 500 records is the final page.
    if (rows.length < 500) {
      complete = true;
      break;
    }
    if (!Number.isFinite(boundary) || added === 0) break;
    if (newestFirst ? boundary > cursor : boundary < cursor) break;
    // Reuse the boundary timestamp because several records can share it.
    cursor = boundary;
  }
  return { rows: [...unique.values()].sort((a, b) => a.time - b.time), complete };
}

const accountMethods = [
  'getCandles',
  'getPerpAccountSummary',
  'getFrontendOpenOrders',
  'getUserFillsByTime',
  'getUserFundingHistory',
  'getSpotBalances',
  'getSpotMetadata',
] as const;

export function isAccountChartClient(client: object): client is AccountChartClient {
  return accountMethods.every((name) => name in client && typeof (client as Record<string, unknown>)[name] === 'function');
}

/**
 * Load a read-only view of one public account on one market.
 * Position, balances and open orders are current snapshots.
 */
export async function loadAccountChart(client: AccountChartClient, options: AccountChartOptions): Promise<AccountChart> {
  const user = normaliseAccountAddress(options.user);
  const { coin, kind, interval, intervalMs } = options;
  const bars = options.bars ?? 200;
  const maxPages = options.maxPages ?? 5;
  const endTime = options.endTime ?? Date.now();
  if (!Number.isInteger(bars) || bars < 1 || bars > 500) {
    throw new AccountChartError('bars must be an integer between 1 and 500.');
  }
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10) {
    throw new AccountChartError('maxPages must be an integer between 1 and 10.');
  }
  if (!Number.isFinite(endTime) || endTime < 0 || !Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new AccountChartError('endTime and intervalMs must be valid timestamps and durations.');
  }
  const requestedStart = Math.max(0, endTime - (bars + 1) * intervalMs);
  const rawCandles = await client.getCandles({ coin, interval, startTime: requestedStart, endTime });
  if (!Array.isArray(rawCandles)) throw new Error('Hyperliquid returned invalid candles.');
  const candleMap = new Map<number, AccountCandle>();
  for (const c of rawCandles) {
    if (c.s !== coin || c.t > endTime || c.T < requestedStart) continue;
    candleMap.set(c.t, {
      time: num(c.t, 'candle time'),
      endTime: num(c.T, 'candle end time'),
      open: num(c.o, 'candle open'),
      high: num(c.h, 'candle high'),
      low: num(c.l, 'candle low'),
      close: num(c.c, 'candle close'),
      volume: num(c.v, 'candle volume'),
    });
  }
  const candles = [...candleMap.values()].sort((a, b) => a.time - b.time).slice(-bars);
  const startTime = candles[0]?.time ?? Math.max(0, endTime - bars * intervalMs);
  const dex = kind === 'hip3' && coin.includes(':') ? coin.slice(0, coin.indexOf(':')) : undefined;
  const account = dex ? { user, dex } : { user };

  const current = kind === 'spot'
    ? Promise.all([client.getSpotBalances({ user }), client.getSpotMetadata()]).then(([balances, meta]): {
        position: PerpPosition | undefined;
        spotBalances: AccountSpotBalance[];
      } => {
        const pair = meta.universe.find((p) => p.name === coin || '@' + p.index === coin);
        if (!pair) throw new Error('Hyperliquid returned no spot metadata for ' + coin + '.');
        const spotBalances = pair.tokens.map((index) => {
          const token = meta.tokens.find((t) => t.index === index);
          if (!token) throw new Error('Hyperliquid returned incomplete spot metadata for ' + coin + '.');
          const balance = balances.balances.find((b) => b.token === index);
          return { token: token.name, total: balance?.total ?? '0', hold: balance?.hold ?? '0' };
        });
        return { position: undefined, spotBalances };
      })
    : client.getPerpAccountSummary(account).then((summary) => ({
        position: summary.assetPositions.find((p) => p.position.coin === coin)?.position,
        spotBalances: [] as AccountSpotBalance[],
      }));

  const [state, openOrders, fillHistory, fundingHistory] = await Promise.all([
    current,
    client.getFrontendOpenOrders(account),
    paginate(
      (from, to) => client.getUserFillsByTime({ user, startTime: from, endTime: to, aggregateByTime: false, reversed: true }),
      (f) => JSON.stringify([f.coin, f.time, f.tid, f.oid, f.side]),
      startTime, endTime, maxPages, 'fill', true,
    ),
    kind === 'spot'
      ? Promise.resolve({ rows: [], complete: true })
      : paginate(
          (from, to) => client.getUserFundingHistory({ user, startTime: from, endTime: to }),
          (f) => JSON.stringify([f.time, f.hash, f.delta]),
          startTime, endTime, maxPages, 'funding',
        ),
  ]);

  const candleFor = (time: number): number | null => {
    let low = 0;
    let high = candles.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const c = candles[mid];
      if (time < c.time) high = mid - 1;
      else if (time > c.endTime) low = mid + 1;
      else return c.time;
    }
    return null;
  };

  const fills: AccountFill[] = fillHistory.rows.filter((f) => f.coin === coin).map((f) => {
    const price = num(f.px, 'fill price');
    const size = num(f.sz, 'fill size');
    return {
      time: f.time,
      tradeId: f.tid,
      orderId: f.oid,
      hash: f.hash,
      side: side(f.side),
      direction: f.dir,
      price,
      size,
      notional: price * size,
      closedPnl: num(f.closedPnl, 'closed PnL'),
      crossed: f.crossed,
      candleTime: candleFor(f.time),
    };
  });

  const orders: AccountOrder[] = [];
  const seenOrders = new Set<number>();
  const pending: { order: FrontendOpenOrder; parent: number | null }[] =
    openOrders.map((order) => ({ order, parent: null }));
  for (let i = 0; i < pending.length; i++) {
    const { order, parent } = pending[i];
    if (seenOrders.has(order.oid)) {
      if (parent !== null) {
        const existing = orders.find((o) => o.orderId === order.oid);
        if (existing && existing.parentOrderId === null) existing.parentOrderId = parent;
      }
      continue;
    }
    seenOrders.add(order.oid);
    for (const child of order.children ?? []) pending.push({ order: child, parent: order.oid });
    if (order.coin !== coin) continue;
    orders.push({
      orderId: order.oid,
      parentOrderId: parent,
      side: side(order.side),
      type: order.orderType,
      limitPrice: num(order.limitPx, 'order price'),
      size: num(order.sz, 'order size'),
      originalSize: num(order.origSz, 'original order size'),
      reduceOnly: order.reduceOnly,
      isTrigger: order.isTrigger,
      triggerPrice: order.isTrigger ? nullableNum(order.triggerPx, 'trigger price') : null,
      triggerCondition: order.isTrigger ? order.triggerCondition : null,
      timestamp: order.timestamp,
    });
  }

  const funding: AccountFundingPayment[] = fundingHistory.rows
    .filter((f) => f.delta.coin === coin)
    .map((f) => ({
      time: f.time,
      amount: num(f.delta.usdc, 'funding amount'),
      fundingRate: num(f.delta.fundingRate, 'funding rate'),
      positionSize: num(f.delta.szi, 'funding position'),
    }));

  const p = state.position;
  const signedSize = p ? num(p.szi, 'position size') : 0;
  const position: AccountPosition | null = p && signedSize !== 0 ? {
    side: signedSize > 0 ? 'long' : 'short',
    size: p.szi,
    entryPrice: nullableNum(p.entryPx, 'entry price'),
    liquidationPrice: nullableNum(p.liquidationPx, 'liquidation price'),
    positionValue: num(p.positionValue, 'position value'),
    unrealisedPnl: num(p.unrealizedPnl, 'unrealised PnL'),
    marginUsed: num(p.marginUsed, 'margin used'),
    leverage: p.leverage.value,
    marginMode: p.leverage.type,
  } : null;

  const summary: AccountChart['summary'] = {
    fillCount: fills.length,
    buySize: 0, sellSize: 0, buyNotional: 0, sellNotional: 0,
    averageBuyPrice: null, averageSellPrice: null,
    closedPnl: 0, fundingPayments: funding.length, netFunding: 0,
  };
  for (const f of fills) {
    if (f.side === 'buy') {
      summary.buySize += f.size;
      summary.buyNotional += f.notional;
    } else {
      summary.sellSize += f.size;
      summary.sellNotional += f.notional;
    }
    summary.closedPnl += f.closedPnl;
  }
  for (const f of funding) summary.netFunding += f.amount;
  summary.averageBuyPrice = summary.buySize > 0 ? summary.buyNotional / summary.buySize : null;
  summary.averageSellPrice = summary.sellSize > 0 ? summary.sellNotional / summary.sellSize : null;

  return {
    user, coin, kind, interval, startTime, endTime, candles, position, spotBalances: state.spotBalances,
    orders, fills, funding,
    history: { fillsComplete: fillHistory.complete && fillHistory.rows.length < 10_000, fundingComplete: fundingHistory.complete },
    summary,
  };
}

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const safe = /^[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function accountFillsToCsv(chart: AccountChart): string {
  const rows: (string | number | boolean | null)[][] = [[
    'user', 'coin', 'time', 'trade_id', 'order_id', 'hash', 'side', 'direction',
    'price', 'size', 'notional', 'closed_pnl', 'crossed', 'candle_time', 'fills_history_complete',
  ]];
  for (const f of chart.fills) {
    rows.push([
      chart.user, chart.coin, new Date(f.time).toISOString(), f.tradeId, f.orderId, f.hash,
      f.side, f.direction, f.price, f.size, f.notional, f.closedPnl, f.crossed,
      f.candleTime === null ? null : new Date(f.candleTime).toISOString(), chart.history.fillsComplete,
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}
