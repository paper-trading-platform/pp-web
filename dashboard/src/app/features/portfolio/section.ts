import { signal } from '@angular/core';

export type SectionState = 'loading' | 'error' | 'success';

/**
 * One section of the page: its data, its state and its error sentence. Every answer is checked against a counter, so an answer for an
 * older request never overwrites a newer one, and a section that was closed (the page left) ignores whatever still arrives.
 *
 * A reload keeps the data on screen until the new answer comes. A failure with data on screen keeps the data and shows the sentence
 * next to it (`error` set, state still `success`); a failure with nothing to show is the `error` state.
 */
export class Section<T> {
  readonly state = signal<SectionState>('loading');
  readonly data = signal<T | null>(null);
  readonly error = signal('');
  /** A request of this section is out and has not answered yet (a poll skips such a section; Refresh and Retry take over). */
  readonly pending = signal(false);

  private latest = 0;
  private closed = false;

  constructor(private readonly fetch: () => Promise<T>) {}

  /** Starts a request and returns its number; only the newest number may change the section. */
  begin(): number {
    this.pending.set(true);
    return ++this.latest;
  }

  /** The current request has answered (called by whoever started it with `begin`). */
  settle(id: number): void {
    if (this.isCurrent(id)) this.pending.set(false);
  }

  isCurrent(id: number): boolean {
    return !this.closed && id === this.latest;
  }

  close(): void {
    this.closed = true;
  }

  load(): void {
    const id = this.begin();
    if (this.data() === null) {
      this.state.set('loading');
      this.error.set('');
    }
    this.fetch().then(
      (data) => {
        if (!this.isCurrent(id)) return;
        this.settle(id);
        this.data.set(data);
        this.error.set('');
        this.state.set('success');
      },
      (e: unknown) => {
        if (!this.isCurrent(id)) return;
        this.settle(id);
        this.error.set(e instanceof Error && e.message ? e.message : 'Something went wrong');
        if (this.data() === null) this.state.set('error');
      },
    );
  }
}
