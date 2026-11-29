// Browser checks for E11.6 against the running compose stack, in a real Chromium: the watchlist screen with live prices.
import { DASH, countEventSources, ensureReplay, launch, registerThroughTheForm, reporter, waitForAuthWindow } from './lib.mjs';

const { check, finish } = reporter();
const rows = (page) => page.locator('tbody tr');
const pricesOk = (page, n) =>
  page.waitForFunction(
    (count) => {
      const cells = [...document.querySelectorAll('tbody tr [data-price]')].map((c) => c.textContent.trim());
      return cells.length === count && cells.every((c) => /^\d+\.\d{8}$/.test(c));
    },
    n,
    { timeout: 30000 },
  );

await waitForAuthWindow();
console.log('INFO', await ensureReplay());
await waitForAuthWindow();
const browser = await launch();
try {
  const ctx = await browser.newContext();
  await countEventSources(ctx);
  const page = await ctx.newPage();
  await registerThroughTheForm(page);

  await page.goto(`${DASH}/watchlist`);
  await page.getByText('You have no watchlist yet').waitFor({ timeout: 15000 });
  check('a new user sees the empty state', true);

  await page.fill('#new-list-name', 'Majors');
  await page.click('#new-list-form button');
  await page.waitForSelector('#add-symbol', { timeout: 10000 });
  check('creates a list', (await page.locator('#list-select option:checked').textContent()).trim() === 'Majors');

  for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
    await page.fill('#add-symbol', symbol.toLowerCase());
    await page.click('#add-symbol-form button');
    await page.waitForFunction((n) => document.querySelectorAll('tbody tr').length === n, symbol === 'BTCUSDT' ? 1 : 2, { timeout: 10000 });
  }
  check('adds two symbols (typed in lower case)', (await rows(page).count()) === 2);

  await page.fill('#add-symbol', 'NOPEUSDT');
  await page.click('#add-symbol-form button');
  await page.getByRole('alert').filter({ hasText: 'NOPEUSDT' }).waitFor({ timeout: 10000 });
  check("an unknown symbol is refused with the server's message, and the list stays", (await rows(page).count()) === 2);

  await pricesOk(page, 2);
  check('every row shows a price as an 8-decimal string', true);
  await page.waitForFunction(() => document.querySelector('[data-live]')?.getAttribute('data-live') === 'true', null, { timeout: 30000 });
  const before = await page.evaluate(() => window.__es.prices);
  await new Promise((r) => setTimeout(r, 4000));
  const state = await page.evaluate(() => ({ ...window.__es }));
  check('the marker is Live and price events arrive', state.prices - before >= 3, `${state.prices - before} in 4 s`);
  check('one EventSource follows both symbols', state.open === 1 && new URL(state.urls.at(-1)).searchParams.get('symbols') === 'BTCUSDT,ETHUSDT', 'symbols=' + new URL(state.urls.at(-1)).searchParams.get('symbols'));

  await page.click('button[aria-label="Remove BTCUSDT"]');
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1, null, { timeout: 10000 });
  await page.waitForFunction(() => window.__es.urls.at(-1)?.includes('symbols=ETHUSDT') && window.__es.open === 1, null, { timeout: 15000 });
  const after = await page.evaluate(() => ({ ...window.__es }));
  check('taking a symbol out reconnects the stream with the one left, still one connection', after.open === 1 && after.maxOpen === 1, new URL(after.urls.at(-1)).searchParams.get('symbols'));

  await page.reload();
  await page.waitForSelector('tbody tr', { timeout: 20000 });
  check('after a reload the list is still there', (await rows(page).count()) === 1);

  await page.click('#delete-list');
  await page.getByText('You have no watchlist yet').waitFor({ timeout: 10000 });
  await page.waitForFunction(() => window.__es.open === 0, null, { timeout: 10000 });
  check('deleting the list closes the stream', true);
} finally {
  await browser.close();
}
process.exit(finish());
