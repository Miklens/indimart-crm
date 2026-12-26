import { describe, it, expect, beforeEach } from 'vitest';
import { getLocalYmd } from '../dataConfig';
import { sanitizeInvoiceNumbers } from '../../context/AppContext';
import { purgeAllSensitiveBrowserCaches } from '../security';
import { calculateInvoiceTotals } from '../invoiceMath';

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
    const { subtotal, taxGroups, grandTotal } = calculateInvoiceTotals(items, 100, 18);

    expect(subtotal).toBe(400);
    expect(taxGroups[0]).toBe(0);
    expect(taxGroups[18]).toBe(54);
    expect(grandTotal).toBe(554);
  });
});

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() { return store.size; },
    key: (i) => Array.from(store.keys())[i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
}

describe('purgeAllSensitiveBrowserCaches', () => {
  beforeEach(() => {
    if (typeof globalThis.localStorage === 'undefined') {
      globalThis.localStorage = createMemoryStorage();
    }
    if (typeof globalThis.sessionStorage === 'undefined') {
      globalThis.sessionStorage = createMemoryStorage();
    }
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
