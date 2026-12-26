import { describe, it, expect } from 'vitest';
import { computeProfitabilityAnalytics } from '../profitability';

describe('computeProfitabilityAnalytics', () => {
  const products = [
    { id: 'p1', name: 'Mikderma', price: 130, costPrice: 70, unit: 'Ltr', category: 'Biofungicides', aliases: ['Mikderma - Trichoderma'] },
    { id: 'p2', name: 'Weedrop', price: 320, costPrice: 200, unit: 'Ltr', category: 'Herbicides' },
    { id: 'p3', name: 'Cosmo', price: 750, unit: 'Kg', category: 'Biostimulants' }, // no costPrice yet
  ];

  const invoices = [
    {
      invoiceNumber: 'IN101',
      customerName: 'Buyer Alpha',
      customerContact: '9876543210',
      versions: [{
        invoiceDate: '10-06-2026',
        paymentStatus: 'Paid',
        totalAmount: 5000,
        receivedAmount: 5000,
        items: [
          { name: 'Mikderma - Trichoderma', qty: 10, price: 130, gst: '5' }, // rev 1300, cost 700 -> profit 600
          { name: 'Weedrop', qty: 5, price: 320, gst: '5' }, // rev 1600, cost 1000 -> profit 600
        ],
      }],
    },
    {
      invoiceNumber: 'IN102',
      customerName: 'Buyer Beta',
      customerContact: '9876543211',
      versions: [{
        invoiceDate: '15-05-2026',
        paymentStatus: 'Partial',
        totalAmount: 1500,
        receivedAmount: 500,
        items: [
          { name: 'Cosmo', qty: 2, price: 750, gst: '5' }, // uncosted rev 1500
        ],
      }],
    },
    {
      invoiceNumber: 'IN103',
      customerName: 'Quote Only',
      customerContact: '9876543212',
      versions: [{
        invoiceDate: '20-06-2026',
        paymentStatus: 'Pending',
        totalAmount: 4000,
        receivedAmount: 0,
        items: [{ name: 'Mikderma', qty: 20, price: 130 }],
      }],
    },
  ];

  it('computes COGS, gross profit, margin %, and excludes uncosted items & unconfirmed quotes', () => {
    const res = computeProfitabilityAnalytics({ invoiceHistory: invoices, products });

    // IN101 (1300 + 1600 = 2900 costed) + IN102 (1500 uncosted); IN103 quote ignored
    expect(res.summary.orderCount).toBe(2);
    expect(res.summary.totalRevenue).toBe(4400);
    expect(res.summary.costedRevenue).toBe(2900);
    expect(res.summary.uncostedRevenue).toBe(1500);
    expect(res.summary.totalCost).toBe(1700);
    expect(res.summary.grossProfit).toBe(1200);
    expect(res.summary.marginPct).toBeCloseTo(41.38, 1);

    const mik = res.byProduct.find(p => p.name === 'Mikderma');
    expect(mik.qty).toBe(10);
    expect(mik.profit).toBe(600);

    expect(res.missingCostProducts).toHaveLength(1);
    expect(res.missingCostProducts[0].name).toBe('Cosmo');

    expect(res.byMonth.map(m => m.ym)).toEqual(['2026-06', '2026-05']);
    expect(res.byMonth[0].profit).toBe(1200);
  });
});
