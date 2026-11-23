# web/dashboard

Angular dashboard.

Scope, strategy, work packages and the gate are in [AGENTS.md](AGENTS.md). Project-wide rules: [constitution](../../docs/CONSTITUTION.md).

## Login and session (E11.4)
- **Where the token lives:** the access token is a signal in memory (`core/session/session.service.ts`) and nowhere else: not in `localStorage`, `sessionStorage`, a cookie or a URL. The refresh cookie `pp_refresh` is HttpOnly (the script never sees it). After a reload `restore()` brings the session back with one silent refresh, and the session renews itself about 60 s before the token expires.
- **One refresh at a time** (two at once end the session on the server, E1.5): callers in a tab share one request, and tabs take the Web Lock `pp-trade-refresh` in turn where the browser has Web Locks.
- **Interceptor:** adds `Authorization: Bearer ...` to calls under `/api/` except `login`, `register`, `refresh` and `logout`; a 401 refreshes once and repeats the call once; a failed refresh sends the visitor to `/login?returnUrl=...`. The token is never added to another address.
- **Pages:** `/login`, `/register`, and `/account` (needs a session: `authGuard` waits for the first restore). A `returnUrl` is followed only if it is a local path (`core/session/safe-redirect.ts`).
- **Wiring:** `AUTH_BASE_PATH = '/api/auth'`; `ng serve` forwards it to `AUTH_API_URL` (default `http://localhost:8082`) and the image's nginx to `AUTH_API_UPSTREAM` (default `http://auth:8080`), prefix removed. Auth is not in the compose app profile yet, so in the image a sign-in gets a 502 until a later compose WP adds it.
