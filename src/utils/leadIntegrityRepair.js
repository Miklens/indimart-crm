import {
  normalizeContact,
  isValidContactPhone,
  getLeadForInvoice,
  stripHtmlTags,
} from './dataConfig';
import {
  isGenericBuyerName,
  isGenericProductName,
  extractEmailFromRemarks,
  normalizeProductKey,
} from './deduplication';
import {
  mergeProductPrices,
  buildProductPriceEntriesFromInvoice,
  compareInvoicesChronological,
  getCustomerProfileId,
} from './customerPricing';

const DUPLICATE_MERGE_WINDOW_MS = 72 * 60 * 60 * 1000;
const BLOCKED_HELPLINE_PHONES = new Set(['9696969696', '0000000000']);

/**
 * Extract all distinct valid mobile/phone numbers mentioned inside free text / remarks,
 * excluding sellerMobile and IndiaMART helpline numbers.
 */
export function extractAllPhonesFromText(text, sellerMobile = '') {
  if (!text) return [];
  const sellerNorm = normalizeContact(sellerMobile || '');
  const cleaned = String(text)
    .split(/(?:IndiaMART\s+InterMESH|Call\s+Us\s*:\s*\+?91|Download\s+IndiaMART\s+App)/i)[0] || String(text);

  const found = [];
  const seen = new Set();
  const re = /(?:^|[^0-9])(?:\+?91[\s-]?|0)?([6-9]\d{4}[\s-]?\d{5}|[6-9]\d{2}[\s-]?\d{3}[\s-]?\d{4})\b/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    const norm = normalizeContact(m[1]);
    if (!norm || !isValidContactPhone(norm)) continue;
    if (BLOCKED_HELPLINE_PHONES.has(norm)) continue;
    if (sellerNorm && norm === sellerNorm) continue;
    if (!seen.has(norm)) {
      seen.add(norm);
      found.push(norm);
    }
  }
  return found;
}

/**
 * Extract all distinct buyer email addresses inside remarks/text.
 */
export function extractAllEmailsFromText(text) {
  if (!text) return [];
  const matches = String(text).match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  const out = [];
  const seen = new Set();
  for (const raw of matches) {
    const email = raw.toLowerCase();
    if (email.includes('indiamart.com')) continue;
    if (/^(noreply|no-reply|donotreply|mailer|support|info|notifications?)@/i.test(email)) continue;
    if (!seen.has(email)) {
      seen.add(email);
      out.push(email);
    }
  }
  return out;
}

/**
 * Extract all Query IDs mentioned in text/remarks.
 */
export function extractAllQueryIdsFromText(text) {
  if (!text) return [];
  const re = /(?:Query\s*ID|Lead\s*ID|Enquiry\s*ID|Ref(?:erence)?\s*(?:No|ID)|IM\s*ID)\s*[:#-]?\s*([A-Z0-9-]{6,30})/gi;
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(String(text))) !== null) {
    const id = m[1].trim();
    if (id && /\d/.test(id) && !seen.has(id.toLowerCase())) {
      seen.add(id.toLowerCase());
      out.push(id);
    }
  }
  return out;
}

/**
 * Detect if a lead's remarks hold concatenated notes from distinct buyers / enquiries
 * and parse split-ready candidates for any foreign/extra enquiry segments.
 */
export function extractSplitCandidatesFromRemarks(lead, sellerMobile = '') {
  const rawRemarks = stripHtmlTags(lead?.remarks || '').trim();
  if (!rawRemarks) return null;

  const leadPhone = isValidContactPhone(lead.contact) ? normalizeContact(lead.contact) : '';
  const leadEmail = extractEmailFromRemarks(rawRemarks);
  const phonesInRemarks = extractAllPhonesFromText(rawRemarks, sellerMobile);
  const foreignPhones = phonesInRemarks.filter(p => !leadPhone || p !== leadPhone);
  const emailsInRemarks = extractAllEmailsFromText(rawRemarks);
  const foreignEmails = emailsInRemarks.filter(e => !leadEmail || e !== leadEmail);
  const queryIds = extractAllQueryIdsFromText(rawRemarks);

  // Tokenize into field segments then group segments belonging to each distinct enquiry block
  const rawTokens = rawRemarks
    .split(/\s*\|\s*|\r?\n|(?:\s*---+\s*)/)
    .map(t => t.trim())
    .filter(Boolean);

  const groupedBlocks = [];
  let curGroup = [];
  let curHasIdentity = false;
  let curPhone = '';

  const flushGroup = () => {
    if (curGroup.length > 0) {
      groupedBlocks.push(curGroup.join(' | '));
      curGroup = [];
      curHasIdentity = false;
      curPhone = '';
    }
  };

  for (const tok of rawTokens) {
    const tokPhones = extractAllPhonesFromText(tok, sellerMobile);
    const tokPhone = tokPhones[0] || '';
    const isBoundaryHeader = /^(?:Subject|Query\s*ID|Lead\s*ID)\s*[:-]/i.test(tok);
    const isBuyerHeader = /^(?:Buyer|Customer|From)\s*[:-]/i.test(tok);

    const startsNewEnquiry = curGroup.length > 0 && (
      (isBoundaryHeader && (curHasIdentity || curPhone || curGroup.some(g => /^Subject\s*[:-]/i.test(g)))) ||
      (isBuyerHeader && (curPhone || curGroup.some(g => /^(?:Buyer|Customer|Mob|Mobile|Phone)\s*[:-]/i.test(g)))) ||
      (tokPhone && curPhone && tokPhone !== curPhone)
    );

    if (startsNewEnquiry) {
      flushGroup();
    }
    curGroup.push(tok);
    if (isBuyerHeader) curHasIdentity = true;
    if (tokPhone) {
      curPhone = tokPhone;
      curHasIdentity = true;
    }
  }
  flushGroup();

  const hasConflictSignal =
    foreignPhones.length > 0 ||
    foreignEmails.length > 0 ||
    queryIds.length > 1 ||
    groupedBlocks.length > 1;

  if (!hasConflictSignal) return null;

  const keptBlocks = [];
  const splitBlocks = [];
  const firstPrimaryQid = queryIds[0] ? queryIds[0].toLowerCase() : '';

  for (const blk of groupedBlocks) {
    const blkPhones = extractAllPhonesFromText(blk, sellerMobile);
    const blkEmails = extractAllEmailsFromText(blk);
    const blkQids = extractAllQueryIdsFromText(blk);

    const hasForeignPhone = blkPhones.some(p => leadPhone && p !== leadPhone);
    const hasForeignEmail = blkEmails.some(e => leadEmail && e !== leadEmail);
    const hasForeignQid = blkQids.some(q => firstPrimaryQid && q.toLowerCase() !== firstPrimaryQid);

    if (hasForeignPhone || hasForeignEmail || hasForeignQid) {
      splitBlocks.push(blk);
    } else if (/Subject\s*:/i.test(blk) && keptBlocks.some(k => /Subject\s*:/i.test(k))) {
      splitBlocks.push(blk);
    } else {
      keptBlocks.push(blk);
    }
  }

  // Fallback: if all markers were inline without separators, group by foreign phones
  if (splitBlocks.length === 0 && foreignPhones.length > 0) {
    for (const fp of foreignPhones) {
      splitBlocks.push(`Extracted buyer contact from merged remarks of ${lead.id}: ${fp}`);
    }
  }

  if (splitBlocks.length === 0) return null;

  const splitLeads = [];
  const seenKeys = new Set();

  for (const blk of splitBlocks) {
    const blkPhones = extractAllPhonesFromText(blk, sellerMobile);
    const blkEmails = extractAllEmailsFromText(blk);
    const blkNameMatch = blk.match(/(?:Buyer|Customer|Name)\s*[:-]\s*([^|\n,;]{2,80})/i);
    const blkProdMatch = blk.match(/(?:Product|Subject|Requirement|Looking for)\s*[:-]\s*([^|\n]{2,120})/i);
    const blkCityMatch = blk.match(/(?:City|Location)\s*[:-]\s*([^|\n,]{2,60})/i);

    const contact = blkPhones[0] || foreignPhones.find(p => !seenKeys.has(p)) || '';
    const email = blkEmails[0] || foreignEmails.find(e => !seenKeys.has(e)) || '';
    const key = contact || email || blk.slice(0, 60);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const parsedProduct = blkProdMatch
      ? blkProdMatch[1].replace(/^Requirement\s+for\s+/i, '').trim()
      : 'IndiaMART Enquiry';

    splitLeads.push({
      date: lead.date || '',
      customerName: blkNameMatch ? blkNameMatch[1].trim() : (email ? email.split('@')[0] : 'IndiaMART Buyer'),
      contact: contact || '',
      product: parsedProduct,
      status: 'New Enquiry',
      followUpDate: '',
      orderValue: 0,
      remarks: blk + (email && !blk.toLowerCase().includes(email) ? ` | Email: ${email}` : '') + ` (Split from ${lead.id})`,
      state: '',
      city: blkCityMatch ? blkCityMatch[1].trim() : '',
      source: lead.source || 'IndiaMART Direct',
      timestamp: Date.now(),
      paymentStatus: 'Pending',
      paymentReceivedAmount: 0,
      deliveryStatus: 'Pending',
      history: [{ status: 'New Enquiry', timestamp: Date.now(), note: `Split from merged lead ${lead.id}` }],
    });
  }

  return {
    cleanedRemarks: keptBlocks.join(' | ').trim() || rawRemarks,
    splitLeads,
  };
}

function getLatestInvoiceMeta(inv) {
  return inv?.versions?.length ? inv.versions[inv.versions.length - 1] : (inv || {});
}

function getInvoiceTotal(inv) {
  const latest = getLatestInvoiceMeta(inv);
  return parseFloat(latest.totalAmount) || parseFloat(inv?.totalAmount) || 0;
}

function getInvoicePaymentStatus(inv) {
  const latest = getLatestInvoiceMeta(inv);
  return latest.paymentStatus || inv?.paymentStatus || 'Pending';
}

function getInvoiceProductSummary(inv) {
  const latest = getLatestInvoiceMeta(inv);
  const names = (latest.items || []).map(it => String(it?.name || '').trim()).filter(Boolean);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  return `${names[0]} (+${names.length - 1} more)`;
}

/**
 * Audit all leads, invoices, and customer profiles for cross-contamination, wrong links,
 * duplicated/foreign product rates, corrupted totals/status, merged remarks, and duplicates.
 */
export function auditLeadIntegrity({
  leads = [],
  invoiceHistory = [],
  customers = [],
  sellerMobile = '',
} = {}) {
  const issues = [];
  const leadMap = new Map(leads.map(l => [l.id, l]));

  // Map every invoice cleanly to its TRUE owner lead via getLeadForInvoice
  const invoiceByNumber = new Map();
  const invoiceOwnerMap = new Map();
  const verifiedInvoicesByLeadId = new Map();

  for (const inv of invoiceHistory) {
    invoiceByNumber.set(inv.invoiceNumber, inv);
    const owner = getLeadForInvoice(inv, leads);
    invoiceOwnerMap.set(inv.invoiceNumber, owner || null);
    if (owner?.id) {
      if (!verifiedInvoicesByLeadId.has(owner.id)) verifiedInvoicesByLeadId.set(owner.id, []);
      verifiedInvoicesByLeadId.get(owner.id).push(inv);
    }

    const declaredId = String(inv.leadId || '').trim();
    const declaredLead = declaredId ? leadMap.get(declaredId) : null;
    const targetId = owner?.id || '';

    if (declaredId && !declaredLead) {
      issues.push({
        id: `inv-link-${inv.invoiceNumber}`,
        category: 'invoice_link',
        severity: 'high',
        title: `Invoice ${inv.invoiceNumber} points to missing lead ${declaredId}`,
        description: targetId
          ? `Re-link ${inv.invoiceNumber} (${inv.customerName}) from missing ${declaredId} to matching lead ${targetId} (${owner.customerName}).`
          : `Clear broken reference ${declaredId} on ${inv.invoiceNumber} (${inv.customerName}).`,
        autoSelected: true,
        invoiceNumber: inv.invoiceNumber,
        leadId: targetId || declaredId,
        patch: {
          type: 'invoice',
          invoiceNumber: inv.invoiceNumber,
          nextLeadId: targetId,
        },
      });
    } else if (declaredId && targetId !== declaredId) {
      issues.push({
        id: `inv-link-${inv.invoiceNumber}`,
        category: 'invoice_link',
        severity: 'high',
        title: `Cross-linked invoice ${inv.invoiceNumber}: points to ${declaredLead?.customerName || declaredId} instead of ${owner?.customerName || 'unlinked'}`,
        description: `Invoice ${inv.invoiceNumber} is billed to ${inv.customerName || 'Unknown'} (${inv.customerContact || 'no phone'}), so its leadId (${declaredId} = ${declaredLead?.customerName}) is mismatched.` +
          (targetId ? ` Repairing link -> ${targetId} (${owner.customerName}).` : ' Clearing wrong leadId.'),
        autoSelected: true,
        invoiceNumber: inv.invoiceNumber,
        leadId: declaredId,
        patch: {
          type: 'invoice',
          invoiceNumber: inv.invoiceNumber,
          nextLeadId: targetId,
        },
      });
    }
  }

  // Foreign invoice signatures for detecting ghost payment/amount contamination (like IM426 Viv having IM406 Mahanthesh's ₹4,148)
  const paidOrDispatchedForeignInvs = [];
  for (const inv of invoiceHistory) {
    const owner = invoiceOwnerMap.get(inv.invoiceNumber);
    const total = Math.round(getInvoiceTotal(inv));
    if (total > 0) {
      paidOrDispatchedForeignInvs.push({
        invoiceNumber: inv.invoiceNumber,
        ownerId: owner?.id || '',
        ownerName: owner?.customerName || inv.customerName || '',
        total,
        paymentStatus: getInvoicePaymentStatus(inv),
      });
    }
  }

  // Per-lead audit
  for (const lead of leads) {
    const verifiedInvs = [...(verifiedInvoicesByLeadId.get(lead.id) || [])].sort(compareInvoicesChronological);
    const leadPatch = {};
    const reasons = [];

    // 1. Rate normalization & foreign invoice reference removal in lead.productPrices
    const rawPrices = Array.isArray(lead.productPrices) ? lead.productPrices : [];
    const foreignRateEntries = [];
    const nonForeignRawPrices = [];

    for (const pp of rawPrices) {
      const invRef = String(pp?.invoiceNumber || '').trim();
      if (invRef && invoiceOwnerMap.has(invRef)) {
        const owner = invoiceOwnerMap.get(invRef);
        if (owner && owner.id !== lead.id) {
          foreignRateEntries.push(pp);
          continue;
        }
        // Also catch rates leaked from unlinked foreign invoices whose phone disagrees with this lead
        const invObj = invoiceByNumber.get(invRef);
        if (!owner && invObj) {
          const leadPhone = isValidContactPhone(lead.contact) ? normalizeContact(lead.contact) : '';
          const invPhone = isValidContactPhone(invObj.customerContact || invObj.contact)
            ? normalizeContact(invObj.customerContact || invObj.contact)
            : '';
          if (leadPhone && invPhone && leadPhone !== invPhone) {
            foreignRateEntries.push(pp);
            continue;
          }
        }
      }
      nonForeignRawPrices.push(pp);
    }

    let cleanedPrices = mergeProductPrices([], nonForeignRawPrices);
    if (rawPrices.length > 0) {
      for (const inv of verifiedInvs) {
        const entries = buildProductPriceEntriesFromInvoice(inv);
        if (entries.length) {
          cleanedPrices = mergeProductPrices(cleanedPrices, entries);
        }
      }
    }

    const ratesChanged =
      foreignRateEntries.length > 0 ||
      cleanedPrices.length !== rawPrices.length;

    if (ratesChanged) {
      leadPatch.productPrices = cleanedPrices;
      if (foreignRateEntries.length > 0) {
        reasons.push(`Removed ${foreignRateEntries.length} leaked product rate(s) belonging to another buyer's invoice`);
      }
      if (rawPrices.length !== cleanedPrices.length) {
        reasons.push(`Normalized saved client rates count (${rawPrices.length} -> ${cleanedPrices.length})`);
      }
    }

    // 2. Corrupted product / orderValue / payment / delivery on lead when compared to verified invoices
    if (verifiedInvs.length > 0) {
      const invItemsKeys = new Set();
      let paidInvSum = 0;
      let latestTotal = 0;
      for (const inv of verifiedInvs) {
        const latest = getLatestInvoiceMeta(inv);
        for (const it of (latest.items || [])) {
          const k = normalizeProductKey(it?.name || '');
          if (k) invItemsKeys.add(k);
        }
        const tot = getInvoiceTotal(inv);
        latestTotal = tot;
        if (getInvoicePaymentStatus(inv) === 'Paid') paidInvSum += tot;
      }
      const expectedValue = paidInvSum > 0 ? paidInvSum : latestTotal;
      const latestInv = verifiedInvs[verifiedInvs.length - 1];
      const summaryProd = getInvoiceProductSummary(latestInv);
      const stripMoreSuffix = (s) => String(s || '').replace(/\s*\(\+\d+\s+more\)$/i, '').trim();
      const leadProdKey = normalizeProductKey(stripMoreSuffix(lead.product || ''));
      const fullLeadProdKey = normalizeProductKey(lead.product || '');
      const summaryProdKey = normalizeProductKey(summaryProd || '');
      const remarksLower = stripHtmlTags(lead.remarks || '').toLowerCase();
      const productInRemarks = leadProdKey && remarksLower.includes(leadProdKey);
      const productInInvoices = leadProdKey && invItemsKeys.has(leadProdKey);

      if (
        leadProdKey &&
        summaryProd &&
        fullLeadProdKey !== summaryProdKey &&
        !isGenericProductName(lead.product) &&
        !productInInvoices &&
        !productInRemarks
      ) {
        leadPatch.product = summaryProd;
        const latestMeta = getLatestInvoiceMeta(latestInv);
        if (Array.isArray(latestMeta.items) && latestMeta.items.length > 0) {
          leadPatch.productList = latestMeta.items.map(it => ({
            name: it.name || '',
            qty: parseFloat(it.qty) || 1,
            price: parseFloat(it.price ?? it.rate) || 0,
            gst: String(it.gst ?? '5'),
            hsn: it.hsn || '',
            per: it.unit || it.per || 'Ltr',
          }));
        }
        reasons.push(`Repaired overwritten product "${lead.product}" -> "${summaryProd}" (from verified ${latestInv.invoiceNumber})`);
      }

      const curVal = parseFloat(lead.orderValue) || 0;
      if (expectedValue > 0 && curVal > 0 && Math.abs(curVal - expectedValue) > 1 && Math.abs(curVal - latestTotal) > 1 && lead.paymentStatus === 'Paid') {
        leadPatch.orderValue = latestTotal;
        reasons.push(`Restored orderValue ₹${curVal} -> ₹${latestTotal} (matching verified invoice ${verifiedInvs[verifiedInvs.length - 1].invoiceNumber})`);
      }
    } else {
      // Zero verified invoices: check if lead holds ghost invoice payment/delivery data from another buyer
      const curVal = Math.round(parseFloat(lead.orderValue) || 0);
      const matchingForeign = curVal > 0
        ? paidOrDispatchedForeignInvs.find(fi => fi.ownerId !== lead.id && fi.total === curVal)
        : null;
      const hasGhostPayment =
        (lead.paymentStatus === 'Paid' || lead.paymentStatus === 'Partial' || (parseFloat(lead.paymentReceivedAmount) || 0) > 0) &&
        !String(lead.transactionId || '').trim();

      if (matchingForeign && (hasGhostPayment || lead.deliveryStatus === 'Material Reached' || lead.deliveryStatus === 'Material Dispatched')) {
        leadPatch.paymentStatus = 'Pending';
        leadPatch.paymentReceivedAmount = 0;
        leadPatch.orderValue = 0;
        leadPatch.deliveryStatus = 'Pending';
        leadPatch.materialReachedDate = '';
        leadPatch.dispatchDate = '';
        leadPatch.dispatchMethod = '';
        leadPatch.trackingId = '';
        reasons.push(
          `Cleared ghost Paid/Delivered & ₹${curVal} leaked from ${matchingForeign.ownerName}'s ${matchingForeign.invoiceNumber} (this lead has 0 invoices)`
        );
      } else if (hasGhostPayment && (lead.deliveryStatus === 'Material Reached' || lead.deliveryStatus === 'Material Dispatched')) {
        leadPatch.paymentStatus = 'Pending';
        leadPatch.paymentReceivedAmount = 0;
        leadPatch.deliveryStatus = 'Pending';
        reasons.push('Lead has 0 verified invoices & no transaction ID, yet was marked Paid/Delivered — reset to Pending');
      }
    }

    if (Object.keys(leadPatch).length > 0) {
      const onlyRates = Object.keys(leadPatch).length === 1 && leadPatch.productPrices !== undefined && foreignRateEntries.length === 0;
      issues.push({
        id: `${onlyRates ? 'rates' : 'lead-corrupt'}-${lead.id}`,
        category: onlyRates ? 'rate_cleanup' : 'merged_lead_data',
        severity: onlyRates ? 'low' : 'high',
        title: `${lead.id} (${lead.customerName || 'Buyer'}) — ${onlyRates ? 'Duplicate client rate entries' : 'Cross-contaminated lead fields'}`,
        description: reasons.join('; '),
        autoSelected: true,
        leadId: lead.id,
        patch: {
          type: 'lead',
          leadId: lead.id,
          updates: leadPatch,
        },
      });
    }

    // 3. Multi-buyer / multi-enquiry remarks splitting
    const splitResult = extractSplitCandidatesFromRemarks(lead, sellerMobile);
    if (splitResult && splitResult.splitLeads.length > 0) {
      issues.push({
        id: `split-${lead.id}`,
        category: 'split_remarks',
        severity: 'high',
        title: `${lead.id} (${lead.customerName}) contains ${splitResult.splitLeads.length} merged enquiry/buyer contact(s) in remarks`,
        description: `Split into ${splitResult.splitLeads.length} separate lead(s): ` +
          splitResult.splitLeads.map(sl => `${sl.customerName}${sl.contact ? ` (${sl.contact})` : ''}`).join(', '),
        autoSelected: true,
        leadId: lead.id,
        patch: {
          type: 'split',
          leadId: lead.id,
          cleanedRemarks: splitResult.cleanedRemarks,
          newLeads: splitResult.splitLeads,
        },
      });
    }
  }

  // 4. Customer profile rate cleanup against foreign invoices & duplicates
  for (const cust of customers) {
    const custPhone = isValidContactPhone(cust.contact || cust.phone) ? normalizeContact(cust.contact || cust.phone) : '';
    const custNameLow = String(cust.name || cust.customerName || '').trim().toLowerCase();
    const rawCustPrices = Array.isArray(cust.productPrices) ? cust.productPrices : [];
    let leakedCount = 0;
    const safePrices = [];

    for (const pp of rawCustPrices) {
      const invRef = String(pp?.invoiceNumber || '').trim();
      if (invRef && invoiceOwnerMap.has(invRef)) {
        const owner = invoiceOwnerMap.get(invRef);
        const ownerPhone = owner && isValidContactPhone(owner.contact) ? normalizeContact(owner.contact) : '';
        if (custPhone && ownerPhone && custPhone !== ownerPhone) {
          leakedCount++;
          continue;
        }
      }
      safePrices.push(pp);
    }

    let rebuilt = mergeProductPrices([], safePrices);
    for (const inv of invoiceHistory) {
      const invPhone = isValidContactPhone(inv.customerContact) ? normalizeContact(inv.customerContact) : '';
      const invNameLow = String(inv.customerName || '').trim().toLowerCase();
      const matches = (custPhone && invPhone && custPhone === invPhone) ||
        (!custPhone && !invPhone && custNameLow && invNameLow && custNameLow === invNameLow);
      if (matches) {
        rebuilt = mergeProductPrices(rebuilt, buildProductPriceEntriesFromInvoice(inv));
      }
    }

    if (leakedCount > 0 || rebuilt.length !== rawCustPrices.length) {
      issues.push({
        id: `cust-${cust.id || getCustomerProfileId(cust)}`,
        category: 'customer_profile',
        severity: leakedCount > 0 ? 'high' : 'low',
        title: `Customer profile ${cust.name || cust.id} (${custPhone || 'no phone'}) — ${leakedCount > 0 ? `${leakedCount} foreign rate(s) leaked` : 'duplicate rates'}`,
        description: `Rebuild saved customer prices from phone-verified invoices (${rawCustPrices.length} -> ${rebuilt.length}).`,
        autoSelected: true,
        patch: {
          type: 'customer',
          customer: { ...cust, productPrices: rebuilt },
        },
      });
    }
  }

  // 5. True duplicate lead detection (same valid phone within 72h OR same date+product)
  const leadsByValidPhone = new Map();
  for (const lead of leads) {
    const ph = isValidContactPhone(lead.contact) ? normalizeContact(lead.contact) : '';
    if (!ph) continue;
    if (!leadsByValidPhone.has(ph)) leadsByValidPhone.set(ph, []);
    leadsByValidPhone.get(ph).push(lead);
  }

  for (const [ph, group] of leadsByValidPhone.entries()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    const seenPairs = new Set();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        if (seenPairs.has(b.id)) continue;
        const tDiff = Math.abs((b.timestamp || 0) - (a.timestamp || 0));
        const sameDate = a.date && b.date && String(a.date).slice(0, 10) === String(b.date).slice(0, 10);
        const aProd = normalizeProductKey(a.product);
        const bProd = normalizeProductKey(b.product);
        const sameProd = aProd && bProd && aProd === bProd;
        const bHasInvoices = (verifiedInvoicesByLeadId.get(b.id) || []).length > 0;

        if ((sameDate || tDiff <= DUPLICATE_MERGE_WINDOW_MS) && (sameProd || isGenericProductName(b.product)) && !bHasInvoices) {
          seenPairs.add(b.id);
          issues.push({
            id: `dup-lead-${b.id}`,
            category: 'duplicate_lead',
            severity: 'medium',
            title: `Duplicate lead ${b.id} matches ${a.id} (${a.customerName || ph})`,
            description: `Same buyer phone ${ph} on ${b.date || 'same window'} for "${b.product}". Merge into ${a.id} and delete redundant copy ${b.id}.`,
            autoSelected: false,
            leadId: b.id,
            patch: {
              type: 'delete_duplicate_lead',
              keepLeadId: a.id,
              deleteLeadId: b.id,
              extraRemark: stripHtmlTags(b.remarks || ''),
            },
          });
        }
      }
    }
  }

  // 6. Sort high -> medium -> low
  const sevRank = { high: 0, medium: 1, low: 2 };
  issues.sort((a, b) => (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9));

  return {
    issues,
    summary: {
      totalLeadsScanned: leads.length,
      totalInvoicesScanned: invoiceHistory.length,
      totalCustomersScanned: customers.length,
      totalIssues: issues.length,
      highSeverityCount: issues.filter(i => i.severity === 'high').length,
      autoFixCount: issues.filter(i => i.autoSelected).length,
    },
  };
}

/**
 * Convert a set of selected audit issues into atomic updates for AppContext.applyIntegrityRepairs().
 */
export function buildRepairPlan(selectedIds, auditResult, { leads = [], invoiceHistory = [] } = {}) {
  const selectedSet = new Set(selectedIds);
  const leadMap = new Map(leads.map(l => [l.id, { ...l }]));
  const invMap = new Map(invoiceHistory.map(inv => [inv.invoiceNumber, { ...inv }]));

  const touchedLeadIds = new Set();
  const touchedInvoiceNums = new Set();
  const customerUpdates = [];
  const splitNewLeads = [];
  const deletedLeadIds = [];

  for (const issue of (auditResult?.issues || [])) {
    if (!selectedSet.has(issue.id)) continue;
    const p = issue.patch;
    if (!p) continue;

    if (p.type === 'invoice') {
      const inv = invMap.get(p.invoiceNumber);
      if (inv) {
        const nextId = p.nextLeadId || '';
        inv.leadId = nextId;
        if (Array.isArray(inv.versions)) {
          inv.versions = inv.versions.map(v => (v ? { ...v, leadId: nextId } : v));
        }
        inv.updatedAt = new Date().toISOString();
        invMap.set(p.invoiceNumber, inv);
        touchedInvoiceNums.add(p.invoiceNumber);
      }
    } else if (p.type === 'lead') {
      const cur = leadMap.get(p.leadId);
      if (cur) {
        Object.assign(cur, p.updates);
        leadMap.set(p.leadId, cur);
        touchedLeadIds.add(p.leadId);
      }
    } else if (p.type === 'split') {
      const cur = leadMap.get(p.leadId);
      if (cur && p.cleanedRemarks) {
        cur.remarks = p.cleanedRemarks;
        leadMap.set(p.leadId, cur);
        touchedLeadIds.add(p.leadId);
      }
      if (Array.isArray(p.newLeads)) {
        splitNewLeads.push(...p.newLeads);
      }
    } else if (p.type === 'customer' && p.customer) {
      customerUpdates.push(p.customer);
    } else if (p.type === 'delete_duplicate_lead') {
      const keep = leadMap.get(p.keepLeadId);
      const del = leadMap.get(p.deleteLeadId);
      if (keep && del) {
        if (p.extraRemark && !String(keep.remarks || '').includes(p.extraRemark)) {
          keep.remarks = keep.remarks ? `${keep.remarks} | ${p.extraRemark}` : p.extraRemark;
        }
        if (isGenericBuyerName(keep.customerName) && !isGenericBuyerName(del.customerName)) {
          keep.customerName = del.customerName;
        }
        if (!keep.city && del.city) keep.city = del.city;
        if (!keep.state && del.state) keep.state = del.state;
        keep.productPrices = mergeProductPrices(keep.productPrices || [], del.productPrices || []);
        leadMap.set(p.keepLeadId, keep);
        touchedLeadIds.add(p.keepLeadId);
        deletedLeadIds.push(p.deleteLeadId);
      }
    }
  }

  const deletedSet = new Set(deletedLeadIds);
  const leadUpdates = [...touchedLeadIds]
    .filter(id => !deletedSet.has(id))
    .map(id => leadMap.get(id))
    .filter(Boolean);

  const invoiceUpdates = [...touchedInvoiceNums]
    .map(num => invMap.get(num))
    .filter(Boolean);

  return {
    leadUpdates,
    invoiceUpdates,
    customerUpdates,
    splitNewLeads,
    deletedLeadIds,
  };
}
