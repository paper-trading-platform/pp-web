import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { client } from './api/market-data/client.gen';
import { provideHeyApiClient } from './api/market-data/client/client.gen';
import { getLatestPrices, searchInstruments } from './api/market-data/sdk.gen';
import { appConfig } from './app.config';
import { MARKET_DATA_BASE_PATH } from './core/config';

describe('the generated market-data client', () => {
  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        ...appConfig.providers,
        provideHttpClient(),
        provideHttpClientTesting(),
        provideHeyApiClient(client),
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise; // the app initializer sets the base path
    // the app also tries to bring a session back at start: the silent refresh is answered "no session" here
    const http = TestBed.inject(HttpTestingController);
    await vi.waitFor(() => {
      const refresh = http.match('/api/auth/refresh');
      if (refresh.length === 0) throw new Error('waiting for the silent refresh');
      refresh.forEach((r) => r.flush({}, { status: 401, statusText: 'Unauthorized' }));
    });
  });

  it('builds /api/market-data/instruments?q=... from the contract', () => {
    expect(MARKET_DATA_BASE_PATH).toBe('/api/market-data');
    expect(client.buildUrl({ url: '/instruments', query: { q: 'btc', limit: 10 } })).toBe(
      '/api/market-data/instruments?q=btc&limit=10',
    );
    expect(
      client.buildUrl({
        url: '/instruments/{symbol}/bars',
        path: { symbol: 'BTCUSDT' },
        query: { interval: '1m' },
      }),
    ).toBe('/api/market-data/instruments/BTCUSDT/bars?interval=1m');
  });

  it('sends the request through Angular HttpClient to that URL', async () => {
    const http = TestBed.inject(HttpTestingController);
    const pending = searchInstruments({ query: { q: 'btc' }, throwOnError: true });
    const req = await vi.waitFor(() =>
      http.expectOne((r) => r.urlWithParams.startsWith('/api/market-data/instruments?q=btc')),
    );
    expect(req.request.method).toBe('GET');
    req.flush({ items: [], nextCursor: null });
    const { data } = await pending;
    expect(data).toEqual({ items: [], nextCursor: null });
    http.verify();
  });

  it('writes the symbols of the latest-prices call comma-separated, as the contract says', async () => {
    const http = TestBed.inject(HttpTestingController);
    const pending = getLatestPrices({
      query: { symbols: ['BTCUSDT', 'ETHUSDT'] },
      throwOnError: true,
    });
    const req = await vi.waitFor(() =>
      http.expectOne((r) => r.urlWithParams.startsWith('/api/market-data/prices/latest')),
    );
    expect(req.request.urlWithParams).toBe(
      '/api/market-data/prices/latest?symbols=BTCUSDT,ETHUSDT',
    );
    req.flush({ prices: [], unknown: [] });
    await pending;
    http.verify();
  });
});
