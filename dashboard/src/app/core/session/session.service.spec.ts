import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client as authClient } from '../../api/auth/client.gen';
import { provideHeyApiClient } from '../../api/auth/client/client.gen';
import { authInterceptor } from './auth.interceptor';
import { SessionService } from './session.service';

const TOKEN = 'header.payload.signature-of-the-access-token';

function tokenBody(overrides: Record<string, unknown> = {}) {
  return {
    accessToken: TOKEN,
    tokenType: 'Bearer',
    expiresIn: 900,
    userId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    roles: ['trader'],
    permissions: ['orders:write'],
    ...overrides,
  };
}

describe('SessionService', () => {
  let http: HttpTestingController;
  let session: SessionService;

  beforeEach(() => {
    authClient.setConfig({ baseUrl: '/api/auth' });
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideHeyApiClient(authClient),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    session = TestBed.inject(SessionService);
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, 'locks');
  });

  /** The generated client builds its request after a few microtasks: wait until the call reaches the HTTP layer. */
  async function request(url: string, method = 'POST'): Promise<TestRequest> {
    let found: TestRequest | undefined;
    await vi.waitFor(() => {
      const matches = http.match((r) => r.url === url && r.method === method);
      if (matches.length === 0) throw new Error('no request to ' + url + ' yet');
      found = matches[0];
    });
    return found!;
  }

  async function signIn(): Promise<void> {
    const login = session.login('me@example.test', 'a-long-password');
    (await request('/api/auth/login')).flush(tokenBody());
    expect((await login).ok).toBe(true);
  }

  describe('login', () => {
    it('signs in and keeps the roles and permissions for display', async () => {
      expect(session.status()).toBe('unknown');
      await signIn();
      expect(session.status()).toBe('authenticated');
      expect(session.isAuthenticated()).toBe(true);
      expect(session.user()).toEqual({
        userId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        email: 'me@example.test',
        roles: ['trader'],
        permissions: ['orders:write'],
      });
      expect(session.accessToken()).toBe(TOKEN);
    });

    it('sends the credentials in the body and nothing in the URL', async () => {
      const login = session.login('me@example.test', 'a-long-password');
      const req = await request('/api/auth/login');
      expect(req.request.body).toEqual({ email: 'me@example.test', password: 'a-long-password' });
      expect(req.request.url).not.toContain('password');
      req.flush(tokenBody());
      await login;
    });

    it('answers one sentence for a wrong password and an unknown email (the server answers one 401)', async () => {
      const first = session.login('a@example.test', 'wrong-password-1');
      (await request('/api/auth/login')).flush(
        {
          type: 'urn:pptrade:problem:invalid-credentials',
          title: 'The email or password is wrong',
          status: 401,
        },
        { status: 401, statusText: 'Unauthorized' },
      );
      const second = session.login('nobody@example.test', 'wrong-password-2');
      (await request('/api/auth/login')).flush(
        {
          type: 'urn:pptrade:problem:invalid-credentials',
          title: 'The email or password is wrong',
          status: 401,
        },
        { status: 401, statusText: 'Unauthorized' },
      );
      const [a, b] = [await first, await second];
      expect(a).toMatchObject({ ok: false, kind: 'invalid-credentials' });
      expect(a).toEqual(b);
      expect(session.status()).not.toBe('authenticated');
      expect(session.accessToken()).toBeNull();
    });

    it('shows the wait of a 429', async () => {
      const login = session.login('me@example.test', 'a-long-password');
      (await request('/api/auth/login')).flush(
        { type: 'urn:pptrade:problem:too-many-requests', title: 'Too many requests', status: 429 },
        { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '17' } },
      );
      expect(await login).toMatchObject({ ok: false, kind: 'rate-limited', retryAfterSeconds: 17 });
      expect(((await login) as { message: string }).message).toContain('17 seconds');
    });

    it('says the service cannot be reached when there is no connection', async () => {
      const login = session.login('me@example.test', 'a-long-password');
      (await request('/api/auth/login')).error(new ProgressEvent('error'));
      expect(await login).toMatchObject({ ok: false, kind: 'unreachable' });
    });

    it('does not show a server error text for a 500', async () => {
      const login = session.login('me@example.test', 'a-long-password');
      (await request('/api/auth/login')).flush(
        { type: 'urn:pptrade:problem:internal', title: 'secret internal detail', status: 500 },
        { status: 500, statusText: 'Server Error' },
      );
      const result = await login;
      expect(result).toMatchObject({ ok: false, kind: 'unknown' });
      expect((result as { message: string }).message).not.toContain('secret');
    });
  });

  describe('register', () => {
    it('registers, then signs in with the same credentials', async () => {
      const result = session.register('new@example.test', 'a-long-password');
      const register = await request('/api/auth/register');
      expect(register.request.body).toEqual({
        email: 'new@example.test',
        password: 'a-long-password',
      });
      register.flush(
        { userId: 'x', email: 'new@example.test', roles: ['trader'], permissions: [] },
        { status: 201, statusText: 'Created' },
      );
      const login = await request('/api/auth/login');
      expect(login.request.body).toEqual({
        email: 'new@example.test',
        password: 'a-long-password',
      });
      login.flush(tokenBody());
      expect((await result).ok).toBe(true);
      expect(session.isAuthenticated()).toBe(true);
    });

    it('returns the field errors of a 400', async () => {
      const result = session.register('bad', 'short');
      (await request('/api/auth/register')).flush(
        {
          type: 'urn:pptrade:problem:validation',
          title: 'The request is not valid',
          status: 400,
          errors: {
            email: ['must be an email address'],
            password: ['must have at least 10 characters'],
          },
        },
        { status: 400, statusText: 'Bad Request' },
      );
      expect(await result).toMatchObject({
        ok: false,
        kind: 'validation',
        fields: {
          email: ['must be an email address'],
          password: ['must have at least 10 characters'],
        },
      });
    });

    it('says the email is taken for a 409 and never signs in', async () => {
      const result = session.register('taken@example.test', 'a-long-password');
      (await request('/api/auth/register')).flush(
        { type: 'urn:pptrade:problem:email-taken', title: 'Email already registered', status: 409 },
        { status: 409, statusText: 'Conflict' },
      );
      expect(await result).toMatchObject({ ok: false, kind: 'conflict' });
      expect(http.match('/api/auth/login')).toHaveLength(0);
    });
  });

  describe('restore (silent refresh at start)', () => {
    it('signs in again with the cookie and then loads the email from /me', async () => {
      const ready = session.ready();
      (await request('/api/auth/refresh')).flush(tokenBody());
      const me = await request('/api/auth/me', 'GET');
      expect(me.request.headers.get('Authorization')).toBe('Bearer ' + TOKEN);
      me.flush({
        userId: 'x',
        email: 'me@example.test',
        roles: ['trader'],
        permissions: ['orders:write'],
      });
      await ready;
      await vi.waitFor(() => expect(session.user()?.email).toBe('me@example.test'));
      expect(session.status()).toBe('authenticated');
    });

    it('stays signed out when the cookie is refused, and ready() still resolves', async () => {
      const ready = session.ready();
      (await request('/api/auth/refresh')).flush(
        {
          type: 'urn:pptrade:problem:refresh-invalid',
          title: 'The session has ended',
          status: 401,
        },
        { status: 401, statusText: 'Unauthorized' },
      );
      await expect(ready).resolves.toBeUndefined();
      expect(session.status()).toBe('anonymous');
      expect(session.accessToken()).toBeNull();
    });

    it('stays signed out and does not throw when the server cannot be reached', async () => {
      const ready = session.ready();
      (await request('/api/auth/refresh')).error(new ProgressEvent('error'));
      await expect(ready).resolves.toBeUndefined();
      expect(session.status()).toBe('anonymous');
    });

    it('asks only once however often it is called', async () => {
      const calls = [session.restore(), session.restore(), session.ready()];
      (await request('/api/auth/refresh')).flush(
        { type: 'x', title: 'x', status: 401 },
        { status: 401, statusText: 'Unauthorized' },
      );
      await Promise.all(calls);
      expect(http.match('/api/auth/refresh')).toHaveLength(0);
    });
  });

  describe('refresh', () => {
    it('makes one request however many callers ask at the same time', async () => {
      await signIn();
      const callers = Array.from({ length: 6 }, () => session.refresh());
      const requests = await vi.waitFor(() => {
        const found = http.match('/api/auth/refresh');
        if (found.length === 0) throw new Error('waiting');
        return found;
      });
      expect(requests).toHaveLength(1); // the other five share it
      requests[0].flush(tokenBody({ accessToken: 'second.token.value' }));
      expect(await Promise.all(callers)).toEqual([true, true, true, true, true, true]);
      expect(session.accessToken()).toBe('second.token.value');
      expect(http.match('/api/auth/refresh')).toHaveLength(0);
    });

    it('takes the Web Lock around the request where the browser has one (two tabs refresh in turn)', async () => {
      const request_ = vi.fn((_name: string, callback: () => Promise<boolean>) => callback());
      Object.defineProperty(navigator, 'locks', {
        value: { request: request_ },
        configurable: true,
      });
      await signIn();
      const refresh = session.refresh();
      (await request('/api/auth/refresh')).flush(tokenBody());
      expect(await refresh).toBe(true);
      expect(request_).toHaveBeenCalledTimes(1);
      expect(request_.mock.calls[0][0]).toBe('pp-trade-refresh');
    });

    it('ends the session when the refresh is refused', async () => {
      await signIn();
      const refresh = session.refresh();
      (await request('/api/auth/refresh')).flush(
        { type: 'x', title: 'The session has ended', status: 401 },
        { status: 401, statusText: 'Unauthorized' },
      );
      expect(await refresh).toBe(false);
      expect(session.status()).toBe('anonymous');
      expect(session.accessToken()).toBeNull();
      expect(session.user()).toBeNull();
    });

    it('keeps the session when the server cannot be reached and tries again after 10 seconds', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await signIn();
      const refresh = session.refresh();
      (await request('/api/auth/refresh')).error(new ProgressEvent('error'));
      expect(await refresh).toBe(true);
      expect(session.isAuthenticated()).toBe(true);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(http.match('/api/auth/refresh')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1_500);
      expect((await request('/api/auth/refresh')).request.method).toBe('POST');
    });

    it('refreshes by itself about 60 seconds before the token runs out', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await signIn(); // expires in 900 s
      await vi.advanceTimersByTimeAsync(838_000);
      expect(http.match('/api/auth/refresh')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(2_500); // 840 s: 60 s before the end
      const req = await request('/api/auth/refresh');
      req.flush(tokenBody({ accessToken: 'renewed.token.value' }));
      await vi.waitFor(() => expect(session.accessToken()).toBe('renewed.token.value'));
    });
  });

  describe('logout', () => {
    it('tells the server, then forgets everything', async () => {
      await signIn();
      const done = session.logout();
      (await request('/api/auth/logout')).flush(null, { status: 204, statusText: 'No Content' });
      await done;
      expect(session.status()).toBe('anonymous');
      expect(session.accessToken()).toBeNull();
      expect(session.user()).toBeNull();
    });

    it('ends the session here even when the server cannot be told', async () => {
      await signIn();
      const done = session.logout();
      (await request('/api/auth/logout')).error(new ProgressEvent('error'));
      await done;
      expect(session.isAuthenticated()).toBe(false);
      expect(session.accessToken()).toBeNull();
    });
  });

  describe('where the token is kept', () => {
    it('is in memory only: not in storage, not in a cookie, not in a URL', async () => {
      await signIn();
      const refresh = session.refresh();
      (await request('/api/auth/refresh')).flush(tokenBody({ accessToken: 'fresh.token.value' }));
      await refresh;
      for (const token of [TOKEN, 'fresh.token.value']) {
        expect(JSON.stringify({ ...localStorage })).not.toContain(token);
        expect(JSON.stringify({ ...sessionStorage })).not.toContain(token);
        expect(document.cookie).not.toContain(token);
        expect(window.location.href).not.toContain(token);
      }
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });
  });
});
