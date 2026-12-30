import type { FundingHistory, GetFundingHistoryRequest } from '@siebly/hyperliquid-api';

const DAY = 86_400_000;
const PAGE_SIZE = 500;

export interface FundingHistoryClient {
  getFundingHistory(params: GetFundingHistoryRequest): Promise<FundingHistory[]>;
}

export interface ChartFundingPoint {
  time: number;
  fundingRate: number;
  premium: number | null;
  cumulativeFundingRate: number;
}

export interface DailyFunding {
  date: string;
  count: number;
  fundingRate: number;
  averageFundingRate: number;
}

export interface ChartFundingHistory {
  coin: string;
  supported: boolean;
  startTime: number;
  endTime: number;
  complete: boolean;
  points: ChartFundingPoint[];
  daily: DailyFunding[];
  summary: {
    count: number;
    cumulativeFundingRate: number;
    averageFundingRate: number | null;
    annualisedFundingRate: number | null;
    minimumFundingRate: number | null;
    maximumFundingRate: number | null;
    positive: number;
    negative: number;
    zero: number;
  };
}

export async function loadFundingHistory(
  client: FundingHistoryClient,
  coin: string,
  startTime: number,
  endTime: number,
): Promise<ChartFundingHistory> {
  const byTime = new Map<number, FundingHistory>();
  let cursor = startTime;
  let complete = false;
  for (let page = 0; page < 5 && cursor <= endTime; page++) {
    const rows = await client.getFundingHistory({ coin, startTime: cursor, endTime });
    if (!Array.isArray(rows)) throw new Error('Hyperliquid returned an invalid funding history.');
    let latest = -Infinity;
    for (const row of rows) {
      if (!Number.isFinite(row.time)) throw new Error('Hyperliquid returned an invalid funding timestamp.');
      latest = Math.max(latest, row.time);
      if (row.coin === coin && row.time >= startTime && row.time <= endTime) byTime.set(row.time, row);
    }
    if (rows.length < PAGE_SIZE || latest >= endTime) {
      complete = true;
      break;
    }
    if (!Number.isFinite(latest) || latest < cursor) {
      throw new Error('Hyperliquid funding history pagination did not advance.');
    }
    cursor = latest + 1;
  }

  let cumulative = 0;
  const points: ChartFundingPoint[] = [...byTime.values()]
    .sort((a, b) => a.time - b.time)
    .map((row) => {
      const fundingRate = Number(row.fundingRate);
      if (row.fundingRate === '' || !Number.isFinite(fundingRate)) {
        throw new Error('Hyperliquid returned an invalid funding rate.');
      }
      cumulative += fundingRate;
      const premium = row.premium === '' ? null : Number(row.premium);
      return {
        time: row.time,
        fundingRate,
        premium: premium !== null && Number.isFinite(premium) ? premium : null,
        cumulativeFundingRate: cumulative,
      };
    });

  const days = new Map<string, DailyFunding>();
  for (const p of points) {
    const date = new Date(p.time).toISOString().slice(0, 10);
    const day = days.get(date) ?? { date, count: 0, fundingRate: 0, averageFundingRate: 0 };
    day.count++;
    day.fundingRate += p.fundingRate;
    day.averageFundingRate = day.fundingRate / day.count;
    days.set(date, day);
  }
  const rates = points.map((p) => p.fundingRate);
  const average = rates.length ? cumulative / rates.length : null;
  return {
    coin,
    supported: true,
    startTime,
    endTime,
    complete,
    points,
    daily: [...days.values()],
    summary: {
      count: rates.length,
      cumulativeFundingRate: cumulative,
      averageFundingRate: average,
      annualisedFundingRate: average === null ? null : average * 24 * 365,
      minimumFundingRate: rates.length ? Math.min(...rates) : null,
      maximumFundingRate: rates.length ? Math.max(...rates) : null,
      positive: rates.filter((r) => r > 0).length,
      negative: rates.filter((r) => r < 0).length,
      zero: rates.filter((r) => r === 0).length,
    },
  };
}

export function unsupportedFundingHistory(coin: string, startTime: number, endTime: number): ChartFundingHistory {
  return {
    coin, supported: false, startTime, endTime, complete: true, points: [], daily: [],
    summary: {
      count: 0, cumulativeFundingRate: 0, averageFundingRate: null,
      annualisedFundingRate: null, minimumFundingRate: null, maximumFundingRate: null,
      positive: 0, negative: 0, zero: 0,
    },
  };
}

export const FUNDING_DAY_MS = DAY;

export function fundingHistoryToCsv(history: ChartFundingHistory): string {
  const coin = '"' + history.coin.replaceAll('"', '""') + '"';
  return [
    'coin,time,funding_rate,premium,cumulative_funding_rate',
    ...history.points.map((p) =>
      [coin, new Date(p.time).toISOString(), p.fundingRate, p.premium ?? '', p.cumulativeFundingRate].join(','),
    ),
  ].join('\n') + '\n';
}
