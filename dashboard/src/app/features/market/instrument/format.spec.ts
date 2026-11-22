import { describe, expect, it } from 'vitest';
import { applyLatest, barToChart, intervalSeconds, price8ToNumber } from './format';

const bar = (start: string, o: string, h: string, l: string, c: string, final = true) => ({
  start,
  open: o,
  high: h,
  low: l,
  close: c,
  volume: '1.00000000',
  tradeCount: 1,
  final,
});

describe('price8ToNumber: the one place where a decimal string becomes a number, for the chart only', () => {
  it('converts 8-decimal strings', () => {
    expect(price8ToNumber('65432.10987654')).toBeCloseTo(65432.10987654, 8);
    expect(price8ToNumber('0.00000001')).toBe(1e-8);
    expect(price8ToNumber('100.00000000')).toBe(100);
  });
  it('keeps the largest realistic prices exact enough to draw', () => {
    expect(price8ToNumber('99999999.99999999')).toBeCloseTo(99999999.99999999, 6);
  });
});

describe('barToChart', () => {
  it('uses UTC seconds for the time and numbers for the prices', () => {
    expect(
      barToChart(
        bar('2026-01-02T14:30:00Z', '1.50000000', '2.00000000', '1.00000000', '1.75000000'),
      ),
    ).toEqual({
      time: Date.UTC(2026, 0, 2, 14, 30) / 1000,
      open: 1.5,
      high: 2,
      low: 1,
      close: 1.75,
    });
  });
});

describe('intervalSeconds', () => {
  it('knows the three intervals', () => {
    expect([intervalSeconds('1m'), intervalSeconds('5m'), intervalSeconds('1d')]).toEqual([
      60, 300, 86400,
    ]);
  });
});

describe('applyLatest: what a latest price does to the newest bar', () => {
  const open = bar(
    '2026-01-02T14:30:00Z',
    '10.00000000',
    '12.00000000',
    '9.00000000',
    '11.00000000',
    false,
  );
  const tsIn = (iso: string) => Date.parse(iso) * 1000;

  it('a price inside the open bar changes its close', () => {
    const r = applyLatest(
      [open],
      { price: '11.50000000', tsUs: tsIn('2026-01-02T14:30:40Z') },
      '1m',
    );
    expect(r.action).toBe('update');
    if (r.action === 'update')
      expect(r.bar).toMatchObject({ open: 10, high: 12, low: 9, close: 11.5 });
  });
  it('extends the high when the price is above it', () => {
    const r = applyLatest(
      [open],
      { price: '13.00000000', tsUs: tsIn('2026-01-02T14:30:40Z') },
      '1m',
    );
    if (r.action === 'update') expect(r.bar).toMatchObject({ high: 13, low: 9, close: 13 });
    else throw new Error('no update');
  });
  it('extends the low when the price is below it', () => {
    const r = applyLatest(
      [open],
      { price: '8.00000000', tsUs: tsIn('2026-01-02T14:30:40Z') },
      '1m',
    );
    if (r.action === 'update') expect(r.bar).toMatchObject({ high: 12, low: 8, close: 8 });
    else throw new Error('no update');
  });
  it('a price in a later bucket means the newest page must be fetched again', () => {
    expect(
      applyLatest([open], { price: '11.00000000', tsUs: tsIn('2026-01-02T14:31:00Z') }, '1m')
        .action,
    ).toBe('refetch');
    expect(
      applyLatest([open], { price: '11.00000000', tsUs: tsIn('2026-01-02T14:34:59Z') }, '5m')
        .action,
    ).toBe('update'); // still the 14:30 five-minute bucket
    expect(
      applyLatest([open], { price: '11.00000000', tsUs: tsIn('2026-01-02T14:35:00Z') }, '5m')
        .action,
    ).toBe('refetch');
  });
  it('a price older than the newest bar changes nothing', () => {
    expect(
      applyLatest([open], { price: '99.00000000', tsUs: tsIn('2026-01-02T14:29:59Z') }, '1m')
        .action,
    ).toBe('none');
  });
  it('a newest bar that is final is never updated, a later price refetches', () => {
    const closed = { ...open, final: true };
    expect(
      applyLatest([closed], { price: '11.00000000', tsUs: tsIn('2026-01-02T14:30:40Z') }, '1m')
        .action,
    ).toBe('none');
    expect(
      applyLatest([closed], { price: '11.00000000', tsUs: tsIn('2026-01-02T14:31:10Z') }, '1m')
        .action,
    ).toBe('refetch');
  });
  it('with no bars yet, any price means fetch', () => {
    expect(applyLatest([], { price: '1.00000000', tsUs: 5_000_000 }, '1m').action).toBe('refetch');
  });
});
