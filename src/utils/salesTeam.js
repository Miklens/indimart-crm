import {
  isConfirmedOrderInvoice,
  normalizeContact,
  isValidContactPhone,
  stripHtmlTags,
} from './dataConfig';

export const DEFAULT_SALES_TEAM = [
  { id: 'rep_1', name: 'Sales Person 1', commissionPct: 0, color: '#10b981', active: true },
  { id: 'rep_2', name: 'Sales Person 2', commissionPct: 0, color: '#38bdf8', active: true },
];

export const SALES_TEAM_COLORS = [
  '#10b981', '#38bdf8', '#a855f7', '#f59e0b', '#ec4899',
  '#6366f1', '#14b8a6', '#f97316', '#f43f5e', '#06b6d4',
];

export const SALES_COLOR_LABELS = {
  '#10b981': 'Emerald',
  '#38bdf8': 'Sky',
  '#a855f7': 'Purple',
  '#f59e0b': 'Amber',
  '#ec4899': 'Pink',
  '#6366f1': 'Indigo',
  '#14b8a6': 'Teal',
  '#f97316': 'Orange',
  '#f43f5e': 'Rose',
  '#06b6d4': 'Cyan',
};

/**
 * Normalize a configured team array from companySettings.
 */
export function normalizeSalesTeam(rawTeam) {
  if (!Array.isArray(rawTeam) || rawTeam.length === 0) {
    return DEFAULT_SALES_TEAM.map(m => ({ ...m }));
  }
  const seen = new Set();
  const out = [];
  rawTeam.forEach((item, idx) => {
    const name = String(item?.name || '').trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const pct = parseFloat(item?.commissionPct);
    out.push({
      id: item?.id || `rep_${idx + 1}`,
      name,
      commissionPct: Number.isFinite(pct) && pct >= 0 ? pct : 0,
      color: item?.color || SALES_TEAM_COLORS[idx % SALES_TEAM_COLORS.length],
      active: item?.active !== false,
    });
  });
  return out.length > 0 ? out : DEFAULT_SALES_TEAM.map(m => ({ ...m }));
}

/**
 * Build full list of selectable/tracked salespeople combining configured team + any legacy names found in CRM data.
 */
export function getSalesTeamMembers(companySettings = {}, invoices = [], leads = [], customers = []) {
  const configured = normalizeSalesTeam(companySettings?.salesTeam);
  const byLower = new Map(configured.map(m => [m.name.toLowerCase(), m]));

  const addLegacyIfMissing = (rawName) => {
    const clean = String(rawName || '').trim();
    if (!clean || clean.toLowerCase() === 'unassigned') return;
    const key = clean.toLowerCase();
    if (!byLower.has(key)) {
      const idx = byLower.size;
      byLower.set(key, {
        id: `legacy_${idx}`,
        name: clean,
        commissionPct: 0,
        color: SALES_TEAM_COLORS[idx % SALES_TEAM_COLORS.length],
        active: true,
        isLegacy: true,
      });
    }
  };

  (Array.isArray(invoices) ? invoices : []).forEach(inv => {
    const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    addLegacyIfMissing(latest?.salesPerson ?? inv?.salesPerson);
  });
  (Array.isArray(leads) ? leads : []).forEach(l => addLegacyIfMissing(l?.salesPerson));
  (Array.isArray(customers) ? customers : []).forEach(c => addLegacyIfMissing(c?.salesPerson));

  return Array.from(byLower.values());
}

export function getSalesPersonColor(name, teamMembers = []) {
  const clean = String(name || '').trim().toLowerCase();
  if (!clean || clean === 'unassigned') return '#94a3b8';
  const found = (Array.isArray(teamMembers) ? teamMembers : []).find(m => m.name.toLowerCase() === clean);
  return found?.color || '#38bdf8';
}

export function getInvoiceSalesPerson(inv) {
  if (!inv) return '';
  const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
  const sp = String(latest?.salesPerson ?? inv.salesPerson ?? '').trim();
  return sp.toLowerCase() === 'unassigned' ? '' : sp;
}

export function parseInvoiceYmd(rawDate, fallbackIso = '') {
  const s = String(rawDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  if (fallbackIso && /^\d{4}-\d{2}-\d{2}/.test(String(fallbackIso))) {
    return String(fallbackIso).slice(0, 10);
  }
  return '';
}

export function getAvailableInvoiceYears(invoiceHistory = []) {
  const years = new Set();
  (Array.isArray(invoiceHistory) ? invoiceHistory : []).forEach(inv => {
    const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ymd = parseInvoiceYmd(latest?.invoiceDate || inv?.invoiceDate, inv?.createdAt);
    if (ymd && /^\d{4}/.test(ymd)) years.add(ymd.slice(0, 4));
  });
  return Array.from(years).sort((a, b) => b.localeCompare(a));
}

export function computeYearBreakdown({
  invoiceHistory = [],
  teamMembers = [],
  commissionBasis = 'collected',
  commissionEnabled = true,
  selectedRep = 'all',
} = {}) {
  const pctByLower = new Map((Array.isArray(teamMembers) ? teamMembers : []).map(m => [m.name.toLowerCase(), m.commissionPct || 0]));
  const byYear = new Map();

  (Array.isArray(invoiceHistory) ? invoiceHistory : []).forEach(inv => {
    if (!inv) return;
    const spName = getInvoiceSalesPerson(inv);
    if (selectedRep === '__unassigned__' && spName) return;
    if (selectedRep !== 'all' && selectedRep !== '__unassigned__' && spName.toLowerCase() !== selectedRep) return;

    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ymd = parseInvoiceYmd(latest?.invoiceDate || inv.invoiceDate, inv.createdAt);
    const year = ymd ? ymd.slice(0, 4) : 'Unknown';
    if (!byYear.has(year)) {
      byYear.set(year, {
        year,
        confirmedOrders: 0,
        openQuotes: 0,
        confirmedBilled: 0,
        collectedRevenue: 0,
        earnedCommission: 0,
      });
    }
    const row = byYear.get(year);
    const confirmed = isConfirmedOrderInvoice(inv);
    const totalAmt = parseFloat(latest.totalAmount) || 0;
    const receivedAmt = parseFloat(latest.receivedAmount) || 0;
    const pct = commissionEnabled && spName ? (pctByLower.get(spName.toLowerCase()) || 0) : 0;
    const base = commissionBasis === 'billed' ? totalAmt : receivedAmt;
    const comm = confirmed ? Math.round(((base * pct) / 100) * 100) / 100 : 0;

    if (confirmed) {
      row.confirmedOrders++;
      row.confirmedBilled += totalAmt;
      row.collectedRevenue += receivedAmt;
      row.earnedCommission += comm;
    } else {
      row.openQuotes++;
    }
  });

  return Array.from(byYear.values())
    .map(r => ({ ...r, earnedCommission: Math.round(r.earnedCommission * 100) / 100 }))
    .sort((a, b) => {
      if (a.year === 'Unknown') return 1;
      if (b.year === 'Unknown') return -1;
      return b.year.localeCompare(a.year);
    });
}

function getInvNumVal(inv) {
  const m = String(inv?.invoiceNumber || '').match(/(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
}

/**
 * Compute per-salesperson confirmed revenue, collected revenue, open quotes, commissions, and invoice ledgers.
 */
export function computeSalespersonAnalytics({
  teamMembers = [],
  invoiceHistory = [],
  leads = [],
  commissionBasis = 'collected', // 'collected' | 'billed'
  commissionEnabled = true,
  dateFrom = '',
  dateTo = '',
} = {}) {
  const members = Array.isArray(teamMembers) && teamMembers.length > 0 ? teamMembers : DEFAULT_SALES_TEAM;
  const pctByLower = new Map(members.map(m => [m.name.toLowerCase(), m.commissionPct || 0]));
  const buckets = new Map();

  members.forEach(m => {
    buckets.set(m.name.toLowerCase(), {
      key: m.name.toLowerCase(),
      id: m.id,
      name: m.name,
      color: m.color,
      commissionPct: m.commissionPct || 0,
      active: m.active !== false,
      isUnassigned: false,
      confirmedOrders: 0,
      confirmedBilled: 0,
      collectedRevenue: 0,
      pendingDue: 0,
      openQuotes: 0,
      proformaTotal: 0,
      earnedCommission: 0,
      potentialCommission: 0,
      clientKeys: new Set(),
      assignedLeads: 0,
      invoices: [],
    });
  });

  const unassignedKey = '__unassigned__';
  buckets.set(unassignedKey, {
    key: unassignedKey,
    id: 'unassigned',
    name: 'Unassigned',
    color: '#94a3b8',
    commissionPct: 0,
    active: true,
    isUnassigned: true,
    confirmedOrders: 0,
    confirmedBilled: 0,
    collectedRevenue: 0,
    pendingDue: 0,
    openQuotes: 0,
    proformaTotal: 0,
    earnedCommission: 0,
    potentialCommission: 0,
    clientKeys: new Set(),
    assignedLeads: 0,
    invoices: [],
  });

  (Array.isArray(leads) ? leads : []).forEach(l => {
    const sp = String(l?.salesPerson || '').trim().toLowerCase();
    const bucket = (sp && buckets.get(sp)) || buckets.get(unassignedKey);
    bucket.assignedLeads++;
  });

  const sortedInvoices = [...(Array.isArray(invoiceHistory) ? invoiceHistory : [])].sort((a, b) => {
    const nd = getInvNumVal(b) - getInvNumVal(a);
    if (nd !== 0) return nd;
    return String(b?.createdAt || '').localeCompare(String(a?.createdAt || ''));
  });

  const totals = {
    confirmedOrders: 0,
    confirmedBilled: 0,
    collectedRevenue: 0,
    pendingDue: 0,
    openQuotes: 0,
    proformaTotal: 0,
    earnedCommission: 0,
    potentialCommission: 0,
    unassignedConfirmedCount: 0,
    unassignedTotalCount: 0,
  };

  sortedInvoices.forEach(inv => {
    if (!inv) return;
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const invYmd = parseInvoiceYmd(latest.invoiceDate || inv.invoiceDate, inv.createdAt);
    if ((dateFrom || dateTo) && !invYmd) return;
    if (dateFrom && invYmd && invYmd < dateFrom) return;
    if (dateTo && invYmd && invYmd > dateTo) return;

    const spName = getInvoiceSalesPerson(inv);
    const spLower = spName.toLowerCase();
    const bucket = (spLower && buckets.get(spLower)) || buckets.get(unassignedKey);
    const pct = commissionEnabled && spLower ? (pctByLower.get(spLower) || 0) : 0;

    const confirmed = isConfirmedOrderInvoice(inv);
    const totalAmt = parseFloat(latest.totalAmount) || 0;
    const receivedAmt = parseFloat(latest.receivedAmount) || 0;
    const dueAmt = confirmed ? Math.max(0, totalAmt - receivedAmt) : 0;

    const baseForCommission = commissionBasis === 'billed' ? totalAmt : receivedAmt;
    const commissionAmt = confirmed ? Math.round(((baseForCommission * pct) / 100) * 100) / 100 : 0;
    const pendingCommissionAmt = (confirmed && commissionBasis === 'collected')
      ? Math.round(((dueAmt * pct) / 100) * 100) / 100
      : 0;

    const rawContact = inv.customerContact || inv.contact || '';
    const phone = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
    const clientName = stripHtmlTags(latest.customerName || inv.customerName || '').trim();
    const clientKey = phone || clientName.toLowerCase() || inv.invoiceNumber;
    if (clientKey) bucket.clientKeys.add(clientKey);

    if (confirmed) {
      bucket.confirmedOrders++;
      bucket.confirmedBilled += totalAmt;
      bucket.collectedRevenue += receivedAmt;
      bucket.pendingDue += dueAmt;
      bucket.earnedCommission += commissionAmt;
      bucket.potentialCommission += pendingCommissionAmt;

      totals.confirmedOrders++;
      totals.confirmedBilled += totalAmt;
      totals.collectedRevenue += receivedAmt;
      totals.pendingDue += dueAmt;
      totals.earnedCommission += commissionAmt;
      totals.potentialCommission += pendingCommissionAmt;
      if (bucket.isUnassigned) totals.unassignedConfirmedCount++;
    } else {
      bucket.openQuotes++;
      bucket.proformaTotal += totalAmt;
      totals.openQuotes++;
      totals.proformaTotal += totalAmt;
    }

    if (bucket.isUnassigned) totals.unassignedTotalCount++;

    bucket.invoices.push({
      ...inv,
      latest,
      invYmd,
      confirmed,
      salesPerson: spName,
      totalAmt,
      receivedAmt,
      dueAmt,
      commissionPct: pct,
      commissionAmt,
      pendingCommissionAmt,
    });
  });

  const list = Array.from(buckets.values()).map(b => ({
    ...b,
    uniqueClients: b.clientKeys.size,
    avgOrderValue: b.confirmedOrders > 0 ? Math.round(b.confirmedBilled / b.confirmedOrders) : 0,
    earnedCommission: Math.round(b.earnedCommission * 100) / 100,
    potentialCommission: Math.round(b.potentialCommission * 100) / 100,
  }));

  totals.earnedCommission = Math.round(totals.earnedCommission * 100) / 100;
  totals.potentialCommission = Math.round(totals.potentialCommission * 100) / 100;

  return { memberStats: list, totals };
}
