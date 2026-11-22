import { Bar } from '../../../api/market-data/types.gen';
import type { ChartBar } from './chart';

export type Interval = '1m' | '5m' | '1d';

/**
 * The one place where a price or quantity string of the API ("65432.10987654") becomes a number. The chart library draws numbers, and
 * that is all this is for: nothing is added, multiplied or rounded to money. (A double keeps about 15 significant digits, which is
 * plenty to draw a candle and not what an order is ever computed from.)
 */
export function price8ToNumber(value: string): number {
  return Number(value);
}

export function intervalSeconds(interval: Interval): number {
  return { '1m': 60, '5m': 300, '1d': 86400 }[interval];
}

export function barToChart(bar: Bar): ChartBar {
  return {
    time: Date.parse(bar.start) / 1000,
    open: price8ToNumber(bar.open),
    high: price8ToNumber(bar.high),
    low: price8ToNumber(bar.low),
    close: price8ToNumber(bar.close),
  };
}

export type LiveUpdate =
  { action: 'none' } | { action: 'refetch' } | { action: 'update'; bar: ChartBar; updated: Bar };

/**
 * What a latest price (the replay clock's newest tick, ADR-017) does to the loaded bars:
 * - it falls inside the newest bar and that bar is still open: the bar's close becomes the price, and high and low stretch;
 * - it is past the newest bar's bucket (or there are no bars): a new bar has begun, so fetch the newest page again;
 * - otherwise nothing (an older price, or a newest bar that is final).
 * `updated` is the same bar with the price written back as strings, so the next comparison starts from the right numbers.
 */
export function applyLatest(
  bars: Bar[],
  latest: { price: string; tsUs: number },
  interval: Interval,
): LiveUpdate {
  const last = bars.at(-1);
  if (!last) return { action: 'refetch' };
  const start = Date.parse(last.start) / 1000;
  const seconds = Math.floor(latest.tsUs / 1_000_000);
  if (seconds >= start + intervalSeconds(interval)) return { action: 'refetch' };
  if (seconds < start || last.final) return { action: 'none' };
  const price = price8ToNumber(latest.price);
  const updated: Bar = {
    ...last,
    close: latest.price,
    high: price > price8ToNumber(last.high) ? latest.price : last.high,
    low: price < price8ToNumber(last.low) ? latest.price : last.low,
  };
  return { action: 'update', bar: barToChart(updated), updated };
}
