import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthResult, SessionService } from '../../core/session/session.service';
import { Login } from './login/login';
import { Register } from './register/register';

/** A session whose answers the test controls: each call waits until the test settles it. */
class FakeSession {
  calls: { email: string; password: string; settle: (r: AuthResult) => void }[] = [];
  login(email: string, password: string) {
    return new Promise<AuthResult>((settle) => this.calls.push({ email, password, settle }));
  }
  register(email: string, password: string) {
    return this.login(email, password);
  }
}

function setup<T>(component: Type<T>, returnUrl?: string) {
  const session = new FakeSession();
  TestBed.configureTestingModule({
    imports: [component],
    providers: [
      provideRouter([]),
      { provide: SessionService, useValue: session },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            queryParamMap: convertToParamMap(returnUrl === undefined ? {} : { returnUrl }),
          },
        },
      },
    ],
  });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const type = (selector: string, value: string) => {
    const input = el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const submit = () =>
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  return { fixture, el, session, navigate, type, submit, settle };
}

describe('Login', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('has labelled fields with the right autocomplete hints and a password field', () => {
    const { el } = setup(Login);
    expect(el.querySelector('label[for="login-email"]')).toBeTruthy();
    expect(el.querySelector<HTMLInputElement>('#login-password')!.type).toBe('password');
    expect(el.querySelector('#login-password')!.getAttribute('autocomplete')).toBe(
      'current-password',
    );
    expect(el.querySelector('#login-email')!.getAttribute('autocomplete')).toBe('username');
  });

  it('asks for both fields before it calls the server', async () => {
    const { el, session, submit, settle, type } = setup(Login);
    type('#login-email', 'me@example.test');
    submit();
    await settle();
    expect(session.calls).toHaveLength(0);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'Enter your email and password',
    );
  });

  it('shows the submitting state and ignores a second submit while it waits', async () => {
    const { el, session, submit, settle, type } = setup(Login);
    type('#login-email', 'me@example.test');
    type('#login-password', 'a-long-password');
    submit();
    submit();
    await settle();
    expect(session.calls).toHaveLength(1);
    const button = el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Signing in');
  });

  it('goes to the return URL after a successful sign-in and does not keep the password', async () => {
    const { fixture, session, navigate, submit, settle, type } = setup(Login, '/account');
    type('#login-email', ' me@example.test ');
    type('#login-password', 'a-long-password');
    submit();
    await settle();
    expect(session.calls[0]).toMatchObject({
      email: 'me@example.test',
      password: 'a-long-password',
    });
    session.calls[0].settle({ ok: true });
    await settle();
    expect(navigate).toHaveBeenCalledWith('/account');
    expect(fixture.componentInstance.password()).toBe('');
  });

  it.each(['//evil.test', 'https://evil.test', '/\\evil', 'javascript:alert(1)', ''])(
    'never follows the return URL %j',
    async (value) => {
      const { session, navigate, submit, settle, type } = setup(Login, value);
      type('#login-email', 'me@example.test');
      type('#login-password', 'a-long-password');
      submit();
      await settle();
      session.calls[0].settle({ ok: true });
      await settle();
      expect(navigate).toHaveBeenCalledWith('/market');
    },
  );

  it('goes to /market when there is no return URL', async () => {
    const { session, navigate, submit, settle, type } = setup(Login);
    type('#login-email', 'me@example.test');
    type('#login-password', 'a-long-password');
    submit();
    await settle();
    session.calls[0].settle({ ok: true });
    await settle();
    expect(navigate).toHaveBeenCalledWith('/market');
  });

  it('shows the error, enables the button again and clears the password after a failure', async () => {
    const { el, fixture, session, navigate, submit, settle, type } = setup(Login);
    type('#login-email', 'me@example.test');
    type('#login-password', 'wrong-password');
    submit();
    await settle();
    session.calls[0].settle({
      ok: false,
      kind: 'invalid-credentials',
      message: 'The email or password is wrong.',
    });
    await settle();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'The email or password is wrong.',
    );
    expect(el.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
    expect(fixture.componentInstance.password()).toBe('');
    expect(fixture.componentInstance.email()).toBe('me@example.test');
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('Register', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows the field errors of the server under their fields', async () => {
    const { el, session, submit, settle, type } = setup(Register);
    type('#register-email', 'bad');
    type('#register-password', 'short');
    submit();
    await settle();
    session.calls[0].settle({
      ok: false,
      kind: 'validation',
      message: 'Please check the highlighted fields.',
      fields: {
        email: ['must be an email address'],
        password: ['must have at least 10 characters'],
      },
    });
    await settle();
    expect(el.querySelector('label[for="register-email"] .field-error')?.textContent).toContain(
      'must be an email address',
    );
    expect(el.querySelector('label[for="register-password"] .field-error')?.textContent).toContain(
      'at least 10 characters',
    );
    expect(el.querySelector('.form-error')?.textContent).toContain('check the highlighted fields');
  });

  it('says the email is taken for a conflict', async () => {
    const { el, session, submit, settle, type } = setup(Register);
    type('#register-email', 'taken@example.test');
    type('#register-password', 'a-long-password');
    submit();
    await settle();
    session.calls[0].settle({
      ok: false,
      kind: 'conflict',
      message: 'That email is already registered. Try signing in.',
    });
    await settle();
    expect(el.querySelector('.form-error')?.textContent).toContain('already registered');
  });

  it('clears old field errors when the next attempt starts, and goes on after a success', async () => {
    const { el, session, navigate, submit, settle, type } = setup(Register, '/account');
    type('#register-email', 'a@example.test');
    type('#register-password', 'short');
    submit();
    await settle();
    session.calls[0].settle({
      ok: false,
      kind: 'validation',
      message: 'x',
      fields: { password: ['too short'] },
    });
    await settle();
    expect(el.querySelector('.field-error')).toBeTruthy();
    type('#register-password', 'a-long-password');
    submit();
    await settle();
    expect(el.querySelector('.field-error')).toBeNull();
    session.calls[1].settle({ ok: true });
    await settle();
    expect(navigate).toHaveBeenCalledWith('/account');
  });

  it('uses new-password and shows the submitting state', async () => {
    const { el, submit, settle, type } = setup(Register);
    expect(el.querySelector('#register-password')!.getAttribute('autocomplete')).toBe(
      'new-password',
    );
    type('#register-email', 'a@example.test');
    type('#register-password', 'a-long-password');
    submit();
    await settle();
    expect(el.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });
});

beforeEach(() => TestBed.resetTestingModule());
