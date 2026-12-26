import { normalizeDeliveryStatus } from './dataConfig';
import { hasSalesPerson, getInvoiceSalesPerson } from './salesTeam';
import { summarizeInvoiceCashflow } from './paymentSettlement';

/**
 * Extract a concise city/district label from a full street address for compact table rendering.
 */
export function formatCompactCity(rawCity, rawState) {
  const raw = String(rawCity || '').trim();
  if (!raw) return '—';
  const st = String(rawState || '').trim().toLowerCase();
  const parts = raw.split(',').map(p => p.trim()).filter(Boolean);
  const cleaned = parts
    .map(p => p.replace(/\b\d{6}\b/g, '').trim())
    .filter(p => {
      if (!p) return false;
      const l = p.toLowerCase();
      if (l === 'india' || l === st || /^(ka|tn|ap|ts|kl|mh|gj|rj|up|mp|dl|wb|pb|hr|br|or|as|jh|cg|uk|hp|ga)$/i.test(l)) return false;
      if (/^(karnataka|tamil nadu|andhra pradesh|telangana|kerala|maharashtra|gujarat|rajasthan|uttar pradesh|madhya pradesh)$/i.test(l)) return false;
      return true;
    });
  const lastSeg = (cleaned[cleaned.length - 1] || parts[parts.length - 1] || raw).trim();
  if (lastSeg.length > 26) {
    const words = lastSeg.split(/\s+/).filter(Boolean);
    return words.slice(-2).join(' ');
  }
  return lastSeg || '—';
}

/**
 * Filter invoices consistently with Invoices.jsx pill & dropdown state.
 */
export function filterInvoicesList(invoiceHistory = [], {
  payFilter = 'all',
  deliveryFilter = 'all',
  salesPersonFilter = 'all',
  heldByFilter = 'all',
  settlementFilter = 'all',
  search = '',
  matchesProductQuery = null,
} = {}) {
  const s = String(search || '').trim().toLowerCase();
  return (Array.isArray(invoiceHistory) ? invoiceHistory : []).filter(inv => {
    if (!inv) return false;
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ps = latest.paymentStatus || 'Pending';
    const ds = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
    const rec = parseFloat(latest.receivedAmount) || 0;
    const hasPaid = ps === 'Paid' || ps === 'Partial' || rec > 0;

    if (payFilter !== 'all' && ps !== payFilter) return false;
    if (deliveryFilter !== 'all') {
      if (deliveryFilter === 'Pending' && !(ds === 'Pending' && hasPaid)) return false;
      if (deliveryFilter !== 'Pending' && ds !== deliveryFilter) return false;
    }

    const sp = getInvoiceSalesPerson(inv);
    if (salesPersonFilter !== 'all' && !hasSalesPerson(sp, salesPersonFilter)) return false;

    if (heldByFilter !== 'all' || settlementFilter !== 'all') {
      const cfSum = summarizeInvoiceCashflow(inv);
      if (heldByFilter !== 'all' && !(cfSum.holderBalances[heldByFilter] > 0)) return false;
      if (settlementFilter === 'needs_settlement') {
        if (rec <= 0 && !cfSum.hasEntries) return false;
        if (cfSum.hasEntries && cfSum.totalHeldByReps === 0 && cfSum.settledToCompany > 0) return false;
      } else if (settlementFilter === 'settled') {
        if (!(cfSum.hasEntries && cfSum.totalHeldByReps === 0 && cfSum.settledToCompany > 0)) return false;
      }
    }

    if (!s) return true;
    const name = (inv.customerName || '').toLowerCase();
    const contact = inv.customerContact || inv.contact || '';
    const city = (inv.customerCity || inv.city || '').toLowerCase();
    const leadId = (inv.leadId || '').toLowerCase();
    const itemNames = (latest.items || []).map(it => it?.name || '').join(' ').toLowerCase();
    const productMatched = typeof matchesProductQuery === 'function'
      ? (latest.items || []).some(it => matchesProductQuery(it?.name, s, it?.linkedProduct))
      : false;

    return (
      inv.invoiceNumber.toLowerCase().includes(s) ||
      name.includes(s) ||
      contact.includes(s) ||
      city.includes(s) ||
      ps.toLowerCase().includes(s) ||
      ds.toLowerCase().includes(s) ||
      leadId.includes(s) ||
      itemNames.includes(s) ||
      sp.toLowerCase().includes(s) ||
      productMatched
    );
  });
}
