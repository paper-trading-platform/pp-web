import { Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { getMe } from '../../../api/auth/sdk.gen';
import type { User } from '../../../api/auth/types.gen';
import { SessionService } from '../../../core/session/session.service';

// The account page (it needs a session): loading, error and success states, and the way to sign out.
@Component({
  selector: 'app-account',
  styleUrl: '../auth-form.css',
  template: `
    <h1>Your account</h1>
    @if (loading()) {
      <p>Loading…</p>
    } @else if (error(); as message) {
      <p class="form-error" role="alert">{{ message }}</p>
      <button type="button" (click)="load()">Try again</button>
    } @else if (user(); as me) {
      <dl>
        <dt>Email</dt>
        <dd>{{ me.email }}</dd>
        <dt>Roles</dt>
        <dd>{{ me.roles.join(', ') || 'none' }}</dd>
        <dt>Permissions</dt>
        <dd>{{ me.permissions.join(', ') || 'none' }}</dd>
      </dl>
    }
    <p class="alternative">
      <button type="button" (click)="signOut()" [disabled]="signingOut()">
        {{ signingOut() ? 'Signing out…' : 'Sign out' }}
      </button>
    </p>
  `,
})
export class Account implements OnInit {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);

  readonly user = signal<User | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly signingOut = signal(false);

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      // the interceptor adds the token, and renews the session once if it ran out
      const result = await getMe();
      if (result.data) this.user.set(result.data);
      else this.error.set('Your account could not be loaded. Please try again.');
    } catch {
      this.error.set('The service cannot be reached. Please try again.');
    }
    this.loading.set(false);
  }

  async signOut(): Promise<void> {
    this.signingOut.set(true);
    await this.session.logout();
    this.signingOut.set(false);
    await this.router.navigate(['/login']);
  }
}
