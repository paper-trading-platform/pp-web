import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bar } from '../../../api/market-data/types.gen';
import { SessionService, SessionStatus } from '../../../core/session/session.service';
import { StreamPrice, StreamService, StreamState } from '../../../core/stream/stream.service';
import { MARKET_ROUTES } from '../market.routes';
import { InstrumentSearchService } from '../search/instrument-search.service';
import { ChartBar, ChartHandlers, ChartPort, CHART_FACTORY } from './chart';
import { BarsPage, LatestQuote, MarketDataService } from './market-data.service';

const T0 = Date.UTC(2026, 0, 2, 14, 0) / 1000; // 14:00:00Z
const iso = (sec: number) => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');
const bar = (minute: number, close = '10.00000000', final = true): Bar => ({
  start: iso(T0 + minute * 60),
  open: '10.00000000',
  high: '12.00000000',
  low: '9.00000000',
  close,
  volume: '1.00000000',
  tradeCount: 3,
  final,
});

interface Deferred<T> {
  resolve: (v: T) => void;
  reject: (e: Error) => void;
}

class FakeChart implements ChartPort {
  setCalls: ChartBar[][] = [];
  prepended: ChartBar[][] = [];
  updates: ChartBar[] = [];
  destroyed = false;
  constructor(public handlers: ChartHandlers) {}
  setBars(b: ChartBar[]) {
    this.setCalls.push(b);
  }
  prependBars(b: ChartBar[]) {
    this.prepended.push(b);
  }
  updateLast(b: ChartBar) {
    this.updates.push(b);
  }
  destroy() {
    this.destroyed = true;
  }
}

/** A market-data service whose answers the test controls. */
class FakeData {
  barCalls: { symbol: string; interval: string; cursor?: string; d: Deferred<BarsPage> }[] = [];
  latestCalls: { symbol: string; d: Deferred<LatestQuote | null> }[] = [];
  instrumentCalls: { symbol: string; d: Deferred<{ symbol: string; name: string }> }[] = [];
  loadInstrument(symbol: string) {
    return new Promise<{ symbol: string; name: string }>((resolve, reject) =>
      this.instrumentCalls.push({ symbol, d: { resolve, reject } }),
    );
  }
  loadBars(symbol: string, interval: string, cursor?: string) {
    return new Promise<BarsPage>((resolve, reject) =>
      this.barCalls.push({ symbol, interval, cursor, d: { resolve, reject } }),
    );
  }
  loadLatest(symbol: string) {
    return new Promise<LatestQuote | null>((resolve, reject) =>
      this.latestCalls.push({ symbol, d: { resolve, reject } }),
    );
  }
}

/** A stream service the test drives: its state and prices are signals, and it records which symbols the page asked for. */
class FakeStream {
  state = signal<StreamState>('idle');
  prices = signal<Record<string, StreamPrice>>({});
  follow = vi.fn();
  release = vi.fn();
}

/** The ticket on the page only needs to know whether someone is signed in. */
class FakeSession {
  status = signal<SessionStatus>('unknown');
  isAuthenticated = computed(() => this.status() === 'authenticated');
}

describe('InstrumentPage', () => {
  let session: FakeSession;
  let data: FakeData;
  let charts: FakeChart[];
  let stream: FakeStream;

  async function open(symbol = 'BTCUSDT') {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'market', children: MARKET_ROUTES }]),
        { provide: MarketDataService, useValue: data },
        { provide: StreamService, useValue: stream },
        { provide: SessionService, useValue: session },
        // leaving the page goes to the search, which is not what this test is about
        {
          provide: InstrumentSearchService,
          useValue: { search: () => new Promise(() => undefined) },
        },
        {
          provide: CHART_FACTORY,
          useValue: (_el: HTMLElement, h: ChartHandlers) =>
            charts[charts.push(new FakeChart(h)) - 1],
        },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/market/' + symbol);
    const el = harness.routeNativeElement as HTMLElement;
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(0);
      harness.detectChanges();
    };
    await settle();
    return { harness, el, settle };
  }

  /** The instrument and the newest page answer. */
  async function load(
    settle: () => Promise<void>,
    bars: Bar[] = [bar(0), bar(1), bar(2, '10.50000000', false)],
    prev: string | null = 'p1',
  ) {
    data.instrumentCalls.at(-1)!.d.resolve({ symbol: 'BTCUSDT', name: 'Bitcoin / Tether' });
    data.barCalls.at(-1)!.d.resolve({ items: bars, prevCursor: prev, nextCursor: null });
    await settle();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    data = new FakeData();
    session = new FakeSession();
    charts = [];
    stream = new FakeStream();
  });
  afterEach(() => vi.useRealTimers());

  it('shows the loading state, then the header and the chart with the newest page, oldest first', async () => {
    const { el, settle } = await open();
    expect(el.querySelector('[data-state="loading"]')).not.toBeNull();
    expect(data.barCalls[0]).toMatchObject({
      symbol: 'BTCUSDT',
      interval: '1m',
      cursor: undefined,
    }); // default interval, newest page
    await load(settle);
    expect(el.querySelector('[data-state="loading"]')).toBeNull();
    expect(el.querySelector('h1')?.textContent).toContain('BTCUSDT');
    expect(el.textContent).toContain('Bitcoin / Tether');
    expect(charts[0].setCalls[0].map((b) => b.time)).toEqual([T0, T0 + 60, T0 + 120]);
    expect(charts[0].setCalls[0][2].close).toBe(10.5);
  });

  it('shows the empty state when the symbol has no bars yet', async () => {
    const { el, settle } = await open();
    await load(settle, [], null);
    expect(el.querySelector('[data-state="empty"]')?.textContent).toContain(
      'no data for this symbol yet',
    );
  });

  it('hosts the order ticket for the symbol of the page when someone is signed in (E11.7)', async () => {
    session.status.set('authenticated');
    const { el, settle } = await open('ETHUSDT');
    await load(settle);
    const ticket = el.querySelector('app-order-ticket');
    expect(ticket).not.toBeNull();
    expect(ticket!.querySelector('h2')?.textContent).toContain('ETHUSDT');
    expect(ticket!.querySelector('form')).not.toBeNull();
  });

  it('shows "Log in to trade" with the way back to this page when nobody is signed in (E11.7)', async () => {
    session.status.set('anonymous');
    const { el, settle } = await open('ETHUSDT');
    await load(settle);
    const link = el.querySelector('app-order-ticket a[data-action="login"]')!;
    expect(link.textContent).toContain('Log in to trade');
    expect(link.getAttribute('href')).toBe('/login?returnUrl=%2Fmarket%2FETHUSDT');
    expect(el.querySelector('app-order-ticket form')).toBeNull();
  });

  it('shows the problem title in the error state and retries', async () => {
    const { el, settle } = await open();
    data.instrumentCalls[0].d.resolve({ symbol: 'BTCUSDT', name: 'Bitcoin / Tether' });
    data.barCalls[0].d.reject(new Error('Not found'));
    await settle();
    expect(el.querySelector('[data-state="error"]')?.textContent).toContain('Not found');
    (el.querySelector('[data-state="error"] button') as HTMLButtonElement).click();
    expect(data.barCalls).toHaveLength(2);
    await load(settle);
    expect(el.querySelector('[data-state="error"]')).toBeNull();
    expect(el.querySelector('[data-state="empty"]')).toBeNull();
  });

  it('fetches the right interval when the switch is used, and ignores an answer of the old one', async () => {
    const { el, settle } = await open();
    await load(settle);
    const buttons = Array.from(el.querySelectorAll('.intervals button')) as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['1m', '5m', '1d']);
    buttons[1].click(); // 5m
    expect(data.barCalls.at(-1)).toMatchObject({ interval: '5m', cursor: undefined });
    buttons[2].click(); // 1d, before 5m answered
    expect(data.barCalls.at(-1)).toMatchObject({ interval: '1d' });
    data.barCalls.at(-1)!.d.resolve({ items: [bar(0)], prevCursor: null, nextCursor: null });
    await settle();
    data.barCalls
      .at(-2)!
      .d.resolve({ items: [bar(5), bar(10)], prevCursor: null, nextCursor: null }); // the old 5m answer arrives late
    await settle();
    expect(charts.at(-1)!.setCalls.at(-1)!).toHaveLength(1);
    expect(el.querySelector('.intervals button[aria-pressed="true"]')?.textContent?.trim()).toBe(
      '1d',
    );
  });

  it('pages back with prevCursor when the left edge is reached, prepending without duplicates', async () => {
    const { settle } = await open();
    await load(settle, [bar(10), bar(11)], 'p1');
    charts[0].handlers.onReachLeftEdge();
    expect(data.barCalls.at(-1)).toMatchObject({ interval: '1m', cursor: 'p1' });
    charts[0].handlers.onReachLeftEdge(); // a second event while the page is loading must not send a second request
    expect(data.barCalls).toHaveLength(2);
    data.barCalls
      .at(-1)!
      .d.resolve({ items: [bar(8), bar(9), bar(10)], prevCursor: 'p2', nextCursor: null }); // bar 10 is a repeat
    await settle();
    expect(charts[0].prepended).toHaveLength(1);
    expect(charts[0].prepended[0].map((b) => b.time)).toEqual([T0 + 480, T0 + 540]);
    charts[0].handlers.onReachLeftEdge();
    expect(data.barCalls.at(-1)).toMatchObject({ cursor: 'p2' });
  });

  it('does not ask for older bars when there are none', async () => {
    const { settle } = await open();
    await load(settle, [bar(0)], null);
    charts[0].handlers.onReachLeftEdge();
    expect(data.barCalls).toHaveLength(1);
  });

  it('polls the latest price every second and updates the open bar', async () => {
    const { settle } = await open();
    await load(settle); // newest bar is the open 14:02 bar: high 12, low 9
    expect(data.latestCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(data.latestCalls).toHaveLength(1);
    data.latestCalls[0].d.resolve({ price: '13.00000000', tsUs: (T0 + 150) * 1_000_000 }); // 14:02:30, above the high
    await settle();
    expect(charts[0].updates.at(-1)).toMatchObject({
      time: T0 + 120,
      open: 10,
      high: 13,
      low: 9,
      close: 13,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(data.latestCalls).toHaveLength(2);
  });

  it('fetches the newest page again when the latest price is past the open bar', async () => {
    const { settle } = await open();
    await load(settle);
    await vi.advanceTimersByTimeAsync(1000);
    data.latestCalls[0].d.resolve({ price: '11.00000000', tsUs: (T0 + 185) * 1_000_000 }); // 14:03:05: the 14:03 bar has begun
    await settle();
    expect(data.barCalls).toHaveLength(2);
    expect(data.barCalls[1]).toMatchObject({ interval: '1m', cursor: undefined }); // the newest page, without a cursor
    data.barCalls[1].d.resolve({
      items: [bar(0), bar(1), bar(2), bar(3, '11.00000000', false)],
      prevCursor: 'p1',
      nextCursor: null,
    });
    await settle();
    expect(charts[0].setCalls.at(-1)!.map((b) => b.time)).toEqual([
      T0,
      T0 + 60,
      T0 + 120,
      T0 + 180,
    ]);
  });

  it('does not start a second poll while one is still waiting for its answer', async () => {
    const { settle } = await open();
    await load(settle);
    await vi.advanceTimersByTimeAsync(3000); // three ticks, none answered
    expect(data.latestCalls).toHaveLength(1);
  });

  it('keeps polling after a failed poll', async () => {
    const { settle } = await open();
    await load(settle);
    await vi.advanceTimersByTimeAsync(1000);
    data.latestCalls[0].d.reject(new Error('network'));
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(data.latestCalls).toHaveLength(2);
  });

  it('stops polling and destroys the chart when the page is left', async () => {
    const { harness, settle } = await open();
    await load(settle);
    await vi.advanceTimersByTimeAsync(1000);
    expect(data.latestCalls).toHaveLength(1);
    await harness.navigateByUrl('/market');
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    expect(data.latestCalls).toHaveLength(1);
    expect(charts[0].destroyed).toBe(true);
  });

  describe('with the live stream (E11.5)', () => {
    it('asks the stream for its symbol and lets go of it when the page is left', async () => {
      const { harness, settle } = await open();
      await load(settle);
      expect(stream.follow).toHaveBeenLastCalledWith(expect.anything(), ['BTCUSDT']);
      await harness.navigateByUrl('/market');
      expect(stream.release).toHaveBeenCalledTimes(1);
    });

    it('says Delayed while it polls and Live while the stream is open', async () => {
      const { el, settle, harness } = await open();
      await load(settle);
      expect(el.querySelector('[data-live]')?.textContent?.trim()).toBe('Delayed');
      expect(el.querySelector('[data-live]')?.getAttribute('data-live')).toBe('false');
      stream.state.set('open');
      harness.detectChanges();
      expect(el.querySelector('[data-live]')?.textContent?.trim()).toBe('Live');
      expect(el.querySelector('[data-live]')?.getAttribute('data-live')).toBe('true');
    });

    it('does not poll while the stream is open, and polls again when it drops', async () => {
      const { settle } = await open();
      await load(settle);
      stream.state.set('open');
      await vi.advanceTimersByTimeAsync(3000);
      expect(data.latestCalls).toHaveLength(0);
      stream.state.set('reconnecting');
      await vi.advanceTimersByTimeAsync(1000);
      expect(data.latestCalls).toHaveLength(1);
    });

    it('applies a price event to the open bar like a poll does, with the price kept as the string it was', async () => {
      const { settle } = await open();
      await load(settle);
      stream.state.set('open');
      stream.prices.set({
        BTCUSDT: { price: '13.00000000', tsUs: (T0 + 150) * 1_000_000, seq: 5 },
      });
      await settle();
      expect(charts[0].updates).toHaveLength(1);
      expect(charts[0].updates[0].close).toBe(13);
      expect(charts[0].updates[0].high).toBe(13); // above the old high of 12
    });

    it('loads the newest bars again when a price event belongs to a newer bar', async () => {
      const { settle } = await open();
      await load(settle);
      stream.state.set('open');
      const before = data.barCalls.length;
      stream.prices.set({
        BTCUSDT: { price: '11.00000000', tsUs: (T0 + 185) * 1_000_000, seq: 6 }, // 14:03:05, the 14:03 bar has begun
      });
      await settle();
      expect(data.barCalls.length).toBe(before + 1);
    });

    it('ignores a price event while the page is still loading, and applies it once the bars are there', async () => {
      const { settle } = await open();
      stream.state.set('open');
      stream.prices.set({
        BTCUSDT: { price: '13.00000000', tsUs: (T0 + 150) * 1_000_000, seq: 6 },
      });
      await settle();
      expect(data.barCalls).toHaveLength(1); // no second bars request on top of the first
      expect(charts[0].updates).toHaveLength(0);
      await load(settle); // the bars arrive: the price that came meanwhile is not lost
      expect(charts[0].updates).toHaveLength(1);
      expect(charts[0].updates[0].close).toBe(13);
    });

    it('keeps polling while the page is empty, even with the stream open, so it recovers when data appears', async () => {
      const { settle } = await open();
      await load(settle, [], null);
      stream.state.set('open');
      await vi.advanceTimersByTimeAsync(1000);
      expect(data.latestCalls).toHaveLength(1);
    });
  });
});
