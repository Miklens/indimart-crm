import {
  DATA_CONFIG,
  isConfirmedOrderInvoice,
  normalizeContact,
  isValidContactPhone,
  stripHtmlTags,
} from './dataConfig';
import { normalizeProductKey } from './deduplication';
import { parseInvoiceYmd } from './salesTeam';

function resolveCatalogProduct(rawName, linkedName, products = []) {
  const candidates = [linkedName, rawName].map(s => String(s || '').trim()).filter(Boolean);
  for (const cand of candidates) {
    const lower = cand.toLowerCase();
    const exact = products.find(p => String(p?.name || '').trim().toLowerCase() === lower);
    if (exact) return exact;
  }
  for (const cand of candidates) {
    const clean = normalizeProductKey(cand);
    if (!clean) continue;
    const cleanMatch = products.find(p => normalizeProductKey(p?.name || '') === clean);
    if (cleanMatch) return cleanMatch;
  }
  return null;
}

function getLatestInv(inv) {
  return inv?.versions?.length ? inv.versions[inv.versions.length - 1] : (inv || {});
}

function createEmptyBucket(name, category = 'Other Products', catalogProduct = null) {
  return {
    name,
    category,
    catalogLinked: Boolean(catalogProduct),
    catalogPrice: parseFloat(catalogProduct?.price) || 0,
    unit: catalogProduct?.unit || 'Ltr',
    // Stage 1: Leads / Enquiries
    leadEnquiries: 0,
    requestedQty: 0,
    openPipelineValue: 0,
    lostEnquiries: 0,
    // Stage 2: Open Proforma Quotes
    quoteCount: 0,
    quotedQty: 0,
    quoteValue: 0,
    // Stage 3: Confirmed Sales (Paid / Partial / Dispatched / Delivered)
    salesOrders: 0,
    soldQty: 0,
    salesRevenue: 0,
    collectedRevenue: 0,
    // Reach & Repeat
    cities: new Set(),
    buyerKeys: new Set(),
    paidBuyerCounts: new Map(),
    _leadIds: new Set(),
    _quoteInvs: new Set(),
    _saleInvs: new Set(),
  };
}

function addBuyer(bucket, rawContact, rawName, isConfirmedSale = false) {
  const phone = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
  const cleanName = stripHtmlTags(rawName || '').trim().toLowerCase();
  const key = phone || cleanName;
  if (!key) return;
  bucket.buyerKeys.add(key);
  if (isConfirmedSale) {
    bucket.paidBuyerCounts.set(key, (bucket.paidBuyerCounts.get(key) || 0) + 1);
  }
}

/**
 * Compute realistic product & category demand across Leads, Open Proforma Quotes, and Confirmed Sales.
 * Revenue is sourced primarily from verified confirmed invoices (`invoiceHistory`), never from ₹0/unconverted leads.
 */
export function computeProductDemandAnalytics({
  leads = [],
  invoiceHistory = [],
  products = [],
  dateFrom = '',
  dateTo = '',
} = {}) {
  const safeLeads = Array.isArray(leads) ? leads : [];
  const safeInvoices = Array.isArray(invoiceHistory) ? invoiceHistory : [];
  const safeProducts = Array.isArray(products) ? products : [];

  const productMap = new Map();
  const categoryMap = new Map();

  const ensureBuckets = (prodName, category, catProduct) => {
    const pKey = normalizeProductKey(prodName) || prodName.toLowerCase();
    if (!productMap.has(pKey)) {
      productMap.set(pKey, createEmptyBucket(prodName, category, catProduct));
    }
    const cName = category || 'Other Products';
    if (!categoryMap.has(cName)) {
      categoryMap.set(cName, createEmptyBucket(cName, cName, null));
    }
    return [productMap.get(pKey), categoryMap.get(cName)];
  };

  const wonStatuses = new Set(DATA_CONFIG.getWonStatusLabels());
  const lostStatuses = new Set(DATA_CONFIG.getLostStatusLabels());
  const billedLeadIds = new Set();

  // 1. Process Invoices (Confirmed Sales & Open Proforma Quotes) — Authoritative Revenue & Units Sold
  safeInvoices.forEach(inv => {
    if (!inv) return;
    const latest = getLatestInv(inv);
    const invYmd = parseInvoiceYmd(latest.invoiceDate || inv.invoiceDate, inv.createdAt);
    if ((dateFrom || dateTo) && !invYmd) return;
    if (dateFrom && invYmd < dateFrom) return;
    if (dateTo && invYmd > dateTo) return;

    const confirmed = isConfirmedOrderInvoice(inv);
    const matchedLead = DATA_CONFIG.getLeadForInvoice(inv, safeLeads);
    if (confirmed && matchedLead?.id) billedLeadIds.add(matchedLead.id);

    const items = Array.isArray(latest.items) ? latest.items.filter(it => it?.name && String(it.name).trim()) : [];
    if (items.length === 0) return;

    const invTotal = parseFloat(latest.totalAmount) || 0;
    const invReceived = parseFloat(latest.receivedAmount) || 0;
    const collectedRatio = invTotal > 0 ? Math.min(1, Math.max(0, invReceived / invTotal)) : 0;

    // Pre-compute item gross values so line shares sum cleanly to invoice totalAmount
    const itemGrosses = items.map(it => {
      const qty = parseFloat(it.qty) || 1;
      const rate = parseFloat(it.price ?? it.rate) || 0;
      const gst = parseFloat(String(it.gst ?? '0').replace('%', '')) || 0;
      return Math.max(0, qty * rate * (1 + gst / 100));
    });
    const sumGross = itemGrosses.reduce((s, v) => s + v, 0);

    const invCity = stripHtmlTags(latest.customerCity || inv.customerCity || inv.city || '').trim();
    const invContact = latest.customerContact || inv.customerContact || inv.contact || '';
    const invCustomer = latest.customerName || inv.customerName || '';

    items.forEach((it, idx) => {
      const catProduct = resolveCatalogProduct(it.name, it.linkedProduct, safeProducts);
      const prodName = catProduct ? catProduct.name : stripHtmlTags(it.name).trim();
      const category = catProduct?.category || 'Other / Unlinked';
      const qty = parseFloat(it.qty) || 1;
      const lineRev = sumGross > 0 && invTotal > 0
        ? (itemGrosses[idx] / sumGross) * invTotal
        : itemGrosses[idx];
      const lineCollected = lineRev * collectedRatio;

      const [pb, cb] = ensureBuckets(prodName, category, catProduct);
      [pb, cb].forEach(b => {
        if (confirmed) {
          if (!b._saleInvs.has(inv.invoiceNumber)) {
            b._saleInvs.add(inv.invoiceNumber);
            b.salesOrders++;
          }
          b.soldQty += qty;
          b.salesRevenue += lineRev;
          b.collectedRevenue += lineCollected;
          addBuyer(b, invContact, invCustomer, true);
        } else {
          if (!b._quoteInvs.has(inv.invoiceNumber)) {
            b._quoteInvs.add(inv.invoiceNumber);
            b.quoteCount++;
          }
          b.quotedQty += qty;
          b.quoteValue += lineRev;
          addBuyer(b, invContact, invCustomer, false);
        }
        if (invCity) b.cities.add(invCity.toLowerCase());
      });
    });
  });

  // 2. Process Leads (Enquiry Demand, Requested Qty, Pipeline & Unconverted Lead Signals)
  safeLeads.forEach(l => {
    if (!l) return;
    const lYmd = parseInvoiceYmd(l.date);
    if ((dateFrom || dateTo) && !lYmd) return;
    if (dateFrom && lYmd < dateFrom) return;
    if (dateTo && lYmd > dateTo) return;

    const hasList = Array.isArray(l.productList) && l.productList.length > 0;
    const items = hasList
      ? l.productList
      : (l.product ? [{ name: l.product, qty: l.qty || 1, price: l.orderValue, _isTotalOrderValue: true }] : []);

    const isWon = wonStatuses.has(l.status);
    const isLost = lostStatuses.has(l.status);
    const isOpen = !isWon && !isLost && !billedLeadIds.has(l.id);
    const leadCity = stripHtmlTags(l.city || '').trim();

    items.forEach(item => {
      if (!item?.name || !String(item.name).trim()) return;
      const catProduct = resolveCatalogProduct(item.name, item.linkedProduct || l.linkedProduct, safeProducts);
      const prodName = catProduct ? catProduct.name : stripHtmlTags(item.name).trim();
      const category = catProduct?.category || 'Other / Unlinked';
      const qty = parseFloat(item.qty) || 1;
      const openVal = isOpen
        ? (item._isTotalOrderValue ? (parseFloat(item.price) || 0) : (parseFloat(item.price) || 0) * qty)
        : 0;

      const [pb, cb] = ensureBuckets(prodName, category, catProduct);
      [pb, cb].forEach(b => {
        if (!b._leadIds.has(l.id)) {
          b._leadIds.add(l.id);
          b.leadEnquiries++;
          if (isLost) b.lostEnquiries++;
        }
        b.requestedQty += qty;
        b.openPipelineValue += openVal;
        if (leadCity) b.cities.add(leadCity.toLowerCase());
        addBuyer(b, l.contact, l.customerName, false);
      });
    });
  });

  const finalize = (bucket) => {
    const repeatBuyers = Array.from(bucket.paidBuyerCounts.values()).filter(cnt => cnt > 1).length;
    const uniquePaidBuyers = bucket.paidBuyerCounts.size;
    const denominator = Math.max(bucket.leadEnquiries, bucket.salesOrders + bucket.quoteCount);
    const conversionRate = denominator > 0 && bucket.salesOrders > 0
      ? Math.min(100, Math.round((bucket.salesOrders / denominator) * 100))
      : 0;
    const avgOrderValue = bucket.salesOrders > 0 ? Math.round(bucket.salesRevenue / bucket.salesOrders) : 0;

    let stage = 'enquiry_only';
    if (bucket.salesOrders > 0 && bucket.salesRevenue > 0) stage = 'confirmed_sales';
    else if (bucket.quoteCount > 0) stage = 'quoted_pipeline';

    // Composite weighted demand score (Revenue + Sales Orders + Quotes + Enquiries)
    const demandScore = Math.round(
      (bucket.salesRevenue / 500)
      + (bucket.salesOrders * 25)
      + (bucket.quoteValue / 1500)
      + (bucket.quoteCount * 8)
      + (bucket.leadEnquiries * 2)
    );

    return {
      name: bucket.name,
      category: bucket.category,
      catalogLinked: bucket.catalogLinked,
      catalogPrice: bucket.catalogPrice,
      unit: bucket.unit,
      leadEnquiries: bucket.leadEnquiries,
      requestedQty: Math.round(bucket.requestedQty * 10) / 10,
      openPipelineValue: Math.round(bucket.openPipelineValue),
      lostEnquiries: bucket.lostEnquiries,
      quoteCount: bucket.quoteCount,
      quotedQty: Math.round(bucket.quotedQty * 10) / 10,
      quoteValue: Math.round(bucket.quoteValue),
      salesOrders: bucket.salesOrders,
      soldQty: Math.round(bucket.soldQty * 10) / 10,
      salesRevenue: Math.round(bucket.salesRevenue),
      collectedRevenue: Math.round(bucket.collectedRevenue),
      cityCount: bucket.cities.size,
      buyerCount: bucket.buyerKeys.size,
      uniquePaidBuyers,
      repeatBuyers,
      conversionRate,
      avgOrderValue,
      stage,
      demandScore,
    };
  };

  const productsList = Array.from(productMap.values()).map(finalize);
  const categoriesList = Array.from(categoryMap.values()).map(finalize);

  const summary = {
    totalProducts: productsList.length,
    withSalesCount: productsList.filter(p => p.salesOrders > 0 && p.salesRevenue > 0).length,
    quotedOnlyCount: productsList.filter(p => p.salesOrders === 0 && p.quoteCount > 0).length,
    enquiryOnlyCount: productsList.filter(p => p.salesOrders === 0 && p.quoteCount === 0).length,
    totalSalesRevenue: productsList.reduce((s, p) => s + p.salesRevenue, 0),
    totalCollectedRevenue: productsList.reduce((s, p) => s + p.collectedRevenue, 0),
    totalQuoteValue: productsList.reduce((s, p) => s + p.quoteValue, 0),
    totalLeadEnquiries: productsList.reduce((s, p) => s + p.leadEnquiries, 0),
  };

  return { productsList, categoriesList, summary };
}
