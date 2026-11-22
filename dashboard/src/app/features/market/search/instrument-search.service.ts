import { Injectable } from '@angular/core';
import { searchInstruments } from '../../../api/market-data/sdk.gen';
import { Instrument } from '../../../api/market-data/types.gen';

export interface SearchResult {
  items: Instrument[];
  nextCursor: string | null;
}

/** Instrument search through the generated client. Rejects with an Error whose message is the problem's title, ready to show. */
@Injectable({ providedIn: 'root' })
export class InstrumentSearchService {
  async search(q: string, cursor?: string): Promise<SearchResult> {
    let result;
    try {
      result = await searchInstruments({
        query: { ...(q ? { q } : {}), ...(cursor ? { cursor } : {}) },
      });
    } catch {
      throw new Error('The market-data service cannot be reached');
    }
    if (result.error || !result.data) {
      const title = (result.error as { title?: string } | undefined)?.title;
      throw new Error(title || 'Something went wrong');
    }
    return { items: result.data.items, nextCursor: result.data.nextCursor ?? null };
  }
}
