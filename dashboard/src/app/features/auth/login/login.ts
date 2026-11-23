import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { safeReturnUrl } from '../../../core/session/safe-redirect';
import { SessionService } from '../../../core/session/session.service';

// The login page: idle, submitting (the button is disabled) and error states. A wrong password and an unknown email are the same answer
// from the server, and the page shows the same sentence for both.
@Component({
  selector: 'app-login',
  imports: [RouterLink],
  styleUrl: '../auth-form.css',
  template: `
    <h1>Sign in</h1>
    <form (submit)="submit($event)" novalidate>
      <label for="login-email">
        Email
        <input
          id="login-email"
          name="email"
          type="email"
          autocomplete="username"
          required
          [value]="email()"
          (input)="email.set(value($event))"
        />
      </label>
      <label for="login-password">
        Password
        <input
          id="login-password"
          name="password"
          type="password"
          autocomplete="current-password"
          required
          [value]="password()"
          (input)="password.set(value($event))"
        />
      </label>
      @if (error(); as message) {
        <p class="form-error" role="alert">{{ message }}</p>
      }
      <button type="submit" [disabled]="submitting()">
        {{ submitting() ? 'Signing in…' : 'Sign in' }}
      </button>
    </form>
    <p class="alternative">No account yet? <a routerLink="/register">Register</a></p>
  `,
})
export class Login {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly email = signal('');
  readonly password = signal('');
  readonly submitting = signal(false);
  readonly error = signal<string | null>(null);

  value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.submitting()) return;
    if (!this.email().trim() || !this.password()) {
      this.error.set('Enter your email and password.');
      return;
    }
    this.error.set(null);
    this.submitting.set(true);
    const result = await this.session.login(this.email().trim(), this.password());
    this.submitting.set(false);
    this.password.set(''); // the password is not kept after the attempt, whatever it was
    if (result.ok) {
      await this.router.navigateByUrl(
        safeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl')),
      );
    } else {
      this.error.set(result.message);
    }
  }
}
