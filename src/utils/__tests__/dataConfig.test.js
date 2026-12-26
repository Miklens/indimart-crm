import { describe, it, expect } from 'vitest';
import {
  resolveFinancialYearCode,
  generateInvoiceNumber,
  normalizeContact,
  numberToWords,
  flattenInvoices,
  getLeadForInvoice,
  getTelLink,
  parseLocation,
  DATA_CONFIG,
  computeAutoLeadStatus,
} from '../dataConfig';

describe('resolveFinancialYearCode & generateInvoiceNumber', () => {
  it('computes April-March Indian financial year accurately across calendar boundary', () => {
    // Feb 2026 belongs to FY 25-26
    expect(resolveFinancialYearCode({}, new Date(2026, 1, 15))).toBe('25-26');
    // March 2026 belongs to FY 25-26
    expect(resolveFinancialYearCode({}, new Date(2026, 2, 31))).toBe('25-26');
    // April 2026 belongs to FY 26-27
    expect(resolveFinancialYearCode({}, new Date(2026, 3, 1))).toBe('26-27');
    // Dec 2026 belongs to FY 26-27
    expect(resolveFinancialYearCode({}, new Date(2026, 11, 12))).toBe('26-27');
  });

  it('respects explicit invoiceFinYear and invoiceStartNumber overrides', () => {
    const history = [{ invoiceNumber: 'PI/25-26/IN142' }];
    expect(
      generateInvoiceNumber(history, {
        invoiceFormat: 'custom',
        invoicePrefix: 'PI',
        invoiceFinYear: '26-27',
        invoiceStartNumber: '200',
      })
    ).toBe('PI/26-27/IN200');
  });

  it('increments from max invoice number when no start override is set', () => {
    const history = [
      { invoiceNumber: 'PI/25-26/IN105' },
      { invoiceNumber: 'PI/25-26/IN120' },
    ];
    expect(
      generateInvoiceNumber(
        history,
        { invoiceFormat: 'custom', invoicePrefix: 'PI', invoiceFinYear: 'auto' },
        new Date(2026, 1, 10) // Feb 2026 -> 25-26
      )
    ).toBe('PI/25-26/IN121');
  });

  it('generates standard IN numbers starting at IN101 when history is empty', () => {
    expect(generateInvoiceNumber([], { invoiceFormat: 'standard' })).toBe('IN101');
  });
});

describe('normalizeContact & getLeadForInvoice', () => {
  it('strips +91 / 91 country code and punctuation cleanly', () => {
    expect(normalizeContact('+91 98765-43210')).toBe('9876543210');
    expect(normalizeContact('919876543210')).toBe('9876543210');
    expect(normalizeContact('09876543210')).toBe('9876543210');
    expect(normalizeContact('')).toBe('');
  });

  it('matches leads by explicit leadId when phone matches, and guards against phone conflicts', () => {
    const leads = [
      { id: 'IM001', contact: '9876543210', timestamp: 100 },
      { id: 'IM002', contact: '9999988888', timestamp: 200 },
    ];
    expect(getLeadForInvoice({ leadId: 'IM001', customerContact: '9876543210' }, leads)?.id).toBe('IM001');
    expect(getLeadForInvoice({ leadId: 'IM001', customerContact: '9999988888' }, leads)?.id).toBe('IM002');
    expect(getLeadForInvoice({ customerContact: '+91 9999988888' }, leads)?.id).toBe('IM002');
    expect(getLeadForInvoice({ customerContact: '1111122222' }, leads)).toBeNull();
  });
});

describe('flattenInvoices & numberToWords', () => {
  it('preserves consignee fields when flattening versioned invoices', () => {
    const [flat] = flattenInvoices([
      {
        invoiceNumber: 'IN101',
        customerName: 'Acme Agro',
        customerContact: '9876543210',
        consigneeName: 'Acme Warehouse',
        consigneeGst: '29ABCDE1234F1Z5',
        versions: [{ invoiceDate: '2026-12-01', totalAmount: 1500, items: [{ name: 'Urea' }] }],
      },
    ]);
    expect(flat.consigneeName).toBe('Acme Warehouse');
    expect(flat.consigneeGst).toBe('29ABCDE1234F1Z5');
    expect(flat.totalAmount).toBe(1500);
  });

  it('converts amounts to Indian numbering words', () => {
    expect(numberToWords(125430)).toBe('one lakh twenty five thousand four hundred and thirty');
  });
});

describe('getTelLink & parseLocation', () => {
  it('formats valid domestic/international tel: URIs and rejects dummy/empty contacts', () => {
    expect(getTelLink('9876543210')).toBe('tel:+919876543210');
    expect(getTelLink('+971 50 123 4567')).toBe('tel:+971501234567');
    expect(getTelLink('0000000000')).toBe('');
    expect(getTelLink('')).toBe('');
  });

  it('normalizes composite city strings consistently', () => {
    expect(parseLocation('Bengaluru, Karnataka, India').city).toBe('Bengaluru');
  });
});

describe('simplified 4-status workflow & computeAutoLeadStatus', () => {
  it('exposes only New Enquiry, Quoted, Won, Lost options', () => {
    expect(DATA_CONFIG.getSimpleStatusOptions().map(o => o.value)).toEqual([
      'New Enquiry', 'Quoted', 'Won', 'Lost',
    ]);
    expect(DATA_CONFIG.getSimpleStatusLabel('Contacted')).toBe('New Enquiry');
    expect(DATA_CONFIG.getSimpleStatusLabel('Not Responding')).toBe('Lost');
    expect(DATA_CONFIG.getSimpleStatusLabel('Material Dispatched')).toBe('Won');
  });

  it('auto-syncs status: unpaid invoice -> Quoted, Paid -> Won, >14d without invoice -> Lost, manual -> preserved', () => {
    expect(computeAutoLeadStatus({
      lead: { id: 'IM1', date: '2026-12-10', status: 'New Enquiry' },
      leadInvoices: [],
      todayYmd: '2026-12-15',
    })).toBe('New Enquiry');

    // > 14 days old with no invoice -> Lost
    expect(computeAutoLeadStatus({
      lead: { id: 'IM2', date: '2026-11-25', status: 'New Enquiry' },
      leadInvoices: [],
      todayYmd: '2026-12-15',
    })).toBe('Lost');

    // > 14 days old WITH unpaid invoice -> Quoted (never auto-marked Lost)
    expect(computeAutoLeadStatus({
      lead: { id: 'IM3', date: '2026-11-01', status: 'New Enquiry' },
      leadInvoices: [{ versions: [{ totalAmount: 5000, receivedAmount: 0, paymentStatus: 'Pending' }] }],
      todayYmd: '2026-12-15',
    })).toBe('Quoted');

    // Paid invoice -> Won
    expect(computeAutoLeadStatus({
      lead: { id: 'IM4', date: '2026-11-01', status: 'Quoted' },
      leadInvoices: [{ versions: [{ totalAmount: 5000, receivedAmount: 5000, paymentStatus: 'Paid' }] }],
      todayYmd: '2026-12-15',
    })).toBe('Won');

    // Manual override -> preserved
    expect(computeAutoLeadStatus({
      lead: { id: 'IM5', date: '2026-11-01', status: 'Won', manualStatus: true },
      leadInvoices: [],
      todayYmd: '2026-12-15',
    })).toBe('Won');
  });
});
