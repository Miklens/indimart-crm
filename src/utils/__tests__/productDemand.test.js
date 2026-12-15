import { describe, it, expect } from 'vitest';
import { computeProductDemandAnalytics } from '../productDemand';

describe('computeProductDemandAnalytics', () => {
  const products = [
    { id: 'p1', name: 'Mikphate- PSB', price: 150, unit: 'Ltr', category: 'Biofertilizers' },
    { id: 'p2', name: 'Goweed', price: 650, unit: 'Ltr', category: 'Herbicides' },
    { id: 'p3', name: 'Nutri', price: 0, unit: 'Kg', category: 'Nutrients' },
  ];

  const leads = [
    { id: 'IM001', date: '2026-12-01', customerName: 'Buyer A', contact: '9876543210', city: 'Pune', product: 'Nutri', status: 'New Enquiry', orderValue: 0 },
    { id: 'IM002', date: '2026-12-02', customerName: 'Buyer B', contact: '9876543211', city: 'Nashik', product: 'Nutri', status: 'Contacted', orderValue: 0 },
    { id: 'IM003', date: '2026-12-03', customerName: 'Buyer C', contact: '9876543212', city: 'Bengaluru', product: 'Mikphate- PSB', status: 'Won', orderValue: 0 },
    { id: 'IM004', date: '2025-11-10', customerName: 'Buyer D', contact: '9876543213', city: 'Mysuru', product: 'Goweed', status: 'Quoted', orderValue: 0 },
  ];

  const invoiceHistory = [
    {
      invoiceNumber: 'IN101',
      leadId: 'IM003',
      customerName: 'Buyer C',
      customerContact: '9876543212',
      customerCity: 'Bengaluru',
      versions: [{
        invoiceDate: '04-12-2026',
        paymentStatus: 'Paid',
        totalAmount: 15000,
        receivedAmount: 15000,
        items: [{ name: 'Mikphate- PSB', qty: 100, price: 150, gst: 0 }],
      }],
    },
    {
      invoiceNumber: 'IN102',
      leadId: 'IM004',
      customerName: 'Buyer D',
      customerContact: '9876543213',
      customerCity: 'Mysuru',
      versions: [{
        invoiceDate: '12-11-2025',
        paymentStatus: 'Pending',
        deliveryStatus: 'Pending',
        totalAmount: 6500,
        receivedAmount: 0,
        items: [{ name: 'Goweed', qty: 10, price: 650, gst: 0 }],
      }],
    },
  ];

  it('attributes real invoice revenue & separates Confirmed Sales vs Open Quotes vs Enquiry-Only leads', () => {
    const { productsList, summary } = computeProductDemandAnalytics({ leads, invoiceHistory, products });

    const mikphate = productsList.find(p => p.name === 'Mikphate- PSB');
    expect(mikphate.salesOrders).toBe(1);
    expect(mikphate.salesRevenue).toBe(15000);
    expect(mikphate.collectedRevenue).toBe(15000);
    expect(mikphate.soldQty).toBe(100);
    expect(mikphate.stage).toBe('confirmed_sales');
    expect(mikphate.conversionRate).toBe(100);

    const goweed = productsList.find(p => p.name === 'Goweed');
    expect(goweed.salesOrders).toBe(0);
    expect(goweed.quoteCount).toBe(1);
    expect(goweed.quoteValue).toBe(6500);
    expect(goweed.quotedQty).toBe(10);
    expect(goweed.stage).toBe('quoted_pipeline');
    expect(goweed.conversionRate).toBe(0);

    const nutri = productsList.find(p => p.name === 'Nutri');
    expect(nutri.leadEnquiries).toBe(2);
    expect(nutri.salesRevenue).toBe(0);
    expect(nutri.conversionRate).toBe(0);
    expect(nutri.stage).toBe('enquiry_only');

    expect(summary.totalSalesRevenue).toBe(15000);
    expect(summary.totalQuoteValue).toBe(6500);
    expect(summary.withSalesCount).toBe(1);
    expect(summary.quotedOnlyCount).toBe(1);
    expect(summary.enquiryOnlyCount).toBe(1);
  });

  it('supports strict year filtering across invoices and leads', () => {
    const { productsList, summary } = computeProductDemandAnalytics({
      leads,
      invoiceHistory,
      products,
      dateFrom: '2026-01-01',
      dateTo: '2026-12-31',
    });

    expect(summary.totalSalesRevenue).toBe(15000);
    expect(summary.totalQuoteValue).toBe(0); // 2025 quote excluded
    expect(productsList.find(p => p.name === 'Goweed')).toBeUndefined();
  });
});
