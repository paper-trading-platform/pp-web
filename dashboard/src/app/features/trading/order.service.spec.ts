import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client as ledgerClient } from '../../api/ledger/client.gen';
import type { Order } from '../../api/ledger/types.gen';
import { LEDGER_BASE_PATH } from '../../core/config';
import { authInterceptor } from '../../core/session/auth.interceptor';
import { SessionService } from '../../core/session/session.service';
import { OrderService, UNCERTAIN_NOTICE, failureOf, newIdempotencyKey } from './order.service';

const filled: Order = {
  id: '6f1c0f3e-0000-4000-8000-000000000001',
  type: 'market',
  symbol: 'BTCUSDT',
  side: 'buy',
  quantity: '1.50000000',
  limitPrice: null,
  status: 'filled',
  reservedCash: null,
  reservedQuantity: null,
  fill: {
    id: '6f1c0f3e-0000-4000-8000-000000000002',
    price: '42000.12345678',
    quantity: '1.50000000',
    notional: '63000.185185',
    slippageBps: 5,
    filledAt: '2026-01-02T14:00:00Z',
  },
  rejectReason: null,
  orderVersion: 1,
  createdAt: '2026-01-02T14:00:00Z',
  updatedAt: '2026-01-02T14:00:00Z',
};

const request = {
  type: 'market',
  symbol: 'BTCUSDT',
  side: 'buy',
  quantity: '1.50000000',
} as const;

const problem = (code: string, status: number, extra: Record<string, unknown> = {}) => ({
  type: `urn:pptrade:problem:${code}`,
  title: `Title of ${code}`,
  status,
  ...extra,
});

/** A session whose refresh the test controls (the interceptor asks it after a 401). */
class FakeSession {
  token = 'old.token';
  refreshes = 0;
  accessToken() {
    return this.token;
  }
  async refresh() {
    this.refreshes++;
    this.token = 'new.token';
    return true;
  }
}

describe('OrderService.place', () => {
  let service: OrderService;
  let http: HttpTestingController;
  let session: FakeSession;

  beforeEach(() => {
    session = new FakeSession();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: SessionService, useValue: session },
      ],
    });
    // the same two settings app.config.ts gives the generated client
    ledgerClient.setConfig({ baseUrl: LEDGER_BASE_PATH, httpClient: TestBed.inject(HttpClient) });
    service = TestBed.inject(OrderService);
    http = TestBed.inject(HttpTestingController);
  });

  /** Sends the order and answers its one request. */
  async function place(answer: {
    body?: unknown;
    status?: number;
    headers?: Record<string, string>;
    network?: boolean;
  }) {
    const pending = service.place(request, 'key-1');
    const req = await nextRequest(http);
    if (answer.network) req.error(new ProgressEvent('error'));
    else
      req.flush(answer.body ?? null, {
        status: answer.status ?? 201,
        statusText: 'x',
        headers: answer.headers,
      });
    return { result: await pending, req };
  }

  it('posts to /api/ledger/orders with the Idempotency-Key header and the body as given', async () => {
    const { req } = await place({ body: filled });
    expect(req.request.method).toBe('POST');
    expect(req.request.url).toBe('/api/ledger/orders');
    expect(req.request.headers.get('Idempotency-Key')).toBe('key-1');
    expect(req.request.body).toEqual(request);
    expect(req.request.headers.get('Authorization')).toBe('Bearer old.token');
  });

  it('returns the order of a 201, not replayed', async () => {
    const { result } = await place({ body: filled, status: 201 });
    expect(result).toEqual({ ok: true, order: filled, replayed: false });
  });

  it('returns the order of a 200 with Idempotent-Replayed: true as a success, replayed', async () => {
    const { result } = await place({
      body: filled,
      status: 200,
      headers: { 'Idempotent-Replayed': 'true' },
    });
    expect(result).toEqual({ ok: true, order: filled, replayed: true });
  });

  it('keeps the same Idempotency-Key and body when the interceptor repeats the call after a 401', async () => {
    const pending = service.place(request, 'key-1');
    const first = await nextRequest(http);
    first.flush(problem('unauthorized', 401), { status: 401, statusText: 'Unauthorized' });
    const second = await nextRequest(http);
    expect(session.refreshes).toBe(1);
    expect(second.request.headers.get('Idempotency-Key')).toBe('key-1');
    expect(second.request.body).toEqual(request);
    expect(second.request.headers.get('Authorization')).toBe('Bearer new.token');
    second.flush(filled, { status: 201, statusText: 'Created' });
    expect(await pending).toEqual({ ok: true, order: filled, replayed: false });
  });

  describe('definite failures: the order was not placed', () => {
    it('400: the first message of the errors', async () => {
      const { result } = await place({
        status: 400,
        body: problem('validation', 400, {
          errors: { type: ['limit orders are not available yet'], quantity: ['bad'] },
        }),
      });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'definite', message: 'limit orders are not available yet' },
      });
    });

    it('400 without errors: a plain sentence, not the raw problem', async () => {
      const { result } = await place({ status: 400, body: problem('validation', 400) });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'definite', message: 'The order is not valid.' },
      });
    });

    it('401 after the interceptor refreshed once: the session ended', async () => {
      const pending = service.place(request, 'key-1');
      (await nextRequest(http)).flush(problem('unauthorized', 401), {
        status: 401,
        statusText: 'Unauthorized',
      });
      (await nextRequest(http)).flush(problem('unauthorized', 401), {
        status: 401,
        statusText: 'Unauthorized',
      });
      expect(await pending).toEqual({
        ok: false,
        failure: { kind: 'definite', message: 'Your session ended. Log in again.' },
      });
      expect(session.refreshes).toBe(1);
    });

    it('403: the account cannot place orders', async () => {
      const { result } = await place({ status: 403, body: problem('forbidden', 403) });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'definite', message: "Your account can't place orders right now." },
      });
    });

    it('429: says how many seconds to wait', async () => {
      const { result } = await place({
        status: 429,
        body: problem('rate-limited', 429),
        headers: { 'Retry-After': '7' },
      });
      expect(result).toEqual({
        ok: false,
        failure: {
          kind: 'definite',
          message: 'Too many orders. Try again in 7 seconds.',
          retryAfterSeconds: 7,
        },
      });
    });

    it('429 without Retry-After: no number is invented', async () => {
      const { result } = await place({ status: 429, body: problem('rate-limited', 429) });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'definite', message: 'Too many orders. Try again in a moment.' },
      });
    });

    it.each([
      ['insufficient-cash', 'Not enough cash for this order.'],
      ['insufficient-position', 'Not enough of this asset to sell that quantity.'],
      ['unknown-symbol', 'This symbol does not exist.'],
      ['instrument-disabled', 'Trading is switched off for this instrument.'],
      ['invalid-tick-size', "The limit price does not fit the instrument's price step."],
      ['no-price', 'There is no price for this symbol yet. Try again in a moment.'],
      [
        'idempotency-key-reused',
        'This order key was already used for a different order. Submit the order again.',
      ],
    ])('422 %s has its own sentence', async (code, sentence) => {
      const { result } = await place({ status: 422, body: problem(code, 422) });
      expect(result).toEqual({ ok: false, failure: { kind: 'definite', message: sentence } });
    });

    it('422 uses the detail of the problem when there is one (it carries the amounts)', async () => {
      const { result } = await place({
        status: 422,
        body: problem('insufficient-cash', 422, {
          detail: 'The order needs 63000.185185 USD; 1000.000000 USD are free.',
        }),
      });
      expect(result).toEqual({
        ok: false,
        failure: {
          kind: 'definite',
          message: 'The order needs 63000.185185 USD; 1000.000000 USD are free.',
        },
      });
    });

    it('422 of a type the UI does not know: its title', async () => {
      const { result } = await place({ status: 422, body: problem('something-new', 422) });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'definite', message: 'Title of something-new' },
      });
    });
  });

  describe('busy: the same key is still being processed', () => {
    it('409 is busy, with the Retry-After seconds', async () => {
      const { result } = await place({
        status: 409,
        body: problem('idempotency-in-flight', 409),
        headers: { 'Retry-After': '2' },
      });
      expect(result).toEqual({
        ok: false,
        failure: {
          kind: 'busy',
          message: 'Your order is still being processed.',
          retryAfterSeconds: 2,
        },
      });
    });

    it('409 without Retry-After has no seconds (the caller picks 1)', async () => {
      const { result } = await place({
        status: 409,
        body: problem('idempotency-in-flight', 409),
      });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'busy', message: 'Your order is still being processed.' },
      });
    });
  });

  describe('uncertain failures: the order may have been placed', () => {
    it.each([500, 502, 503, 504])('%i is uncertain, and no raw body is shown', async (status) => {
      const { result } = await place({
        status,
        body: { stack: 'Error at /srv/ledger/orders.go:42', token: 'secret.jwt.value' },
      });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE },
      });
      expect(JSON.stringify(result)).not.toContain('secret.jwt.value');
      expect(JSON.stringify(result)).not.toContain('orders.go');
    });

    it('a network error is uncertain', async () => {
      const { result } = await place({ network: true });
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE },
      });
    });

    it('the notice says to check the orders first', () => {
      expect(UNCERTAIN_NOTICE).toBe(
        'Your last order may have been placed. Check your orders before placing it again.',
      );
    });

    it('a 2xx without an order in the body is uncertain too (the answer cannot be read)', async () => {
      const { result } = await place({ status: 201, body: null });
      expect(result).toMatchObject({ ok: false, failure: { kind: 'uncertain' } });
    });

    it('a 201 whose body is not JSON is uncertain: the ledger may have committed it (review finding)', async () => {
      const pending = service.place(request, 'key-1');
      const req = await nextRequest(http);
      req.flush('<html>proxy page</html>', { status: 201, statusText: 'Created' });
      expect(await pending).toEqual({
        ok: false,
        failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE },
      });
    });

    it.each([200, 201, 204, 302, 304, 100])(
      'failureOf(%i) is uncertain: only a 4xx says the order was not placed',
      (status) => {
        expect(failureOf(status, { error: {}, text: '<html>' }, null)).toEqual({
          kind: 'uncertain',
          message: UNCERTAIN_NOTICE,
        });
      },
    );

    it('no answer within the timeout is uncertain, and the late answer changes nothing', async () => {
      vi.useFakeTimers();
      try {
        service.timeoutMs = 30_000;
        const pending = service.place(request, 'key-1');
        const req = await nextRequest(http);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(await pending).toEqual({
          ok: false,
          failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE },
        });
        req.flush(filled, { status: 201, statusText: 'Created' });
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('newIdempotencyKey', () => {
  it('makes a new UUID every time', () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});

/** The request of the call under test; the call starts after a promise tick (the client awaits before sending). */
function nextRequest(http: HttpTestingController) {
  return vi.waitFor(() => http.expectOne('/api/ledger/orders'));
}
