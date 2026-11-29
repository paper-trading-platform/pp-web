// Browser checks for E11.10 against the running compose stack (make -C ../../deploy up-app), in a real Chromium.
// Not part of `make test`: run it with `make test-e2e`. Prints one line per check and exits 1 if one failed.
import { chromium } from 'playwright-core';

const DASH = process.env.DASHBOARD_URL ?? 'http://localhost:8088';
const CHROMIUM = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium-browser';
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
try {
  const page = await (await browser.newContext()).newPage();
  const apiRequests = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/')) apiRequests.push(r.url());
  });
  const apiResponses = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/')) apiResponses.push({ url: r.url(), status: r.status() });
  });

  // the runtime config is served by nginx and holds addresses only
  const config = await (await page.request.get(`${DASH}/config.json`)).json();
  check(
    '/config.json names the stream gateway',
    /^https?:\/\/[^/]+$/.test(config.streamBaseUrl ?? ''),
    JSON.stringify(config),
  );

  // register through the real form, then land signed in
  const email = `e2e-${Date.now()}@example.test`;
  const password = `pw-${Math.random().toString(36).slice(2)}-Zq9`;
  await page.goto(`${DASH}/register`);
  await page.fill('#register-email', email);
  await page.fill('#register-password', password);
  await page.click('button[type=submit]');
  await page.waitForURL((u) => !u.pathname.startsWith('/register'), { timeout: 15000 });
  await page.goto(`${DASH}/account`);
  await page.getByText(email).first().waitFor({ timeout: 15000 });
  check('register and sign in through the dashboard (auth via the gateway)', true);

  // the instrument page loads candles through /api/market
  const barsAnswer = page.waitForResponse(
    (r) => r.url().includes('/api/market/instruments/BTCUSDT/bars'),
    { timeout: 20000 },
  );
  await page.goto(`${DASH}/market/BTCUSDT`);
  const bars = await barsAnswer;
  await page.waitForSelector('canvas', { timeout: 20000 });
  check(
    'the instrument page draws a chart from /api/market',
    bars.status() === 200,
    `${bars.status()}`,
  );

  // every /api request of the page went to the dashboard's own origin and none to the old direct paths
  const foreign = apiRequests.filter((u) => !u.startsWith(DASH + '/api/'));
  check(
    'every /api request went to the dashboard origin',
    apiRequests.length > 0 && foreign.length === 0,
    `${apiRequests.length} requests${foreign.length ? ', foreign: ' + foreign[0] : ''}`,
  );
  const direct = apiRequests.filter((u) => u.includes('/api/market-data/'));
  check(
    'the page no longer uses the deprecated /api/market-data/ path',
    direct.length === 0,
    direct[0] ?? '',
  );
  const bad = apiResponses.filter((r) => r.status >= 500);
  check(
    'no /api request answered 5xx',
    bad.length === 0,
    bad[0] ? `${bad[0].status} ${bad[0].url}` : '',
  );

  // end to end, a forged X-Forwarded-For does not give a fresh sign-in rate-limit bucket. This does NOT prove nginx's own rule (the gateway
  // replaces the header anyway, so it would pass either way): that is `make test-nginx`. It runs last because it uses up the sign-in limit.
  const codes = await page.evaluate(async () => {
    const out = [];
    for (let i = 1; i <= 14; i++) {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${i}` },
        body: JSON.stringify({ email: `nobody-${i}@example.test`, password: 'wrong-password-1' }),
      });
      out.push(r.status);
    }
    return out;
  });
  check(
    'end to end: forged X-Forwarded-For addresses do not escape the sign-in rate limit (429 appears)',
    codes.includes(429),
    codes.join(' '),
  );
} finally {
  await browser.close();
}
const failed = results.filter((x) => !x).length;
console.log(failed ? `${failed} FAILED` : `all ${results.length} browser checks passed`);
process.exit(failed ? 1 : 0);
