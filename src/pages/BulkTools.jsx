import { useState } from 'react';
import { MessageCircle, X, Upload, CheckCircle, Trash2, AlertTriangle, ShieldCheck, Layers, RefreshCw, FileText } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { DATA_CONFIG, getWhatsAppLink } from '../utils/dataConfig';
import { safeOpenExternalUrl } from '../utils/security';
import { fsSetLead } from '../services/firestoreService';

export default function BulkTools() {
  const { leads, messageTemplates, companySettings, updateLeadStatus, updateLead, deleteLead, showBanner, updateInvoiceField, invoiceHistory } = useApp();
  const [selected, setSelected] = useState(new Set());
  const [newStatus, setNewStatus] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [msgModal, setMsgModal] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState('');
  const STATUS_FILTERS = DATA_CONFIG.getStatusFilterOptions();
  const STATUS_OPTIONS = DATA_CONFIG.getSimpleStatusOptions();
  const [bulkMessage, setBulkMessage] = useState('');
  const [showInvalidPreview, setShowInvalidPreview] = useState(false);
  const [showStalePreview, setShowStalePreview] = useState(false);

  // 1-Click Merge All States
  const [isMergingAll, setIsMergingAll] = useState(false);
  const [mergeProgress, setMergeProgress] = useState('');

  const normalizeContact = (raw) => {
    if (!raw) return '';
    const digits = String(raw).replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
    return digits.slice(-10);
  };

  // ── Bulletproof Protection for Invoice-Linked & Manual Leads ────────────────
  const invoicedLeadIds = new Set(
    (invoiceHistory || []).map(inv => inv.leadId).filter(Boolean)
  );
  const invoicedContacts = new Set(
    (invoiceHistory || []).map(inv => normalizeContact(inv.customerContact)).filter(Boolean)
  );

  // A lead is strictly PROTECTED if it has an invoice or was created manually
  const isProtectedLead = (lead) => {
    if (!lead) return true;
    if (invoicedLeadIds.has(lead.id)) return true;
    const norm = normalizeContact(lead.contact);
    if (norm && invoicedContacts.has(norm)) return true;
    if (lead.source && lead.source !== 'IndiaMART Direct') return true;
    return false;
  };

  // Real 4 leads from Today (Aug 30)
  const TODAY_REAL_NAMES = ['ganesh', 'lingala vasudeva reddy', 'uttangi kariyappa', 'nrprajwal devru', 'prajwal devru'];

  // Helper to detect date banners or system text captured as buyer names
  const isDummyName = (name) => {
    if (!name) return true;
    const n = name.trim();
    return /^(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}/i.test(n) ||
           /^\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(n) ||
           n.toLowerCase().startsWith('contact added through');
  };

  const isDummyContact = (contact) => {
    if (!contact) return true;
    const digits = String(contact).replace(/\D/g, '');
    return digits === '0000000000' || digits === '0' || digits.length < 5;
  };

  // 1. Dummy/Invalid Leads (date headers & dummy phones) - NEVER includes invoice leads or manual leads
  const invalidLeads = leads.filter(l => 
    !isProtectedLead(l) && (isDummyContact(l.contact) || isDummyName(l.customerName))
  );

  // 2. Stale test leads from early buggy runs (30-08-2026) - NEVER includes invoice leads, today's 4 real leads, or manual leads
  const staleAug30Leads = leads.filter(l => {
    if (isProtectedLead(l)) return false;
    const d = String(l.date || '').trim();
    const isAug30 = d === '30-08-2026' || d === '2026-08-30';
    if (!isAug30) return false;
    const nameLower = (l.customerName || '').toLowerCase().trim();
    const isGenuineToday = TODAY_REAL_NAMES.some(rn => nameLower.includes(rn));
    return !isGenuineToday;
  });

  const handleCleanInvalidLeads = () => {
    if (!invalidLeads.length) return;
    if (!window.confirm(`Delete ${invalidLeads.length} dummy/invalid sync leads (e.g. date header banners and 0000000000)?\n\n🛡️ All leads with Invoices and your manual leads are 100% PROTECTED and will NOT be touched.`)) return;
    invalidLeads.forEach(l => deleteLead(l.id));
    showBanner(`🧹 Cleaned up ${invalidLeads.length} dummy leads!`, 'success');
  };

  const handleCleanStaleAug30Leads = () => {
    if (!staleAug30Leads.length) return;
    if (!window.confirm(`Delete ${staleAug30Leads.length} un-invoiced stale test leads from earlier test runs?\n\n🛡️ All leads with INVOICES, Today's 4 genuine leads, and manual leads are 100% PROTECTED and will NOT be touched.`)) return;
    staleAug30Leads.forEach(l => deleteLead(l.id));
    showBanner(`🧹 Cleaned up ${staleAug30Leads.length} stale test leads!`, 'success');
  };

  // Excel Recovery States
  const [fileLeads, setFileLeads] = useState([]);
  const [restoreStatus, setRestoreStatus] = useState('');
  const [isRestoring, setIsRestoring] = useState(false);

  const [masterSelections, setMasterSelections] = useState({});

  // Group leads by normalized contact numbers to find duplicates
  const groupedContacts = {};
  leads.forEach(l => {
    const norm = normalizeContact(l.contact);
    if (!norm || norm.length < 10 || norm === '0000000000') return;
    if (!groupedContacts[norm]) groupedContacts[norm] = [];
    groupedContacts[norm].push(l);
  });

  const duplicateGroups = Object.entries(groupedContacts)
    .filter(([, group]) => group.length > 1)
    .map(([contact, group]) => ({ contact, group }));

  const mergeSingleGroup = async (contact, group, prompt = false) => {
    // If one of the duplicate leads has an invoice attached, prioritize that lead as Master
    let masterLead = group.find(l => invoicedLeadIds.has(l.id));
    if (!masterLead) {
      masterLead = group.find(l => l.id === masterSelections[contact]);
    }
    if (!masterLead) {
      const realDateLead = group.find(l => l.date && !l.date.startsWith('2026-08-30') && l.date !== '30-08-2026');
      masterLead = realDateLead || group[0];
    }
    const duplicates = group.filter(l => l.id !== masterLead.id);
    if (!duplicates.length) return;

    if (prompt) {
      if (!window.confirm(`Are you sure you want to merge these duplicate leads into ${masterLead.customerName} (${masterLead.id})? This will combine products, remarks, and update invoices.`)) {
        return;
      }
    }

    try {
      const masterProds = masterLead.productList?.length 
        ? masterLead.productList 
        : [{ name: masterLead.product || 'IndiaMART Enquiry', qty: 1, price: masterLead.orderValue || 0, gst: '5', hsn: '' }];
      
      let mergedProducts = [...masterProds];
      duplicates.forEach(d => {
        const dProds = d.productList?.length 
          ? d.productList 
          : [{ name: d.product || 'IndiaMART Enquiry', qty: 1, price: d.orderValue || 0, gst: '5', hsn: '' }];
        mergedProducts = [...mergedProducts, ...dProds];
      });

      const uniqueProducts = [];
      const seenNames = new Set();
      mergedProducts.forEach(p => {
        const pName = (p.name || '').trim();
        if (!pName || pName === 'IndiaMART Enquiry') {
          if (!seenNames.has('IndiaMART Enquiry')) {
            uniqueProducts.push(p);
            seenNames.add('IndiaMART Enquiry');
          }
          return;
        }
        if (!seenNames.has(pName.toLowerCase())) {
          uniqueProducts.push(p);
          seenNames.add(pName.toLowerCase());
        }
      });

      const finalProducts = uniqueProducts.length ? uniqueProducts : masterProds;

      const newOrderValue = finalProducts.reduce((sum, p) => {
        const base = (parseFloat(p.price) || 0) * (parseFloat(p.qty) || 0);
        const tax = base * ((parseFloat(p.gst) || 0) / 100);
        return sum + base + tax;
      }, 0);

      const combinedRemarks = [
        masterLead.remarks,
        ...duplicates.map(d => d.remarks)
      ].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('\n---\n');

      let combinedHistory = [...(masterLead.history || [])];
      duplicates.forEach(d => {
        combinedHistory = [...combinedHistory, ...(d.history || [])];
      });
      combinedHistory.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
      combinedHistory.push({
        status: masterLead.status,
        timestamp: Date.now(),
        note: `Merged duplicate leads: ${duplicates.map(d => d.id).join(', ')}`
      });

      const bestDate = (masterLead.date && !masterLead.date.startsWith('2026-08-30') && masterLead.date !== '30-08-2026')
        ? masterLead.date
        : (duplicates.find(d => d.date && !d.date.startsWith('2026-08-30') && d.date !== '30-08-2026')?.date || masterLead.date);

      const updates = {
        date: bestDate,
        productList: finalProducts,
        product: finalProducts.map(p => p.name).join(', '),
        orderValue: parseFloat(newOrderValue.toFixed(2)),
        remarks: combinedRemarks,
        history: combinedHistory,
        city: masterLead.city || duplicates.find(d => d.city)?.city || '',
        state: masterLead.state || duplicates.find(d => d.state)?.state || '',
        gst: masterLead.gst || duplicates.find(d => d.gst)?.gst || '',
        source: masterLead.source || duplicates.find(d => d.source)?.source || 'IndiaMART Direct',
      };

      await updateLead(masterLead.id, updates);

      const deletedIds = new Set(duplicates.map(d => d.id));
      const linkedInvoices = invoiceHistory.filter(inv => deletedIds.has(inv.leadId));
      for (const inv of linkedInvoices) {
        await updateInvoiceField(inv.invoiceNumber, 'leadId', masterLead.id);
      }

      for (const d of duplicates) {
        await deleteLead(d.id);
      }

      if (prompt) {
        showBanner(`✅ Merged duplicate group into ${masterLead.id}!`, 'success');
      }
    } catch (err) {
      console.error(err);
      if (prompt) {
        showBanner(`❌ Merge failed: ${err.message}`, 'error');
      }
      throw err;
    }
  };

  const handleMerge = (contact, group) => mergeSingleGroup(contact, group, true);

  const handleMergeAllDuplicates = async () => {
    if (!duplicateGroups.length) return;
    if (!window.confirm(`⚡ Merge all ${duplicateGroups.length} duplicate groups automatically?\n\nThis will preserve all attached Invoices, combine all product enquiries, preserve genuine dates, and clean duplicates in 1 click.`)) {
      return;
    }

    setIsMergingAll(true);
    let count = 0;
    try {
      for (const { contact, group } of duplicateGroups) {
        count++;
        setMergeProgress(`Merging group ${count} of ${duplicateGroups.length} (${contact})...`);
        await mergeSingleGroup(contact, group, false);
      }
      showBanner(`🎉 Successfully merged all ${duplicateGroups.length} duplicate contact groups!`, 'success');
    } catch (err) {
      console.error(err);
      showBanner(`Merge stopped: ${err.message}`, 'error');
    } finally {
      setIsMergingAll(false);
      setMergeProgress('');
    }
  };

  const parseExcelDate = (val) => {
    if (!val) return '';
    if (val instanceof Date) {
      const day = String(val.getDate()).padStart(2, '0');
      const month = String(val.getMonth() + 1).padStart(2, '0');
      const year = val.getFullYear();
      return `${year}-${month}-${day}`;
    }
    const str = String(val).trim();
    const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmyMatch) {
      const day = dmyMatch[1].padStart(2, '0');
      const month = dmyMatch[2].padStart(2, '0');
      const year = dmyMatch[3];
      return `${year}-${month}-${day}`;
    }
    return str;
  };

  const handleExcelUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setRestoreStatus('Reading Excel file...');
    try {
      const ExcelJS = (await import('exceljs')).default;
      const arrayBuffer = await file.arrayBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(arrayBuffer);
      
      const worksheet = workbook.worksheets.find(w => w.name === 'Leads') || workbook.worksheets[0];
      if (!worksheet) {
        setRestoreStatus('❌ Error: No worksheets found in Excel file');
        return;
      }

      setRestoreStatus(`Parsing sheet "${worksheet.name}"...`);
      
      const parsedRows = [];
      worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === 1) return;
        const values = row.values;
        if (!values || values.length < 3) return;
        
        parsedRows.push({
          date: parseExcelDate(values[1]),
          id: String(values[2] || '').trim(),
          customerName: String(values[3] || '').trim(),
          contact: normalizeContact(values[4]),
          city: String(values[5] || '').trim(),
          state: String(values[6] || '').trim(),
          source: String(values[7] || 'IndiaMART Direct').trim(),
          gstNo: String(values[8] || '').trim(),
          productName: String(values[9] || '').trim(),
          qty: parseFloat(values[10]) || 1,
          unitPrice: parseFloat(values[11]) || 0,
          subtotal: parseFloat(values[12]) || 0,
          totalValue: parseFloat(values[13]) || 0,
          status: String(values[14] || 'New Enquiry').trim(),
          followUpDate: parseExcelDate(values[15]),
          lostReason: String(values[16] || '').trim(),
          remarks: String(values[17] || '').trim()
        });
      });

      if (parsedRows.length === 0) {
        setRestoreStatus('❌ Error: No lead rows found in the sheet');
        return;
      }

      const groupedLeads = {};
      parsedRows.forEach(row => {
        if (!row.id) return;
        if (!groupedLeads[row.id]) {
          groupedLeads[row.id] = {
            id: row.id,
            date: row.date,
            customerName: row.customerName,
            contact: row.contact,
            city: row.city,
            state: row.state,
            source: row.source,
            gst: row.gstNo,
            status: row.status,
            followUpDate: row.followUpDate,
            lostReason: row.lostReason,
            remarks: row.remarks,
            orderValue: 0,
            timestamp: Date.now(),
            productList: []
          };
        }
        
        groupedLeads[row.id].productList.push({
          name: row.productName || 'IndiaMART Enquiry',
          qty: row.qty,
          price: row.unitPrice,
          gst: '5',
          hsn: ''
        });
        groupedLeads[row.id].orderValue += row.subtotal || (row.qty * row.unitPrice) || 0;
      });

      const finalLeads = Object.values(groupedLeads);
      setFileLeads(finalLeads);
      setRestoreStatus(`✔️ Successfully loaded ${finalLeads.length} leads from Excel file. Review the preview below and click "Restore Leads" to save.`);
    } catch (err) {
      console.error(err);
      setRestoreStatus(`❌ Error parsing Excel: ${err.message}`);
    }
  };

  const handleRestoreSubmit = async () => {
    if (fileLeads.length === 0) return;
    setIsRestoring(true);
    setRestoreStatus(`Restoring ${fileLeads.length} leads to database...`);
    try {
      let successCount = 0;
      for (const lead of fileLeads) {
        await fsSetLead({
          ...lead,
          history: [{ status: lead.status, timestamp: Date.now(), note: 'Restored from Excel' }]
        });
        successCount++;
        setRestoreStatus(`Restoring leads... (${successCount}/${fileLeads.length})`);
      }
      setRestoreStatus(`✅ Successfully restored ${successCount} leads into your database!`);
      showBanner(`Restored ${successCount} leads from Excel backup!`, 'success');
      setFileLeads([]);
    } catch (err) {
      console.error(err);
      setRestoreStatus(`❌ Error writing to database: ${err.message}`);
    } finally {
      setIsRestoring(false);
    }
  };

  const filtered = leads.filter(l => {
    const s = search.toLowerCase();
    const matchS = !search || l.customerName?.toLowerCase().includes(s) || (l.contact || '').includes(s);
    const matchF = statusFilter === 'all' || DATA_CONFIG.getStatusGroupStatuses(statusFilter).includes(l.status);
    return matchS && matchF;
  });

  const toggleSelect = (id) => {
    setSelected(prev => {
      const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next;
    });
  };
  const selectAll = () => setSelected(new Set(filtered.map(l => l.id)));
  const clearAll = () => setSelected(new Set());
  const selectByStatus = (status) => setSelected(new Set(leads.filter(l => l.status === status).map(l => l.id)));

  const bulkUpdateStatus = () => {
    if (!newStatus || !selected.size) return;
    selected.forEach(id => updateLeadStatus(id, newStatus));
    showBanner(`✅ Updated ${selected.size} leads to "${newStatus}"`, 'success');
    setSelected(new Set()); setNewStatus('');
  };

  const bulkUpdateFollowUp = () => {
    if (!followUpDate || !selected.size) return;
    selected.forEach(id => updateLead(id, { followUpDate }));
    showBanner(`📅 Set follow-up date for ${selected.size} leads`, 'success');
    setSelected(new Set()); setFollowUpDate('');
  };

  const bulkDeleteLeads = () => {
    if (!selected.size) return;
    if (!window.confirm(`Are you sure you want to delete ${selected.size} selected leads?`)) return;
    selected.forEach(id => deleteLead(id));
    showBanner(`🗑️ Deleted ${selected.size} leads`, 'success');
    setSelected(new Set());
  };

  const loadTemplate = (tplId) => {
    setSelectedTemplate(tplId);
    const tpl = messageTemplates.find(t => t.id === tplId);
    if (tpl) setBulkMessage(tpl.content || tpl.message || '');
  };

  const sendBulkMessages = () => {
    if (!bulkMessage || !selected.size) return;
    const selectedLeads = leads.filter(l => selected.has(l.id));
    selectedLeads.forEach(lead => {
      const msg = bulkMessage
        .replace(/\{\{customerName\}\}/g, lead.customerName)
        .replace(/\{\{customer\}\}/g, lead.customerName)
        .replace(/\{\{product\}\}/g, lead.product || '')
        .replace(/\{\{orderValue\}\}/g, lead.orderValue || '')
        .replace(/\{\{city\}\}/g, lead.city || '')
        .replace(/\{\{company\}\}/g, companySettings.name || 'Company');
      safeOpenExternalUrl(getWhatsAppLink(lead.contact, msg));
    });
    showBanner(`📤 Opened WhatsApp for ${selectedLeads.length} leads`, 'success');
    setMsgModal(false);
  };

  return (
    <div className="page-section">
      <div className="section-header">
        <h2 className="section-title">⚡ Bulk Tools</h2>
        <span style={{ color: 'var(--text-dim)', fontSize: '0.8rem' }}>{selected.size} selected</span>
      </div>

      {/* ⚠️ Stale Aug 30 Test Leads Quick Cleaner */}
      {staleAug30Leads.length > 0 && (
        <div style={{ background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.3)', borderRadius: '0.6rem', padding: '1.25rem', marginBottom: '1.25rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <div style={{ fontWeight: 700, color: '#facc15', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <RefreshCw size={18} /> {staleAug30Leads.length} Stale "30-08-2026" Test Leads Detected
              </div>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: '4px' }}>
                These {staleAug30Leads.length} leads were saved with today's date during early test runs.
                <span style={{ color: '#10b981', marginLeft: '6px', fontWeight: 600 }}>
                  <ShieldCheck size={14} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                  All leads with Invoices, Today's 4 genuine leads, and manual leads are 100% PROTECTED.
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button 
                className="btn btn-secondary" 
                onClick={() => setShowStalePreview(!showStalePreview)}
                style={{ fontSize: '0.8rem', padding: '0.5rem 0.9rem' }}
              >
                {showStalePreview ? 'Hide List' : 'Preview List'}
              </button>
              <button 
                className="btn btn-warning" 
                onClick={handleCleanStaleAug30Leads}
                style={{ background: 'linear-gradient(135deg,#eab308,#ca8a04)', color: '#000', border: 'none', padding: '0.5rem 1.2rem', fontSize: '0.82rem', borderRadius: '0.4rem', cursor: 'pointer', fontWeight: 700, boxShadow: '0 4px 12px rgba(234,179,8,0.25)' }}
              >
                🧹 Clean {staleAug30Leads.length} Stale Leads
              </button>
            </div>
          </div>

          {showStalePreview && (
            <div style={{ marginTop: '1rem', maxHeight: '180px', overflowY: 'auto', background: 'rgba(0,0,0,0.3)', borderRadius: '6px', padding: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
              <table style={{ width: '100%', fontSize: '0.78rem', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ color: 'var(--text-dim)', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>ID</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Customer</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Contact</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Product</th>
                  </tr>
                </thead>
                <tbody>
                  {staleAug30Leads.map(l => (
                    <tr key={l.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                      <td style={{ padding: '4px 8px', color: 'var(--primary)' }}>{l.id}</td>
                      <td style={{ padding: '4px 8px', color: '#facc15' }}>{l.customerName}</td>
                      <td style={{ padding: '4px 8px' }}>{l.contact || 'None'}</td>
                      <td style={{ padding: '4px 8px', color: 'var(--text-dim)' }}>{l.product}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ⚠️ Invalid / Wrongly Synced Leads Quick Cleaner */}
      {invalidLeads.length > 0 && (
        <div style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', borderRadius: '0.6rem', padding: '1.25rem', marginBottom: '1.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <div style={{ fontWeight: 700, color: '#f87171', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <AlertTriangle size={18} /> {invalidLeads.length} Dummy / Invalid Synced Leads Detected
              </div>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: '4px' }}>
                Detected {invalidLeads.length} records with date header names (e.g. <code>July 20, 2026</code>) or dummy phone numbers.
                <span style={{ color: '#10b981', marginLeft: '6px', fontWeight: 600 }}>
                  <ShieldCheck size={14} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                  All leads with Invoices and manual leads are strictly PROTECTED.
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button 
                className="btn btn-secondary" 
                onClick={() => setShowInvalidPreview(!showInvalidPreview)}
                style={{ fontSize: '0.8rem', padding: '0.5rem 0.9rem' }}
              >
                {showInvalidPreview ? 'Hide List' : 'Preview List'}
              </button>
              <button 
                className="btn btn-danger" 
                onClick={handleCleanInvalidLeads}
                style={{ background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff', border: 'none', padding: '0.5rem 1.2rem', fontSize: '0.82rem', borderRadius: '0.4rem', cursor: 'pointer', fontWeight: 700, boxShadow: '0 4px 12px rgba(239,68,68,0.3)' }}
              >
                🧹 Clean {invalidLeads.length} Dummy Leads
              </button>
            </div>
          </div>

          {showInvalidPreview && (
            <div style={{ marginTop: '1rem', maxHeight: '180px', overflowY: 'auto', background: 'rgba(0,0,0,0.3)', borderRadius: '6px', padding: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
              <table style={{ width: '100%', fontSize: '0.78rem', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ color: 'var(--text-dim)', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>ID</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Customer Name / Header</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Contact</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Product</th>
                  </tr>
                </thead>
                <tbody>
                  {invalidLeads.map(l => (
                    <tr key={l.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                      <td style={{ padding: '4px 8px', color: 'var(--primary)' }}>{l.id}</td>
                      <td style={{ padding: '4px 8px', color: '#f87171' }}>{l.customerName}</td>
                      <td style={{ padding: '4px 8px' }}>{l.contact || 'None'}</td>
                      <td style={{ padding: '4px 8px', color: 'var(--text-dim)' }}>{l.product}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Quick action buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
        <button className="btn btn-primary" onClick={() => { if (!selected.size) { alert('Select leads first'); return; } setMsgModal(true); }}><MessageCircle size={14} /> Send Messages ({selected.size})</button>
        <button className="btn btn-danger" onClick={bulkDeleteLeads} disabled={!selected.size} style={{ background: '#ef4444', color: '#fff', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>🗑️ Delete Selected ({selected.size})</button>
      </div>

      {/* Bulk actions */}
      <div className="glass-card" style={{ marginBottom: '1.25rem' }}>
        <h4 style={{ marginBottom: '1rem', color: 'var(--text-dim)', fontSize: '0.8rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Bulk Actions</h4>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 4 }}>NEW STATUS</label>
            <select value={newStatus} onChange={e => setNewStatus(DATA_CONFIG.resolveStatusFromSimple(e.target.value))}>
              <option value="">Select status...</option>
              {STATUS_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </div>
          <button className="btn btn-primary" onClick={bulkUpdateStatus} disabled={!newStatus || !selected.size}>Update Status ({selected.size})</button>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 4 }}>SET FOLLOW-UP DATE</label>
            <input type="date" value={followUpDate} onChange={e => setFollowUpDate(e.target.value)} />
          </div>
          <button className="btn btn-primary" onClick={bulkUpdateFollowUp} disabled={!followUpDate || !selected.size}>Set Follow-Up ({selected.size})</button>
        </div>
      </div>

      {/* Duplicate Leads Merger with 1-Click Action */}
      <div className="glass-card" style={{ marginBottom: '1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h4 style={{ margin: 0, color: 'var(--text-dim)', fontSize: '0.85rem', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Layers size={16} style={{ color: 'var(--primary)' }} /> 🔍 Duplicate Contacts Merger
            </h4>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 3 }}>
              {duplicateGroups.length > 0
                ? `Found ${duplicateGroups.length} contact numbers with multiple duplicate leads.`
                : 'No duplicate phone numbers found in leads list.'}
            </div>
          </div>
          {duplicateGroups.length > 0 && (
            <button 
              className="btn btn-primary" 
              onClick={handleMergeAllDuplicates}
              disabled={isMergingAll}
              style={{
                background: 'linear-gradient(135deg,#10b981,#059669)',
                color: '#fff',
                fontWeight: 700,
                fontSize: '0.84rem',
                padding: '0.55rem 1.25rem',
                borderRadius: '0.45rem',
                boxShadow: '0 4px 14px rgba(16,185,129,0.35)',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                cursor: isMergingAll ? 'not-allowed' : 'pointer',
                opacity: isMergingAll ? 0.7 : 1
              }}
            >
              <span>⚡</span> {isMergingAll ? (mergeProgress || 'Merging in progress...') : `Merge All ${duplicateGroups.length} Duplicates in 1 Click`}
            </button>
          )}
        </div>

        {duplicateGroups.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '0.75rem' }}>
            {duplicateGroups.map(({ contact, group }) => {
              const currentMasterId = masterSelections[contact] || group[0].id;
              return (
                <div key={contact} style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid var(--glass-border)', borderRadius: '0.5rem', padding: '0.75rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontWeight: 700, color: 'var(--primary)', fontSize: '0.85rem' }}>📞 {contact}</span>
                      <span style={{ fontSize: '0.72rem', background: 'rgba(255,255,255,0.1)', padding: '2px 6px', borderRadius: 4 }}>{group.length} leads</span>
                    </div>
                    <button 
                      className="btn btn-primary" 
                      onClick={() => handleMerge(contact, group)}
                      disabled={isMergingAll}
                      style={{ fontSize: '0.75rem', padding: '0.3rem 0.7rem' }}
                    >
                      Merge into {currentMasterId}
                    </button>
                  </div>

                  <div className="table-wrapper" style={{ margin: 0 }}>
                    <table style={{ fontSize: '0.75rem' }}>
                      <thead>
                        <tr>
                          <th style={{ width: 60 }}>Master</th>
                          <th>Lead ID</th>
                          <th>Date</th>
                          <th>Customer</th>
                          <th>Product</th>
                          <th>Status</th>
                          <th>Value</th>
                          <th>Remarks</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.map(lead => {
                          const isMaster = lead.id === currentMasterId;
                          return (
                            <tr key={lead.id} style={{ background: isMaster ? 'rgba(16,185,129,0.08)' : undefined }}>
                              <td>
                                <input 
                                  type="radio" 
                                  name={`master_${contact}`} 
                                  checked={isMaster} 
                                  onChange={() => setMasterSelections(prev => ({ ...prev, [contact]: lead.id }))} 
                                />
                              </td>
                              <td style={{ fontWeight: 600, color: isMaster ? 'var(--primary)' : undefined }}>{lead.id}</td>
                              <td>{lead.date}</td>
                              <td style={{ fontWeight: 600 }}>{lead.customerName}</td>
                              <td>{lead.product}</td>
                              <td>
                                <span className="status-dot" style={{ background: DATA_CONFIG.getStatusColor(lead.status) }} />
                                {DATA_CONFIG.getSimpleStatusLabel(lead.status)}
                              </td>
                              <td style={{ fontWeight: 600 }}>₹{(lead.orderValue || 0).toLocaleString()}</td>
                              <td style={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={lead.remarks}>{lead.remarks}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Filters + quick select */}
      <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search..." style={{ flex: 1, minWidth: 150 }} />
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} style={{ minWidth: 160 }}>
          {STATUS_FILTERS.map(opt => (
            <option key={opt.id} value={opt.id}>{opt.label}</option>
          ))}
        </select>
        <button className="btn btn-secondary" onClick={selectAll}>Select All ({filtered.length})</button>
        <button className="btn btn-secondary" onClick={() => selectByStatus(DATA_CONFIG.resolveStatusFromSimple('Won'))}>Select Won</button>
        <button className="btn btn-secondary" onClick={() => selectByStatus(DATA_CONFIG.resolveStatusFromSimple('Quoted'))}>Select Quoted</button>
        <button className="btn btn-secondary" onClick={clearAll} style={{ color: '#ef4444' }}>✕ Clear</button>
      </div>

      <div className="table-wrapper">
        <table>
          <thead>
            <tr>
              <th style={{ width: 40 }}><input type="checkbox" checked={selected.size === filtered.length && filtered.length > 0} onChange={e => e.target.checked ? selectAll() : clearAll()} style={{ accentColor: 'var(--primary)' }} /></th>
              <th>Lead ID</th><th>Customer</th><th>Contact</th><th>Status</th><th>Value</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={6} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-dim)' }}>No leads found</td></tr>
            )}
            {filtered.map(l => (
              <tr key={l.id} style={{ background: selected.has(l.id) ? 'rgba(16,185,129,0.06)' : undefined }}>
                <td><input type="checkbox" checked={selected.has(l.id)} onChange={() => toggleSelect(l.id)} style={{ accentColor: 'var(--primary)' }} /></td>
                <td style={{ fontWeight: 700, color: 'var(--primary)' }}>{l.id}</td>
                <td style={{ fontWeight: 600 }}>{l.customerName}</td>
                <td style={{ color: 'var(--text-dim)', fontSize: '0.82rem' }}>{l.contact}</td>
                <td>
                  <span className="status-dot" style={{ background: DATA_CONFIG.getStatusColor(l.status) }} />
                  {DATA_CONFIG.getSimpleStatusLabel(l.status)}
                </td>
                <td style={{ fontWeight: 600 }}>₹{(l.orderValue || 0).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Bulk Message Modal */}
      {msgModal && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setMsgModal(false)}>
          <div className="modal-content" style={{ maxWidth: 600 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
              <h2 style={{ margin: 0 }}>Send Bulk Message</h2>
              <button className="btn-icon" onClick={() => setMsgModal(false)}><X size={18} /></button>
            </div>
            <div className="form-grid">
              <div className="form-group full-width">
                <label>Message Template or Custom</label>
                <select value={selectedTemplate} onChange={e => loadTemplate(e.target.value)} style={{ marginBottom: '0.75rem' }}>
                  <option value="">Custom Message</option>
                  {messageTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <textarea value={bulkMessage} onChange={e => setBulkMessage(e.target.value)} rows={5}
                  placeholder="Hi {{customer}}, your message here..." required
                  style={{ width: '100%', background: 'rgba(255,255,255,0.05)', color: 'white', border: '1px solid var(--glass-border)', borderRadius: '0.5rem', padding: '0.75rem', resize: 'vertical', fontFamily: 'inherit' }} />
                <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: '0.5rem' }}>
                  💡 Use <code>{'{{customer}}'}</code>, <code>{'{{product}}'}</code>, <code>{'{{city}}'}</code>, <code>{'{{orderValue}}'}</code> as placeholders<br />
                  Recipients: <strong style={{ color: 'var(--primary)' }}>{selected.size} leads</strong>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1.5rem' }}>
              <button className="btn btn-secondary" onClick={() => setMsgModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={sendBulkMessages} disabled={!bulkMessage || !selected.size}>
                <MessageCircle size={14} /> Send via WhatsApp ({selected.size})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
