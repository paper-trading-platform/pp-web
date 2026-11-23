import { Injectable, computed, signal } from '@angular/core';
import {
  getMe,
  login as apiLogin,
  logout as apiLogout,
  refresh as apiRefresh,
  register as apiRegister,
} from '../../api/auth/sdk.gen';
import type { Problem, TokenResponse } from '../../api/auth/types.gen';

export type SessionStatus = 'unknown' | 'anonymous' | 'authenticated';

/** Who is signed in. For display only: the server decides what a user may do. */
export interface SessionUser {
  userId: string;
  email: string | null;
  roles: string[];
  permissions: string[];
}

export type AuthFailure =
  | { kind: 'validation'; fields: Record<string, string[]>; message: string }
  | { kind: 'invalid-credentials'; message: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'rate-limited'; message: string; retryAfterSeconds: number | null }
  | { kind: 'unreachable'; message: string }
  | { kind: 'unknown'; message: string };

export type AuthResult = { ok: true } | ({ ok: false } & AuthFailure);

interface Result {
  data?: unknown;
  error?: unknown;
  response?: { status?: number; headers?: { get(name: string): string | null } };
}

const LOCK_NAME = 'pp-trade-refresh';
const RENEW_BEFORE_MS = 60_000;
const RETRY_AFTER_NETWORK_FAILURE_MS = 10_000;

/**
 * The session of this tab. The access token is a signal in memory and nowhere else: not in storage, not in a cookie, not in a URL. The
 * refresh cookie is HttpOnly, so the script never sees it either. A reload starts anonymous and `restore()` brings the session back with
 * one silent refresh. Refreshing is single-file: callers in this tab share one request, and tabs take a Web Lock in turn, because two
 * refreshes at once end the session on the server (docs/wp/E1.5.md).
 */
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly tokenSignal = signal<string | null>(null);
  private readonly statusSignal = signal<SessionStatus>('unknown');
  private readonly userSignal = signal<SessionUser | null>(null);
  private inflight: Promise<boolean> | null = null;
  private restoring: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  readonly status = this.statusSignal.asReadonly();
  readonly user = this.userSignal.asReadonly();
  readonly isAuthenticated = computed(() => this.statusSignal() === 'authenticated');

  /** The token for the interceptor. Not exposed as a signal, so no template can render it. */
  accessToken(): string | null {
    return this.tokenSignal();
  }

  /** Resolves after the first attempt to bring the session back (also when it failed). */
  ready(): Promise<void> {
    return this.restore();
  }

  /** Brings the session back after a reload with one silent refresh. Safe to call many times. */
  restore(): Promise<void> {
    this.restoring ??= (async () => {
      await this.refresh();
      if (this.statusSignal() === 'unknown') this.statusSignal.set('anonymous');
    })();
    return this.restoring;
  }

  async login(email: string, password: string): Promise<AuthResult> {
    const result = (await this.send(() => apiLogin({ body: { email, password } }))) as Result;
    const failure = this.failure(result, 'login');
    if (failure) return { ok: false, ...failure };
    await this.accept(result.data as TokenResponse, email);
    return { ok: true };
  }

  /** Registers, then signs in with the same credentials. */
  async register(email: string, password: string): Promise<AuthResult> {
    const result = (await this.send(() => apiRegister({ body: { email, password } }))) as Result;
    const failure = this.failure(result, 'register');
    if (failure) return { ok: false, ...failure };
    return this.login(email, password);
  }

  async logout(): Promise<void> {
    try {
      await apiLogout();
    } catch {
      // the server could not be told; the session is ended here all the same, and the cookie expires on its own
    }
    this.clear();
  }

  /**
   * Gets a new access token with the refresh cookie. One request at a time in this tab, one at a time across tabs where Web Locks exist.
   * Returns true when the session is signed in afterwards. A refusal (401) ends the session; a network failure keeps what there is.
   */
  refresh(): Promise<boolean> {
    this.inflight ??= this.refreshOnce().finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async refreshOnce(): Promise<boolean> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    return locks ? locks.request(LOCK_NAME, () => this.doRefresh()) : this.doRefresh();
  }

  private async doRefresh(): Promise<boolean> {
    const result = (await this.send(() => apiRefresh())) as Result;
    if (!result.error && result.data) {
      await this.accept(result.data as TokenResponse, this.userSignal()?.email ?? null);
      return true;
    }
    const status = result.response?.status ?? 0;
    if (status === 0 || status >= 500) {
      // the server cannot be reached or is failing: keep the session we have and try again soon
      if (this.tokenSignal() !== null) this.schedule(RETRY_AFTER_NETWORK_FAILURE_MS);
      return this.statusSignal() === 'authenticated';
    }
    this.clear(); // refused: there is no session
    return false;
  }

  private async accept(token: TokenResponse, email: string | null): Promise<void> {
    this.tokenSignal.set(token.accessToken);
    this.userSignal.set({
      userId: token.userId,
      email,
      roles: [...token.roles],
      permissions: [...token.permissions],
    });
    this.statusSignal.set('authenticated');
    this.schedule(Math.max(token.expiresIn * 1000 - RENEW_BEFORE_MS, 5_000));
    if (email === null) await this.loadEmail(token.accessToken);
  }

  // The refresh answer has no email; `/me` does. Best effort: a failure only means the header shows no address.
  private async loadEmail(token: string): Promise<void> {
    try {
      const me = (await this.send(() =>
        getMe({ headers: { Authorization: `Bearer ${token}` } }),
      )) as Result;
      const user = me.data as { email?: string } | undefined;
      const current = this.userSignal();
      if (user?.email && current) this.userSignal.set({ ...current, email: user.email });
    } catch {
      // ignored on purpose
    }
  }

  private schedule(delayMs: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), delayMs);
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.tokenSignal.set(null);
    this.userSignal.set(null);
    this.statusSignal.set('anonymous');
  }

  private async send(call: () => Promise<unknown>): Promise<Result> {
    try {
      return (await call()) as Result;
    } catch {
      return { error: new Error('unreachable'), response: { status: 0 } };
    }
  }

  /** Turns an answer into what the screen shows; null when it was a success. */
  private failure(result: Result, action: 'login' | 'register'): AuthFailure | null {
    if (!result.error && result.data) return null;
    const status = result.response?.status ?? 0;
    const problem = (result.error ?? {}) as Partial<Problem>;
    if (status === 0)
      return {
        kind: 'unreachable',
        message: 'The service cannot be reached. Check your connection and try again.',
      };
    if (status === 400 && problem.errors) {
      return {
        kind: 'validation',
        fields: problem.errors,
        message: 'Please check the highlighted fields.',
      };
    }
    if (status === 401)
      return { kind: 'invalid-credentials', message: 'The email or password is wrong.' };
    if (status === 409)
      return { kind: 'conflict', message: 'That email is already registered. Try signing in.' };
    if (status === 429) {
      const wait = Number(result.response?.headers?.get('Retry-After'));
      const seconds = Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : null;
      return {
        kind: 'rate-limited',
        retryAfterSeconds: seconds,
        message: seconds
          ? `Too many attempts. Try again in ${seconds} seconds.`
          : 'Too many attempts. Try again in a moment.',
      };
    }
    return {
      kind: 'unknown',
      message:
        action === 'login'
          ? 'Signing in did not work. Please try again.'
          : 'Registering did not work. Please try again.',
    };
  }
}
