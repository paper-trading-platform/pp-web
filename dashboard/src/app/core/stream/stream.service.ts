import { effect, Injectable, InjectionToken, inject, signal, untracked } from '@angular/core';
import { Subject } from 'rxjs';
import { createStreamTicket } from '../../api/auth/sdk.gen';
import { RuntimeConfigService } from '../runtime-config';
import { SessionService } from '../session/session.service';

/** The newest price of one symbol as the stream sent it: the price stays the 8-decimal string (money is never a number here). */
export interface StreamPrice {
  price: string;
  tsUs: number;
  seq: number;
}

export type StreamState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'failed' | 'disabled';

/** The part of a browser EventSource the service uses (tests give it a fake). */
export interface EventSourceLike {
  addEventListener(type: string, listener: (event: { data?: string }) => void): void;
  close(): void;
}

export type TicketOutcome =
  | { kind: 'ok'; ticket: string }
  | { kind: 'unauthorized' }
  | { kind: 'rejected'; status: number; message: string }
  | { kind: 'rate-limited'; retryAfterSeconds: number | null }
  | { kind: 'unavailable' };

/** Timers, the clock and the dice, so that tests control them. `setTimeout` returns the way to cancel. */
export interface StreamClock {
  now(): number;
  random(): number;
  setTimeout(fn: () => void, ms: number): () => void;
}

export const EVENT_SOURCE_FACTORY = new InjectionToken<(url: string) => EventSourceLike>(
  'EVENT_SOURCE_FACTORY',
  { providedIn: 'root', factory: () => (url: string) => new EventSource(url) },
);

export const STREAM_CLOCK = new InjectionToken<StreamClock>('STREAM_CLOCK', {
  providedIn: 'root',
  factory: () => ({
    now: () => Date.now(),
    random: () => Math.random(),
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
  }),
});

interface TicketResult {
  data?: { ticket: string };
  error?: unknown;
  response?: { status?: number; headers?: { get(name: string): string | null } };
}

/** Asks the auth service (through the gateway) for a one-time stream ticket. The token is added by the interceptor, never put in a URL. */
export const STREAM_TICKET_SOURCE = new InjectionToken<() => Promise<TicketOutcome>>(
  'STREAM_TICKET_SOURCE',
  {
    providedIn: 'root',
    factory: () => async (): Promise<TicketOutcome> => {
      try {
        const result = (await createStreamTicket()) as TicketResult;
        if (result.data?.ticket) return { kind: 'ok', ticket: result.data.ticket };
        const status = result.response?.status ?? 0;
        if (status === 401) return { kind: 'unauthorized' };
        if (status === 429) {
          const wait = Number(result.response?.headers?.get('Retry-After'));
          return {
            kind: 'rate-limited',
            retryAfterSeconds: Number.isFinite(wait) && wait > 0 ? wait : null,
          };
        }
        if (status === 400 || status === 403)
          return { kind: 'rejected', status, message: 'The server refused the stream ticket.' };
        return { kind: 'unavailable' };
      } catch {
        return { kind: 'unavailable' };
      }
    },
  },
);

export const MAX_SYMBOLS = 20; // per connection (E5.2)
const BACKOFF_BASE_MS = 1000;
const BACKOFF_CAP_MS = 30_000;
const STABLE_AFTER_MS = 10_000; // a stream this long open starts the backoff over
const WATCHDOG_MS = 45_000; // heartbeats come every 20 s
const CONNECT_TIMEOUT_MS = 15_000; // a ticket that does not come, or a stream that neither opens nor fails
const MAX_EVENT_BYTES = 1024;
const SESSION_EXPIRED_JITTER_MS = 1000;
const SYMBOL = /^[A-Z0-9]{2,20}$/;
const PRICE = /^\d+\.\d{8}$/;

/**
 * One live stream of prices for the symbols the app is showing (E11.5). Ticket first, then an EventSource on the stream gateway. It owns
 * the retry (the browser's own is stopped): exponential backoff with jitter, a fresh ticket every time, a watchdog for a silent
 * connection, and never more than one connection (the server allows 3 per user). Nothing connects without a session, and a sign-out
 * closes the stream and forgets the prices. Prices are kept as the strings they arrived as.
 */
@Injectable({ providedIn: 'root' })
export class StreamService {
  private readonly session = inject(SessionService);
  private readonly config = inject(RuntimeConfigService);
  private readonly clock = inject(STREAM_CLOCK);
  private readonly newSource = inject(EVENT_SOURCE_FACTORY);
  private readonly fetchTicket = inject(STREAM_TICKET_SOURCE);

  private readonly stateSignal = signal<StreamState>('idle');
  private readonly errorSignal = signal<string | null>(null);
  private readonly pricesSignal = signal<Record<string, StreamPrice>>({});

  readonly state = this.stateSignal.asReadonly();
  readonly lastError = this.errorSignal.asReadonly();
  readonly prices = this.pricesSignal.asReadonly();
  /** Fires each time the stream is open again after a drop: whatever the server may have changed meanwhile should be fetched again. */
  readonly resync = new Subject<void>();

  private desired: string[] = [];
  private readonly owners = new Map<object, string[]>();
  private overflow = false;
  private generation = 0; // a ticket answer or a timer of an older generation is ignored
  private source: EventSourceLike | null = null;
  private attempt = 0;
  private retried = false;
  private everOpened = false;
  private cancelRetry: (() => void) | null = null;
  private cancelWatchdog: (() => void) | null = null;
  private cancelStable: (() => void) | null = null;
  private active = false;
  private signedIn = false; // what the session said last, so that only a change acts

  constructor() {
    this.signedIn = untracked(() => this.session.isAuthenticated());
    effect(() => {
      const signedIn = this.session.isAuthenticated();
      untracked(() => this.onSession(signedIn));
    });
  }

  /**
   * `owner` (any object: a page, a component) follows these symbols. The stream follows the union of what all owners ask for, in the order
   * they asked, at most 20. The same union does nothing; a different one closes the stream and opens a new one. An owner that asks again
   * replaces its own list. Release an owner when it goes away: a page that is left can then never wipe what another page follows.
   */
  follow(owner: object, symbols: readonly string[]): void {
    const own = [...new Set(symbols.filter((s) => SYMBOL.test(s)))];
    if (own.length === 0) this.owners.delete(owner);
    else this.owners.set(owner, own);
    this.apply();
  }

  /** The owner no longer follows anything. The last release closes the stream. */
  release(owner: object): void {
    if (this.owners.delete(owner)) this.apply();
  }

  private apply(): void {
    const all = [...new Set([...this.owners.values()].flat())];
    const next = all.slice(0, MAX_SYMBOLS);
    const overflow = all.length > MAX_SYMBOLS;
    if (overflow !== this.overflow) {
      this.overflow = overflow;
      this.errorSignal.set(
        overflow ? `Only ${MAX_SYMBOLS} symbols can be followed at once.` : null,
      );
    }
    // the same symbols in another order are the same stream (its order is not worth a reconnect)
    if (next.length === this.desired.length && next.every((s) => this.desired.includes(s))) return;
    this.desired = next;
    this.pricesSignal.update((prices) =>
      Object.fromEntries(Object.entries(prices).filter(([symbol]) => next.includes(symbol))),
    );
    this.start();
  }

  /** Closes the stream, forgets the symbols and the prices. */
  disconnect(): void {
    this.owners.clear();
    this.overflow = false;
    this.desired = [];
    this.pricesSignal.set({});
    this.stop();
    this.stateSignal.set(this.config.config().streamBaseUrl ? 'idle' : 'disabled');
  }

  private onSession(signedIn: boolean): void {
    const before = this.signedIn;
    this.signedIn = signedIn;
    if (before === signedIn) return;
    if (!signedIn) {
      this.stop();
      this.pricesSignal.set({});
      this.stateSignal.set('idle');
    } else if (this.desired.length > 0 && !this.active) {
      this.start(); // a session began after the symbols were set
    }
  }

  private start(): void {
    this.stop();
    if (this.desired.length === 0) {
      this.stateSignal.set('idle');
      return;
    }
    if (!this.config.config().streamBaseUrl) {
      this.stateSignal.set('disabled');
      return;
    }
    if (!this.session.isAuthenticated()) {
      this.stateSignal.set('idle');
      return;
    }
    this.active = true;
    this.attempt = 0;
    this.retried = false;
    this.everOpened = false;
    this.connect('connecting');
  }

  /** Closes the source and cancels every timer; whatever is still on its way is ignored. */
  private stop(): void {
    this.generation++;
    this.active = false;
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.clearConnectionTimers();
    this.source?.close();
    this.source = null;
  }

  private clearConnectionTimers(): void {
    this.cancelWatchdog?.();
    this.cancelWatchdog = null;
    this.cancelStable?.();
    this.cancelStable = null;
  }

  private connect(label: 'connecting' | 'reconnecting'): void {
    const generation = this.generation;
    this.stateSignal.set(label);
    this.cancelWatchdog?.();
    this.cancelWatchdog = this.clock.setTimeout(() => {
      if (generation !== this.generation) return;
      this.generation++; // an answer that comes late is then stale and opens nothing
      this.backoff(); // the ticket never came
    }, CONNECT_TIMEOUT_MS);
    void this.fetchTicket().then((outcome) => {
      if (generation !== this.generation) return;
      this.cancelWatchdog?.();
      this.cancelWatchdog = null;
      switch (outcome.kind) {
        case 'ok':
          this.openSource(outcome.ticket);
          break;
        case 'unauthorized':
          this.fail('Your session has ended. Sign in again.');
          break;
        case 'rejected':
          this.fail(outcome.message);
          break;
        case 'rate-limited':
          if (outcome.retryAfterSeconds !== null) this.schedule(outcome.retryAfterSeconds * 1000);
          else this.backoff();
          break;
        case 'unavailable':
          this.backoff();
          break;
      }
    });
  }

  private fail(message: string): void {
    this.active = false;
    this.errorSignal.set(message);
    this.stateSignal.set('failed');
  }

  private openSource(ticket: string): void {
    const base = this.config.config().streamBaseUrl;
    if (!base) {
      this.stateSignal.set('disabled');
      this.active = false;
      return;
    }
    const url = `${base}/stream?ticket=${encodeURIComponent(ticket)}&symbols=${this.desired.join(',')}`;
    const src = this.newSource(url);
    this.source = src;
    this.cancelWatchdog = this.clock.setTimeout(() => {
      if (this.source === src) this.drop(false); // neither opened nor failed
    }, CONNECT_TIMEOUT_MS);
    let opened = false;
    const mine = () => this.source === src;
    const touch = () => {
      if (!mine()) return;
      this.cancelWatchdog?.();
      this.cancelWatchdog = this.clock.setTimeout(() => {
        if (mine()) this.drop(false);
      }, WATCHDOG_MS);
    };
    src.addEventListener('open', () => {
      if (!mine() || opened) return;
      opened = true;
      this.everOpened = true;
      this.stateSignal.set('open');
      this.errorSignal.set(null);
      this.cancelStable?.();
      this.cancelStable = this.clock.setTimeout(() => {
        if (mine()) this.attempt = 0;
      }, STABLE_AFTER_MS);
      touch();
      if (this.retried) {
        this.retried = false;
        this.resync.next();
      }
    });
    src.addEventListener('error', () => {
      if (mine()) this.drop(false);
    });
    src.addEventListener('heartbeat', touch);
    src.addEventListener('price', (event) => {
      if (!mine()) return;
      touch();
      const price = parsePrice(event.data);
      if (price && this.desired.includes(price.symbol)) {
        this.pricesSignal.update((all) => ({
          ...all,
          [price.symbol]: { price: price.price, tsUs: price.tsUs, seq: price.seq },
        }));
      }
    });
    src.addEventListener('stream-error', (event) => {
      if (!mine()) return;
      let code = '';
      try {
        code = String((JSON.parse(event.data ?? '{}') as { code?: unknown }).code ?? '');
      } catch {
        /* an unreadable event: treated like any other error */
      }
      this.drop(code === 'session-expired');
    });
  }

  /** The stream is gone (an error, a stream-error event, or silence): close it and retry. */
  private drop(sessionExpired: boolean): void {
    this.clearConnectionTimers();
    this.source?.close();
    this.source = null;
    if (sessionExpired) this.schedule(this.clock.random() * SESSION_EXPIRED_JITTER_MS);
    else this.backoff();
  }

  /** Exponential backoff with jitter: half to all of min(30 s, 1 s * 2^attempt). */
  private backoff(): void {
    this.attempt++;
    const full = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (this.attempt - 1));
    this.schedule(full / 2 + (this.clock.random() * full) / 2);
  }

  private schedule(delayMs: number): void {
    this.retried = this.everOpened; // a first connect that failed is not a reconnect: there is nothing to resync
    this.stateSignal.set('reconnecting');
    this.cancelRetry?.();
    this.cancelRetry = this.clock.setTimeout(() => {
      this.cancelRetry = null;
      this.connect('reconnecting');
    }, delayMs);
  }
}

function parsePrice(data: string | undefined): (StreamPrice & { symbol: string }) | null {
  if (data === undefined || data.length > MAX_EVENT_BYTES) return null;
  try {
    const value = JSON.parse(data ?? '') as Record<string, unknown>;
    if (
      typeof value['symbol'] === 'string' &&
      typeof value['price'] === 'string' &&
      PRICE.test(value['price']) &&
      Number.isSafeInteger(value['tsUs']) &&
      Number.isSafeInteger(value['seq'])
    ) {
      return {
        symbol: value['symbol'],
        price: value['price'],
        tsUs: value['tsUs'] as number,
        seq: value['seq'] as number,
      };
    }
  } catch {
    /* not JSON: ignored */
  }
  return null;
}
