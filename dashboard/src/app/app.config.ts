import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { client as authClient } from './api/auth/client.gen';
import { provideHeyApiClient as provideAuthHeyApiClient } from './api/auth/client/client.gen';
import { client as ledgerClient } from './api/ledger/client.gen';
import { provideHeyApiClient as provideLedgerHeyApiClient } from './api/ledger/client/client.gen';
import { client as marketDataClient } from './api/market-data/client.gen';
import { provideHeyApiClient } from './api/market-data/client/client.gen';
import { routes } from './app.routes';
import { AUTH_BASE_PATH, LEDGER_BASE_PATH, MARKET_DATA_BASE_PATH } from './core/config';
import { authInterceptor } from './core/session/auth.interceptor';
import { RuntimeConfigService } from './core/runtime-config';
import { SessionService } from './core/session/session.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    provideHttpClient(withFetch(), withInterceptors([authInterceptor])),
    // The generated clients default to the contract's gateway paths; the dashboard always uses the same paths (core/config.ts).
    provideAppInitializer(() => {
      marketDataClient.setConfig({ baseUrl: MARKET_DATA_BASE_PATH });
      authClient.setConfig({ baseUrl: AUTH_BASE_PATH });
      ledgerClient.setConfig({ baseUrl: LEDGER_BASE_PATH });
    }),
    // The app does not start before /config.json is read (it never fails: a missing file only disables the stream).
    provideAppInitializer(() => inject(RuntimeConfigService).load()),
    provideHeyApiClient(marketDataClient),
    provideAuthHeyApiClient(authClient),
    provideLedgerHeyApiClient(ledgerClient),
    // Bring the session back after a reload with one silent refresh; the app does not wait for it (the guard does).
    provideAppInitializer(() => {
      void inject(SessionService).restore();
    }),
  ],
};
