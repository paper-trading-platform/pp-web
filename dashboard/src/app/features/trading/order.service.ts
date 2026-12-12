import { Injectable } from '@angular/core';
import { placeOrder } from '../../api/ledger/sdk.gen';
import type { Order, OrderRequest } from '../../api/ledger/types.gen';

export type OrderRequestBody = OrderRequest;

/**
 * Why an order call did not give an order:
 * - definite: the order was not placed (400, 401, 403, 422, 429, any other 4xx);
 * - busy: the same key is still being processed (409);
 * - uncertain: the order may have been placed (network error, timeout, 5xx, and any status outside 4xx, such as a 2xx whose body
 *   cannot be read: the ledger may have committed it).
 */
export interface OrderFailure {
  kind: 'definite' | 'busy' | 'uncertain';
  message: string;
  retryAfterSeconds?: number;
}

export type PlaceResult =
  { ok: true; order: Order; replayed: boolean } | { ok: false; failure: OrderFailure };

export const UNCERTAIN_NOTICE =
  'Your last order may have been placed. Check your orders before placing it again.';

const BUSY_MESSAGE = 'Your order is still being processed.';

// One sentence for each 422 type of the contract (`type` is a URN: the code is its last part).
const UNPROCESSABLE: Record<string, string> = {
  'insufficient-cash': 'Not enough cash for this order.',
  'insufficient-position': 'Not enough of this asset to sell that quantity.',
  'unknown-symbol': 'This symbol does not exist.',
  'instrument-disabled': 'Trading is switched off for this instrument.',
  'invalid-tick-size': "The limit price does not fit the instrument's price step.",
  'no-price': 'There is no price for this symbol yet. Try again in a moment.',
  'idempotency-key-reused':
    'This order key was already used for a different order. Submit the order again.',
};

interface ProblemShape {
  type?: unknown;
  title?: unknown;
  detail?: unknown;
  errors?: unknown;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

function firstError(errors: unknown): string | null {
  if (!errors || typeof errors !== 'object') return null;
  for (const messages of Object.values(errors as Record<string, unknown>)) {
    if (Array.isArray(messages) && typeof messages[0] === 'string') return messages[0];
  }
  return null;
}

function seconds(header: string | null | undefined): number | undefined {
  return header && /^[0-9]{1,6}$/.test(header.trim()) ? parseInt(header.trim(), 10) : undefined;
}

/**
 * One function from an answer to the sentence the user reads (D3). Only the status, the problem's `type`, `title`, `detail` and `errors`
 * and the Retry-After header are used: no raw body, stack or token reaches the screen.
 */
export function failureOf(
  status: number | undefined,
  problem: unknown,
  retryAfter: string | null | undefined,
): OrderFailure {
  const p = (problem && typeof problem === 'object' ? problem : {}) as ProblemShape;
  const after = seconds(retryAfter);
  const withAfter = (failure: OrderFailure): OrderFailure =>
    after === undefined ? failure : { ...failure, retryAfterSeconds: after };

  // only a 4xx says the order was not placed; anything else (no answer, 1xx to 3xx, 5xx) may hide a committed order
  if (status === undefined || status < 400 || status >= 500)
    return { kind: 'uncertain', message: UNCERTAIN_NOTICE };
  if (status === 409) return withAfter({ kind: 'busy', message: BUSY_MESSAGE });
  if (status === 401) return { kind: 'definite', message: 'Your session ended. Log in again.' };
  if (status === 403)
    return { kind: 'definite', message: "Your account can't place orders right now." };
  if (status === 429)
    return withAfter({
      kind: 'definite',
      message:
        after === undefined
          ? 'Too many orders. Try again in a moment.'
          : `Too many orders. Try again in ${after} seconds.`,
    });
  if (status === 422) {
    const code = (text(p.type) ?? '').split(':').pop() ?? '';
    return {
      kind: 'definite',
      message:
        text(p.detail) ?? UNPROCESSABLE[code] ?? text(p.title) ?? 'The order was not placed.',
    };
  }
  if (status === 400)
    return { kind: 'definite', message: firstError(p.errors) ?? 'The order is not valid.' };
  return { kind: 'definite', message: text(p.title) ?? 'The order was not placed.' };
}

/** A new idempotency key: a random UUID. `randomUUID` exists only in secure contexts, so a plain-http page falls back to random bytes. */
export function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

interface Answer {
  data?: unknown;
  error?: unknown;
  response?: { status?: number; headers?: { get(name: string): string | null } };
}

/**
 * Places an order through the generated ledger client. It never throws: the answer is the order or a typed failure. The key is the
 * caller's: the same key and the same body on a retry of one attempt, which is what makes a retry safe (the ledger replays it).
 */
@Injectable({ providedIn: 'root' })
export class OrderService {
  /** No answer within this time is uncertain: the user can Retry with the same key (a request still running gets a 409, busy). */
  timeoutMs = 30_000;

  async place(request: OrderRequestBody, key: string): Promise<PlaceResult> {
    let answer: Answer | 'timeout';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      answer = await Promise.race([
        placeOrder({ body: request, headers: { 'Idempotency-Key': key } }) as Promise<Answer>,
        new Promise<'timeout'>(
          (resolve) => (timer = setTimeout(() => resolve('timeout'), this.timeoutMs)),
        ),
      ]);
    } catch {
      return { ok: false, failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE } };
    } finally {
      clearTimeout(timer);
    }
    if (answer === 'timeout')
      return { ok: false, failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE } };
    const status = answer.response?.status;
    const headers = answer.response?.headers;
    if (!answer.error && status !== undefined && status >= 200 && status < 300) {
      const order = answer.data as Order | null | undefined;
      if (!order || typeof order !== 'object')
        return { ok: false, failure: { kind: 'uncertain', message: UNCERTAIN_NOTICE } };
      return {
        ok: true,
        order,
        replayed: status === 200 && headers?.get('Idempotent-Replayed') === 'true',
      };
    }
    return { ok: false, failure: failureOf(status, answer.error, headers?.get('Retry-After')) };
  }
}
