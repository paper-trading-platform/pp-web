import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  imports: [RouterLink],
  selector: 'app-not-found',
  template: `
    <h1>Page not found</h1>
    <p>There is nothing at this address.</p>
    <a routerLink="/market">Back to the market</a>
  `,
})
export class NotFound {}
