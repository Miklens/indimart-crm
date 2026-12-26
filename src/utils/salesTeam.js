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
 * Parse a single or comma-separated salesPerson value (string or string[]) into
 * a deduplicated array of individual sales rep names.
 */
export function parseSalesPersons(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || '').split(',');
  const seen = new Set();
  const out = [];
  list.forEach(item => {
    const clean = String(item || '').trim();
    if (!clean || clean.toLowerCase() === 'unassigned') return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  });
  return out;
}

/**
 * Format an array or raw string of sales reps into a canonical comma-separated string
 * (e.g. "Pavan, Rahul") for storage in Firestore & Google Sheets.
 */
export function formatSalesPersons(raw) {
  return parseSalesPersons(raw).join(', ');
}

/**
 * Case-insensitive check for whether `targetName` is assigned inside `raw` (single or multi-rep).
 */
export function hasSalesPerson(raw, targetName) {
  const target = String(targetName || '').trim().toLowerCase();
  if (!target || target === 'unassigned') return parseSalesPersons(raw).length === 0;
  return parseSalesPersons(raw).some(n => n.toLowerCase() === target);
}

/**
 * Replace `oldName` with `newName` inside a single or multi-rep salesPerson string.
 */
export function replaceSalesPersonName(raw, oldName, newName) {
  const oldLower = String(oldName || '').trim().toLowerCase();
  const newClean = String(newName || '').trim();
  if (!oldLower || !newClean) return formatSalesPersons(raw);
  const replaced = parseSalesPersons(raw).map(n => (n.toLowerCase() === oldLower ? newClean : n));
  return formatSalesPersons(replaced);
}

/**
 * Build full list of selectable/tracked salespeople combining configured team + any legacy names found in CRM data.
 */
export function getSalesTeamMembers(companySettings = {}, invoices = [], leads = [], customers = []) {
  const configured = normalizeSalesTeam(companySettings?.salesTeam);
  const byLower = new Map(configured.map(m => [m.name.toLowerCase(), m]));

  const addLegacyIfMissing = (rawValue) => {
    parseSalesPersons(rawValue).forEach(clean => {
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
    });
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
  const first = parseSalesPersons(name)[0] || '';
  const clean = first.toLowerCase();
  if (!clean) return '#94a3b8';
  const found = (Array.isArray(teamMembers) ? teamMembers : []).find(m => m.name.toLowerCase() === clean);
  return found?.color || '#38bdf8';
}

export function getSalesPersonEntries(raw, teamMembers = []) {
  return parseSalesPersons(raw).map(name => ({
    name,
    color: getSalesPersonColor(name, teamMembers),
  }));
}

export function getInvoiceSalesPerson(inv) {
  if (!inv) return '';
  const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
  return formatSalesPersons(latest?.salesPerson ?? inv.salesPerson ?? '');
}

export function getInvoiceSalesPersons(inv) {
  return parseSalesPersons(getInvoiceSalesPerson(inv));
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
  const selectedRepKey = String(selectedRep || 'all').trim();
  const selectedRepLower = selectedRepKey.toLowerCase();
  const isSpecificRep = selectedRepLower !== 'all' && selectedRepKey !== '__unassigned__';
  const byYear = new Map();

  (Array.isArray(invoiceHistory) ? invoiceHistory : []).forEach(inv => {
    if (!inv) return;
    const reps = getInvoiceSalesPersons(inv);
    if (selectedRepKey === '__unassigned__' && reps.length > 0) return;
    if (isSpecificRep && !reps.some(r => r.toLowerCase() === selectedRepLower)) return;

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
    const base = commissionBasis === 'billed' ? totalAmt : receivedAmt;

    const shareCount = reps.length > 0 ? reps.length : 1;
    const activeRepsForRow = isSpecificRep
      ? reps.filter(r => r.toLowerCase() === selectedRepLower)
      : reps;

    if (confirmed) {
      if (isSpecificRep) {
        const factor = activeRepsForRow.length / shareCount;
        row.confirmedOrders += factor;
        row.confirmedBilled += totalAmt * factor;
        row.collectedRevenue += receivedAmt * factor;
        activeRepsForRow.forEach(repName => {
          const pct = commissionEnabled ? (pctByLower.get(repName.toLowerCase()) || 0) : 0;
          row.earnedCommission += Math.round((((base / shareCount) * pct) / 100) * 100) / 100;
        });
      } else {
        row.confirmedOrders++;
        row.confirmedBilled += totalAmt;
        row.collectedRevenue += receivedAmt;
        reps.forEach(repName => {
          const pct = commissionEnabled ? (pctByLower.get(repName.toLowerCase()) || 0) : 0;
          row.earnedCommission += Math.round((((base / shareCount) * pct) / 100) * 100) / 100;
        });
      }
    } else {
      row.openQuotes += isSpecificRep ? (activeRepsForRow.length / shareCount) : 1;
    }
  });

  return Array.from(byYear.values())
    .map(r => ({
      ...r,
      confirmedOrders: Math.round(r.confirmedOrders * 10) / 10,
      openQuotes: Math.round(r.openQuotes * 10) / 10,
      confirmedBilled: Math.round(r.confirmedBilled * 100) / 100,
      collectedRevenue: Math.round(r.collectedRevenue * 100) / 100,
      earnedCommission: Math.round(r.earnedCommission * 100) / 100,
    }))
    .sort((a, b) => {
      if (a.year === 'Unknown') return 1;
      if (b.year === 'Unknown') return -1;
      return b.year.localeCompare(a.year);
    });
}

const SHORT_MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatYmLabel(ym) {
  if (!ym || ym === 'Unknown') return 'Undated';
  const [y, m] = ym.split('-');
  const idx = parseInt(m, 10) - 1;
  if (idx >= 0 && idx < 12 && y) return `${SHORT_MONTH_NAMES[idx]} ${y}`;
  return ym;
}

/**
 * Compute month-by-month sales totals AND per-salesperson attribution ("which month how much sales, who sold how much").
 * Multi-rep invoices are split equally (1/N) across assigned reps while month totals count each invoice once.
 */
export function computeMonthlyBreakdown({
  invoiceHistory = [],
  teamMembers = [],
  commissionBasis = 'collected',
  commissionEnabled = true,
  selectedRep = 'all',
  yearFilter = 'all',
} = {}) {
  const members = Array.isArray(teamMembers) && teamMembers.length > 0 ? teamMembers : DEFAULT_SALES_TEAM;
  const memberByLower = new Map(members.map(m => [m.name.toLowerCase(), m]));
  const selectedRepKey = String(selectedRep || 'all').trim();
  const selectedRepLower = selectedRepKey.toLowerCase();
  const isSpecificRep = selectedRepLower !== 'all' && selectedRepKey !== '__unassigned__';
  const yearTarget = yearFilter && yearFilter !== 'all' ? String(yearFilter).trim() : 'all';

  const byMonth = new Map();
  const repTotalsMap = new Map();

  const ensureRepSummary = (repKey, name, color, isUnassigned = false) => {
    if (!repTotalsMap.has(repKey)) {
      repTotalsMap.set(repKey, {
        key: repKey,
        name,
        color,
        isUnassigned,
        confirmedOrders: 0,
        openQuotes: 0,
        confirmedBilled: 0,
        collectedRevenue: 0,
        earnedCommission: 0,
      });
    }
    return repTotalsMap.get(repKey);
  };

  (Array.isArray(invoiceHistory) ? invoiceHistory : []).forEach(inv => {
    if (!inv) return;
    const reps = getInvoiceSalesPersons(inv);
    if (selectedRepKey === '__unassigned__' && reps.length > 0) return;
    if (isSpecificRep && !reps.some(r => r.toLowerCase() === selectedRepLower)) return;

    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ymd = parseInvoiceYmd(latest?.invoiceDate || inv.invoiceDate, inv.createdAt);
    const ym = ymd && /^\d{4}-\d{2}/.test(ymd) ? ymd.slice(0, 7) : 'Unknown';
    const year = ym !== 'Unknown' ? ym.slice(0, 4) : 'Unknown';
    if (yearTarget !== 'all' && year !== yearTarget) return;

    if (!byMonth.has(ym)) {
      byMonth.set(ym, {
        ym,
        label: formatYmLabel(ym),
        year,
        month: ym !== 'Unknown' ? ym.slice(5, 7) : '',
        confirmedOrders: 0,
        openQuotes: 0,
        confirmedBilled: 0,
        collectedRevenue: 0,
        pendingDue: 0,
        proformaTotal: 0,
        earnedCommission: 0,
        repBuckets: new Map(),
      });
    }

    const row = byMonth.get(ym);
    const confirmed = isConfirmedOrderInvoice(inv);
    const totalAmt = parseFloat(latest?.totalAmount) || 0;
    const receivedAmt = parseFloat(latest?.receivedAmount) || 0;
    const dueAmt = confirmed ? Math.max(0, totalAmt - receivedAmt) : 0;
    const base = commissionBasis === 'billed' ? totalAmt : receivedAmt;

    const addRepSlice = (repKey, repName, color, isUnassigned, shareFactor, pct) => {
      if (!row.repBuckets.has(repKey)) {
        row.repBuckets.set(repKey, {
          key: repKey,
          name: repName,
          color,
          isUnassigned,
          confirmedOrders: 0,
          openQuotes: 0,
          confirmedBilled: 0,
          collectedRevenue: 0,
          pendingDue: 0,
          proformaTotal: 0,
          earnedCommission: 0,
        });
      }
      const rb = row.repBuckets.get(repKey);
      const summary = ensureRepSummary(repKey, repName, color, isUnassigned);
      if (confirmed) {
        const billedShare = totalAmt * shareFactor;
        const collectedShare = receivedAmt * shareFactor;
        const dueShare = dueAmt * shareFactor;
        const commShare = commissionEnabled && !isUnassigned
          ? Math.round((((base * shareFactor) * (pct || 0)) / 100) * 100) / 100
          : 0;

        rb.confirmedOrders += shareFactor;
        rb.confirmedBilled += billedShare;
        rb.collectedRevenue += collectedShare;
        rb.pendingDue += dueShare;
        rb.earnedCommission += commShare;

        summary.confirmedOrders += shareFactor;
        summary.confirmedBilled += billedShare;
        summary.collectedRevenue += collectedShare;
        summary.earnedCommission += commShare;
      } else {
        const quoteShare = totalAmt * shareFactor;
        rb.openQuotes += shareFactor;
        rb.proformaTotal += quoteShare;
        summary.openQuotes += shareFactor;
      }
    };

    if (reps.length === 0) {
      addRepSlice('__unassigned__', 'Unassigned', '#94a3b8', true, 1, 0);
      if (confirmed) {
        row.confirmedOrders += 1;
        row.confirmedBilled += totalAmt;
        row.collectedRevenue += receivedAmt;
        row.pendingDue += dueAmt;
      } else {
        row.openQuotes += 1;
        row.proformaTotal += totalAmt;
      }
      return;
    }

    const shareCount = reps.length;
    const shareFactor = 1 / shareCount;
    const activeRepsForRow = isSpecificRep
      ? reps.filter(r => r.toLowerCase() === selectedRepLower)
      : reps;

    activeRepsForRow.forEach((repName, idx) => {
      const lower = repName.toLowerCase();
      const member = memberByLower.get(lower);
      const color = member?.color || SALES_TEAM_COLORS[idx % SALES_TEAM_COLORS.length];
      const pct = member?.commissionPct || 0;
      addRepSlice(lower, member?.name || repName, color, false, shareFactor, pct);
      if (confirmed && commissionEnabled) {
        row.earnedCommission += Math.round((((base * shareFactor) * pct) / 100) * 100) / 100;
      }
    });

    const rowFactor = isSpecificRep ? activeRepsForRow.length * shareFactor : 1;
    if (confirmed) {
      row.confirmedOrders += rowFactor;
      row.confirmedBilled += totalAmt * rowFactor;
      row.collectedRevenue += receivedAmt * rowFactor;
      row.pendingDue += dueAmt * rowFactor;
    } else {
      row.openQuotes += rowFactor;
      row.proformaTotal += totalAmt * rowFactor;
    }
  });

  const round2 = v => Math.round((v || 0) * 100) / 100;
  const round1 = v => Math.round((v || 0) * 10) / 10;

  const totals = {
    confirmedOrders: 0,
    openQuotes: 0,
    confirmedBilled: 0,
    collectedRevenue: 0,
    pendingDue: 0,
    proformaTotal: 0,
    earnedCommission: 0,
  };

  const months = Array.from(byMonth.values())
    .sort((a, b) => {
      if (a.ym === 'Unknown') return 1;
      if (b.ym === 'Unknown') return -1;
      return b.ym.localeCompare(a.ym);
    })
    .map(m => {
      const byRep = Array.from(m.repBuckets.values())
        .map(r => ({
          ...r,
          confirmedOrders: round1(r.confirmedOrders),
          openQuotes: round1(r.openQuotes),
          confirmedBilled: round2(r.confirmedBilled),
          collectedRevenue: round2(r.collectedRevenue),
          pendingDue: round2(r.pendingDue),
          proformaTotal: round2(r.proformaTotal),
          earnedCommission: round2(r.earnedCommission),
        }))
        .sort((a, b) => {
          if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
          return (b.confirmedBilled - a.confirmedBilled) || (b.collectedRevenue - a.collectedRevenue) || (b.openQuotes - a.openQuotes);
        });

      const out = {
        ym: m.ym,
        label: m.label,
        year: m.year,
        month: m.month,
        confirmedOrders: round1(m.confirmedOrders),
        openQuotes: round1(m.openQuotes),
        confirmedBilled: round2(m.confirmedBilled),
        collectedRevenue: round2(m.collectedRevenue),
        pendingDue: round2(m.pendingDue),
        proformaTotal: round2(m.proformaTotal),
        earnedCommission: round2(m.earnedCommission),
        byRep,
      };
      totals.confirmedOrders += out.confirmedOrders;
      totals.openQuotes += out.openQuotes;
      totals.confirmedBilled += out.confirmedBilled;
      totals.collectedRevenue += out.collectedRevenue;
      totals.pendingDue += out.pendingDue;
      totals.proformaTotal += out.proformaTotal;
      totals.earnedCommission += out.earnedCommission;
      return out;
    });

  totals.confirmedOrders = round1(totals.confirmedOrders);
  totals.openQuotes = round1(totals.openQuotes);
  totals.confirmedBilled = round2(totals.confirmedBilled);
  totals.collectedRevenue = round2(totals.collectedRevenue);
  totals.pendingDue = round2(totals.pendingDue);
  totals.proformaTotal = round2(totals.proformaTotal);
  totals.earnedCommission = round2(totals.earnedCommission);

  const activeReps = Array.from(repTotalsMap.values())
    .map(r => ({
      ...r,
      confirmedOrders: round1(r.confirmedOrders),
      openQuotes: round1(r.openQuotes),
      confirmedBilled: round2(r.confirmedBilled),
      collectedRevenue: round2(r.collectedRevenue),
      earnedCommission: round2(r.earnedCommission),
    }))
    .sort((a, b) => {
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      return (b.confirmedBilled - a.confirmedBilled) || (b.collectedRevenue - a.collectedRevenue);
    });

  return { months, activeReps, totals };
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
    const reps = parseSalesPersons(l?.salesPerson);
    if (reps.length === 0) {
      buckets.get(unassignedKey).assignedLeads++;
      return;
    }
    reps.forEach(repName => {
      const bucket = buckets.get(repName.toLowerCase()) || buckets.get(unassignedKey);
      bucket.assignedLeads++;
    });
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

    const reps = getInvoiceSalesPersons(inv);
    const spName = reps.join(', ');
    const confirmed = isConfirmedOrderInvoice(inv);
    const totalAmt = parseFloat(latest.totalAmount) || 0;
    const receivedAmt = parseFloat(latest.receivedAmount) || 0;
    const dueAmt = confirmed ? Math.max(0, totalAmt - receivedAmt) : 0;
    const baseForCommission = commissionBasis === 'billed' ? totalAmt : receivedAmt;

    const rawContact = inv.customerContact || inv.contact || '';
    const phone = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
    const clientName = stripHtmlTags(latest.customerName || inv.customerName || '').trim();
    const clientKey = phone || clientName.toLowerCase() || inv.invoiceNumber;

    if (reps.length === 0) {
      const bucket = buckets.get(unassignedKey);
      if (clientKey) bucket.clientKeys.add(clientKey);
      if (confirmed) {
        bucket.confirmedOrders++;
        bucket.confirmedBilled += totalAmt;
        bucket.collectedRevenue += receivedAmt;
        bucket.pendingDue += dueAmt;

        totals.confirmedOrders++;
        totals.confirmedBilled += totalAmt;
        totals.collectedRevenue += receivedAmt;
        totals.pendingDue += dueAmt;
        totals.unassignedConfirmedCount++;
      } else {
        bucket.openQuotes++;
        bucket.proformaTotal += totalAmt;
        totals.openQuotes++;
        totals.proformaTotal += totalAmt;
      }
      totals.unassignedTotalCount++;

      bucket.invoices.push({
        ...inv,
        latest,
        invYmd,
        confirmed,
        salesPerson: '',
        salesPersons: [],
        shareRatio: 1,
        sharePct: 100,
        coReps: [],
        fullTotalAmt: totalAmt,
        fullReceivedAmt: receivedAmt,
        totalAmt,
        receivedAmt,
        dueAmt,
        commissionPct: 0,
        commissionAmt: 0,
        pendingCommissionAmt: 0,
      });
      return;
    }

    const shareCount = reps.length;
    const shareRatio = 1 / shareCount;
    const sharePct = Math.round(shareRatio * 1000) / 10;
    const splitTotalAmt = totalAmt * shareRatio;
    const splitReceivedAmt = receivedAmt * shareRatio;
    const splitDueAmt = dueAmt * shareRatio;
    const splitBase = baseForCommission * shareRatio;

    if (confirmed) {
      totals.confirmedOrders++;
      totals.confirmedBilled += totalAmt;
      totals.collectedRevenue += receivedAmt;
      totals.pendingDue += dueAmt;
    } else {
      totals.openQuotes++;
      totals.proformaTotal += totalAmt;
    }

    reps.forEach(repName => {
      const repLower = repName.toLowerCase();
      const bucket = buckets.get(repLower) || buckets.get(unassignedKey);
      const pct = commissionEnabled ? (pctByLower.get(repLower) || 0) : 0;
      const commissionAmt = confirmed ? Math.round(((splitBase * pct) / 100) * 100) / 100 : 0;
      const pendingCommissionAmt = (confirmed && commissionBasis === 'collected')
        ? Math.round(((splitDueAmt * pct) / 100) * 100) / 100
        : 0;
      const coReps = reps.filter(r => r.toLowerCase() !== repLower);

      if (clientKey) bucket.clientKeys.add(clientKey);
      if (confirmed) {
        bucket.confirmedOrders += shareRatio;
        bucket.confirmedBilled += splitTotalAmt;
        bucket.collectedRevenue += splitReceivedAmt;
        bucket.pendingDue += splitDueAmt;
        bucket.earnedCommission += commissionAmt;
        bucket.potentialCommission += pendingCommissionAmt;
        totals.earnedCommission += commissionAmt;
        totals.potentialCommission += pendingCommissionAmt;
      } else {
        bucket.openQuotes += shareRatio;
        bucket.proformaTotal += splitTotalAmt;
      }

      bucket.invoices.push({
        ...inv,
        latest,
        invYmd,
        confirmed,
        salesPerson: spName,
        salesPersons: reps,
        shareRatio,
        sharePct,
        coReps,
        fullTotalAmt: totalAmt,
        fullReceivedAmt: receivedAmt,
        totalAmt: Math.round(splitTotalAmt * 100) / 100,
        receivedAmt: Math.round(splitReceivedAmt * 100) / 100,
        dueAmt: Math.round(splitDueAmt * 100) / 100,
        commissionPct: pct,
        commissionAmt,
        pendingCommissionAmt,
      });
    });
  });

  const list = Array.from(buckets.values()).map(b => {
    const roundedOrders = Math.round(b.confirmedOrders * 10) / 10;
    const roundedBilled = Math.round(b.confirmedBilled * 100) / 100;
    return {
      ...b,
      confirmedOrders: roundedOrders,
      openQuotes: Math.round(b.openQuotes * 10) / 10,
      confirmedBilled: roundedBilled,
      collectedRevenue: Math.round(b.collectedRevenue * 100) / 100,
      pendingDue: Math.round(b.pendingDue * 100) / 100,
      proformaTotal: Math.round(b.proformaTotal * 100) / 100,
      uniqueClients: b.clientKeys.size,
      avgOrderValue: roundedOrders > 0 ? Math.round(roundedBilled / roundedOrders) : 0,
      earnedCommission: Math.round(b.earnedCommission * 100) / 100,
      potentialCommission: Math.round(b.potentialCommission * 100) / 100,
    };
  });

  totals.earnedCommission = Math.round(totals.earnedCommission * 100) / 100;
  totals.potentialCommission = Math.round(totals.potentialCommission * 100) / 100;

  return { memberStats: list, totals };
}
