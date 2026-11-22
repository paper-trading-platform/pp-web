// The market-data API lives under this path in every environment: `ng serve` proxies it to a local market-data-api (proxy.conf.js),
// the nginx of the image proxies it to the market-data-api service (nginx/default.conf.template), and in Layer 2 the gateway serves
// it. Only the proxy target moves, never this path (docs/wp/E11.1.md).
export const MARKET_DATA_BASE_PATH = '/api/market-data';
