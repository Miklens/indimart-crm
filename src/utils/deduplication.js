import { normalizeContact, getLocalYmd } from './dataConfig';

export const DUPLICATE_WINDOW_MS = 72 * 60 * 60 * 1000; // 72 hours across midnight/timezones
export const ACTIVE_GENERIC_WINDOW_MS = 14 * 24 * 60 * 60 * 1000; // 14 days for open generic enquiries
export const PRODUCT_DEDUP_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days for identical product enquiry

const GENERIC_NAMES = new Set(['', 'unknown buyer', 'indiamart buyer', 'buyer', 'customer']);
const GENERIC_PRODUCTS = new Set(['', 'indiamart enquiry', '[new] indiamart enquiry', 'general enquiry']);
const OPEN_ENQUIRY_STATUSES = new Set(['New Enquiry', 'Contacted', 'Requirement Discussed']);

/**
 * Normalize Indian mobile (10 digits) or international phone digits (>= 7 digits).
 * Returns '' for dummy numbers like 0000000000.
 */
export function normalizeDedupPhone(raw) {
  if (!raw) return '';
  const str = String(raw).trim();
  const digits = str.replace(/\D/g, '');
  if (!digits || /^0+$/.test(digits) || digits.length < 7) return '';
  if (digits.length === 12 && digits.startsWith('91')) {
    const last10 = digits.slice(2);
    return last10 === '0000000000' ? '' : last10;
  }
  if (digits.length >= 10) {
    const tail10 = digits.slice(-10);
    if (/^[6-9]\d{9}$/.test(tail10)) return tail10;
  }
  const normalized = normalizeContact(str);
  if (normalized && normalized !== '0000000000' && normalized.length >= 7) {
    return digits.length > 10 && !digits.startsWith('91') ? digits : normalized;
  }
  return digits;
}

/**
 * Normalize DD-MM-YYYY, YYYY-MM-DD, or ISO date strings into YYYY-MM-DD for consistent comparisons.
 */
export function normalizeDateYmd(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  if (s.includes('T')) {
    const prefix = s.split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(prefix)) return prefix;
  }
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return '';
}

export function isGenericBuyerName(name) {
  return GENERIC_NAMES.has(String(name || '').trim().toLowerCase());
}

export function isGenericProductName(product) {
  const clean = String(product || '').replace(/^\[NEW\]\s*/i, '').trim().toLowerCase();
  return GENERIC_PRODUCTS.has(clean);
}

export function normalizeProductKey(product) {
  return String(product || '').replace(/^\[NEW\]\s*/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function extractQueryIdFromRemarks(remarks) {
  const m = String(remarks || '').match(/Query ID:\s*([A-Z0-9-]{6,32})/i);
  if (!m) return '';
  const token = m[1].toLowerCase();
  return /\d/.test(token) ? token : '';
}

export function extractEmailFromRemarks(remarks) {
  const m = String(remarks || '').match(/Email:\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
  return m ? m[1].toLowerCase() : '';
}

function getLeadTimestampMs(lead) {
  const ts = Number(lead?.timestamp);
  if (Number.isFinite(ts) && ts > 1000000000) return ts;
  const ymd = normalizeDateYmd(lead?.date);
  if (ymd) {
    const parsed = new Date(`${ymd}T12:00:00`).getTime();
    if (!isNaN(parsed)) return parsed;
  }
  return 0;
}

/**
 * Find an existing duplicate lead in `existingLeads` for a candidate lead.
 * Checks Query ID, normalized phone (72h window, active open generic enquiry within 14d,
 * or same normalized product within 30d), and email-only fallback.
 */
export function findDuplicateLeadInList(existingLeads, candidate, { allowReorder = true } = {}) {
  if (!Array.isArray(existingLeads) || !candidate) return null;
  if (allowReorder && String(candidate.remarks || '').startsWith('Reorder from ')) {
    return null;
  }

  const candPhone = normalizeDedupPhone(candidate.contact);
  const candDateYmd = normalizeDateYmd(candidate.date);
  const candTs = getLeadTimestampMs(candidate) || Date.now();
  const candProduct = normalizeProductKey(candidate.product);
  const candIsGenericProd = isGenericProductName(candidate.product);
  const candQueryId = extractQueryIdFromRemarks(candidate.remarks);
  const candEmail = extractEmailFromRemarks(candidate.remarks);

  for (let i = 0; i < existingLeads.length; i++) {
    const ex = existingLeads[i];
    if (!ex) continue;

    const exPhone = normalizeDedupPhone(ex.contact);
    // Never merge two leads that have distinct valid phone numbers
    if (candPhone && exPhone && candPhone !== exPhone) {
      continue;
    }

    // 1. Exact IndiaMART Query ID match (never substring .includes())
    const exQueryId = extractQueryIdFromRemarks(ex.remarks);
    if (candQueryId && exQueryId && candQueryId === exQueryId) {
      return ex;
    }

    const exDateYmd = normalizeDateYmd(ex.date);
    const exTs = getLeadTimestampMs(ex);
    const sameDate = Boolean(candDateYmd && exDateYmd && candDateYmd === exDateYmd);
    const timeDiff = exTs > 0 ? Math.abs(candTs - exTs) : (sameDate ? 0 : Number.MAX_SAFE_INTEGER);

    // 2. Same normalized phone number
    if (candPhone && exPhone && candPhone === exPhone) {
      // Never create two leads for the same phone on the same date or within 72h
      if (sameDate || timeDiff <= DUPLICATE_WINDOW_MS) {
        return ex;
      }

      // Open early-stage generic enquiry within 14 days -> same active enquiry
      const exIsGenericProd = isGenericProductName(ex.product);
      const isOpen = OPEN_ENQUIRY_STATUSES.has(ex.status || 'New Enquiry');
      if (isOpen && (candIsGenericProd || exIsGenericProd) && timeDiff <= ACTIVE_GENERIC_WINDOW_MS) {
        return ex;
      }

      // Same specific product enquiry within 30 days
      const exProduct = normalizeProductKey(ex.product);
      if (candProduct && exProduct && candProduct === exProduct && timeDiff <= PRODUCT_DEDUP_WINDOW_MS) {
        return ex;
      }
    }

    // 3. Email-only fallback when neither record has a valid phone number
    if (!candPhone && !exPhone && candEmail && ex.remarks) {
      if ((sameDate || timeDiff <= DUPLICATE_WINDOW_MS) && ex.remarks.toLowerCase().includes(`email: ${candEmail}`)) {
        return ex;
      }
    }
  }

  return null;
}

/**
 * Safely enrich an existing lead when a duplicate enquiry arrives, never replacing
 * a real customer name, invoice link, or non-generic product with placeholders.
 */
export function mergeLeadEnrichment(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const bestName = !isGenericBuyerName(existing.customerName)
    ? existing.customerName
    : (!isGenericBuyerName(incoming.customerName) ? incoming.customerName : (existing.customerName || incoming.customerName || 'Unknown Buyer'));

  const bestPhone = normalizeDedupPhone(existing.contact)
    ? existing.contact
    : (normalizeDedupPhone(incoming.contact) ? incoming.contact : (existing.contact || incoming.contact || ''));

  const useIncomingProduct = isGenericProductName(existing.product) && !isGenericProductName(incoming.product);
  const bestProduct = useIncomingProduct ? incoming.product : (existing.product || incoming.product || 'IndiaMART Enquiry');
  const bestProductList = useIncomingProduct && incoming.productList?.length
    ? incoming.productList
    : (existing.productList?.length ? existing.productList : (incoming.productList || []));

  const exRemarks = String(existing.remarks || '').trim();
  const inRemarks = String(incoming.remarks || '').trim();
  let mergedRemarks = exRemarks;
  if (inRemarks && !exRemarks.toLowerCase().includes(inRemarks.toLowerCase())) {
    mergedRemarks = exRemarks ? `${exRemarks} | ${inRemarks}` : inRemarks;
  }

  const bestOrderValue = (parseFloat(existing.orderValue) || 0) > 0
    ? existing.orderValue
    : (parseFloat(incoming.orderValue) || 0);

  return {
    ...existing,
    customerName: bestName,
    contact: bestPhone,
    city: existing.city || incoming.city || '',
    state: existing.state || incoming.state || '',
    gst: existing.gst || incoming.gst || '',
    product: bestProduct,
    productList: bestProductList,
    orderValue: bestOrderValue,
    remarks: mergedRemarks.slice(0, 1500),
    date: existing.date || incoming.date || getLocalYmd(),
  };
}
