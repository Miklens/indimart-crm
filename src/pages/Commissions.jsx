import { useMemo, useState } from 'react';
import {
  Award, Settings2, Plus, Trash2,
  Check, AlertTriangle, Search, Download, CheckSquare, UserCheck, Eye,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { getLocalYmd } from '../utils/dataConfig';
import {
  getSalesTeamMembers,
  getSalesPersonColor,
  computeSalespersonAnalytics,
  SALES_TEAM_COLORS,
} from '../utils/salesTeam';
import { sanitizeSpreadsheetCell } from '../utils/security';
import { downloadBlobFile } from '../utils/exportReports';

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

  const commissionBasis = companySettings?.commissionBasis === 'billed' ? 'billed' : 'collected';

  const [period, setPeriod] = useState('all'); // all | this_month | last_month | last_90d | custom
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [selectedRep, setSelectedRep] = useState('all'); // all | __unassigned__ | repNameLower
  const [typeFilter, setTypeFilter] = useState('confirmed'); // confirmed | quotes | all
  const [payFilter, setPayFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(60);

  // Team config editor
  const [showTeamEditor, setShowTeamEditor] = useState(false);
  const [teamDraft, setTeamDraft] = useState(null);
  const [basisDraft, setBasisDraft] = useState(null);
  const [defaultRepDraft, setDefaultRepDraft] = useState(null);
  const [savingTeam, setSavingTeam] = useState(false);

  // Bulk assignment
  const [selectedInvoices, setSelectedInvoices] = useState(() => new Set());
  const [bulkAssignee, setBulkAssignee] = useState('');
  const [bulkApplying, setBulkApplying] = useState(false);

  const dateRange = useMemo(() => {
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
  }, [period, customFrom, customTo]);

  const { memberStats, totals } = useMemo(() => computeSalespersonAnalytics({
    teamMembers,
    invoiceHistory,
    leads,
    commissionBasis,
    dateFrom: dateRange.from,
    dateTo: dateRange.to,
  }), [teamMembers, invoiceHistory, leads, commissionBasis, dateRange.from, dateRange.to]);

  const allLedgerRows = useMemo(() => {
    const out = [];
    memberStats.forEach(m => {
      m.invoices.forEach(inv => out.push(inv));
    });
    return out.sort((a, b) => {
      const ma = String(a.invoiceNumber || '').match(/(\d+)$/);
      const mb = String(b.invoiceNumber || '').match(/(\d+)$/);
      const diff = (mb ? parseInt(mb[1], 10) : 0) - (ma ? parseInt(ma[1], 10) : 0);
      if (diff !== 0) return diff;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
  }, [memberStats]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allLedgerRows.filter(row => {
      if (selectedRep === '__unassigned__') {
        if (row.salesPerson) return false;
      } else if (selectedRep !== 'all') {
        if (String(row.salesPerson || '').toLowerCase() !== selectedRep) return false;
      }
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
  }, [allLedgerRows, selectedRep, typeFilter, payFilter, search]);

  const openEditor = () => {
    setTeamDraft(teamMembers.filter(m => !m.isLegacy).map(m => ({ ...m, originalName: m.name })));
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
          commissionPct: Number.isFinite(pct) && pct >= 0 ? pct : 0,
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

      const resolvedDefault = cleanedTeam.some(m => m.name === defaultRepDraft) ? defaultRepDraft : '';
      await saveSettings({
        ...companySettings,
        salesTeam: cleanedTeam,
        commissionBasis: basisDraft || 'collected',
        defaultSalesPerson: resolvedDefault,
      });

      showBanner(
        renames.length > 0
          ? '✅ Sales team updated & existing records renamed!'
          : '✅ Sales team & commission rates saved!',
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
      'Invoice Number', 'Date', 'Type', 'Customer Name', 'Mobile', 'Sales Person',
      'Order Total', 'Collected Amount', 'Balance Due', 'Payment Status',
      'Commission Rate %', 'Earned Commission', 'Pending Commission', 'Lead ID',
    ];
    const rows = filteredRows.map(r => [
      r.invoiceNumber,
      r.latest?.invoiceDate || '',
      r.confirmed ? 'Confirmed Order' : 'Proforma Quote',
      r.customerName || '',
      r.customerContact || '',
      r.salesPerson || 'Unassigned',
      r.totalAmt,
      r.receivedAmt,
      r.dueAmt,
      r.latest?.paymentStatus || 'Pending',
      r.commissionPct,
      r.commissionAmt,
      r.pendingCommissionAmt,
      r.leadId || '',
    ]);
    const csv = [header, ...rows]
      .map(row => row.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    downloadBlobFile(
      new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
      `sales_commissions_${getLocalYmd()}.csv`
    );
    showBanner('📊 Commission report CSV exported!', 'success');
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
              <span>Sales Team &amp; Commissions</span>
            </h2>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Internal sales attribution &amp; incentive tracker (never printed or exported on customer invoices)
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" onClick={exportCommissionCsv}>
              <Download size={14} /> Export Commission CSV
            </button>
            <button className="btn btn-primary" onClick={showTeamEditor ? () => setShowTeamEditor(false) : openEditor}>
              <Settings2 size={14} /> {showTeamEditor ? 'Close Team Setup' : 'Manage Team & %'}
            </button>
          </div>
        </div>

        {/* Team Configuration Drawer */}
        {showTeamEditor && teamDraft && (
          <form onSubmit={handleSaveTeam} className="glass-card" style={{ marginBottom: '1.25rem', borderColor: 'rgba(16,185,129,0.35)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '0.98rem', color: 'var(--primary)' }}>Configure Sales Team &amp; Commission Rules</h3>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
                  Rename team members (renaming updates existing assigned invoices &amp; leads automatically) and set each person&apos;s commission %.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: '0.76rem', minHeight: 32, padding: '0.35rem 0.7rem' }}
                onClick={() => setTeamDraft(prev => [
                  ...prev,
                  {
                    id: `rep_${Date.now()}`,
                    name: '',
                    commissionPct: 2,
                    color: SALES_TEAM_COLORS[prev.length % SALES_TEAM_COLORS.length],
                    active: true,
                    originalName: '',
                  },
                ])}
              >
                <Plus size={13} /> Add Sales Person
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginBottom: '1rem' }}>
              {teamDraft.map((member, idx) => (
                <div
                  key={member.id || idx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(160px, 2fr) 120px 90px auto',
                    gap: '0.6rem',
                    alignItems: 'center',
                    background: 'var(--bg-card2)',
                    border: '1px solid var(--glass-border)',
                    borderRadius: '0.65rem',
                    padding: '0.6rem 0.75rem',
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
                    <label style={{ fontSize: '0.66rem', color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>COMMISSION %</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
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
                        <option key={c} value={c}>{c === '#10b981' ? 'Emerald' : c === '#38bdf8' ? 'Sky' : c === '#a855f7' ? 'Purple' : c === '#f59e0b' ? 'Amber' : c === '#ec4899' ? 'Pink' : 'Indigo'}</option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 14 }}>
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
              <div>
                <label style={{ fontSize: '0.7rem', color: 'var(--text-dim)', display: 'block', marginBottom: 4, fontWeight: 700 }}>COMMISSION CALCULATION BASIS</label>
                <select value={basisDraft} onChange={e => setBasisDraft(e.target.value)}>
                  <option value="collected">Collected / Received Amount (Paid money only — Recommended)</option>
                  <option value="billed">Total Confirmed Billed Amount (All confirmed orders)</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '0.7rem', color: 'var(--text-dim)', display: 'block', marginBottom: 4, fontWeight: 700 }}>DEFAULT SALES PERSON FOR NEW INVOICES</label>
                <select value={defaultRepDraft} onChange={e => setDefaultRepDraft(e.target.value)}>
                  <option value="">None (Pick per invoice or inherit from Lead/Client)</option>
                  {teamDraft.filter(m => m.name?.trim()).map(m => (
                    <option key={m.id} value={m.name.trim()}>{m.name.trim()}</option>
                  ))}
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setShowTeamEditor(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={savingTeam}>
                <Check size={14} /> {savingTeam ? 'Saving...' : 'Save Team & Rules'}
              </button>
            </div>
          </form>
        )}

        {/* Period Filter + Team Summary Strip */}
        <div className="glass-card" style={{ marginBottom: '1.15rem', padding: '0.9rem 1.15rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem' }}>
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
              {[
                { id: 'all', label: 'All Time' },
                { id: 'this_month', label: 'This Month' },
                { id: 'last_month', label: 'Last Month' },
                { id: 'last_90d', label: 'Last 90 Days' },
                { id: 'custom', label: 'Custom Dates' },
              ].map(p => (
                <button
                  key={p.id}
                  type="button"
                  className={`tab-btn ${period === p.id ? 'active' : ''}`}
                  style={{ padding: '0.38rem 0.78rem', fontSize: '0.76rem' }}
                  onClick={() => setPeriod(p.id)}
                >
                  {p.label}
                </button>
              ))}
              {period === 'custom' && (
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)} style={{ width: 'auto', padding: '0.3rem 0.55rem', fontSize: '0.76rem' }} />
                  <span style={{ color: 'var(--text-dim)', fontSize: '0.75rem' }}>to</span>
                  <input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)} style={{ width: 'auto', padding: '0.3rem 0.55rem', fontSize: '0.76rem' }} />
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
              <span style={{ color: 'var(--text-dim)' }}>
                Basis: <strong style={{ color: '#10b981' }}>{commissionBasis === 'collected' ? 'Collected Payments' : 'Total Billed'}</strong>
              </span>
              <span style={{ color: 'var(--text-dim)' }}>
                Total Commission Earned: <strong style={{ color: '#f59e0b', fontSize: '0.9rem' }}>₹{totals.earnedCommission.toLocaleString('en-IN')}</strong>
              </span>
            </div>
          </div>
        </div>

        {/* Per-Salesperson Scorecards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(275px, 100%), 1fr))', gap: '0.9rem', marginBottom: '1.15rem' }}>
          {memberStats.filter(m => !m.isUnassigned || m.invoices.length > 0 || m.assignedLeads > 0).map(m => {
            const filterKey = m.isUnassigned ? '__unassigned__' : m.key;
            const isSelected = selectedRep === filterKey;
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
                        {m.name}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                        {m.isUnassigned ? 'Needs attribution' : `${m.uniqueClients} client${m.uniqueClients !== 1 ? 's' : ''} · ${m.assignedLeads} lead${m.assignedLeads !== 1 ? 's' : ''}`}
                      </div>
                    </div>
                  </div>
                  {!m.isUnassigned ? (
                    <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: `${m.color}20`, color: m.color, border: `1px solid ${m.color}44`, flexShrink: 0 }}>
                      {m.commissionPct}% Comm
                    </span>
                  ) : (
                    <span style={{ fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: 'rgba(245,158,11,0.16)', color: '#fbbf24', border: '1px solid rgba(245,158,11,0.35)', flexShrink: 0 }}>
                      Old / Unlinked
                    </span>
                  )}
                </div>

                {!m.isUnassigned ? (
                  <div style={{ marginTop: 4 }}>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                      Earned Commission
                    </div>
                    <div style={{ fontSize: '1.65rem', fontWeight: 800, color: '#10b981', lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>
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
                      Unassigned Billed
                    </div>
                    <div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#fbbf24', lineHeight: 1.15 }}>
                      ₹{m.confirmedBilled.toLocaleString('en-IN')}
                    </div>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.45rem', paddingTop: '0.55rem', borderTop: '1px solid var(--glass-border)', fontSize: '0.72rem' }}>
                  <div>
                    <div style={{ color: 'var(--text-dim)', fontSize: '0.64rem' }}>CONFIRMED ({m.confirmedOrders})</div>
                    <div style={{ fontWeight: 700, color: 'var(--text-main)' }}>₹{m.confirmedBilled.toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-dim)', fontSize: '0.64rem' }}>COLLECTED</div>
                    <div style={{ fontWeight: 700, color: '#10b981' }}>₹{m.collectedRevenue.toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-dim)', fontSize: '0.64rem' }}>QUOTES ({m.openQuotes})</div>
                    <div style={{ fontWeight: 700, color: '#a855f7' }}>₹{m.proformaTotal.toLocaleString('en-IN')}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Unassigned Warning & 1-click helper */}
        {totals.unassignedTotalCount > 0 && (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.65rem',
            padding: '0.75rem 1rem', marginBottom: '1rem', borderRadius: '0.85rem',
            background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.35)', fontSize: '0.78rem',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#fcd34d' }}>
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
                <CheckSquare size={13} /> Select All Unassigned ({totals.unassignedTotalCount})
              </button>
            </div>
          </div>
        )}

        {/* Filters & Bulk Attribution Bar */}
        <div className="glass-card" style={{ marginBottom: '1rem', padding: '0.9rem 1.05rem' }}>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: selectedInvoices.size > 0 ? '0.75rem' : 0 }}>
            <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 180 }}>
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
              style={{ width: 'auto', minWidth: 155, flex: '0 1 auto' }}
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
              style={{ width: 'auto', minWidth: 155, flex: '0 1 auto' }}
            >
              <option value="confirmed">Confirmed Orders</option>
              <option value="quotes">Open Proforma Quotes</option>
              <option value="all">All Orders &amp; Quotes</option>
            </select>

            <select
              value={payFilter}
              onChange={e => { setPayFilter(e.target.value); setVisibleCount(60); }}
              style={{ width: 'auto', minWidth: 130, flex: '0 1 auto' }}
            >
              <option value="all">All Payments</option>
              <option value="Paid">Paid</option>
              <option value="Partial">Partial</option>
              <option value="Pending">Pending</option>
            </select>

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
              <select
                value={bulkAssignee}
                onChange={e => setBulkAssignee(e.target.value)}
                style={{ width: 'auto', minWidth: 180, flex: '0 1 auto', padding: '0.38rem 0.6rem', fontSize: '0.8rem' }}
              >
                <option value="">-- Choose Sales Person --</option>
                {activeTeamOptions.map(m => (
                  <option key={m.id} value={m.name}>{m.name} ({m.commissionPct}%)</option>
                ))}
                <option value="__clear__">Clear Attribution (Unassigned)</option>
              </select>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!bulkAssignee || bulkApplying}
                onClick={handleBulkAssign}
                style={{ fontSize: '0.76rem', minHeight: 32, padding: '0.35rem 0.85rem' }}
              >
                <UserCheck size={14} /> {bulkApplying ? 'Assigning...' : 'Assign & Link Clients'}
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
          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
            <span>Billed: <strong style={{ color: 'var(--text-main)' }}>₹{filteredBilledTotal.toLocaleString('en-IN')}</strong></span>
            <span>Collected: <strong style={{ color: '#10b981' }}>₹{filteredCollectedTotal.toLocaleString('en-IN')}</strong></span>
            <span>Commission: <strong style={{ color: '#f59e0b' }}>₹{filteredCommissionTotal.toLocaleString('en-IN')}</strong></span>
          </div>
        </div>

        {/* Mobile Cards */}
        <div className="mobile-only" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {filteredRows.length === 0 && (
            <div className="glass-card" style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-dim)' }}>No matching invoices</div>
          )}
          {filteredRows.slice(0, visibleCount).map(r => {
            const spColor = getSalesPersonColor(r.salesPerson, teamMembers);
            const ps = r.latest?.paymentStatus || 'Pending';
            return (
              <div key={r.invoiceNumber} className="glass-card" style={{ padding: '0.95rem', borderLeft: `4px solid ${spColor}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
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
                      style={{ fontWeight: 700, fontSize: '0.9rem', marginTop: 4, cursor: 'pointer' }}
                      onClick={() => openCustomer360?.({ name: r.customerName, contact: r.customerContact })}
                    >
                      {r.customerName}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                      {r.latest?.invoiceDate || '—'} · {ps}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontWeight: 800, color: 'var(--text-main)' }}>₹{r.totalAmt.toLocaleString('en-IN')}</div>
                    <div style={{ fontSize: '0.72rem', color: '#10b981', fontWeight: 700 }}>Comm: ₹{r.commissionAmt.toLocaleString('en-IN')}</div>
                  </div>
                </div>
                <div style={{ marginTop: '0.6rem', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <select
                    value={r.salesPerson}
                    onChange={e => {
                      updateInvoiceField(r.invoiceNumber, 'salesPerson', e.target.value);
                      showBanner(`${r.invoiceNumber} → ${e.target.value || 'Unassigned'}`, 'success');
                    }}
                    style={{ flex: 1, fontSize: '0.8rem', padding: '0.35rem 0.55rem' }}
                  >
                    <option value="">Unassigned</option>
                    {teamMembers.map(m => (
                      <option key={m.id || m.name} value={m.name}>{m.name} ({m.commissionPct}%)</option>
                    ))}
                  </select>
                  <button className="btn btn-secondary" style={{ minHeight: 34, padding: '0.3rem 0.65rem', fontSize: '0.75rem' }} onClick={() => openInvoice?.(r.invoiceNumber)}>
                    <Eye size={13} /> View
                  </button>
                </div>
              </div>
            );
          })}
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
                <th>Commission</th>
                <th style={{ minWidth: 165 }}>Sales Person (Internal)</th>
                <th>View</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 && (
                <tr><td colSpan={11} style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-dim)' }}>No matching orders or quotes</td></tr>
              )}
              {filteredRows.slice(0, visibleCount).map(r => {
                const spColor = getSalesPersonColor(r.salesPerson, teamMembers);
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
                    <td style={{ fontWeight: 700 }}>₹{r.totalAmt.toLocaleString('en-IN')}</td>
                    <td style={{ fontWeight: 700, color: '#10b981' }}>₹{r.receivedAmt.toLocaleString('en-IN')}</td>
                    <td>
                      <span style={{ fontWeight: 700, fontSize: '0.76rem', color: ps === 'Paid' ? '#10b981' : ps === 'Partial' ? '#f59e0b' : '#ef4444' }}>
                        {ps}
                      </span>
                    </td>
                    <td>
                      <div style={{ fontWeight: 800, color: r.commissionAmt > 0 ? '#f59e0b' : 'var(--text-dim)' }}>
                        ₹{r.commissionAmt.toLocaleString('en-IN')}
                      </div>
                      {r.commissionPct > 0 && (
                        <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)' }}>{r.commissionPct}%</div>
                      )}
                    </td>
                    <td>
                      <select
                        className="table-inline-select"
                        value={r.salesPerson}
                        onChange={e => {
                          updateInvoiceField(r.invoiceNumber, 'salesPerson', e.target.value);
                          showBanner(`${r.invoiceNumber} assigned to ${e.target.value || 'Unassigned'}`, 'success');
                        }}
                        style={{
                          fontWeight: 700,
                          color: spColor,
                          borderColor: r.salesPerson ? `${spColor}55` : undefined,
                        }}
                      >
                        <option value="">Unassigned</option>
                        {teamMembers.map(m => (
                          <option key={m.id || m.name} value={m.name}>{m.name}</option>
                        ))}
                      </select>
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
