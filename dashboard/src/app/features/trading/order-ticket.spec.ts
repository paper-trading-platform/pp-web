import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '../../api/ledger/types.gen';
import { SessionService, SessionStatus } from '../../core/session/session.service';
import { OrderTicket } from './order-ticket';
import { OrderRequestBody, OrderService, PlaceResult, UNCERTAIN_NOTICE } from './order.service';

const filled: Order = {
  id: '6f1c0f3e-0000-4000-8000-000000000001',
  type: 'market',
  symbol: 'BTCUSDT',
  side: 'buy',
  quantity: '1.50000000',
  limitPrice: null,
  status: 'filled',
  reservedCash: null,
  reservedQuantity: null,
  fill: {
    id: '6f1c0f3e-0000-4000-8000-000000000002',
    price: '42000.12345678',
    quantity: '1.50000000',
    notional: '63000.185185',
    slippageBps: 5,
    filledAt: '2026-01-02T14:00:00Z',
  },
  rejectReason: null,
  orderVersion: 1,
  createdAt: '2026-01-02T14:00:00Z',
  updatedAt: '2026-01-02T14:00:00Z',
};
const openBuy: Order = {
  ...filled,
  type: 'limit',
  limitPrice: '40000.00000000',
  status: 'open',
  reservedCash: '60000.000000',
  fill: null,
};
const openSell: Order = {
  ...openBuy,
  side: 'sell',
  reservedCash: null,
  reservedQuantity: '1.50000000',
};

const ok = (order: Order, replayed = false): PlaceResult => ({ ok: true, order, replayed });
const definite = (message: string): PlaceResult => ({
  ok: false,
  failure: { kind: 'definite', message },
});
const uncertain: PlaceResult = {
  ok: false,
  failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE },
};
const busy = (retryAfterSeconds?: number): PlaceResult => ({
  ok: false,
  failure: {
    kind: 'busy',
    message: 'Your order is still being processed.',
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  },
});

/** An order service whose answers the test controls. */
class FakeOrders {
  calls: { request: OrderRequestBody; key: string; resolve: (r: PlaceResult) => void }[] = [];
  place(request: OrderRequestBody, key: string) {
    return new Promise<PlaceResult>((resolve) => this.calls.push({ request, key, resolve }));
  }
  get last() {
    return this.calls.at(-1)!;
  }
}

class FakeSession {
  status = signal<SessionStatus>('authenticated');
  isAuthenticated = computed(() => this.status() === 'authenticated');
}

@Component({
  imports: [OrderTicket],
  template: `<app-order-ticket [symbol]="symbol()" />`,
})
class Host {
  symbol = signal('BTCUSDT');
}

@Component({ template: 'elsewhere' })
class Elsewhere {}

describe('OrderTicket', () => {
  let orders: FakeOrders;
  let session: FakeSession;

  async function open() {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'market/:symbol', component: Host },
          { path: 'elsewhere', component: Elsewhere },
        ]),
        { provide: OrderService, useValue: orders },
        { provide: SessionService, useValue: session },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/market/BTCUSDT');
    const el = harness.routeNativeElement as HTMLElement;
    const settle = async (ms = 0) => {
      await vi.advanceTimersByTimeAsync(ms);
      harness.detectChanges();
    };
    await settle();
    const q = <T extends Element = HTMLElement>(selector: string) =>
      el.querySelector(selector) as T | null;
    const field = (selector: string, value: string) => {
      const input = q<HTMLInputElement | HTMLSelectElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input'));
      harness.detectChanges();
    };
    const submitButton = () => q<HTMLButtonElement>('[data-action="submit"]')!;
    const state = () => q('[data-state]')?.getAttribute('data-state');
    const click = async (selector: string) => {
      q<HTMLButtonElement>(selector)!.click();
      await settle();
    };
    return { harness, el, settle, q, field, submitButton, state, click };
  }

  type Opened = Awaited<ReturnType<typeof open>>;

  /** Types a market quantity and presses Submit. */
  async function submitMarket(t: Opened, quantity = '1.5') {
    t.field('#ticket-quantity', quantity);
    await t.click('[data-action="submit"]');
  }

  beforeEach(() => {
    vi.useFakeTimers();
    orders = new FakeOrders();
    session = new FakeSession();
  });
  afterEach(() => vi.useRealTimers());

  describe('who sees the ticket', () => {
    it('a signed-out user sees "Log in to trade", linking to /login with the return URL, and no form', async () => {
      session.status.set('anonymous');
      const { q } = await open();
      const link = q<HTMLAnchorElement>('a[data-action="login"]')!;
      expect(link.textContent).toContain('Log in to trade');
      expect(link.getAttribute('href')).toBe('/login?returnUrl=%2Fmarket%2FBTCUSDT');
      expect(q('form')).toBeNull();
    });

    it('while the session is not known yet, neither the form nor the login link is shown', async () => {
      session.status.set('unknown');
      const { q } = await open();
      expect(q('form')).toBeNull();
      expect(q('a[data-action="login"]')).toBeNull();
    });

    it('a signed-in user sees the form', async () => {
      const { q } = await open();
      expect(q('form')).not.toBeNull();
      expect(q('a[data-action="login"]')).toBeNull();
    });
  });

  describe('idle: the form', () => {
    it('starts as a Buy Market order for the symbol of the page, with Submit disabled', async () => {
      const t = await open();
      expect(t.state()).toBe('idle');
      expect(t.q<HTMLSelectElement>('#ticket-side')!.value).toBe('buy');
      expect(t.q<HTMLSelectElement>('#ticket-type')!.value).toBe('market');
      expect(t.q('h2')!.textContent).toContain('BTCUSDT');
      expect(t.submitButton().disabled).toBe(true);
    });

    it('has the limit price field only for a Limit order', async () => {
      const t = await open();
      expect(t.q('#ticket-price')).toBeNull();
      t.field('#ticket-type', 'limit');
      expect(t.q('#ticket-price')).not.toBeNull();
      t.field('#ticket-type', 'market');
      expect(t.q('#ticket-price')).toBeNull();
    });

    it.each(['0', '0.000000000', '-1', '1e3', '1,5', '.5', '123456789012', 'abc'])(
      'keeps Submit disabled and says why for the quantity %j',
      async (typed) => {
        const t = await open();
        t.field('#ticket-quantity', typed);
        expect(t.submitButton().disabled).toBe(true);
        expect(t.q('[data-part="field-error"]')!.textContent).toContain('quantity');
      },
    );

    it('enables Submit for a good quantity, and for a Limit only with a good price too', async () => {
      const t = await open();
      t.field('#ticket-quantity', '0.5');
      expect(t.submitButton().disabled).toBe(false);
      expect(t.q('[data-part="field-error"]')).toBeNull();
      t.field('#ticket-type', 'limit');
      expect(t.submitButton().disabled).toBe(true); // no price yet
      t.field('#ticket-price', '0');
      expect(t.submitButton().disabled).toBe(true);
      expect(t.q('[data-part="field-error"]')!.textContent).toContain('price');
      t.field('#ticket-price', '40000.5');
      expect(t.submitButton().disabled).toBe(false);
    });

    it('does not send anything when an invalid form is submitted', async () => {
      const t = await open();
      t.field('#ticket-quantity', '0');
      t.q<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await t.settle();
      expect(orders.calls).toHaveLength(0);
    });
  });

  describe('what is sent', () => {
    it('a market order: the symbol of the page, the side and the padded quantity, all strings', async () => {
      const t = await open();
      t.field('#ticket-side', 'sell');
      await submitMarket(t, '00012.3');
      expect(orders.calls).toHaveLength(1);
      expect(orders.last.request).toEqual({
        type: 'market',
        symbol: 'BTCUSDT',
        side: 'sell',
        quantity: '12.30000000',
      });
      for (const value of Object.values(orders.last.request)) expect(typeof value).toBe('string');
    });

    it('a limit order: the padded limit price too, all strings', async () => {
      const t = await open();
      t.field('#ticket-type', 'limit');
      t.field('#ticket-quantity', '99999999999');
      t.field('#ticket-price', '40000.5');
      await t.click('[data-action="submit"]');
      expect(orders.last.request).toEqual({
        type: 'limit',
        symbol: 'BTCUSDT',
        side: 'buy',
        quantity: '99999999999.00000000',
        limitPrice: '40000.50000000',
      });
      for (const value of Object.values(orders.last.request)) expect(typeof value).toBe('string');
    });

    it('a market order never carries a limit price, even if one was typed before switching back', async () => {
      const t = await open();
      t.field('#ticket-type', 'limit');
      t.field('#ticket-price', '40000');
      t.field('#ticket-type', 'market');
      await submitMarket(t);
      expect('limitPrice' in orders.last.request).toBe(false);
    });
  });

  describe('submitting', () => {
    it('shows the submitting state, disables Submit and the fields, and a double click sends one request', async () => {
      const t = await open();
      t.field('#ticket-quantity', '1');
      await t.click('[data-action="submit"]');
      expect(t.state()).toBe('submitting');
      expect(t.submitButton().disabled).toBe(true);
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.disabled).toBe(true);
      t.submitButton().click(); // the second click of a double click
      await t.settle();
      expect(orders.calls).toHaveLength(1);
    });

    it('sends one request even for two clicks before the screen is redrawn', async () => {
      const t = await open();
      t.field('#ticket-quantity', '1');
      t.submitButton().click();
      t.submitButton().click();
      await t.settle();
      expect(orders.calls).toHaveLength(1);
    });
  });

  describe('success', () => {
    it('a filled market order shows the fill as the server sent it, and clears only the quantity', async () => {
      const t = await open();
      t.field('#ticket-side', 'sell');
      t.field('#ticket-type', 'limit');
      t.field('#ticket-price', '40000');
      t.field('#ticket-quantity', '1.5');
      await t.click('[data-action="submit"]');
      orders.last.resolve(ok(filled));
      await t.settle();
      expect(t.state()).toBe('success');
      const text = t.q('[data-part="result"]')!.textContent!;
      expect(text).toContain('Filled');
      expect(text).toContain('42000.12345678'); // price
      expect(text).toContain('1.50000000'); // quantity
      expect(text).toContain('63000.185185'); // notional
      expect(text).toContain('USD');
      expect(text).toContain('5 bps'); // slippage
      expect(text).not.toContain('already placed earlier');
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.value).toBe('');
      expect(t.q<HTMLSelectElement>('#ticket-side')!.value).toBe('sell');
      expect(t.q<HTMLSelectElement>('#ticket-type')!.value).toBe('limit');
      expect(t.q<HTMLInputElement>('#ticket-price')!.value).toBe('40000');
      expect(t.submitButton().disabled).toBe(true); // the quantity is empty again
    });

    it('an open limit buy shows "Open" and the reserved cash', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(ok(openBuy));
      await t.settle();
      const text = t.q('[data-part="result"]')!.textContent!;
      expect(text).toContain('Open');
      expect(text).toContain('60000.000000');
      expect(text).toContain('USD');
      expect(text).not.toContain('Filled');
    });

    it('an open limit sell shows "Open" and the reserved quantity', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(ok(openSell));
      await t.settle();
      const text = t.q('[data-part="result"]')!.textContent!;
      expect(text).toContain('Open');
      expect(text).toContain('1.50000000');
      expect(text).toContain('BTCUSDT');
    });

    it('a replayed answer adds "(already placed earlier)"', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(ok(filled, true));
      await t.settle();
      expect(t.q('[data-part="result"]')!.textContent).toContain('(already placed earlier)');
    });

    it('a rejected or cancelled order shows its status, not "Filled"', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(ok({ ...filled, status: 'rejected', fill: null, rejectReason: 'x' }));
      await t.settle();
      const text = t.q('[data-part="result"]')!.textContent!;
      expect(text).toContain('Rejected');
      expect(text).not.toContain('Filled');
    });

    it('a new Submit after a success sends a new key', async () => {
      const t = await open();
      await submitMarket(t);
      const first = orders.last.key;
      orders.last.resolve(ok(filled));
      await t.settle();
      await submitMarket(t, '2');
      expect(orders.calls).toHaveLength(2);
      expect(orders.last.key).not.toBe(first);
    });
  });

  describe('definite error', () => {
    it('shows the message, unlocks the form and keeps what was typed', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(definite('Not enough cash for this order.'));
      await t.settle();
      expect(t.state()).toBe('error');
      expect(t.q('[role="alert"]')!.textContent).toContain('Not enough cash for this order.');
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.disabled).toBe(false);
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.value).toBe('1.5');
      expect(t.submitButton().disabled).toBe(false);
    });

    it('a definite answer ends the attempt: the next Submit sends a new key', async () => {
      const t = await open();
      await submitMarket(t);
      const first = orders.last.key;
      orders.last.resolve(definite('Not enough cash for this order.'));
      await t.settle();
      await t.click('[data-action="submit"]');
      expect(orders.calls).toHaveLength(2);
      expect(orders.last.key).not.toBe(first);
    });

    it('the message goes away when the next attempt starts', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(definite('Not enough cash for this order.'));
      await t.settle();
      await t.click('[data-action="submit"]');
      expect(t.q('[role="alert"]')).toBeNull();
      expect(t.state()).toBe('submitting');
    });
  });

  describe('uncertain: the order may have been placed', () => {
    async function toUncertain() {
      const t = await open();
      t.field('#ticket-side', 'sell');
      await submitMarket(t, '2.5');
      orders.last.resolve(uncertain);
      await t.settle();
      return t;
    }

    it('shows the notice, Retry and Discard, locks the fields and hides Submit', async () => {
      const t = await toUncertain();
      expect(t.state()).toBe('uncertain');
      expect(t.q('[data-part="notice"]')!.textContent).toContain(UNCERTAIN_NOTICE);
      expect(t.q('[data-action="retry"]')).not.toBeNull();
      expect(t.q('[data-action="discard"]')).not.toBeNull();
      expect(t.q('[data-action="submit"]')).toBeNull();
      for (const id of ['#ticket-side', '#ticket-type', '#ticket-quantity'])
        expect(t.q<HTMLInputElement>(id)!.disabled).toBe(true);
    });

    it('Retry sends the same key and the same body', async () => {
      const t = await toUncertain();
      const first = orders.last;
      await t.click('[data-action="retry"]');
      expect(orders.calls).toHaveLength(2);
      expect(orders.last.key).toBe(first.key);
      expect(orders.last.request).toEqual(first.request);
      expect(t.state()).toBe('submitting');
    });

    it('a second failure to answer keeps the attempt: Retry again sends the same key', async () => {
      const t = await toUncertain();
      const key = orders.last.key;
      await t.click('[data-action="retry"]');
      orders.last.resolve(uncertain);
      await t.settle();
      expect(t.state()).toBe('uncertain');
      await t.click('[data-action="retry"]');
      expect(orders.calls).toHaveLength(3);
      expect(orders.calls.map((c) => c.key)).toEqual([key, key, key]);
    });

    it('a retry that is answered shows the success (replayed) and ends the attempt', async () => {
      const t = await toUncertain();
      const key = orders.last.key;
      await t.click('[data-action="retry"]');
      orders.last.resolve(ok(filled, true));
      await t.settle();
      expect(t.state()).toBe('success');
      expect(t.q('[data-part="result"]')!.textContent).toContain('(already placed earlier)');
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.disabled).toBe(false);
      await submitMarket(t, '1');
      expect(orders.last.key).not.toBe(key);
    });

    it('a retry that gets a definite answer ends the attempt too', async () => {
      const t = await toUncertain();
      const key = orders.last.key;
      await t.click('[data-action="retry"]');
      orders.last.resolve(definite('Not enough cash for this order.'));
      await t.settle();
      expect(t.state()).toBe('error');
      await t.click('[data-action="submit"]');
      expect(orders.last.key).not.toBe(key);
    });

    it('Discard unlocks the form, keeps the notice, and the next Submit sends a new key', async () => {
      const t = await toUncertain();
      const key = orders.last.key;
      await t.click('[data-action="discard"]');
      expect(t.state()).toBe('idle');
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.disabled).toBe(false);
      expect(t.q('[data-part="notice"]')!.textContent).toContain(UNCERTAIN_NOTICE);
      expect(orders.calls).toHaveLength(1); // discarding sends nothing
      await t.click('[data-action="submit"]');
      expect(orders.calls).toHaveLength(2);
      expect(orders.last.key).not.toBe(key);
    });

    it('Retry cannot be clicked twice for one request', async () => {
      const t = await toUncertain();
      t.q<HTMLButtonElement>('[data-action="retry"]')!.click();
      t.q<HTMLButtonElement>('[data-action="retry"]')!.click();
      await t.settle();
      expect(orders.calls).toHaveLength(2);
    });
  });

  describe('busy: the same key is still being processed', () => {
    async function toBusy(retryAfter?: number) {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(busy(retryAfter));
      await t.settle();
      return t;
    }

    it('shows the busy state, then retries by itself with the same key and body after Retry-After', async () => {
      const t = await toBusy(2);
      const first = orders.last;
      expect(t.state()).toBe('busy');
      expect(t.q('[data-part="notice"]')!.textContent).toContain(
        'Your order is still being processed.',
      );
      await t.settle(1999);
      expect(orders.calls).toHaveLength(1);
      await t.settle(1);
      expect(orders.calls).toHaveLength(2);
      expect(orders.last.key).toBe(first.key);
      expect(orders.last.request).toEqual(first.request);
      expect(t.state()).toBe('submitting');
    });

    it('waits 1 second when Retry-After is missing, and at most 5 when it is large', async () => {
      const t = await toBusy();
      await t.settle(999);
      expect(orders.calls).toHaveLength(1);
      await t.settle(1);
      expect(orders.calls).toHaveLength(2);
      orders.last.resolve(busy(60));
      await t.settle();
      await t.settle(4999);
      expect(orders.calls).toHaveLength(2);
      await t.settle(1);
      expect(orders.calls).toHaveLength(3);
    });

    it('a retry that is answered ends the busy state with the success', async () => {
      const t = await toBusy(1);
      await t.settle(1000);
      orders.last.resolve(ok(filled, true));
      await t.settle();
      expect(t.state()).toBe('success');
    });

    it('retries at most 3 times by itself, then offers Retry with the same key', async () => {
      const t = await toBusy(1);
      const key = orders.last.key;
      for (let retry = 1; retry <= 3; retry++) {
        await t.settle(1000);
        expect(orders.calls).toHaveLength(1 + retry);
        orders.last.resolve(busy(1));
        await t.settle();
      }
      expect(t.state()).toBe('busy');
      expect(t.q('[data-part="notice"]')!.textContent).toContain('Still processing');
      expect(t.q('[data-action="retry"]')).not.toBeNull();
      await t.settle(60_000);
      expect(orders.calls).toHaveLength(4); // nothing more by itself
      await t.click('[data-action="retry"]');
      expect(orders.calls).toHaveLength(5);
      expect(orders.calls.every((c) => c.key === key)).toBe(true);
    });

    it('a Retry-After of 0 still waits 1 second: never a burst of retries (review finding)', async () => {
      const t = await toBusy(0);
      await t.settle(999);
      expect(orders.calls).toHaveLength(1);
      await t.settle(1);
      expect(orders.calls).toHaveLength(2);
    });

    it('after the automatic retries, Discard unlocks the form with the may-have-been-placed notice, and the next Submit sends a new key', async () => {
      const t = await toBusy(1);
      const key = orders.last.key;
      for (let retry = 1; retry <= 3; retry++) {
        await t.settle(1000);
        orders.last.resolve(busy(1));
        await t.settle();
      }
      expect(t.q('[data-action="discard"]')).not.toBeNull();
      await t.click('[data-action="discard"]');
      expect(t.state()).toBe('idle');
      expect(t.q('[data-part="notice"]')!.textContent).toBe(UNCERTAIN_NOTICE);
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.disabled).toBe(false);
      t.field('#ticket-quantity', '1');
      await t.click('[data-action="submit"]');
      expect(orders.last.key).not.toBe(key);
    });

    it('offers no Discard while an automatic retry is on its way', async () => {
      const t = await toBusy(2);
      expect(t.q('[data-action="discard"]')).toBeNull();
    });

    it('locks the fields while the order is still processing', async () => {
      const t = await toBusy(1);
      expect(t.q<HTMLInputElement>('#ticket-quantity')!.disabled).toBe(true);
      expect(t.q('[data-action="submit"]')).toBeNull();
    });
  });

  describe('leaving the page', () => {
    it('cancels the 409 wait: nothing is sent afterwards', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(busy(2));
      await t.settle();
      await t.harness.navigateByUrl('/elsewhere');
      await t.settle(10_000);
      expect(orders.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('an answer that arrives after leaving starts no wait', async () => {
      const t = await open();
      await submitMarket(t);
      await t.harness.navigateByUrl('/elsewhere');
      orders.last.resolve(busy(1));
      await t.settle(10_000);
      expect(orders.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('another symbol', () => {
    it('a request still out when the symbol changes leaves the may-have-been-placed notice', async () => {
      const t = await open();
      await submitMarket(t);
      expect(t.state()).toBe('submitting');
      (t.harness.routeDebugElement!.componentInstance as Host).symbol.set('ETHUSDT');
      await t.settle();
      expect(t.state()).toBe('idle');
      expect(t.q('[data-part="notice"]')!.textContent).toBe(UNCERTAIN_NOTICE);
    });

    it('a symbol change after a definite answer shows no notice', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(definite('Not enough cash for this order.'));
      await t.settle();
      (t.harness.routeDebugElement!.componentInstance as Host).symbol.set('ETHUSDT');
      await t.settle();
      expect(t.q('[data-part="notice"]')).toBeNull();
    });

    it('drops an attempt that belongs to the symbol of before', async () => {
      const t = await open();
      await submitMarket(t);
      orders.last.resolve(uncertain);
      await t.settle();
      expect(t.state()).toBe('uncertain');
      (t.harness.routeDebugElement!.componentInstance as Host).symbol.set('ETHUSDT');
      await t.settle();
      expect(t.state()).toBe('idle');
      expect(t.q('[data-part="notice"]')!.textContent).toBe(UNCERTAIN_NOTICE); // not dropped silently (review finding)
      expect(t.q('h2')!.textContent).toContain('ETHUSDT');
      t.field('#ticket-quantity', '1');
      await t.click('[data-action="submit"]');
      expect(orders.last.request).toMatchObject({ symbol: 'ETHUSDT' });
    });
  });
});
