import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SALES_TEAM,
  normalizeSalesTeam,
  getSalesTeamMembers,
  getInvoiceSalesPerson,
  parseSalesPersons,
  formatSalesPersons,
  hasSalesPerson,
  replaceSalesPersonName,
  parseInvoiceYmd,
  getAvailableInvoiceYears,
  computeYearBreakdown,
  computeMonthlyBreakdown,
  computeSalespersonAnalytics,
} from '../salesTeam';

describe('normalizeSalesTeam & getSalesTeamMembers', () => {
  it('falls back to DEFAULT_SALES_TEAM when raw team is empty or missing', () => {
    expect(normalizeSalesTeam([])).toHaveLength(DEFAULT_SALES_TEAM.length);
    expect(normalizeSalesTeam(null).map(m => m.name)).toEqual(DEFAULT_SALES_TEAM.map(m => m.name));
  });

  it('supports unlimited members, deduplicates names case-insensitively, and allows 0% optional commission', () => {
    const raw = [
      { id: 'r1', name: 'Pavan', commissionPct: '', active: true },
      { id: 'r2', name: 'Asha', commissionPct: 3.5, active: true },
      { id: 'r3', name: 'pavan', commissionPct: 10, active: false }, // duplicate name ignored
      { id: 'r4', name: 'Kiran', commissionPct: 0, active: false },
    ];
    const normalized = normalizeSalesTeam(raw);
    expect(normalized).toHaveLength(3);
    expect(normalized[0].commissionPct).toBe(0);
    expect(normalized[1].commissionPct).toBe(3.5);
    expect(normalized[2].active).toBe(false);
  });

  it('discovers legacy salespeople present in invoices, leads, or customer profiles', () => {
    const settings = {
      salesTeam: [{ id: 'r1', name: 'Pavan', commissionPct: 2, active: true }],
    };
    const members = getSalesTeamMembers(
      settings,
      [{ invoiceNumber: 'IN101', salesPerson: 'OldRep' }],
      [{ id: 'IM001', salesPerson: 'LeadRep' }],
      [{ id: 'c_1', salesPerson: 'ClientRep' }]
    );
    expect(members.map(m => m.name)).toEqual(['Pavan', 'OldRep', 'LeadRep', 'ClientRep']);
    expect(members.find(m => m.name === 'OldRep')?.isLegacy).toBe(true);
  });
});

describe('parseInvoiceYmd & getAvailableInvoiceYears', () => {
  it('parses YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, and createdAt fallback', () => {
    expect(parseInvoiceYmd('2026-12-15')).toBe('2026-12-15');
    expect(parseInvoiceYmd('15-12-2026')).toBe('2026-12-15');
    expect(parseInvoiceYmd('05/04/2025')).toBe('2025-04-05');
    expect(parseInvoiceYmd('', '2024-09-10T10:00:00Z')).toBe('2024-09-10');
  });

  it('extracts sorted descending unique years from invoiceHistory', () => {
    const years = getAvailableInvoiceYears([
      { invoiceNumber: 'IN101', versions: [{ invoiceDate: '10-02-2024' }] },
      { invoiceNumber: 'IN102', versions: [{ invoiceDate: '20-08-2026' }] },
      { invoiceNumber: 'IN103', invoiceDate: '2025-05-01' },
    ]);
    expect(years).toEqual(['2026', '2025', '2024']);
  });
});

describe('getInvoiceSalesPerson & computeSalespersonAnalytics', () => {
  const team = [
    { id: 'r1', name: 'Pavan', commissionPct: 5, color: '#10b981', active: true },
    { id: 'r2', name: 'Asha', commissionPct: 2, color: '#38bdf8', active: true },
    { id: 'r3', name: 'NoCommRep', commissionPct: 0, color: '#a855f7', active: true },
  ];

  const invoices = [
    {
      invoiceNumber: 'IN101',
      customerName: 'Buyer A',
      customerContact: '9876543210',
      versions: [{
        invoiceDate: '15-05-2026',
        salesPerson: 'Pavan',
        totalAmount: 10000,
        receivedAmount: 6000,
        paymentStatus: 'Partial',
      }],
    },
    {
      invoiceNumber: 'IN102',
      customerName: 'Buyer B',
      customerContact: '9876543211',
      versions: [{
        invoiceDate: '20-11-2025',
        salesPerson: 'Asha',
        totalAmount: 5000,
        receivedAmount: 5000,
        paymentStatus: 'Paid',
      }],
    },
    {
      invoiceNumber: 'IN103',
      customerName: 'Buyer C (Quote)',
      customerContact: '9876543212',
      versions: [{
        invoiceDate: '01-06-2026',
        salesPerson: 'Pavan',
        totalAmount: 8000,
        receivedAmount: 0,
        paymentStatus: 'Pending',
      }],
    },
    {
      invoiceNumber: 'IN104',
      customerName: 'Old Unassigned Client',
      customerContact: '9876543213',
      versions: [{
        invoiceDate: '01-01-2026',
        totalAmount: 4000,
        receivedAmount: 4000,
        paymentStatus: 'Paid',
      }],
    },
  ];

  it('resolves latest version salesPerson and ignores literal Unassigned', () => {
    expect(getInvoiceSalesPerson({ salesPerson: 'Pavan', versions: [{ salesPerson: 'Asha' }] })).toBe('Asha');
    expect(getInvoiceSalesPerson({ salesPerson: 'Unassigned' })).toBe('');
  });

  it('computes collected-basis commissions accurately & tracks pending collection potential', () => {
    const { memberStats, totals } = computeSalespersonAnalytics({
      teamMembers: team,
      invoiceHistory: invoices,
      leads: [],
      commissionBasis: 'collected',
      commissionEnabled: true,
    });

    const pavan = memberStats.find(m => m.name === 'Pavan');
    expect(pavan.confirmedOrders).toBe(1);
    expect(pavan.confirmedBilled).toBe(10000);
    expect(pavan.collectedRevenue).toBe(6000);
    expect(pavan.openQuotes).toBe(1);
    expect(pavan.proformaTotal).toBe(8000);
    expect(pavan.earnedCommission).toBe(300); // 5% of 6000
    expect(pavan.potentialCommission).toBe(200); // 5% of remaining 4000

    const asha = memberStats.find(m => m.name === 'Asha');
    expect(asha.earnedCommission).toBe(100); // 2% of 5000
    expect(asha.potentialCommission).toBe(0);

    const unassigned = memberStats.find(m => m.isUnassigned);
    expect(unassigned.confirmedOrders).toBe(1);
    expect(unassigned.confirmedBilled).toBe(4000);

    expect(totals.earnedCommission).toBe(400);
    expect(totals.unassignedConfirmedCount).toBe(1);
  });

  it('computes billed-basis commissions and suppresses commissions when commissionEnabled is false', () => {
    const billedMode = computeSalespersonAnalytics({
      teamMembers: team,
      invoiceHistory: invoices,
      commissionBasis: 'billed',
      commissionEnabled: true,
    });
    const pavanBilled = billedMode.memberStats.find(m => m.name === 'Pavan');
    expect(pavanBilled.earnedCommission).toBe(500); // 5% of 10000

    const disabledMode = computeSalespersonAnalytics({
      teamMembers: team,
      invoiceHistory: invoices,
      commissionBasis: 'collected',
      commissionEnabled: false,
    });
    expect(disabledMode.totals.earnedCommission).toBe(0);
    expect(disabledMode.totals.potentialCommission).toBe(0);
    expect(disabledMode.totals.confirmedBilled).toBe(19000);
  });

  it('filters strictly by year date bounds and excludes undated invoices when date filter is active', () => {
    const withUndated = [
      ...invoices,
      { invoiceNumber: 'IN999', customerName: 'No Date', versions: [{ totalAmount: 9999, receivedAmount: 9999, paymentStatus: 'Paid' }] },
    ];
    const only2026 = computeSalespersonAnalytics({
      teamMembers: team,
      invoiceHistory: withUndated,
      dateFrom: '2026-01-01',
      dateTo: '2026-12-31',
    });
    expect(only2026.totals.confirmedOrders).toBe(2); // IN101 & IN104 (IN102 is 2025, IN999 undated, IN103 is quote)
    expect(only2026.totals.confirmedBilled).toBe(14000);
  });

  it('groups yearly totals in computeYearBreakdown and supports selectedRep filtering', () => {
    const allYears = computeYearBreakdown({
      invoiceHistory: invoices,
      teamMembers: team,
      commissionBasis: 'collected',
      commissionEnabled: true,
    });
    expect(allYears.map(y => y.year)).toEqual(['2026', '2025']);
    expect(allYears[0].confirmedBilled).toBe(14000);
    expect(allYears[0].earnedCommission).toBe(300);
    expect(allYears[1].confirmedBilled).toBe(5000);
    expect(allYears[1].earnedCommission).toBe(100);

    const ashaOnly = computeYearBreakdown({
      invoiceHistory: invoices,
      teamMembers: team,
      selectedRep: 'asha',
    });
    expect(ashaOnly).toHaveLength(1);
    expect(ashaOnly[0].year).toBe('2025');
  });
});

describe('multi-rep attribution & equal sale splitting', () => {
  const team = normalizeSalesTeam([
    { name: 'Pavan', commissionPct: 3, active: true },
    { name: 'Rahul', commissionPct: 2, active: true },
  ]);

  const sharedInvoices = [
    {
      invoiceNumber: 'IN201',
      customerName: 'Buyer Shared',
      customerContact: '9876543220',
      versions: [{
        invoiceDate: '10-06-2026',
        salesPerson: 'Pavan, Rahul',
        totalAmount: 10000,
        receivedAmount: 10000,
        paymentStatus: 'Paid',
      }],
    },
    {
      invoiceNumber: 'IN202',
      customerName: 'Buyer Sole',
      customerContact: '9876543221',
      versions: [{
        invoiceDate: '12-06-2026',
        salesPerson: 'Pavan',
        totalAmount: 4000,
        receivedAmount: 1000,
        paymentStatus: 'Pending Payment',
      }],
    },
  ];

  it('parses, formats, checks, and replaces comma-separated reps', () => {
    expect(parseSalesPersons('Pavan, rahul, Pavan')).toEqual(['Pavan', 'rahul']);
    expect(formatSalesPersons(['Pavan', 'Rahul', 'pavan'])).toBe('Pavan, Rahul');
    expect(hasSalesPerson('Pavan, Rahul', 'rahul')).toBe(true);
    expect(hasSalesPerson('Pavan, Rahul', 'Asha')).toBe(false);
    expect(replaceSalesPersonName('Pavan, Rahul', 'pavan', 'Kiran')).toBe('Kiran, Rahul');
  });

  it('splits revenue, orders, and commission equally across assigned reps without double-counting totals', () => {
    const analytics = computeSalespersonAnalytics({
      invoiceHistory: sharedInvoices,
      teamMembers: team,
      commissionBasis: 'collected',
      commissionEnabled: true,
    });

    const pavan = analytics.memberStats.find(r => r.name === 'Pavan');
    const rahul = analytics.memberStats.find(r => r.name === 'Rahul');

    // IN201 (10000, paid) split 50/50 -> 5000 each + IN202 (4000, 1000 paid) sole to Pavan
    expect(pavan.confirmedOrders).toBe(1.5);
    expect(pavan.confirmedBilled).toBe(9000);
    expect(pavan.collectedRevenue).toBe(6000);
    expect(pavan.earnedCommission).toBe(180); // 6000 * 3%

    expect(rahul.confirmedOrders).toBe(0.5);
    expect(rahul.confirmedBilled).toBe(5000);
    expect(rahul.collectedRevenue).toBe(5000);
    expect(rahul.earnedCommission).toBe(100); // 5000 * 2%

    // Company totals must count each invoice exactly once
    expect(analytics.totals.confirmedOrders).toBe(2);
    expect(analytics.totals.confirmedBilled).toBe(14000);
    expect(analytics.totals.collectedRevenue).toBe(11000);
    expect(analytics.totals.earnedCommission).toBe(280);

    const rahulYears = computeYearBreakdown({
      invoiceHistory: sharedInvoices,
      teamMembers: team,
      commissionBasis: 'collected',
      commissionEnabled: true,
      selectedRep: 'Rahul',
    });
    expect(rahulYears).toHaveLength(1);
    expect(rahulYears[0].confirmedOrders).toBe(0.5);
    expect(rahulYears[0].confirmedBilled).toBe(5000);
    expect(rahulYears[0].earnedCommission).toBe(100);
  });

  it('computes month-by-month sales and per-rep split via computeMonthlyBreakdown', () => {
    const monthlyInvoices = [
      ...sharedInvoices,
      {
        invoiceNumber: 'IN203',
        customerName: 'Buyer May',
        customerContact: '9876543222',
        versions: [{
          invoiceDate: '18-05-2026',
          salesPerson: 'Rahul',
          totalAmount: 6000,
          receivedAmount: 6000,
          paymentStatus: 'Paid',
        }],
      },
    ];

    const all = computeMonthlyBreakdown({
      invoiceHistory: monthlyInvoices,
      teamMembers: team,
      commissionBasis: 'collected',
      commissionEnabled: true,
    });

    expect(all.months.map(m => m.ym)).toEqual(['2026-06', '2026-05']);
    const june = all.months[0];
    expect(june.label).toBe('Jun 2026');
    expect(june.confirmedOrders).toBe(2);
    expect(june.confirmedBilled).toBe(14000);
    expect(june.collectedRevenue).toBe(11000);
    expect(june.earnedCommission).toBe(280);

    const junePavan = june.byRep.find(r => r.name === 'Pavan');
    const juneRahul = june.byRep.find(r => r.name === 'Rahul');
    expect(junePavan.confirmedOrders).toBe(1.5);
    expect(junePavan.confirmedBilled).toBe(9000);
    expect(juneRahul.confirmedOrders).toBe(0.5);
    expect(juneRahul.confirmedBilled).toBe(5000);

    const rahulOnly = computeMonthlyBreakdown({
      invoiceHistory: monthlyInvoices,
      teamMembers: team,
      commissionBasis: 'collected',
      commissionEnabled: true,
      selectedRep: 'Rahul',
      yearFilter: '2026',
    });
    expect(rahulOnly.months.map(m => m.ym)).toEqual(['2026-06', '2026-05']);
    expect(rahulOnly.totals.confirmedBilled).toBe(11000); // 5000 (Jun split) + 6000 (May sole)
    expect(rahulOnly.totals.confirmedOrders).toBe(1.5);
  });
});
