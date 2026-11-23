import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, from, switchMap, throwError } from 'rxjs';
import { SessionService } from './session.service';

// These four never carry a token and never trigger a refresh: they are how a session starts, renews and ends.
const SESSION_CALLS = [
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
];

function isSessionCall(url: string): boolean {
  const path = url.split('?')[0];
  return SESSION_CALLS.includes(path);
}

/**
 * Adds the access token to calls under /api/. A 401 on such a call means the token ran out, so the session is refreshed once (sharing a
 * refresh already under way) and the call is repeated once. If the session cannot be renewed the visitor goes to the login page, and
 * comes back to where they were afterwards.
 */
export const authInterceptor: HttpInterceptorFn = (request, next) => {
  if (!request.url.startsWith('/api/') || isSessionCall(request.url)) return next(request);
  const session = inject(SessionService);
  const router = inject(Router);
  const withToken = (token: string | null) =>
    token && !request.headers.has('Authorization')
      ? request.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
      : request;

  return next(withToken(session.accessToken())).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401)
        return throwError(() => error);
      return from(session.refresh()).pipe(
        switchMap((renewed) => {
          if (renewed) return next(withToken(session.accessToken()));
          void router.navigate(['/login'], { queryParams: { returnUrl: router.url } });
          return throwError(() => error);
        }),
      );
    }),
  );
};
