# web/dashboard

Angular dashboard.

Scope, strategy, work packages and the gate are in [AGENTS.md](AGENTS.md). Project-wide rules: [constitution](../../docs/CONSTITUTION.md).

## Login and session (E11.4)
- **Where the token lives:** the access token is a signal in memory (`core/session/session.service.ts`) and nowhere else: not in `localStorage`, `sessionStorage`, a cookie or a URL. The refresh cookie `pp_refresh` is HttpOnly (the script never sees it). After a reload `restore()` brings the session back with one silent refresh, and the session renews itself about 60 s before the token expires.
- **One refresh at a time** (two at once end the session on the server, E1.5): callers in a tab share one request, and tabs take the Web Lock `pp-trade-refresh` in turn where the browser has Web Locks.
- **Interceptor:** adds `Authorization: Bearer ...` to calls under `/api/` except `login`, `register`, `refresh` and `logout`; a 401 refreshes once and repeats the call once; a failed refresh sends the visitor to `/login?returnUrl=...`. The token is never added to another address.
- **Pages:** `/login`, `/register`, and `/account` (needs a session: `authGuard` waits for the first restore). A `returnUrl` is followed only if it is a local path (`core/session/safe-redirect.ts`).
- **Wiring:** see "Through the gateway" below.

## Through the gateway (E11.10)
Every `/api/` call of the app goes to its own origin and from there through the gateway, with the contract's paths: `/api/auth`, `/api/market`, `/api/admin/replay`, `/api/ledger`. The gateway checks tokens and permissions and removes the prefix. The old `/api/market-data/` path (straight to the market-data API) still works in the image and is deprecated.

| Setting | Used by | Default |
|---|---|---|
| `GATEWAY_UPSTREAM` | the image's nginx: where `/api/` goes | `http://gateway:8080` |
| `STREAM_BASE_URL` | nginx writes it into `/config.json`; the app opens the live stream there | `http://localhost:8090` |
| `MARKET_DATA_API_UPSTREAM` | nginx, the deprecated `/api/market-data/` | `http://market-data-api:8080` |
| `GATEWAY_URL` | `ng serve`'s proxy for `/api` | `http://localhost:8089` |

- **`/config.json`** is read before the app starts (`core/runtime-config.ts`). It holds addresses only. A file that is missing, not JSON, or has a stream URL that is not an absolute `http(s)` origin (no credentials, path, query or fragment) disables the stream and nothing else.
- **The client address:** nginx sends `X-Forwarded-For: $remote_addr`, never the client's own header (`make test-nginx` proves it). **Known limit:** the gateway writes `X-Forwarded-For` itself from its own connection, so auth sees the dashboard container's address for every browser user and they share one rate-limit bucket (one client can lock the sign-in for the others for a minute). Fixing it needs the gateway to trust nginx's header and append the client address (a gateway WP, not this one).
- **Open the dashboard as `http://localhost:8088`.** The stream gateway accepts only that origin (`STREAM_ALLOWED_ORIGIN`), so `http://127.0.0.1:8088` cannot open the stream.

## Browser test (`make test-e2e`)
`e2e/` drives a real Chromium (`playwright-core`, Apache-2.0) against the running compose stack (`make -C ../../deploy up-app`). It is not part of `make test`. `make test-nginx` (needs Docker and `make image`, not the stack) checks the image's nginx against a stand-in gateway: the client's own `X-Forwarded-For` is never passed on. Settings: `DASHBOARD_URL` (default `http://localhost:8088`), `CHROMIUM_PATH` (default `/usr/bin/chromium-browser`).

## Live stream (E11.5)
`core/stream/stream.service.ts` keeps **one** live stream of prices for the symbols the app shows (`setSymbols([...])`, at most 20; an empty list closes it). It asks `POST /api/auth/stream-ticket` first (the interceptor adds the token; the ticket is one-use and never logged), then opens `EventSource(<STREAM_BASE_URL>/stream?ticket=...&symbols=...)`: only those two query parameters, never a token. Nothing connects without a session, and a sign-out closes the stream and forgets the prices.

- **State** (`state()`): `idle`, `connecting`, `open`, `reconnecting`, `failed`, `disabled` (no stream URL in `/config.json`). `prices()` holds the newest `{price, tsUs, seq}` per symbol, the price as the 8-decimal string. `resync` fires once each time the stream is open again after a drop (E11.8 will re-fetch orders on it).
- **Retry:** the service owns it (the browser's own is stopped). Wait half to all of `min(30 s, 1 s * 2^attempt)` (jitter), then a **fresh ticket** and a new source; the counter starts over after a stream has been open for 10 s. A `stream-error` of `session-expired` reconnects within 1 s; a ticket answer of 429 waits for `Retry-After`; 401 (the interceptor already tried one refresh), 400 and 403 are not retried (`failed`, with `lastError`). No event for 45 s (heartbeats come every 20 s) reconnects.
- **What the browser hides:** an `EventSource` error carries no HTTP status, so a stream the server refuses (for example a wrong `Origin`) is retried with the backoff like any other drop; only a ticket refusal stops the retries.
- **Instrument page:** it follows its symbol, shows **Live** or **Delayed**, applies each price event to the open bar like a poll would, and polls once a second only while the stream is not open (so Layer 1 works with no gateway, and anonymous visitors, who cannot get a ticket, see Delayed).
- **Browser test:** `make test-e2e` also runs `e2e/stream.e2e.mjs` (Live marker, one connection, no polling while live, the URL holds no token, leaving the page closes the stream, and the stream gateway container is stopped for a few seconds: the page polls, then goes Live again by itself). With `ADMIN_EMAIL` and `ADMIN_PASSWORD` set it starts the replay again if it had finished; set `E2E_RESTART_STREAM=0` to skip the container stop.

## Watchlists (E11.6)
`/watchlist` (needs a session; a header link for a signed-in user) shows the user's lists in a selector, a form to create a list and a button to delete the chosen one, a form to add a symbol (upper-cased and checked against `^[A-Z0-9]{2,20}$` before it is sent) and a table of the chosen list: symbol (a link to its page), the price, and Remove. Every change is a `PUT` of the whole list and what the server answers is what is shown (an unknown symbol shows the server's message and the list stays as it was); edits run one after the other, each built from the list the one before produced. The server keeps at most 10 lists of at most 50 symbols.

- **Prices:** from the stream as the strings they came as (`-` until one arrives), and over REST for symbols the stream has not sent (at once, and every 3 s while the stream is not open). The Live or Delayed marker follows the stream state.
- **The stream follows the chosen list.** `StreamService.follow(owner, symbols)` and `release(owner)` replace `setSymbols`: the stream follows the union of what all owners ask for, at most 20 symbols (the screen says so for a longer list), and a page that is left can never wipe what another page follows.
- **Browser test:** `make test-e2e` also runs `e2e/watchlist.e2e.mjs` (create, add, an unknown symbol refused, live prices, taking a symbol out reconnects the stream with one connection, reload, delete).

## Order ticket (E11.7)
The instrument page (`/market/:symbol`) hosts the order ticket (`features/trading/`). A signed-out visitor sees "Log in to trade", a link to `/login` with the page as the return URL. A signed-in user picks Buy or Sell, Market or Limit, types a quantity (and a limit price for Limit) and places the order through the generated ledger client (`/api/ledger/orders`, base path in `core/config.ts`).

- **The key rule.** One Submit starts one *attempt* with one `Idempotency-Key` (`crypto.randomUUID()`, with a random-bytes fallback on a plain-http page). A retry of that attempt sends the same key and the same body, so the ledger replays the order instead of placing it twice. A definite answer (201, 200 replay, 400, 401, 403, 422, 429) ends the attempt; the next Submit makes a new key. A key is never reused for another body: the fields are locked while an attempt is open.
- **States.** Idle; submitting (the button and fields are disabled); success (a filled market order shows price, quantity, notional in USD and slippage in bps as the server sent them; an open limit order shows "Open" and the reserved cash or quantity; a replay adds "(already placed earlier)"); a definite error (a sentence per problem type, the 422 `detail` when the server sends one); busy (409: the same key is still being processed; it retries by itself after `Retry-After` seconds (at least 1, 1 if missing, at most 5), three times, then shows "Still processing" with Retry or Discard); uncertain (a network error, no answer within 30 s, a 5xx, or any answer that is not a 4xx, such as a 2xx whose body cannot be read: the order may have been placed, so the form is locked to that attempt and offers Retry with the same key or Discard, with the notice "Your last order may have been placed. Check your orders before placing it again."). Leaving the symbol while an attempt is out or unsure keeps that notice.
- **Decimals are text.** The quantity and the price are typed as text, accepted by `^[0-9]+(\.[0-9]{1,8})?$`, padded to 8 decimals by string operations and checked against the contract pattern (at most 11 integer digits, above zero). No `Number`, `parseFloat` or `toFixed` touches them, and no cost or balance is computed: the ledger decides.
- **Limit orders** are built from the contract; today's ledger answers a limit order with a 400 ("limit orders are not available yet"), shown like any other error. They work once E6.8 lands.
- **Leaving the page** cancels the 409 wait and drops the open attempt; changing the symbol in place does the same. Not run: `make test-e2e` has no ledger in compose yet.
