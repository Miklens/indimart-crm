import { describe, it, expect } from 'vitest';
import { formatCompactCity, filterInvoicesList } from '../invoiceViewHelpers';
import { COMPANY_ACCOUNT, computeInvoicesGlobalKpis } from '../paymentSettlement';

describe('Invoices view helpers, KPI reconciliation & city formatting', () => {
  const sampleInvoices = [
    {
      invoiceNumber: 'IN101',
      customerName: 'Settled Buyer',
      customerCity: 'No.198, Bogadi, Mysuru MYSURU, KA, 570026',
      customerState: 'Karnataka',
      versions: [{ totalAmount: 16800, receivedAmount: 16800, paymentStatus: 'Paid', deliveryStatus: 'Pending', salesPerson: 'Pavan' }],
      cashflowEntries: [{ id: 'c1', date: '2026-12-23', type: 'collection', fromParty: 'Customer', toAccount: COMPANY_ACCOUNT, amount: 16800 }],
    },
    {
      invoiceNumber: 'IN102',
      customerName: 'Needs Settle Buyer',
      customerCity: '13,Bilva nilaya, Near kantenahalli STP waste, railway road , Old Lalanahalli Road, Eswara Nagara KRISHNARAJANAGARA, KARNATAKA 571602',
      customerState: 'Karnataka',
      versions: [{ totalAmount: 6615, receivedAmount: 6615, paymentStatus: 'Paid', deliveryStatus: 'Material Dispatched', salesPerson: 'Pavan' }],
    },
    {
      invoiceNumber: 'IN103',
      customerName: 'Unpaid Quote',
      customerCity: 'Kadur-577548',
      customerState: 'Karnataka',
      versions: [{ totalAmount: 6111, receivedAmount: 0, paymentStatus: 'Pending', deliveryStatus: 'Pending', salesPerson: 'Bindu' }],
    },
  ];

  it('reconciles permanent KPI totals: Settled + Need to Settle === Total Collected and Paid + Unpaid === Total', () => {
    const kpis = computeInvoicesGlobalKpis(sampleInvoices);
    expect(kpis.totalCount).toBe(3);
    expect(kpis.paidCount + kpis.unpaidCount).toBe(kpis.totalCount);
    expect(kpis.settledCount + kpis.needsSettlementCount).toBe(kpis.paidCount);
    expect(kpis.settledToCompany + kpis.needToSettle + kpis.repDeductions).toBe(kpis.totalCollected);
    expect(kpis.totalCollected).toBe(16800 + 6615);
    expect(kpis.settledToCompany).toBe(16800);
    expect(kpis.needToSettle).toBe(6615);
    expect(kpis.unpaidByCustomers).toBe(6111);
  });

  it('filters mutually exclusive Unpaid, Needs Settlement, Settled, and overlapping Ready to Dispatch cleanly', () => {
    const unpaid = filterInvoicesList(sampleInvoices, { payFilter: 'Pending' });
    const needsSettle = filterInvoicesList(sampleInvoices, { settlementFilter: 'needs_settlement' });
    const settled = filterInvoicesList(sampleInvoices, { settlementFilter: 'settled' });
    const readyToDispatch = filterInvoicesList(sampleInvoices, { deliveryFilter: 'Pending' });

    expect(unpaid.map(i => i.invoiceNumber)).toEqual(['IN103']);
    expect(needsSettle.map(i => i.invoiceNumber)).toEqual(['IN102']);
    expect(settled.map(i => i.invoiceNumber)).toEqual(['IN101']);
    // Ready to Dispatch excludes unpaid IN103 and only includes paid IN101
    expect(readyToDispatch.map(i => i.invoiceNumber)).toEqual(['IN101']);
  });

  it('formats messy street addresses into concise city/district labels', () => {
    expect(formatCompactCity('No.198, Bogadi, Mysuru MYSURU, KA, 570026', 'Karnataka')).toBe('Mysuru MYSURU');
    expect(formatCompactCity('13,Bilva nilaya, Near kantenahalli STP waste, railway road , Old Lalanahalli Road, Eswara Nagara KRISHNARAJANAGARA, KARNATAKA 571602', 'Karnataka')).toBe('Nagara KRISHNARAJANAGARA');
    expect(formatCompactCity('1/3 aj garden, Chinna poolankinar ,POOLANKINAR', 'Tamil Nadu')).toBe('POOLANKINAR');
    expect(formatCompactCity('')).toBe('—');
  });
});
