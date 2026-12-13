import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Account,
  HistoryEntry,
  HistoryPage,
  Position,
  PositionList,
  RealizedPnl,
} from '../../api/ledger/types.gen';
import { PortfolioPage } from './portfolio-page';
import { PortfolioService } from './portfolio.service';

const account = (over: Partial<Account> = {}): Account => ({
  accountId: '6f1c0f3e-0000-4000-8000-000000000001',
  currency: 'USD',
  cash: '34522.087641',
  reservedCash: '100.500000',
  positionsValue: '65477.91235929',
  equity: '100000.000000',
  asOf: '2026-01-02T14:00:00Z',
  ...over,
});

const position = (over: Partial<Position> = {}): Position => ({
  symbol: 'BTCUSDT',
  quantity: '1.50000000',
  reservedQuantity: '0.25000000',
  availableQuantity: '1.25000000',
  averageCost: '42000.12345678',
  marketPrice: '43000.00000001',
  marketValue: '64500.000000',
  unrealizedPnl: '-5.654628',
  ...over,
});

const positionList = (items: Position[] = [position()]): PositionList => ({
  items,
  asOf: '2026-01-02T14:00:00Z',
});

const realizedPnl = (over: Partial<RealizedPnl> = {}): RealizedPnl => ({
  total: '12.500000',
  items: [
    { symbol: 'ETHUSDT', realized: '12.500000' },
    { symbol: 'SOLUSDT', realized: '-0.000000' },
  ],
  ...over,
});

const entry = (n: number, over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  fillId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  orderId: `11111111-0000-4000-8000-${String(n).padStart(12, '0')}`,
  orderType: 'market',
  symbol: 'BTCUSDT',
  side: 'buy',
  price: '42000.12345678',
  quantity: '0.10000000',
  notional: `${n}.000000`,
  filledAt: `2026-01-02T14:00:0${n}Z`,
  ...over,
});

const historyPage = (items: HistoryEntry[], nextCursor: string | null = null): HistoryPage => ({
  items,
  nextCursor,
});

interface Call {
  op: 'summary' | 'positions' | 'realized' | 'history';
  args: unknown[];
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

/** A portfolio service whose answers the test controls. */
class FakePortfolio {
  calls: Call[] = [];
  private call<T>(op: Call['op'], ...args: unknown[]) {
    return new Promise<T>((resolve, reject) =>
      this.calls.push({ op, args, resolve: resolve as (v: unknown) => void, reject }),
    );
  }
  summary() {
    return this.call<Account>('summary');
  }
  positions() {
    return this.call<PositionList>('positions');
  }
  realized() {
    return this.call<RealizedPnl>('realized');
  }
  history(cursor?: string) {
    return this.call<HistoryPage>('history', cursor);
  }
  of(op: Call['op']) {
    return this.calls.filter((c) => c.op === op);
  }
  last(op: Call['op']) {
    return this.of(op).at(-1)!;
  }
  count() {
    return this.calls.length;
  }
}

describe('PortfolioPage', () => {
  let api: FakePortfolio;

  async function open() {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'portfolio', component: PortfolioPage },
          { path: 'elsewhere', children: [] },
          { path: 'market', children: [] },
        ]),
        { provide: PortfolioService, useValue: api },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/portfolio');
    const el = harness.routeNativeElement as HTMLElement;
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(0);
      harness.detectChanges();
    };
    await settle();
    return { harness, el, settle };
  }

  /** Answers the four first calls with a normal portfolio. */
  async function loadAll(settle: () => Promise<void>) {
    api.last('summary').resolve(account());
    api.last('positions').resolve(positionList());
    api.last('realized').resolve(realizedPnl());
    api.last('history').resolve(historyPage([entry(1), entry(2)], 'cursor-1'));
    await settle();
  }

  const section = (el: HTMLElement, name: string) =>
    el.querySelector(`[data-section="${name}"]`) as HTMLElement;
  const stateOf = (el: HTMLElement, name: string) => section(el, name).dataset['state'];
  const rows = (el: HTMLElement, name: string) => [
    ...section(el, name).querySelectorAll('tbody tr'),
  ];
  const cell = (row: Element, field: string) =>
    row.querySelector(`[data-cell="${field}"]`) as HTMLElement;
  const text = (node: Element | null) => (node?.textContent ?? '').trim();
  const click = (el: HTMLElement | Element, selector: string) =>
    (el.querySelector(selector) as HTMLElement).click();

  beforeEach(() => {
    vi.useFakeTimers();
    api = new FakePortfolio();
  });
  afterEach(() => vi.useRealTimers());

  describe('opening the page', () => {
    it('asks for the four sections once each, and the first history page has no cursor', async () => {
      await open();
      expect(api.of('summary')).toHaveLength(1);
      expect(api.of('positions')).toHaveLength(1);
      expect(api.of('realized')).toHaveLength(1);
      expect(api.of('history')).toHaveLength(1);
      expect(api.last('history').args).toEqual([undefined]);
    });

    it('shows every section as loading until its answer comes', async () => {
      const { el } = await open();
      for (const name of ['summary', 'positions', 'realized', 'history'])
        expect(stateOf(el, name)).toBe('loading');
      expect(text(section(el, 'summary'))).toContain('Loading');
    });

    it('a section that answers shows its data while the others still load', async () => {
      const { el, settle } = await open();
      api.last('summary').resolve(account());
      await settle();
      expect(stateOf(el, 'summary')).toBe('success');
      expect(stateOf(el, 'positions')).toBe('loading');
    });
  });

  describe('summary', () => {
    it('shows cash, reserved cash, positions value and equity exactly as sent, and the as-of time', async () => {
      const { el, settle } = await open();
      api.last('summary').resolve(account());
      await settle();
      const s = section(el, 'summary');
      expect(text(s.querySelector('[data-field="cash"]'))).toBe('34522.087641');
      expect(text(s.querySelector('[data-field="reservedCash"]'))).toBe('100.500000');
      expect(text(s.querySelector('[data-field="positionsValue"]'))).toBe('65477.91235929');
      expect(text(s.querySelector('[data-field="equity"]'))).toBe('100000.000000');
      expect(text(s.querySelector('[data-as-of]'))).toContain('2026-01-02T14:00:00Z');
      expect(text(s)).toContain('USD');
    });

    it('shows the error sentence with a Retry that reloads only the summary', async () => {
      const { el, settle } = await open();
      api.last('summary').reject(new Error('Your session ended. Log in again.'));
      api.last('positions').resolve(positionList());
      await settle();
      expect(stateOf(el, 'summary')).toBe('error');
      expect(text(section(el, 'summary').querySelector('[data-error]'))).toBe(
        'Your session ended. Log in again.',
      );
      expect(stateOf(el, 'positions')).toBe('success');
      const before = api.count();
      click(section(el, 'summary'), '[data-retry]');
      await settle();
      expect(api.count()).toBe(before + 1);
      expect(api.calls.at(-1)!.op).toBe('summary');
      expect(stateOf(el, 'summary')).toBe('loading');
      api.last('summary').resolve(account({ cash: '1.000000' }));
      await settle();
      expect(stateOf(el, 'summary')).toBe('success');
      expect(text(section(el, 'summary').querySelector('[data-field="cash"]'))).toBe('1.000000');
    });
  });

  describe('positions', () => {
    it('shows one row per position, every value as sent, with the symbol linking to its page', async () => {
      const { el, settle } = await open();
      api.last('positions').resolve(positionList());
      await settle();
      expect(stateOf(el, 'positions')).toBe('success');
      const [row] = rows(el, 'positions');
      expect(text(cell(row, 'symbol'))).toBe('BTCUSDT');
      expect(cell(row, 'symbol').querySelector('a')?.getAttribute('href')).toBe('/market/BTCUSDT');
      expect(text(cell(row, 'quantity'))).toBe('1.50000000');
      expect(text(cell(row, 'available'))).toBe('1.25000000');
      expect(text(cell(row, 'averageCost'))).toBe('42000.12345678');
      expect(text(cell(row, 'marketPrice'))).toBe('43000.00000001');
      expect(text(cell(row, 'marketValue'))).toBe('64500.000000');
      expect(text(cell(row, 'unrealizedPnl'))).toBe('-5.654628');
      expect(row.querySelector('[data-no-price]')).toBeNull();
    });

    it('a null price shows - in each null field and says "no price yet" in that row only', async () => {
      const { el, settle } = await open();
      api.last('positions').resolve(
        positionList([
          position({
            symbol: 'ETHUSDT',
            marketPrice: null,
            marketValue: null,
            unrealizedPnl: null,
          }),
          position({ symbol: 'SOLUSDT' }),
        ]),
      );
      await settle();
      const [noPrice, priced] = rows(el, 'positions');
      expect(text(cell(noPrice, 'marketPrice'))).toBe('-');
      expect(text(cell(noPrice, 'marketValue'))).toBe('-');
      expect(text(cell(noPrice, 'unrealizedPnl'))).toBe('-');
      expect(text(noPrice)).toContain('no price yet');
      expect(cell(noPrice, 'unrealizedPnl').classList.contains('negative')).toBe(false);
      expect(cell(noPrice, 'unrealizedPnl').classList.contains('positive')).toBe(false);
      expect(cell(noPrice, 'unrealizedPnl').classList.contains('zero')).toBe(false);
      expect(text(priced)).not.toContain('no price yet');
    });

    it('colours unrealized P&L by its string: -1.000000 negative, 0.000000 and -0.000000 zero, 12.5 positive', async () => {
      const { el, settle } = await open();
      api
        .last('positions')
        .resolve(
          positionList([
            position({ symbol: 'AAA', unrealizedPnl: '-1.000000' }),
            position({ symbol: 'BBB', unrealizedPnl: '0.000000' }),
            position({ symbol: 'CCC', unrealizedPnl: '-0.000000' }),
            position({ symbol: 'DDD', unrealizedPnl: '12.5' }),
          ]),
        );
      await settle();
      const classes = rows(el, 'positions').map((r) => {
        const c = cell(r, 'unrealizedPnl');
        return ['negative', 'zero', 'positive'].filter((k) => c.classList.contains(k));
      });
      expect(classes).toEqual([['negative'], ['zero'], ['zero'], ['positive']]);
      // the sign stays visible in the text, so colour is not the only cue
      expect(text(cell(rows(el, 'positions')[0], 'unrealizedPnl'))).toBe('-1.000000');
    });

    it('shows "No positions yet." for an empty list', async () => {
      const { el, settle } = await open();
      api.last('positions').resolve(positionList([]));
      await settle();
      expect(stateOf(el, 'positions')).toBe('empty');
      expect(text(section(el, 'positions'))).toContain('No positions yet.');
      expect(rows(el, 'positions')).toHaveLength(0);
    });

    it('shows the error with a Retry that reloads only the positions', async () => {
      const { el, settle } = await open();
      api.last('positions').reject(new Error('The portfolio could not be loaded. Try again.'));
      await settle();
      expect(stateOf(el, 'positions')).toBe('error');
      expect(text(section(el, 'positions').querySelector('[data-error]'))).toBe(
        'The portfolio could not be loaded. Try again.',
      );
      expect(stateOf(el, 'summary')).toBe('loading');
      const before = api.count();
      click(section(el, 'positions'), '[data-retry]');
      await settle();
      expect(api.count()).toBe(before + 1);
      expect(api.calls.at(-1)!.op).toBe('positions');
      api.last('positions').resolve(positionList());
      await settle();
      expect(stateOf(el, 'positions')).toBe('success');
    });
  });

  describe('realized P&L', () => {
    it('shows the total and a row per symbol, values as sent, signs by the string', async () => {
      const { el, settle } = await open();
      api.last('realized').resolve(
        realizedPnl({
          total: '-5.654628',
          items: [
            { symbol: 'ETHUSDT', realized: '-5.654628' },
            { symbol: 'SOLUSDT', realized: '-0.000000' },
            { symbol: 'BNBUSDT', realized: '3.000000' },
          ],
        }),
      );
      await settle();
      const s = section(el, 'realized');
      expect(stateOf(el, 'realized')).toBe('success');
      const total = s.querySelector('[data-total]') as HTMLElement;
      expect(text(total)).toBe('-5.654628');
      expect(total.classList.contains('negative')).toBe(true);
      const [eth, sol, bnb] = rows(el, 'realized');
      expect(text(cell(eth, 'symbol'))).toBe('ETHUSDT');
      expect(text(cell(eth, 'realized'))).toBe('-5.654628');
      expect(cell(eth, 'realized').classList.contains('negative')).toBe(true);
      expect(text(cell(sol, 'realized'))).toBe('-0.000000');
      expect(cell(sol, 'realized').classList.contains('zero')).toBe(true);
      expect(cell(bnb, 'realized').classList.contains('positive')).toBe(true);
    });

    it('a list of only 0.000000 items still shows its rows, not the empty message', async () => {
      const { el, settle } = await open();
      api
        .last('realized')
        .resolve(
          realizedPnl({ total: '0.000000', items: [{ symbol: 'ETHUSDT', realized: '0.000000' }] }),
        );
      await settle();
      expect(stateOf(el, 'realized')).toBe('success');
      expect(rows(el, 'realized')).toHaveLength(1);
      expect(text(section(el, 'realized'))).not.toContain('Nothing sold yet.');
      expect(
        (section(el, 'realized').querySelector('[data-total]') as HTMLElement).classList.contains(
          'zero',
        ),
      ).toBe(true);
    });

    it('shows "Nothing sold yet." when there are no items', async () => {
      const { el, settle } = await open();
      api.last('realized').resolve(realizedPnl({ total: '0.000000', items: [] }));
      await settle();
      expect(stateOf(el, 'realized')).toBe('empty');
      expect(text(section(el, 'realized'))).toContain('Nothing sold yet.');
    });

    it('shows the error with a Retry that reloads only the realized P&L', async () => {
      const { el, settle } = await open();
      api.last('realized').reject(new Error('Something broke'));
      await settle();
      expect(stateOf(el, 'realized')).toBe('error');
      const before = api.count();
      click(section(el, 'realized'), '[data-retry]');
      await settle();
      expect(api.count()).toBe(before + 1);
      expect(api.calls.at(-1)!.op).toBe('realized');
      api.last('realized').resolve(realizedPnl());
      await settle();
      expect(stateOf(el, 'realized')).toBe('success');
    });
  });

  describe('history', () => {
    it('shows a row per fill with time, symbol, side, type, quantity, price and notional as sent', async () => {
      const { el, settle } = await open();
      api
        .last('history')
        .resolve(historyPage([entry(1, { side: 'sell', orderType: 'limit' })], null));
      await settle();
      const [row] = rows(el, 'history');
      expect(text(cell(row, 'time'))).toBe('2026-01-02T14:00:01Z');
      expect(text(cell(row, 'symbol'))).toBe('BTCUSDT');
      expect(text(cell(row, 'side'))).toBe('sell');
      expect(text(cell(row, 'type'))).toBe('limit');
      expect(text(cell(row, 'quantity'))).toBe('0.10000000');
      expect(text(cell(row, 'price'))).toBe('42000.12345678');
      expect(text(cell(row, 'notional'))).toBe('1.000000');
    });

    it('shows "No trades yet." when there are no fills, and no Load more', async () => {
      const { el, settle } = await open();
      api.last('history').resolve(historyPage([], null));
      await settle();
      expect(stateOf(el, 'history')).toBe('empty');
      expect(text(section(el, 'history'))).toContain('No trades yet.');
      expect(section(el, 'history').querySelector('[data-load-more]')).toBeNull();
    });

    it('shows the error with a Retry that reloads only the history, from the first page', async () => {
      const { el, settle } = await open();
      api.last('history').reject(new Error('No luck'));
      await settle();
      expect(stateOf(el, 'history')).toBe('error');
      const before = api.count();
      click(section(el, 'history'), '[data-retry]');
      await settle();
      expect(api.count()).toBe(before + 1);
      expect(api.calls.at(-1)!.op).toBe('history');
      expect(api.calls.at(-1)!.args).toEqual([undefined]);
    });

    it('Load more sends the cursor exactly as received, appends the page, and hides itself on the last page', async () => {
      const { el, settle } = await open();
      api.last('history').resolve(historyPage([entry(1), entry(2)], 'opaque+/=cursor=='));
      await settle();
      expect(rows(el, 'history')).toHaveLength(2);
      click(section(el, 'history'), '[data-load-more]');
      await settle();
      expect(api.of('history')).toHaveLength(2);
      expect(api.last('history').args).toEqual(['opaque+/=cursor==']);
      api.last('history').resolve(historyPage([entry(3), entry(4)], 'second'));
      await settle();
      expect(rows(el, 'history').map((r) => text(cell(r, 'notional')))).toEqual([
        '1.000000',
        '2.000000',
        '3.000000',
        '4.000000',
      ]);
      expect(section(el, 'history').querySelector('[data-load-more]')).not.toBeNull();
      click(section(el, 'history'), '[data-load-more]');
      await settle();
      expect(api.last('history').args).toEqual(['second']);
      api.last('history').resolve(historyPage([entry(5)], null));
      await settle();
      expect(rows(el, 'history')).toHaveLength(5);
      expect(section(el, 'history').querySelector('[data-load-more]')).toBeNull();
    });

    it('Load more is hidden when the first page has no cursor', async () => {
      const { el, settle } = await open();
      api.last('history').resolve(historyPage([entry(1)], null));
      await settle();
      expect(section(el, 'history').querySelector('[data-load-more]')).toBeNull();
    });

    it('a second click while a page is loading sends no second request', async () => {
      const { el, settle } = await open();
      api.last('history').resolve(historyPage([entry(1)], 'c1'));
      await settle();
      click(section(el, 'history'), '[data-load-more]');
      await settle();
      const button = section(el, 'history').querySelector('[data-load-more]') as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      button.click();
      await settle();
      expect(api.of('history')).toHaveLength(2);
    });

    it('a failed Load more keeps the rows, shows the sentence, and Load more tries the same cursor again', async () => {
      const { el, settle } = await open();
      api.last('history').resolve(historyPage([entry(1)], 'c1'));
      await settle();
      click(section(el, 'history'), '[data-load-more]');
      await settle();
      api.last('history').reject(new Error('The portfolio could not be loaded. Try again.'));
      await settle();
      expect(rows(el, 'history')).toHaveLength(1);
      expect(stateOf(el, 'history')).toBe('success');
      expect(text(section(el, 'history').querySelector('[data-more-error]'))).toBe(
        'The portfolio could not be loaded. Try again.',
      );
      click(section(el, 'history'), '[data-load-more]');
      await settle();
      expect(api.last('history').args).toEqual(['c1']);
      expect(section(el, 'history').querySelector('[data-more-error]')).toBeNull();
      api.last('history').resolve(historyPage([entry(2)], null));
      await settle();
      expect(rows(el, 'history')).toHaveLength(2);
    });
  });

  describe('Refresh and polling', () => {
    it('Refresh reloads all four, and history from its first page (no cursor), replacing appended pages', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      click(section(el, 'history'), '[data-load-more]');
      await settle();
      api.last('history').resolve(historyPage([entry(3)], null));
      await settle();
      expect(rows(el, 'history')).toHaveLength(3);
      const before = api.count();
      click(el, '[data-refresh]');
      await settle();
      expect(api.count()).toBe(before + 4);
      const fresh = api.calls.slice(before);
      expect(fresh.map((c) => c.op).sort()).toEqual([
        'history',
        'positions',
        'realized',
        'summary',
      ]);
      expect(fresh.find((c) => c.op === 'history')!.args).toEqual([undefined]);
      api.last('history').resolve(historyPage([entry(7)], 'again'));
      await settle();
      expect(rows(el, 'history').map((r) => text(cell(r, 'notional')))).toEqual(['7.000000']);
    });

    it('Refresh keeps the old numbers on screen until the new ones arrive', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      click(el, '[data-refresh]');
      await settle();
      expect(stateOf(el, 'summary')).toBe('success');
      expect(text(section(el, 'summary').querySelector('[data-field="cash"]'))).toBe(
        '34522.087641',
      );
    });

    it('polls the summary and the positions every 5 seconds, and nothing else', async () => {
      const { settle } = await open();
      await loadAll(settle);
      const before = api.count();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(api.count()).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(api.calls.slice(before).map((c) => c.op)).toEqual(['summary', 'positions']);
      api.last('summary').resolve(account());
      api.last('positions').resolve(positionList([]));
      await settle();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(api.calls.slice(before).map((c) => c.op)).toEqual([
        'summary',
        'positions',
        'summary',
        'positions',
      ]);
      expect(api.of('realized')).toHaveLength(1);
      expect(api.of('history')).toHaveLength(1);
    });

    it('a poll shows new numbers without flipping the section to loading', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(stateOf(el, 'summary')).toBe('success');
      api.last('summary').resolve(account({ cash: '1.000000' }));
      await settle();
      expect(text(section(el, 'summary').querySelector('[data-field="cash"]'))).toBe('1.000000');
    });

    it('a failed poll keeps the numbers, shows the sentence with a Retry, and the next good answer clears it', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      await vi.advanceTimersByTimeAsync(5_000);
      api.last('summary').reject(new Error('The portfolio could not be loaded. Try again.'));
      await settle();
      expect(stateOf(el, 'summary')).toBe('success');
      expect(text(section(el, 'summary').querySelector('[data-error]'))).toBe(
        'The portfolio could not be loaded. Try again.',
      );
      expect(text(section(el, 'summary').querySelector('[data-field="cash"]'))).toBe(
        '34522.087641',
      );
      await vi.advanceTimersByTimeAsync(5_000);
      api.last('summary').resolve(account({ cash: '2.000000' }));
      await settle();
      expect(section(el, 'summary').querySelector('[data-error]')).toBeNull();
    });

    it('does not poll a section that failed on open: its Retry is the way back', async () => {
      const { el, settle } = await open();
      api.last('summary').reject(new Error('down'));
      api.last('positions').resolve(positionList());
      await settle();
      const before = api.of('summary').length;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(api.of('summary')).toHaveLength(before);
      expect(api.of('positions')).toHaveLength(2);
      expect(stateOf(el, 'summary')).toBe('error');
    });

    it('stops every timer when the page is left', async () => {
      const { harness, settle } = await open();
      await loadAll(settle);
      await harness.navigateByUrl('/elsewhere');
      await settle();
      const before = api.count();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(api.count()).toBe(before);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('an answer that comes after the page was left changes nothing and does not throw', async () => {
      const { harness, settle } = await open();
      await harness.navigateByUrl('/elsewhere');
      await settle();
      expect(() => {
        api.last('summary').resolve(account());
        api.last('history').reject(new Error('late'));
      }).not.toThrow();
      await settle();
    });
  });

  describe('late answers', () => {
    it('an older summary answer never overwrites a newer one', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      await vi.advanceTimersByTimeAsync(5_000); // a poll: request A
      const older = api.last('summary');
      click(el, '[data-refresh]'); // request B
      await settle();
      const newer = api.last('summary');
      expect(newer).not.toBe(older);
      newer.resolve(account({ cash: '222.000000' }));
      await settle();
      older.resolve(account({ cash: '111.000000' }));
      await settle();
      expect(text(section(el, 'summary').querySelector('[data-field="cash"]'))).toBe('222.000000');
    });

    it('an older positions answer, failing late, does not show an error over newer numbers', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      await vi.advanceTimersByTimeAsync(5_000);
      const older = api.last('positions');
      click(el, '[data-refresh]');
      await settle();
      api.last('positions').resolve(positionList([position({ symbol: 'NEWUSDT' })]));
      await settle();
      older.reject(new Error('late failure'));
      await settle();
      expect(stateOf(el, 'positions')).toBe('success');
      expect(section(el, 'positions').querySelector('[data-error]')).toBeNull();
      expect(text(cell(rows(el, 'positions')[0], 'symbol'))).toBe('NEWUSDT');
    });

    it('on a slow ledger a poll skips a section whose request is still out, so the slow answer lands (review finding)', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      await vi.advanceTimersByTimeAsync(5_000); // poll 1: asked, answer takes 6 s
      const slow = api.last('summary');
      const asked = api.of('summary').length;
      await vi.advanceTimersByTimeAsync(5_000); // poll 2: the summary is still out, so it is not asked again
      expect(api.of('summary')).toHaveLength(asked);
      slow.resolve(account({ cash: '333.000000' }));
      await settle();
      expect(text(section(el, 'summary').querySelector('[data-field="cash"]'))).toBe('333.000000');
      await vi.advanceTimersByTimeAsync(5_000); // poll 3: answered, so asked again
      expect(api.of('summary')).toHaveLength(asked + 1);
    });

    it('while a Refresh of the history is out, Load more is disabled and a click does nothing (review finding)', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      click(el, '[data-refresh]');
      await settle();
      const button = section(el, 'history').querySelector<HTMLButtonElement>('[data-load-more]')!;
      expect(button.disabled).toBe(true);
      const asked = api.of('history').length;
      button.click();
      await settle();
      expect(api.of('history')).toHaveLength(asked);
      api.last('history').resolve(historyPage([entry(9)], null));
      await settle();
      expect(rows(el, 'history').map((r) => text(cell(r, 'notional')))).toEqual(['9.000000']);
    });

    it('a Load more that answers after Refresh is dropped', async () => {
      const { el, settle } = await open();
      await loadAll(settle);
      click(section(el, 'history'), '[data-load-more]');
      await settle();
      const loadMore = api.last('history');
      click(el, '[data-refresh]');
      await settle();
      api.last('history').resolve(historyPage([entry(9)], null));
      await settle();
      loadMore.resolve(historyPage([entry(3), entry(4)], null));
      await settle();
      expect(rows(el, 'history').map((r) => text(cell(r, 'notional')))).toEqual(['9.000000']);
    });
  });
});
