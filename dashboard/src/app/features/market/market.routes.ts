import { Routes } from '@angular/router';

// The market feature: the instrument search (E11.2) and the instrument page (a placeholder that E11.3 replaces with the chart).
export const MARKET_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./search/instrument-search').then((m) => m.InstrumentSearch),
  },
  {
    path: ':symbol',
    loadComponent: () => import('./instrument/instrument-page').then((m) => m.InstrumentPage),
  },
];
