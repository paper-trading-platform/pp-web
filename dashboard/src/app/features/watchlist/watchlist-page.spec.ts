import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamPrice, StreamService, StreamState } from '../../core/stream/stream.service';
import { MarketDataService } from '../market/instrument/market-data.service';
import { WatchlistPage } from './watchlist-page';
import { WatchlistService, WatchlistView } from './watchlist.service';

const list = (id: string, name: string, symbols: string[]): WatchlistView => ({
  id,
  name,
  symbols,
  createdAt: '2026-01-02T10:00:00Z',
  updatedAt: '2026-01-02T10:00:00Z',
});

interface Deferred<T> {
  resolve: (v: T) => void;
  reject: (e: Error) => void;
}

/** A watchlist service whose answers the test controls. */
class FakeWatchlists {
  calls: { op: string; args: unknown[]; d: Deferred<unknown> }[] = [];
  private call<T>(op: string, ...args: unknown[]) {
    return new Promise<T>((resolve, reject) =>
      this.calls.push({ op, args, d: { resolve: resolve as (v: unknown) => void, reject } }),
    );
  }
  list() {
    return this.call<WatchlistView[]>('list');
  }
  create(name: string, symbols: string[] = []) {
    return this.call<WatchlistView>('create', name, symbols);
  }
  replace(id: string, name: string, symbols: string[]) {
    return this.call<WatchlistView>('replace', id, name, symbols);
  }
  remove(id: string) {
    return this.call<void>('remove', id);
  }
  last(op: string) {
    return this.calls.filter((c) => c.op === op).at(-1)!;
  }
}

class FakeStream {
  state = signal<StreamState>('idle');
  prices = signal<Record<string, StreamPrice>>({});
  lastError = signal<string | null>(null);
  follow = vi.fn();
  release = vi.fn();
}

class FakeMarket {
  latestCalls: {
    symbols: string[];
    d: Deferred<Record<string, { price: string; tsUs: number }>>;
  }[] = [];
  loadLatestMany(symbols: string[]) {
    return new Promise<Record<string, { price: string; tsUs: number }>>((resolve, reject) =>
      this.latestCalls.push({ symbols, d: { resolve, reject } }),
    );
  }
}

describe('WatchlistPage', () => {
  let api: FakeWatchlists;
  let stream: FakeStream;
  let market: FakeMarket;

  async function open() {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'watchlist', component: WatchlistPage },
          { path: 'market', children: [] },
        ]),
        { provide: WatchlistService, useValue: api },
        { provide: StreamService, useValue: stream },
        { provide: MarketDataService, useValue: market },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/watchlist');
    const el = harness.routeNativeElement as HTMLElement;
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(0);
      harness.detectChanges();
    };
    await settle();
    return { harness, el, settle };
  }

  async function loaded(lists: WatchlistView[], settle: () => Promise<void>) {
    api.last('list').d.resolve(lists);
    await settle();
  }

  const text = (el: HTMLElement) => el.textContent ?? '';
  const symbolsShown = (el: HTMLElement) =>
    [...el.querySelectorAll('tbody tr [data-symbol]')].map((n) => n.textContent!.trim());
  const click = (el: HTMLElement, selector: string) =>
    (el.querySelector(selector) as HTMLElement).click();
  const type = (el: HTMLElement, selector: string, value: string) => {
    const input = el.querySelector(selector) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    api = new FakeWatchlists();
    stream = new FakeStream();
    market = new FakeMarket();
  });
  afterEach(() => vi.useRealTimers());

  it('shows the loading state, then the first list with its symbols, and follows them on the stream', async () => {
    const { el, settle } = await open();
    expect(el.querySelector('[data-state="loading"]')).not.toBeNull();
    await loaded(
      [list('1', 'Majors', ['ETHUSDT', 'BTCUSDT']), list('2', 'Other', ['SOLUSDT'])],
      settle,
    );
    expect(el.querySelector('[data-state="loading"]')).toBeNull();
    expect(symbolsShown(el)).toEqual(['ETHUSDT', 'BTCUSDT']);
    expect(stream.follow).toHaveBeenLastCalledWith(expect.anything(), ['ETHUSDT', 'BTCUSDT']);
  });

  it('shows the error and tries again', async () => {
    const { el, settle } = await open();
    api.last('list').d.reject(new Error('The service cannot be reached'));
    await settle();
    expect(el.querySelector('[data-state="error"]')?.textContent).toContain('cannot be reached');
    click(el, '[data-state="error"] button');
    await settle();
    expect(api.calls.filter((c) => c.op === 'list')).toHaveLength(2);
  });

  it('with no list says so and creates the first one', async () => {
    const { el, settle } = await open();
    await loaded([], settle);
    expect(text(el)).toContain('no watchlist yet');
    type(el, '#new-list-name', 'Majors');
    click(el, '#new-list-form button');
    await settle();
    expect(api.last('create').args).toEqual(['Majors', []]);
    api.last('create').d.resolve(list('9', 'Majors', []));
    await settle();
    expect(text(el)).toContain('no symbols');
    expect(el.querySelector<HTMLSelectElement>('#list-select')!.value).toBe('9');
  });

  it('adds a symbol upper-cased through a replace and shows the answer of the server', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT'])], settle);
    type(el, '#add-symbol', ' ethusdt ');
    click(el, '#add-symbol-form button');
    await settle();
    expect(api.last('replace').args).toEqual(['1', 'Majors', ['BTCUSDT', 'ETHUSDT']]);
    api.last('replace').d.resolve(list('1', 'Majors', ['BTCUSDT', 'ETHUSDT']));
    await settle();
    expect(symbolsShown(el)).toEqual(['BTCUSDT', 'ETHUSDT']);
    expect(stream.follow).toHaveBeenLastCalledWith(expect.anything(), ['BTCUSDT', 'ETHUSDT']);
  });

  it('does not send a symbol that cannot be one, nor one that is already there', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT'])], settle);
    for (const bad of ['b', 'BTC-USDT', 'A'.repeat(21), '', 'BTCUSDT']) {
      type(el, '#add-symbol', bad);
      click(el, '#add-symbol-form button');
      await settle();
    }
    expect(api.calls.filter((c) => c.op === 'replace')).toHaveLength(0);
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('shows the server problem and keeps the list as it was', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT'])], settle);
    type(el, '#add-symbol', 'NOPEUSDT');
    click(el, '#add-symbol-form button');
    await settle();
    api.last('replace').d.reject(new Error('symbols: unknown symbols: NOPEUSDT'));
    await settle();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('unknown symbols: NOPEUSDT');
    expect(symbolsShown(el)).toEqual(['BTCUSDT']);
  });

  it('removes a symbol through a replace', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT', 'ETHUSDT'])], settle);
    click(el, 'tbody tr:first-child button[data-remove]');
    await settle();
    expect(api.last('replace').args).toEqual(['1', 'Majors', ['ETHUSDT']]);
    api.last('replace').d.resolve(list('1', 'Majors', ['ETHUSDT']));
    await settle();
    expect(symbolsShown(el)).toEqual(['ETHUSDT']);
    expect(stream.follow).toHaveBeenLastCalledWith(expect.anything(), ['ETHUSDT']);
  });

  it('serialises two quick edits: the second is built from the answer of the first', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'])], settle);
    click(el, 'tbody tr:nth-child(1) button[data-remove]'); // remove BTC
    click(el, 'tbody tr:nth-child(2) button[data-remove]'); // and the one that is second NOW (ETH)
    await settle();
    expect(api.calls.filter((c) => c.op === 'replace')).toHaveLength(1); // the second waits
    api.last('replace').d.resolve(list('1', 'Majors', ['ETHUSDT', 'SOLUSDT']));
    await settle();
    expect(api.calls.filter((c) => c.op === 'replace')).toHaveLength(2);
    expect(api.last('replace').args).toEqual(['1', 'Majors', ['SOLUSDT']]); // ETHUSDT taken out of the list the first edit produced
  });

  it('deletes the chosen list and moves to the next, and lets go of the stream when none is left', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'A', ['BTCUSDT']), list('2', 'B', ['ETHUSDT'])], settle);
    click(el, '#delete-list');
    await settle();
    expect(api.last('remove').args).toEqual(['1']);
    api.last('remove').d.resolve(undefined);
    await settle();
    expect(symbolsShown(el)).toEqual(['ETHUSDT']);
    click(el, '#delete-list');
    await settle();
    api.last('remove').d.resolve(undefined);
    await settle();
    expect(text(el)).toContain('no watchlist yet');
    expect(stream.follow).toHaveBeenLastCalledWith(expect.anything(), []);
  });

  it('shows prices from the stream as the strings they are, and a dash until one arrives', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT', 'ETHUSDT'])], settle);
    stream.prices.set({ BTCUSDT: { price: '65432.10987654', tsUs: 1, seq: 1 } });
    await settle();
    const cells = [...el.querySelectorAll('tbody tr [data-price]')].map((n) =>
      n.textContent!.trim(),
    );
    expect(cells).toEqual(['65432.10987654', '-']);
  });

  it('says Live or Delayed with the stream state', async () => {
    const { el, settle, harness } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT'])], settle);
    expect(el.querySelector('[data-live]')?.getAttribute('data-live')).toBe('false');
    stream.state.set('open');
    harness.detectChanges();
    expect(el.querySelector('[data-live]')?.getAttribute('data-live')).toBe('true');
  });

  it('fetches prices over REST at once, and every 3 s only while the stream is not open', async () => {
    const { settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT', 'ETHUSDT'])], settle);
    expect(market.latestCalls).toHaveLength(1);
    expect(market.latestCalls[0].symbols).toEqual(['BTCUSDT', 'ETHUSDT']);
    market.latestCalls[0].d.resolve({
      BTCUSDT: { price: '1.00000000', tsUs: 1 },
      ETHUSDT: { price: '2.00000000', tsUs: 1 },
    });
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(market.latestCalls).toHaveLength(2); // not live: it polls
    market.latestCalls[1].d.resolve({});
    await settle();
    stream.state.set('open');
    stream.prices.set({
      BTCUSDT: { price: '3.00000000', tsUs: 2, seq: 2 },
      ETHUSDT: { price: '4.00000000', tsUs: 2, seq: 2 },
    });
    await vi.advanceTimersByTimeAsync(6000);
    expect(market.latestCalls).toHaveLength(2); // live and every symbol has a price: no more calls
  });

  it('says that live prices cover the first 20 symbols of a longer list', async () => {
    const { el, settle } = await open();
    const many = Array.from({ length: 25 }, (_, i) => `SYM${String(i).padStart(3, '0')}`);
    await loaded([list('1', 'Big', many)], settle);
    expect(text(el)).toContain('first 20');
  });

  it('lets go of the stream and stops its timer when the page is left', async () => {
    const { harness, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT'])], settle);
    await harness.navigateByUrl('/market');
    expect(stream.release).toHaveBeenCalledTimes(1);
    const before = market.latestCalls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(market.latestCalls.length).toBe(before);
  });

  it('shows the newer of the stream price and the REST price, so a dropped stream does not freeze the table', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT'])], settle);
    stream.prices.set({ BTCUSDT: { price: '100.00000000', tsUs: 1, seq: 1 } });
    market.latestCalls[0].d.resolve({ BTCUSDT: { price: '105.00000000', tsUs: 5 } });
    await settle();
    expect(el.querySelector('[data-price]')?.textContent?.trim()).toBe('105.00000000'); // REST is newer
    stream.prices.set({ BTCUSDT: { price: '110.00000000', tsUs: 9, seq: 2 } });
    await settle();
    expect(el.querySelector('[data-price]')?.textContent?.trim()).toBe('110.00000000'); // the stream is newer again
  });

  it('forgets the price of a symbol that was taken out, so adding it again does not show an old one', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'Majors', ['BTCUSDT', 'ETHUSDT'])], settle);
    market.latestCalls[0].d.resolve({
      BTCUSDT: { price: '1.00000000', tsUs: 1 },
      ETHUSDT: { price: '2.00000000', tsUs: 1 },
    });
    await settle();
    click(el, 'tbody tr:nth-child(2) button[data-remove]');
    await settle();
    api.last('replace').d.resolve(list('1', 'Majors', ['BTCUSDT']));
    await settle();
    type(el, '#add-symbol', 'ETHUSDT');
    click(el, '#add-symbol-form button');
    await settle();
    api.last('replace').d.resolve(list('1', 'Majors', ['BTCUSDT', 'ETHUSDT']));
    await settle();
    const cells = [...el.querySelectorAll('tbody tr [data-price]')].map((n) =>
      n.textContent!.trim(),
    );
    expect(cells[1]).not.toBe('2.00000000'); // the old quote is gone: a dash until a new price comes
  });

  it('fetches the prices of a list chosen while a fetch of the one before was still on its way', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'A', ['BTCUSDT']), list('2', 'B', ['ETHUSDT'])], settle);
    expect(market.latestCalls).toHaveLength(1); // for A, not answered yet
    const select = el.querySelector<HTMLSelectElement>('#list-select')!;
    select.value = '2';
    select.dispatchEvent(new Event('change'));
    await settle();
    market.latestCalls[0].d.resolve({ BTCUSDT: { price: '1.00000000', tsUs: 1 } });
    await settle();
    expect(market.latestCalls).toHaveLength(2);
    expect(market.latestCalls[1].symbols).toEqual(['ETHUSDT']);
  });

  it('tells the user when the list an edit was for is gone', async () => {
    const { el, settle } = await open();
    await loaded([list('1', 'A', ['BTCUSDT', 'ETHUSDT'])], settle);
    click(el, 'tbody tr:first-child button[data-remove]'); // the first edit waits for its answer
    click(el, '#delete-list');
    await settle();
    api.last('replace').d.resolve(list('1', 'A', ['ETHUSDT']));
    await settle();
    api.last('remove').d.resolve(undefined);
    await settle();
    expect(text(el)).toContain('no watchlist yet');
  });
});
