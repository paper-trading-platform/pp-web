import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it } from 'vitest';
import { MARKET_ROUTES } from '../market.routes';

describe('the instrument page placeholder', () => {
  it('shows the symbol of the route, with a link back to the search', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'market', children: MARKET_ROUTES }])],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/market/BTCUSDT');
    const el = harness.routeNativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toBe('BTCUSDT');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/market');
  });
});
