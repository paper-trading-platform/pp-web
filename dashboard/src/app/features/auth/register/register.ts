import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { safeReturnUrl } from '../../../core/session/safe-redirect';
import { SessionService } from '../../../core/session/session.service';

// The register page: idle, submitting, field errors from the server (400), a conflict (409) and the other error states. The password rules
// are the server's, so the page shows what the server says instead of guessing them.
@Component({
  selector: 'app-register',
  imports: [RouterLink],
  styleUrl: '../auth-form.css',
  template: `
    <h1>Create an account</h1>
    <form (submit)="submit($event)" novalidate>
      <label for="register-email">
        Email
        <input
          id="register-email"
          name="email"
          type="email"
          autocomplete="username"
          required
          [value]="email()"
          (input)="email.set(value($event))"
        />
        @for (message of fieldErrors()['email'] ?? []; track message) {
          <span class="field-error" role="alert">{{ message }}</span>
        }
      </label>
      <label for="register-password">
        Password
        <input
          id="register-password"
          name="password"
          type="password"
          autocomplete="new-password"
          required
          [value]="password()"
          (input)="password.set(value($event))"
        />
        <span class="hint">At least 10 characters.</span>
        @for (message of fieldErrors()['password'] ?? []; track message) {
          <span class="field-error" role="alert">{{ message }}</span>
        }
      </label>
      @if (error(); as message) {
        <p class="form-error" role="alert">{{ message }}</p>
      }
      <button type="submit" [disabled]="submitting()">
        {{ submitting() ? 'Creating the account…' : 'Register' }}
      </button>
    </form>
    <p class="alternative">Already registered? <a routerLink="/login">Sign in</a></p>
  `,
})
export class Register {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly email = signal('');
  readonly password = signal('');
  readonly submitting = signal(false);
  readonly error = signal<string | null>(null);
  readonly fieldErrors = signal<Record<string, string[]>>({});

  value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.submitting()) return;
    if (!this.email().trim() || !this.password()) {
      this.error.set('Enter an email and a password.');
      return;
    }
    this.error.set(null);
    this.fieldErrors.set({});
    this.submitting.set(true);
    const result = await this.session.register(this.email().trim(), this.password());
    this.submitting.set(false);
    this.password.set('');
    if (result.ok) {
      await this.router.navigateByUrl(
        safeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl')),
      );
      return;
    }
    if (result.kind === 'validation') this.fieldErrors.set(result.fields);
    this.error.set(result.message);
  }
}
