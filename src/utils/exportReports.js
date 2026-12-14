import { DATA_CONFIG, normalizeDisplayDate, isConfirmedOrderInvoice, getLocalYmd, getEffectiveLeadDeliveryStatus } from './dataConfig';
import { sanitizeSpreadsheetCell } from './security';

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

export async function exportExecutiveExcel({
  leads = [],
  invoiceHistory = [],
  reportTitle = 'IndiaMART CRM — Executive Report',
  filename = `IndiaMART_Executive_Report_${getLocalYmd()}.xlsx`,
}) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const safeLeads = Array.isArray(leads) ? leads : [];
  const safeInvoices = Array.isArray(invoiceHistory) ? invoiceHistory : [];

  // ── 1. Dashboard Sheet ──────────────────────────────────────────────────
  const ds = wb.addWorksheet('Dashboard');
  ds.getColumn(1).width = 32;
  ds.getColumn(2).width = 22;
  ds.getColumn(3).width = 22;
  ds.getColumn(4).width = 11;
  ds.getColumn(5).width = 11;

  const dsCenter = { horizontal: 'center', vertical: 'middle', wrapText: true };
  const dsLeft = { horizontal: 'left', vertical: 'middle', wrapText: true };
  const dsThin = { style: 'thin' };
  const dsBord = { top: dsThin, left: dsThin, bottom: dsThin, right: dsThin };
  const greenFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF10B981' } };
  const blueFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3B82F6' } };
  const purpleFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8B5CF6' } };
  const amberFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF59E0B' } };
  const redFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEF4444' } };
  const darkFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  const whiteBold = { color: { argb: 'FFFFFFFF' }, bold: true, size: 11 };

  const dsSection = (label, fill) => {
    const r = ds.addRow([label, '', '', '', '']);
    ds.mergeCells(r.number, 1, r.number, 5);
    r.getCell(1).fill = fill;
    r.getCell(1).font = whiteBold;
    r.getCell(1).alignment = dsCenter;
    r.getCell(1).border = dsBord;
    r.height = 22;
  };
  const dsColHead = (c1, c2, c3) => {
    const r = ds.addRow([c1, c2, c3, '', '']);
    ds.mergeCells(r.number, 4, r.number, 5);
    [1, 2, 3].forEach(col => {
      r.getCell(col).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      r.getCell(col).fill = darkFill;
      r.getCell(col).alignment = dsCenter;
      r.getCell(col).border = dsBord;
    });
  };
  const dsDataRow = (c1, c2, c3, extraFn) => {
    const r = ds.addRow([c1, c2, c3, '', '']);
    ds.mergeCells(r.number, 4, r.number, 5);
    r.getCell(1).alignment = dsLeft;
    r.getCell(2).alignment = dsCenter;
    r.getCell(3).alignment = dsCenter;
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
  titleR.height = 28;

  const dsPaidInv = safeInvoices.filter(inv => isConfirmedOrderInvoice(inv, safeLeads));
  const dsConfirmedRev = dsPaidInv.reduce((s, inv) => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return s + (parseFloat(v.totalAmount) || 0);
  }, 0);
  const dsTotalReceived = dsPaidInv.reduce((s, inv) => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return s + (parseFloat(v.receivedAmount) || 0);
  }, 0);
  const dsPending = dsPaidInv.reduce((s, inv) => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return s + Math.max(0, (parseFloat(v.totalAmount) || 0) - (parseFloat(v.receivedAmount) || 0));
  }, 0);
  const dsBilledIds = new Set(
    dsPaidInv.map(inv => {
      const matched = DATA_CONFIG.getLeadForInvoice(inv, safeLeads);
      return matched?.id || inv.leadId || null;
    }).filter(Boolean)
  );
  const dsValidLeads = safeLeads.filter(l => !DATA_CONFIG.getLostStatusLabels().includes(l.status)).length;
  const dsConvRate = dsValidLeads ? ((dsBilledIds.size / dsValidLeads) * 100).toFixed(1) : '0';
  const dsContactedCount = safeLeads.filter(l => ['Contacted', 'Quoted', 'Won'].includes(DATA_CONFIG.getSimpleStatusLabel(l.status))).length;
  const dsContactRate = safeLeads.length ? ((dsContactedCount / safeLeads.length) * 100).toFixed(1) : '0';
  const dsInvsByLead = {};
  safeInvoices.forEach(inv => {
    const matched = DATA_CONFIG.getLeadForInvoice(inv, safeLeads);
    if (matched?.id) {
      if (!dsInvsByLead[matched.id]) dsInvsByLead[matched.id] = [];
      dsInvsByLead[matched.id].push(inv);
    }
  });
  const dsInTransit = safeLeads.filter(l => getEffectiveLeadDeliveryStatus(l, dsInvsByLead[l.id]) === 'Material Dispatched').length
    + safeInvoices.filter(inv => {
      const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const matched = DATA_CONFIG.getLeadForInvoice(inv, safeLeads);
      return !matched && v.deliveryStatus === 'Material Dispatched';
    }).length;
  const dsWonAll = DATA_CONFIG.getWonStatusLabels();
  const dsProjectedRev = safeLeads
    .filter(l => !dsBilledIds.has(l.id) && !['Lost', 'Not Responding', 'Not Interested', 'Won'].includes(DATA_CONFIG.getSimpleStatusLabel(l.status)))
    .reduce((s, l) => s + (parseFloat(l.orderValue) || 0), 0);

  dsSection('📊  KEY PERFORMANCE INDICATORS', greenFill);
  dsColHead('KPI', 'Value', 'Notes');
  [
    ['Pipeline Enquiries', safeLeads.length, `${dsContactRate}% Contacted`, false],
    ['Actual Sales (Billed)', dsConfirmedRev, `From ${dsPaidInv.length} orders`, true],
    ['Outstanding Payments', dsPending, `Collected: ₹${dsTotalReceived.toLocaleString('en-IN')}`, true],
    ['In-Transit Orders', dsInTransit, 'Material Dispatched', false],
    ['Projected Revenue', dsProjectedRev, 'Unbilled Enquiries', true],
    ['Conversion Rate', `${dsConvRate}%`, `${dsBilledIds.size} Billed / ${dsValidLeads} Valid`, false],
  ].forEach(([kpi, val, note, isCurrency]) => {
    dsDataRow(kpi, val, note, r => {
      r.getCell(1).font = { bold: true };
      r.getCell(2).font = { bold: true, size: 12, color: { argb: 'FF10B981' } };
      r.getCell(3).font = { size: 10, color: { argb: 'FF64748B' } };
      if (isCurrency) r.getCell(2).numFmt = '"₹"#,##0';
    });
  });
  ds.addRow([]);

  // Status Distribution
  dsSection('🎯  LEAD STATUS DISTRIBUTION', blueFill);
  dsColHead('Status', 'Count', '% of Total');
  const dsStatusCounts = {};
  safeLeads.forEach(l => {
    const simple = DATA_CONFIG.getSimpleStatusLabel(l.status);
    dsStatusCounts[simple] = (dsStatusCounts[simple] || 0) + 1;
  });
  const dsWonOnes = ['Won'];
  const dsLostOnes = ['Lost', 'Not Responding', 'Not Interested'];
  const orderedStatuses = ['New Enquiry', 'Contacted', 'Quoted', 'Not Responding', 'Won', 'Lost', 'Not Interested'];

  orderedStatuses.forEach(status => {
    const count = dsStatusCounts[status] || 0;
    dsDataRow(status, count, safeLeads.length ? `${((count / safeLeads.length) * 100).toFixed(1)}%` : '0%', r => {
      if (dsWonOnes.includes(status)) {
        r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
        r.getCell(1).font = { bold: true, color: { argb: 'FF065F46' } };
      } else if (dsLostOnes.includes(status)) {
        r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
        r.getCell(1).font = { color: { argb: 'FF991B1B' } };
      }
    });
  });
  ds.addRow([]);

  // Top Products
  dsSection('🏆  TOP PRODUCTS BY REVENUE', purpleFill);
  dsColHead('Product', 'Revenue (₹)', 'Share %');
  const dsProdRev = {};
  if (dsPaidInv.length) {
    dsPaidInv.forEach(inv => {
      const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      (v.items || []).forEach(p => {
        if (!p.name) return;
        dsProdRev[p.name] = (dsProdRev[p.name] || 0) + ((parseFloat(p.price) || 0) * (parseFloat(p.qty) || 1));
      });
    });
  } else {
    safeLeads.filter(l => dsWonAll.includes(l.status)).forEach(l => {
      (l.productList || [{ name: l.product, price: l.orderValue, qty: 1 }]).forEach(p => {
        if (!p.name) return;
        dsProdRev[p.name] = (dsProdRev[p.name] || 0) + ((parseFloat(p.price) || 0) * (parseFloat(p.qty) || 1));
      });
    });
  }
  const dsTopProds = Object.entries(dsProdRev).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const dsTotalProdRev = dsTopProds.reduce((s, [, v]) => s + v, 0);
  dsTopProds.forEach(([name, rev], i) => {
    dsDataRow(`${i + 1}. ${name}`, rev, dsTotalProdRev ? `${((rev / dsTotalProdRev) * 100).toFixed(1)}%` : '0%', r => {
      r.getCell(2).numFmt = '"₹"#,##0';
      if (i === 0) {
        r.eachCell(c => {
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
          c.font = { bold: true, color: { argb: 'FF92400E' } };
        });
      }
    });
  });
  ds.addRow([]);

  // City-wise Revenue
  dsSection('🗺️  CITY-WISE REVENUE', amberFill);
  dsColHead('City', 'Revenue (₹)', 'Share %');
  const dsCityRev = {};
  if (dsPaidInv.length) {
    dsPaidInv.forEach(inv => {
      const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const city = cleanCityName(v.customerCity || inv.customerCity || inv.city, v.customerState || inv.customerState || inv.state);
      dsCityRev[city] = (dsCityRev[city] || 0) + (parseFloat(v.totalAmount) || 0);
    });
  } else {
    safeLeads.filter(l => dsWonAll.includes(l.status)).forEach(l => {
      const city = cleanCityName(l.city, l.state);
      dsCityRev[city] = (dsCityRev[city] || 0) + (parseFloat(l.orderValue) || 0);
    });
  }
  const dsTopCities = Object.entries(dsCityRev).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const dsTotalCityRev = dsTopCities.reduce((s, [, v]) => s + v, 0);
  dsTopCities.forEach(([city, rev]) => {
    dsDataRow(sanitizeSpreadsheetCell(city), rev, dsTotalCityRev ? `${((rev / dsTotalCityRev) * 100).toFixed(1)}%` : '0%', r => {
      r.getCell(2).numFmt = '"₹"#,##0';
    });
  });
  ds.addRow([]);

  // Sales Funnel
  dsSection('🔽  SALES FUNNEL', redFill);
  dsColHead('Stage', 'Count', 'Conversion %');
  const dsQuotedSt = ['Quotation Sent', 'Negotiation', ...dsWonAll];
  const pct100 = n => safeLeads.length ? `${((n / safeLeads.length) * 100).toFixed(1)}%` : '0%';
  const quotedCount = safeLeads.filter(l => dsQuotedSt.includes(l.status)).length;
  const wonCount = safeLeads.filter(l => dsWonAll.includes(l.status)).length;
  [
    ['Total Leads', safeLeads.length, '100%'],
    ['Contacted', dsContactedCount, pct100(dsContactedCount)],
    ['Quoted / Negotiation', quotedCount, pct100(quotedCount)],
    ['Converted / Billed', dsBilledIds.size, dsValidLeads ? `${((dsBilledIds.size / dsValidLeads) * 100).toFixed(1)}%` : '0%'],
    ['Won (All Stages)', wonCount, pct100(wonCount)],
  ].forEach(([stage, cnt, p]) => dsDataRow(stage, cnt, p));
  ds.addRow([]);

  // Monthly Trend
  dsSection('📈  MONTHLY REVENUE TREND', greenFill);
  dsColHead('Month', 'Received (₹)', 'Leads Added');
  const dsMonthly = {};
  const extractMonthKey = (raw) => {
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
  };
  safeLeads.forEach(l => {
    const month = extractMonthKey(l.date);
    if (!month) return;
    if (!dsMonthly[month]) dsMonthly[month] = { revenue: 0, count: 0 };
    dsMonthly[month].count++;
  });
  dsPaidInv.forEach(inv => {
    const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const month = extractMonthKey(v.invoiceDate || inv.createdAt);
    if (!month) return;
    if (!dsMonthly[month]) dsMonthly[month] = { revenue: 0, count: 0 };
    dsMonthly[month].revenue += (parseFloat(v.receivedAmount) || 0);
  });
  Object.keys(dsMonthly).sort().forEach(month => {
    dsDataRow(month, dsMonthly[month].revenue, dsMonthly[month].count, r => {
      r.getCell(2).numFmt = '"₹"#,##0';
    });
  });

  // ── 2. Leads Sheet ──────────────────────────────────────────────────────
  const ws = wb.addWorksheet('Leads');
  ws.columns = [
    { header: 'Date', width: 15 },
    { header: 'Lead ID', width: 12 },
    { header: 'Customer Name', width: 25 },
    { header: 'Mobile Number', width: 18 },
    { header: 'City', width: 15 },
    { header: 'State', width: 15 },
    { header: 'Source', width: 18 },
    { header: 'GST No.', width: 18 },
    { header: 'Product Name', width: 30 },
    { header: 'Qty', width: 8 },
    { header: 'Unit Price', width: 12 },
    { header: 'Subtotal', width: 12 },
    { header: 'Total Value', width: 15 },
    { header: 'Current Status', width: 20 },
    { header: 'Follow-up', width: 15 },
    { header: 'Lost Reason', width: 20 },
    { header: 'Remarks', width: 35 },
  ];

  const headerRow = ws.getRow(1);
  headerRow.height = 30;
  headerRow.eachCell(cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF10B981' } };
    cell.font = { color: { argb: 'FFFFFFFF' }, bold: true, size: 12 };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF059669' } },
      left: { style: 'thin', color: { argb: 'FF059669' } },
      bottom: { style: 'thin', color: { argb: 'FF059669' } },
      right: { style: 'thin', color: { argb: 'FF059669' } },
    };
  });

  let currentRow = 2;
  safeLeads.forEach(l => {
    const productList = l.productList && l.productList.length
      ? l.productList
      : [{ name: l.product, qty: 1, price: l.orderValue }];
    const rowCount = productList.length;

    productList.forEach((p, idx) => {
      const rowData = [
        idx === 0 ? normalizeDisplayDate(l.date) : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.id) : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.customerName) : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.contact) : '',
        idx === 0 ? sanitizeSpreadsheetCell(cleanCityName(l.city, l.state)) : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.state) : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.source || '') : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.gst || '') : '',
        sanitizeSpreadsheetCell(p.name || ''),
        parseFloat(p.qty) || 0,
        parseFloat(p.price) || 0,
        (parseFloat(p.price) || 0) * (parseFloat(p.qty) || 0),
        idx === 0 ? (parseFloat(l.orderValue) || 0) : '',
        idx === 0 ? sanitizeSpreadsheetCell(DATA_CONFIG.getSimpleStatusLabel(l.status)) : '',
        idx === 0 ? normalizeDisplayDate(l.followUpDate) : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.lostReason || '') : '',
        idx === 0 ? sanitizeSpreadsheetCell(l.remarks || '') : '',
      ];

      const row = ws.addRow(rowData);
      row.getCell(11).numFmt = '"₹"#,##0';
      row.getCell(12).numFmt = '"₹"#,##0';
      row.getCell(13).numFmt = '"₹"#,##0';

      if (idx === 0) {
        const statusCell = row.getCell(14);
        const simple = DATA_CONFIG.getSimpleStatusLabel(l.status);
        if (dsWonOnes.includes(simple)) {
          statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
          statusCell.font = { color: { argb: 'FF065F46' }, bold: true };
        } else if (dsLostOnes.includes(simple)) {
          statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
          statusCell.font = { color: { argb: 'FF991B1B' } };
        }
      }

      row.eachCell(cell => {
        cell.alignment = { vertical: 'top', wrapText: true };
      });
    });

    if (rowCount > 1) {
      const mergeCols = [1, 2, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16, 17];
      mergeCols.forEach(col => {
        ws.mergeCells(currentRow, col, currentRow + rowCount - 1, col);
      });
    }
    currentRow += rowCount;
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  // ── 3. Summary Sheet ────────────────────────────────────────────────────
  const ss = wb.addWorksheet('Summary');
  const totalValue = safeLeads.reduce((s, l) => s + (parseFloat(l.orderValue) || 0), 0);
  const convRate = parseFloat(dsConvRate) || 0;
  const pendingValidCount = Math.max(0, dsValidLeads - dsBilledIds.size);
  const pendingPct = dsValidLeads > 0 ? Math.max(0, 100 - convRate).toFixed(1) : '0.0';

  ss.addRow(['Metric', 'Value', 'Percentage']);
  ss.getRow(1).eachCell(cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3B82F6' } };
    cell.font = { color: { argb: 'FFFFFFFF' }, bold: true, size: 12 };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  ss.addRow(['Total Leads', safeLeads.length, '100%']);
  ss.addRow(['Total Value', totalValue, '-']);
  ss.getRow(3).getCell(2).numFmt = '"₹"#,##0';
  ss.addRow(['Converted / Billed', dsBilledIds.size, `${convRate.toFixed(1)}% of Valid`]);
  ss.addRow(['Pending (Valid, Unbilled)', pendingValidCount, `${pendingPct}% of Valid`]);
  ss.addRow([]);
  ss.addRow(['Status Breakdown', 'Count', 'Percentage']);
  ss.getRow(ss.lastRow.number).eachCell(cell => { cell.font = { bold: true }; });
  orderedStatuses.forEach(status => {
    const count = dsStatusCounts[status] || 0;
    const pct = safeLeads.length ? ((count / safeLeads.length) * 100).toFixed(2) : '0.00';
    ss.addRow([status, count, `${pct}%`]);
  });
  ss.getColumn(1).width = 25;
  ss.getColumn(2).width = 18;
  ss.getColumn(3).width = 18;
  ss.eachRow((row, rowNum) => {
    if (rowNum > 1) {
      row.eachCell(cell => {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
        if (rowNum <= 5) cell.font = { ...cell.font, bold: true, size: 11 };
      });
    }
  });

  // ── 4. Invoices Sheet ───────────────────────────────────────────────────
  if (safeInvoices.length) {
    const is = wb.addWorksheet('Invoices');
    is.columns = [
      { header: 'Invoice No.', width: 20 },
      { header: 'Date', width: 15 },
      { header: 'Customer', width: 25 },
      { header: 'Contact', width: 18 },
      { header: 'City', width: 15 },
      { header: 'State', width: 15 },
      { header: 'Amount (₹)', width: 15 },
      { header: 'Received (₹)', width: 15 },
      { header: 'Payment Status', width: 15 },
      { header: 'Delivery Status', width: 18 },
    ];
    const invHeader = is.getRow(1);
    invHeader.height = 30;
    invHeader.eachCell(cell => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8B5CF6' } };
      cell.font = { color: { argb: 'FFFFFFFF' }, bold: true, size: 12 };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    safeInvoices.forEach(inv => {
      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const row = is.addRow([
        sanitizeSpreadsheetCell(inv.invoiceNumber),
        sanitizeSpreadsheetCell(latest.invoiceDate),
        sanitizeSpreadsheetCell(latest.customerName || inv.customerName),
        sanitizeSpreadsheetCell(latest.customerContact || inv.customerContact),
        sanitizeSpreadsheetCell(cleanCityName(latest.customerCity || inv.customerCity || inv.city, latest.customerState || inv.customerState || inv.state)),
        sanitizeSpreadsheetCell(latest.customerState || inv.customerState),
        parseFloat(latest.totalAmount) || 0,
        parseFloat(latest.receivedAmount) || 0,
        sanitizeSpreadsheetCell(latest.paymentStatus || 'Pending'),
        sanitizeSpreadsheetCell(latest.deliveryStatus || '-'),
      ]);
      row.getCell(7).numFmt = '"₹"#,##0';
      row.getCell(8).numFmt = '"₹"#,##0';
      row.eachCell(cell => { cell.alignment = { vertical: 'middle', horizontal: 'left' }; });
    });
    is.views = [{ state: 'frozen', ySplit: 1 }];
  }

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  downloadBlobFile(blob, filename);
}
