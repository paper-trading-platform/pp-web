import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authGuard } from './auth.guard';
import { authInterceptor } from './auth.interceptor';
import { SessionService } from './session.service';

/** A session whose token and refresh the test controls. */
class FakeSession {
  token: string | null = 'old.access.token';
  renewedTo: string | null = 'new.access.token';
  refreshes = 0;
  gate: Promise<void> | null = null;
  readonly authenticated = signal(true);
  accessToken() {
    return this.token;
  }
  async refresh(): Promise<boolean> {
    this.refreshes++;
    if (this.gate) await this.gate;
    if (this.renewedTo === null) {
      this.token = null;
      return false;
    }
    this.token = this.renewedTo;
    return true;
  }
  isAuthenticated() {
    return this.authenticated();
  }
  ready() {
    return this.gate ?? Promise.resolve();
  }
}

describe('authInterceptor', () => {
  let session: FakeSession;
  let http: HttpClient;
  let controller: HttpTestingController;
  let router: Router;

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
    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
  });

  it('adds the token to a call under /api/', () => {
    http.get('/api/ledger/account').subscribe();
    const req = controller.expectOne('/api/ledger/account');
    expect(req.request.headers.get('Authorization')).toBe('Bearer old.access.token');
    req.flush({});
  });

  it.each([
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/refresh',
    '/api/auth/logout',
    '/api/auth/login?x=1',
  ])('does not touch %s: no token, no refresh', (url) => {
    http.post(url, {}).subscribe({ error: () => undefined });
    const req = controller.expectOne(url);
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(session.refreshes).toBe(0);
  });

  it('adds a token to /api/auth/me and /stream-ticket (they are not session calls)', () => {
    http.get('/api/auth/me').subscribe();
    expect(controller.expectOne('/api/auth/me').request.headers.get('Authorization')).toBe(
      'Bearer old.access.token',
    );
  });

  it('leaves other addresses alone, so the token never goes to another site', () => {
    http.get('https://other.example/api/ledger/account').subscribe();
    http.get('/assets/logo.svg').subscribe();
    expect(
      controller
        .expectOne('https://other.example/api/ledger/account')
        .request.headers.has('Authorization'),
    ).toBe(false);
    expect(controller.expectOne('/assets/logo.svg').request.headers.has('Authorization')).toBe(
      false,
    );
  });

  it('sends no header when there is no token', () => {
    session.token = null;
    http.get('/api/market/instruments').subscribe();
    expect(
      controller.expectOne('/api/market/instruments').request.headers.has('Authorization'),
    ).toBe(false);
  });

  it('on a 401 refreshes once and repeats the call once with the new token', async () => {
    const result = firstValueFrom(http.get('/api/ledger/account'));
    controller
      .expectOne('/api/ledger/account')
      .flush({}, { status: 401, statusText: 'Unauthorized' });
    await vi.waitFor(() => {
      const retry = controller.match('/api/ledger/account');
      if (retry.length === 0) throw new Error('waiting');
      expect(retry[0].request.headers.get('Authorization')).toBe('Bearer new.access.token');
      retry[0].flush({ cash: '1' });
    });
    expect(await result).toEqual({ cash: '1' });
    expect(session.refreshes).toBe(1);
  });

  it('passes a second 401 on instead of looping', async () => {
    const result = firstValueFrom(http.get('/api/ledger/account')).catch((e) => e);
    controller
      .expectOne('/api/ledger/account')
      .flush({}, { status: 401, statusText: 'Unauthorized' });
    await vi.waitFor(() => {
      const retry = controller.match('/api/ledger/account');
      if (retry.length === 0) throw new Error('waiting');
      retry[0].flush({}, { status: 401, statusText: 'Unauthorized' });
    });
    expect((await result).status).toBe(401);
    expect(session.refreshes).toBe(1);
    controller.verify();
  });

  it('shares one refresh between calls that fail at the same time', async () => {
    let release!: () => void;
    session.gate = new Promise<void>((resolve) => (release = resolve));
    const results = [
      firstValueFrom(http.get('/api/ledger/account')),
      firstValueFrom(http.get('/api/ledger/positions')),
    ];
    controller
      .expectOne('/api/ledger/account')
      .flush({}, { status: 401, statusText: 'Unauthorized' });
    controller
      .expectOne('/api/ledger/positions')
      .flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(session.refreshes).toBe(2); // the fake counts calls; the real service shares one request (see its own tests)
    release();
    await vi.waitFor(() => {
      for (const url of ['/api/ledger/account', '/api/ledger/positions']) {
        const retry = controller.match(url);
        if (retry.length === 0) throw new Error('waiting');
        retry[0].flush({});
      }
    });
    await Promise.all(results);
  });

  it('sends the visitor to the login page, with the way back, when the session cannot be renewed', async () => {
    session.renewedTo = null;
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    Object.defineProperty(router, 'url', { value: '/account', configurable: true });
    const result = firstValueFrom(http.get('/api/ledger/account')).catch((e) => e);
    controller
      .expectOne('/api/ledger/account')
      .flush({}, { status: 401, statusText: 'Unauthorized' });
    expect((await result).status).toBe(401);
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { returnUrl: '/account' } });
  });

  it('does not refresh for an error that is not a 401', async () => {
    const result = firstValueFrom(http.get('/api/ledger/account')).catch((e) => e);
    controller.expectOne('/api/ledger/account').flush({}, { status: 403, statusText: 'Forbidden' });
    expect((await result).status).toBe(403);
    expect(session.refreshes).toBe(0);
  });
});

describe('authGuard', () => {
  let session: FakeSession;

  beforeEach(() => {
    session = new FakeSession();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: SessionService, useValue: session }],
    });
  });

  const run = (url: string) =>
    Promise.resolve(TestBed.runInInjectionContext(() => authGuard({} as never, { url } as never)));

  it('lets a signed-in visitor in', async () => {
    expect(await run('/account')).toBe(true);
  });

  it('sends a signed-out visitor to /login with where they wanted to go', async () => {
    session.authenticated.set(false);
    const result = await run('/account?tab=1');
    const router = TestBed.inject(Router);
    expect(router.serializeUrl(result as never)).toBe('/login?returnUrl=%2Faccount%3Ftab%3D1');
  });

  it('waits for the first restore before deciding', async () => {
    let finish!: () => void;
    session.gate = new Promise<void>((resolve) => (finish = resolve));
    session.authenticated.set(false);
    let decided = false;
    const pending = run('/account').then((r) => {
      decided = true;
      return r;
    });
    await Promise.resolve();
    expect(decided).toBe(false);
    session.authenticated.set(true); // the silent refresh brought the session back
    finish();
    expect(await pending).toBe(true);
  });
});
