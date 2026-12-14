import { describe, it, expect } from 'vitest';
import {
  parseFlexibleDateMs,
  summarizeCustomerFinancials,
  buildCustomerDirectory,
} from '../customerProfiles';

describe('customerProfiles helpers', () => {
  it('parses DD-MM-YYYY, YYYY-MM-DD, and fallback timestamps safely', () => {
    const dmy = parseFlexibleDateMs('08-10-2026');
    const ymd = parseFlexibleDateMs('2026-10-08');
    expect(dmy).toBeGreaterThan(0);
    expect(dmy).toBe(ymd);
    expect(parseFlexibleDateMs('', 1700000000000)).toBe(1700000000000);
  });

  it('excludes unpaid proforma quotes from confirmed billed sales, balance due, and VIP status', () => {
    const invoices = [
      {
        invoiceNumber: 'PI/26-27/IN101',
        totalAmount: 10000,
        receivedAmount: 10000,
        paymentStatus: 'Paid',
        deliveryStatus: 'Material Reached',
      },
      {
        invoiceNumber: 'PI/26-27/IN102',
        totalAmount: 90000,
        receivedAmount: 0,
        paymentStatus: 'Pending',
        deliveryStatus: 'Pending',
      },
    ];

    const summary = summarizeCustomerFinancials(invoices);
    expect(summary.totalBilled).toBe(10000);
    expect(summary.totalReceived).toBe(10000);
    expect(summary.totalOutstanding).toBe(0);
    expect(summary.openQuoteTotal).toBe(90000);
    expect(summary.openQuoteCount).toBe(1);
    expect(summary.confirmedCount).toBe(1);
    expect(summary.deliveredCount).toBe(1);
    expect(summary.isVip).toBe(false);
  });

  it('unifies stored customer profiles, leads, and invoices by valid phone without merging dummy 0000000000 contacts', () => {
    const customers = [
      {
        id: 'c_7829631465',
        customerName: 'Mahanthesh H P',
        contact: '7829631465',
        city: 'Chitradurga',
        state: 'Karnataka',
        gst: '29ABCDE1234F1Z5',
        email: 'mahanthesh@example.com',
        address: 'Main Road, Challakere',
        notes: 'Prefers VRL Transport',
        productPrices: [
          { productName: 'WeeDrop', price: 320, unit: 'Ltr', gst: 5 },
          { productName: 'WeeDrop ', price: 300, unit: 'Ltr', gst: 5 },
        ],
      },
    ];
    const leads = [
      { id: 'IM406', customerName: 'Mahanthesh H P', contact: '+91 7829631465', date: '08-10-2026', city: 'Chitradurga' },
      { id: 'IM496', customerName: 'Mahanthesh H P', contact: '7829631465', date: '28-11-2026', city: 'Chitradurga' },
      { id: 'IM901', customerName: 'Buyer A', contact: '0000000000', date: '01-12-2026' },
      { id: 'IM902', customerName: 'Buyer B', contact: '0000000000', date: '02-12-2026' },
    ];
    const invoiceHistory = [
      {
        invoiceNumber: 'PI/26-27/IN138',
        leadId: 'IM406',
        customerName: 'Mahanthesh H P',
        customerContact: '7829631465',
        invoiceDate: '13-10-2026',
        totalAmount: 4148,
        receivedAmount: 4148,
        paymentStatus: 'Paid',
        deliveryStatus: 'Material Reached',
      },
      {
        invoiceNumber: 'PI/26-27/IN149',
        leadId: 'IM496',
        customerName: 'Mahanthesh H P',
        customerContact: '7829631465',
        invoiceDate: '28-11-2026',
        totalAmount: 1743,
        receivedAmount: 1743,
        paymentStatus: 'Paid',
        deliveryStatus: 'Material Reached',
      },
    ];

    const directory = buildCustomerDirectory({ leads, invoiceHistory, customers });
    expect(directory).toHaveLength(3);

    const mahanthesh = directory.find(c => c.contact === '7829631465');
    expect(mahanthesh).toBeDefined();
    expect(mahanthesh.leadCount).toBe(2);
    expect(mahanthesh.confirmedCount).toBe(2);
    expect(mahanthesh.totalBilled).toBe(5891);
    expect(mahanthesh.deliveredCount).toBe(2);
    expect(mahanthesh.isRepeat).toBe(true);
    expect(mahanthesh.gst).toBe('29ABCDE1234F1Z5');
    expect(mahanthesh.address).toBe('Main Road, Challakere');
    expect(mahanthesh.notes).toBe('Prefers VRL Transport');
    expect(mahanthesh.savedRatesCount).toBe(1);

    // Dummy 0000000000 buyers stay separate instead of collapsing into one c_0000000000 entry
    const buyerA = directory.find(c => c.name === 'Buyer A');
    const buyerB = directory.find(c => c.name === 'Buyer B');
    expect(buyerA?.id).not.toBe(buyerB?.id);
  });
});
