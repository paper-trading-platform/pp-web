/** Where the app goes when nothing sensible was asked for. */
export const DEFAULT_LANDING = '/market';

function hasBackslashOrControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x5c || code <= 0x1f || code === 0x7f) return true; // a backslash, or a control character
  }
  return false;
}

/**
 * A return URL is followed only if it is a path of this app: it starts with exactly one `/`, and holds no scheme, host, backslash,
 * control character or encoded variant of those. Anything else (`//evil.test`, `https://evil.test`, `/\evil`, `javascript:...`)
 * becomes the default landing page, so a link to the login page cannot send the visitor to another site after sign-in.
 */
export function safeReturnUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000)
    return DEFAULT_LANDING;
  if (!value.startsWith('/') || value.startsWith('//')) return DEFAULT_LANDING;
  if (hasBackslashOrControl(value)) return DEFAULT_LANDING;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return DEFAULT_LANDING;
  }
  // after decoding it must still be a path of this app (an encoded `%2F` or `%5C` right after the first slash would not be)
  if (
    decoded.startsWith('//') ||
    hasBackslashOrControl(decoded) ||
    /^\/*[a-z][a-z0-9+.-]*:/i.test(decoded)
  )
    return DEFAULT_LANDING;
  return value;
}
