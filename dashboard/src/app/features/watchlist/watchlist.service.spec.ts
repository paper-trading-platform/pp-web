import { describe, expect, it } from 'vitest';
import { messageOf } from './watchlist.service';

describe('messageOf: what the user is told about a failed call', () => {
  it('uses the first message of a 400 for a field', () => {
    expect(
      messageOf({
        title: 'The request is not valid',
        errors: { symbols: ['unknown symbols: NOPE'] },
      }),
    ).toBe('symbols: unknown symbols: NOPE');
  });
  it('says what the limit is when the 10 lists are used up', () => {
    expect(
      messageOf({ type: 'urn:pptrade:problem:limit-reached', title: 'Too many watchlists' }),
    ).toBe('You can have at most 10 watchlists.');
  });
  it('uses the title of any other problem, and a plain sentence for nothing', () => {
    expect(messageOf({ title: 'Not found' })).toBe('Not found');
    expect(messageOf(undefined)).toBe('Something went wrong');
    expect(messageOf({ title: 42 })).toBe('Something went wrong');
  });
});
