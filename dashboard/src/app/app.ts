import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { SessionService } from './core/session/session.service';

// The shell: a header with the navigation and the place where the routes render.
@Component({
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  selector: 'app-root',
  styleUrl: './app.css',
  template: `
    <header class="shell-header">
      <a class="brand" routerLink="/">Paper trading</a>
      <nav aria-label="Main">
        <a routerLink="/market" routerLinkActive="active">Market</a>
        @if (session.isAuthenticated()) {
          <a routerLink="/watchlist" routerLinkActive="active">Watchlists</a>
          <a routerLink="/portfolio" routerLinkActive="active">Portfolio</a>
        }
      </nav>
      <nav class="session" aria-label="Account">
        @if (session.isAuthenticated()) {
          <a routerLink="/account" routerLinkActive="active">{{
            session.user()?.email ?? 'Account'
          }}</a>
        } @else if (session.status() === 'anonymous') {
          <a routerLink="/login" routerLinkActive="active">Sign in</a>
          <a routerLink="/register" routerLinkActive="active">Register</a>
        }
      </nav>
    </header>
    <main class="shell-main">
      <router-outlet />
    </main>
  `,
})
export class App {
  protected readonly session = inject(SessionService);
}
