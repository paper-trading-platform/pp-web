import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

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
      </nav>
    </header>
    <main class="shell-main">
      <router-outlet />
    </main>
  `,
})
export class App {}
