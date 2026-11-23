import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client as authClient } from '../../../api/auth/client.gen';
import { provideHeyApiClient } from '../../../api/auth/client/client.gen';
import { SessionService } from '../../../core/session/session.service';
import { Account } from './account';

describe('Account', () => {
  const session = { logout: vi.fn(async () => undefined) };
  let http: HttpTestingController;

  beforeEach(() => {
    session.logout.mockClear();
    authClient.setConfig({ baseUrl: '/api/auth' });
    TestBed.configureTestingModule({
      imports: [Account],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideHeyApiClient(authClient),
        { provide: SessionService, useValue: session },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  async function created() {
    const fixture = TestBed.createComponent(Account);
    fixture.detectChanges();
    const request = await vi.waitFor(() => {
      const found = http.match('/api/auth/me');
      if (found.length === 0) throw new Error('waiting');
      return found[0];
    });
    return { fixture, el: fixture.nativeElement as HTMLElement, request };
  }

  const settle = async (fixture: { whenStable(): Promise<unknown>; detectChanges(): void }) => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  it('shows loading first, then the user', async () => {
    const { fixture, el, request } = await created();
    expect(el.textContent).toContain('Loading');
    request.flush({
      userId: 'x',
      email: 'me@example.test',
      roles: ['trader'],
      permissions: ['orders:write'],
    });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('me@example.test');
    });
    expect(el.textContent).toContain('trader');
    expect(el.textContent).toContain('orders:write');
    expect(el.textContent).not.toContain('Loading');
  });

  it('shows an error with a way to try again when the account cannot be loaded', async () => {
    const { fixture, el, request } = await created();
    request.flush({ title: 'x' }, { status: 500, statusText: 'Server Error' });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[role="alert"]')).toBeTruthy();
    });
    expect(el.textContent).toContain('could not be loaded');
    el.querySelector<HTMLButtonElement>('button')!.click();
    const again = await vi.waitFor(() => {
      const found = http.match('/api/auth/me');
      if (found.length === 0) throw new Error('waiting');
      return found[0];
    });
    again.flush({ userId: 'x', email: 'me@example.test', roles: [], permissions: [] });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('me@example.test');
    });
    expect(el.textContent).toContain('none'); // no roles and no permissions are said so
  });

  it('says so when the service cannot be reached', async () => {
    const { fixture, el, request } = await created();
    request.error(new ProgressEvent('error'));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[role="alert"]')).toBeTruthy();
    });
  });

  it('signs out and goes to the login page', async () => {
    const { fixture, el, request } = await created();
    request.flush({ userId: 'x', email: 'me@example.test', roles: [], permissions: [] });
    await settle(fixture);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    el.querySelectorAll<HTMLButtonElement>('button').forEach(
      (b) => b.textContent?.includes('Sign out') && b.click(),
    );
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(['/login']));
    expect(session.logout).toHaveBeenCalledTimes(1);
  });
});
