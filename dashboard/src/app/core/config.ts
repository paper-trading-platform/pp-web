// The market-data API lives under the contract's gateway path in every environment (E11.10): `ng serve` (proxy.conf.js) and the nginx of
// the image send all of `/api/` to the gateway, which serves `/api/market`. Only the proxy target moves, never this path.
export const MARKET_DATA_BASE_PATH = '/api/market';

// The auth API: the contract's gateway path (`/api/auth`). `ng serve` and the image's nginx forward it to the auth service, prefix removed.
export const AUTH_BASE_PATH = '/api/auth';

// The ledger API: the contract's gateway path (`/api/ledger`), the same in every environment (E11.7). The gateway removes the prefix.
export const LEDGER_BASE_PATH = '/api/ledger';
