import { provideHttpClient, withFetch } from '@angular/common/http';
import {
  ApplicationConfig,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { client as marketDataClient } from './api/market-data/client.gen';
import { provideHeyApiClient } from './api/market-data/client/client.gen';
import { routes } from './app.routes';
import { MARKET_DATA_BASE_PATH } from './core/config';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    provideHttpClient(withFetch()),
    // The generated client defaults to the contract's gateway path; the dashboard always uses the same path (core/config.ts).
    provideAppInitializer(() => {
      marketDataClient.setConfig({ baseUrl: MARKET_DATA_BASE_PATH });
    }),
    provideHeyApiClient(marketDataClient),
  ],
};
