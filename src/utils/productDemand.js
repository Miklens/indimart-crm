import {
  DATA_CONFIG,
  isConfirmedOrderInvoice,
  normalizeContact,
  isValidContactPhone,
  stripHtmlTags,
} from './dataConfig';
import { createProductResolver, cleanProductDisplayName, inferProductCategory } from './productIntelligence';
import { parseInvoiceYmd } from './salesTeam';

function getLatestInv(inv) {
  return inv?.versions?.length ? inv.versions[inv.versions.length - 1] : (inv || {});
}

function createEmptyBucket(name, category = 'Other / Unlinked', catalogProduct = null, categoryInferred = false) {
  return {
    name,
    category,
    categoryInferred,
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
    rawVariants: new Set(),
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
 * Compute realistic, variant-unified product & category demand across
 * Leads, Open Proforma Quotes, and Confirmed Sales.
 * Revenue is sourced primarily from verified confirmed invoices (`invoiceHistory`),
 * while minor spelling/parenthetical variants (`Mikderma - Trichoderma`, `miknmonas`, etc.)
 * automatically consolidate under canonical product identities.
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

  const resolver = createProductResolver({
    products: safeProducts,
    leads: safeLeads,
    invoiceHistory: safeInvoices,
  });

  const productMap = new Map();
  const categoryMap = new Map();

  const ensureBuckets = (resolved, rawDisplayName = '') => {
    const pKey = resolved.canonicalKey || resolved.canonicalName.toLowerCase();
    const cName = resolved.category || inferProductCategory(resolved.canonicalName) || 'Other / Unlinked';
    if (!productMap.has(pKey)) {
      productMap.set(
        pKey,
        createEmptyBucket(resolved.canonicalName, cName, resolved.catalogProduct, resolved.categoryInferred)
      );
    }
    const pb = productMap.get(pKey);
    const cleanedRaw = cleanProductDisplayName(rawDisplayName);
    if (cleanedRaw && cleanedRaw.toLowerCase() !== pb.name.toLowerCase()) {
      pb.rawVariants.add(cleanedRaw);
    }

    if (!categoryMap.has(cName)) {
      categoryMap.set(cName, createEmptyBucket(cName, cName, null, false));
    }
    return [pb, categoryMap.get(cName)];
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
      const resolved = resolver.resolve(it.name, it.linkedProduct);
      if (!resolved.canonicalName) return;
      const qty = parseFloat(it.qty) || 1;
      const lineRev = sumGross > 0 && invTotal > 0
        ? (itemGrosses[idx] / sumGross) * invTotal
        : itemGrosses[idx];
      const lineCollected = lineRev * collectedRatio;

      const [pb, cb] = ensureBuckets(resolved, it.name);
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
      const resolved = resolver.resolve(item.name, item.linkedProduct || l.linkedProduct);
      if (!resolved.canonicalName) return;
      const qty = parseFloat(item.qty) || 1;
      const openVal = isOpen
        ? (item._isTotalOrderValue ? (parseFloat(item.price) || 0) : (parseFloat(item.price) || 0) * qty)
        : 0;

      const [pb, cb] = ensureBuckets(resolved, item.name);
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

    const aliasesMerged = Array.from(bucket.rawVariants).sort((a, b) => a.localeCompare(b));

    return {
      name: bucket.name,
      category: bucket.category,
      categoryInferred: bucket.categoryInferred,
      catalogLinked: bucket.catalogLinked,
      catalogPrice: bucket.catalogPrice,
      unit: bucket.unit,
      aliasesMerged,
      variantCount: aliasesMerged.length,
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
    unifiedVariantsCount: productsList.reduce((s, p) => s + p.variantCount, 0),
    totalSalesRevenue: productsList.reduce((s, p) => s + p.salesRevenue, 0),
    totalCollectedRevenue: productsList.reduce((s, p) => s + p.collectedRevenue, 0),
    totalQuoteValue: productsList.reduce((s, p) => s + p.quoteValue, 0),
    totalLeadEnquiries: productsList.reduce((s, p) => s + p.leadEnquiries, 0),
  };

  return { productsList, categoriesList, summary };
}
