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
