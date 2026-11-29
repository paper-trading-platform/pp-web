// Shared helpers of the browser tests.
import { chromium } from 'playwright-core';

export const DASH = process.env.DASHBOARD_URL ?? 'http://localhost:8088';
export const CHROMIUM = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium-browser';

export function reporter() {
  const results = [];
  return {
    check(name, ok, detail = '') {
      results.push(ok);
      console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
    },
    finish() {
      const failed = results.filter((x) => !x).length;
      console.log(failed ? `${failed} FAILED` : `all ${results.length} browser checks passed`);
      return failed ? 1 : 0;
    },
  };
}

export const launch = () => chromium.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });

/** The sign-in and register limits are per address and per minute: wait until a probe is not rate limited (an unknown user gives 401). */
export async function waitForAuthWindow(timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const r = await fetch(`${DASH}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'probe@example.test', password: 'not-a-password-1' }),
    });
    if (r.status !== 429) return;
    if (Date.now() > end) throw new Error('the sign-in limit did not reset');
    await new Promise((res) => setTimeout(res, 5000));
  }
}

/** Registers a new user through the real form and waits until the dashboard shows them signed in. */
export async function registerThroughTheForm(page) {
  const email = `e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  const password = `pw-${Math.random().toString(36).slice(2)}-Zq9`;
  await page.goto(`${DASH}/register`);
  await page.fill('#register-email', email);
  await page.fill('#register-password', password);
  await page.click('button[type=submit]');
  await page.waitForURL((u) => !u.pathname.startsWith('/register'), { timeout: 15000 });
  await page.goto(`${DASH}/account`);
  await page.getByText(email).first().waitFor({ timeout: 15000 });
  return { email, password };
}

/** Starts the replay again when it had finished (prices flow only while it runs). Needs ADMIN_EMAIL and ADMIN_PASSWORD in the environment. */
export async function ensureReplay() {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!email || !password) return 'no admin credentials: the replay is not checked';
  const gw = process.env.GATEWAY_URL ?? 'http://localhost:8089';
  const json = { 'Content-Type': 'application/json' };
  const login = await fetch(`${gw}/api/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email, password }) });
  const token = (await login.json()).accessToken;
  const auth = { Authorization: `Bearer ${token}` };
  const status = await (await fetch(`${gw}/api/admin/replay/status`, { headers: auth })).json();
  if (status.state === 'idle' || status.state === 'stopped') {
    const started = await fetch(`${gw}/api/admin/replay/start`, {
      method: 'POST',
      headers: { ...auth, ...json },
      body: JSON.stringify({ datasetId: status.datasetId ?? 'demo-synth', speed: 100 }),
    });
    return `replay was ${status.state}: start answered ${started.status}`;
  }
  if (status.state === 'paused') await fetch(`${gw}/api/admin/replay/resume`, { method: 'POST', headers: auth });
  return `replay is ${status.state}`;
}

/** Counts the page's EventSources and their price events (a wrapper installed before the app starts): window.__es. */
export async function countEventSources(ctx) {
  await ctx.addInitScript(() => {
    const Native = window.EventSource;
    window.__es = { created: 0, open: 0, maxOpen: 0, prices: 0, urls: [] };
    window.EventSource = class extends Native {
      constructor(url, init) {
        super(url, init);
        const s = window.__es;
        s.created++;
        s.open++;
        s.maxOpen = Math.max(s.maxOpen, s.open);
        s.urls.push(String(url));
        this.addEventListener('price', () => s.prices++);
      }
      close() {
        if (!this.__closed) {
          this.__closed = true;
          window.__es.open--;
        }
        super.close();
      }
    };
  });
}
