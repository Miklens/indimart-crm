import { getLocalYmd } from './dataConfig';
import { findDuplicateLeadInList } from './deduplication';

const MAX_CSV_BYTES = 5 * 1024 * 1024;

/**
 * Quoted-field-aware CSV line parser supporting commas inside quotes and escaped quotes ("").
 */
export function parseCsvLine(line) {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

/**
 * Read a CSV file selected from an <input type="file"> and import deduplicated leads into CRM state.
 */
export function importLeadsFromCsvFile({ file, inputEl, existingLeads = [], addLead, showBanner }) {
  if (!file) return;
  if (file.size > MAX_CSV_BYTES) {
    showBanner('❌ CSV file too large (max 5 MB).', 'error');
    if (inputEl) inputEl.value = '';
    return;
  }

  const reader = new FileReader();
  reader.onerror = () => {
    showBanner('❌ Failed to read CSV file.', 'error');
    if (inputEl) inputEl.value = '';
  };

  reader.onload = (ev) => {
    try {
      const lines = String(ev.target?.result || '').split(/\r?\n/).filter(Boolean);
      if (lines.length < 2) {
        showBanner('⚠️ CSV file is empty or missing data rows.', 'warning');
        return;
      }

      const headers = parseCsvLine(lines[0]).map(h => h.replace(/"/g, '').trim().toLowerCase());
      let imported = 0;
      let merged = 0;
      const workingList = [...existingLeads];

      lines.slice(1).forEach(line => {
        const vals = parseCsvLine(line);
        const row = {};
        headers.forEach((h, i) => {
          row[h] = (vals[i] || '').replace(/^"|"$/g, '').trim();
        });
        if (!row.customername && !row['customer name']) return;

        const status = row.status || 'New Enquiry';
        const candidate = {
          customerName: row.customername || row['customer name'] || '',
          contact: row.contact || row.mobile || row.phone || '',
          product: row.product || '',
          city: row.city || '',
          state: row.state || '',
          date: row.date || getLocalYmd(),
          status,
          source: row.source || 'Other',
          orderValue: parseFloat(String(row.ordervalue || row['order value'] || row.value || 0).replace(/[^0-9.-]/g, '')) || 0,
          remarks: row.remarks || row.notes || '',
          followUpDate: row.followupdate || row['follow up date'] || '',
          productList: [],
          history: [{ status, timestamp: Date.now(), note: 'Imported from CSV' }],
        };

        const dupMatch = findDuplicateLeadInList(workingList, candidate);
        addLead(candidate, { silentDupBanner: true });
        if (dupMatch) {
          merged++;
        } else {
          workingList.push(candidate);
          imported++;
        }
      });

      showBanner(
        merged > 0
          ? `✅ Imported ${imported} new lead(s) & merged ${merged} duplicate(s) from CSV`
          : `✅ Imported ${imported} leads from CSV`,
        'success'
      );
    } finally {
      if (inputEl) inputEl.value = '';
    }
  };

  reader.readAsText(file);
}
