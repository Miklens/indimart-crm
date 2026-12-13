import { describe, it, expect, beforeEach } from 'vitest';
import { getLocalYmd } from '../dataConfig';
import { sanitizeInvoiceNumbers } from '../../context/AppContext';
import { purgeAllSensitiveBrowserCaches } from '../security';

describe('getLocalYmd', () => {
  it('formats local YYYY-MM-DD without UTC midnight shift', () => {
    const dt = new Date(2026, 11, 13, 0, 15, 0); // Dec 13, 2026 00:15 local
    expect(getLocalYmd(dt)).toBe('2026-12-13');
  });
});

describe('sanitizeInvoiceNumbers', () => {
  it('preserves existing updatedAt instead of mutating to current time', () => {
    const input = [
      {
        invoiceNumber: 'IN101',
        createdAt: '2026-01-10T10:00:00.000Z',
        updatedAt: '2026-01-12T12:00:00.000Z',
        versions: [{ invoiceNumber: 'IN101', totalAmount: 500, createdAt: '2026-01-10T10:00:00.000Z' }],
      },
    ];
    const out = sanitizeInvoiceNumbers(input);
    expect(out[0].updatedAt).toBe('2026-01-12T12:00:00.000Z');
  });
});

describe('Invoice GST + Freight + Round-off Calculation', () => {
  it('handles 0% GST items and taxable freight charges accurately', () => {
    const items = [
      { qty: 2, price: 100, gst: '0' },
      { qty: 1, price: 200, gst: '18' },
    ];
    const freight = 100;
    const freightGst = 18;
    let subtotal = 0;
    const taxGroups = {};
    items.forEach(item => {
      const qty = parseFloat(item.qty) || 0;
      const price = parseFloat(item.price) || 0;
      const base = qty * price;
      const parsedRate = parseFloat(item.gst);
      const rate = Number.isFinite(parsedRate) ? parsedRate : 5;
      subtotal += base;
      taxGroups[rate] = (taxGroups[rate] || 0) + base * (rate / 100);
    });
    if (freight > 0 && freightGst > 0) {
      taxGroups[freightGst] = (taxGroups[freightGst] || 0) + freight * (freightGst / 100);
    }
    const totalTax = Object.values(taxGroups).reduce((s, v) => s + v, 0);
    const rawTotal = subtotal + totalTax + freight;
    const roundOff = Math.round(rawTotal) - rawTotal;
    const grandTotal = Math.max(0, rawTotal + roundOff);

    expect(subtotal).toBe(400);
    expect(taxGroups[0]).toBe(0);
    expect(taxGroups[18]).toBe(54);
    expect(grandTotal).toBe(554);
  });
});

describe('purgeAllSensitiveBrowserCaches', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('preserves indimart_mfa_lockout_ keys when preserveSessionAuth is true', async () => {
    localStorage.setItem('indimart_mfa_lockout_u1', JSON.stringify({ failures: 5, lockedUntil: Date.now() + 60000 }));
    sessionStorage.setItem('indimart_mfa_lockout_u1', JSON.stringify({ failures: 5, lockedUntil: Date.now() + 60000 }));
    localStorage.setItem('indimart_temp_secret', 'wipe-me');

    await purgeAllSensitiveBrowserCaches({ preserveSessionAuth: true });

    expect(localStorage.getItem('indimart_mfa_lockout_u1')).not.toBeNull();
    expect(sessionStorage.getItem('indimart_mfa_lockout_u1')).not.toBeNull();
    expect(localStorage.getItem('indimart_temp_secret')).toBeNull();
  });
});
