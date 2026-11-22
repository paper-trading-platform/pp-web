import { Component, inject, OnDestroy, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Instrument } from '../../../api/market-data/types.gen';
import { InstrumentSearchService } from './instrument-search.service';

const DEBOUNCE_MS = 300;

type ViewState = 'loading' | 'empty' | 'error' | 'success';

/**
 * Instrument search: a box, a debounced search, a list of results with "load more", and the keyboard (arrows and Enter).
 * An empty box lists everything. Every answer carries the number of the request it belongs to; an answer of an older request
 * (an earlier query, or a "load more" of one) is dropped, so a slow response can never overwrite a newer one.
 */
@Component({
  selector: 'app-instrument-search',
  styleUrl: './instrument-search.css',
  template: `
    <h1>Market</h1>
    <label class="search-label" for="instrument-q">Search instruments</label>
    <input
      id="instrument-q"
      type="search"
      role="combobox"
      aria-controls="instrument-results"
      aria-autocomplete="list"
      [attr.aria-expanded]="state() === 'success'"
      [attr.aria-activedescendant]="
        activeIndex() >= 0 ? 'instrument-option-' + activeIndex() : null
      "
      autocomplete="off"
      placeholder="Symbol or name, for example BTC"
      [value]="query()"
      (input)="onInput($any($event.target).value)"
      (keydown)="onKeydown($event)"
    />

    @switch (state()) {
      @case ('loading') {
        <p class="status" data-state="loading" role="status">Loading…</p>
      }
      @case ('empty') {
        <p class="status" data-state="empty">No instruments match.</p>
      }
      @case ('error') {
        <div class="status error" data-state="error" role="alert">
          <span>{{ error() }}</span>
          <button type="button" (click)="retry()">Try again</button>
        </div>
      }
    }

    @if (items().length > 0) {
      <ul id="instrument-results" role="listbox" aria-label="Instruments">
        @for (item of items(); track item.symbol; let i = $index) {
          <li
            role="option"
            [id]="'instrument-option-' + i"
            [class.active]="i === activeIndex()"
            [attr.aria-selected]="i === activeIndex()"
            tabindex="-1"
            (click)="open(item)"
            (keydown.enter)="open(item)"
          >
            <span class="symbol">{{ item.symbol }}</span>
            <span class="name">{{ item.name }}</span>
            <span class="exchange">{{ item.exchange }}</span>
          </li>
        }
      </ul>
      @if (nextCursor() !== null) {
        <button type="button" class="load-more" [disabled]="loadingMore()" (click)="loadMore()">
          {{ loadingMore() ? 'Loading…' : 'Load more' }}
        </button>
      }
    }
  `,
})
export class InstrumentSearch implements OnDestroy {
  private readonly search = inject(InstrumentSearchService);
  private readonly router = inject(Router);

  protected readonly query = signal('');
  protected readonly items = signal<Instrument[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly state = signal<ViewState>('loading');
  protected readonly error = signal('');
  protected readonly loadingMore = signal(false);
  protected readonly activeIndex = signal(-1);

  private timer: ReturnType<typeof setTimeout> | undefined;
  private request = 0; // the number of the newest request; an answer with another number is stale

  constructor() {
    void this.run('');
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
    this.request++; // whatever is still in flight lands nowhere
  }

  protected onInput(value: string): void {
    this.query.set(value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(value), DEBOUNCE_MS);
  }

  protected retry(): void {
    void this.run(this.query());
  }

  protected loadMore(): void {
    const cursor = this.nextCursor();
    if (cursor === null || this.loadingMore()) return;
    const id = this.request; // a new search made while this runs makes it stale
    this.loadingMore.set(true);
    this.search.search(this.query(), cursor).then(
      (page) => {
        if (id !== this.request) return;
        const known = new Set(this.items().map((i) => i.symbol));
        this.items.update((all) => [...all, ...page.items.filter((i) => !known.has(i.symbol))]);
        this.nextCursor.set(page.nextCursor);
        this.loadingMore.set(false);
      },
      (e: unknown) => {
        if (id !== this.request) return;
        this.loadingMore.set(false);
        this.fail(e);
      },
    );
  }

  protected onKeydown(event: KeyboardEvent): void {
    const last = this.items().length - 1;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.activeIndex.update((i) => Math.min(i + 1, last));
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.activeIndex.update((i) => Math.max(i - 1, 0));
        break;
      case 'Enter': {
        const item = this.items()[this.activeIndex()];
        if (item) this.open(item);
        break;
      }
    }
  }

  protected open(item: Instrument): void {
    void this.router.navigate(['/market', item.symbol]);
  }

  private async run(q: string): Promise<void> {
    const id = ++this.request;
    this.loadingMore.set(false);
    this.state.set('loading');
    try {
      const page = await this.search.search(q);
      if (id !== this.request) return;
      this.items.set(page.items);
      this.nextCursor.set(page.nextCursor);
      this.activeIndex.set(-1);
      this.state.set(page.items.length === 0 ? 'empty' : 'success');
    } catch (e) {
      if (id !== this.request) return;
      this.items.set([]);
      this.nextCursor.set(null);
      this.fail(e);
    }
  }

  private fail(e: unknown): void {
    this.error.set(e instanceof Error && e.message ? e.message : 'Something went wrong');
    this.state.set('error');
  }
}
