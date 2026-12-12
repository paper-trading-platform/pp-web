import {
  Component,
  computed,
  effect,
  inject,
  input,
  OnDestroy,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { Order } from '../../api/ledger/types.gen';
import { SessionService } from '../../core/session/session.service';
import { normalizeDecimal } from './decimal';
import {
  newIdempotencyKey,
  OrderRequestBody,
  OrderService,
  UNCERTAIN_NOTICE,
} from './order.service';

type Side = 'buy' | 'sell';
type Kind = 'market' | 'limit';
export type TicketState = 'idle' | 'submitting' | 'success' | 'error' | 'busy' | 'uncertain';

const AUTO_RETRIES = 3; // how often a busy answer (409) is retried by itself
const DEFAULT_WAIT_S = 1;
const MAX_WAIT_S = 5;

const STATUS_LABEL: Record<Order['status'], string> = {
  filled: 'Filled',
  open: 'Open',
  cancelled: 'Cancelled',
  rejected: 'Rejected',
};

/** One submit attempt: the key and the exact body it was started with. Both live until a definite answer, and are never mixed. */
interface Attempt {
  key: string;
  request: OrderRequestBody;
}

/**
 * The order ticket of the instrument page (E11.7). One Submit starts one attempt with one idempotency key (a random UUID); a retry of
 * that attempt (after a network error, a 5xx or a 409) sends the same key and the same body, so the ledger replays the order instead of
 * placing it twice. A definite answer ends the attempt and the next Submit makes a new key. While an answer is unsure the fields are
 * locked, so the body cannot change under a key. Quantity and price are typed as text and sent as decimal strings; the UI does no
 * money maths (the ledger decides).
 */
@Component({
  selector: 'app-order-ticket',
  imports: [RouterLink],
  styleUrl: './order-ticket.css',
  template: `
    <section class="ticket" [attr.data-state]="phase()">
      <h2>Trade {{ symbol() }}</h2>
      @if (session.isAuthenticated()) {
        <form (submit)="submit($event)" novalidate>
          <div class="row">
            <label for="ticket-side">
              Side
              <select
                id="ticket-side"
                [value]="side()"
                [disabled]="locked()"
                (change)="side.set(sideOf($event))"
              >
                <option value="buy">Buy</option>
                <option value="sell">Sell</option>
              </select>
            </label>
            <label for="ticket-type">
              Type
              <select
                id="ticket-type"
                [value]="kind()"
                [disabled]="locked()"
                (change)="kind.set(kindOf($event))"
              >
                <option value="market">Market</option>
                <option value="limit">Limit</option>
              </select>
            </label>
          </div>
          <label for="ticket-quantity">
            Quantity
            <input
              id="ticket-quantity"
              name="quantity"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              placeholder="0.5"
              [value]="quantityText()"
              [disabled]="locked()"
              (input)="quantityText.set(textOf($event))"
            />
          </label>
          @if (quantityError(); as problem) {
            <p class="field-error" data-part="field-error">{{ problem }}</p>
          }
          @if (kind() === 'limit') {
            <label for="ticket-price">
              Limit price (USD)
              <input
                id="ticket-price"
                name="limitPrice"
                type="text"
                inputmode="decimal"
                autocomplete="off"
                placeholder="40000.5"
                [value]="priceText()"
                [disabled]="locked()"
                (input)="priceText.set(textOf($event))"
              />
            </label>
            @if (priceError(); as problem) {
              <p class="field-error" data-part="field-error">{{ problem }}</p>
            }
          }

          @if (phase() === 'error') {
            <p class="form-error" role="alert">{{ message() }}</p>
          }
          @if (notice(); as text) {
            <p class="notice" data-part="notice" role="status">{{ text }}</p>
          }

          @if (phase() === 'uncertain') {
            <div class="actions">
              <button type="button" data-action="retry" (click)="retry()">Retry</button>
              <button type="button" data-action="discard" (click)="discard()">Discard</button>
            </div>
          } @else if (phase() === 'busy') {
            @if (!waiting()) {
              <div class="actions">
                <button type="button" data-action="retry" (click)="retry()">Retry</button>
                <button type="button" data-action="discard" (click)="discard()">Discard</button>
              </div>
            }
          } @else {
            <button
              type="submit"
              data-action="submit"
              [disabled]="!valid() || phase() === 'submitting'"
            >
              {{ phase() === 'submitting' ? 'Placing…' : 'Place order' }}
            </button>
          }
        </form>

        @if (phase() === 'success' && order(); as placed) {
          <div class="result" data-part="result" role="status">
            <strong>{{ statusLabel(placed.status) }}</strong>
            {{ placed.side }} {{ placed.quantity }} {{ placed.symbol }}
            @if (placed.fill; as fill) {
              <ul>
                <li>Price {{ fill.price }}</li>
                <li>Quantity {{ fill.quantity }}</li>
                <li>Notional {{ fill.notional }} USD</li>
                <li>Slippage {{ fill.slippageBps }} bps</li>
              </ul>
            }
            @if (placed.status === 'open') {
              <ul>
                @if (placed.limitPrice) {
                  <li>Limit price {{ placed.limitPrice }}</li>
                }
                @if (placed.reservedCash) {
                  <li>Reserved cash {{ placed.reservedCash }} USD</li>
                }
                @if (placed.reservedQuantity) {
                  <li>Reserved quantity {{ placed.reservedQuantity }} {{ placed.symbol }}</li>
                }
              </ul>
            }
            @if (replayed()) {
              <p class="replayed">(already placed earlier)</p>
            }
          </div>
        }
      } @else if (session.status() === 'anonymous') {
        <p>
          <a data-action="login" routerLink="/login" [queryParams]="{ returnUrl: router.url }"
            >Log in to trade</a
          >
        </p>
      }
    </section>
  `,
})
export class OrderTicket implements OnDestroy {
  protected readonly session = inject(SessionService);
  protected readonly router = inject(Router);
  private readonly orders = inject(OrderService);

  /** The symbol of the page; an order is always for it. */
  readonly symbol = input.required<string>();

  protected readonly side = signal<Side>('buy');
  protected readonly kind = signal<Kind>('market');
  protected readonly quantityText = signal('');
  protected readonly priceText = signal('');

  protected readonly phase = signal<TicketState>('idle');
  protected readonly message = signal(''); // a definite error
  protected readonly notice = signal(''); // an uncertain or busy answer
  protected readonly order = signal<Order | null>(null);
  protected readonly replayed = signal(false);
  protected readonly waiting = signal(false); // a busy answer whose retry is on its way

  private readonly quantity = computed(() => normalizeDecimal(this.quantityText()));
  private readonly price = computed(() => normalizeDecimal(this.priceText()));
  protected readonly valid = computed(
    () => this.quantity() !== null && (this.kind() === 'market' || this.price() !== null),
  );
  protected readonly quantityError = computed(() =>
    this.quantityText().trim() !== '' && this.quantity() === null
      ? 'Enter a quantity above 0 with at most 8 decimals, for example 0.5.'
      : null,
  );
  protected readonly priceError = computed(() =>
    this.priceText().trim() !== '' && this.price() === null
      ? 'Enter a limit price above 0 with at most 8 decimals, for example 40000.5.'
      : null,
  );
  /** The fields cannot change while an attempt is open (a key is never reused for another body). */
  protected readonly locked = computed(
    () => this.phase() === 'submitting' || this.phase() === 'busy' || this.phase() === 'uncertain',
  );

  private attempt: Attempt | null = null;
  private inFlight = false;
  private autoRetries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0; // an answer of an older generation (the page was left, the symbol changed) is dropped

  constructor() {
    let previous: string | undefined;
    effect(() => {
      const symbol = this.symbol();
      untracked(() => {
        if (previous !== undefined && previous !== symbol) this.reset();
        previous = symbol;
      });
    });
  }

  ngOnDestroy(): void {
    this.generation++;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  protected statusLabel(status: Order['status']): string {
    return STATUS_LABEL[status];
  }

  protected sideOf(event: Event): Side {
    return (event.target as HTMLSelectElement).value === 'sell' ? 'sell' : 'buy';
  }

  protected kindOf(event: Event): Kind {
    return (event.target as HTMLSelectElement).value === 'limit' ? 'limit' : 'market';
  }

  protected textOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  /** Submit: a new attempt with a new key. Not while a request is out or an earlier attempt waits for Retry or Discard. */
  protected submit(event: Event): void {
    event.preventDefault();
    if (this.inFlight || this.phase() === 'uncertain' || this.phase() === 'busy') return;
    const request = this.buildRequest();
    if (!request) return;
    this.attempt = { key: newIdempotencyKey(), request };
    this.autoRetries = 0;
    void this.send();
  }

  /** Retry of the open attempt: the same key and the same body. */
  protected retry(): void {
    if (this.inFlight || !this.attempt) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.autoRetries = 0;
    void this.send();
  }

  /** The user gives up an unsure attempt (uncertain, or busy after the automatic retries): the form unlocks, the may-have-been-placed notice stays, and the next Submit makes a new key. */
  protected discard(): void {
    if (this.phase() !== 'uncertain' && !(this.phase() === 'busy' && !this.waiting())) return;
    this.attempt = null;
    this.autoRetries = 0;
    this.notice.set(UNCERTAIN_NOTICE);
    this.phase.set('idle');
  }

  private buildRequest(): OrderRequestBody | null {
    const quantity = this.quantity();
    if (quantity === null) return null;
    const symbol = this.symbol();
    const side = this.side();
    if (this.kind() === 'market') return { type: 'market', symbol, side, quantity };
    const limitPrice = this.price();
    if (limitPrice === null) return null;
    return { type: 'limit', symbol, side, quantity, limitPrice };
  }

  private async send(): Promise<void> {
    const attempt = this.attempt;
    if (!attempt) return;
    const generation = this.generation;
    this.inFlight = true;
    this.waiting.set(false);
    this.notice.set('');
    this.message.set('');
    this.order.set(null);
    this.phase.set('submitting');
    const result = await this.orders.place(attempt.request, attempt.key);
    if (generation !== this.generation) return;
    this.inFlight = false;

    if (result.ok) {
      this.attempt = null;
      this.order.set(result.order);
      this.replayed.set(result.replayed);
      this.quantityText.set('');
      this.phase.set('success');
      return;
    }
    const failure = result.failure;
    if (failure.kind === 'definite') {
      this.attempt = null;
      this.message.set(failure.message);
      this.phase.set('error');
    } else if (failure.kind === 'uncertain') {
      this.notice.set(failure.message);
      this.phase.set('uncertain');
    } else if (this.autoRetries < AUTO_RETRIES) {
      this.autoRetries++;
      const wait = Math.min(Math.max(1, failure.retryAfterSeconds ?? DEFAULT_WAIT_S), MAX_WAIT_S); // never a burst of retries
      this.notice.set(`${failure.message} Checking again shortly.`);
      this.waiting.set(true);
      this.phase.set('busy');
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.send();
      }, wait * 1000);
    } else {
      this.notice.set(
        'Still processing. Retry to check again; the same order key is used, so it cannot be placed twice.',
      );
      this.phase.set('busy');
    }
  }

  private reset(): void {
    // an attempt still out or unsure may have placed the order: say so, as Discard does, instead of dropping it silently
    const unsure =
      this.attempt !== null &&
      (this.inFlight || this.phase() === 'uncertain' || this.phase() === 'busy');
    this.generation++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.attempt = null;
    this.inFlight = false;
    this.autoRetries = 0;
    this.waiting.set(false);
    this.notice.set('');
    this.message.set('');
    this.order.set(null);
    this.phase.set('idle');
    if (unsure) this.notice.set(UNCERTAIN_NOTICE);
  }
}
