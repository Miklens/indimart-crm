import {
  DATA_CONFIG,
  normalizeDisplayDate,
  isConfirmedOrderInvoice,
  getLocalYmd,
  getEffectiveLeadDeliveryStatus,
  normalizeDeliveryStatus,
  normalizeContact,
  isValidContactPhone,
  stripHtmlTags,
} from './dataConfig';
import { sanitizeSpreadsheetCell } from './security';
import { getSalesTeamMembers, getInvoiceSalesPerson, getInvoiceSalesPersons, computeSalespersonAnalytics } from './salesTeam';
import { computeProductDemandAnalytics } from './productDemand';

const INDIAN_STATES = [
  'andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat',
  'haryana', 'himachal pradesh', 'jharkhand', 'karnataka', 'kerala', 'madhya pradesh',
  'maharashtra', 'manipur', 'meghalaya', 'mizoram', 'nagaland', 'odisha', 'punjab',
  'rajasthan', 'sikkim', 'tamil nadu', 'telangana', 'tripura', 'uttar pradesh',
  'uttarakhand', 'west bengal', 'delhi'
];

export async function shareOrDownloadBlobFile(blob, filename, title = filename, text = '') {
  try {
    if (typeof navigator !== 'undefined' && typeof File !== 'undefined' && navigator.canShare) {
      const mime = blob.type || (filename.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
      const file = new File([blob], filename, { type: mime });
      const payload = text ? { title, text, files: [file] } : { title, files: [file] };
      if (navigator.canShare(payload)) {
        await navigator.share(payload);
        return { shared: true };
      }
      if (text && navigator.canShare({ title, files: [file] })) {
        await navigator.share({ title, files: [file] });
        return { shared: true };
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') return { shared: false, cancelled: true };
    if (err?.name === 'NotAllowedError') return { shared: false, blocked: true };
  }
  downloadBlobFile(blob, filename);
  return { shared: false };
}

export function downloadBlobFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 10000);
}

export async function exportElementToPdf(element, {
  filename = `IndiaMART_Export_${getLocalYmd()}.pdf`,
  backgroundColor,
  orientation = 'landscape',
  margin = [8, 8, 8, 8],
  html2canvasOptions = {},
  returnBlob = false,
} = {}) {
  if (!element) {
    throw new Error('Nothing to export.');
  }
  const html2pdf = (await import('html2pdf.js')).default;
  const activeTheme = document.documentElement.getAttribute('data-theme') || 'dark';
  const resolvedBg = backgroundColor || (activeTheme === 'light' ? '#f8fafc' : '#070d18');
  const worker = html2pdf().set({
    margin,
    filename,
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2, useCORS: true, scrollX: 0, scrollY: 0, backgroundColor: resolvedBg, ...html2canvasOptions },
    jsPDF: { unit: 'mm', format: 'a4', orientation, compress: true },
    pagebreak: { mode: ['avoid-all', 'css'] },
  }).from(element);
  if (returnBlob) {
    return worker.outputPdf('blob');
  }
  await worker.save();
}

function cleanCityName(rawCity, rawState) {
  if (!rawCity) return 'Other';
  let city = String(rawCity).trim();
  if (city.includes(',')) {
    const parts = city.split(',').map(p => p.trim());
    const cleanParts = parts.filter(p => {
      const lower = p.toLowerCase();
      return lower !== 'india' && !/^\d{6}$/.test(lower) && !lower.startsWith('india -') && !/^\d+$/.test(lower);
    });
    if (cleanParts.length > 0) {
      const stateLower = (rawState || '').toLowerCase();
      const lastPart = cleanParts[cleanParts.length - 1];
      const lastPartLower = lastPart.toLowerCase();
      if (INDIAN_STATES.includes(lastPartLower) || lastPartLower === stateLower) {
        city = cleanParts[cleanParts.length - 2] || lastPart;
      } else {
        city = lastPart;
      }
    }
  }
  if (INDIAN_STATES.includes(city.toLowerCase())) return 'Other';
  return city.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

function parseSortableDateMs(raw, fallbackTs = 0) {
  if (raw) {
    const s = String(raw).trim();
    if (/^\d{2}[-/]\d{2}[-/]\d{4}$/.test(s)) {
      const [d, m, y] = s.split(/[-/]/);
      const t = new Date(`${y}-${m}-${d}T12:00:00`).getTime();
      if (Number.isFinite(t)) return t;
    }
    const parsed = new Date(s).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  const ts = Number(fallbackTs) || 0;
  return Number.isFinite(ts) ? ts : 0;
}

function getInvNum(inv) {
  const m = String(inv?.invoiceNumber || '').match(/(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
}

function getLeadNum(id) {
  const m = String(id || '').match(/\d+/);
  return m ? parseInt(m[0], 10) : 0;
}

function extractMonthKey(raw) {
  const dateStr = String(raw || '').trim();
  if (/^\d{4}-\d{2}/.test(dateStr)) return dateStr.substring(0, 7);
  if (/^\d{2}-\d{2}-\d{4}/.test(dateStr)) {
    const parts = dateStr.split('-');
    return `${parts[2]}-${parts[1]}`;
  }
  if (/^\d{2}\/\d{2}\/\d{4}/.test(dateStr)) {
    const parts = dateStr.split('/');
    return `${parts[2]}-${parts[1]}`;
  }
  return '';
}

function styleTableHeader(row, argbFill = 'FF10B981') {
  row.height = 28;
  row.eachCell(cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argbFill } };
    cell.font = { color: { argb: 'FFFFFFFF' }, bold: true, size: 11 };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });
}

function styleTotalsRow(row, currencyCols = []) {
  row.height = 24;
  row.eachCell((cell, colNumber) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    cell.font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF64748B' } },
      bottom: { style: 'double', color: { argb: 'FF0F172A' } },
    };
    if (currencyCols.includes(colNumber)) {
      cell.numFmt = '"₹"#,##0';
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
  });
}

export async function exportExecutiveExcel({
  leads = [],
  invoiceHistory = [],
  products = [],
  companySettings = {},
  reportTitle = 'IndiaMART CRM — Executive Report',
  filename = `IndiaMART_Executive_Report_${getLocalYmd()}.xlsx`,
}) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const safeLeads = Array.isArray(leads) ? leads : [];
  const safeInvoices = Array.isArray(invoiceHistory) ? invoiceHistory : [];
  const safeProducts = Array.isArray(products) ? products : [];

  // Exact sorted order matching Leads.jsx UI (Date desc -> Timestamp desc -> IM-num desc)
  const sortedLeads = [...safeLeads].sort((a, b) => {
    const dateDiff = parseSortableDateMs(b?.date) - parseSortableDateMs(a?.date);
    if (dateDiff !== 0) return dateDiff;
    const tsDiff = (Number(b?.timestamp) || 0) - (Number(a?.timestamp) || 0);
    if (tsDiff !== 0) return tsDiff;
    return getLeadNum(b?.id) - getLeadNum(a?.id);
  });

  // Exact sorted order matching Invoices.jsx UI (Invoice number desc -> createdAt desc)
  const sortedInvoices = [...safeInvoices].sort((a, b) => {
    const nd = getInvNum(b) - getInvNum(a);
    if (nd !== 0) return nd;
    const latestA = a?.versions?.length ? a.versions[a.versions.length - 1] : a;
    const latestB = b?.versions?.length ? b.versions[b.versions.length - 1] : b;
    return parseSortableDateMs(latestB?.invoiceDate, b?.createdAt) - parseSortableDateMs(latestA?.invoiceDate, a?.createdAt);
  });

  // ── Shared exact UI metrics (100% parity with Dashboard.jsx) ──────────────
  const paidInvoices = sortedInvoices.filter(inv => isConfirmedOrderInvoice(inv));
  const proformaInvoices = sortedInvoices.filter(inv => !isConfirmedOrderInvoice(inv));

  const confirmedRevenue = paidInvoices.reduce((s, inv) => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return s + (parseFloat(v.totalAmount) || 0);
  }, 0);
  const totalReceived = paidInvoices.reduce((s, inv) => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return s + (parseFloat(v.receivedAmount) || 0);
  }, 0);
  const pendingPaymentTotal = paidInvoices.reduce((s, inv) => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const tot = parseFloat(v.totalAmount) || 0;
    const rec = parseFloat(v.receivedAmount) || 0;
    return s + Math.max(0, tot - rec);
  }, 0);
  const proformaTotal = proformaInvoices.reduce((s, inv) => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return s + (parseFloat(v.totalAmount) || 0);
  }, 0);

  const billedLeadIds = new Set(
    paidInvoices
      .map(inv => {
        const lead = DATA_CONFIG.getLeadForInvoice(inv, safeLeads);
        return lead ? lead.id : null;
      })
      .filter(Boolean)
  );
  const lostLabels = DATA_CONFIG.getLostStatusLabels();
  const wonLabels = DATA_CONFIG.getWonStatusLabels();
  const closedSet = new Set([...wonLabels, ...lostLabels]);

  const validLeads = safeLeads.filter(l => !lostLabels.includes(l.status)).length;
  const conversionRate = validLeads ? ((billedLeadIds.size / validLeads) * 100).toFixed(0) : '0';
  const contacted = safeLeads.filter(l => DATA_CONFIG.getContactedStatusLabels().includes(l.status));
  const contactRate = safeLeads.length ? ((contacted.length / safeLeads.length) * 100).toFixed(0) : '0';
  const projectedRevenue = safeLeads
    .filter(l => !billedLeadIds.has(l.id) && !closedSet.has(l.status))
    .reduce((sum, l) => sum + (parseFloat(l.orderValue) || 0), 0);

  const invoicesByLeadId = {};
  let dispatchedInvoices = 0;
  let deliveredInvoices = 0;
  const deliveredCustomerKeys = new Set();

  sortedInvoices.forEach(inv => {
    const matched = DATA_CONFIG.getLeadForInvoice(inv, safeLeads);
    if (matched?.id) {
      if (!invoicesByLeadId[matched.id]) invoicesByLeadId[matched.id] = [];
      invoicesByLeadId[matched.id].push(inv);
    }
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ds = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
    if (ds === 'Material Dispatched') dispatchedInvoices++;
    if (ds === 'Material Reached') {
      deliveredInvoices++;
      const key = matched?.id || normalizeContact(inv.customerContact) || (inv.customerName || '').trim().toLowerCase() || inv.invoiceNumber;
      if (key) deliveredCustomerKeys.add(key);
    }
  });

  let unbilledDispatched = 0;
  let unbilledDelivered = 0;
  safeLeads.forEach(l => {
    if (invoicesByLeadId[l.id]?.length) return;
    const ds = getEffectiveLeadDeliveryStatus(l, []);
    if (ds === 'Material Dispatched') unbilledDispatched++;
    if (ds === 'Material Reached') {
      unbilledDelivered++;
      deliveredCustomerKeys.add(l.id);
    }
  });

  const inTransitCount = dispatchedInvoices + unbilledDispatched;
  const deliveredCount = deliveredInvoices + unbilledDelivered;
  const deliveredCustomersCount = deliveredCustomerKeys.size;

  const monthlyCost = typeof companySettings?.monthlyCost === 'number' ? companySettings.monthlyCost : 50000;

  // ── 1. Dashboard Sheet (Exact UI Match) ──────────────────────────────────
  const ds = wb.addWorksheet('Dashboard');
  ds.getColumn(1).width = 34;
  ds.getColumn(2).width = 22;
  ds.getColumn(3).width = 28;
  ds.getColumn(4).width = 14;
  ds.getColumn(5).width = 14;

  const dsCenter = { horizontal: 'center', vertical: 'middle', wrapText: true };
  const dsLeft = { horizontal: 'left', vertical: 'middle', wrapText: true };
  const dsRight = { horizontal: 'right', vertical: 'middle', wrapText: true };
  const dsThin = { style: 'thin', color: { argb: 'FFCBD5E1' } };
  const dsBord = { top: dsThin, left: dsThin, bottom: dsThin, right: dsThin };
  const greenFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF10B981' } };
  const blueFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3B82F6' } };
  const purpleFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8B5CF6' } };
  const amberFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF59E0B' } };
  const indigoFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF6366F1' } };
  const darkFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  const whiteBold = { color: { argb: 'FFFFFFFF' }, bold: true, size: 11 };

  const dsSection = (label, fill) => {
    const r = ds.addRow([label, '', '', '', '']);
    ds.mergeCells(r.number, 1, r.number, 5);
    r.getCell(1).fill = fill;
    r.getCell(1).font = whiteBold;
    r.getCell(1).alignment = dsCenter;
    r.getCell(1).border = dsBord;
    r.height = 24;
  };
  const dsColHead = (c1, c2, c3, c4 = '') => {
    const has4 = Boolean(c4);
    const r = ds.addRow([c1, c2, c3, c4, '']);
    if (!has4) {
      ds.mergeCells(r.number, 3, r.number, 5);
    } else {
      ds.mergeCells(r.number, 4, r.number, 5);
    }
    const cols = has4 ? [1, 2, 3, 4] : [1, 2, 3];
    cols.forEach(col => {
      r.getCell(col).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      r.getCell(col).fill = darkFill;
      r.getCell(col).alignment = dsCenter;
      r.getCell(col).border = dsBord;
    });
    r.height = 22;
  };
  const dsDataRow = (c1, c2, c3, extraFn, c4 = null) => {
    const has4 = c4 !== null;
    const r = ds.addRow([c1, c2, c3, has4 ? c4 : '', '']);
    if (!has4) {
      ds.mergeCells(r.number, 3, r.number, 5);
    } else {
      ds.mergeCells(r.number, 4, r.number, 5);
    }
    r.getCell(1).alignment = dsLeft;
    r.getCell(2).alignment = dsRight;
    r.getCell(3).alignment = has4 ? dsRight : dsCenter;
    if (has4) r.getCell(4).alignment = dsCenter;
    r.eachCell(c => { c.border = dsBord; });
    if (extraFn) extraFn(r);
    return r;
  };

  const dateLabel = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const titleR = ds.addRow([`${reportTitle}  |  ${dateLabel}`, '', '', '', '']);
  ds.mergeCells(titleR.number, 1, titleR.number, 5);
  titleR.getCell(1).font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleR.getCell(1).fill = darkFill;
  titleR.getCell(1).alignment = dsCenter;
  titleR.height = 30;

  dsSection('KEY PERFORMANCE INDICATORS (MATCHING APP DASHBOARD)', greenFill);
  dsColHead('KPI', 'Value', 'Details / Breakdown');
  [
    ['Actual Billed Sales', confirmedRevenue, `From ${paidInvoices.length} Confirmed Order${paidInvoices.length !== 1 ? 's' : ''}`, true],
    ['Payment Collected', totalReceived, 'Received on Confirmed Orders', true],
    ['Outstanding Balance', Math.max(0, pendingPaymentTotal), `Billed ₹${confirmedRevenue.toLocaleString('en-IN')} - Collected ₹${totalReceived.toLocaleString('en-IN')}`, true],
    ['Open Proforma Quotes', proformaTotal, `${proformaInvoices.length} Unpaid Quote${proformaInvoices.length !== 1 ? 's' : ''}`, true],
    ['Projected Pipeline', projectedRevenue, 'Open Unbilled Enquiries', true],
    ['Pipeline Leads', safeLeads.length, `${contactRate}% Contacted (${contacted.length})`, false],
    ['Conversion Success', `${conversionRate}%`, `${billedLeadIds.size} Billed / ${validLeads} Valid`, false],
    ['In-Transit / Delivered', `${inTransitCount} / ${deliveredCount}`, `${deliveredCustomersCount} Customers Delivered`, false],
  ].forEach(([kpi, val, note, isCurrency]) => {
    dsDataRow(kpi, val, note, r => {
      r.getCell(1).font = { bold: true };
      r.getCell(2).font = { bold: true, size: 12, color: { argb: 'FF059669' } };
      r.getCell(2).alignment = isCurrency ? dsRight : dsCenter;
      r.getCell(3).font = { size: 10, color: { argb: 'FF475569' } };
      if (isCurrency) r.getCell(2).numFmt = '"₹"#,##0';
    });
  });
  ds.addRow([]);

  // Marketing ROI section (matching App Dashboard)
  const netReturn = confirmedRevenue - monthlyCost;
  const roiPct = monthlyCost > 0 ? ((confirmedRevenue / monthlyCost) * 100).toFixed(0) : '0';
  const costPerLead = safeLeads.length && monthlyCost ? Math.round(monthlyCost / safeLeads.length) : 0;
  const costPerOrder = billedLeadIds.size && monthlyCost ? Math.round(monthlyCost / billedLeadIds.size) : 0;
  dsSection('MARKETING ROI & ACQUISITION ECONOMICS', indigoFill);
  dsColHead('Metric', 'Value', 'Notes');
  [
    ['Monthly Ad / Subscription Spend', monthlyCost, 'Configured IndiaMART monthly cost', true],
    ['Net Return', netReturn, `${roiPct}% ROI`, true],
    ['Cost Per Lead', costPerLead, `${safeLeads.length} total captured`, true],
    ['Cost Per Paid Order', costPerOrder, `${billedLeadIds.size} billed conversions`, true],
  ].forEach(([metric, val, note, isCurrency]) => {
    dsDataRow(metric, val, note, r => {
      r.getCell(1).font = { bold: true };
      r.getCell(2).font = { bold: true, color: { argb: netReturn < 0 && metric === 'Net Return' ? 'FFDC2626' : 'FF0F172A' } };
      r.getCell(3).font = { size: 10, color: { argb: 'FF475569' } };
      if (isCurrency) r.getCell(2).numFmt = '"₹"#,##0';
    });
  });
  ds.addRow([]);

  // Lead Status Distribution (exact l.status grouping matching Dashboard Donut)
  dsSection('LEAD STATUS DISTRIBUTION', blueFill);
  dsColHead('Lead Status', 'Count', '% of Pipeline');
  const rawStatusCounts = {};
  safeLeads.forEach(l => {
    const st = l.status || 'New Enquiry';
    rawStatusCounts[st] = (rawStatusCounts[st] || 0) + 1;
  });
  Object.entries(rawStatusCounts)
    .sort((a, b) => b[1] - a[1])
    .forEach(([status, count]) => {
      dsDataRow(status, count, safeLeads.length ? `${((count / safeLeads.length) * 100).toFixed(1)}%` : '0%', r => {
        r.getCell(2).alignment = dsCenter;
        if (wonLabels.includes(status)) {
          r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
          r.getCell(1).font = { bold: true, color: { argb: 'FF065F46' } };
        } else if (lostLabels.includes(status)) {
          r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
          r.getCell(1).font = { color: { argb: 'FF991B1B' } };
        }
      });
    });
  ds.addRow([]);

  // Monthly Revenue & Pipeline Trend (exact Dashboard calculation)
  dsSection('MONTHLY REVENUE & PIPELINE TREND', greenFill);
  dsColHead('Month', 'Collected (₹)', 'Billed Sales (₹)', 'New Enquiries');
  const dsMonthly = {};
  safeLeads.forEach(l => {
    const month = extractMonthKey(l.date);
    if (!month) return;
    if (!dsMonthly[month]) dsMonthly[month] = { received: 0, billed: 0, count: 0 };
    dsMonthly[month].count++;
  });
  paidInvoices.forEach(inv => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const month = extractMonthKey(v.invoiceDate || inv.createdAt);
    if (!month) return;
    if (!dsMonthly[month]) dsMonthly[month] = { received: 0, billed: 0, count: 0 };
    dsMonthly[month].received += (parseFloat(v.receivedAmount) || 0);
    dsMonthly[month].billed += (parseFloat(v.totalAmount) || 0);
  });
  Object.keys(dsMonthly).sort().forEach(month => {
    const row = dsMonthly[month];
    dsDataRow(month, row.received, row.billed, r => {
      r.getCell(2).numFmt = '"₹"#,##0';
      r.getCell(3).numFmt = '"₹"#,##0';
    }, row.count);
  });
  ds.addRow([]);

  // Top Categories by Revenue (matching Dashboard & Product Demand verified invoice revenue + variants)
  const demandSnapshot = computeProductDemandAnalytics({
    leads: safeLeads,
    invoiceHistory: safeInvoices,
    products: safeProducts,
  });
  const topCategories = demandSnapshot.categoriesList
    .filter(c => c.salesRevenue > 0)
    .sort((a, b) => b.salesRevenue - a.salesRevenue)
    .map(c => [c.name, c.salesRevenue]);
  const totalCatRev = topCategories.reduce((s, [, v]) => s + v, 0);
  if (topCategories.length > 0) {
    dsSection('TOP CATEGORIES BY REVENUE', purpleFill);
    dsColHead('Category', 'Revenue (₹)', 'Share %');
    topCategories.forEach(([cat, rev], idx) => {
      dsDataRow(`${idx + 1}. ${sanitizeSpreadsheetCell(cat)}`, rev, totalCatRev ? `${((rev / totalCatRev) * 100).toFixed(1)}%` : '0%', r => {
        r.getCell(2).numFmt = '"₹"#,##0';
      });
    });
    ds.addRow([]);
  }

  // City-wise Revenue (exact Dashboard.jsx paidInvoices calculation)
  dsSection('CITY-WISE REVENUE PERFORMANCE', amberFill);
  dsColHead('City', 'Revenue (₹)', 'Share %');
  const dsCityRev = {};
  paidInvoices.forEach(inv => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const city = cleanCityName(inv.customerCity || inv.city, inv.customerState || inv.state);
    dsCityRev[city] = (dsCityRev[city] || 0) + (parseFloat(v.totalAmount) || 0);
  });
  const totalCityRev = Object.values(dsCityRev).reduce((s, v) => s + v, 0);
  Object.entries(dsCityRev).sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([city, rev]) => {
    dsDataRow(sanitizeSpreadsheetCell(city), rev, totalCityRev ? `${((rev / totalCityRev) * 100).toFixed(1)}%` : '0%', r => {
      r.getCell(2).numFmt = '"₹"#,##0';
    });
  });

  const teamMembers = getSalesTeamMembers(companySettings, safeInvoices, safeLeads);
  const commissionEnabled = companySettings?.commissionEnabled !== false;
  const commissionBasis = companySettings?.commissionBasis === 'billed' ? 'billed' : 'collected';
  const pctByLower = new Map(teamMembers.map(m => [m.name.toLowerCase(), commissionEnabled ? (m.commissionPct || 0) : 0]));
  const salesAnalytics = computeSalespersonAnalytics({
    teamMembers,
    invoiceHistory: safeInvoices,
    leads: safeLeads,
    commissionBasis,
    commissionEnabled,
  });

  // ── 1b. Sales Team Commissions Sheet (Internal Attribution) ───────────────
  const stWs = wb.addWorksheet('Sales Team Commissions');
  stWs.columns = [
    { header: 'Sales Person', width: 22 },
    { header: 'Commission %', width: 14 },
    { header: 'Confirmed Orders', width: 17 },
    { header: 'Unique Clients', width: 15 },
    { header: 'Confirmed Billed (₹)', width: 19 },
    { header: 'Collected Revenue (₹)', width: 20 },
    { header: 'Pending Due (₹)', width: 17 },
    { header: 'Open Quotes', width: 14 },
    { header: 'Proforma Value (₹)', width: 18 },
    { header: `Earned Commission (${commissionBasis === 'billed' ? 'Billed' : 'Collected'}) (₹)`, width: 28 },
    { header: 'Potential Commission (Full Billed) (₹)', width: 28 },
  ];
  styleTableHeader(stWs.getRow(1), 'FF0F766E');

  const stRows = salesAnalytics.memberStats.filter(m => !m.isUnassigned || m.invoices.length > 0);
  stRows.forEach(m => {
    const r = stWs.addRow([
      sanitizeSpreadsheetCell(m.name),
      m.isUnassigned ? '-' : `${m.commissionPct || 0}%`,
      m.confirmedOrders,
      m.uniqueClients,
      m.confirmedBilled,
      m.collectedRevenue,
      m.pendingDue,
      m.openQuotes,
      m.proformaTotal,
      m.earnedCommission,
      m.potentialCommission,
    ]);
    [2, 3, 4, 8].forEach(c => { r.getCell(c).alignment = { vertical: 'middle', horizontal: 'center' }; });
    [5, 6, 7, 9].forEach(c => {
      r.getCell(c).numFmt = '"₹"#,##0';
      r.getCell(c).alignment = { vertical: 'middle', horizontal: 'right' };
    });
    [10, 11].forEach(c => {
      r.getCell(c).numFmt = '"₹"#,##0.00';
      r.getCell(c).alignment = { vertical: 'middle', horizontal: 'right' };
    });
    r.getCell(1).font = { bold: true };
    if (m.isUnassigned) {
      r.getCell(1).font = { bold: true, color: { argb: 'FFB45309' } };
    }
  });
  const stTot = stWs.addRow([
    'TOTAL', '', salesAnalytics.totals.confirmedOrders, '',
    salesAnalytics.totals.confirmedBilled,
    salesAnalytics.totals.collectedRevenue,
    salesAnalytics.totals.pendingDue,
    salesAnalytics.totals.openQuotes,
    salesAnalytics.totals.proformaTotal,
    salesAnalytics.totals.earnedCommission,
    salesAnalytics.totals.potentialCommission,
  ]);
  styleTotalsRow(stTot, [5, 6, 7, 9, 10, 11]);
  [10, 11].forEach(c => { stTot.getCell(c).numFmt = '"₹"#,##0.00'; });
  stWs.autoFilter = { from: 'A1', to: `K${Math.max(1, stRows.length + 1)}` };
  stWs.views = [{ state: 'frozen', ySplit: 1 }];

  // ── 2. Order-Wise Sales Sheet (Confirmed Orders, newest first) ────────────
  const os = wb.addWorksheet('Order-Wise Sales');
  os.columns = [
    { header: 'Order / Invoice No.', width: 20 },
    { header: 'Order Date', width: 14 },
    { header: 'Customer Name', width: 26 },
    { header: 'Mobile Number', width: 16 },
    { header: 'City', width: 18 },
    { header: 'State', width: 16 },
    { header: 'Products Ordered', width: 38 },
    { header: 'Total Qty', width: 11 },
    { header: 'Order Total (₹)', width: 16 },
    { header: 'Received (₹)', width: 16 },
    { header: 'Balance Due (₹)', width: 16 },
    { header: 'Payment Status', width: 15 },
    { header: 'Delivery Status', width: 18 },
    { header: 'Lead ID', width: 11 },
    { header: 'Sales Person', width: 18 },
    { header: 'Commission (₹)', width: 16 },
  ];
  styleTableHeader(os.getRow(1), 'FF10B981');

  let osTotalAmt = 0;
  let osTotalRec = 0;
  let osTotalDue = 0;
  let osTotalQty = 0;
  let osTotalComm = 0;

  paidInvoices.forEach(inv => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const items = Array.isArray(latest.items) ? latest.items.filter(it => it?.name) : [];
    const itemsSummary = items.map(it => `${it.name}${it.qty ? ` × ${it.qty} ${it.unit || ''}`.trimEnd() : ''}`).join(', ');
    const qtySum = items.reduce((s, it) => s + (parseFloat(it.qty) || 0), 0);
    const totalAmt = parseFloat(latest.totalAmount) || 0;
    const receivedAmt = parseFloat(latest.receivedAmount) || 0;
    const balanceDue = Math.max(0, totalAmt - receivedAmt);
    const deliv = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
    const spList = getInvoiceSalesPersons(inv);
    const spName = spList.join(', ');
    const commBase = commissionBasis === 'billed' ? totalAmt : receivedAmt;
    const shareBase = spList.length > 0 ? commBase / spList.length : 0;
    const commAmt = spList.length > 0
      ? Math.round(spList.reduce((sum, rep) => {
          const pct = pctByLower.get(rep.toLowerCase()) || 0;
          return sum + ((shareBase * pct) / 100);
        }, 0) * 100) / 100
      : 0;

    osTotalAmt += totalAmt;
    osTotalRec += receivedAmt;
    osTotalDue += balanceDue;
    osTotalQty += qtySum;
    osTotalComm += commAmt;

    const row = os.addRow([
      sanitizeSpreadsheetCell(inv.invoiceNumber),
      normalizeDisplayDate(latest.invoiceDate || ''),
      sanitizeSpreadsheetCell(latest.customerName || inv.customerName || ''),
      sanitizeSpreadsheetCell(latest.customerContact || inv.customerContact || ''),
      sanitizeSpreadsheetCell(cleanCityName(latest.customerCity || inv.customerCity || inv.city, latest.customerState || inv.customerState || inv.state)),
      sanitizeSpreadsheetCell(latest.customerState || inv.customerState || ''),
      sanitizeSpreadsheetCell(itemsSummary || '-'),
      qtySum,
      totalAmt,
      receivedAmt,
      balanceDue,
      sanitizeSpreadsheetCell(latest.paymentStatus || 'Pending'),
      sanitizeSpreadsheetCell(deliv),
      sanitizeSpreadsheetCell(inv.leadId || latest.leadId || ''),
      sanitizeSpreadsheetCell(spName || 'Unassigned'),
      commAmt,
    ]);
    row.getCell(8).alignment = { vertical: 'middle', horizontal: 'center' };
    [9, 10, 11].forEach(c => {
      row.getCell(c).numFmt = '"₹"#,##0';
      row.getCell(c).alignment = { vertical: 'middle', horizontal: 'right' };
    });
    row.getCell(16).numFmt = '"₹"#,##0.00';
    row.getCell(16).alignment = { vertical: 'middle', horizontal: 'right' };
    row.eachCell((cell, col) => {
      if (![8, 9, 10, 11, 16].includes(col)) {
        cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      }
    });
  });

  if (paidInvoices.length > 0) {
    const totRow = os.addRow([
      `TOTAL (${paidInvoices.length} Orders)`, '', '', '', '', '', '', osTotalQty,
      osTotalAmt, osTotalRec, osTotalDue, '', '', '', '', Math.round(osTotalComm * 100) / 100,
    ]);
    styleTotalsRow(totRow, [9, 10, 11, 16]);
    totRow.getCell(8).alignment = { vertical: 'middle', horizontal: 'center' };
    totRow.getCell(16).numFmt = '"₹"#,##0.00';
  }
  os.autoFilter = { from: 'A1', to: `P${Math.max(1, paidInvoices.length + 1)}` };
  os.views = [{ state: 'frozen', ySplit: 1 }];

  // ── 3. Customer Summary Sheet (Matches Sales History UI, highest billed first) ─
  const customerMap = new Map();
  sortedInvoices.forEach(inv => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const rawC = inv.customerContact || inv.contact || '';
    const phone = isValidContactPhone(rawC) ? normalizeContact(rawC) : '';
    const name = stripHtmlTags(latest.customerName || inv.customerName || '').trim() || 'Customer';
    const key = phone || name.toLowerCase() || inv.invoiceNumber;
    if (!customerMap.has(key)) {
      customerMap.set(key, {
        name,
        contact: phone,
        city: cleanCityName(latest.customerCity || inv.customerCity || inv.city, latest.customerState || inv.customerState || inv.state),
        state: latest.customerState || inv.customerState || '',
        confirmedOrders: 0,
        openQuotes: 0,
        totalBilled: 0,
        totalReceived: 0,
        deliveredOrders: 0,
        salesPerson: '',
      });
    }
    const entry = customerMap.get(key);
    const invSp = getInvoiceSalesPerson(inv);
    if (invSp && !entry.salesPerson) entry.salesPerson = invSp;
    const totalAmt = parseFloat(latest.totalAmount) || 0;
    const recAmt = parseFloat(latest.receivedAmount) || 0;
    const deliv = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
    if (deliv === 'Material Reached') entry.deliveredOrders++;
    if (isConfirmedOrderInvoice(inv)) {
      entry.confirmedOrders++;
      entry.totalBilled += totalAmt;
      entry.totalReceived += recAmt;
    } else {
      entry.openQuotes++;
    }
  });
  const sortedCustomerRows = Array.from(customerMap.values()).sort((a, b) => b.totalBilled - a.totalBilled);
  if (sortedCustomerRows.length > 0) {
    const cs = wb.addWorksheet('Customer Summary');
    cs.columns = [
      { header: 'Customer Name', width: 28 },
      { header: 'Mobile Number', width: 16 },
      { header: 'City', width: 18 },
      { header: 'State', width: 16 },
      { header: 'Confirmed Orders', width: 16 },
      { header: 'Open Quotes', width: 14 },
      { header: 'Lifetime Billed (₹)', width: 18 },
      { header: 'Collected (₹)', width: 16 },
      { header: 'Balance Due (₹)', width: 16 },
      { header: 'Delivered Orders', width: 16 },
      { header: 'VIP Tier', width: 12 },
      { header: 'Account Owner', width: 18 },
    ];
    styleTableHeader(cs.getRow(1), 'FF3B82F6');
    let csBilled = 0;
    let csRec = 0;
    let csDue = 0;
    sortedCustomerRows.forEach(c => {
      const due = Math.max(0, c.totalBilled - c.totalReceived);
      const isVip = c.totalBilled >= 50000 || c.confirmedOrders >= 3;
      csBilled += c.totalBilled;
      csRec += c.totalReceived;
      csDue += due;
      const r = cs.addRow([
        sanitizeSpreadsheetCell(c.name),
        sanitizeSpreadsheetCell(c.contact),
        sanitizeSpreadsheetCell(c.city),
        sanitizeSpreadsheetCell(c.state),
        c.confirmedOrders,
        c.openQuotes,
        c.totalBilled,
        c.totalReceived,
        due,
        c.deliveredOrders,
        isVip ? 'VIP' : 'Standard',
        sanitizeSpreadsheetCell(c.salesPerson || 'Unassigned'),
      ]);
      [5, 6, 10, 11].forEach(col => { r.getCell(col).alignment = { vertical: 'middle', horizontal: 'center' }; });
      [7, 8, 9].forEach(col => {
        r.getCell(col).numFmt = '"₹"#,##0';
        r.getCell(col).alignment = { vertical: 'middle', horizontal: 'right' };
      });
    });
    const csTot = cs.addRow([
      `TOTAL (${sortedCustomerRows.length} Customers)`, '', '', '',
      sortedCustomerRows.reduce((s, c) => s + c.confirmedOrders, 0),
      sortedCustomerRows.reduce((s, c) => s + c.openQuotes, 0),
      csBilled, csRec, csDue,
      sortedCustomerRows.reduce((s, c) => s + c.deliveredOrders, 0), '', '',
    ]);
    styleTotalsRow(csTot, [7, 8, 9]);
    cs.autoFilter = { from: 'A1', to: `L${sortedCustomerRows.length + 1}` };
    cs.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ── 4. Invoices & Quotes Sheet (All Invoices, sorted newest No. first) ────
  if (sortedInvoices.length) {
    const is = wb.addWorksheet('Invoices & Quotes');
    is.columns = [
      { header: 'Invoice No.', width: 20 },
      { header: 'Type', width: 16 },
      { header: 'Date', width: 14 },
      { header: 'Customer', width: 26 },
      { header: 'Contact', width: 16 },
      { header: 'GSTIN', width: 18 },
      { header: 'City', width: 16 },
      { header: 'State', width: 16 },
      { header: 'Amount (₹)', width: 16 },
      { header: 'Received (₹)', width: 16 },
      { header: 'Balance Due (₹)', width: 16 },
      { header: 'Payment Status', width: 15 },
      { header: 'Delivery Status', width: 18 },
      { header: 'Items', width: 36 },
      { header: 'Lead ID', width: 11 },
      { header: 'Sales Person', width: 18 },
      { header: 'Commission (₹)', width: 16 },
    ];
    styleTableHeader(is.getRow(1), 'FF8B5CF6');

    let isAmt = 0;
    let isRec = 0;
    let isDue = 0;
    let isComm = 0;
    sortedInvoices.forEach(inv => {
      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const confirmed = isConfirmedOrderInvoice(inv);
      const amt = parseFloat(latest.totalAmount) || 0;
      const rec = parseFloat(latest.receivedAmount) || 0;
      const due = Math.max(0, amt - rec);
      const deliv = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
      const spName = getInvoiceSalesPerson(inv);
      const spPct = spName ? (pctByLower.get(spName.toLowerCase()) || 0) : 0;
      const commBase = commissionBasis === 'billed' ? amt : rec;
      const commAmt = (confirmed && spName) ? Math.round(((commBase * spPct) / 100) * 100) / 100 : 0;
      const itemsText = (Array.isArray(latest.items) ? latest.items : [])
        .filter(it => it?.name)
        .map(it => `${it.name}${it.qty ? ` × ${it.qty}` : ''}`)
        .join(', ');

      isAmt += amt;
      isRec += rec;
      isDue += due;
      isComm += commAmt;

      const row = is.addRow([
        sanitizeSpreadsheetCell(inv.invoiceNumber),
        confirmed ? 'Confirmed Order' : 'Proforma Quote',
        normalizeDisplayDate(latest.invoiceDate || ''),
        sanitizeSpreadsheetCell(latest.customerName || inv.customerName || ''),
        sanitizeSpreadsheetCell(latest.customerContact || inv.customerContact || ''),
        sanitizeSpreadsheetCell(latest.customerGst || inv.customerGst || ''),
        sanitizeSpreadsheetCell(cleanCityName(latest.customerCity || inv.customerCity || inv.city, latest.customerState || inv.customerState || inv.state)),
        sanitizeSpreadsheetCell(latest.customerState || inv.customerState || ''),
        amt,
        rec,
        due,
        sanitizeSpreadsheetCell(latest.paymentStatus || 'Pending'),
        sanitizeSpreadsheetCell(deliv),
        sanitizeSpreadsheetCell(itemsText || '-'),
        sanitizeSpreadsheetCell(inv.leadId || latest.leadId || ''),
        sanitizeSpreadsheetCell(spName || 'Unassigned'),
        commAmt,
      ]);
      [9, 10, 11].forEach(c => {
        row.getCell(c).numFmt = '"₹"#,##0';
        row.getCell(c).alignment = { vertical: 'middle', horizontal: 'right' };
      });
      row.getCell(17).numFmt = '"₹"#,##0.00';
      row.getCell(17).alignment = { vertical: 'middle', horizontal: 'right' };
      row.eachCell((cell, col) => {
        if (![9, 10, 11, 17].includes(col)) {
          cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
        }
      });
    });

    const isTot = is.addRow([
      `TOTAL (${sortedInvoices.length} Records)`, '', '', '', '', '', '', '',
      isAmt, isRec, isDue, '', '', '', '', '', Math.round(isComm * 100) / 100,
    ]);
    styleTotalsRow(isTot, [9, 10, 11, 17]);
    isTot.getCell(17).numFmt = '"₹"#,##0.00';
    is.autoFilter = { from: 'A1', to: `Q${sortedInvoices.length + 1}` };
    is.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ── 5. Leads Sheet (1 clean row per Lead, exact Leads.jsx sort order) ─────
  const ws = wb.addWorksheet('Leads');
  ws.columns = [
    { header: 'Date', width: 14 },
    { header: 'Lead ID', width: 11 },
    { header: 'Customer Name', width: 26 },
    { header: 'Mobile Number', width: 16 },
    { header: 'City', width: 16 },
    { header: 'State', width: 16 },
    { header: 'Source', width: 18 },
    { header: 'GST No.', width: 18 },
    { header: 'Product(s)', width: 36 },
    { header: 'Total Qty', width: 10 },
    { header: 'Order Value (₹)', width: 16 },
    { header: 'Status', width: 20 },
    { header: 'Payment Status', width: 15 },
    { header: 'Delivery Status', width: 18 },
    { header: 'Lost Reason', width: 20 },
    { header: 'Remarks', width: 34 },
    { header: 'Sales Person', width: 18 },
  ];
  styleTableHeader(ws.getRow(1), 'FF10B981');

  let totalLeadVal = 0;
  sortedLeads.forEach(l => {
    const productList = Array.isArray(l.productList) && l.productList.length > 0
      ? l.productList
      : (l.product ? [{ name: l.product, qty: 1, price: l.orderValue }] : []);
    const productsSummary = productList
      .filter(p => p?.name)
      .map(p => `${p.name}${p.qty && Number(p.qty) !== 1 ? ` × ${p.qty}` : ''}`)
      .join(', ');
    const totalQty = productList.reduce((s, p) => s + (parseFloat(p?.qty) || 0), 0);
    const val = parseFloat(l.orderValue) || 0;
    totalLeadVal += val;

    const effDelivery = getEffectiveLeadDeliveryStatus(l, invoicesByLeadId[l.id]);
    const linkedInvs = invoicesByLeadId[l.id] || [];
    const latestInv = linkedInvs.length ? linkedInvs[linkedInvs.length - 1] : null;
    const latestInvVer = latestInv?.versions?.length ? latestInv.versions[latestInv.versions.length - 1] : latestInv;
    const payStatus = latestInvVer?.paymentStatus || l.paymentStatus || 'Pending';

    const row = ws.addRow([
      normalizeDisplayDate(l.date),
      sanitizeSpreadsheetCell(l.id),
      sanitizeSpreadsheetCell(stripHtmlTags(l.customerName || '')),
      sanitizeSpreadsheetCell(l.contact || ''),
      sanitizeSpreadsheetCell(l.city || ''),
      sanitizeSpreadsheetCell(l.state || ''),
      sanitizeSpreadsheetCell(l.source || ''),
      sanitizeSpreadsheetCell(l.gst || ''),
      sanitizeSpreadsheetCell(productsSummary || l.product || ''),
      totalQty || '',
      val,
      sanitizeSpreadsheetCell(l.status || 'New Enquiry'),
      sanitizeSpreadsheetCell(payStatus),
      sanitizeSpreadsheetCell(effDelivery),
      sanitizeSpreadsheetCell(l.lostReason || ''),
      sanitizeSpreadsheetCell(l.remarks || ''),
      sanitizeSpreadsheetCell(l.salesPerson || 'Unassigned'),
    ]);
    row.getCell(11).numFmt = '"₹"#,##0';
    row.getCell(11).alignment = { vertical: 'middle', horizontal: 'right' };

    const statusCell = row.getCell(12);
    if (wonLabels.includes(l.status)) {
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
      statusCell.font = { color: { argb: 'FF065F46' }, bold: true };
    } else if (lostLabels.includes(l.status)) {
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
      statusCell.font = { color: { argb: 'FF991B1B' } };
    }

    row.eachCell((cell, col) => {
      if (col !== 11) cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    });
  });

  if (sortedLeads.length > 0) {
    const lTot = ws.addRow([
      `TOTAL (${sortedLeads.length} Leads)`, '', '', '', '', '', '', '', '', '',
      totalLeadVal, '', '', '', '', '', '',
    ]);
    styleTotalsRow(lTot, [11]);
  }
  ws.autoFilter = { from: 'A1', to: `Q${Math.max(1, sortedLeads.length + 1)}` };
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  // ── 6. Product Demand Sheet (Variant-Unified, Confirmed Sales First) ─────────
  const sortedDemandProducts = [...demandSnapshot.productsList].sort((a, b) =>
    (b.salesRevenue - a.salesRevenue) || (b.quoteValue - a.quoteValue) || (b.leadEnquiries - a.leadEnquiries)
  );
  if (sortedDemandProducts.length > 0) {
    const pdWs = wb.addWorksheet('Product Demand');
    pdWs.columns = [
      { header: 'Rank', width: 8 },
      { header: 'Product Name', width: 32 },
      { header: 'Category', width: 20 },
      { header: 'Stage', width: 18 },
      { header: 'Confirmed Sales (₹)', width: 18 },
      { header: 'Collected (₹)', width: 16 },
      { header: 'Orders', width: 10 },
      { header: 'Units Sold', width: 12 },
      { header: 'Open Quotes (₹)', width: 16 },
      { header: 'Lead Enquiries', width: 14 },
      { header: 'Conv %', width: 10 },
      { header: 'Repeat Buyers', width: 14 },
      { header: 'Cities', width: 10 },
      { header: 'Score', width: 10 },
      { header: 'Unified Variants', width: 36 },
    ];
    styleTableHeader(pdWs.getRow(1), 'FF10B981');
    sortedDemandProducts.forEach((p, idx) => {
      const stageLabel = p.stage === 'confirmed_sales'
        ? 'Confirmed Sales'
        : (p.stage === 'quoted_pipeline' ? 'Open Quotes' : 'Leads Only');
      const r = pdWs.addRow([
        idx + 1,
        sanitizeSpreadsheetCell(p.name),
        sanitizeSpreadsheetCell(p.category),
        stageLabel,
        p.salesRevenue,
        p.collectedRevenue,
        p.salesOrders,
        p.soldQty,
        p.quoteValue,
        p.leadEnquiries,
        `${p.conversionRate}%`,
        p.repeatBuyers,
        p.cityCount,
        p.demandScore,
        sanitizeSpreadsheetCell((p.aliasesMerged || []).join(', ')),
      ]);
      [5, 6, 9].forEach(c => {
        r.getCell(c).numFmt = '"₹"#,##0';
        r.getCell(c).alignment = { vertical: 'middle', horizontal: 'right' };
      });
      [1, 7, 8, 10, 11, 12, 13, 14].forEach(c => {
        r.getCell(c).alignment = { vertical: 'middle', horizontal: 'center' };
      });
    });
    const pdTot = pdWs.addRow([
      'TOTAL', `${sortedDemandProducts.length} Products`, '', '',
      demandSnapshot.summary.totalSalesRevenue,
      demandSnapshot.summary.totalCollectedRevenue,
      '', '', demandSnapshot.summary.totalQuoteValue,
      demandSnapshot.summary.totalLeadEnquiries,
      '', '', '', '', '',
    ]);
    styleTotalsRow(pdTot, [5, 6, 9]);
    pdWs.autoFilter = { from: 'A1', to: `O${Math.max(1, sortedDemandProducts.length + 1)}` };
    pdWs.views = [{ state: 'frozen', ySplit: 1 }];
  }

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  downloadBlobFile(blob, filename);
}
