const TYPED = /^[0-9]+(\.[0-9]{1,8})?$/;
const MAX_INTEGER_DIGITS = 11;

/**
 * The typed quantity or price as the contract string (`^(0|[1-9][0-9]{0,10})\.[0-9]{8}$`, above zero), or null when it is not one.
 * String operations only: a number would round an 11-digit quantity (E11.7, D2). Surrounding spaces are ignored; a sign, an exponent, a
 * separator, a missing integer part and more than 8 decimals are refused.
 */
export function normalizeDecimal(text: string): string | null {
  const typed = text.trim();
  if (!TYPED.test(typed)) return null;
  const [whole, fraction = ''] = typed.split('.');
  const integer = whole.replace(/^0+(?=[0-9])/, ''); // leading zeros go, one 0 stays
  if (integer.length > MAX_INTEGER_DIGITS) return null;
  const padded = fraction.padEnd(8, '0');
  if (/^0*$/.test(integer + padded)) return null; // above zero
  return `${integer}.${padded}`;
}
