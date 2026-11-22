import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Instrument } from '../../../api/market-data/types.gen';
import { InstrumentSearch } from './instrument-search';
import { InstrumentSearchService, SearchResult } from './instrument-search.service';

function instrument(symbol: string, name = symbol + ' name'): Instrument {
  return {
    symbol,
    name,
    exchange: 'SYNTHETIC',
    currency: 'USD',
    tickSize: '0.01000000',
    status: 'active',
  };
}

interface Call {
  q: string;
  cursor?: string;
  resolve: (r: SearchResult) => void;
  reject: (e: Error) => void;
}

/** A search service whose answers the test controls: every call waits until the test resolves or rejects it. */
class FakeSearch {
  calls: Call[] = [];
  search(q: string, cursor?: string): Promise<SearchResult> {
    return new Promise((resolve, reject) => this.calls.push({ q, cursor, resolve, reject }));
  }
  last(): Call {
    return this.calls[this.calls.length - 1];
  }
}

describe('InstrumentSearch', () => {
  let fake: FakeSearch;

  async function create() {
    TestBed.configureTestingModule({
      imports: [InstrumentSearch],
      providers: [provideRouter([]), { provide: InstrumentSearchService, useValue: fake }],
    });
    const fixture = TestBed.createComponent(InstrumentSearch);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    // flush the microtasks (the fake timers are on, so whenStable would wait for a timer that never fires), then render
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
    };
    const type = (value: string) => {
      const input = el.querySelector('input') as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    const key = (k: string) => {
      (el.querySelector('input') as HTMLInputElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: k }),
      );
      fixture.detectChanges();
    };
    const symbols = () =>
      Array.from(el.querySelectorAll('[role="option"] .symbol')).map((n) => n.textContent?.trim());
    return { fixture, el, settle, type, key, symbols };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    fake = new FakeSearch();
  });
  afterEach(() => vi.useRealTimers());

  it('lists everything when the box is empty: the first request has no text', async () => {
    const { settle, symbols } = await create();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].q).toBe('');
    fake
      .last()
      .resolve({ items: [instrument('AAAUSDT'), instrument('BBBUSDT')], nextCursor: null });
    await settle();
    expect(symbols()).toEqual(['AAAUSDT', 'BBBUSDT']);
  });

  it('sends one request for fast typing, 300 ms after the last key', async () => {
    const { type } = await create();
    fake.calls.length = 0; // the initial list-all request is not what this test is about
    type('b');
    await vi.advanceTimersByTimeAsync(100);
    type('bt');
    await vi.advanceTimersByTimeAsync(100);
    type('btc');
    await vi.advanceTimersByTimeAsync(299);
    expect(fake.calls).toHaveLength(0); // still waiting
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.calls.map((c) => c.q)).toEqual(['btc']);
  });

  it('shows the loading state, then the success state', async () => {
    const { el, settle } = await create();
    await settle();
    expect(el.querySelector('[data-state="loading"]')?.textContent).toContain('Loading');
    fake.last().resolve({ items: [instrument('AAAUSDT')], nextCursor: null });
    await settle();
    expect(el.querySelector('[data-state="loading"]')).toBeNull();
    expect(el.querySelector('[role="listbox"]')).not.toBeNull();
    expect(el.querySelector('[role="option"]')?.textContent).toContain('AAAUSDT name');
    expect(el.querySelector('[role="option"]')?.textContent).toContain('SYNTHETIC');
  });

  it('shows the empty state when nothing matches', async () => {
    const { el, settle } = await create();
    fake.last().resolve({ items: [], nextCursor: null });
    await settle();
    expect(el.querySelector('[data-state="empty"]')?.textContent).toContain('No instruments match');
    expect(el.querySelector('[role="option"]')).toBeNull();
  });

  it('shows the problem title in the error state, and tries again on request', async () => {
    const { el, settle } = await create();
    fake.last().reject(new Error('Too many requests'));
    await settle();
    expect(el.querySelector('[data-state="error"]')?.textContent).toContain('Too many requests');
    (el.querySelector('[data-state="error"] button') as HTMLButtonElement).click();
    expect(fake.calls).toHaveLength(2);
    fake.last().resolve({ items: [instrument('AAAUSDT')], nextCursor: null });
    await settle();
    expect(el.querySelector('[data-state="error"]')).toBeNull();
    expect(el.querySelector('[role="option"]')).not.toBeNull();
  });

  it('loads more with the cursor and appends without duplicates', async () => {
    const { el, settle, symbols } = await create();
    fake
      .last()
      .resolve({ items: [instrument('AAAUSDT'), instrument('BBBUSDT')], nextCursor: 'c1' });
    await settle();
    (el.querySelector('button.load-more') as HTMLButtonElement).click();
    expect(fake.last().cursor).toBe('c1');
    expect(fake.last().q).toBe('');
    fake
      .last()
      .resolve({ items: [instrument('BBBUSDT'), instrument('CCCUSDT')], nextCursor: null }); // BBB again
    await settle();
    expect(symbols()).toEqual(['AAAUSDT', 'BBBUSDT', 'CCCUSDT']);
    expect(el.querySelector('button.load-more')).toBeNull(); // no next cursor, no button
  });

  it('opens the instrument page for the highlighted row on Enter, moving with the arrow keys', async () => {
    const { settle, key } = await create();
    fake.last().resolve({
      items: [instrument('AAAUSDT'), instrument('BBBUSDT'), instrument('CCCUSDT')],
      nextCursor: null,
    });
    await settle();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    key('ArrowDown'); // AAA
    key('ArrowDown'); // BBB
    key('ArrowDown'); // CCC
    key('ArrowUp'); // BBB
    key('Enter');
    expect(navigate).toHaveBeenCalledWith(['/market', 'BBBUSDT']);
  });

  it('does nothing on Enter when no row is highlighted, and does not run off either end', async () => {
    const { settle, key } = await create();
    fake
      .last()
      .resolve({ items: [instrument('AAAUSDT'), instrument('BBBUSDT')], nextCursor: null });
    await settle();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    key('Enter');
    expect(navigate).not.toHaveBeenCalled();
    key('ArrowUp'); // above the first row: stays at the first
    key('ArrowDown');
    key('ArrowDown');
    key('ArrowDown'); // below the last row: stays at the last
    key('Enter');
    expect(navigate).toHaveBeenCalledWith(['/market', 'BBBUSDT']);
  });

  it('opens the instrument page on a click', async () => {
    const { el, settle } = await create();
    fake
      .last()
      .resolve({ items: [instrument('AAAUSDT'), instrument('BBBUSDT')], nextCursor: null });
    await settle();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    (el.querySelectorAll('[role="option"]')[1] as HTMLElement).click();
    expect(navigate).toHaveBeenCalledWith(['/market', 'BBBUSDT']);
  });

  it('does not let a stale response overwrite a newer one', async () => {
    const { type, settle, symbols } = await create();
    const initial = fake.last();
    type('btc');
    await vi.advanceTimersByTimeAsync(300);
    const newer = fake.last();
    expect(newer.q).toBe('btc');
    newer.resolve({ items: [instrument('BTCUSDT')], nextCursor: null }); // the newer query answers first
    await settle();
    initial.resolve({ items: [instrument('AAAUSDT'), instrument('BBBUSDT')], nextCursor: null }); // the old one arrives late
    await settle();
    expect(symbols()).toEqual(['BTCUSDT']);
  });

  it('does not let a stale "load more" land in the results of a newer query', async () => {
    const { el, type, settle, symbols } = await create();
    fake.last().resolve({ items: [instrument('AAAUSDT')], nextCursor: 'c1' });
    await settle();
    (el.querySelector('button.load-more') as HTMLButtonElement).click();
    const more = fake.last();
    type('btc');
    await vi.advanceTimersByTimeAsync(300);
    fake.last().resolve({ items: [instrument('BTCUSDT')], nextCursor: null });
    await settle();
    more.resolve({ items: [instrument('BBBUSDT')], nextCursor: null }); // belongs to the old query
    await settle();
    expect(symbols()).toEqual(['BTCUSDT']);
  });

  it('shows no synthetic badge: the contract does not expose the field', async () => {
    const { el, settle } = await create();
    fake.last().resolve({ items: [instrument('AAAUSDT')], nextCursor: null });
    await settle();
    expect(el.querySelector('.badge')).toBeNull();
  });
});
