export const COMPANY_ACCOUNT = 'Company Account';

export const DEDUCTION_REASONS = [
  'None',
  'Courier / Transport Paid',
  'Customer Short-Paid / Discount',
  'Rep Expense / Loading',
  'Bank / TDS / Other',
];

export const PAYMENT_MODES = ['UPI', 'Bank Transfer', 'Cash', 'Cheque', 'NEFT/RTGS'];

const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

export function isCustomerShortReason(reason) {
  return String(reason || '').toLowerCase().includes('short-paid') || String(reason || '').toLowerCase().includes('discount');
}

/**
 * Compute multi-hop collection, handover, deduction, and company settlement reconciliation for a single invoice.
 */
export function summarizeInvoiceCashflow(inv) {
  const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
  const invoiceTotal = Math.max(0, parseFloat(latest?.totalAmount ?? inv?.totalAmount) || 0);
  const entries = Array.isArray(inv?.cashflowEntries) ? inv.cashflowEntries.filter(Boolean) : [];
  const hasEntries = entries.length > 0;

  if (!hasEntries) {
    const legacyPaid = Math.max(0, parseFloat(latest?.receivedAmount ?? inv?.receivedAmount) || 0);
    const legacyStatus = latest?.paymentStatus || inv?.paymentStatus || (legacyPaid >= invoiceTotal && invoiceTotal > 0 ? 'Paid' : legacyPaid > 0 ? 'Partial' : 'Pending');
    return {
      invoiceTotal: round2(invoiceTotal),
      hasEntries: false,
      entries: [],
      customerPaid: round2(legacyPaid),
      settledToCompany: 0,
      untrackedLegacyPaid: round2(legacyPaid),
      totalDeductions: 0,
      customerWriteOff: 0,
      repDeductions: 0,
      holderBalances: {},
      totalHeldByReps: 0,
      customerBalanceDue: round2(Math.max(0, invoiceTotal - legacyPaid)),
      computedReceivedAmount: round2(legacyPaid),
      computedPaymentStatus: legacyStatus,
      deductionNotes: [],
    };
  }

  let customerPaid = 0;
  let settledToCompany = 0;
  let totalDeductions = 0;
  let customerWriteOff = 0;
  let repDeductions = 0;
  const holderMap = new Map();
  const deductionNotes = [];

  const addHolder = (name, delta) => {
    const key = String(name || '').trim();
    if (!key || key === COMPANY_ACCOUNT || key.toLowerCase() === 'customer') return;
    holderMap.set(key, (holderMap.get(key) || 0) + delta);
  };

  entries.forEach(e => {
    const amt = Math.max(0, parseFloat(e.amount) || 0);
    const ded = Math.max(0, parseFloat(e.deductionAmount) || 0);
    const reason = e.deductionReason || 'None';
    const type = e.type || 'collection';

    if (ded > 0) {
      totalDeductions += ded;
      if (isCustomerShortReason(reason)) {
        customerWriteOff += ded;
      } else {
        repDeductions += ded;
      }
      deductionNotes.push({
        id: e.id,
        date: e.date || '',
        amount: round2(ded),
        reason,
        note: e.note || '',
        by: e.fromParty || e.toAccount || '',
      });
    }

    if (type === 'collection') {
      customerPaid += amt;
      if (e.toAccount === COMPANY_ACCOUNT) {
        settledToCompany += amt;
      } else if (e.toAccount) {
        addHolder(e.toAccount, amt);
      }
      // If a rep collected AND deducted courier/expense at collection, reduce their held cash only if net was already stored in amt,
      // Wait: amt is what was received; if rep paid courier out of collected cash later, that's a deduction on handover/settlement.
      // If rep paid courier at collection (`!isCustomerShortReason`), amt is cash received from customer, so rep holds `amt - ded`.
      if (e.toAccount && e.toAccount !== COMPANY_ACCOUNT && ded > 0 && !isCustomerShortReason(reason)) {
        addHolder(e.toAccount, -ded);
      }
    } else if (type === 'handover') {
      if (e.fromParty) addHolder(e.fromParty, -(amt + ded));
      if (e.toAccount === COMPANY_ACCOUNT) {
        settledToCompany += amt;
      } else if (e.toAccount) {
        addHolder(e.toAccount, amt);
      }
    } else if (type === 'settlement') {
      if (e.fromParty) addHolder(e.fromParty, -(amt + ded));
      settledToCompany += amt;
    }
  });

  const holderBalances = {};
  let totalHeldByReps = 0;
  holderMap.forEach((val, key) => {
    const rounded = round2(val);
    if (Math.abs(rounded) >= 0.01) {
      holderBalances[key] = rounded;
      if (rounded > 0) totalHeldByReps += rounded;
    }
  });

  const effectiveCoveredByCustomer = customerPaid + customerWriteOff;
  const customerBalanceDue = Math.max(0, invoiceTotal - effectiveCoveredByCustomer);
  const computedReceivedAmount = round2(customerPaid);
  const computedPaymentStatus = (invoiceTotal > 0 && effectiveCoveredByCustomer >= invoiceTotal - 0.01)
    ? 'Paid'
    : customerPaid > 0
      ? 'Partial'
      : 'Pending';

  return {
    invoiceTotal: round2(invoiceTotal),
    hasEntries: true,
    entries,
    customerPaid: round2(customerPaid),
    settledToCompany: round2(settledToCompany),
    untrackedLegacyPaid: 0,
    totalDeductions: round2(totalDeductions),
    customerWriteOff: round2(customerWriteOff),
    repDeductions: round2(repDeductions),
    holderBalances,
    totalHeldByReps: round2(totalHeldByReps),
    customerBalanceDue: round2(customerBalanceDue),
    computedReceivedAmount,
    computedPaymentStatus,
    deductionNotes,
  };
}

/**
 * Aggregate cashflow, holder balances ("who holds how much company money"),
 * courier/expense deductions, and settlement status across all invoices.
 */
export function computeGlobalCashflowSummary(invoiceHistory = []) {
  let totalInvoiced = 0;
  let totalCustomerPaid = 0;
  let totalSettledToCompany = 0;
  let totalHeldByReps = 0;
  let totalCourierAndExpenses = 0;
  let totalCustomerDiscountOrShort = 0;
  let untrackedLegacyPaid = 0;

  const holderTotals = new Map();
  const invoicesWithHeldCash = [];
  const allTransactions = [];

  (Array.isArray(invoiceHistory) ? invoiceHistory : []).forEach(inv => {
    if (!inv) return;
    const sum = summarizeInvoiceCashflow(inv);
    totalInvoiced += sum.invoiceTotal;
    totalCustomerPaid += sum.customerPaid;
    totalSettledToCompany += sum.settledToCompany;
    totalHeldByReps += sum.totalHeldByReps;
    totalCourierAndExpenses += sum.repDeductions;
    totalCustomerDiscountOrShort += sum.customerWriteOff;
    untrackedLegacyPaid += sum.untrackedLegacyPaid;

    Object.entries(sum.holderBalances).forEach(([holder, amt]) => {
      if (amt <= 0) return;
      if (!holderTotals.has(holder)) {
        holderTotals.set(holder, { name: holder, amount: 0, invoiceCount: 0, invoiceNumbers: [] });
      }
      const h = holderTotals.get(holder);
      h.amount += amt;
      h.invoiceCount += 1;
      h.invoiceNumbers.push(inv.invoiceNumber);
    });

    if (sum.totalHeldByReps > 0) {
      invoicesWithHeldCash.push({
        invoiceNumber: inv.invoiceNumber,
        customerName: inv.customerName || '',
        summary: sum,
      });
    }

    sum.entries.forEach(e => {
      allTransactions.push({
        ...e,
        invoiceNumber: inv.invoiceNumber,
        customerName: inv.customerName || '',
      });
    });
  });

  const holders = Array.from(holderTotals.values())
    .map(h => ({ ...h, amount: round2(h.amount) }))
    .sort((a, b) => b.amount - a.amount);

  allTransactions.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  return {
    totalInvoiced: round2(totalInvoiced),
    totalCustomerPaid: round2(totalCustomerPaid),
    totalSettledToCompany: round2(totalSettledToCompany),
    totalHeldByReps: round2(totalHeldByReps),
    totalCourierAndExpenses: round2(totalCourierAndExpenses),
    totalCustomerDiscountOrShort: round2(totalCustomerDiscountOrShort),
    untrackedLegacyPaid: round2(untrackedLegacyPaid),
    holders,
    invoicesWithHeldCash,
    allTransactions,
  };
}

/**
 * Compute fixed global KPIs across ALL invoices so top cards never change when switching tabs.
 * Guarantees:
 *  - paidCount + unpaidCount === totalCount
 *  - settledCount + needsSettlementCount === paidCount
 *  - settledToCompany + needToSettle + repDeductions === totalCollected (when totalCollected >= settledToCompany + repDeductions)
 */
export function computeInvoicesGlobalKpis(invoiceHistory = []) {
  const list = Array.isArray(invoiceHistory) ? invoiceHistory.filter(Boolean) : [];
  let totalCollected = 0;
  let settledToCompany = 0;
  let repDeductions = 0;
  let unpaidByCustomers = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let settledCount = 0;
  let needsSettlementCount = 0;

  list.forEach(inv => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const tot = Math.max(0, parseFloat(latest?.totalAmount ?? inv.totalAmount) || 0);
    const rec = Math.max(0, parseFloat(latest?.receivedAmount ?? inv.receivedAmount) || 0);
    const cf = summarizeInvoiceCashflow(inv);

    if (rec <= 0 && !cf.hasEntries) {
      unpaidCount++;
      unpaidByCustomers += tot;
    } else {
      paidCount++;
      totalCollected += rec;
      settledToCompany += cf.settledToCompany || 0;
      repDeductions += cf.repDeductions || 0;
      if (cf.hasEntries && cf.totalHeldByReps === 0 && cf.settledToCompany > 0) {
        settledCount++;
      } else {
        needsSettlementCount++;
      }
    }
  });

  const roundedCollected = Math.round(totalCollected);
  const roundedSettled = Math.round(settledToCompany);
  const roundedDeductions = Math.round(repDeductions);
  const needToSettle = Math.max(0, roundedCollected - roundedSettled - roundedDeductions);

  return {
    totalCount: list.length,
    totalCollected: roundedCollected,
    settledToCompany: roundedSettled,
    repDeductions: roundedDeductions,
    needToSettle,
    unpaidByCustomers: Math.round(unpaidByCustomers),
    paidCount,
    unpaidCount,
    settledCount,
    needsSettlementCount,
  };
}
