import { Component, OnDestroy, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StreamService } from '../../core/stream/stream.service';
import { MarketDataService, LatestQuote } from '../market/instrument/market-data.service';
import { WatchlistService, WatchlistView } from './watchlist.service';

const REST_POLL_MS = 3000; // prices over REST while the stream is not open
const SYMBOL = /^[A-Z0-9]{2,20}$/;
const LIVE_SYMBOLS = 20; // one stream follows at most 20 symbols

type ViewState = 'loading' | 'error' | 'success';

/**
 * The watchlist screen (E11.6): the user's lists, a table of the chosen list with live prices, and forms to create and delete lists and
 * to add and remove symbols. Every change is a PUT of the whole list and what the server answers is what is shown; edits run one after
 * the other, each built from the list the one before produced. The stream follows the chosen list (owner-keyed, so leaving the page can
 * never wipe what another page follows). Prices are the strings they came as; over REST they are fetched while the stream is not open.
 */
@Component({
  imports: [RouterLink],
  selector: 'app-watchlist-page',
  styleUrl: './watchlist-page.css',
  template: `
    <header class="page-header">
      <h1>Watchlists</h1>
      <span
        class="live"
        [attr.data-live]="live()"
        [title]="live() ? 'Prices arrive live' : 'Prices are fetched every few seconds'"
        >{{ live() ? 'Live' : 'Delayed' }}</span
      >
    </header>

    @switch (state()) {
      @case ('loading') {
        <p class="status" data-state="loading" role="status">Loading…</p>
      }
      @case ('error') {
        <div class="status error" data-state="error" role="alert">
          <span>{{ error() }}</span>
          <button type="button" (click)="reload()">Try again</button>
        </div>
      }
      @case ('success') {
        <div class="toolbar">
          @if (lists().length > 0) {
            <label for="list-select">List</label>
            <select id="list-select" (change)="select($event)">
              @for (l of lists(); track l.id) {
                <option [value]="l.id" [selected]="l.id === selectedId()">{{ l.name }}</option>
              }
            </select>
            <button type="button" id="delete-list" (click)="deleteList()">Delete list</button>
          }
          <form id="new-list-form" (submit)="createList($event)">
            <label for="new-list-name">New list</label>
            <input
              id="new-list-name"
              type="text"
              maxlength="64"
              [value]="newName()"
              (input)="newName.set(valueOf($event))"
              autocomplete="off"
            />
            <button type="submit">Create</button>
          </form>
        </div>

        @if (notice()) {
          <p class="notice" role="alert">{{ notice() }}</p>
        }

        @if (lists().length === 0) {
          <p class="status" data-state="empty">You have no watchlist yet. Create one above.</p>
        } @else {
          <form id="add-symbol-form" (submit)="addSymbol($event)">
            <label for="add-symbol">Add a symbol</label>
            <input
              id="add-symbol"
              type="text"
              [value]="newSymbol()"
              (input)="newSymbol.set(valueOf($event))"
              placeholder="BTCUSDT"
              autocomplete="off"
            />
            <button type="submit">Add</button>
          </form>

          @if (symbols().length > liveLimit) {
            <p class="hint">Live prices cover the first {{ liveLimit }} symbols of this list.</p>
          }

          @if (symbols().length === 0) {
            <p class="status" data-state="empty-list">This list has no symbols yet.</p>
          } @else {
            <table>
              <thead>
                <tr>
                  <th scope="col">Symbol</th>
                  <th scope="col" class="num">Price</th>
                  <th scope="col"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                @for (s of symbols(); track s) {
                  <tr>
                    <td>
                      <a data-symbol [routerLink]="['/market', s]">{{ s }}</a>
                    </td>
                    <td class="num" data-price>{{ price(s) }}</td>
                    <td>
                      <button
                        type="button"
                        data-remove
                        [attr.aria-label]="'Remove ' + s"
                        (click)="removeSymbol(s)"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
        }
      }
    }
  `,
})
export class WatchlistPage implements OnDestroy {
  private readonly api = inject(WatchlistService);
  private readonly stream = inject(StreamService);
  private readonly market = inject(MarketDataService);

  protected readonly liveLimit = LIVE_SYMBOLS;
  protected readonly state = signal<ViewState>('loading');
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly lists = signal<WatchlistView[]>([]);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly newName = signal('');
  protected readonly newSymbol = signal('');
  protected readonly live = computed(() => this.stream.state() === 'open');
  protected readonly symbols = computed(
    () => this.lists().find((l) => l.id === this.selectedId())?.symbols ?? [],
  );

  private readonly rest = signal<Record<string, LatestQuote>>({});
  private queue: Promise<void> = Promise.resolve();
  private fetching = false;
  private again = false; // a fetch was asked for while one was on its way
  private timer: ReturnType<typeof setInterval> | undefined;
  private destroyed = false;

  constructor() {
    this.reload();
    // The stream follows the chosen list (an empty list, or none, follows nothing), and a changed list fetches the prices it lacks.
    effect(() => {
      const symbols = this.symbols();
      untracked(() => {
        this.stream.follow(this, symbols);
        // a quote of a symbol that is no longer in the list is forgotten, so adding it again never shows an old price
        this.rest.update((all) =>
          Object.fromEntries(Object.entries(all).filter(([s]) => symbols.includes(s))),
        );
        void this.fetchRest();
      });
    });
    this.timer = setInterval(() => void this.fetchRest(), REST_POLL_MS);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearInterval(this.timer);
    this.stream.release(this);
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  /** The newer of the stream's price and the REST price (a stream that dropped must not freeze the table), or a dash. */
  protected price(symbol: string): string {
    const streamed = this.stream.prices()[symbol];
    const fetched = this.rest()[symbol];
    if (streamed && fetched) return streamed.tsUs >= fetched.tsUs ? streamed.price : fetched.price;
    return (streamed ?? fetched)?.price ?? '-';
  }

  protected reload(): void {
    this.state.set('loading');
    this.api.list().then(
      (lists) => {
        if (this.destroyed) return;
        this.lists.set(lists);
        this.selectedId.set(lists[0]?.id ?? null);
        this.state.set('success');
      },
      (e: unknown) => {
        if (this.destroyed) return;
        this.error.set(e instanceof Error && e.message ? e.message : 'Something went wrong');
        this.state.set('error');
      },
    );
  }

  protected select(event: Event): void {
    this.selectedId.set(this.valueOf(event));
    this.notice.set('');
  }

  protected createList(event: Event): void {
    event.preventDefault();
    const name = this.newName().trim();
    if (name.length === 0 || name.length > 64) {
      this.notice.set('Give the list a name of 1 to 64 characters.');
      return;
    }
    this.run(async () => {
      const created = await this.api.create(name, []);
      this.lists.update((all) => [...all, created]);
      this.selectedId.set(created.id);
      this.newName.set('');
    });
  }

  protected deleteList(): void {
    const id = this.selectedId();
    if (id === null) return;
    this.run(async () => {
      await this.api.remove(id);
      const rest = this.lists().filter((l) => l.id !== id);
      this.lists.set(rest);
      this.selectedId.set(rest[0]?.id ?? null);
    });
  }

  protected addSymbol(event: Event): void {
    event.preventDefault();
    const symbol = this.newSymbol().trim().toUpperCase();
    if (!SYMBOL.test(symbol)) {
      this.notice.set('A symbol is 2 to 20 letters or digits, such as BTCUSDT.');
      return;
    }
    if (this.symbols().includes(symbol)) {
      this.notice.set(`${symbol} is already in this list.`);
      return;
    }
    this.edit(
      (symbols) => (symbols.includes(symbol) ? symbols : [...symbols, symbol]),
      () => this.newSymbol.set(''),
    );
  }

  protected removeSymbol(symbol: string): void {
    this.edit((symbols) => symbols.filter((s) => s !== symbol));
  }

  /** One edit of the chosen list, built from the list as it is when the edit's turn comes. */
  private edit(change: (symbols: string[]) => string[], done?: () => void): void {
    const id = this.selectedId();
    if (id === null) return;
    this.run(async () => {
      const current = this.lists().find((l) => l.id === id);
      if (!current) {
        this.notice.set('That list is gone, so the change was not made.');
        return;
      }
      const next = change(current.symbols);
      if (next.length === current.symbols.length && next.every((s, i) => s === current.symbols[i]))
        return;
      const updated = await this.api.replace(id, current.name, next);
      this.lists.update((all) => all.map((l) => (l.id === updated.id ? updated : l)));
      done?.();
    });
  }

  /** Runs an action after the one before it, and shows its failure as a notice (the lists on screen stay as the server has them). */
  private run(action: () => Promise<void>): void {
    this.notice.set('');
    this.queue = this.queue.then(async () => {
      try {
        await action();
      } catch (e) {
        if (!this.destroyed)
          this.notice.set(e instanceof Error && e.message ? e.message : 'Something went wrong');
      }
    });
  }

  /** The prices the stream has not sent: all of them while it is not open, only the missing ones while it is. */
  private async fetchRest(): Promise<void> {
    if (this.destroyed) return;
    if (this.fetching) {
      this.again = true;
      return;
    }
    const open = this.stream.state() === 'open';
    const streamed = this.stream.prices();
    const known = this.rest();
    const wanted = this.symbols()
      .slice(0, 50)
      .filter((s) => !open || (!streamed[s] && !known[s]));
    if (wanted.length === 0) return;
    this.fetching = true;
    try {
      const quotes = await this.market.loadLatestMany(wanted);
      const now = this.symbols(); // the list may have changed meanwhile: only what is still in it is kept
      if (!this.destroyed) {
        this.rest.update((all) =>
          Object.fromEntries(
            Object.entries({ ...all, ...quotes }).filter(([s]) => now.includes(s)),
          ),
        );
      }
    } catch {
      /* tried again at the next tick */
    } finally {
      this.fetching = false;
      if (this.again) {
        this.again = false;
        void this.fetchRest();
      }
    }
  }
}
