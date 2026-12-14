import { describe, it, expect } from 'vitest';
import {
  getCustomerProfileId,
  buildProductPriceEntriesFromInvoice,
  mergeProductPrices,
  removeProductPriceFromList,
  resolveClientProductPrice,
  getSavedPricesForClient,
  syncLeadProductsFromInvoice,
  compareInvoicesChronological,
} from '../customerPricing';

describe('customerPricing', () => {
  it('builds deterministic Firestore-safe customer IDs from phone or name', () => {
    expect(getCustomerProfileId({ contact: '+91 81050-86282', customerName: 'AZAR' })).toBe('c_8105086282');
    expect(getCustomerProfileId({ contact: '0000000000', customerName: 'Harsha Agro Farm' })).toBe('n_harsha_agro_farm');
    expect(getCustomerProfileId({ contact: '', customerName: 'Unknown Buyer' })).toBe('');
  });

  it('extracts latest version prices and merges per customer without clobbering other products', () => {
    const invoice = {
      invoiceNumber: 'IN105',
      leadId: 'IM587',
      versions: [
        {
          version: 1,
          invoiceDate: '10-12-2026',
          items: [{ name: 'Trichoderma Viride', qty: 10, price: 320, gst: '5', hsn: '3002', unit: 'Kg' }],
        },
        {
          version: 2,
          invoiceDate: '14-12-2026',
          items: [{ name: 'Trichoderma Viride', qty: 25, price: 295, gst: '5', hsn: '3002', unit: 'Kg' }],
        },
      ],
    };

    const entries = buildProductPriceEntriesFromInvoice(invoice);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      productName: 'Trichoderma Viride',
      price: 295,
      version: 2,
      invoiceNumber: 'IN105',
      leadId: 'IM587',
    });

    const existing = [
      { productName: 'Humic Acid', price: 450, unit: 'Ltr', gst: '5', hsn: '3101' },
      { productName: 'Trichoderma Viride', price: 350, unit: 'Kg', gst: '5', hsn: '3002' },
    ];
    const merged = mergeProductPrices(existing, entries);
    expect(merged).toHaveLength(2);
    expect(merged.find(p => p.productName === 'Trichoderma Viride')?.price).toBe(295);
    expect(merged.find(p => p.productName === 'Humic Acid')?.price).toBe(450);
  });

  it('resolves client-specific prices ahead of catalog price for different customers', () => {
    const products = [{ id: 'P1', name: 'Trichoderma Viride', price: 400, gst: '5', hsn: '3002' }];
    const customers = [
      {
        id: 'c_8105086282',
        customerName: 'AZAR',
        contact: '8105086282',
        productPrices: [{ productName: 'Trichoderma Viride', price: 295, unit: 'Kg', gst: '5', hsn: '3002', invoiceNumber: 'IN105', version: 2 }],
      },
      {
        id: 'c_9398898943',
        customerName: 'YALLABOYINA',
        contact: '9398898943',
        productPrices: [{ productName: 'Trichoderma Viride', price: 360, unit: 'Kg', gst: '5', hsn: '3002', invoiceNumber: 'IN106', version: 1 }],
      },
    ];

    const azarRes = resolveClientProductPrice({
      productName: '[NEW] Trichoderma Viride',
      lead: { id: 'IM587', contact: '8105086282', customerName: 'AZAR' },
      customers,
      products,
    });
    expect(azarRes.price).toBe(295);
    expect(azarRes.source).toBe('customer-profile');

    const yallRes = resolveClientProductPrice({
      productName: 'Trichoderma Viride',
      lead: { id: 'IM588', contact: '9398898943', customerName: 'YALLABOYINA' },
      customers,
      products,
    });
    expect(yallRes.price).toBe(360);
    expect(yallRes.source).toBe('customer-profile');

    const newBuyerRes = resolveClientProductPrice({
      productName: 'Trichoderma Viride',
      lead: { id: 'IM599', contact: '9999900000', customerName: 'New Buyer' },
      customers,
      products,
    });
    expect(newBuyerRes.price).toBe(400);
    expect(newBuyerRes.source).toBe('catalog');
  });

  it('syncs lead productList, orderValue, and productPrices from latest invoice', () => {
    const lead = {
      id: 'IM587',
      customerName: 'AZAR',
      contact: '8105086282',
      product: '[NEW] Trichoderma Viride',
      orderValue: 0,
      productList: [{ name: '[NEW] Trichoderma Viride', qty: 25, price: 0, gst: '5', hsn: '' }],
    };
    const invoice = {
      invoiceNumber: 'IN105',
      leadId: 'IM587',
      versions: [
        {
          version: 2,
          invoiceDate: '14-12-2026',
          totalAmount: 7744,
          items: [{ name: '[NEW] Trichoderma Viride', qty: 25, price: 295, gst: '5', hsn: '3002', unit: 'Kg' }],
        },
      ],
    };

    const patch = syncLeadProductsFromInvoice(lead, invoice);
    expect(patch.orderValue).toBe(7744);
    expect(patch.productList[0].price).toBe(295);
    expect(patch.productPrices[0].price).toBe(295);
  });

  it('removes a product price and respects removal when listing saved prices', () => {
    const list = [
      { productName: 'Humic Acid', price: 450 },
      { productName: 'Trichoderma Viride', price: 295 },
    ];
    const afterRemove = removeProductPriceFromList(list, 'humic acid');
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].productName).toBe('Trichoderma Viride');

    const saved = getSavedPricesForClient({
      customer: {
        id: 'c_8105086282',
        customerName: 'AZAR',
        contact: '8105086282',
        productPrices: afterRemove,
        removedProductPriceKeys: ['humic acid'],
      },
      invoiceHistory: [
        {
          invoiceNumber: 'IN101',
          customerContact: '8105086282',
          versions: [{ version: 1, items: [{ name: 'Humic Acid', price: 450 }] }],
        },
      ],
    });
    expect(saved.some(p => p.productName === 'Humic Acid')).toBe(false);
    expect(saved.some(p => p.productName === 'Trichoderma Viride')).toBe(true);
  });

  it('orders invoices chronologically by invoiceDate and invoiceNumber ahead of migration timestamps', () => {
    const olderInv = {
      invoiceNumber: 'PI/26-27/IN142',
      invoiceDate: '27-10-2026',
      updatedAt: '2026-12-14T11:00:00.000Z',
    };
    const newerInv = {
      invoiceNumber: 'PI/26-27/IN149',
      invoiceDate: '28-11-2026',
      updatedAt: '2026-12-14T10:00:00.000Z',
    };
    expect(compareInvoicesChronological(olderInv, newerInv)).toBeLessThan(0);

    const sameDayA = { invoiceNumber: 'PI/26-27/IN142', invoiceDate: '28-11-2026' };
    const sameDayB = { invoiceNumber: 'PI/26-27/IN143', invoiceDate: '28-11-2026' };
    expect(compareInvoicesChronological(sameDayA, sameDayB)).toBeLessThan(0);
  });
});
