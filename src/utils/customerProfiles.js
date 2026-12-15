import {
  normalizeContact,
  isValidContactPhone,
  isConfirmedOrderInvoice,
  normalizeDeliveryStatus,
  stripHtmlTags,
} from './dataConfig';
import { isGenericBuyerName, normalizeDedupPhone } from './deduplication';
import { getCustomerProfileId, mergeProductPrices } from './customerPricing';

/**
 * Parse DD-MM-YYYY, YYYY-MM-DD, ISO timestamps, or fallback numeric timestamps into epoch ms.
 */
export function parseFlexibleDateMs(raw, fallbackTs = 0) {
  if (raw) {
    const s = String(raw).trim();
    const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (dmy) {
      const t = new Date(`${dmy[3]}-${dmy[2]}-${dmy[1]}T12:00:00`).getTime();
      if (Number.isFinite(t)) return t;
    }
    const ymd = s.match(/^(\d{4})[-/](\d{2})[-/](\d{2})/);
    if (ymd) {
      const t = new Date(`${ymd[1]}-${ymd[2]}-${ymd[3]}T12:00:00`).getTime();
      if (Number.isFinite(t)) return t;
    }
    const t = new Date(s).getTime();
    if (Number.isFinite(t)) return t;
  }
  const numFallback = Number(fallbackTs) || 0;
  return Number.isFinite(numFallback) ? numFallback : 0;
}

/**
 * Summarize financial, quote, delivery, and VIP status for a single customer's invoices.
 */
export function summarizeCustomerFinancials(custInvoices = []) {
  let totalBilled = 0;
  let totalReceived = 0;
  let openQuoteTotal = 0;
  let openQuoteCount = 0;
  let confirmedCount = 0;
  let deliveredCount = 0;
  let inTransitCount = 0;

  for (const inv of custInvoices) {
    if (!inv) continue;
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const amount = parseFloat(latest.totalAmount) || 0;
    const received = parseFloat(latest.receivedAmount) || 0;
    const deliv = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);

    if (deliv === 'Material Reached') deliveredCount++;
    else if (deliv === 'Material Dispatched') inTransitCount++;

    if (isConfirmedOrderInvoice(inv)) {
      confirmedCount++;
      totalBilled += amount;
      totalReceived += received;
    } else {
      openQuoteCount++;
      openQuoteTotal += amount;
    }
  }

  const totalOutstanding = Math.max(0, totalBilled - totalReceived);
  const isVip = totalBilled >= 50000 || confirmedCount >= 3;

  return {
    totalBilled,
    totalReceived,
    totalOutstanding,
    openQuoteTotal,
    openQuoteCount,
    confirmedCount,
    deliveredCount,
    inTransitCount,
    isVip,
  };
}

function getPreferredName(existingName, candidateName) {
  const cleanCandidate = stripHtmlTags(candidateName || '').trim();
  if (!cleanCandidate || isGenericBuyerName(cleanCandidate)) return existingName || cleanCandidate || 'Unknown Buyer';
  if (!existingName || isGenericBuyerName(existingName)) return cleanCandidate;
  return existingName;
}

/**
 * Match all notepad/discussion notes belonging to a customer by customerId, normalized phone, or non-generic name.
 */
export function getNotesForCustomer(customerNotes = [], { customerId = '', contact = '', customerName = '' } = {}) {
  if (!Array.isArray(customerNotes) || customerNotes.length === 0) return [];
  const normPhone = normalizeDedupPhone(contact);
  const resolvedId = (customerId && !/^c_0+$/.test(customerId))
    ? customerId
    : getCustomerProfileId({ contact, customerName });
  const cleanName = stripHtmlTags(customerName || '').trim().toLowerCase();

  return customerNotes.filter(note => {
    if (!note) return false;
    if (resolvedId && note.customerId === resolvedId) return true;
    const notePhone = normalizeDedupPhone(note.contact);
    if (normPhone && notePhone) return notePhone === normPhone;
    if (!normPhone && !notePhone && cleanName && !isGenericBuyerName(cleanName)) {
      return stripHtmlTags(note.customerName || '').trim().toLowerCase() === cleanName;
    }
    return false;
  });
}

/**
 * Build a unified customer directory combining `customers`, `leads`, `invoiceHistory`, and `customerNotes`.
 * Never merges distinct valid phone numbers and ignores dummy contacts like `0000000000`.
 */
export function buildCustomerDirectory({ leads = [], invoiceHistory = [], customers = [], customerNotes = [] } = {}) {
  const map = new Map();

  const ensureEntry = ({ contact = '', name = '', profileId = '' } = {}) => {
    const validPhone = isValidContactPhone(contact) ? normalizeContact(contact) : '';
    const cleanName = stripHtmlTags(name || '').trim();
    const id = profileId || getCustomerProfileId({ contact: validPhone, customerName: cleanName });
    if (!id) return null;

    if (!map.has(id)) {
      map.set(id, {
        id,
        name: cleanName && !isGenericBuyerName(cleanName) ? cleanName : (cleanName || 'Customer'),
        contact: validPhone,
        city: '',
        state: '',
        gst: '',
        email: '',
        address: '',
        companyName: '',
        notes: '',
        salesPerson: '',
        profile: null,
        leads: [],
        invoices: [],
        productPrices: [],
        lastActivityMs: 0,
        lastActivityDate: '',
      });
    }
    const entry = map.get(id);
    if (validPhone && !entry.contact) entry.contact = validPhone;
    entry.name = getPreferredName(entry.name, cleanName);
    return entry;
  };

  // 1. Seed stored Firestore Customer Profiles
  for (const cust of customers) {
    if (!cust) continue;
    const rawContact = cust.contact || cust.phone || '';
    const validPhone = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
    const id = cust.id && !/^c_0+$/.test(cust.id)
      ? cust.id
      : getCustomerProfileId({ contact: validPhone, customerName: cust.customerName || cust.name || '' });
    if (!id) continue;

    const entry = ensureEntry({
      profileId: id,
      contact: validPhone,
      name: cust.customerName || cust.name || '',
    });
    if (!entry) continue;
    entry.profile = cust;
    if (cust.city && !entry.city) entry.city = stripHtmlTags(cust.city);
    if (cust.state && !entry.state) entry.state = stripHtmlTags(cust.state);
    if (cust.gst && cust.gst !== '-' && !entry.gst) entry.gst = cust.gst;
    if (cust.email && !entry.email) entry.email = cust.email;
    if (cust.address && !entry.address) entry.address = cust.address;
    if (cust.companyName && !entry.companyName) entry.companyName = cust.companyName;
    if (cust.notes && !entry.notes) entry.notes = cust.notes;
    if (cust.salesPerson && !entry.salesPerson) entry.salesPerson = cust.salesPerson;
    if (Array.isArray(cust.productPrices) && cust.productPrices.length > 0) {
      entry.productPrices = mergeProductPrices(entry.productPrices, cust.productPrices);
    }
  }

  // 2. Attach Leads
  for (const lead of leads) {
    if (!lead) continue;
    const entry = ensureEntry({
      contact: lead.contact || '',
      name: lead.customerName || '',
    });
    if (!entry) continue;
    entry.leads.push(lead);
    if (lead.city && !entry.city) entry.city = stripHtmlTags(lead.city);
    if (lead.state && !entry.state) entry.state = stripHtmlTags(lead.state);
    if (lead.gst && lead.gst !== '-' && !entry.gst) entry.gst = lead.gst;
    if (lead.email && !entry.email) entry.email = lead.email;
    if (lead.salesPerson && !entry.salesPerson) entry.salesPerson = lead.salesPerson;
    if (Array.isArray(lead.productPrices) && lead.productPrices.length > 0) {
      entry.productPrices = mergeProductPrices(entry.productPrices, lead.productPrices);
    }
    const ts = parseFlexibleDateMs(lead.followUpDate || lead.date, lead.timestamp);
    if (ts > entry.lastActivityMs) {
      entry.lastActivityMs = ts;
      entry.lastActivityDate = lead.followUpDate || lead.date || '';
    }
  }

  // 3. Attach Invoices
  for (const inv of invoiceHistory) {
    if (!inv) continue;
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const entry = ensureEntry({
      contact: inv.customerContact || inv.contact || '',
      name: inv.customerName || '',
    });
    if (!entry) continue;
    entry.invoices.push(inv);
    if (inv.customerCity && !entry.city) entry.city = stripHtmlTags(inv.customerCity);
    if (inv.customerState && !entry.state) entry.state = stripHtmlTags(inv.customerState);
    if (inv.customerGst && inv.customerGst !== '-' && !entry.gst) entry.gst = inv.customerGst;
    if ((inv.consigneeAddr || latest?.consigneeAddr) && !entry.address) {
      entry.address = inv.consigneeAddr || latest.consigneeAddr;
    }
    const invSalesPerson = latest?.salesPerson ?? inv.salesPerson;
    if (invSalesPerson && !entry.salesPerson) {
      entry.salesPerson = invSalesPerson;
    }
    const ts = parseFlexibleDateMs(latest.invoiceDate || inv.invoiceDate, inv.updatedAt || inv.createdAt);
    if (ts > entry.lastActivityMs) {
      entry.lastActivityMs = ts;
      entry.lastActivityDate = latest.invoiceDate || inv.invoiceDate || '';
    }
  }

  // 4. Compute unified stats per customer
  const results = [];
  for (const entry of map.values()) {
    const fin = summarizeCustomerFinancials(entry.invoices);
    const isRepeat = entry.leads.length > 1 || fin.confirmedCount > 1;
    const matchedNotes = getNotesForCustomer(customerNotes, {
      customerId: entry.id,
      contact: entry.contact,
      customerName: entry.name,
    });
    const notesCount = matchedNotes.filter(n => String(n?.content || '').trim().length > 0).length;
    results.push({
      ...entry,
      ...fin,
      leadCount: entry.leads.length,
      invoiceCount: entry.invoices.length,
      savedRatesCount: entry.productPrices.length,
      notesCount,
      isRepeat,
    });
  }

  return results.sort((a, b) => {
    if (b.totalBilled !== a.totalBilled) return b.totalBilled - a.totalBilled;
    if (b.lastActivityMs !== a.lastActivityMs) return b.lastActivityMs - a.lastActivityMs;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}
