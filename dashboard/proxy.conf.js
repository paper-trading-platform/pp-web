// `ng serve` forwards everything under /api to the gateway (E11.10), so the browser always talks to its own origin and the paths are the
// same as in the image: /api/auth, /api/market, /api/admin/replay, /api/ledger. The gateway removes the prefix itself.
// Override the target with GATEWAY_URL. The stream is a separate origin (public/config.json).
const target = process.env.GATEWAY_URL || 'http://localhost:8089';

module.exports = {
  '/api': {
    target,
    changeOrigin: true,
    logLevel: 'warn',
  },
};
