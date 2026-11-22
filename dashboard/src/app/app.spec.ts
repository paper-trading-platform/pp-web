import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { App } from './app';
import { routes } from './app.routes';
import { InstrumentSearchService } from './features/market/search/instrument-search.service';

describe('the shell', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter(routes),
        // the market page searches on open; this test is about the shell, so the search never answers
        {
          provide: InstrumentSearchService,
          useValue: { search: () => new Promise(() => undefined) },
        },
      ],
    }).compileComponents();
  });

  it('renders the header, the navigation and the outlet', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('header .brand')?.textContent).toContain('Paper trading');
    expect(el.querySelector('nav[aria-label="Main"] a')?.textContent).toContain('Market');
    expect(el.querySelector('main router-outlet')).not.toBeNull();
  });

  it('opens the market page for the root address', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/');
    expect(TestBed.inject(Router).url).toBe('/market');
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Market');
  });

  it('shows the not-found page for an unknown route, with a way back', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/no/such/page');
    const el = harness.routeNativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toBe('Page not found');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/market');
  });
});
