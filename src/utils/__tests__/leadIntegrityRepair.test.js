import { describe, it, expect, vi } from 'vitest';
import { auditLeadIntegrity, buildRepairPlan, extractSplitCandidatesFromRemarks } from '../leadIntegrityRepair';
import { getLeadForInvoice, isValidContactPhone } from '../dataConfig';
import { findDuplicateLeadInList } from '../deduplication';
import { fsCreateLeadSafe } from '../../services/firestoreService';

vi.mock('../../firebase', () => ({
  getDb: () => null,
}));

describe('leadIntegrityRepair & merge prevention', () => {
  it('fsCreateLeadSafe returns { id, data } with assigned id when db is unavailable', async () => {
    const res = await fsCreateLeadSafe({ customerName: 'Test Buyer', contact: '9845012345' }, 571);
    expect(res).toEqual({
      id: 'IM571',
      data: { customerName: 'Test Buyer', contact: '9845012345', id: 'IM571' },
    });
  });
  it('rejects dummy phones in isValidContactPhone and blocks stale cross-linked leadId in getLeadForInvoice', () => {
    expect(isValidContactPhone('0000000000')).toBe(false);
    expect(isValidContactPhone('9696969696')).toBe(true);
    expect(isValidContactPhone('7829631465')).toBe(true);

    const leads = [
      { id: 'IM406', customerName: 'Mahanthesh H P', contact: '7829631465' },
      { id: 'IM426', customerName: 'Viv', contact: '6362082391' },
      { id: 'IM499', customerName: 'Unknown', contact: '0000000000' },
    ];

    const crossLinkedInv = {
      invoiceNumber: 'PI/26-27/IN138',
      leadId: 'IM426', // Wrongly points to Viv!
      customerName: 'Mahanthesh H P',
      customerContact: '7829631465',
    };
    const resolved = getLeadForInvoice(crossLinkedInv, leads);
    expect(resolved?.id).toBe('IM406');

    const dummyInv = {
      invoiceNumber: 'PI/26-27/IN999',
      leadId: '',
      customerName: 'Random Buyer',
      customerContact: '0000000000',
    };
    expect(getLeadForInvoice(dummyInv, leads)).toBeNull();
  });

  it('never merges two leads with distinct valid phone numbers even if remarks match substrings', () => {
    const existing = [
      {
        id: 'IM406',
        customerName: 'Mahanthesh H P',
        contact: '7829631465',
        date: '2026-10-08',
        product: 'WeeDrop',
        remarks: 'Query ID: Q-12345678 | Email: m@example.com',
        timestamp: 1700000000000,
      },
    ];
    const incoming = {
      customerName: 'Viv',
      contact: '6362082391',
      date: '2026-11-02',
      product: 'Goweed',
      remarks: 'Query ID: Q-12345678',
      timestamp: 1700001000000,
    };
    expect(findDuplicateLeadInList(existing, incoming)).toBeNull();
  });

  it('detects and repairs Mahanthesh (IM406) & Viv (IM426) cross-contamination and duplicate client rates', () => {
    const leads = [
      {
        id: 'IM406',
        customerName: 'Mahanthesh H P',
        contact: '7829631465',
        date: '08-10-2026',
        product: 'Goweed',
        orderValue: 1743,
        paymentStatus: 'Paid',
        remarks: 'Query ID: IMQ-406999',
        productPrices: [
          { productName: 'WeeDrop', price: 320, gst: 5, hsn: '31010099', unit: 'Ltr', invoiceNumber: 'PI/26-27/IN138' },
          { productName: 'WeeDrop ', price: 300, gst: 5, hsn: '31010099', unit: 'Ltr', invoiceNumber: 'PI/26-27/IN137' },
          { productName: 'Cosmo', price: 750, gst: 5, hsn: '31010099', unit: 'Ltr', invoiceNumber: 'PI/26-27/IN138' },
          { productName: 'Cosmo', price: 750, gst: 5, hsn: '31010099', unit: 'Ltr', invoiceNumber: 'PI/26-27/IN138' },
          { productName: 'Goweed', price: 1743, gst: 5, hsn: '31010099', unit: 'Ltr', invoiceNumber: 'PI/26-27/IN200' },
        ],
      },
      {
        id: 'IM426',
        customerName: 'Viv',
        contact: '6362082391',
        date: '02-11-2026',
        product: 'Goweed',
        orderValue: 4148,
        paymentStatus: 'Paid',
        deliveryStatus: 'Material Reached',
        dispatchDate: '14-12-2026',
        remarks: 'Enquiry for Goweed',
      },
      {
        id: 'IM500',
        customerName: 'Third Buyer',
        contact: '9880011223',
        date: '05-11-2026',
        product: 'Goweed',
        orderValue: 1743,
        paymentStatus: 'Paid',
      },
    ];

    const invoiceHistory = [
      {
        invoiceNumber: 'PI/26-27/IN138',
        leadId: 'IM426', // Cross-linked to Viv!
        customerName: 'Mahanthesh H P',
        customerContact: '7829631465',
        invoiceDate: '13-10-2026',
        totalAmount: 4148,
        paymentStatus: 'Paid',
        items: [
          { name: 'WeeDrop', qty: 10, rate: 320, gst: 5, hsn: '31010099', per: 'Ltr' },
          { name: 'Cosmo', qty: 1, rate: 750, gst: 5, hsn: '31010099', per: 'Ltr' },
        ],
      },
      {
        invoiceNumber: 'PI/26-27/IN200',
        leadId: 'IM500',
        customerName: 'Third Buyer',
        customerContact: '9880011223',
        invoiceDate: '06-11-2026',
        totalAmount: 1743,
        paymentStatus: 'Paid',
        items: [{ name: 'Goweed', qty: 1, rate: 1743, gst: 5, hsn: '31010099', per: 'Ltr' }],
      },
    ];

    const audit = auditLeadIntegrity({ leads, invoiceHistory, customers: [] });
    const issueIds = audit.issues.map(i => i.id);

    expect(issueIds).toContain('inv-link-PI/26-27/IN138');
    expect(issueIds).toContain('lead-corrupt-IM406');
    expect(issueIds).toContain('lead-corrupt-IM426');

    const safeIds = audit.issues.filter(i => i.autoSelected).map(i => i.id);
    const plan = buildRepairPlan(safeIds, audit, { leads, invoiceHistory });

    const repairedInv138 = plan.invoiceUpdates.find(i => i.invoiceNumber === 'PI/26-27/IN138');
    expect(repairedInv138?.leadId).toBe('IM406');

    const repaired406 = plan.leadUpdates.find(l => l.id === 'IM406');
    expect(repaired406?.product).toContain('WeeDrop');
    // Foreign IN200 rate and duplicate WeeDrop/Cosmo entries removed -> strictly 2 unique rates
    expect(repaired406?.productPrices).toHaveLength(2);

    const repaired426 = plan.leadUpdates.find(l => l.id === 'IM426');
    expect(repaired426?.paymentStatus).toBe('Pending');
    expect(repaired426?.deliveryStatus).toBe('Pending');
    expect(repaired426?.orderValue).toBe(0);
  });

  it('splits merged multi-buyer enquiries out of remarks while ignoring seller phone and IndiaMART helpline', () => {
    const mergedLead = {
      id: 'IM350',
      date: '2026-10-10',
      customerName: 'Ramesh',
      contact: '9845012345',
      product: 'WeeDrop',
      remarks: 'Buyer: Ramesh | Mob: 9845012345 | Call Us: 9696969696 | Subject: Requirement for Goweed | Buyer: Suresh | Mob: 9900112233 | City: Pune',
    };

    const split = extractSplitCandidatesFromRemarks(mergedLead, '9886098860');
    expect(split).not.toBeNull();
    expect(split.splitLeads).toHaveLength(1);
    expect(split.splitLeads[0].contact).toBe('9900112233');
    expect(split.splitLeads[0].customerName).toBe('Suresh');
    expect(split.splitLeads[0].product).toBe('Goweed');
    expect(split.splitLeads[0].city).toBe('Pune');
  });

  it('does not falsely flag multi-item (+N more) lead products matching their verified invoice', () => {
    const leads = [
      {
        id: 'IM567',
        customerName: 'K Sambandam gurukkal',
        contact: '9443322110',
        product: 'Mikderma - Trichoderma (+1 more)',
        orderValue: 3500,
        paymentStatus: 'Paid',
        productPrices: [
          { productName: 'Mikderma - Trichoderma', price: 150, gst: 5, hsn: '31010099', unit: 'Ltr', invoiceNumber: 'PI/26-27/IN152' },
          { productName: 'Cosmo', price: 750, gst: 5, hsn: '31010099', unit: 'Ltr', invoiceNumber: 'PI/26-27/IN152' },
        ],
      },
    ];
    const invoiceHistory = [
      {
        invoiceNumber: 'PI/26-27/IN152',
        leadId: 'IM567',
        customerName: 'K Sambandam gurukkal',
        customerContact: '9443322110',
        invoiceDate: '13-12-2026',
        totalAmount: 3500,
        paymentStatus: 'Paid',
        items: [
          { name: 'Mikderma - Trichoderma', qty: 10, rate: 150, gst: 5, hsn: '31010099', per: 'Ltr' },
          { name: 'Cosmo', qty: 2, rate: 750, gst: 5, hsn: '31010099', per: 'Ltr' },
        ],
      },
    ];

    const audit = auditLeadIntegrity({ leads, invoiceHistory, customers: [] });
    expect(audit.issues).toHaveLength(0);
  });

  it('clears and updates leadId inside all invoice versions so repaired cross-links do not revert', () => {
    const leads = [
      { id: 'IM433', customerName: 'Vrik Pharma Private Limited', contact: '9888877777' },
      { id: 'IM448', customerName: 'Saket Reddy Store', contact: '9900891333' },
      { id: 'IM424', customerName: 'Ayyappa deals', contact: '9111122222' },
    ];
    const invoiceHistory = [
      {
        invoiceNumber: 'PI/26-27/IN144',
        leadId: 'IM433',
        customerName: 'Sri Harihara Industries',
        customerContact: '9341226669',
        createdAt: '2026-12-01T10:00:00Z',
        versions: [
          { invoiceNumber: 'PI/26-27/IN144', version: 1, leadId: 'IM433', customerName: 'Sri Harihara Industries', customerContact: '9341226669' },
        ],
      },
      {
        invoiceNumber: 'PI/26-27/IN141',
        leadId: 'IM424',
        customerName: 'Thammareddy Saket Reddy Store',
        customerContact: '9900891333',
        createdAt: '2026-12-02T10:00:00Z',
        versions: [
          { invoiceNumber: 'PI/26-27/IN141', version: 1, leadId: 'IM424', customerName: 'Thammareddy Saket Reddy Store', customerContact: '9900891333' },
          { invoiceNumber: 'PI/26-27/IN141', version: 2, leadId: 'IM424', customerName: 'Thammareddy Saket Reddy Store', customerContact: '9900891333' },
        ],
      },
    ];

    const audit = auditLeadIntegrity({ leads, invoiceHistory, customers: [] });
    expect(audit.issues.map(i => i.id)).toEqual([
      'inv-link-PI/26-27/IN144',
      'inv-link-PI/26-27/IN141',
    ]);

    const plan = buildRepairPlan(audit.issues.map(i => i.id), audit, { leads, invoiceHistory });
    const repaired144 = plan.invoiceUpdates.find(i => i.invoiceNumber === 'PI/26-27/IN144');
    const repaired141 = plan.invoiceUpdates.find(i => i.invoiceNumber === 'PI/26-27/IN141');

    expect(repaired144.leadId).toBe('');
    expect(repaired144.versions.every(v => v.leadId === '')).toBe(true);
    expect(repaired141.leadId).toBe('IM448');
    expect(repaired141.versions.every(v => v.leadId === 'IM448')).toBe(true);

    const postAudit = auditLeadIntegrity({
      leads,
      invoiceHistory: [repaired144, repaired141],
      customers: [],
    });
    expect(postAudit.issues).toHaveLength(0);
  });
});
