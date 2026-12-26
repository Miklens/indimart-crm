import { describe, it, expect } from 'vitest';
import {
  COMPANY_ACCOUNT,
  summarizeInvoiceCashflow,
  computeGlobalCashflowSummary,
  computeInvoicesGlobalKpis,
} from '../paymentSettlement';

describe('paymentSettlement multi-hop cashflow & deductions', () => {
  it('tracks Farmer -> Rep -> Me -> Company with courier deduction accurately', () => {
    const inv = {
      invoiceNumber: 'IN501',
      customerName: 'Ramesh Farm',
      versions: [{ totalAmount: 10000, receivedAmount: 0, paymentStatus: 'Pending' }],
      cashflowEntries: [
        {
          id: 'c1',
          date: '2026-12-10',
          type: 'collection',
          fromParty: 'Customer',
          toAccount: 'Rahul',
          amount: 10000,
          mode: 'UPI',
        },
        {
          id: 'c2',
          date: '2026-12-11',
          type: 'handover',
          fromParty: 'Rahul',
          toAccount: 'Pavan',
          amount: 10000,
          mode: 'UPI',
        },
        {
          id: 'c3',
          date: '2026-12-12',
          type: 'settlement',
          fromParty: 'Pavan',
          toAccount: COMPANY_ACCOUNT,
          amount: 9550,
          deductionAmount: 450,
          deductionReason: 'Courier / Transport Paid',
          note: 'Paid VRL transport charges',
          mode: 'Bank Transfer',
        },
      ],
    };

    const s = summarizeInvoiceCashflow(inv);
    expect(s.customerPaid).toBe(10000);
    expect(s.settledToCompany).toBe(9550);
    expect(s.repDeductions).toBe(450);
    expect(s.totalHeldByReps).toBe(0);
    expect(s.holderBalances).toEqual({});
    expect(s.computedPaymentStatus).toBe('Paid');
  });

  it('tracks partial cash still held by reps and customer short-paid discount', () => {
    const inv1 = {
      invoiceNumber: 'IN502',
      customerName: 'Suresh',
      versions: [{ totalAmount: 8000 }],
      cashflowEntries: [
        {
          id: 'c1',
          date: '2026-12-15',
          type: 'collection',
          fromParty: 'Customer',
          toAccount: 'Rahul',
          amount: 7600,
          deductionAmount: 400,
          deductionReason: 'Customer Short-Paid / Discount',
          note: 'Agreed ₹400 discount',
          mode: 'Cash',
        },
        {
          id: 'c2',
          date: '2026-12-16',
          type: 'settlement',
          fromParty: 'Rahul',
          toAccount: COMPANY_ACCOUNT,
          amount: 5000,
          mode: 'UPI',
        },
      ],
    };

    const s = summarizeInvoiceCashflow(inv1);
    expect(s.customerPaid).toBe(7600);
    expect(s.customerWriteOff).toBe(400);
    expect(s.customerBalanceDue).toBe(0);
    expect(s.computedPaymentStatus).toBe('Paid');
    expect(s.settledToCompany).toBe(5000);
    expect(s.holderBalances.Rahul).toBe(2600);
    expect(s.totalHeldByReps).toBe(2600);

    const global = computeGlobalCashflowSummary([inv1]);
    expect(global.totalSettledToCompany).toBe(5000);
    expect(global.totalHeldByReps).toBe(2600);
    expect(global.totalCustomerDiscountOrShort).toBe(400);
    expect(global.holders[0]).toMatchObject({ name: 'Rahul', amount: 2600, invoiceCount: 1 });
  });

  it('reconciles global KPI totals exactly across paid, settled, needs-settlement, and unpaid invoices', () => {
    const sample = [
      // 1. Settled directly to Company
      {
        invoiceNumber: 'IN1',
        versions: [{ totalAmount: 16800, receivedAmount: 16800, paymentStatus: 'Paid' }],
        cashflowEntries: [{ id: 'a', date: '2026-12-20', type: 'collection', fromParty: 'Customer', toAccount: COMPANY_ACCOUNT, amount: 16800 }],
      },
      // 2. Paid (untracked legacy -> needs settlement)
      {
        invoiceNumber: 'IN2',
        versions: [{ totalAmount: 6615, receivedAmount: 6615, paymentStatus: 'Paid' }],
      },
      // 3. Partial payment held by rep
      {
        invoiceNumber: 'IN3',
        versions: [{ totalAmount: 5000, receivedAmount: 2000, paymentStatus: 'Partial' }],
        cashflowEntries: [{ id: 'b', date: '2026-12-21', type: 'collection', fromParty: 'Customer', toAccount: 'Pavan', amount: 2000 }],
      },
      // 4. Unpaid quote
      {
        invoiceNumber: 'IN4',
        versions: [{ totalAmount: 9450, receivedAmount: 0, paymentStatus: 'Pending' }],
      },
    ];

    const kpis = computeInvoicesGlobalKpis(sample);
    expect(kpis.totalCount).toBe(4);
    expect(kpis.paidCount + kpis.unpaidCount).toBe(kpis.totalCount);
    expect(kpis.settledCount + kpis.needsSettlementCount).toBe(kpis.paidCount);
    expect(kpis.settledToCompany + kpis.needToSettle + kpis.repDeductions).toBe(kpis.totalCollected);

    expect(kpis.totalCollected).toBe(16800 + 6615 + 2000);
    expect(kpis.settledToCompany).toBe(16800);
    expect(kpis.needToSettle).toBe(6615 + 2000);
    expect(kpis.unpaidByCustomers).toBe(9450);
  });
});
