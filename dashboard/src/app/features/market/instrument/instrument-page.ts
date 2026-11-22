import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';

// A placeholder that E11.3 replaces with the price chart. It only shows which instrument the route names, so it has no data to load.
@Component({
  imports: [RouterLink],
  selector: 'app-instrument-page',
  template: `
    <a routerLink="/market">&larr; Search</a>
    <h1>{{ symbol() }}</h1>
    <p>The chart for this instrument arrives here.</p>
  `,
})
export class InstrumentPage {
  private readonly route = inject(ActivatedRoute);
  protected readonly symbol = toSignal(
    this.route.paramMap.pipe(map((p) => p.get('symbol') ?? '')),
    {
      initialValue: '',
    },
  );
}
