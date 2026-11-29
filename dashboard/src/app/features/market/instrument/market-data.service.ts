import { Injectable } from '@angular/core';
import { getBars, getInstrument, getLatestPrices } from '../../../api/market-data/sdk.gen';
import { Bar } from '../../../api/market-data/types.gen';
import type { Interval } from './format';

export interface BarsPage {
  items: Bar[];
  prevCursor: string | null;
  nextCursor: string | null;
}

export interface LatestQuote {
  price: string;
  tsUs: number;
}

/**
 * The market-data calls of the instrument page, through the generated client. Every method rejects with an Error whose message is the
 * problem's title (or a plain sentence when the service cannot be reached), ready to show.
 */
@Injectable({ providedIn: 'root' })
export class MarketDataService {
  async loadInstrument(symbol: string): Promise<{ symbol: string; name: string }> {
    const data = await this.call(() => getInstrument({ path: { symbol } }));
    return { symbol: data.symbol, name: data.name };
  }

  async loadBars(symbol: string, interval: Interval, cursor?: string): Promise<BarsPage> {
    const page = await this.call(() =>
      getBars({ path: { symbol }, query: { interval, ...(cursor ? { cursor } : {}) } }),
    );
    return {
      items: page.items,
      prevCursor: page.prevCursor ?? null,
      nextCursor: page.nextCursor ?? null,
    };
  }

  /** The symbol's latest price, or null when it has no tick yet. */
  async loadLatest(symbol: string): Promise<LatestQuote | null> {
    const data = await this.call(() => getLatestPrices({ query: { symbols: [symbol] } }));
    const price = data.prices[0];
    return price ? { price: price.price, tsUs: price.tsUs } : null;
  }

  /** The latest prices of several symbols in one call (up to 50), by symbol; a symbol with no tick yet is left out. */
  async loadLatestMany(symbols: string[]): Promise<Record<string, LatestQuote>> {
    if (symbols.length === 0) return {};
    const data = await this.call(() => getLatestPrices({ query: { symbols } }));
    return Object.fromEntries(data.prices.map((p) => [p.symbol, { price: p.price, tsUs: p.tsUs }]));
  }

  private async call<T>(request: () => Promise<{ data?: T; error?: unknown }>): Promise<T> {
    let result;
    try {
      result = await request();
    } catch {
      throw new Error('The market-data service cannot be reached');
    }
    if (result.error || result.data === undefined) {
      throw new Error(
        (result.error as { title?: string } | undefined)?.title || 'Something went wrong',
      );
    }
    return result.data;
  }
}
