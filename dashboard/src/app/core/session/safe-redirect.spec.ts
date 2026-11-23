import { DEFAULT_LANDING, safeReturnUrl } from './safe-redirect';

describe('safeReturnUrl', () => {
  it.each(['/market', '/market/BTCUSDT', '/account', '/market?x=1&y=2', '/market/BTC%20USDT'])(
    'keeps the local path %s',
    (value) => {
      expect(safeReturnUrl(value)).toBe(value);
    },
  );

  it.each([
    ['a host after two slashes', '//evil.test'],
    ['a host after two slashes and a path', '//evil.test/market'],
    ['an absolute URL', 'https://evil.test'],
    ['an absolute URL with a slash first', '/https://evil.test'],
    ['a backslash trick', '/\\evil.test'],
    ['a backslash inside', '/market\\..\\evil'],
    ['a javascript URL', 'javascript:alert(1)'],
    ['a data URL', 'data:text/html,<script>alert(1)</script>'],
    ['an empty string', ''],
    ['no leading slash', 'market'],
    ['an encoded double slash', '/%2F%2Fevil.test'],
    ['an encoded backslash', '/%5Cevil.test'],
    ['a scheme after an encoded slash', '/%2Fjavascript:alert(1)'],
    ['a control character', '/market\n//evil.test'],
    ['a null byte', '/market\u0000'],
    ['a bad escape', '/%E0%A4%A'],
    ['a very long value', '/' + 'a'.repeat(3000)],
  ])('falls back for %s', (_name, value) => {
    expect(safeReturnUrl(value)).toBe(DEFAULT_LANDING);
  });

  it.each([null, undefined, 5, {}, ['/market']])('falls back for a non-string (%s)', (value) => {
    expect(safeReturnUrl(value)).toBe(DEFAULT_LANDING);
  });
});
