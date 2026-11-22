// `ng serve` forwards /api/market-data/* to a locally running market-data-api, so the browser always talks to its own origin and the
// base path is the same as in the image and behind the gateway. Override the target with MARKET_DATA_API_URL.
const target = process.env.MARKET_DATA_API_URL || 'http://localhost:8080';

module.exports = {
  '/api/market-data': {
    target,
    changeOrigin: true,
    pathRewrite: { '^/api/market-data': '' },
    logLevel: 'warn',
  },
};
