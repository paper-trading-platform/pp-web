import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client as ledgerClient } from '../../api/ledger/client.gen';
import type { Account, HistoryPage, PositionList, RealizedPnl } from '../../api/ledger/types.gen';
import { LEDGER_BASE_PATH } from '../../core/config';
import {
  GENERIC_FAILURE,
  PortfolioService,
  SESSION_ENDED,
  failureMessage,
  signOf,
} from './portfolio.service';

const account: Account = {
  accountId: '6f1c0f3e-0000-4000-8000-000000000001',
  currency: 'USD',
  cash: '34522.087641',
  reservedCash: '0.000000',
  positionsValue: '65477.91235929',
  equity: '100000.000000',
  asOf: '2026-01-02T14:00:00Z',
};

const positions: PositionList = {
  items: [
    {
      symbol: 'BTCUSDT',
      quantity: '1.50000000',
      reservedQuantity: '0.00000000',
      availableQuantity: '1.50000000',
      averageCost: '42000.12345678',
      marketPrice: null,
      marketValue: null,
      unrealizedPnl: null,
    },
  ],
  asOf: '2026-01-02T14:00:00Z',
};

const realized: RealizedPnl = {
  total: '-5.654628',
  items: [{ symbol: 'ETHUSDT', realized: '-5.654628' }],
};

const page: HistoryPage = { items: [], nextCursor: 'abc+/=d==' };

const problem = (status: number, title?: string) => ({
  type: 'urn:pptrade:problem:x',
  ...(title === undefined ? {} : { title }),
  status,
});

describe('PortfolioService', () => {
  let service: PortfolioService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    // the same two settings app.config.ts gives the generated client
    ledgerClient.setConfig({ baseUrl: LEDGER_BASE_PATH, httpClient: TestBed.inject(HttpClient) });
    service = TestBed.inject(PortfolioService);
    http = TestBed.inject(HttpTestingController);
  });

  /** The one request of the call under test (the client sends after a promise tick). */
  const next = (path: string) =>
    vi.waitFor(() => http.expectOne((r) => r.url.split('?')[0] === `/api/ledger${path}`));

  describe('reads', () => {
    it('summary() GETs /account and returns the body exactly as sent', async () => {
      const call = service.summary();
      const req = await next('/account');
      expect(req.request.method).toBe('GET');
      req.flush(account);
      expect(await call).toEqual(account);
    });

    it('positions() GETs /positions and keeps null price fields null', async () => {
      const call = service.positions();
      const req = await next('/positions');
      expect(req.request.method).toBe('GET');
      req.flush(positions);
      const got = await call;
      expect(got).toEqual(positions);
      expect(got.items[0].marketPrice).toBeNull();
    });

    it('realized() GETs /pnl/realized and returns the strings as sent', async () => {
      const call = service.realized();
      const req = await next('/pnl/realized');
      expect(req.request.method).toBe('GET');
      req.flush(realized);
      expect((await call).total).toBe('-5.654628');
    });

    it('history() asks for 50 and sends no cursor for the first page', async () => {
      const call = service.history();
      const req = await next('/history');
      const url = new URL(req.request.urlWithParams, 'http://x');
      expect(url.searchParams.get('limit')).toBe('50');
      expect(url.searchParams.has('cursor')).toBe(false);
      req.flush(page);
      expect(await call).toEqual(page);
    });

    it('history(cursor) sends the cursor exactly as received', async () => {
      const call = service.history('abc+/=d==');
      const req = await next('/history');
      const url = new URL(req.request.urlWithParams, 'http://x');
      expect(url.searchParams.get('cursor')).toBe('abc+/=d==');
      expect(url.searchParams.get('limit')).toBe('50');
      req.flush(page);
      await call;
    });
  });

  describe('failures reject with a sentence ready to show', () => {
    const cases: [string, () => Promise<unknown>, string][] = [
      ['summary', () => service.summary(), '/account'],
      ['positions', () => service.positions(), '/positions'],
      ['realized', () => service.realized(), '/pnl/realized'],
      ['history', () => service.history(), '/history'],
    ];

    for (const [name, call, path] of cases) {
      it(`${name}: a 401 is "Your session ended. Log in again."`, async () => {
        const pending = call().then(
          () => null,
          (e: Error) => e,
        );
        (await next(path)).flush(problem(401, 'Unauthorized'), {
          status: 401,
          statusText: 'Unauthorized',
        });
        const error = await pending;
        expect(error).toBeInstanceOf(Error);
        expect(error?.message).toBe(SESSION_ENDED);
      });

      it(`${name}: a 500 is the generic sentence, not the server's text`, async () => {
        const pending = call().then(
          () => null,
          (e: Error) => e,
        );
        (await next(path)).flush(problem(500, 'boom: stack trace at line 1'), {
          status: 500,
          statusText: 'Server Error',
        });
        expect((await pending)?.message).toBe(GENERIC_FAILURE);
      });

      it(`${name}: no answer is the generic sentence`, async () => {
        const pending = call().then(
          () => null,
          (e: Error) => e,
        );
        (await next(path)).error(new ProgressEvent('error'));
        expect((await pending)?.message).toBe(GENERIC_FAILURE);
      });

      it(`${name}: a 200 without a readable body is the generic sentence`, async () => {
        const pending = call().then(
          () => null,
          (e: Error) => e,
        );
        (await next(path)).flush(null, { status: 200, statusText: 'OK' });
        expect((await pending)?.message).toBe(GENERIC_FAILURE);
      });
    }

    it("a 400 shows the problem's title", async () => {
      const pending = service.history('bad').then(
        () => null,
        (e: Error) => e,
      );
      (await next('/history')).flush(problem(400, 'The cursor is not valid'), {
        status: 400,
        statusText: 'Bad Request',
      });
      expect((await pending)?.message).toBe('The cursor is not valid');
    });
  });
});

describe('failureMessage', () => {
  it('uses the title of a 4xx problem, and the generic sentence without one', () => {
    expect(failureMessage(400, { title: 'Bad cursor' })).toBe('Bad cursor');
    expect(failureMessage(400, { title: '  ' })).toBe(GENERIC_FAILURE);
    expect(failureMessage(404, 'plain text body')).toBe(GENERIC_FAILURE);
    expect(failureMessage(undefined, undefined)).toBe(GENERIC_FAILURE);
    expect(failureMessage(503, { title: 'Down' })).toBe(GENERIC_FAILURE);
    expect(failureMessage(401, { title: 'Nope' })).toBe(SESSION_ENDED);
  });
});

describe('signOf (D3: decided by the string)', () => {
  it.each([
    ['-1.000000', 'negative'],
    ['-5.654628', 'negative'],
    ['0.000000', 'zero'],
    ['-0.000000', 'zero'],
    ['0', 'zero'],
    ['12.5', 'positive'],
    ['65477.91235929', 'positive'],
    ['0.000001', 'positive'],
    ['-0.000001', 'negative'],
    ['-9999999999999.999999', 'negative'],
    ['10.000000', 'positive'],
  ] as const)('%s is %s', (value, sign) => {
    expect(signOf(value)).toBe(sign);
  });

  it('never parses the string as a number', () => {
    const spy = vi.spyOn(globalThis as unknown as { Number: NumberConstructor }, 'Number');
    try {
      for (const v of ['-1.000000', '0.000000', '-0.000000', '12.5']) signOf(v);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('signOf never reads a money string as a number (review finding)', () => {
  it('works on a string whose numeric conversion throws: no <, +, Math.sign or Number on it', () => {
    const poisoned = (text: string) =>
      Object.assign(new String(text), {
        valueOf(): never {
          throw new Error('read as a number');
        },
      }) as unknown as string;
    expect(signOf(poisoned('-1.000000'))).toBe('negative');
    expect(signOf(poisoned('-0.000000'))).toBe('zero');
    expect(signOf(poisoned('12.5'))).toBe('positive');
  });
});
