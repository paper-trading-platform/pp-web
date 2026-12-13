import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it } from 'vitest';
import { App } from '../../app';
import { routes } from '../../app.routes';
import { SessionService } from '../../core/session/session.service';
import { PortfolioService } from './portfolio.service';

/** A session the test sets: only what the guard and the header read. */
class FakeSession {
  readonly status = signal<'unknown' | 'anonymous' | 'authenticated'>('anonymous');
  readonly user = signal<{ email: string } | null>(null);
  isAuthenticated = () => this.status() === 'authenticated';
  ready = () => Promise.resolve();
  accessToken = () => null;
}

/** A portfolio service that never answers: these tests are about the route and the header. */
const never = () => new Promise<never>(() => undefined);
const silentPortfolio = { summary: never, positions: never, realized: never, history: never };

function setup(status: 'anonymous' | 'authenticated') {
  const session = new FakeSession();
  session.status.set(status);
  if (status === 'authenticated') session.user.set({ email: 'a@example.com' });
  TestBed.configureTestingModule({
    imports: [App],
    providers: [
      provideRouter(routes),
      { provide: SessionService, useValue: session },
      { provide: PortfolioService, useValue: silentPortfolio },
    ],
  });
  return session;
}

describe('the /portfolio route', () => {
  it('sends a signed-out visitor to the login page with the way back', async () => {
    setup('anonymous');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/portfolio');
    const router = TestBed.inject(Router);
    expect(router.url).toBe('/login?returnUrl=%2Fportfolio');
  });

  it('opens the page for a signed-in user', async () => {
    setup('authenticated');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/portfolio');
    expect(TestBed.inject(Router).url).toBe('/portfolio');
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Portfolio');
  });
});

describe('the header link', () => {
  const links = (el: HTMLElement) =>
    [...el.querySelectorAll('nav[aria-label="Main"] a')].map((a) => ({
      text: a.textContent?.trim(),
      href: a.getAttribute('href'),
    }));

  it('shows Portfolio, linking to /portfolio, for a signed-in user', async () => {
    setup('authenticated');
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(links(fixture.nativeElement)).toContainEqual({ text: 'Portfolio', href: '/portfolio' });
  });

  it('does not show it for a visitor', async () => {
    setup('anonymous');
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(links(fixture.nativeElement).map((l) => l.text)).not.toContain('Portfolio');
  });
});
