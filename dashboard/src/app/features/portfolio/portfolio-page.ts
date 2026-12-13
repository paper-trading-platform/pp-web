import { NgTemplateOutlet } from '@angular/common';
import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Account, HistoryPage, PositionList, RealizedPnl } from '../../api/ledger/types.gen';
import { PortfolioService, signOf } from './portfolio.service';
import { Section, SectionState } from './section';

const POLL_MS = 5000; // summary and positions follow the prices while the page is open (D2)

type ViewState = SectionState | 'empty';

/**
 * The portfolio screen (E11.9): the account summary, the positions with unrealized P&L, realized P&L and the fill history, each section
 * with its own loading, error (with a Retry), empty and success state, so a ledger hiccup on one never hides the others (D1). Every
 * number is the string the ledger sent and nothing is computed here (D3, D5). Summary and positions are polled every 5 s while the page
 * is open and Refresh reloads all four (D2); an answer for an older request never replaces a newer one.
 */
@Component({
  imports: [RouterLink, NgTemplateOutlet],
  selector: 'app-portfolio-page',
  styleUrl: './portfolio-page.css',
  template: `
    <header class="page-header">
      <h1>Portfolio</h1>
      <button type="button" data-refresh (click)="refresh()">Refresh</button>
    </header>

    <ng-template #failure let-message let-reload="reload">
      <div class="status error" role="alert">
        <span data-error>{{ message }}</span>
        <button type="button" data-retry (click)="reload()">Retry</button>
      </div>
    </ng-template>

    <section data-section="summary" [attr.data-state]="summaryView()" aria-labelledby="h-summary">
      <h2 id="h-summary">Summary</h2>
      @switch (summaryView()) {
        @case ('loading') {
          <p class="status" role="status">Loading…</p>
        }
        @case ('error') {
          <ng-container
            [ngTemplateOutlet]="failure"
            [ngTemplateOutletContext]="{ $implicit: summary.error(), reload: reloadSummary }"
          />
        }
        @default {
          @if (summary.error()) {
            <ng-container
              [ngTemplateOutlet]="failure"
              [ngTemplateOutletContext]="{ $implicit: summary.error(), reload: reloadSummary }"
            />
          }
          @if (summary.data(); as a) {
            <dl class="summary">
              <dt>Cash (USD)</dt>
              <dd class="num" data-field="cash">{{ a.cash }}</dd>
              <dt>Reserved cash (USD)</dt>
              <dd class="num" data-field="reservedCash">{{ a.reservedCash }}</dd>
              <dt>Positions value (USD)</dt>
              <dd class="num" data-field="positionsValue">{{ a.positionsValue }}</dd>
              <dt>Equity (USD)</dt>
              <dd class="num" data-field="equity">{{ a.equity }}</dd>
            </dl>
            <p class="hint">
              As of <time data-as-of [attr.datetime]="a.asOf">{{ a.asOf }}</time>
            </p>
          }
        }
      }
    </section>

    <section
      data-section="positions"
      [attr.data-state]="positionsView()"
      aria-labelledby="h-positions"
    >
      <h2 id="h-positions">Positions</h2>
      @switch (positionsView()) {
        @case ('loading') {
          <p class="status" role="status">Loading…</p>
        }
        @case ('error') {
          <ng-container
            [ngTemplateOutlet]="failure"
            [ngTemplateOutletContext]="{ $implicit: positions.error(), reload: reloadPositions }"
          />
        }
        @case ('empty') {
          <p class="status">No positions yet.</p>
        }
        @default {
          @if (positions.error()) {
            <ng-container
              [ngTemplateOutlet]="failure"
              [ngTemplateOutletContext]="{ $implicit: positions.error(), reload: reloadPositions }"
            />
          }
          <table>
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col" class="num">Quantity</th>
                <th scope="col" class="num">Available</th>
                <th scope="col" class="num">Average cost (USD)</th>
                <th scope="col" class="num">Market price (USD)</th>
                <th scope="col" class="num">Market value (USD)</th>
                <th scope="col" class="num">Unrealized P&amp;L (USD)</th>
              </tr>
            </thead>
            <tbody>
              @for (p of positions.data()?.items ?? []; track p.symbol) {
                <tr>
                  <td data-cell="symbol">
                    <a [routerLink]="['/market', p.symbol]">{{ p.symbol }}</a>
                    @if (p.marketPrice === null) {
                      <span class="muted" data-no-price>no price yet</span>
                    }
                  </td>
                  <td class="num" data-cell="quantity">{{ p.quantity }}</td>
                  <td class="num" data-cell="available">{{ p.availableQuantity }}</td>
                  <td class="num" data-cell="averageCost">{{ p.averageCost }}</td>
                  <td class="num" data-cell="marketPrice">{{ p.marketPrice ?? '-' }}</td>
                  <td class="num" data-cell="marketValue">{{ p.marketValue ?? '-' }}</td>
                  <td class="num" [class]="signClass(p.unrealizedPnl)" data-cell="unrealizedPnl">
                    {{ p.unrealizedPnl ?? '-' }}
                  </td>
                </tr>
              }
            </tbody>
          </table>
        }
      }
    </section>

    <section
      data-section="realized"
      [attr.data-state]="realizedView()"
      aria-labelledby="h-realized"
    >
      <h2 id="h-realized">Realized P&amp;L</h2>
      @switch (realizedView()) {
        @case ('loading') {
          <p class="status" role="status">Loading…</p>
        }
        @case ('error') {
          <ng-container
            [ngTemplateOutlet]="failure"
            [ngTemplateOutletContext]="{ $implicit: realized.error(), reload: reloadRealized }"
          />
        }
        @case ('empty') {
          <p class="status">Nothing sold yet.</p>
        }
        @default {
          @if (realized.error()) {
            <ng-container
              [ngTemplateOutlet]="failure"
              [ngTemplateOutletContext]="{ $implicit: realized.error(), reload: reloadRealized }"
            />
          }
          @if (realized.data(); as r) {
            <p>
              Total (USD):
              <strong class="num" [class]="signClass(r.total)" data-total>{{ r.total }}</strong>
            </p>
            <table>
              <thead>
                <tr>
                  <th scope="col">Symbol</th>
                  <th scope="col" class="num">Realized (USD)</th>
                </tr>
              </thead>
              <tbody>
                @for (i of r.items; track i.symbol) {
                  <tr>
                    <td data-cell="symbol">{{ i.symbol }}</td>
                    <td class="num" [class]="signClass(i.realized)" data-cell="realized">
                      {{ i.realized }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
        }
      }
    </section>

    <section data-section="history" [attr.data-state]="historyView()" aria-labelledby="h-history">
      <h2 id="h-history">History</h2>
      @switch (historyView()) {
        @case ('loading') {
          <p class="status" role="status">Loading…</p>
        }
        @case ('error') {
          <ng-container
            [ngTemplateOutlet]="failure"
            [ngTemplateOutletContext]="{ $implicit: history.error(), reload: reloadHistory }"
          />
        }
        @case ('empty') {
          <p class="status">No trades yet.</p>
        }
        @default {
          @if (history.error()) {
            <ng-container
              [ngTemplateOutlet]="failure"
              [ngTemplateOutletContext]="{ $implicit: history.error(), reload: reloadHistory }"
            />
          }
          <table>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Symbol</th>
                <th scope="col">Side</th>
                <th scope="col">Type</th>
                <th scope="col" class="num">Quantity</th>
                <th scope="col" class="num">Price (USD)</th>
                <th scope="col" class="num">Notional (USD)</th>
              </tr>
            </thead>
            <tbody>
              @for (f of history.data()?.items ?? []; track f.fillId) {
                <tr>
                  <td data-cell="time">{{ f.filledAt }}</td>
                  <td data-cell="symbol">{{ f.symbol }}</td>
                  <td data-cell="side">{{ f.side }}</td>
                  <td data-cell="type">{{ f.orderType }}</td>
                  <td class="num" data-cell="quantity">{{ f.quantity }}</td>
                  <td class="num" data-cell="price">{{ f.price }}</td>
                  <td class="num" data-cell="notional">{{ f.notional }}</td>
                </tr>
              }
            </tbody>
          </table>
          @if (moreError()) {
            <p class="status error" role="alert" data-more-error>{{ moreError() }}</p>
          }
          @if (history.data()?.nextCursor !== null) {
            <button
              type="button"
              data-load-more
              [disabled]="history.pending()"
              (click)="loadMore()"
            >
              {{ history.pending() ? 'Loading…' : 'Load more' }}
            </button>
          }
        }
      }
    </section>
  `,
})
export class PortfolioPage implements OnDestroy {
  private readonly api = inject(PortfolioService);

  protected readonly summary = new Section<Account>(() => this.api.summary());
  protected readonly positions = new Section<PositionList>(() => this.api.positions());
  protected readonly realized = new Section<RealizedPnl>(() => this.api.realized());
  protected readonly history = new Section<HistoryPage>(() => this.api.history());

  protected readonly summaryView = computed<ViewState>(() => this.summary.state());
  protected readonly positionsView = computed<ViewState>(() =>
    this.emptyOr(this.positions.state(), this.positions.data()?.items.length === 0),
  );
  protected readonly realizedView = computed<ViewState>(() =>
    this.emptyOr(this.realized.state(), this.realized.data()?.items.length === 0),
  );
  protected readonly historyView = computed<ViewState>(() =>
    this.emptyOr(this.history.state(), this.history.data()?.items.length === 0),
  );

  protected readonly moreError = signal('');

  // arrow functions: the template hands them to the shared failure block
  protected readonly reloadSummary = () => this.summary.load();
  protected readonly reloadPositions = () => this.positions.load();
  protected readonly reloadRealized = () => this.realized.load();
  protected readonly reloadHistory = () => {
    this.moreError.set('');
    this.history.load();
  };

  private readonly timer: ReturnType<typeof setInterval>;

  constructor() {
    this.refresh();
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
    for (const s of [this.summary, this.positions, this.realized, this.history]) s.close();
  }

  /** All four sections again, the history from its first page. */
  protected refresh(): void {
    this.summary.load();
    this.positions.load();
    this.realized.load();
    this.reloadHistory();
  }

  /**
   * The prices move, so only the summary and the positions are asked again. A section that failed waits for its Retry, and a section
   * whose last request has not answered is skipped: on a slow ledger, polls would otherwise keep replacing each other and none would land.
   */
  private poll(): void {
    for (const s of [this.summary, this.positions])
      if (s.state() !== 'error' && !s.pending()) s.load();
  }

  protected loadMore(): void {
    const page = this.history.data();
    // not while any history request is out: a Load more during a Refresh would make the Refresh's answer stale and append to old rows
    if (!page || page.nextCursor === null || this.history.pending()) return;
    const id = this.history.begin();
    this.moreError.set('');
    this.api.history(page.nextCursor).then(
      (next) => {
        if (!this.history.isCurrent(id)) return;
        this.history.settle(id);
        this.history.data.set({
          items: [...page.items, ...next.items],
          nextCursor: next.nextCursor,
        });
      },
      (e: unknown) => {
        if (!this.history.isCurrent(id)) return;
        this.history.settle(id);
        this.moreError.set(e instanceof Error && e.message ? e.message : 'Something went wrong');
      },
    );
  }

  /** The class of a money string by its sign (D3); a missing value has none. */
  protected signClass(value: string | null): string {
    return value === null ? '' : signOf(value);
  }

  private emptyOr(state: SectionState, empty: boolean): ViewState {
    return state === 'success' && empty ? 'empty' : state;
  }
}
