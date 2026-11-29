import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeConfigService } from '../runtime-config';
import { SessionService } from '../session/session.service';
import {
  EVENT_SOURCE_FACTORY,
  EventSourceLike,
  STREAM_CLOCK,
  STREAM_TICKET_SOURCE,
  StreamService,
  TicketOutcome,
} from './stream.service';

class FakeSource implements EventSourceLike {
  closed = false;
  private listeners = new Map<string, ((e: { data?: string }) => void)[]>();
  constructor(
    public url: string,
    private log: string[],
    public id: number,
  ) {
    log.push(`open#${id}`);
  }
  addEventListener(type: string, l: (e: { data?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), l]);
  }
  close() {
    if (!this.closed) this.log.push(`close#${this.id}`);
    this.closed = true;
  }
  emit(type: string, data?: unknown) {
    if (this.closed) return;
    const d =
      data === undefined ? undefined : typeof data === 'string' ? data : JSON.stringify(data);
    (this.listeners.get(type) ?? []).forEach((l) => l({ data: d }));
  }
}

class FakeClock {
  t = 0;
  rnd = 1; // full delay by default: random() = 1
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  delays: number[] = [];
  now() {
    return this.t;
  }
  random() {
    return this.rnd;
  }
  setTimeout(fn: () => void, ms: number) {
    const id = this.next++;
    this.delays.push(ms);
    this.timers.push({ at: this.t + ms, fn, id });
    return () => {
      this.timers = this.timers.filter((x) => x.id !== id);
    };
  }
  get pending() {
    return this.timers.length;
  }
  advance(ms: number) {
    const target = this.t + ms;
    for (;;) {
      const due = this.timers.filter((x) => x.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((x) => x !== due);
      this.t = due.at;
      due.fn();
    }
    this.t = target;
  }
}

const ok = (ticket: string): TicketOutcome => ({ kind: 'ok', ticket });

describe('StreamService', () => {
  let clock: FakeClock;
  let sources: FakeSource[];
  let log: string[];
  let tickets: TicketOutcome[];
  let ticketCalls: number;
  let hangTicket: boolean;
  let lateAnswers: ((o: TicketOutcome) => void)[];
  let authenticated: ReturnType<typeof signal<boolean>>;
  let streamBaseUrl: string | null;
  let service: StreamService;
  const owner = { name: 'the test page' };

  const flush = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    TestBed.tick();
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  const current = () => sources[sources.length - 1];
  const open = async (symbols = ['BTCUSDT']) => {
    service.follow(owner, symbols);
    await flush();
    current().emit('open');
    await flush();
  };

  beforeEach(() => {
    clock = new FakeClock();
    sources = [];
    log = [];
    tickets = [];
    ticketCalls = 0;
    hangTicket = false;
    lateAnswers = [];
    authenticated = signal(true);
    streamBaseUrl = 'http://localhost:8090';
    let n = 0;
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionService, useValue: { isAuthenticated: authenticated } },
        {
          provide: RuntimeConfigService,
          useValue: { config: () => ({ streamBaseUrl }) },
        },
        { provide: STREAM_CLOCK, useValue: clock },
        {
          provide: EVENT_SOURCE_FACTORY,
          useValue: (url: string) => {
            const s = new FakeSource(url, log, ++n);
            sources.push(s);
            return s;
          },
        },
        {
          provide: STREAM_TICKET_SOURCE,
          useValue: async () => {
            ticketCalls++;
            if (hangTicket)
              return new Promise<TicketOutcome>((resolve) => lateAnswers.push(resolve));
            return tickets.shift() ?? ok(`tk_${String(ticketCalls).padStart(32, 'a')}`);
          },
        },
      ],
    });
    service = TestBed.inject(StreamService);
  });

  afterEach(() => {
    service.disconnect();
  });

  it('asks for a ticket first, then opens the stream with only the ticket and the symbols in the URL', async () => {
    service.follow(owner, ['BTCUSDT', 'ETHUSDT']);
    expect(service.state()).toBe('connecting');
    expect(sources).toHaveLength(0); // no ticket yet, so no stream yet
    await flush();
    expect(ticketCalls).toBe(1);
    const url = new URL(current().url);
    expect(url.origin).toBe('http://localhost:8090');
    expect(url.pathname).toBe('/stream');
    expect([...url.searchParams.keys()].sort()).toEqual(['symbols', 'ticket']);
    expect(url.searchParams.get('symbols')).toBe('BTCUSDT,ETHUSDT');
    expect(url.searchParams.get('ticket')).toMatch(/^tk_/);
    current().emit('open');
    expect(service.state()).toBe('open');
  });

  it('keeps prices as the decimal strings they came as, only for the symbols asked for', async () => {
    await open(['BTCUSDT']);
    current().emit('price', { symbol: 'BTCUSDT', price: '65432.10987654', tsUs: 5, seq: 9 });
    current().emit('price', { symbol: 'ETHUSDT', price: '1.00000000', tsUs: 5, seq: 1 });
    expect(service.prices()['BTCUSDT']).toEqual({ price: '65432.10987654', tsUs: 5, seq: 9 });
    expect(service.prices()['ETHUSDT']).toBeUndefined();
    expect(typeof service.prices()['BTCUSDT'].price).toBe('string');
  });

  it.each([
    ['a numeric price', { symbol: 'BTCUSDT', price: 1.5, tsUs: 1, seq: 1 }],
    ['a price with the wrong scale', { symbol: 'BTCUSDT', price: '1.5', tsUs: 1, seq: 1 }],
    ['a missing seq', { symbol: 'BTCUSDT', price: '1.00000000', tsUs: 1 }],
    ['not JSON', 'nope{'],
  ])('ignores an event with %s', async (_n, payload) => {
    await open();
    current().emit('price', payload);
    expect(service.prices()['BTCUSDT']).toBeUndefined();
  });

  it('closes the old stream before it opens the new one when the symbols change, and never has two open', async () => {
    await open(['BTCUSDT']);
    service.follow(owner, ['ETHUSDT']);
    expect(log).toEqual(['open#1', 'close#1']); // closed at once, before the new ticket even arrives
    service.follow(owner, ['SOLUSDT']); // another change while the ticket is on its way
    await flush();
    expect(sources.filter((s) => !s.closed)).toHaveLength(1);
    expect(new URL(current().url).searchParams.get('symbols')).toBe('SOLUSDT');
    expect(log.filter((l) => l.startsWith('open'))).toHaveLength(2); // the stale ticket answer made no stream
  });

  it('does nothing when the symbol list is the same', async () => {
    await open(['BTCUSDT', 'ETHUSDT']);
    service.follow(owner, ['ETHUSDT', 'BTCUSDT']);
    await flush();
    expect(ticketCalls).toBe(1);
    expect(sources).toHaveLength(1);
  });

  it('cuts more than 20 symbols to 20 and says so', async () => {
    const many = Array.from({ length: 25 }, (_, i) => `SYM${String(i).padStart(2, '0')}`);
    service.follow(owner, many);
    await flush();
    expect(new URL(current().url).searchParams.get('symbols')!.split(',')).toHaveLength(20);
    expect(service.lastError()).toMatch(/20/);
  });

  describe('reconnecting', () => {
    it('waits 1 s, 2 s, 4 s ... up to 30 s, with a fresh ticket each time', async () => {
      await open();
      const expected = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
      for (const delay of expected) {
        clock.delays = [];
        current().emit('error');
        expect(service.state()).toBe('reconnecting');
        expect(current().closed).toBe(true); // the service owns the retry: the browser's own is stopped
        expect(clock.delays).toEqual([delay]);
        clock.advance(delay);
        await flush();
      }
      const used = sources.map((s) => new URL(s.url).searchParams.get('ticket'));
      expect(new Set(used).size).toBe(used.length); // never the same ticket twice
    });

    it.each([0, 0.25, 0.5, 0.999, 1])(
      'jitter spreads the wait over half to all of it, following the dice (random=%s)',
      async (rnd) => {
        clock.rnd = rnd;
        await open();
        clock.delays = [];
        current().emit('error');
        const [d] = clock.delays;
        expect(d).toBeGreaterThanOrEqual(500);
        expect(d).toBeLessThanOrEqual(1000);
        expect(d).toBeCloseTo(500 + rnd * 500, 6); // a constant wait would put every client at the same instant
      },
    );

    it('starts again from 1 s once a stream has stayed open for 10 s, not before', async () => {
      await open();
      current().emit('error');
      clock.advance(1000);
      await flush();
      current().emit('open');
      current().emit('error'); // dropped at once: the counter keeps growing
      expect(clock.delays.at(-1)).toBe(2000);
      clock.advance(2000);
      await flush();
      current().emit('open');
      clock.advance(10_000); // open for 10 s
      clock.delays = [];
      current().emit('error');
      expect(clock.delays).toEqual([1000]);
    });

    it('a stream-error of session-expired reconnects at once (within 1 s)', async () => {
      clock.rnd = 1;
      await open();
      clock.delays = [];
      current().emit('stream-error', { code: 'session-expired', message: 'x' });
      expect(clock.delays[0]).toBeLessThanOrEqual(1000);
      clock.advance(1000);
      await flush();
      expect(sources).toHaveLength(2);
    });

    it('any other stream-error uses the normal backoff', async () => {
      await open();
      clock.delays = [];
      current().emit('stream-error', { code: 'slow-consumer', message: 'x' });
      expect(clock.delays).toEqual([1000]);
    });

    it('the watchdog reconnects after 45 s of silence; heartbeats and prices keep it quiet', async () => {
      await open();
      clock.advance(40_000);
      current().emit('heartbeat', { serverTime: 'x' });
      clock.advance(40_000);
      current().emit('price', { symbol: 'BTCUSDT', price: '1.00000000', tsUs: 1, seq: 1 });
      clock.advance(40_000);
      expect(service.state()).toBe('open');
      clock.advance(5_000);
      expect(service.state()).toBe('reconnecting');
      expect(current().closed).toBe(true);
    });

    it('says "resync" once per reconnect, not on the first open', async () => {
      const resyncs = vi.fn();
      service.resync.subscribe(resyncs);
      await open();
      expect(resyncs).not.toHaveBeenCalled();
      current().emit('error');
      clock.advance(1000);
      await flush();
      current().emit('open');
      expect(resyncs).toHaveBeenCalledTimes(1);
      current().emit('open'); // a second open event of the same source changes nothing
      expect(resyncs).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the ticket cannot be had', () => {
    it.each([
      ['401', { kind: 'unauthorized' } as TicketOutcome],
      ['400 or 403', { kind: 'rejected', status: 403, message: 'no' } as TicketOutcome],
    ])('%s is not retried: the state is failed', async (_n, outcome) => {
      tickets.push(outcome);
      service.follow(owner, ['BTCUSDT']);
      await flush();
      expect(service.state()).toBe('failed');
      expect(service.lastError()).toBeTruthy();
      expect(clock.pending).toBe(0);
      expect(sources).toHaveLength(0);
    });

    it('429 waits for Retry-After and then asks again', async () => {
      tickets.push({ kind: 'rate-limited', retryAfterSeconds: 7 });
      service.follow(owner, ['BTCUSDT']);
      await flush();
      expect(service.state()).toBe('reconnecting');
      expect(clock.delays.at(-1)).toBe(7000);
      clock.advance(6999);
      await flush();
      expect(ticketCalls).toBe(1);
      clock.advance(1);
      await flush();
      expect(ticketCalls).toBe(2);
      expect(sources).toHaveLength(1);
    });

    it('a server error or no answer uses the backoff', async () => {
      tickets.push({ kind: 'unavailable' });
      service.follow(owner, ['BTCUSDT']);
      await flush();
      expect(clock.delays.at(-1)).toBe(1000);
      clock.advance(1000);
      await flush();
      expect(sources).toHaveLength(1);
    });

    it('a ticket request that never answers is given up after 15 s and retried with the backoff', async () => {
      hangTicket = true;
      service.follow(owner, ['BTCUSDT']);
      await flush();
      expect(sources).toHaveLength(0);
      clock.advance(14_999);
      expect(service.state()).toBe('connecting');
      clock.advance(1);
      expect(service.state()).toBe('reconnecting');
      lateAnswers[0](ok('tk_' + 'c'.repeat(32))); // the answer of the given-up request comes after all
      await flush();
      expect(sources).toHaveLength(0); // it opens nothing: only the retry may
      hangTicket = false;
      clock.advance(1000);
      await flush();
      expect(sources).toHaveLength(1);
    });
  });

  describe('a connection that hangs', () => {
    it('a stream that neither opens nor fails is dropped after 15 s and retried', async () => {
      service.follow(owner, ['BTCUSDT']);
      await flush();
      expect(sources).toHaveLength(1);
      clock.advance(14_999);
      expect(current().closed).toBe(false);
      clock.advance(1);
      expect(current().closed).toBe(true);
      expect(service.state()).toBe('reconnecting');
      clock.advance(1000);
      await flush();
      expect(sources).toHaveLength(2);
    });

    it('opening in time cancels the connect timer', async () => {
      await open();
      clock.advance(20_000); // longer than the connect timer: still open (only the 45 s watchdog is armed now)
      expect(service.state()).toBe('open');
    });
  });

  it('a session that begins after the symbols were set, before the first look, starts the stream', async () => {
    TestBed.resetTestingModule();
    authenticated = signal(false);
    sources = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionService, useValue: { isAuthenticated: authenticated } },
        { provide: RuntimeConfigService, useValue: { config: () => ({ streamBaseUrl }) } },
        { provide: STREAM_CLOCK, useValue: clock },
        {
          provide: EVENT_SOURCE_FACTORY,
          useValue: (url: string) =>
            sources[sources.push(new FakeSource(url, log, sources.length + 1)) - 1],
        },
        { provide: STREAM_TICKET_SOURCE, useValue: async () => ok('tk_' + 'b'.repeat(32)) },
      ],
    });
    const fresh = TestBed.inject(StreamService);
    fresh.follow(owner, ['BTCUSDT']); // no session yet: idle
    expect(fresh.state()).toBe('idle');
    authenticated.set(true); // the restore finished before the effect's first run
    await flush();
    expect(sources).toHaveLength(1);
    fresh.disconnect();
  });

  it('keeps its error message when the same symbols are set again', async () => {
    tickets.push({ kind: 'unauthorized' });
    service.follow(owner, ['BTCUSDT']);
    await flush();
    const message = service.lastError();
    expect(message).toBeTruthy();
    service.follow(owner, ['BTCUSDT']);
    expect(service.lastError()).toBe(message);
  });

  it('does not say "resync" when the very first connect failed and then worked', async () => {
    const resyncs = vi.fn();
    service.resync.subscribe(resyncs);
    tickets.push({ kind: 'unavailable' });
    service.follow(owner, ['BTCUSDT']);
    await flush();
    clock.advance(1000);
    await flush();
    current().emit('open');
    expect(resyncs).not.toHaveBeenCalled();
  });

  it.each([
    ['an infinite seq', '{"symbol":"BTCUSDT","price":"1.00000000","tsUs":1,"seq":1e999}'],
    ['a fractional tsUs', '{"symbol":"BTCUSDT","price":"1.00000000","tsUs":1.5,"seq":1}'],
    [
      'a huge payload',
      '{"symbol":"BTCUSDT","price":"1.00000000","tsUs":1,"seq":1,"x":"' + 'a'.repeat(5000) + '"}',
    ],
  ])('ignores %s', async (_n, raw) => {
    await open();
    current().emit('price', raw);
    expect(service.prices()['BTCUSDT']).toBeUndefined();
  });

  it('is disabled, and never asks for a ticket, when the config has no stream URL', async () => {
    streamBaseUrl = null;
    service.follow(owner, ['BTCUSDT']);
    await flush();
    expect(service.state()).toBe('disabled');
    expect(ticketCalls).toBe(0);
  });

  it('does not connect before a session, connects when it starts and closes and clears when it ends', async () => {
    authenticated.set(false);
    service.follow(owner, ['BTCUSDT']);
    await flush();
    expect(ticketCalls).toBe(0);
    expect(service.state()).toBe('idle');
    authenticated.set(true);
    await flush();
    expect(ticketCalls).toBe(1);
    current().emit('open');
    current().emit('price', { symbol: 'BTCUSDT', price: '1.00000000', tsUs: 1, seq: 1 });
    authenticated.set(false); // sign-out
    await flush();
    expect(current().closed).toBe(true);
    expect(service.state()).toBe('idle');
    expect(service.prices()).toEqual({});
    expect(clock.pending).toBe(0);
  });

  it('leaves no timer behind when it is disconnected', async () => {
    await open();
    current().emit('error');
    expect(clock.pending).toBeGreaterThan(0);
    service.disconnect();
    expect(clock.pending).toBe(0);
    expect(service.state()).toBe('idle');
  });

  it('an empty symbol list closes the stream', async () => {
    await open();
    service.release(owner);
    expect(current().closed).toBe(true);
    expect(service.state()).toBe('idle');
    expect(clock.pending).toBe(0);
  });

  describe('several owners (E11.6)', () => {
    const other = { name: 'another page' };

    it('follows the union of what the owners ask for, in the order they asked', async () => {
      service.follow(owner, ['BTCUSDT']);
      service.follow(other, ['ETHUSDT', 'BTCUSDT']);
      await flush();
      expect(new URL(current().url).searchParams.get('symbols')).toBe('BTCUSDT,ETHUSDT');
    });

    it('releasing one owner keeps what the other follows, and the last release closes the stream', async () => {
      service.follow(owner, ['BTCUSDT']);
      service.follow(other, ['ETHUSDT']);
      await flush();
      current().emit('open');
      service.release(owner);
      await flush();
      expect(new URL(current().url).searchParams.get('symbols')).toBe('ETHUSDT');
      service.release(other);
      expect(current().closed).toBe(true);
      expect(service.state()).toBe('idle');
    });

    it('a page that is left cannot wipe what the next page follows (the release comes after the follow)', async () => {
      service.follow(owner, ['BTCUSDT']);
      await flush();
      service.follow(other, ['SOLUSDT']); // the next page is up
      service.release(owner); // the old page goes away afterwards
      await flush();
      expect(new URL(current().url).searchParams.get('symbols')).toBe('SOLUSDT');
      expect(current().closed).toBe(false);
    });

    it('asking again with the same symbols changes nothing, and the same owner replaces its own list', async () => {
      service.follow(owner, ['BTCUSDT', 'ETHUSDT']);
      await flush();
      service.follow(owner, ['BTCUSDT', 'ETHUSDT']);
      await flush();
      expect(sources).toHaveLength(1);
      service.follow(owner, ['SOLUSDT']);
      await flush();
      expect(new URL(current().url).searchParams.get('symbols')).toBe('SOLUSDT');
    });

    it('cuts the union to 20 symbols and says so', async () => {
      service.follow(
        owner,
        Array.from({ length: 15 }, (_, i) => `AAA${String(i).padStart(2, '0')}`),
      );
      service.follow(
        other,
        Array.from({ length: 15 }, (_, i) => `BBB${String(i).padStart(2, '0')}`),
      );
      await flush();
      expect(new URL(current().url).searchParams.get('symbols')!.split(',')).toHaveLength(20);
      expect(service.lastError()).toMatch(/20/);
    });
  });
});
