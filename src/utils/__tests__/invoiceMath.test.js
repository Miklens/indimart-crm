import { describe, it, expect } from 'vitest';
import { calculateInvoiceTotals } from '../invoiceMath';

describe('calculateInvoiceTotals (paise-accurate GST rounding)', () => {
  it('avoids floating-point drift on fractional quantities and prices (e.g. 0.1 + 0.2)', () => {
    const items = [
      { name: 'Item A', qty: 0.3, price: 33.33, gst: '5' },   // base 10.00, tax 0.50
      { name: 'Item B', qty: 1.5, price: 19.99, gst: '12' },  // base 29.99, tax 3.60
      { name: 'Item C', qty: 0.7, price: 14.29, gst: '18' },  // base 10.00, tax 1.80
    ];

    const res = calculateInvoiceTotals(items, 50.25, 18);
    expect(res.subtotal).toBe(49.99);
    expect(res.taxGroups[5]).toBe(0.5);
    expect(res.taxGroups[12]).toBe(3.6);
    expect(res.taxGroups[18]).toBe(10.85); // 1.80 + 9.05 (freight tax)
    expect(res.totalTax).toBe(14.95);
    expect(res.rawTotal).toBe(115.19);
    expect(res.autoRoundOff).toBe(-0.19);
    expect(res.grandTotal).toBe(115);
  });

  it('respects explicit roundOffOverride including 0 without NaN', () => {
    const items = [{ name: 'Item', qty: 2, price: 100.3, gst: '5' }]; // base 200.60, tax 10.03, raw 210.63
    const res = calculateInvoiceTotals(items, 0, 0, 0);
    expect(res.subtotal).toBe(200.6);
    expect(res.totalTax).toBe(10.03);
    expect(res.rawTotal).toBe(210.63);
    expect(res.roundOff).toBe(0);
    expect(res.grandTotal).toBe(210.63);
  });
});
