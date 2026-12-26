import { useMemo, useState } from 'react';
import {
  Award, Settings2, Plus, Trash2, Calendar, ArrowUpDown,
  Check, AlertTriangle, Search, Download, CheckSquare, UserCheck, Eye, UserPlus, FileDown,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { getLocalYmd } from '../utils/dataConfig';
import {
  getSalesTeamMembers,
  getSalesPersonColor,
  parseInvoiceYmd,
  getAvailableInvoiceYears,
  computeYearBreakdown,
  computeSalespersonAnalytics,
  SALES_TEAM_COLORS,
  SALES_COLOR_LABELS,
} from '../utils/salesTeam';
import { sanitizeSpreadsheetCell } from '../utils/security';
import { downloadBlobFile, shareOrDownloadBlobFile } from '../utils/exportReports';
import SalesPersonSelector from '../components/SalesPersonSelector';
import MonthlySalesRepBreakdown from '../components/MonthlySalesRepBreakdown';

function getMonthBounds(offsetMonths = 0) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + offsetMonths;
  const start = new Date(y, m, 1);
  const end = new Date(y, m + 1, 0);
  return {
    from: getLocalYmd(start),
    to: getLocalYmd(end),
  };
}

export default function Commissions() {
  const {
    invoiceHistory,
    leads,
    customers,
    companySettings,
    saveSettings,
    updateInvoiceField,
    batchAssignSalesPerson,
    renameSalesPersonRecords,
    showBanner,
  } = useApp();
  const { openCustomer360, openInvoice } = useAppUI() || {};

  const teamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customers),
    [companySettings, invoiceHistory, leads, customers]
  );

  const commissionEnabled = companySettings?.commissionEnabled !== false;
  const commissionBasis = companySettings?.commissionBasis === 'billed' ? 'billed' : 'collected';
  const hasAnyCommissionRate = useMemo(
    () => commissionEnabled && teamMembers.some(m => (parseFloat(m.commissionPct) || 0) > 0),
    [commissionEnabled, teamMembers]
  );

  const availableYears = useMemo(() => {
    const yrs = getAvailableInvoiceYears(invoiceHistory);
    const curYr = String(new Date().getFullYear());
    if (!yrs.includes(curYr)) yrs.unshift(curYr);
    return yrs;
  }, [invoiceHistory]);

  const [period, setPeriod] = useState('all'); // all | this_year | last_year | this_month | last_month | last_90d | year | custom
  const [yearFilter, setYearFilter] = useState('all'); // all | YYYY
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [selectedRep, setSelectedRep] = useState('all'); // all | __unassigned__ | repNameLower
  const [typeFilter, setTypeFilter] = useState('confirmed'); // confirmed | quotes | all
  const [payFilter, setPayFilter] = useState('all');
  const [sortBy, setSortBy] = useState('date_desc'); // date_desc | date_asc | inv_desc | value_desc | comm_desc
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(60);

  // Team config editor
  const [showTeamEditor, setShowTeamEditor] = useState(false);
  const [teamDraft, setTeamDraft] = useState(null);
  const [commEnabledDraft, setCommEnabledDraft] = useState(true);
  const [basisDraft, setBasisDraft] = useState('collected');
  const [defaultRepDraft, setDefaultRepDraft] = useState('');
  const [savingTeam, setSavingTeam] = useState(false);

  // Bulk assignment
  const [selectedInvoices, setSelectedInvoices] = useState(() => new Set());
  const [bulkAssignee, setBulkAssignee] = useState('');
  const [bulkApplying, setBulkApplying] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const currentYear = String(new Date().getFullYear());
  const lastYear = String(new Date().getFullYear() - 1);

  const dateRange = useMemo(() => {
    if (yearFilter !== 'all') {
      return { from: `${yearFilter}-01-01`, to: `${yearFilter}-12-31` };
    }
    if (period === 'this_year') return { from: `${currentYear}-01-01`, to: `${currentYear}-12-31` };
    if (period === 'last_year') return { from: `${lastYear}-01-01`, to: `${lastYear}-12-31` };
    if (period === 'this_month') return getMonthBounds(0);
    if (period === 'last_month') return getMonthBounds(-1);
    if (period === 'last_90d') {
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - 90);
      return { from: getLocalYmd(start), to: getLocalYmd(end) };
    }
    if (period === 'custom') return { from: customFrom, to: customTo };
    return { from: '', to: '' };
  }, [yearFilter, period, customFrom, customTo, currentYear, lastYear]);

  const { memberStats, totals } = useMemo(() => computeSalespersonAnalytics({
    teamMembers,
    invoiceHistory,
    leads,
    commissionBasis,
    commissionEnabled,
    dateFrom: dateRange.from,
    dateTo: dateRange.to,
  }), [teamMembers, invoiceHistory, leads, commissionBasis, commissionEnabled, dateRange.from, dateRange.to]);

  const yearBreakdown = useMemo(() => computeYearBreakdown({
    invoiceHistory,
    teamMembers,
    commissionBasis,
    commissionEnabled,
    selectedRep,
  }), [invoiceHistory, teamMembers, commissionBasis, commissionEnabled, selectedRep]);

  const allLedgerRows = useMemo(() => {
    const out = [];
    memberStats.forEach(m => {
      m.invoices.forEach(inv => out.push({ ...inv, _repOwner: m.key }));
    });
    return out;
  }, [memberStats]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    let pool;
    if (selectedRep === '__unassigned__') {
      pool = allLedgerRows.filter(row => row._repOwner === '__unassigned__');
    } else if (selectedRep !== 'all') {
      pool = allLedgerRows.filter(row => row._repOwner === selectedRep);
    } else {
      const byInv = new Map();
      allLedgerRows.forEach(row => {
        const existing = byInv.get(row.invoiceNumber);
        if (!existing) {
          byInv.set(row.invoiceNumber, {
            ...row,
            totalAmt: row.fullTotalAmt ?? row.totalAmt,
            receivedAmt: row.fullReceivedAmt ?? row.receivedAmt,
            dueAmt: row.confirmed ? Math.max(0, (row.fullTotalAmt ?? row.totalAmt) - (row.fullReceivedAmt ?? row.receivedAmt)) : 0,
            sharePct: 100,
            coReps: [],
          });
        } else {
          existing.commissionAmt = Math.round(((existing.commissionAmt || 0) + (row.commissionAmt || 0)) * 100) / 100;
          existing.pendingCommissionAmt = Math.round(((existing.pendingCommissionAmt || 0) + (row.pendingCommissionAmt || 0)) * 100) / 100;
        }
      });
      pool = Array.from(byInv.values());
    }

    const list = pool.filter(row => {
      if (typeFilter === 'confirmed' && !row.confirmed) return false;
      if (typeFilter === 'quotes' && row.confirmed) return false;
      const ps = row.latest?.paymentStatus || 'Pending';
      if (payFilter !== 'all' && ps !== payFilter) return false;
      if (!q) return true;
      return (
        String(row.invoiceNumber || '').toLowerCase().includes(q)
        || String(row.customerName || '').toLowerCase().includes(q)
        || String(row.customerContact || '').includes(q)
        || String(row.salesPerson || '').toLowerCase().includes(q)
        || (row.latest?.items || []).some(it => String(it?.name || '').toLowerCase().includes(q))
      );
    });

    const getNum = (inv) => {
      const m = String(inv?.invoiceNumber || '').match(/(\d+)$/);
      return m ? parseInt(m[1], 10) : 0;
    };
    const getYmd = (inv) => inv.invYmd || parseInvoiceYmd(inv.latest?.invoiceDate || inv.invoiceDate, inv.createdAt) || '';

    return [...list].sort((a, b) => {
      if (sortBy === 'date_asc') {
        const cmp = getYmd(a).localeCompare(getYmd(b));
        if (cmp !== 0) return cmp;
        return getNum(a) - getNum(b);
      }
      if (sortBy === 'inv_desc') {
        const diff = getNum(b) - getNum(a);
        if (diff !== 0) return diff;
        return getYmd(b).localeCompare(getYmd(a));
      }
      if (sortBy === 'value_desc') {
        const diff = (b.totalAmt || 0) - (a.totalAmt || 0);
        if (diff !== 0) return diff;
        return getYmd(b).localeCompare(getYmd(a));
      }
      if (sortBy === 'comm_desc') {
        const diff = (b.commissionAmt || 0) - (a.commissionAmt || 0);
        if (diff !== 0) return diff;
        return (b.totalAmt || 0) - (a.totalAmt || 0);
      }
      // date_desc (Year / Date newest first)
      const cmp = getYmd(b).localeCompare(getYmd(a));
      if (cmp !== 0) return cmp;
      return getNum(b) - getNum(a);
    });
  }, [allLedgerRows, selectedRep, typeFilter, payFilter, search, sortBy]);

  const openEditor = (appendBlank = false) => {
    const base = teamMembers.filter(m => !m.isLegacy).map(m => ({
      ...m,
      commissionPct: m.commissionPct ? String(m.commissionPct) : '',
      originalName: m.name,
    }));
    if (appendBlank) {
      base.push({
        id: `rep_${Date.now()}`,
        name: '',
        commissionPct: '',
        color: SALES_TEAM_COLORS[base.length % SALES_TEAM_COLORS.length],
        active: true,
        originalName: '',
      });
    }
    setTeamDraft(base);
    setCommEnabledDraft(commissionEnabled);
    setBasisDraft(commissionBasis);
    setDefaultRepDraft(companySettings?.defaultSalesPerson || '');
    setShowTeamEditor(true);
  };

  const handleSaveTeam = async (e) => {
    e.preventDefault();
    if (!Array.isArray(teamDraft) || teamDraft.length === 0) return;
    setSavingTeam(true);
    try {
      const cleanedTeam = [];
      const seen = new Set();
      const renames = [];

      teamDraft.forEach((m, idx) => {
        const name = String(m?.name || '').trim();
        if (!name) return;
        const lower = name.toLowerCase();
        if (seen.has(lower)) return;
        seen.add(lower);
        const pct = parseFloat(m?.commissionPct);
        cleanedTeam.push({
          id: m?.id || `rep_${idx + 1}`,
          name,
          commissionPct: Number.isFinite(pct) && pct > 0 ? pct : 0,
          color: m?.color || SALES_TEAM_COLORS[idx % SALES_TEAM_COLORS.length],
          active: m?.active !== false,
        });
        if (m.originalName && m.originalName.trim().toLowerCase() !== lower) {
          renames.push([m.originalName.trim(), name]);
        }
      });

      if (cleanedTeam.length === 0) {
        showBanner('⚠️ Add at least one salesperson name.', 'warning');
        return;
      }

      for (const [oldName, newName] of renames) {
        await renameSalesPersonRecords(oldName, newName);
      }

      const resolvedDefault = cleanedTeam.some(m => m.name === defaultRepDraft && m.active !== false) ? defaultRepDraft : '';
      await saveSettings({
        ...companySettings,
        salesTeam: cleanedTeam,
        commissionEnabled: Boolean(commEnabledDraft),
        commissionBasis: basisDraft || 'collected',
        defaultSalesPerson: resolvedDefault,
      });

      showBanner(
        renames.length > 0
          ? '✅ Sales team updated & existing records renamed!'
          : '✅ Sales team settings saved!',
        'success'
      );
      setShowTeamEditor(false);
    } catch (err) {
      showBanner('❌ Save failed: ' + (err?.message || 'Error'), 'error');
    } finally {
      setSavingTeam(false);
    }
  };

  const handleBulkAssign = async () => {
    if (selectedInvoices.size === 0 || bulkApplying) return;
    setBulkApplying(true);
    try {
      const targetSp = bulkAssignee === '__clear__' ? '' : bulkAssignee;
      const res = await batchAssignSalesPerson({
        invoiceNumbers: Array.from(selectedInvoices),
        salesPerson: targetSp,
        linkMatchingLeadsAndCustomers: true,
      });
      setSelectedInvoices(new Set());
      showBanner(
        targetSp
          ? `✅ Assigned ${res.updatedInvoices} invoice(s) to ${targetSp} & linked clients!`
          : `✅ Cleared sales person on ${res.updatedInvoices} invoice(s).`,
        'success'
      );
    } catch (err) {
      showBanner('❌ Bulk assign failed: ' + (err?.message || 'Error'), 'error');
    } finally {
      setBulkApplying(false);
    }
  };

  const selectUnassignedRows = () => {
    const unassigned = new Set(
      filteredRows.filter(r => !r.salesPerson).map(r => r.invoiceNumber)
    );
    setSelectedInvoices(unassigned);
    if (unassigned.size === 0) {
      showBanner('✓ No unassigned invoices in current filter.', 'info');
    }
  };

  const toggleInvoiceSelect = (invNo) => {
    setSelectedInvoices(prev => {
      const next = new Set(prev);
      if (next.has(invNo)) next.delete(invNo);
      else next.add(invNo);
      return next;
    });
  };

  const exportCommissionCsv = () => {
    const header = [
      'Invoice Number', 'Year', 'Date', 'Type', 'Customer Name', 'Mobile', 'Sales Person(s)',
      'Share %', 'Order Total (Share)', 'Collected Amount (Share)', 'Balance Due (Share)', 'Payment Status',
      ...(commissionEnabled ? ['Commission Rate %', 'Earned Commission', 'Pending Commission'] : []),
      'Lead ID',
    ];
    const rows = filteredRows.map(r => [
      r.invoiceNumber,
      r.invYmd ? r.invYmd.slice(0, 4) : '',
      r.latest?.invoiceDate || '',
      r.confirmed ? 'Confirmed Order' : 'Proforma Quote',
      r.customerName || '',
      r.customerContact || '',
      r.salesPerson || 'Unassigned',
      `${r.sharePct || 100}%`,
      r.totalAmt,
      r.receivedAmt,
      r.dueAmt,
      r.latest?.paymentStatus || 'Pending',
      ...(commissionEnabled ? [r.commissionPct, r.commissionAmt, r.pendingCommissionAmt] : []),
      r.leadId || '',
    ]);
    const csv = [header, ...rows]
      .map(row => row.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    downloadBlobFile(
      new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
      `sales_team_report_${yearFilter !== 'all' ? `${yearFilter}_` : ''}${getLocalYmd()}.csv`
    );
    showBanner('📊 Sales Team CSV exported!', 'success');
  };

  const exportCommissionPdf = async () => {
    if (exportingPdf) return;
    setExportingPdf(true);
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const compName = companySettings?.name || 'IndiaMART CRM';
      const periodLabel = yearFilter !== 'all' ? `Year ${yearFilter}` : (period === 'all' ? 'All Time' : period);

      doc.setFillColor(16, 185, 129);
      doc.rect(0, 0, 210, 25, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(15);
      doc.text(`${compName} — Sales Team Payout Statement`, 14, 12);
      doc.setFontSize(9.5);
      doc.setFont('helvetica', 'normal');
      doc.text(`Period: ${periodLabel}  ·  Basis: ${commissionBasis}  ·  Generated: ${getLocalYmd()}`, 14, 19);

      // Summary box
      doc.setFillColor(241, 245, 249);
      doc.roundedRect(14, 31, 182, 16, 2, 2, 'F');
      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text(`Confirmed Billed: Rs. ${Math.round(totals.confirmedBilled).toLocaleString('en-IN')}`, 18, 38);
      doc.text(`Collected: Rs. ${Math.round(totals.collectedRevenue).toLocaleString('en-IN')}`, 82, 38);
      if (commissionEnabled) {
        doc.text(`Total Commission: Rs. ${Math.round(totals.earnedCommission).toLocaleString('en-IN')}`, 138, 38);
      }
      doc.setFont('helvetica', 'normal');
      doc.text(`Orders: ${totals.confirmedOrders}   |   Open Quotes: ${totals.openQuotes} (Rs. ${Math.round(totals.proformaTotal).toLocaleString('en-IN')})`, 18, 43.5);

      let y = 55;
      doc.setFillColor(15, 23, 42);
      doc.rect(14, y, 182, 8, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text('Sales Person', 17, y + 5.5);
      doc.text('Orders', 75, y + 5.5, { align: 'right' });
      doc.text('Billed (Rs.)', 110, y + 5.5, { align: 'right' });
      doc.text('Collected (Rs.)', 148, y + 5.5, { align: 'right' });
      doc.text(commissionEnabled ? 'Commission (Rs.)' : 'Rate %', 193, y + 5.5, { align: 'right' });
      y += 10;

      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'normal');
      memberStats.filter(m => !m.isUnassigned || m.confirmedOrders > 0 || m.openQuotes > 0).forEach((m, idx) => {
        if (y > 275) {
          doc.addPage();
          y = 18;
        }
        if (idx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(14, y - 4, 182, 7, 'F');
        }
        doc.text(String(m.name || 'Unassigned'), 17, y);
        doc.text(String(m.confirmedOrders), 75, y, { align: 'right' });
        doc.text(Math.round(m.confirmedBilled).toLocaleString('en-IN'), 110, y, { align: 'right' });
        doc.text(Math.round(m.collectedRevenue).toLocaleString('en-IN'), 148, y, { align: 'right' });
        doc.text(
          commissionEnabled
            ? `${Math.round(m.earnedCommission).toLocaleString('en-IN')} (${m.commissionPct || 0}%)`
            : `${m.commissionPct || 0}%`,
          193,
          y,
          { align: 'right' }
        );
        y += 7;
      });

      const blob = doc.output('blob');
      await shareOrDownloadBlobFile(
        blob,
        `Sales_Team_Statement_${yearFilter !== 'all' ? `${yearFilter}_` : ''}${getLocalYmd()}.pdf`,
        'Sales Team Payout Statement'
      );
      showBanner('📄 Sales Team Payout PDF exported!', 'success');
    } catch (err) {
      showBanner(`❌ PDF export failed: ${err?.message || 'Error'}`, 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  const activeTeamOptions = teamMembers.filter(m => m.active !== false);
  const filteredBilledTotal = filteredRows.reduce((s, r) => s + r.totalAmt, 0);
  const filteredCollectedTotal = filteredRows.reduce((s, r) => s + r.receivedAmt, 0);
  const filteredCommissionTotal = filteredRows.reduce((s, r) => s + r.commissionAmt, 0);

  return (
    <div className="page-section">
      <div className="dash-shell">
        {/* Header */}
        <div className="section-header">
          <div>
            <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Award size={22} style={{ color: 'var(--primary)' }} />
              <span>Sales Team{commissionEnabled ? ' & Commissions' : ''}</span>
            </h2>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Internal sales attribution &amp; yearly tracking (never printed on customer invoices · commission optional)
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" onClick={exportCommissionCsv}>
              <Download size={14} /> Export CSV
            </button>
            <button className="btn btn-secondary" onClick={exportCommissionPdf} disabled={exportingPdf}>
              <FileDown size={14} /> {exportingPdf ? 'Exporting...' : 'Export PDF'}
            </button>
            <button className="btn btn-secondary" onClick={() => openEditor(true)}>
              <UserPlus size={14} /> Add Sales Person
            </button>
            <button className="btn btn-primary" onClick={showTeamEditor ? () => setShowTeamEditor(false) : () => openEditor(false)}>
              <Settings2 size={14} /> {showTeamEditor ? 'Close Setup' : 'Manage Team'}
            </button>
          </div>
        </div>

        {/* Team Configuration Drawer */}
        {showTeamEditor && teamDraft && (
          <form onSubmit={handleSaveTeam} className="glass-card" style={{ marginBottom: '1.25rem', borderColor: 'rgba(16,185,129,0.35)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                <h3 style={{ margin: 0, fontSize: '0.98rem', color: 'var(--primary)' }}>Manage Sales Team &amp; Optional Commission</h3>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
                  Add as many salespeople as you need now or later. Commission % is completely optional (leave empty or 0 if not applicable).
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: '0.76rem', minHeight: 32, padding: '0.35rem 0.7rem' }}
                onClick={() => setTeamDraft(prev => [
                  ...prev,
                  {
                    id: `rep_${Date.now()}_${prev.length}`,
                    name: '',
                    commissionPct: '',
                    color: SALES_TEAM_COLORS[prev.length % SALES_TEAM_COLORS.length],
                    active: true,
                    originalName: '',
                  },
                ])}
              >
                <Plus size={13} /> Add Another Person
              </button>
            </div>

            {/* Optional Commission Master Toggle */}
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem',
              padding: '0.6rem 0.8rem', marginBottom: '0.85rem', borderRadius: '0.65rem',
              background: commEnabledDraft ? 'rgba(16,185,129,0.08)' : 'var(--bg-card2)',
              border: `1px solid ${commEnabledDraft ? 'rgba(16,185,129,0.3)' : 'var(--glass-border)'}`,
            }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-main)' }}>
                <input
                  type="checkbox"
                  checked={commEnabledDraft}
                  onChange={e => setCommEnabledDraft(e.target.checked)}
                />
                <span>Enable Commission % Tracking (Optional)</span>
              </label>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                {commEnabledDraft ? 'Commission calculated for reps with % > 0' : 'Sales attribution only — commissions hidden'}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginBottom: '1rem', maxHeight: 380, overflowY: 'auto' }}>
              {teamDraft.map((member, idx) => (
                <div
                  key={member.id || idx}
                  className="team-member-row-grid"
                  style={{
                    background: 'var(--bg-card2)',
                    border: '1px solid var(--glass-border)',
                    borderRadius: '0.65rem',
                    padding: '0.65rem 0.75rem',
                    opacity: member.active === false ? 0.65 : 1,
                  }}
                >
                  <div>
                    <label style={{ fontSize: '0.66rem', color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>NAME *</label>
                    <input
                      required
                      value={member.name}
                      onChange={e => setTeamDraft(prev => prev.map((m, i) => (i === idx ? { ...m, name: e.target.value } : m)))}
                      placeholder={`Sales Person ${idx + 1}`}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.66rem', color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>
                      {commEnabledDraft ? 'COMMISSION % (OPT)' : 'COMMISSION OFF'}
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      disabled={!commEnabledDraft}
                      placeholder="0 (Optional)"
                      value={member.commissionPct}
                      onChange={e => setTeamDraft(prev => prev.map((m, i) => (i === idx ? { ...m, commissionPct: e.target.value } : m)))}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.66rem', color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>COLOR</label>
                    <select
                      value={member.color}
                      onChange={e => setTeamDraft(prev => prev.map((m, i) => (i === idx ? { ...m, color: e.target.value } : m)))}
                    >
                      {SALES_TEAM_COLORS.map(c => (
                        <option key={c} value={c}>{SALES_COLOR_LABELS[c] || c}</option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 14 }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', color: 'var(--text-dim)', cursor: 'pointer', whiteSpace: 'nowrap' }} title="Uncheck to pause rep for new invoices while keeping past records">
                      <input
                        type="checkbox"
                        checked={member.active !== false}
                        onChange={e => setTeamDraft(prev => prev.map((m, i) => (i === idx ? { ...m, active: e.target.checked } : m)))}
                      />
                      Active
                    </label>
                    <button
                      type="button"
                      className="btn-icon"
                      style={{ color: '#ef4444' }}
                      disabled={teamDraft.length <= 1}
                      title="Remove member"
                      onClick={() => setTeamDraft(prev => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="form-row" style={{ gap: '0.75rem', marginBottom: '0.85rem' }}>
              {commEnabledDraft && (
                <div>
                  <label style={{ fontSize: '0.7rem', color: 'var(--text-dim)', display: 'block', marginBottom: 4, fontWeight: 700 }}>COMMISSION CALCULATION BASIS</label>
                  <select value={basisDraft} onChange={e => setBasisDraft(e.target.value)}>
                    <option value="collected">Collected / Received Amount (Paid money only — Recommended)</option>
                    <option value="billed">Total Confirmed Billed Amount (All confirmed orders)</option>
                  </select>
                </div>
              )}
              <div>
                <label style={{ fontSize: '0.7rem', color: 'var(--text-dim)', display: 'block', marginBottom: 4, fontWeight: 700 }}>DEFAULT SALES PERSON FOR NEW INVOICES</label>
                <select value={defaultRepDraft} onChange={e => setDefaultRepDraft(e.target.value)}>
                  <option value="">None (Pick per invoice or inherit from Lead/Client)</option>
                  {teamDraft.filter(m => m.name?.trim() && m.active !== false).map(m => (
                    <option key={m.id} value={m.name.trim()}>{m.name.trim()}</option>
                  ))}
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setShowTeamEditor(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={savingTeam}>
                <Check size={14} /> {savingTeam ? 'Saving...' : 'Save Sales Team'}
              </button>
            </div>
          </form>
        )}

        {/* Year & Period Filter Bar */}
        <div className="glass-card" style={{ marginBottom: '1.05rem', padding: '0.9rem 1.05rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem' }}>
            <div style={{ display: 'flex', gap: '0.38rem', flexWrap: 'wrap', alignItems: 'center', minWidth: 0 }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: '0.6rem', background: 'var(--bg-input)', border: '1px solid var(--glass-border)' }}>
                <Calendar size={13} style={{ color: 'var(--primary)', flexShrink: 0 }} />
                <select
                  value={yearFilter}
                  onChange={e => {
                    const yr = e.target.value;
                    setYearFilter(yr);
                    setPeriod(yr === 'all' ? 'all' : 'year');
                    setVisibleCount(60);
                  }}
                  style={{ width: 'auto', minWidth: 95, padding: '0.25rem 0.35rem', fontSize: '0.78rem', fontWeight: 700, border: 'none', background: 'transparent' }}
                  title="Filter by Year"
                >
                  <option value="all">All Years</option>
                  {availableYears.map(yr => (
                    <option key={yr} value={yr}>{yr}</option>
                  ))}
                </select>
              </div>

              {[
                { id: 'all', label: 'All Time' },
                { id: 'this_year', label: currentYear },
                { id: 'last_year', label: lastYear },
                { id: 'this_month', label: 'This Month' },
                { id: 'last_month', label: 'Last Month' },
                { id: 'last_90d', label: '90 Days' },
                { id: 'custom', label: 'Custom' },
              ].map(p => {
                const isActive = (p.id === 'this_year' && yearFilter === currentYear)
                  || (p.id === 'last_year' && yearFilter === lastYear)
                  || (yearFilter === 'all' && period === p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`tab-btn ${isActive ? 'active' : ''}`}
                    style={{ padding: '0.36rem 0.72rem', fontSize: '0.74rem' }}
                    onClick={() => {
                      if (p.id === 'this_year') {
                        setYearFilter(currentYear);
                        setPeriod('year');
                      } else if (p.id === 'last_year') {
                        setYearFilter(lastYear);
                        setPeriod('year');
                      } else {
                        setYearFilter('all');
                        setPeriod(p.id);
                      }
                      setVisibleCount(60);
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}

              {period === 'custom' && yearFilter === 'all' && (
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap', width: '100%', marginTop: 4 }}>
                  <input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)} style={{ width: 'auto', flex: '1 1 130px', padding: '0.3rem 0.55rem', fontSize: '0.76rem' }} />
                  <span style={{ color: 'var(--text-dim)', fontSize: '0.75rem' }}>to</span>
                  <input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)} style={{ width: 'auto', flex: '1 1 130px', padding: '0.3rem 0.55rem', fontSize: '0.76rem' }} />
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
              <span>
                Confirmed: <strong style={{ color: '#10b981' }}>₹{totals.confirmedBilled.toLocaleString('en-IN')}</strong>
              </span>
              {hasAnyCommissionRate && (
                <span style={{ color: 'var(--text-dim)' }}>
                  Comm ({commissionBasis === 'collected' ? 'Collected' : 'Billed'}): <strong style={{ color: '#f59e0b', fontSize: '0.88rem' }}>₹{totals.earnedCommission.toLocaleString('en-IN')}</strong>
                </span>
              )}
            </div>
          </div>

          {/* Clickable Year-Wise Breakdown Chips */}
          {yearBreakdown.length > 0 && (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--glass-border)' }}>
              <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-dim)', alignSelf: 'center', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Year-Wise:
              </span>
              {yearBreakdown.map(y => {
                const active = yearFilter === y.year;
                const clickable = y.year !== 'Unknown';
                return (
                  <button
                    key={y.year}
                    type="button"
                    disabled={!clickable}
                    onClick={() => {
                      if (!clickable) return;
                      if (active) { setYearFilter('all'); setPeriod('all'); }
                      else { setYearFilter(y.year); setPeriod('year'); }
                    }}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '0.3rem 0.65rem', borderRadius: '0.55rem', fontSize: '0.74rem',
                      cursor: clickable ? 'pointer' : 'default',
                      background: active ? 'rgba(16,185,129,0.18)' : 'var(--bg-card2)',
                      border: `1px solid ${active ? '#10b981' : 'var(--glass-border)'}`,
                      color: 'var(--text-main)',
                    }}
                  >
                    <strong style={{ color: active ? '#10b981' : '#38bdf8' }}>{y.year}</strong>
                    <span style={{ color: 'var(--text-dim)' }}>({y.confirmedOrders})</span>
                    <strong>₹{y.confirmedBilled.toLocaleString('en-IN')}</strong>
                    {hasAnyCommissionRate && y.earnedCommission > 0 && (
                      <span style={{ color: '#f59e0b', fontWeight: 700 }}>· ₹{y.earnedCommission.toLocaleString('en-IN')}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Per-Salesperson Scorecards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(275px, 100%), 1fr))', gap: '0.9rem', marginBottom: '1.15rem' }}>
          {memberStats.filter(m => !m.isUnassigned || m.invoices.length > 0 || m.assignedLeads > 0).map(m => {
            const filterKey = m.isUnassigned ? '__unassigned__' : m.key;
            const isSelected = selectedRep === filterKey;
            const showMemberComm = commissionEnabled && (m.commissionPct || 0) > 0;
            return (
              <div
                key={m.key}
                className="kpi-card"
                onClick={() => setSelectedRep(cur => (cur === filterKey ? 'all' : filterKey))}
                style={{
                  cursor: 'pointer',
                  borderTop: `3px solid ${m.color}`,
                  borderColor: isSelected ? m.color : undefined,
                  boxShadow: isSelected ? `0 0 0 1px ${m.color}, var(--shadow-card)` : undefined,
                  '--kpi-glow': `${m.color}24`,
                  opacity: m.active === false ? 0.72 : 1,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <div style={{
                      width: 34, height: 34, borderRadius: '50%',
                      background: `${m.color}24`, color: m.color,
                      border: `1px solid ${m.color}55`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontWeight: 800, fontSize: '0.9rem', flexShrink: 0,
                    }}>
                      {m.isUnassigned ? '?' : m.name[0]?.toUpperCase()}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: '0.98rem', color: 'var(--text-main)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {m.name} {m.active === false ? '(Inactive)' : ''}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                        {m.isUnassigned ? 'Needs attribution' : `${m.uniqueClients} client${m.uniqueClients !== 1 ? 's' : ''} · ${m.assignedLeads} lead${m.assignedLeads !== 1 ? 's' : ''}`}
                      </div>
                    </div>
                  </div>
                  {!m.isUnassigned ? (
                    showMemberComm ? (
                      <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: `${m.color}20`, color: m.color, border: `1px solid ${m.color}44`, flexShrink: 0 }}>
                        {m.commissionPct}% Comm
                      </span>
                    ) : (
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: `${m.color}18`, color: m.color, border: `1px solid ${m.color}38`, flexShrink: 0 }}>
                        {m.confirmedOrders} Orders
                      </span>
                    )
                  ) : (
                    <span style={{ fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: 'rgba(245,158,11,0.16)', color: '#fbbf24', border: '1px solid rgba(245,158,11,0.35)', flexShrink: 0 }}>
                      Old / Unlinked
                    </span>
                  )}
                </div>

                {!m.isUnassigned ? (
                  showMemberComm ? (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                        Earned Commission
                      </div>
                      <div style={{ fontSize: '1.6rem', fontWeight: 800, color: '#10b981', lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>
                        ₹{m.earnedCommission.toLocaleString('en-IN')}
                      </div>
                      {m.potentialCommission > 0 && (
                        <div style={{ fontSize: '0.7rem', color: '#f59e0b', marginTop: 2 }}>
                          +₹{m.potentialCommission.toLocaleString('en-IN')} pending collection
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                        Confirmed Billed Sales
                      </div>
                      <div style={{ fontSize: '1.6rem', fontWeight: 800, color: m.color, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>
                        ₹{m.confirmedBilled.toLocaleString('en-IN')}
                      </div>
                    </div>
                  )
                ) : (
                  <div style={{ marginTop: 4 }}>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                      Unassigned Billed
                    </div>
                    <div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#fbbf24', lineHeight: 1.15 }}>
                      ₹{m.confirmedBilled.toLocaleString('en-IN')}
                    </div>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.45rem', paddingTop: '0.55rem', borderTop: '1px solid var(--glass-border)', fontSize: '0.72rem' }}>
                  <div>
                    <div style={{ color: 'var(--text-dim)', fontSize: '0.62rem' }}>ORDERS ({m.confirmedOrders})</div>
                    <div style={{ fontWeight: 700, color: 'var(--text-main)', overflowWrap: 'anywhere' }}>₹{m.confirmedBilled.toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-dim)', fontSize: '0.62rem' }}>COLLECTED</div>
                    <div style={{ fontWeight: 700, color: '#10b981', overflowWrap: 'anywhere' }}>₹{m.collectedRevenue.toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-dim)', fontSize: '0.62rem' }}>QUOTES ({m.openQuotes})</div>
                    <div style={{ fontWeight: 700, color: '#a855f7', overflowWrap: 'anywhere' }}>₹{m.proformaTotal.toLocaleString('en-IN')}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Month-by-Month Sales & Who Sold How Much */}
        <MonthlySalesRepBreakdown
          invoiceHistory={invoiceHistory}
          teamMembers={teamMembers}
          commissionBasis={commissionBasis}
          commissionEnabled={commissionEnabled}
          yearFilter={yearFilter}
          onYearChange={yr => {
            setYearFilter(yr);
            setPeriod(yr === 'all' ? 'all' : 'year');
            setVisibleCount(60);
          }}
          selectedRep={selectedRep}
          onSelectRep={rep => {
            setSelectedRep(rep);
            setVisibleCount(60);
          }}
          activeMonthYm={period === 'custom' && customFrom?.length === 10 && customTo?.length === 10 && customFrom.slice(0, 7) === customTo.slice(0, 7) ? customFrom.slice(0, 7) : ''}
          onSelectMonth={ym => {
            const curYm = period === 'custom' && customFrom?.length === 10 && customTo?.length === 10 && customFrom.slice(0, 7) === customTo.slice(0, 7) ? customFrom.slice(0, 7) : '';
            if (curYm === ym) {
              setYearFilter('all');
              setPeriod('all');
              setCustomFrom('');
              setCustomTo('');
            } else {
              const [y, m] = ym.split('-').map(Number);
              const lastDay = new Date(y, m, 0).getDate();
              setYearFilter('all');
              setPeriod('custom');
              setCustomFrom(`${ym}-01`);
              setCustomTo(`${ym}-${String(lastDay).padStart(2, '0')}`);
            }
            setVisibleCount(60);
          }}
        />

        {/* Unassigned Warning & 1-click helper */}
        {totals.unassignedTotalCount > 0 && (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.65rem',
            padding: '0.75rem 1rem', marginBottom: '1rem', borderRadius: '0.85rem',
            background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.35)', fontSize: '0.78rem',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#fcd34d', minWidth: 0, flex: '1 1 220px' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>
                <strong>{totals.unassignedTotalCount}</strong> historical invoice(s) / quote(s) (<strong>{totals.unassignedConfirmedCount}</strong> confirmed: ₹{(memberStats.find(m => m.isUnassigned)?.confirmedBilled || 0).toLocaleString('en-IN')}) don&apos;t have a Sales Person assigned yet.
              </span>
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: '0.74rem', padding: '0.3rem 0.7rem', minHeight: 30 }}
                onClick={() => { setSelectedRep('__unassigned__'); setTypeFilter('all'); }}
              >
                Show Only Unassigned
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ fontSize: '0.74rem', padding: '0.3rem 0.7rem', minHeight: 30 }}
                onClick={() => {
                  setSelectedRep('__unassigned__');
                  setTypeFilter('all');
                  const ids = new Set(allLedgerRows.filter(r => !r.salesPerson).map(r => r.invoiceNumber));
                  setSelectedInvoices(ids);
                }}
              >
                <CheckSquare size={13} /> Select Unassigned ({totals.unassignedTotalCount})
              </button>
            </div>
          </div>
        )}

        {/* Filters & Bulk Attribution Bar */}
        <div className="glass-card" style={{ marginBottom: '1rem', padding: '0.9rem 1.05rem' }}>
          <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: selectedInvoices.size > 0 ? '0.75rem' : 0 }}>
            <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 0 }}>
              <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
              <input
                value={search}
                onChange={e => { setSearch(e.target.value); setVisibleCount(60); }}
                placeholder="Search invoice #, client, phone, product..."
                style={{ paddingLeft: '2rem' }}
              />
            </div>

            <select
              value={selectedRep}
              onChange={e => { setSelectedRep(e.target.value); setVisibleCount(60); }}
              style={{ width: 'auto', minWidth: 140, maxWidth: '100%', flex: '0 1 auto' }}
            >
              <option value="all">All Salespeople</option>
              {teamMembers.map(m => (
                <option key={m.key || m.name} value={m.name.toLowerCase()}>{m.name}</option>
              ))}
              <option value="__unassigned__">Unassigned Only</option>
            </select>

            <select
              value={typeFilter}
              onChange={e => { setTypeFilter(e.target.value); setVisibleCount(60); }}
              style={{ width: 'auto', minWidth: 140, maxWidth: '100%', flex: '0 1 auto' }}
            >
              <option value="confirmed">Confirmed Orders</option>
              <option value="quotes">Open Proforma Quotes</option>
              <option value="all">All Orders &amp; Quotes</option>
            </select>

            <select
              value={payFilter}
              onChange={e => { setPayFilter(e.target.value); setVisibleCount(60); }}
              style={{ width: 'auto', minWidth: 120, maxWidth: '100%', flex: '0 1 auto' }}
            >
              <option value="all">All Payments</option>
              <option value="Paid">Paid</option>
              <option value="Partial">Partial</option>
              <option value="Pending">Pending</option>
            </select>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: '100%' }}>
              <ArrowUpDown size={13} style={{ color: 'var(--text-dim)', flexShrink: 0 }} />
              <select
                value={sortBy}
                onChange={e => setSortBy(e.target.value)}
                style={{ width: 'auto', minWidth: 150, maxWidth: '100%', flex: '0 1 auto' }}
                title="Sort orders by year/date, invoice #, value, or commission"
              >
                <option value="date_desc">Year / Date (Newest First)</option>
                <option value="date_asc">Year / Date (Oldest First)</option>
                <option value="inv_desc">Invoice # (High → Low)</option>
                <option value="value_desc">Order Value (High → Low)</option>
                {hasAnyCommissionRate && <option value="comm_desc">Commission (High → Low)</option>}
              </select>
            </div>

            <button type="button" className="btn btn-secondary" style={{ fontSize: '0.76rem', minHeight: 36 }} onClick={selectUnassignedRows}>
              Select Unassigned
            </button>
          </div>

          {selectedInvoices.size > 0 && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap',
              padding: '0.6rem 0.75rem', borderRadius: '0.6rem',
              background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)',
            }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--primary)' }}>
                {selectedInvoices.size} invoice(s) selected
              </span>
              <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                <SalesPersonSelector
                  compact
                  value={bulkAssignee === '__clear__' ? '' : bulkAssignee}
                  onChange={val => setBulkAssignee(val || '__clear__')}
                  teamMembers={activeTeamOptions}
                  placeholder="Choose 1 or more reps..."
                />
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!bulkAssignee || bulkApplying}
                onClick={handleBulkAssign}
                style={{ fontSize: '0.76rem', minHeight: 32, padding: '0.35rem 0.85rem' }}
              >
                <UserCheck size={14} /> {bulkApplying ? 'Assigning...' : (bulkAssignee === '__clear__' ? 'Clear Attribution' : 'Assign & Link Clients')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setSelectedInvoices(new Set())}
                style={{ fontSize: '0.74rem', minHeight: 32, padding: '0.35rem 0.65rem' }}
              >
                Clear Selection
              </button>
            </div>
          )}
        </div>

        {/* Summary strip for filtered rows */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.65rem', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
          <span>
            Showing <strong style={{ color: 'var(--text-main)' }}>{Math.min(visibleCount, filteredRows.length)}</strong> of <strong style={{ color: 'var(--text-main)' }}>{filteredRows.length}</strong> record(s)
          </span>
          <div style={{ display: 'flex', gap: '0.9rem', flexWrap: 'wrap' }}>
            <span>Billed: <strong style={{ color: 'var(--text-main)' }}>₹{filteredBilledTotal.toLocaleString('en-IN')}</strong></span>
            <span>Collected: <strong style={{ color: '#10b981' }}>₹{filteredCollectedTotal.toLocaleString('en-IN')}</strong></span>
            {hasAnyCommissionRate && (
              <span>Commission: <strong style={{ color: '#f59e0b' }}>₹{filteredCommissionTotal.toLocaleString('en-IN')}</strong></span>
            )}
          </div>
        </div>

        {/* Mobile Cards */}
        <div className="mobile-only">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {filteredRows.length === 0 && (
              <div className="glass-card" style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-dim)' }}>No matching invoices</div>
            )}
            {filteredRows.slice(0, visibleCount).map(r => {
              const spColor = getSalesPersonColor(r.salesPerson, teamMembers);
              const ps = r.latest?.paymentStatus || 'Pending';
              return (
                <div key={r.invoiceNumber} className="glass-card" style={{ padding: '0.9rem', borderLeft: `4px solid ${spColor}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0, flex: '1 1 170px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <input
                          type="checkbox"
                          checked={selectedInvoices.has(r.invoiceNumber)}
                          onChange={() => toggleInvoiceSelect(r.invoiceNumber)}
                        />
                        <span
                          style={{ fontWeight: 800, color: 'var(--primary)', cursor: 'pointer' }}
                          onClick={() => openInvoice?.(r.invoiceNumber)}
                        >
                          {r.invoiceNumber}
                        </span>
                        <span style={{ fontSize: '0.65rem', padding: '1px 6px', borderRadius: 999, background: r.confirmed ? 'rgba(16,185,129,0.14)' : 'rgba(168,85,247,0.14)', color: r.confirmed ? '#10b981' : '#c084fc', fontWeight: 700 }}>
                          {r.confirmed ? 'Order' : 'Quote'}
                        </span>
                      </div>
                      <div
                        style={{ fontWeight: 700, fontSize: '0.9rem', marginTop: 4, cursor: 'pointer', overflowWrap: 'anywhere' }}
                        onClick={() => openCustomer360?.({ name: r.customerName, contact: r.customerContact })}
                      >
                        {r.customerName}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                        {r.latest?.invoiceDate || '—'} · {ps}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div style={{ fontWeight: 800, color: 'var(--text-main)' }}>
                        ₹{r.totalAmt.toLocaleString('en-IN')}
                        {r.sharePct < 100 && (
                          <span style={{ fontSize: '0.64rem', color: '#38bdf8', marginLeft: 4 }}>({r.sharePct}%)</span>
                        )}
                      </div>
                      {commissionEnabled && r.commissionPct > 0 && (
                        <div style={{ fontSize: '0.72rem', color: '#f59e0b', fontWeight: 700 }}>Comm: ₹{r.commissionAmt.toLocaleString('en-IN')}</div>
                      )}
                    </div>
                  </div>
                  <div style={{ marginTop: '0.6rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                      <SalesPersonSelector
                        compact
                        value={r.salesPerson}
                        onChange={val => {
                          updateInvoiceField(r.invoiceNumber, 'salesPerson', val);
                          showBanner(`${r.invoiceNumber} → ${val || 'Unassigned'}`, 'success');
                        }}
                        teamMembers={teamMembers}
                      />
                    </div>
                    <button className="btn btn-secondary" style={{ minHeight: 34, padding: '0.3rem 0.65rem', fontSize: '0.75rem' }} onClick={() => openInvoice?.(r.invoiceNumber)}>
                      <Eye size={13} /> View
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Desktop Table */}
        <div className="desktop-only table-wrapper compact-table">
          <table>
            <thead>
              <tr>
                <th style={{ width: 34 }}>
                  <input
                    type="checkbox"
                    checked={filteredRows.length > 0 && filteredRows.slice(0, visibleCount).every(r => selectedInvoices.has(r.invoiceNumber))}
                    onChange={e => {
                      if (e.target.checked) setSelectedInvoices(new Set(filteredRows.map(r => r.invoiceNumber)));
                      else setSelectedInvoices(new Set());
                    }}
                  />
                </th>
                <th>Invoice #</th>
                <th>Date</th>
                <th>Client</th>
                <th>Type</th>
                <th>Billed</th>
                <th>Collected</th>
                <th>Payment</th>
                {hasAnyCommissionRate && <th>Commission</th>}
                <th style={{ minWidth: 165 }}>Sales Person (Internal)</th>
                <th>View</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 && (
                <tr><td colSpan={hasAnyCommissionRate ? 11 : 10} style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-dim)' }}>No matching orders or quotes</td></tr>
              )}
              {filteredRows.slice(0, visibleCount).map(r => {
                const ps = r.latest?.paymentStatus || 'Pending';
                return (
                  <tr key={r.invoiceNumber}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedInvoices.has(r.invoiceNumber)}
                        onChange={() => toggleInvoiceSelect(r.invoiceNumber)}
                      />
                    </td>
                    <td style={{ fontWeight: 800, color: 'var(--primary)', cursor: 'pointer', whiteSpace: 'nowrap' }} onClick={() => openInvoice?.(r.invoiceNumber)}>
                      {r.invoiceNumber}
                    </td>
                    <td style={{ fontSize: '0.78rem', color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>{r.latest?.invoiceDate || '—'}</td>
                    <td>
                      <div style={{ fontWeight: 700, cursor: 'pointer' }} onClick={() => openCustomer360?.({ name: r.customerName, contact: r.customerContact })}>
                        {r.customerName}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>{r.customerContact || '—'}</div>
                    </td>
                    <td>
                      <span style={{
                        fontSize: '0.68rem', fontWeight: 700, padding: '2px 7px', borderRadius: 999,
                        background: r.confirmed ? 'rgba(16,185,129,0.14)' : 'rgba(168,85,247,0.14)',
                        color: r.confirmed ? '#10b981' : '#c084fc',
                      }}>
                        {r.confirmed ? 'Order' : 'Quote'}
                      </span>
                    </td>
                    <td style={{ fontWeight: 700 }}>
                      <div>₹{r.totalAmt.toLocaleString('en-IN')}</div>
                      {r.sharePct < 100 && (
                        <div style={{ fontSize: '0.64rem', color: '#38bdf8' }}>
                          {r.sharePct}% of ₹{(r.fullTotalAmt || r.totalAmt).toLocaleString('en-IN')}
                        </div>
                      )}
                    </td>
                    <td style={{ fontWeight: 700, color: '#10b981' }}>₹{r.receivedAmt.toLocaleString('en-IN')}</td>
                    <td>
                      <span style={{ fontWeight: 700, fontSize: '0.76rem', color: ps === 'Paid' ? '#10b981' : ps === 'Partial' ? '#f59e0b' : '#ef4444' }}>
                        {ps}
                      </span>
                    </td>
                    {hasAnyCommissionRate && (
                      <td>
                        <div style={{ fontWeight: 800, color: r.commissionAmt > 0 ? '#f59e0b' : 'var(--text-dim)' }}>
                          {r.commissionAmt > 0 || r.commissionPct > 0 ? `₹${r.commissionAmt.toLocaleString('en-IN')}` : '—'}
                        </div>
                        {r.commissionPct > 0 && (
                          <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)' }}>{r.commissionPct}%{r.sharePct < 100 ? ` on ${r.sharePct}%` : ''}</div>
                        )}
                      </td>
                    )}
                    <td>
                      <SalesPersonSelector
                        compact
                        value={r.salesPerson}
                        onChange={val => {
                          updateInvoiceField(r.invoiceNumber, 'salesPerson', val);
                          showBanner(`${r.invoiceNumber} assigned to ${val || 'Unassigned'}`, 'success');
                        }}
                        teamMembers={teamMembers}
                      />
                    </td>
                    <td>
                      <button
                        className="btn-icon"
                        style={{ color: 'var(--primary)', minWidth: 28, minHeight: 28 }}
                        title="View Invoice"
                        onClick={() => openInvoice?.(r.invoiceNumber)}
                      >
                        <Eye size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {filteredRows.length > visibleCount && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: '1.15rem' }}>
            <button className="btn btn-secondary" onClick={() => setVisibleCount(v => v + 60)}>
              Load More ({filteredRows.length - visibleCount} remaining)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
