import { Routes } from '@angular/router';

// The market feature: the instrument search arrives with E11.2 and the instrument page with E11.3.
export const MARKET_ROUTES: Routes = [
  { path: '', loadComponent: () => import('./market-home').then((m) => m.MarketHome) },
];
