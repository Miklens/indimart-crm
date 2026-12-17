import { useState, useMemo } from 'react';
import { UserCheck, ArrowRight, UserPlus, Check, X, Sparkles, Users } from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  getSalesTeamMembers,
  parseSalesPersons,
  formatSalesPersons,
  SALES_TEAM_COLORS,
} from '../utils/salesTeam';
import { findCustomerProfile } from '../utils/customerPricing';
import { useEscapeClose } from '../hooks/useModalBackHistory';

/**
 * First-step prompt shown whenever creating a new (or duplicated) invoice
 * from Leads, Lead Details, Customer 360, or Invoices -> Copy.
 */
export default function SalesPersonPromptModal({
  lead = null,
  customerName = '',
  customerContact = '',
  initialSalesPerson = '',
  subtitle = '',
  onConfirm,
  onClose,
}) {
  useEscapeClose(true, onClose);
  const { customers, leads, invoiceHistory, companySettings, saveSettings, showBanner } = useApp();

  const teamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customers),
    [companySettings, invoiceHistory, leads, customers]
  );
  const activeMembers = useMemo(
    () => teamMembers.filter(m => m.active !== false),
    [teamMembers]
  );

  const commissionEnabled = companySettings?.commissionEnabled !== false;

  const inheritedRep = useMemo(() => {
    const rawName = customerName || lead?.customerName || '';
    const rawContact = customerContact || lead?.contact || lead?.mobile || lead?.phone || '';
    const profile = findCustomerProfile(customers, { contact: rawContact, customerName: rawName, lead });
    const candidate = String(
      initialSalesPerson
      || lead?.salesPerson
      || profile?.salesPerson
      || companySettings?.defaultSalesPerson
      || ''
    ).trim();
    const parsed = parseSalesPersons(candidate);
    if (parsed.length === 0) return '';
    return formatSalesPersons(
      parsed.map(p => activeMembers.find(m => m.name.toLowerCase() === p.toLowerCase())?.name || p)
    );
  }, [initialSalesPerson, lead, customerName, customerContact, customers, companySettings?.defaultSalesPerson, activeMembers]);

  const [selectedReps, setSelectedReps] = useState(() => parseSalesPersons(inheritedRep));
  const selectedRepStr = formatSalesPersons(selectedReps);
  const sharePct = selectedReps.length > 1 ? Math.round((100 / selectedReps.length) * 10) / 10 : 100;

  const toggleRepSelection = (name) => {
    const low = name.toLowerCase();
    setSelectedReps(prev => (
      prev.some(r => r.toLowerCase() === low)
        ? prev.filter(r => r.toLowerCase() !== low)
        : [...prev, name]
    ));
  };
  const [addingRep, setAddingRep] = useState(false);
  const [newRepName, setNewRepName] = useState('');
  const [newRepPct, setNewRepPct] = useState('');
  const [savingRep, setSavingRep] = useState(false);

  const displayBuyer = customerName || lead?.customerName || 'New Invoice';

  const handleQuickAddRep = async (e) => {
    e.preventDefault();
    const cleanName = newRepName.trim();
    if (!cleanName || savingRep) return;
    setSavingRep(true);
    try {
      const existing = activeMembers.find(m => m.name.toLowerCase() === cleanName.toLowerCase());
      if (existing) {
        setSelectedReps(prev => (
          prev.some(r => r.toLowerCase() === existing.name.toLowerCase()) ? prev : [...prev, existing.name]
        ));
        setAddingRep(false);
        setNewRepName('');
        setNewRepPct('');
        return;
      }
      const baseTeam = teamMembers.filter(m => !m.isLegacy).map(m => ({ ...m }));
      const pct = parseFloat(newRepPct);
      const nextMember = {
        id: `rep_${Date.now()}`,
        name: cleanName,
        commissionPct: Number.isFinite(pct) && pct > 0 ? pct : 0,
        color: SALES_TEAM_COLORS[baseTeam.length % SALES_TEAM_COLORS.length],
        active: true,
      };
      await saveSettings({
        ...companySettings,
        salesTeam: [...baseTeam, nextMember],
      });
      setSelectedReps(prev => [...prev, cleanName]);
      setAddingRep(false);
      setNewRepName('');
      setNewRepPct('');
      showBanner(`✅ Added "${cleanName}" to Sales Team`, 'success');
    } catch (err) {
      showBanner('❌ Could not add rep: ' + (err?.message || 'Error'), 'error');
    } finally {
      setSavingRep(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      style={{ zIndex: 1150 }}
      onClick={e => e.target === e.currentTarget && onClose?.()}
    >
      <div className="modal-content" style={{ maxWidth: 480, padding: 0 }}>
        <div
          style={{
            padding: '1.1rem 1.25rem',
            borderBottom: '1px solid var(--glass-border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 10,
            background: 'linear-gradient(135deg, rgba(16,185,129,0.12) 0%, rgba(56,189,248,0.06) 100%)',
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: '1.02rem', fontWeight: 800, color: 'var(--text-main)' }}>
              <UserCheck size={18} style={{ color: 'var(--primary)', flexShrink: 0 }} />
              <span>Who is making this invoice?</span>
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', marginTop: 4, overflowWrap: 'anywhere' }}>
              For: <strong style={{ color: 'var(--text-main)' }}>{displayBuyer}</strong>
              {subtitle ? ` · ${subtitle}` : (lead?.id ? ` · ${lead.id}` : '')}
            </div>
          </div>
          <button type="button" className="btn-icon" onClick={onClose} title="Cancel">
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '1rem 1.25rem' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: '0.65rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <span>Select 1 or multiple reps (sale splits equally · internal only)</span>
            {inheritedRep && (
              <span style={{ color: '#10b981', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Sparkles size={11} /> Pre-selected: {inheritedRep}
              </span>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(185px, 100%), 1fr))', gap: '0.55rem', marginBottom: '0.65rem' }}>
            {activeMembers.map(m => {
              const isSelected = selectedReps.some(r => r.toLowerCase() === m.name.toLowerCase());
              return (
                <button
                  key={m.id || m.name}
                  type="button"
                  onClick={() => toggleRepSelection(m.name)}
                  onDoubleClick={() => onConfirm?.(m.name)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.65rem',
                    padding: '0.7rem 0.85rem',
                    borderRadius: '0.75rem',
                    cursor: 'pointer',
                    textAlign: 'left',
                    background: isSelected ? `${m.color}22` : 'var(--bg-card2)',
                    border: `1.5px solid ${isSelected ? m.color : 'var(--glass-border)'}`,
                    boxShadow: isSelected ? `0 0 0 1px ${m.color}, 0 6px 18px ${m.color}25` : 'none',
                    color: 'var(--text-main)',
                    transition: 'all 0.16s ease',
                    minWidth: 0,
                  }}
                >
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: '50%',
                      background: `${m.color}28`,
                      color: m.color,
                      border: `1px solid ${m.color}55`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 800,
                      fontSize: '0.86rem',
                      flexShrink: 0,
                    }}
                  >
                    {m.name[0]?.toUpperCase() || '?'}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.88rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {m.name}
                    </div>
                    {commissionEnabled && m.commissionPct > 0 && (
                      <div style={{ fontSize: '0.68rem', color: m.color, fontWeight: 700 }}>
                        {m.commissionPct}% commission
                      </div>
                    )}
                  </div>
                  {isSelected && <Check size={16} style={{ color: m.color, flexShrink: 0 }} />}
                </button>
              );
            })}
          </div>

          {selectedReps.length > 1 && (
            <div style={{
              marginBottom: '0.75rem',
              padding: '0.48rem 0.7rem',
              borderRadius: '0.6rem',
              background: 'rgba(16,185,129,0.12)',
              border: '1px solid rgba(16,185,129,0.32)',
              fontSize: '0.74rem',
              fontWeight: 700,
              color: '#10b981',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}>
              <Users size={14} style={{ flexShrink: 0 }} />
              <span>Shared across {selectedReps.length} reps — sale value &amp; commission split {sharePct}% each</span>
            </div>
          )}

          {!addingRep ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setAddingRep(true)}
              style={{ width: '100%', borderStyle: 'dashed', fontSize: '0.78rem', minHeight: 34, justifyContent: 'center', marginBottom: '0.85rem' }}
            >
              <UserPlus size={14} /> Add Another Sales Person
            </button>
          ) : (
            <form
              onSubmit={handleQuickAddRep}
              style={{
                background: 'var(--bg-card2)',
                border: '1px solid var(--glass-border)',
                borderRadius: '0.7rem',
                padding: '0.7rem',
                marginBottom: '0.85rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.5rem',
              }}
            >
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <input
                  value={newRepName}
                  onChange={e => setNewRepName(e.target.value)}
                  placeholder="New salesperson name *"
                  required
                  autoFocus
                  style={{ flex: '2 1 150px', fontSize: '0.82rem', padding: '0.45rem 0.65rem' }}
                />
                {commissionEnabled && (
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={newRepPct}
                    onChange={e => setNewRepPct(e.target.value)}
                    placeholder="% (Opt)"
                    style={{ flex: '1 1 80px', fontSize: '0.82rem', padding: '0.45rem 0.65rem' }}
                  />
                )}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.4rem' }}>
                <button type="button" className="btn btn-secondary" style={{ fontSize: '0.74rem', minHeight: 30, padding: '0.25rem 0.65rem' }} onClick={() => setAddingRep(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingRep || !newRepName.trim()} style={{ fontSize: '0.74rem', minHeight: 30, padding: '0.25rem 0.75rem' }}>
                  {savingRep ? 'Adding...' : 'Save & Select'}
                </button>
              </div>
            </form>
          )}

          <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', paddingTop: '0.75rem', borderTop: '1px solid var(--glass-border)' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onConfirm?.('')}
              style={{ fontSize: '0.78rem', minHeight: 36 }}
            >
              Skip (Unassigned)
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={selectedReps.length === 0}
              onClick={() => onConfirm?.(selectedRepStr)}
              style={{ flex: '1 1 170px', justifyContent: 'center' }}
            >
              Continue{selectedRepStr ? ` (${selectedReps.length > 1 ? `${selectedReps.length} reps · ${sharePct}% each` : selectedRepStr})` : ''} <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
