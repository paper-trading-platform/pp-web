// Browser checks for E11.5 against the running compose stack, in a real Chromium: the live stream of the instrument page.
// E2E_RESTART_STREAM=1 (the default of `make test-e2e`) also stops the stream gateway container for a few seconds and checks the page
// falls back to polling and recovers by itself; STREAM_CONTAINER names it (default compose-stream-gateway-1).
// Prices only flow while the replay runs. With ADMIN_EMAIL and ADMIN_PASSWORD set (the admin of compose/.env) the test starts the replay
// again if it had finished; without them it says so when no price event arrives.
import { execFileSync } from 'node:child_process';
import { DASH, countEventSources, ensureReplay, launch, registerThroughTheForm, reporter, waitForAuthWindow } from './lib.mjs';

const { check, finish } = reporter();
const restart = process.env.E2E_RESTART_STREAM === '1';
const container = process.env.STREAM_CONTAINER ?? 'compose-stream-gateway-1';
const marker = (page) => page.locator('[data-live]').first();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitLive = (page, want, timeout) =>
  page.waitForFunction(
    (w) => document.querySelector('[data-live]')?.getAttribute('data-live') === w,
    want,
    { timeout },
  );

await waitForAuthWindow();
console.log('INFO', await ensureReplay());
await waitForAuthWindow();
const browser = await launch();
try {
  const ctx = await browser.newContext();
  await countEventSources(ctx);
  const page = await ctx.newPage();
  const polls = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/market/prices/latest')) polls.push(Date.now());
  });

  await registerThroughTheForm(page);
  await page.goto(`${DASH}/market/BTCUSDT`);
  await marker(page).waitFor({ timeout: 20000 });
  await waitLive(page, 'true', 30000);
  check('the marker turns Live', (await marker(page).textContent()).trim() === 'Live');

  // while live: events arrive, there is one connection, and the page stops polling
  await sleep(1500); // a poll that was already on its way when the marker turned Live
  const before = await page.evaluate(() => window.__es.prices);
  const pollsBefore = polls.length;
  await sleep(5000);
  const after = await page.evaluate(() => ({ ...window.__es }));
  check(
    'price events keep arriving in the page',
    after.prices - before >= 3,
    `${after.prices - before} in 5 s (is the replay running?)`,
  );
  check(
    'exactly one EventSource is open',
    after.open === 1 && after.maxOpen === 1,
    `open ${after.open}, most at once ${after.maxOpen}`,
  );
  check(
    'the page does not poll while live',
    polls.length === pollsBefore,
    `${polls.length - pollsBefore} polls`,
  );
  const u = new URL(after.urls[0]);
  check(
    'the stream URL holds only the ticket and the symbol',
    [...u.searchParams.keys()].sort().join() === 'symbols,ticket' &&
      u.searchParams.get('symbols') === 'BTCUSDT',
    u.pathname,
  );
  check('the stream URL has no access token', !/eyJ/.test(after.urls[0]));

  // leaving the page lets go of the connection
  await page.click('a[href="/market"]');
  const closed = await page
    .waitForFunction(() => window.__es.open === 0, null, { timeout: 10000 })
    .then(
      () => true,
      () => false,
    );
  check('leaving the page closes the stream', closed);
  await page.goBack();
  await waitLive(page, 'true', 30000);
  check(
    'coming back is Live again, with one connection',
    (await page.evaluate(() => window.__es.open)) === 1,
  );

  if (restart) {
    execFileSync('docker', ['stop', container], { stdio: 'ignore' });
    try {
      await waitLive(page, 'false', 30000);
      check('the marker drops to Delayed when the stream gateway is gone', true);
      const pollsAtDrop = polls.length;
      await sleep(4000);
      check(
        'the page polls again meanwhile',
        polls.length > pollsAtDrop,
        `${polls.length - pollsAtDrop} polls in 4 s`,
      );
    } finally {
      execFileSync('docker', ['start', container], { stdio: 'ignore' });
    }
    await waitLive(page, 'true', 90000);
    const afterRestart = await page.evaluate(() => ({ ...window.__es }));
    check(
      'it is Live again without a reload, with one connection',
      afterRestart.open === 1 && afterRestart.maxOpen === 1,
      `created ${afterRestart.created}, open ${afterRestart.open}`,
    );
  } else {
    console.log('SKIP restarting the stream gateway (set E2E_RESTART_STREAM=1)');
  }
} finally {
  await browser.close();
}
process.exit(finish());
