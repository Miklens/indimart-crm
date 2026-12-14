import { useMemo, useState } from 'react';
import { X, ShieldAlert, CheckCircle2, AlertTriangle, Wrench, Split, Link2Off, Tag, Users } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useModalBackHistory, useEscapeClose } from '../hooks/useModalBackHistory';
import { auditLeadIntegrity, buildRepairPlan } from '../utils/leadIntegrityRepair';

const CATEGORY_LABELS = {
  invoice_link: { label: 'Cross-Linked Invoice', icon: Link2Off, color: '#ef4444' },
  merged_lead_data: { label: 'Mixed Lead Data', icon: ShieldAlert, color: '#f59e0b' },
  split_remarks: { label: 'Merged Enquiries in Remarks', icon: Split, color: '#38bdf8' },
  rate_cleanup: { label: 'Duplicate Client Rates', icon: Tag, color: '#a855f7' },
  customer_profile: { label: 'Customer Profile Sync', icon: Users, color: '#10b981' },
  duplicate_lead: { label: 'Duplicate Lead', icon: AlertTriangle, color: '#f97316' },
};

export default function LeadRepairModal({ onClose }) {
  useModalBackHistory(true);
  const { leads, invoiceHistory, customers, companySettings, applyIntegrityRepairs, showBanner } = useApp();

  const auditResult = useMemo(() => {
    return auditLeadIntegrity({
      leads,
      invoiceHistory,
      customers,
      sellerMobile: companySettings?.mobile || '',
    });
  }, [leads, invoiceHistory, customers, companySettings?.mobile]);

  const [selectedIds, setSelectedIds] = useState(() =>
    auditResult.issues.filter(i => i.autoSelected).map(i => i.id)
  );
  const [filterCat, setFilterCat] = useState('all');
  const [applying, setApplying] = useState(false);
  useEscapeClose(true, () => {
    if (!applying) onClose();
  });
  const [resultSummary, setResultSummary] = useState(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const visibleIssues = useMemo(() => {
    if (filterCat === 'all') return auditResult.issues;
    return auditResult.issues.filter(i => i.category === filterCat);
  }, [auditResult.issues, filterCat]);

  const toggleItem = (id) => {
    setSelectedIds(prev => (
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    ));
  };

  const selectAllSafe = () => {
    setSelectedIds(auditResult.issues.filter(i => i.autoSelected).map(i => i.id));
  };

  const selectAllVisible = () => {
    setSelectedIds(visibleIssues.map(i => i.id));
  };

  const clearSelection = () => {
    setSelectedIds([]);
  };

  const handleApply = async () => {
    if (selectedIds.length === 0) {
      showBanner('⚠️ Select at least one issue to repair.', 'warning');
      return;
    }
    setApplying(true);
    try {
      const plan = buildRepairPlan(selectedIds, auditResult, { leads, invoiceHistory });
      const res = await applyIntegrityRepairs(plan);
      setResultSummary(res);
      setSelectedIds([]);
    } catch (err) {
      showBanner(`❌ Repair failed: ${err?.message || 'Unknown error'}`, 'error');
    } finally {
      setApplying(false);
    }
  };

  const categoryCounts = useMemo(() => {
    const counts = {};
    for (const iss of auditResult.issues) {
      counts[iss.category] = (counts[iss.category] || 0) + 1;
    }
    return counts;
  }, [auditResult.issues]);

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && !applying && onClose()}>
      <div className="modal-content" style={{ maxWidth: 780, maxHeight: '90dvh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShieldAlert size={20} color="#fbbf24" />
            <div>
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Audit & Fix Merged / Mismatched Leads</h2>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
                Scanned {auditResult.summary.totalLeadsScanned} leads, {auditResult.summary.totalInvoicesScanned} invoices, {auditResult.summary.totalCustomersScanned} customers
              </div>
            </div>
          </div>
          <button className="btn-icon" onClick={onClose} disabled={applying} title="Close">
            <X size={18} />
          </button>
        </div>

        <div style={{ overflowY: 'auto', flex: 1, paddingRight: 2 }}>
          {resultSummary && (
            <div style={{
              marginBottom: '0.85rem',
              padding: '0.75rem 0.9rem',
              borderRadius: '0.6rem',
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              color: '#34d399',
              fontSize: '0.82rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}>
              <CheckCircle2 size={17} />
              <span>
                Repairs saved: {resultSummary.updatedLeads} lead(s), {resultSummary.updatedInvoices} invoice(s), {resultSummary.createdLeads?.length || 0} split lead(s) created, {resultSummary.updatedCustomers} customer profile(s) synced
                {resultSummary.deletedLeads ? `, ${resultSummary.deletedLeads} duplicate merged` : ''}.
              </span>
            </div>
          )}

          {auditResult.issues.length === 0 ? (
            <div style={{
              padding: '2.25rem 1rem',
              textAlign: 'center',
              border: '1px dashed var(--glass-border)',
              borderRadius: '0.75rem',
              background: 'var(--bg-input)',
            }}>
              <CheckCircle2 size={36} color="#10b981" style={{ marginBottom: 10 }} />
              <div style={{ fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-main)' }}>
                All Leads, Invoices & Client Rates Are Clean!
              </div>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: 6 }}>
                No cross-linked invoices, corrupted totals, merged buyer remarks, or foreign product rates found.
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                <button
                  type="button"
                  className={`btn ${filterCat === 'all' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setFilterCat('all')}
                  style={{ fontSize: '0.74rem', padding: '0.3rem 0.65rem', minHeight: 30 }}
                >
                  All ({auditResult.issues.length})
                </button>
                {Object.entries(categoryCounts).map(([cat, count]) => {
                  const meta = CATEGORY_LABELS[cat] || { label: cat };
                  return (
                    <button
                      key={cat}
                      type="button"
                      className={`btn ${filterCat === cat ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setFilterCat(cat)}
                      style={{ fontSize: '0.74rem', padding: '0.3rem 0.65rem', minHeight: 30 }}
                    >
                      {meta.label} ({count})
                    </button>
                  );
                })}
              </div>

              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                marginBottom: '0.7rem',
                padding: '0.5rem 0.7rem',
                borderRadius: '0.55rem',
                background: 'var(--bg-input)',
                border: '1px solid var(--glass-border)',
              }}>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                  Selected: <strong style={{ color: 'var(--text-main)' }}>{selectedIds.length}</strong> of {auditResult.issues.length}
                </span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-secondary" onClick={selectAllSafe} style={{ fontSize: '0.72rem', padding: '0.25rem 0.55rem', minHeight: 28 }}>
                    Safe Auto-Fix ({auditResult.summary.autoFixCount})
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={selectAllVisible} style={{ fontSize: '0.72rem', padding: '0.25rem 0.55rem', minHeight: 28 }}>
                    Select Visible
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={clearSelection} style={{ fontSize: '0.72rem', padding: '0.25rem 0.55rem', minHeight: 28 }}>
                    Clear
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {visibleIssues.map(issue => {
                  const meta = CATEGORY_LABELS[issue.category] || { label: issue.category, icon: Wrench, color: '#94a3b8' };
                  const Icon = meta.icon;
                  const checked = selectedSet.has(issue.id);

                  return (
                    <label
                      key={issue.id}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 10,
                        padding: '0.7rem 0.8rem',
                        borderRadius: '0.6rem',
                        background: checked ? 'rgba(56, 189, 248, 0.08)' : 'var(--bg-input)',
                        border: `1px solid ${checked ? 'rgba(56, 189, 248, 0.4)' : 'var(--glass-border)'}`,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleItem(issue.id)}
                        style={{ marginTop: 3, width: 16, height: 16, accentColor: '#10b981', cursor: 'pointer', flexShrink: 0 }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 }}>
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: '0.66rem',
                            fontWeight: 700,
                            color: meta.color,
                            background: `${meta.color}1a`,
                            border: `1px solid ${meta.color}44`,
                            padding: '1px 6px',
                            borderRadius: 999,
                            textTransform: 'uppercase',
                          }}>
                            <Icon size={11} /> {meta.label}
                          </span>
                          <span style={{
                            fontSize: '0.64rem',
                            fontWeight: 700,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: issue.severity === 'high' ? 'rgba(239,68,68,0.16)' : issue.severity === 'medium' ? 'rgba(245,158,11,0.16)' : 'rgba(148,163,184,0.16)',
                            color: issue.severity === 'high' ? '#f87171' : issue.severity === 'medium' ? '#fbbf24' : 'var(--text-dim)',
                            textTransform: 'uppercase',
                          }}>
                            {issue.severity}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--text-main)' }}>
                          {issue.title}
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', marginTop: 3, lineHeight: 1.45 }}>
                          {issue.description}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div style={{
          display: 'flex',
          justifyContent: 'flex-end',
          gap: '0.6rem',
          marginTop: '0.9rem',
          paddingTop: '0.75rem',
          borderTop: '1px solid var(--glass-border)',
        }}>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={applying}>
            Close
          </button>
          {auditResult.issues.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleApply}
              disabled={applying || selectedIds.length === 0}
            >
              <Wrench size={15} />
              {applying ? 'Applying Repairs...' : `Apply Selected Fixes (${selectedIds.length})`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
