import {
  AfterViewInit,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Bar } from '../../../api/market-data/types.gen';
import { StreamService } from '../../../core/stream/stream.service';
import { OrderTicket } from '../../trading/order-ticket';
import { ChartPort, CHART_FACTORY } from './chart';
import { applyLatest, barToChart, Interval } from './format';
import { MarketDataService } from './market-data.service';

const POLL_MS = 1000; // the fallback while the live stream is not open (E11.5)
const INTERVALS: Interval[] = ['1m', '5m', '1d'];

type ViewState = 'loading' | 'empty' | 'error' | 'success';

/**
 * The instrument page: a candlestick chart of the bars endpoint with a 1m / 5m / 1d switch, older bars loaded when the user scrolls to
 * the left edge, and the newest bar kept moving by the live stream (E11.5), or by polling the latest price while the stream is not open. "Now" is the replay clock (ADR-017): the newest bar is
 * open when the API says `final: false`, and a latest price past its bucket means a new bar began. Answers carry the number of the
 * request they belong to, so a slow answer of an earlier interval can never overwrite the current chart.
 */
@Component({
  imports: [RouterLink, OrderTicket],
  selector: 'app-instrument-page',
  styleUrl: './instrument-page.css',
  template: `
    <a routerLink="/market">&larr; Search</a>
    <header class="page-header">
      <h1>{{ symbol() }}</h1>
      <span class="name">{{ name() }}</span>
      <span
        class="live"
        [attr.data-live]="live()"
        [title]="live() ? 'Prices arrive live' : 'Prices are fetched once a second'"
        >{{ live() ? 'Live' : 'Delayed' }}</span
      >
    </header>

    <div class="intervals" role="group" aria-label="Interval">
      @for (i of intervals; track i) {
        <button type="button" [attr.aria-pressed]="i === interval()" (click)="setInterval(i)">
          {{ i }}
        </button>
      }
    </div>

    @switch (state()) {
      @case ('loading') {
        <p class="status" data-state="loading" role="status">Loading…</p>
      }
      @case ('empty') {
        <p class="status" data-state="empty">There is no data for this symbol yet.</p>
      }
      @case ('error') {
        <div class="status error" data-state="error" role="alert">
          <span>{{ error() }}</span>
          <button type="button" (click)="reload()">Try again</button>
        </div>
      }
    }

    <div #chart class="chart" [hidden]="state() !== 'success'"></div>

    @if (symbol()) {
      <app-order-ticket [symbol]="symbol()" />
    }
  `,
})
export class InstrumentPage implements AfterViewInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly data = inject(MarketDataService);
  private readonly chartFactory = inject(CHART_FACTORY);
  private readonly stream = inject(StreamService);
  private readonly container = viewChild.required<ElementRef<HTMLElement>>('chart');

  protected readonly intervals = INTERVALS;
  protected readonly symbol = signal('');
  protected readonly name = signal('');
  protected readonly interval = signal<Interval>('1m');
  protected readonly state = signal<ViewState>('loading');
  protected readonly error = signal('');
  protected readonly live = computed(() => this.stream.state() === 'open');

  private chart: ChartPort | undefined;
  private bars: Bar[] = []; // oldest first, as the chart has them
  private prevCursor: string | null = null;
  private request = 0; // the number of the newest page request; an answer with another number is stale
  private loadingOlder = false;
  private polling = false;
  private refetching = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    this.route.paramMap.subscribe((params) => {
      this.symbol.set(params.get('symbol') ?? '');
      this.name.set('');
      this.stream.follow(this, this.symbol() ? [this.symbol()] : []);
      if (this.chart) this.reload();
    });
    // Each price event of the stream moves the open bar like a poll would. Not while the page is loading or already refetching.
    effect(() => {
      const quote = this.stream.prices()[this.symbol()];
      if (!quote) return;
      untracked(() => {
        if (this.state() !== 'success' || this.refetching) return;
        this.applyQuote({ price: quote.price, tsUs: quote.tsUs });
      });
    });
  }

  ngAfterViewInit(): void {
    this.chart = this.chartFactory(this.container().nativeElement, {
      onReachLeftEdge: () => this.loadOlder(),
    });
    this.reload();
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
    this.stream.release(this); // let go of the stream (a connection is a scarce thing: 3 per user)
    this.request++; // whatever is still on its way lands nowhere
    this.chart?.destroy();
    this.chart = undefined;
  }

  protected setInterval(interval: Interval): void {
    if (interval === this.interval()) return;
    this.interval.set(interval);
    this.reload();
  }

  protected reload(): void {
    const id = ++this.request;
    this.loadingOlder = false;
    this.state.set('loading');
    const symbol = this.symbol();
    const interval = this.interval();
    // The instrument (its name) is loaded once per symbol; an interval switch only needs the bars.
    const instrument = this.name() ? Promise.resolve(undefined) : this.data.loadInstrument(symbol);
    Promise.all([instrument, this.data.loadBars(symbol, interval)]).then(
      ([found, page]) => {
        if (id !== this.request) return;
        if (found) this.name.set(found.name);
        this.show(page.items, page.prevCursor);
      },
      (e: unknown) => {
        if (id !== this.request) return;
        this.error.set(e instanceof Error && e.message ? e.message : 'Something went wrong');
        this.state.set('error');
      },
    );
  }

  private show(items: Bar[], prevCursor: string | null): void {
    this.bars = items;
    this.prevCursor = prevCursor;
    this.chart?.setBars(items.map(barToChart));
    this.state.set(items.length === 0 ? 'empty' : 'success');
    // a price the stream sent while the bars were on their way is not lost (only a move of the open bar: a newer bar waits for the next event)
    const waiting = untracked(() => this.stream.prices()[this.symbol()]);
    if (waiting && items.length > 0)
      this.applyQuote({ price: waiting.price, tsUs: waiting.tsUs }, false);
  }

  /** Older bars, when the user scrolled to the left edge. One request at a time; none when there is nothing older. */
  private loadOlder(): void {
    const cursor = this.prevCursor;
    if (cursor === null || this.loadingOlder || this.state() !== 'success') return;
    this.loadingOlder = true;
    const id = this.request;
    this.data.loadBars(this.symbol(), this.interval(), cursor).then(
      (page) => {
        if (id !== this.request) return;
        const oldest = this.bars[0] ? Date.parse(this.bars[0].start) : Infinity;
        const older = page.items.filter((b) => Date.parse(b.start) < oldest); // a repeated bar is not added twice
        this.bars = [...older, ...this.bars];
        this.prevCursor = page.prevCursor;
        this.chart?.prependBars(older.map(barToChart));
        this.loadingOlder = false;
      },
      () => {
        if (id === this.request) this.loadingOlder = false; // the next scroll to the edge tries again
      },
    );
  }

  /** One poll of the latest price. Skipped while the previous one has not answered; a failed poll is simply tried again next second. */
  private poll(): void {
    // the stream moves the bar; an empty page keeps polling, since only a poll can tell that the first bar has begun
    if (this.stream.state() === 'open' && this.state() === 'success') return;
    if (this.polling || this.refetching || this.state() === 'loading' || this.state() === 'error')
      return;
    this.polling = true;
    const id = this.request;
    this.data.loadLatest(this.symbol()).then(
      (quote) => {
        this.polling = false;
        if (id !== this.request || !quote) return;
        this.applyQuote(quote);
      },
      () => {
        this.polling = false;
      },
    );
  }

  /** The newest price, from a poll or from the stream: moves the open bar, or says a newer bar has begun. */
  private applyQuote(quote: { price: string; tsUs: number }, mayRefetch = true): void {
    const result = applyLatest(this.bars, quote, this.interval());
    if (result.action === 'update') {
      this.bars = [...this.bars.slice(0, -1), result.updated];
      this.chart?.updateLast(result.bar);
    } else if (result.action === 'refetch' && mayRefetch) {
      this.refetchNewest();
    }
  }

  /** A newer bar has begun: load the newest page again, without the loading state, so the chart does not blink. */
  private refetchNewest(): void {
    this.refetching = true;
    const id = ++this.request;
    this.data.loadBars(this.symbol(), this.interval()).then(
      (page) => {
        this.refetching = false;
        if (id === this.request) this.show(page.items, page.prevCursor);
      },
      () => {
        this.refetching = false; // the next poll finds the same price and tries again
      },
    );
  }
}
