import { describe, it, expect } from 'vitest';
import {
  createProductResolver,
  cleanProductDisplayName,
  inferProductCategory,
  areProductsEquivalent,
  canonicalProductKey,
} from '../productIntelligence';
import { computeProductDemandAnalytics } from '../productDemand';
import { resolveClientProductPrice } from '../customerPricing';

describe('productIntelligence & cross-module unification', () => {
  const catalogProducts = [
    { id: 'P1', name: 'Mikderma', category: 'Biopesticides', price: 100, gst: '5', hsn: '3002', unit: 'Ltr' },
    { id: 'P2', name: 'Mikmonas -Pseudomonas', category: 'Biofertilizers', price: 120, gst: '5', hsn: '3002', unit: 'Ltr' },
    { id: 'P3', name: 'Neem oil 300PPM', category: 'Biopesticides', price: 240, gst: '5', hsn: '3808', unit: 'Ltr' },
    { id: 'P4', name: 'Neem oil 10000 PPM', category: 'Biopesticides', price: 620, gst: '5', hsn: '3808', unit: 'Ltr' },
    { id: 'P5', name: 'Mikhume', category: 'Humic Acid', price: 130, gst: '5', hsn: '3101', unit: 'Ltr' },
  ];

  const sampleInvoices = [
    {
      invoiceNumber: 'IN149',
      invoiceDate: '28-11-2026',
      customerName: 'Mahanthesh H P',
      customerContact: '7829631465',
      customerCity: 'Chitradurga',
      versions: [{
        version: 1,
        invoiceDate: '28-11-2026',
        paymentStatus: 'Paid',
        totalAmount: 2500,
        receivedAmount: 2500,
        items: [
          { name: 'Mikderma (Trichoderma Viride)', qty: 15, price: 130, gst: '5' },
          { name: 'miknmonas -Pseudomonas', qty: 4, price: 120, gst: '5' },
        ],
      }],
    },
    {
      invoiceNumber: 'IN150',
      invoiceDate: '29-11-2026',
      customerName: 'Ravi Farms',
      customerContact: '9876543210',
      customerCity: 'Bengaluru',
      versions: [{
        version: 1,
        invoiceDate: '29-11-2026',
        paymentStatus: 'Paid',
        totalAmount: 1900,
        receivedAmount: 1900,
        items: [
          { name: 'Mikderma - Trichoderma', qty: 10, price: 100, gst: '5' },
          { name: 'Mikderma-Trichoderma', qty: 5, price: 100, gst: '5' },
          { name: 'Mikderma (Trichoderma)', qty: 3, price: 100, gst: '5' },
        ],
      }],
    },
    {
      invoiceNumber: 'IN151',
      invoiceDate: '01-12-2026',
      customerName: 'Suresh Agro',
      customerContact: '9988776655',
      customerCity: 'Pune',
      versions: [{
        version: 1,
        invoiceDate: '01-12-2026',
        paymentStatus: 'Pending',
        totalAmount: 1000,
        receivedAmount: 0,
        items: [
          { name: 'Mikmonas', qty: 8, price: 120, gst: '5' },
        ],
      }],
    },
  ];

  const sampleLeads = [
    {
      id: 'IM587',
      date: '14-12-2026',
      customerName: 'AZAR',
      contact: '8105086282',
      city: 'Mysuru',
      product: '[NEW] Trichoderma Viride',
      status: 'New Enquiry',
      qty: 25,
    },
    {
      id: 'IM590',
      date: '14-12-2026',
      customerName: 'Chetan',
      contact: '6364890796',
      city: 'Bengaluru',
      product: 'Neem oil 300PPM',
      status: 'New Enquiry',
    },
    {
      id: 'IM591',
      date: '14-12-2026',
      customerName: 'Harsha',
      contact: '9886417690',
      city: 'Bengaluru',
      product: 'Neem oil 10000 PPM',
      status: 'New Enquiry',
    },
    {
      id: 'IM592',
      date: '15-12-2026',
      customerName: 'Kiran',
      contact: '9000011111',
      city: 'Tumkur',
      product: 'Mikmeta - Metarrizium',
      status: 'Contacted',
    },
    {
      id: 'IM593',
      date: '15-12-2026',
      customerName: 'Mahesh',
      contact: '9000022222',
      city: 'Tumkur',
      product: 'Mikmeta',
      status: 'New Enquiry',
    },
  ];

  it('unifies Mikderma variants and typoed miknmonas to canonical catalog entries', () => {
    const resolver = createProductResolver({
      products: catalogProducts,
      leads: sampleLeads,
      invoiceHistory: sampleInvoices,
    });

    expect(resolver.resolve('Mikderma').canonicalName).toBe('Mikderma');
    expect(resolver.resolve('Mikderma (Trichoderma Viride)').canonicalName).toBe('Mikderma');
    expect(resolver.resolve('Mikderma - Trichoderma').canonicalName).toBe('Mikderma');
    expect(resolver.resolve('Mikderma-Trichoderma').canonicalName).toBe('Mikderma');
    expect(resolver.resolve('Mikderma (Trichoderma)').canonicalName).toBe('Mikderma');
    expect(resolver.resolve('[NEW] Trichoderma Viride').canonicalName).toBe('Mikderma');
    expect(resolver.resolve('mikderm').canonicalName).toBe('Mikderma');

    expect(resolver.resolve('miknmonas -Pseudomonas').canonicalName).toBe('Mikmonas -Pseudomonas');
    expect(resolver.resolve('Mikmonas').canonicalName).toBe('Mikmonas -Pseudomonas');
  });

  it('keeps distinct concentration grades and distinct functional product types separate', () => {
    const resolver = createProductResolver({
      products: catalogProducts,
      leads: sampleLeads,
      invoiceHistory: sampleInvoices,
    });

    expect(resolver.resolve('Neem oil 300PPM').canonicalName).toBe('Neem oil 300PPM');
    expect(resolver.resolve('Neem oil 10000 PPM').canonicalName).toBe('Neem oil 10000 PPM');
    expect(areProductsEquivalent('Neem oil 300PPM', 'Neem oil 10000 PPM', catalogProducts)).toBe(false);
    expect(areProductsEquivalent('Mikcon super Micronutrient', 'Mikcon super Biostimulant')).toBe(false);
  });

  it('clusters uncatalogued product variants cleanly and infers categories', () => {
    const resolver = createProductResolver({
      products: catalogProducts,
      leads: sampleLeads,
      invoiceHistory: sampleInvoices,
    });

    const m1 = resolver.resolve('Mikmeta');
    const m2 = resolver.resolve('Mikmeta - Metarrizium');
    expect(m1.canonicalKey).toBe(m2.canonicalKey);
    expect(m1.canonicalName).toBe('Mikmeta');
    expect(inferProductCategory('Mikmeta - Metarrizium')).toBe('Biopesticides');
    expect(cleanProductDisplayName('[NEW] KMB Potash Mobilizing Bacteria Gel - 50 Kg Bag')).toBe('KMB Potash Mobilizing Bacteria Gel');
    expect(canonicalProductKey('Mikderma - Trichoderma')).toBe('mikderma');
  });

  it('consolidates Product Demand across variants into single canonical buckets', () => {
    const { productsList } = computeProductDemandAnalytics({
      leads: sampleLeads,
      invoiceHistory: sampleInvoices,
      products: catalogProducts,
    });

    const mikdermaCards = productsList.filter(p => p.name.toLowerCase().includes('mikderma'));
    expect(mikdermaCards).toHaveLength(1);
    expect(mikdermaCards[0].soldQty).toBe(33); // 15 + 10 + 5 + 3
    expect(mikdermaCards[0].salesOrders).toBe(2);
    expect(mikdermaCards[0].leadEnquiries).toBe(1); // [NEW] Trichoderma Viride
    expect(mikdermaCards[0].variantCount).toBeGreaterThanOrEqual(4);

    const mikmetaCards = productsList.filter(p => p.name.toLowerCase().includes('mikmeta'));
    expect(mikmetaCards).toHaveLength(1);
    expect(mikmetaCards[0].leadEnquiries).toBe(2);
  });

  it('resolves customer custom rates across product name variations', () => {
    const customers = [{
      id: 'c_7829631465',
      customerName: 'Mahanthesh H P',
      contact: '7829631465',
      productPrices: [
        { productName: 'Mikderma (Trichoderma Viride)', price: 130, unit: 'Ltr', gst: '5', hsn: '3002' },
      ],
    }];

    const res = resolveClientProductPrice({
      productName: 'Mikderma - Trichoderma',
      lead: { contact: '7829631465', customerName: 'Mahanthesh H P' },
      customers,
      products: catalogProducts,
      invoiceHistory: sampleInvoices,
    });
    expect(res.price).toBe(130);
    expect(res.source).toBe('customer-profile');
  });
});
