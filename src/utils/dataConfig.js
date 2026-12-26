import { COUNTRIES, COUNTRY_MAP, detectCountry, getWhatsAppLink, getTelLink, parseLocation } from './countries';

export { COUNTRIES, COUNTRY_MAP, detectCountry, getWhatsAppLink, getTelLink, parseLocation };

export const PRODUCT_CATEGORIES = [
  'Biofertilizers', 'Biopesticides', 'Biostimulants', 'Humic Acid',
  'Fulvic Acids', 'Chemical Pesticides', 'Herbicides', 'Micronutrients', 'Macronutrients'
];

export const DATA_CONFIG = {
  statuses: {
    NEW_ENQUIRY: { label: 'New Enquiry', color: '#3b82f6', category: 'pipeline', stage: 1, isActive: true },
    CONTACTED: { label: 'Contacted', color: '#06b6d4', category: 'pipeline', stage: 2, isActive: true },
    QUOTED: { label: 'Quoted', color: '#f59e0b', category: 'quotation', stage: 3, isActive: true },
    NOT_RESPONDING: { label: 'Not Responding', color: '#94a3b8', category: 'lost', stage: 0, isActive: false },
    WON: { label: 'Won', color: '#10b981', category: 'won', stage: 4, isActive: true },
    LOST: { label: 'Lost', color: '#dc2626', category: 'lost', stage: 0, isActive: false },
    NOT_INTERESTED: { label: 'Not Interested', color: '#64748b', category: 'lost', stage: 0, isActive: false },
  },
  getStatusColor(status) {
    const clean = this.getSimpleStatusLabel(status);
    const found = Object.values(this.statuses).find(s => s.label === clean);
    return found ? found.color : '#94a3b8';
  },
  getLostStatuses() {
    return Object.values(this.statuses).filter(s => s.category === 'lost');
  },
  getLostStatusLabels() {
    return ['Lost', 'Closed Lost', 'Invalid Lead', 'No Response', 'No Current Requirement', 'Not Responding', 'Not Interested'];
  },
  getDeadStatusLabels() {
    return ['Lost', 'Closed Lost', 'Invalid Lead', 'No Response', 'No Current Requirement', 'Not Responding', 'Not Interested'];
  },
  getWonStatuses() {
    return Object.values(this.statuses).filter(s => s.category === 'won');
  },
  getWonStatusLabels() {
    return ['Won', 'Converted', 'Purchased', 'Repeat Customer', 'Material Dispatched', 'Material Reached'];
  },
  getContactedStatusLabels() {
    return ['Contacted', 'Requirement Discussed', 'Quoted', 'Quotation Requested', 'Quotation Sent', 'Negotiation', 'Won', 'Converted', 'Purchased', 'Repeat Customer', 'Material Dispatched', 'Material Reached'];
  },
  getQuotedStatusLabels() {
    return ['Quoted', 'Quotation Requested', 'Quotation Sent', 'Negotiation'];
  },
  getPipelineStatusLabels() {
    return ['New Enquiry', 'Contacted', 'Requirement Discussed'];
  },
  getSimpleStatusLabel(status) {
    const map = {
      'New Enquiry': 'New Enquiry',
      'Contacted': 'New Enquiry',
      'Requirement Discussed': 'New Enquiry',
      'Quotation Requested': 'Quoted',
      'Quotation Sent': 'Quoted',
      'Negotiation': 'Quoted',
      'Quoted': 'Quoted',
      'Converted': 'Won',
      'Purchased': 'Won',
      'Repeat Customer': 'Won',
      'Material Dispatched': 'Won',
      'Material Reached': 'Won',
      'Won': 'Won',
      'No Response': 'Lost',
      'Not Responding': 'Lost',
      'Not Interested': 'Lost',
      'No Current Requirement': 'Lost',
      'Invalid Lead': 'Lost',
      'Closed Lost': 'Lost',
      'Lost': 'Lost',
    };
    return map[status] || 'New Enquiry';
  },
  resolveStatusFromSimple(status) {
    return status;
  },
  getStatusGroupStatuses(group) {
    const groups = {
      all: ['New Enquiry', 'Contacted', 'Quoted', 'Not Responding', 'Won', 'Lost', 'Not Interested', 'Converted', 'Purchased', 'Repeat Customer', 'Material Dispatched', 'Material Reached'],
      pipeline: ['New Enquiry', 'Contacted', 'Requirement Discussed'],
      quoted: ['Quoted', 'Quotation Requested', 'Quotation Sent', 'Negotiation'],
      won: ['Won', 'Converted', 'Purchased', 'Repeat Customer', 'Material Dispatched', 'Material Reached'],
      inTransit: ['Material Dispatched'],
      delivered: ['Material Reached'],
      lost: ['Not Responding', 'Lost', 'Not Interested', 'Closed Lost', 'Invalid Lead', 'No Response', 'No Current Requirement'],
    };
    return groups[group] || [];
  },
  getStatusFilterOptions() {
    return [
      { id: 'all', label: 'All Statuses' },
      { id: 'pipeline', label: 'New Enquiry' },
      { id: 'quoted', label: 'Quoted' },
      { id: 'won', label: 'Won' },
      { id: 'lost', label: 'Lost' },
    ];
  },
  getSimpleStatusOptions() {
    return [
      { label: 'New Enquiry', value: 'New Enquiry' },
      { label: 'Quoted', value: 'Quoted' },
      { label: 'Won', value: 'Won' },
      { label: 'Lost', value: 'Lost' },
    ];
  },
  sources: [
    'IndiaMART Direct', 'IndiaMART BuyLead', 'IndiaMART Gmail', 'JustDial', 'Website',
    'Referral', 'WhatsApp', 'Email', 'Phone', 'Trade Show', 'Other'
  ],
  lostReasons: [
    'No Response', 'Not Interested', 'No Current Requirement', 'Price Too High',
    'Competitor Selected', 'Product Not Available', 'Location Issue', 'Invalid Contact', 'Other'
  ],
  allStatusLabels() {
    return ['New Enquiry', 'Quoted', 'Won', 'Lost'];
  }
};

export function stripHtmlTags(val) {
  if (!val) return '';
  return String(val).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function getLocalYmd(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseLeadDateMs(lead) {
  const raw = String(lead?.date || '').trim();
  if (raw) {
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
      const t = new Date(`${raw.slice(0, 10)}T12:00:00`).getTime();
      if (Number.isFinite(t)) return t;
    }
    const dmy = raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (dmy) {
      const t = new Date(`${dmy[3]}-${dmy[2]}-${dmy[1]}T12:00:00`).getTime();
      if (Number.isFinite(t)) return t;
    }
    const parsed = new Date(raw).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  const ts = Number(lead?.timestamp);
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

/**
 * Compute automatic lead status from invoice presence, payment status, and 14-day ageing:
 * - Manual overrides (`lead.manualStatus === true`) are always preserved.
 * - Linked invoice Paid -> 'Won'.
 * - Linked invoice not Paid -> 'Quoted' (never auto-marked Lost).
 * - No linked invoice & age > 14 days -> 'Lost'.
 * - Otherwise -> 'New Enquiry'.
 */
export function computeAutoLeadStatus({ lead, leadInvoices = [], todayYmd = getLocalYmd() } = {}) {
  if (!lead) return 'New Enquiry';
  if (lead.manualStatus) {
    return DATA_CONFIG.getSimpleStatusLabel(lead.status);
  }
  if (Array.isArray(leadInvoices) && leadInvoices.length > 0) {
    let totalReceived = 0;
    let totalValue = 0;
    let anyPaid = false;
    leadInvoices.forEach(inv => {
      const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      totalReceived += parseFloat(latest?.receivedAmount) || 0;
      totalValue += parseFloat(latest?.totalAmount) || 0;
      if (latest?.paymentStatus === 'Paid') anyPaid = true;
    });
    const isPaid = anyPaid || (totalValue > 0 && totalReceived >= totalValue);
    return isPaid ? 'Won' : 'Quoted';
  }
  const leadMs = parseLeadDateMs(lead);
  const todayMs = new Date(`${todayYmd}T12:00:00`).getTime();
  if (leadMs > 0 && Number.isFinite(todayMs)) {
    const ageDays = Math.floor((todayMs - leadMs) / 86400000);
    if (ageDays > 14) return 'Lost';
  }
  return 'New Enquiry';
}

export function formatDate(date) {
  const d = new Date(date);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}-${month}-${year}`;
}

export function normalizeDisplayDate(dateStr) {
  if (!dateStr) return '';
  if (dateStr.includes('T')) return formatDate(new Date(dateStr));
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const [y, m, d] = dateStr.split('-');
    return `${d}-${m}-${y}`;
  }
  return dateStr;
}

export function numberToWords(num) {
  const n = Math.floor(Math.abs(Number(num) || 0));
  const a = ['', 'one ', 'two ', 'three ', 'four ', 'five ', 'six ', 'seven ', 'eight ', 'nine ',
    'ten ', 'eleven ', 'twelve ', 'thirteen ', 'fourteen ', 'fifteen ', 'sixteen ',
    'seventeen ', 'eighteen ', 'nineteen '];
  const b = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const s = n.toString();
  if (s.length > 9) return 'overflow';
  const p = ('000000000' + s).substr(-9).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})$/);
  if (!p) return '';
  const seg = (g) => a[Number(g)] || b[Number(g[0])] + (a[Number(g[1])] ? ' ' + a[Number(g[1])] : '') + ' ';
  let str = '';
  str += Number(p[1]) ? seg(p[1]) + 'crore ' : '';
  str += Number(p[2]) ? seg(p[2]) + 'lakh ' : '';
  str += Number(p[3]) ? seg(p[3]) + 'thousand ' : '';
  str += Number(p[4]) ? a[Number(p[4])] + 'hundred ' : '';
  str += Number(p[5]) ? ((str !== '') ? 'and ' : '') + seg(p[5]) : '';
  const cleaned = str.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : '';
}

export function flattenInvoices(invoiceHistory) {
  return (invoiceHistory || []).map(inv => {
    const versions = inv.versions?.length ? inv.versions : [inv];
    const latest = versions[versions.length - 1];
    return {
      id: latest.id || inv.invoiceNumber,
      invoiceNumber: inv.invoiceNumber, invoiceDate: latest.invoiceDate,
      customerName: inv.customerName, customerContact: inv.customerContact,
      customerGst: inv.customerGst, customerCity: inv.customerCity, customerState: inv.customerState,
      leadId: inv.leadId, items: latest.items, totalAmount: latest.totalAmount,
      otherCharges: latest.otherCharges || 0, roundOff: latest.roundOff || 0,
      receivedAmount: latest.receivedAmount || 0, paymentStatus: latest.paymentStatus || 'Pending',
      status: latest.status, salesPerson: latest.salesPerson ?? inv.salesPerson ?? '',
      versions, latestVersion: inv.latestVersion || versions.length,
      createdAt: inv.createdAt, updatedAt: inv.updatedAt,
      consigneeName: inv.consigneeName || '',
      consigneeAddr: inv.consigneeAddr || '',
      consigneeState: inv.consigneeState || '',
      consigneeMob: inv.consigneeMob || '',
      consigneeGst: inv.consigneeGst || '',
      companyName: inv.companyName || '',
      companyAddress: inv.companyAddress || '',
      companyGst: inv.companyGst || '',
      companyMobile: inv.companyMobile || '',
      companyEmail: inv.companyEmail || '',
      companyBankName: inv.companyBankName || '',
      companyAccNo: inv.companyAccNo || '',
      companyBranch: inv.companyBranch || '',
      companyIfsc: inv.companyIfsc || '',
      companyVat: inv.companyVat || '',
      companyCst: inv.companyCst || '',
      companyPan: inv.companyPan || '',
      deliveryNote: inv.deliveryNote || '',
      paymentTerms: inv.paymentTerms || '',
      supplierRef: inv.supplierRef || '',
      otherRef: inv.otherRef || '',
      buyerOrderNo: inv.buyerOrderNo || '',
      buyerOrderDate: inv.buyerOrderDate || '',
      despatchedThrough: inv.despatchedThrough || '',
      destination: inv.destination || '',
      termsOfDelivery: inv.termsOfDelivery || '',
    };
  });
}

export function resolveFinancialYearCode(companySettings = {}, nowDate = new Date()) {
  const saved = companySettings?.invoiceFinYear;
  if (saved && saved !== 'auto') return String(saved).trim();
  const y = nowDate.getFullYear();
  const m = nowDate.getMonth();
  return m >= 3
    ? `${String(y).slice(-2)}-${String(y + 1).slice(-2)}`
    : `${String(y - 1).slice(-2)}-${String(y).slice(-2)}`;
}

export function generateInvoiceNumber(invoiceHistory, companySettings = {}, nowDate = new Date()) {
  const invoiceFormat = companySettings?.invoiceFormat || 'standard';
  const invoicePrefix = (companySettings?.invoicePrefix || '').trim();
  const startOverride = parseInt(companySettings?.invoiceStartNumber, 10) || null;
  let maxNumber = 100;
  if (invoiceHistory && invoiceHistory.length > 0) {
    maxNumber = invoiceHistory.reduce((max, inv) => {
      const match = String(inv.invoiceNumber || '').match(/IN(\d+)$/i) || String(inv.invoiceNumber || '').match(/(\d+)$/);
      const num = match ? parseInt(match[1], 10) : 0;
      return num > max ? num : max;
    }, 100);
  }
  const nextNumber = startOverride ? Math.max(startOverride, maxNumber + 1) : (maxNumber + 1);
  if (invoiceFormat === 'custom' && invoicePrefix) {
    return `${invoicePrefix}/${resolveFinancialYearCode(companySettings, nowDate)}/IN${nextNumber}`;
  }
  return `IN${nextNumber}`;
}

export function normalizeContact(raw) {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return digits.slice(-10);
}

export function isValidContactPhone(raw) {
  const digits = normalizeContact(raw);
  return Boolean(digits && digits.length >= 7 && !/^0+$/.test(digits));
}

function isGenericLeadName(name) {
  const n = String(name || '').trim().toLowerCase();
  return !n || n === 'unknown buyer' || n === 'indiamart buyer' || n === 'buyer' || n === 'customer';
}

export function getLeadForInvoice(inv, leadsList) {
  if (!inv || !leadsList) return null;
  const invPhone = isValidContactPhone(inv.customerContact || inv.contact)
    ? normalizeContact(inv.customerContact || inv.contact)
    : '';
  const invName = String(inv.customerName || '').trim().toLowerCase();

  if (inv.leadId) {
    const lead = leadsList.find(l => l.id === inv.leadId);
    if (lead) {
      const leadPhone = isValidContactPhone(lead.contact) ? normalizeContact(lead.contact) : '';
      // Never link across conflicting valid phone numbers
      const phoneConflict = Boolean(invPhone && leadPhone && invPhone !== leadPhone);
      const leadName = String(lead.customerName || '').trim().toLowerCase();
      const nameConflict = Boolean(
        !invPhone && !leadPhone &&
        !isGenericLeadName(invName) && !isGenericLeadName(leadName) &&
        invName !== leadName
      );
      if (!phoneConflict && !nameConflict) {
        return lead;
      }
    }
  }

  if (invPhone) {
    const matchingLeads = leadsList.filter(
      l => isValidContactPhone(l.contact) && normalizeContact(l.contact) === invPhone
    );
    if (matchingLeads.length > 0) {
      return matchingLeads.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0];
    }
  }
  return null;
}

export function isConfirmedOrderInvoice(inv) {
  if (!inv) return false;
  const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
  const received = parseFloat(latest.receivedAmount) || 0;
  if (received > 0) return true;
  const payStatus = String(latest.paymentStatus || '').trim();
  if (payStatus === 'Partial' || payStatus === 'Paid') return true;
  const delivStatus = String(latest.deliveryStatus || '').trim();
  if (delivStatus === 'Material Dispatched' || delivStatus === 'Material Reached') return true;
  return false;
}

export function normalizeDeliveryStatus(raw) {
  const s = String(raw || '').trim();
  if (s === 'Material Dispatched' || s === 'In Transit' || s === 'Dispatched') return 'Material Dispatched';
  if (s === 'Material Reached' || s === 'Delivered' || s === 'Reached') return 'Material Reached';
  return 'Pending';
}

export function getEffectiveLeadDeliveryStatus(lead, leadInvoices = []) {
  const fromLead = normalizeDeliveryStatus(lead?.deliveryStatus);
  if (fromLead !== 'Pending') return fromLead;

  const fromLeadStatus = normalizeDeliveryStatus(
    lead?.status === 'Material Dispatched' || lead?.status === 'Material Reached' ? lead.status : ''
  );
  if (fromLeadStatus !== 'Pending') return fromLeadStatus;

  if (Array.isArray(leadInvoices) && leadInvoices.length > 0) {
    // Check all linked invoices: an active in-transit shipment takes priority over older delivered orders,
    // and any delivered invoice keeps a repeat customer from falsely dropping back to Pending due to a new quote.
    const statuses = leadInvoices.map(inv => {
      const latestVer = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      return normalizeDeliveryStatus(latestVer?.deliveryStatus ?? inv?.deliveryStatus);
    });
    if (statuses.includes('Material Dispatched')) return 'Material Dispatched';
    if (statuses.includes('Material Reached')) return 'Material Reached';
  }

  return 'Pending';
}

DATA_CONFIG.normalizeContact = normalizeContact;
DATA_CONFIG.getLeadForInvoice = getLeadForInvoice;
DATA_CONFIG.detectCountry = detectCountry;
DATA_CONFIG.getWhatsAppLink = getWhatsAppLink;
DATA_CONFIG.getTelLink = getTelLink;
DATA_CONFIG.parseLocation = parseLocation;
DATA_CONFIG.productCategories = PRODUCT_CATEGORIES;
DATA_CONFIG.COUNTRIES = COUNTRIES;
DATA_CONFIG.COUNTRY_MAP = COUNTRY_MAP;
