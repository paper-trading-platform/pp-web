import { describe, expect, it } from 'vitest';
import { normalizeDecimal } from './decimal';

describe('normalizeDecimal: the typed quantity or price, as the contract string', () => {
  it.each([
    ['1', '1.00000000'],
    ['0.5', '0.50000000'],
    ['00012.30000000', '12.30000000'],
    ['12.3', '12.30000000'],
    ['0.00000001', '0.00000001'],
    ['10', '10.00000000'],
    ['  2.5 ', '2.50000000'], // surrounding spaces are not part of the number
  ])('accepts %s as %s', (typed, expected) => {
    expect(normalizeDecimal(typed)).toBe(expected);
  });

  it.each([
    ['0'],
    ['000'],
    ['0.0'],
    ['0.000000000'], // nine decimals and zero
    ['00.00000000'],
    ['-1'],
    ['+1'],
    ['1e3'],
    ['1E3'],
    ['1,5'],
    ['1 000'],
    ['.5'],
    ['5.'],
    ['1.123456789'], // nine decimals
    ['123456789012'], // 12 integer digits
    ['0x10'],
    ['abc'],
    [''],
    ['   '],
  ])('refuses %j', (typed) => {
    expect(normalizeDecimal(typed)).toBeNull();
  });

  it('keeps 11 integer digits exactly, with no float rounding', () => {
    expect(normalizeDecimal('12345678901')).toBe('12345678901.00000000');
    expect(normalizeDecimal('99999999999.12345678')).toBe('99999999999.12345678');
    expect(normalizeDecimal('00012345678901.1')).toBe('12345678901.10000000');
  });

  it('counts the integer digits after the leading zeros are stripped', () => {
    expect(normalizeDecimal('100000000000')).toBeNull();
    expect(normalizeDecimal('0100000000000')).toBeNull(); // 12 digits after the zero
    expect(normalizeDecimal('0099999999999')).toBe('99999999999.00000000'); // 11 digits after the zeros
  });

  it('matches the contract pattern for every accepted value', () => {
    const contract = /^(0|[1-9][0-9]{0,10})\.[0-9]{8}$/;
    for (const typed of ['1', '0.5', '00012.3', '99999999999', '0.00000001', '7.1234567']) {
      expect(normalizeDecimal(typed)).toMatch(contract);
    }
  });
});
