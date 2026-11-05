# web/dashboard/: the Angular UI

The single-page app: instrument search, price charts, login, a live watchlist over SSE, the order ticket, the orders list with live status, and the portfolio. Epic E11 (Layers 1 to 4) and E11b (Extended). The root [AGENTS.md](../../AGENTS.md), the [constitution](../../docs/CONSTITUTION.md) and the [Angular conventions](../../docs/agent/conventions/angular.md) apply.

## Goal
A clear, honest trading screen. Prices update live, orders are never placed twice, and after any reconnect the state shown is the server's state.

## Strategy
- **Contract-driven (E11.1).** The API client is generated from `contracts/` OpenAPI and regenerated on every contract change, never hand-edited. The build runs inside compose.
- **Feature folders, lazy routes:** market (search, instrument page, chart), auth, watchlist, trading, portfolio. Core singletons (session, interceptors, stream client) live in a core folder.
- **The stream client is its own unit (E11.5).** Ticket, then `EventSource`, then reconnect with exponential backoff, jitter and a fresh ticket, then a REST re-fetch of order state. Unit-tested with a fake `EventSource`.
- **Safe submits (E11.7).** One idempotency key per submit attempt, reused on retry. Every error state from the ProblemDetails contract is shown.
- **Money is displayed, never computed.** Integers from the API are formatted for display only.

## Work packages
| WP | Title | Needs |
|---|---|---|
| E11.1 | App skeleton | E0.5 |
| E11.2 | Instrument list and search | E11.1, E4.1 |
| E11.3 ★ | Price chart | E11.2, E4.4 |
| E11.4 | Login screens (silent refresh) | E11.1, E1.3, E1.5 |
| E11.5 ★ | Stream client | E11.4, E5.1 |
| E11.6 | Watchlist with live prices | E11.5, E4.5 |
| E11.7 | Order ticket | E11.4, E6.5 |
| E11.8 | Orders list and cancel | E11.7, E6.7, E5.6 |
| E11.9 | Portfolio screen | E8.1 to E8.4 |
| E11b.1 to E11b.3 | Admin replay screen, insight panel, leaderboard page (Extended) | E2.5, E9, E10 |

Details: [build roadmap, E11](../../docs/roadmap/build-roadmap.md#e11-dashboard).

## Folder rules
- No JWT in URLs or local storage beyond what E11.4's spec decides. The stream uses tickets.
- The chart library must have a permissive license. Record the choice in E11.3's Result.
- Every component covers its loading, empty, error and success states.

## Gate
`make test`: unit tests and lint via npm scripts. A stub today.

## Pitfalls
- Reconnect storms: backoff without jitter makes every client reconnect at the same instant.
- Silent refresh racing in two tabs (E1.5 allows exactly one success). Handle the losing tab.
- Re-subscribing on watchlist change without closing the old `EventSource` leaks connections (the limit is 3 per user).
