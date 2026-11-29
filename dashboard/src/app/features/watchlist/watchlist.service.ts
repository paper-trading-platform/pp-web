import { Injectable } from '@angular/core';
import {
  createWatchlist,
  deleteWatchlist,
  listWatchlists,
  replaceWatchlist,
} from '../../api/market-data/sdk.gen';
import type { Watchlist } from '../../api/market-data/types.gen';

export interface WatchlistView {
  id: string;
  name: string;
  symbols: string[];
  createdAt: string;
  updatedAt: string;
}

const UNREACHABLE = 'The market-data service cannot be reached';

/** What the user is told about a failed call: the first message of a 400's fields, a plain sentence for the 10-list limit, else the title. */
export function messageOf(error: unknown): string {
  const problem = (error ?? {}) as { type?: unknown; title?: unknown; errors?: unknown };
  if (typeof problem.type === 'string' && problem.type.endsWith(':limit-reached')) {
    return 'You can have at most 10 watchlists.';
  }
  if (problem.errors && typeof problem.errors === 'object') {
    for (const [field, messages] of Object.entries(problem.errors as Record<string, unknown>)) {
      if (Array.isArray(messages) && typeof messages[0] === 'string')
        return `${field}: ${messages[0]}`;
    }
  }
  return typeof problem.title === 'string' && problem.title
    ? problem.title
    : 'Something went wrong';
}

function view(w: Watchlist): WatchlistView {
  return {
    id: w.id,
    name: w.name,
    symbols: [...w.symbols],
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

/**
 * The watchlist calls through the generated client. Every method rejects with an Error whose message is ready to show. The user is the
 * session's: the interceptor adds the token, and nothing here ever names a user.
 */
@Injectable({ providedIn: 'root' })
export class WatchlistService {
  async list(): Promise<WatchlistView[]> {
    const data = await this.run(() => listWatchlists());
    return data.items.map(view);
  }

  async create(name: string, symbols: string[] = []): Promise<WatchlistView> {
    return view(await this.run(() => createWatchlist({ body: { name, symbols } })));
  }

  async replace(id: string, name: string, symbols: string[]): Promise<WatchlistView> {
    return view(await this.run(() => replaceWatchlist({ path: { id }, body: { name, symbols } })));
  }

  async remove(id: string): Promise<void> {
    let result;
    try {
      result = await deleteWatchlist({ path: { id } });
    } catch {
      throw new Error(UNREACHABLE);
    }
    if (result.error) throw new Error(messageOf(result.error));
  }

  private async run<T>(request: () => Promise<{ data?: T; error?: unknown }>): Promise<T> {
    let result;
    try {
      result = await request();
    } catch {
      throw new Error(UNREACHABLE);
    }
    if (result.error || result.data === undefined) throw new Error(messageOf(result.error));
    return result.data;
  }
}
