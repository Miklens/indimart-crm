import { normalizeContact } from './dataConfig';
import { normalizeDedupPhone, normalizeProductKey, isGenericBuyerName } from './deduplication';
import { canonicalProductKey, areProductsEquivalent, createProductResolver } from './productIntelligence';

/**
 * Compute a deterministic Firestore-safe customer document ID from contact or name.
 * Matches /^[A-Za-z0-9_-]{1,80}$/.
 */
export function getCustomerProfileId({ contact = '', customerName = '' } = {}) {
  const dedupPhone = normalizeDedupPhone(contact);
  if (dedupPhone) {
    return `c_${dedupPhone}`.slice(0, 80);
  }
  const fallbackContact = normalizeContact(contact);
  if (fallbackContact && fallbackContact.length >= 7 && !/^0+$/.test(fallbackContact)) {
    return `c_${fallbackContact}`.slice(0, 80);
  }
  const cleanName = String(customerName || '').trim();
  if (!isGenericBuyerName(cleanName)) {
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60);
    if (slug) return `n_${slug}`;
  }
  return '';
}

/**
 * Normalize a product price entry for consistent storage in Firestore & Google Sheets.
 */
export function normalizeProductPriceEntry(entry = {}) {
  const productName = String(entry.productName || entry.name || '').trim();
  if (!productName) return null;
  const parsedPrice = parseFloat(entry.price);
  const price = Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : 0;
  return {
    productName,
    price,
    unit: String(entry.unit || 'Ltr').trim() || 'Ltr',
    gst: String(entry.gst ?? '5').replace('%', '').trim() || '5',
    hsn: String(entry.hsn || '').trim(),
    invoiceNumber: String(entry.invoiceNumber || '').trim(),
    version: parseInt(entry.version, 10) || 1,
    invoiceDate: String(entry.invoiceDate || '').trim(),
    leadId: String(entry.leadId || '').trim(),
    source: String(entry.source || (entry.invoiceNumber ? 'invoice' : 'manual')).trim(),
    updatedAt: entry.updatedAt || new Date().toISOString(),
  };
}

/**
 * Extract product price entries from the latest version (or specified version) of an invoice.
 */
export function buildProductPriceEntriesFromInvoice(invoice, versionOverride = null) {
  if (!invoice) return [];
  const versions = Array.isArray(invoice.versions) && invoice.versions.length > 0
    ? invoice.versions
    : [invoice];
  const targetVersion = versionOverride || versions[versions.length - 1] || invoice;
  const items = Array.isArray(targetVersion.items) ? targetVersion.items : [];

  const byKey = new Map();
  items.forEach(item => {
    const name = String(item?.name || '').trim();
    if (!name) return;
    const key = canonicalProductKey(name) || normalizeProductKey(name);
    if (!key) return;
    const price = parseFloat(item.price);
    const cleanPrice = Number.isFinite(price) && price >= 0 ? price : 0;
    const existing = byKey.get(key);
    // If duplicate product rows exist in same invoice, prefer positive price or later row
    if (existing && cleanPrice === 0 && existing.price > 0) return;
    const entry = normalizeProductPriceEntry({
      productName: name,
      price: cleanPrice,
      unit: item.unit || 'Ltr',
      gst: item.gst ?? '5',
      hsn: item.hsn || '',
      invoiceNumber: invoice.invoiceNumber || targetVersion.invoiceNumber || '',
      version: targetVersion.version || versions.length || 1,
      invoiceDate: targetVersion.invoiceDate || invoice.invoiceDate || '',
      leadId: targetVersion.leadId || invoice.leadId || '',
      source: 'invoice',
      updatedAt: targetVersion.createdAt || invoice.updatedAt || new Date().toISOString(),
    });
    if (entry) byKey.set(key, entry);
  });

  return Array.from(byKey.values());
}

/**
 * Merge new product price entries into an existing array by normalized product name.
 * Preserves existing non-zero prices if an incoming invoice entry has price 0 unless allowZeroOverride is true.
 */
export function mergeProductPrices(existingList = [], newEntries = [], { allowZeroOverride = false } = {}) {
  const safeExisting = Array.isArray(existingList) ? existingList : [];
  const safeIncoming = Array.isArray(newEntries) ? newEntries : [];
  const map = new Map();

  safeExisting.forEach(raw => {
    const norm = normalizeProductPriceEntry(raw);
    if (!norm) return;
    const key = canonicalProductKey(norm.productName) || normalizeProductKey(norm.productName);
    if (key) map.set(key, norm);
  });

  safeIncoming.forEach(raw => {
    const norm = normalizeProductPriceEntry(raw);
    if (!norm) return;
    const key = canonicalProductKey(norm.productName) || normalizeProductKey(norm.productName);
    if (!key) return;
    const prev = map.get(key);
    if (prev && norm.price === 0 && prev.price > 0 && !allowZeroOverride) {
      return;
    }
    map.set(key, norm);
  });

  return Array.from(map.values()).sort((a, b) =>
    String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
  );
}

/**
 * Remove a product price entry by product name from a list.
 */
export function removeProductPriceFromList(existingList = [], productName = '') {
  const targetKey = normalizeProductKey(productName);
  const targetCanon = canonicalProductKey(productName);
  if ((!targetKey && !targetCanon) || !Array.isArray(existingList)) return Array.isArray(existingList) ? existingList : [];
  return existingList.filter(item => {
    const nm = item?.productName || item?.name;
    const nk = normalizeProductKey(nm);
    const ck = canonicalProductKey(nm);
    return nk !== targetKey && (!targetCanon || ck !== targetCanon);
  });
}

/**
 * Find the matching customer profile document for a contact / name / lead.
 */
export function findCustomerProfile(customers = [], { contact = '', customerName = '', lead = null } = {}) {
  if (!Array.isArray(customers) || customers.length === 0) return null;
  const targetId = getCustomerProfileId({
    contact: contact || lead?.contact || '',
    customerName: customerName || lead?.customerName || '',
  });
  if (targetId) {
    const byId = customers.find(c => c && c.id === targetId);
    if (byId) return byId;
  }
  const normPhone = normalizeDedupPhone(contact || lead?.contact || '');
  if (normPhone) {
    const byPhone = customers.find(c => normalizeDedupPhone(c?.contact) === normPhone);
    if (byPhone) return byPhone;
  }
  const cleanName = String(customerName || lead?.customerName || '').trim().toLowerCase();
  if (!normPhone && cleanName && !isGenericBuyerName(cleanName)) {
    return customers.find(c => !normalizeDedupPhone(c?.contact) && String(c?.customerName || '').trim().toLowerCase() === cleanName) || null;
  }
  return null;
}

/**
 * Check if an invoice belongs to a given lead or customer.
 */
function invoiceMatchesClient(inv, { leadId = '', contact = '', customerName = '' } = {}) {
  if (!inv) return false;
  const targetPhone = normalizeDedupPhone(contact);
  const invPhone = normalizeDedupPhone(inv.customerContact || inv.contact || '');
  // Strict phone conflict rejection even if stale leadId exists
  if (targetPhone && invPhone && targetPhone !== invPhone) {
    return false;
  }
  if (leadId && inv.leadId === leadId) return true;
  if (targetPhone && invPhone && targetPhone === invPhone) {
    return true;
  }
  const targetName = String(customerName || '').trim().toLowerCase();
  const invName = String(inv.customerName || '').trim().toLowerCase();
  if (!targetPhone && !invPhone && targetName && !isGenericBuyerName(targetName) && invName === targetName) {
    return true;
  }
  return false;
}

function parseInvoiceDateMs(raw) {
  if (!raw) return 0;
  const s = String(raw).trim();
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) {
    const t = new Date(`${dmy[3]}-${dmy[2]}-${dmy[1]}T12:00:00`).getTime();
    return Number.isFinite(t) ? t : 0;
  }
  const ymd = s.match(/^(\d{4})[-/](\d{2})[-/](\d{2})/);
  if (ymd) {
    const t = new Date(`${ymd[1]}-${ymd[2]}-${ymd[3]}T12:00:00`).getTime();
    return Number.isFinite(t) ? t : 0;
  }
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? t : 0;
}

function getInvoiceSequenceNum(inv) {
  const m = String(inv?.invoiceNumber || '').match(/(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
}

/**
 * Compare two invoices oldest-to-newest using invoiceDate, invoiceNumber sequence, and updatedAt/createdAt.
 */
export function compareInvoicesChronological(a, b) {
  const aLatest = Array.isArray(a?.versions) && a.versions.length ? a.versions[a.versions.length - 1] : a;
  const bLatest = Array.isArray(b?.versions) && b.versions.length ? b.versions[b.versions.length - 1] : b;

  const aDate = parseInvoiceDateMs(aLatest?.invoiceDate || a?.invoiceDate);
  const bDate = parseInvoiceDateMs(bLatest?.invoiceDate || b?.invoiceDate);
  if (aDate !== bDate) return aDate - bDate;

  const aNum = getInvoiceSequenceNum(a);
  const bNum = getInvoiceSequenceNum(b);
  if (aNum !== bNum) return aNum - bNum;

  const aTime = new Date(a?.updatedAt || a?.createdAt || 0).getTime() || 0;
  const bTime = new Date(b?.updatedAt || b?.createdAt || 0).getTime() || 0;
  return aTime - bTime;
}

/**
 * Sort invoices newest-first so the latest invoice version is inspected first.
 */
function sortInvoicesNewestFirst(invoices = []) {
  return [...invoices].sort((a, b) => compareInvoicesChronological(b, a));
}

/**
 * Build the combined saved product price list for a lead or customer profile,
 * merging explicit lead/customer entries with any historical invoice items (unless explicitly removed).
 */
export function getSavedPricesForClient({
  lead = null,
  customer = null,
  customers = [],
  invoiceHistory = [],
  contact = '',
  customerName = '',
} = {}) {
  const resolvedContact = contact || lead?.contact || customer?.contact || '';
  const resolvedName = customerName || lead?.customerName || customer?.customerName || '';
  const resolvedCustomer = customer || findCustomerProfile(customers, { contact: resolvedContact, customerName: resolvedName, lead });

  const removedKeys = new Set([
    ...((lead?.removedProductPriceKeys || []).map(k => normalizeProductKey(k))),
    ...((resolvedCustomer?.removedProductPriceKeys || []).map(k => normalizeProductKey(k))),
  ].filter(Boolean));

  // Start from historical invoices (oldest to newest so newest wins)
  const matchingInvoices = sortInvoicesNewestFirst(
    (invoiceHistory || []).filter(inv =>
      invoiceMatchesClient(inv, {
        leadId: lead?.id || '',
        contact: resolvedContact,
        customerName: resolvedName,
      })
    )
  ).reverse();

  let combined = [];
  matchingInvoices.forEach(inv => {
    const entries = buildProductPriceEntriesFromInvoice(inv).filter(
      e => e.price > 0 && !removedKeys.has(normalizeProductKey(e.productName))
    );
    combined = mergeProductPrices(combined, entries);
  });

  // Layer customer profile prices (explicitly saved / edited)
  if (Array.isArray(resolvedCustomer?.productPrices)) {
    combined = mergeProductPrices(combined, resolvedCustomer.productPrices, { allowZeroOverride: true });
  }

  // Layer lead profile prices (highest priority for this specific lead)
  if (Array.isArray(lead?.productPrices)) {
    combined = mergeProductPrices(combined, lead.productPrices, { allowZeroOverride: true });
  }

  return combined;
}

/**
 * Resolve the best price & metadata for a product for a given client/lead.
 * Priority:
 *   1. Lead's saved productPrices
 *   2. Customer profile's saved productPrices
 *   3. Latest invoice version for this customer/lead
 *   4. Past leads for this customer (non-zero product price)
 *   5. Catalog product default price
 */
export function resolveClientProductPrice({
  productName = '',
  linkedProduct = '',
  lead = null,
  customer = null,
  customers = [],
  leads = [],
  invoiceHistory = [],
  products = [],
} = {}) {
  const rawCandidates = [linkedProduct, productName]
    .map(n => String(n || '').trim())
    .filter(Boolean);
  const candidateNames = rawCandidates
    .map(n => normalizeProductKey(n))
    .filter(Boolean);

  if (candidateNames.length === 0) {
    return { price: 0, unit: 'Ltr', gst: '5', hsn: '', source: 'none' };
  }

  const resolver = createProductResolver({ products, leads, invoiceHistory });
  const targetResolved = resolver.resolve(productName, linkedProduct);
  const candidateCanonKeys = new Set([
    ...rawCandidates.map(n => canonicalProductKey(n)).filter(Boolean),
    ...(targetResolved.canonicalKey ? [targetResolved.canonicalKey] : []),
  ]);

  const matchesName = (raw) => {
    const key = normalizeProductKey(raw);
    if (key && candidateNames.includes(key)) return true;
    const ck = canonicalProductKey(raw);
    if (ck && candidateCanonKeys.has(ck)) return true;
    const r = resolver.resolve(raw);
    if (r.canonicalKey && targetResolved.canonicalKey && r.canonicalKey === targetResolved.canonicalKey) return true;
    return rawCandidates.some(cand => areProductsEquivalent(raw, cand, products));
  };

  // 1. Lead's own saved productPrices
  if (Array.isArray(lead?.productPrices)) {
    const match = lead.productPrices.find(p => matchesName(p?.productName || p?.name));
    if (match && (parseFloat(match.price) || 0) > 0) {
      return {
        price: parseFloat(match.price) || 0,
        unit: match.unit || 'Ltr',
        gst: String(match.gst ?? '5').replace('%', ''),
        hsn: match.hsn || '',
        source: 'lead-profile',
        invoiceNumber: match.invoiceNumber || '',
        version: match.version || 1,
        invoiceDate: match.invoiceDate || '',
      };
    }
  }

  // 2. Customer profile's saved productPrices
  const resolvedContact = lead?.contact || customer?.contact || '';
  const resolvedName = lead?.customerName || customer?.customerName || '';
  const resolvedCustomer = customer || findCustomerProfile(customers, { contact: resolvedContact, customerName: resolvedName, lead });
  if (Array.isArray(resolvedCustomer?.productPrices)) {
    const match = resolvedCustomer.productPrices.find(p => matchesName(p?.productName || p?.name));
    if (match && (parseFloat(match.price) || 0) > 0) {
      return {
        price: parseFloat(match.price) || 0,
        unit: match.unit || 'Ltr',
        gst: String(match.gst ?? '5').replace('%', ''),
        hsn: match.hsn || '',
        source: 'customer-profile',
        invoiceNumber: match.invoiceNumber || '',
        version: match.version || 1,
        invoiceDate: match.invoiceDate || '',
      };
    }
  }

  // 3. Historical invoices (newest first, latest version)
  const removedKeys = new Set([
    ...((lead?.removedProductPriceKeys || []).map(k => normalizeProductKey(k))),
    ...((resolvedCustomer?.removedProductPriceKeys || []).map(k => normalizeProductKey(k))),
  ].filter(Boolean));

  if (!candidateNames.every(k => removedKeys.has(k))) {
    const sortedInv = sortInvoicesNewestFirst(
      (invoiceHistory || []).filter(inv =>
        invoiceMatchesClient(inv, {
          leadId: lead?.id || '',
          contact: resolvedContact,
          customerName: resolvedName,
        })
      )
    );
    for (const inv of sortedInv) {
      const entries = buildProductPriceEntriesFromInvoice(inv);
      const match = entries.find(e => matchesName(e.productName) && e.price > 0);
      if (match) {
        return {
          price: match.price,
          unit: match.unit,
          gst: match.gst,
          hsn: match.hsn,
          source: 'invoice-history',
          invoiceNumber: match.invoiceNumber,
          version: match.version,
          invoiceDate: match.invoiceDate,
        };
      }
    }
  }

  // 4. Past leads for the same customer
  const normPhone = normalizeDedupPhone(resolvedContact);
  if (normPhone && Array.isArray(leads)) {
    const pastLeads = leads
      .filter(l => l && l.id !== lead?.id && normalizeDedupPhone(l.contact) === normPhone)
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    for (const pl of pastLeads) {
      if (Array.isArray(pl.productPrices)) {
        const ppMatch = pl.productPrices.find(p => matchesName(p?.productName || p?.name) && (parseFloat(p.price) || 0) > 0);
        if (ppMatch) {
          return {
            price: parseFloat(ppMatch.price) || 0,
            unit: ppMatch.unit || 'Ltr',
            gst: String(ppMatch.gst ?? '5').replace('%', ''),
            hsn: ppMatch.hsn || '',
            source: 'past-lead',
            invoiceNumber: ppMatch.invoiceNumber || '',
            version: ppMatch.version || 1,
            invoiceDate: ppMatch.invoiceDate || '',
          };
        }
      }
      const items = Array.isArray(pl.productList) && pl.productList.length
        ? pl.productList
        : (pl.product ? [{ name: pl.product, price: pl.orderValue, gst: '5', hsn: '' }] : []);
      const itemMatch = items.find(it => (matchesName(it?.name) || matchesName(it?.linkedProduct)) && (parseFloat(it.price) || 0) > 0);
      if (itemMatch) {
        return {
          price: parseFloat(itemMatch.price) || 0,
          unit: itemMatch.unit || 'Ltr',
          gst: String(itemMatch.gst ?? '5').replace('%', ''),
          hsn: itemMatch.hsn || '',
          source: 'past-lead',
        };
      }
    }
  }

  // 5. Catalog product fallback (exact or variant-resolved)
  if (Array.isArray(products)) {
    const cat = products.find(p => matchesName(p?.name)) || targetResolved.catalogProduct || null;
    if (cat) {
      return {
        price: parseFloat(cat.price) || 0,
        unit: cat.unit || 'Ltr',
        gst: String(cat.gst ?? '5').replace('%', ''),
        hsn: cat.hsn || '',
        source: 'catalog',
      };
    }
  }

  return { price: 0, unit: 'Ltr', gst: '5', hsn: '', source: 'none' };
}

/**
 * Sync a lead's productList & orderValue from latest invoice items while preserving
 * existing linkedProduct mappings and non-invoiced items if needed.
 */
export function syncLeadProductsFromInvoice(lead, invoice, versionOverride = null) {
  if (!lead || !invoice) return null;
  const entries = buildProductPriceEntriesFromInvoice(invoice, versionOverride);
  if (entries.length === 0) return null;

  const versions = Array.isArray(invoice.versions) && invoice.versions.length > 0
    ? invoice.versions
    : [invoice];
  const latest = versionOverride || versions[versions.length - 1] || invoice;
  const latestItems = Array.isArray(latest.items) ? latest.items : [];

  // Update lead.productPrices
  const nextProductPrices = mergeProductPrices(lead.productPrices || [], entries);

  // Update matching items in lead.productList (or populate from invoice items if empty)
  const existingList = Array.isArray(lead.productList) ? lead.productList : [];
  let nextProductList;
  if (existingList.length === 0) {
    nextProductList = latestItems
      .filter(it => it?.name?.trim())
      .map(it => ({
        name: it.name.trim(),
        qty: parseFloat(it.qty) || 1,
        price: parseFloat(it.price) || 0,
        gst: String(it.gst ?? '5').replace('%', ''),
        hsn: it.hsn || '',
        unit: it.unit || 'Ltr',
      }));
  } else {
    const matchedKeys = new Set();
    const keyOf = (nm) => canonicalProductKey(nm) || normalizeProductKey(nm);
    nextProductList = existingList.map(item => {
      const itemKey = keyOf(item?.name);
      const linkedKey = keyOf(item?.linkedProduct);
      const invItem = latestItems.find(it => {
        const k = keyOf(it?.name);
        return (k && (k === itemKey || (linkedKey && k === linkedKey)))
          || areProductsEquivalent(item?.linkedProduct || item?.name, it?.name);
      });
      if (!invItem) return item;
      matchedKeys.add(keyOf(invItem.name));
      return {
        ...item,
        price: parseFloat(invItem.price) || item.price || 0,
        qty: parseFloat(invItem.qty) || item.qty || 1,
        gst: String(invItem.gst ?? item.gst ?? '5').replace('%', ''),
        hsn: invItem.hsn || item.hsn || '',
        unit: invItem.unit || item.unit || 'Ltr',
      };
    });
    // Append any newly added invoice items that weren't in lead.productList yet
    latestItems.forEach(invItem => {
      const k = keyOf(invItem?.name);
      if (!k || matchedKeys.has(k)) return;
      const alreadyInList = nextProductList.some(it => keyOf(it?.name) === k);
      if (!alreadyInList) {
        nextProductList.push({
          name: invItem.name.trim(),
          qty: parseFloat(invItem.qty) || 1,
          price: parseFloat(invItem.price) || 0,
          gst: String(invItem.gst ?? '5').replace('%', ''),
          hsn: invItem.hsn || '',
          unit: invItem.unit || 'Ltr',
        });
      }
    });
  }

  const nextOrderValue = parseFloat(latest.totalAmount);
  const resolvedOrderValue = Number.isFinite(nextOrderValue) && nextOrderValue > 0
    ? nextOrderValue
    : (lead.orderValue || 0);

  return {
    productPrices: nextProductPrices,
    productList: nextProductList,
    orderValue: resolvedOrderValue,
  };
}
