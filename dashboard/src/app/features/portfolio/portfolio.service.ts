import { Injectable } from '@angular/core';
import { getAccount, getHistory, getRealizedPnl, listPositions } from '../../api/ledger/sdk.gen';
import type { Account, HistoryPage, PositionList, RealizedPnl } from '../../api/ledger/types.gen';

export const SESSION_ENDED = 'Your session ended. Log in again.';
export const GENERIC_FAILURE = 'The portfolio could not be loaded. Try again.';

/** The history page size (the contract allows 1 to 100). */
export const HISTORY_PAGE_SIZE = 50;

export type Sign = 'negative' | 'zero' | 'positive';

/**
 * The sign of a money string (D3), decided by the characters and never by a number: no digit from 1 to 9 means zero (`0.000000` and
 * `-0.000000` alike), else a `-` prefix means negative, else positive.
 */
export function signOf(value: string): Sign {
  if (!/[1-9]/.test(value)) return 'zero';
  return value.startsWith('-') ? 'negative' : 'positive';
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/**
 * One function from an answer to the sentence the user reads: a 401 says the session ended, a 4xx problem shows its `title`, and
 * anything else (a 5xx, no answer, a body that cannot be read) is one plain sentence. No raw body ever reaches the screen.
 */
export function failureMessage(status: number | undefined, problem: unknown): string {
  if (status === 401) return SESSION_ENDED;
  if (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    problem &&
    typeof problem === 'object'
  ) {
    return text((problem as { title?: unknown }).title) ?? GENERIC_FAILURE;
  }
  return GENERIC_FAILURE;
}

interface Answer {
  data?: unknown;
  error?: unknown;
  response?: { status?: number };
}

/**
 * The four portfolio reads through the generated ledger client. Each resolves with the body exactly as the server sent it (money stays
 * a string, nothing is computed here) or rejects with an Error whose message is ready to show. The user is the session's: the
 * interceptor adds the token and nothing here names a user.
 */
@Injectable({ providedIn: 'root' })
export class PortfolioService {
  summary(): Promise<Account> {
    return this.read<Account>(() => getAccount() as Promise<Answer>);
  }

  positions(): Promise<PositionList> {
    return this.read<PositionList>(() => listPositions() as Promise<Answer>);
  }

  realized(): Promise<RealizedPnl> {
    return this.read<RealizedPnl>(() => getRealizedPnl() as Promise<Answer>);
  }

  /** One page of fills, newest first. The cursor is opaque: it is passed on exactly as the previous page gave it. */
  history(cursor?: string): Promise<HistoryPage> {
    return this.read<HistoryPage>(
      () =>
        getHistory({
          query:
            cursor === undefined
              ? { limit: HISTORY_PAGE_SIZE }
              : { limit: HISTORY_PAGE_SIZE, cursor },
        }) as Promise<Answer>,
    );
  }

  private async read<T>(call: () => Promise<Answer>): Promise<T> {
    let answer: Answer;
    try {
      answer = await call();
    } catch {
      throw new Error(GENERIC_FAILURE);
    }
    const status = answer.response?.status;
    if (!answer.error && status !== undefined && status >= 200 && status < 300) {
      if (answer.data && typeof answer.data === 'object') return answer.data as T;
      throw new Error(GENERIC_FAILURE);
    }
    throw new Error(failureMessage(status, answer.error));
  }
}
