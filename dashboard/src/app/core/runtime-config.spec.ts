import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { appConfig } from '../app.config';
import { loadRuntimeConfig, parseRuntimeConfig, RuntimeConfigService } from './runtime-config';

describe('parseRuntimeConfig: the stream URL must be an absolute http(s) origin', () => {
  it.each([
    ['http://localhost:8090', 'http://localhost:8090'],
    ['https://stream.example.test', 'https://stream.example.test'],
    ['http://localhost:8090/', 'http://localhost:8090'], // a trailing slash is not a path
  ])('accepts %s', (given, expected) => {
    expect(parseRuntimeConfig({ streamBaseUrl: given }).streamBaseUrl).toBe(expected);
  });

  it.each([
    ['missing', {}],
    ['not a string', { streamBaseUrl: 5 }],
    ['empty', { streamBaseUrl: '' }],
    ['relative (it would point at the dashboard itself)', { streamBaseUrl: '/stream' }],
    ['no scheme', { streamBaseUrl: 'localhost:8090' }],
    ['another scheme', { streamBaseUrl: 'javascript:alert(1)' }],
    ['ftp', { streamBaseUrl: 'ftp://localhost:8090' }],
    ['with credentials', { streamBaseUrl: 'http://user:pw@localhost:8090' }],
    ['with a path', { streamBaseUrl: 'http://localhost:8090/stream' }],
    ['with a query', { streamBaseUrl: 'http://localhost:8090?x=1' }],
    ['with a fragment', { streamBaseUrl: 'http://localhost:8090#x' }],
  ])('refuses %s: the stream is disabled', (_name, raw) => {
    expect(parseRuntimeConfig(raw).streamBaseUrl).toBeNull();
  });

  it('survives a body that is not an object', () => {
    expect(parseRuntimeConfig(null).streamBaseUrl).toBeNull();
    expect(parseRuntimeConfig('x').streamBaseUrl).toBeNull();
    expect(parseRuntimeConfig([]).streamBaseUrl).toBeNull();
  });
});

describe('loadRuntimeConfig', () => {
  it('asks for /config.json without caching and returns the parsed config', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ streamBaseUrl: 'http://localhost:8090' }), { status: 200 }),
      );
    const cfg = await loadRuntimeConfig(fetchFn as unknown as typeof fetch);
    expect(cfg.streamBaseUrl).toBe('http://localhost:8090');
    expect(fetchFn).toHaveBeenCalledWith(
      '/config.json',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it.each([
    ['a 404', () => Promise.resolve(new Response('nope', { status: 404 }))],
    ['a body that is not JSON', () => Promise.resolve(new Response('<html>', { status: 200 }))],
    ['a network failure', () => Promise.reject(new TypeError('network'))],
  ])('does not fail the app on %s: the stream is disabled', async (_n, answer) => {
    const cfg = await loadRuntimeConfig(
      vi.fn().mockImplementation(answer) as unknown as typeof fetch,
    );
    expect(cfg.streamBaseUrl).toBeNull();
  });
});

describe('the app waits for the config before it starts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('has the config in the service once the initializers are done', async () => {
    let release!: (r: Response) => void;
    const pending = new Promise<Response>((res) => (release = res));
    const fetchFn = vi.fn((url: string) =>
      url === '/config.json' ? pending : Promise.resolve(new Response('{}', { status: 401 })),
    );
    vi.stubGlobal('fetch', fetchFn);
    TestBed.configureTestingModule({
      providers: [...appConfig.providers, provideHttpClient(), provideHttpClientTesting()],
    });
    const status = TestBed.inject(ApplicationInitStatus);
    let done = false;
    void status.donePromise.then(() => (done = true));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toBe(false); // still waiting for config.json
    release(
      new Response(JSON.stringify({ streamBaseUrl: 'http://localhost:8090' }), { status: 200 }),
    );
    await status.donePromise;
    expect(TestBed.inject(RuntimeConfigService).config().streamBaseUrl).toBe(
      'http://localhost:8090',
    );
  });
});
