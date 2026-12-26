import { useMemo, useState } from 'react';
import { X, ArrowRight, Plus, Trash2, Building2, Wallet, AlertCircle, CheckCircle2, UserCheck } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useEscapeClose } from '../hooks/useModalBackHistory';
import { getLocalYmd } from '../utils/dataConfig';
import { getSalesTeamMembers } from '../utils/salesTeam';
import {
  COMPANY_ACCOUNT,
  DEDUCTION_REASONS,
  PAYMENT_MODES,
  summarizeInvoiceCashflow,
} from '../utils/paymentSettlement';
import { appConfirm } from '../utils/dialogBus';

export default function InvoiceCashflowModal({ invoiceNumber, onClose, initialTab, initialFromParty }) {
  useEscapeClose(true, onClose);
  const {
    invoiceHistory,
    leads,
    customers,
    companySettings,
    addInvoiceCashflowEntry,
    deleteInvoiceCashflowEntry,
    showBanner,
  } = useApp();

  const inv = useMemo(
    () => invoiceHistory.find(i => i.invoiceNumber === invoiceNumber) || null,
    [invoiceHistory, invoiceNumber]
  );
  const teamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customers),
    [companySettings, invoiceHistory, leads, customers]
  );
  const repNames = useMemo(
    () => teamMembers.map(m => m.name).filter(Boolean),
    [teamMembers]
  );

  const summary = useMemo(() => summarizeInvoiceCashflow(inv), [inv]);
  const defaultRep = repNames[0] || 'Sales Rep';
  const secondRep = repNames[1] || defaultRep;

  const [tab, setTab] = useState(initialTab || 'collection'); // 'collection' | 'handover' | 'settlement'
  const [date, setDate] = useState(() => getLocalYmd());
  const [fromParty, setFromParty] = useState(initialFromParty || (initialTab === 'collection' || !initialTab ? 'Customer' : defaultRep));
  const [toAccount, setToAccount] = useState(
    initialTab === 'settlement' ? COMPANY_ACCOUNT : (initialTab === 'handover' ? defaultRep : COMPANY_ACCOUNT)
  );
  const [amount, setAmount] = useState(() => {
    if (initialFromParty && summary.holderBalances[initialFromParty]) {
      return String(summary.holderBalances[initialFromParty]);
    }
    if (!initialTab || initialTab === 'collection') {
      return summary.customerBalanceDue > 0 ? String(summary.customerBalanceDue) : '';
    }
    return '';
  });
  const [mode, setMode] = useState('UPI');
  const [refNo, setRefNo] = useState('');
  const [deductionAmount, setDeductionAmount] = useState('');
  const [deductionReason, setDeductionReason] = useState('None');
  const [note, setNote] = useState('');

  if (!inv) return null;

  const switchTab = (nextTab, presetFrom, presetTo, presetAmt) => {
    setTab(nextTab);
    if (nextTab === 'collection') {
      setFromParty('Customer');
      setToAccount(presetTo || COMPANY_ACCOUNT);
      setAmount(presetAmt !== undefined ? String(presetAmt) : (summary.customerBalanceDue > 0 ? String(summary.customerBalanceDue) : ''));
    } else if (nextTab === 'handover') {
      const heldEntries = Object.entries(summary.holderBalances).filter(([, v]) => v > 0);
      const fromDefault = presetFrom || (heldEntries[0]?.[0]) || secondRep;
      const toDefault = presetTo || repNames.find(n => n !== fromDefault) || defaultRep;
      const amtDefault = presetAmt !== undefined ? presetAmt : (summary.holderBalances[fromDefault] || '');
      setFromParty(fromDefault);
      setToAccount(toDefault);
      setAmount(amtDefault ? String(amtDefault) : '');
    } else {
      const heldEntries = Object.entries(summary.holderBalances).filter(([, v]) => v > 0);
      const fromDefault = presetFrom || (heldEntries[0]?.[0]) || defaultRep;
      const amtDefault = presetAmt !== undefined ? presetAmt : (summary.holderBalances[fromDefault] || '');
      setFromParty(fromDefault);
      setToAccount(COMPANY_ACCOUNT);
      setAmount(amtDefault ? String(amtDefault) : '');
    }
    setDeductionAmount('');
    setDeductionReason('None');
    setNote('');
    setRefNo('');
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const numAmt = parseFloat(amount) || 0;
    const numDed = parseFloat(deductionAmount) || 0;
    if (numAmt <= 0 && numDed <= 0) {
      showBanner('⚠️ Enter a valid amount or deduction.', 'warning');
      return;
    }
    if (tab === 'handover' && fromParty === toAccount) {
      showBanner('⚠️ Sender and receiver cannot be the same person.', 'warning');
      return;
    }
    if (numDed > 0 && deductionReason === 'None' && !note.trim()) {
      showBanner('⚠️ Select a reason or add a note explaining why less was paid.', 'warning');
      return;
    }

    addInvoiceCashflowEntry(inv.invoiceNumber, {
      date: date || getLocalYmd(),
      type: tab,
      fromParty: tab === 'collection' ? 'Customer' : fromParty,
      toAccount: tab === 'settlement' ? COMPANY_ACCOUNT : toAccount,
      amount: numAmt,
      mode,
      refNo: refNo.trim(),
      deductionAmount: numDed,
      deductionReason: numDed > 0 ? (deductionReason === 'None' ? 'Courier / Transport Paid' : deductionReason) : 'None',
      note: note.trim(),
    });

    showBanner(
      tab === 'collection'
        ? `Recorded ₹${numAmt.toLocaleString('en-IN')} from Customer → ${toAccount}`
        : tab === 'handover'
          ? `Recorded handover ₹${numAmt.toLocaleString('en-IN')} (${fromParty} → ${toAccount})`
          : `Settled ₹${numAmt.toLocaleString('en-IN')} to Company Account`,
      'success'
    );
    setAmount('');
    setDeductionAmount('');
    setDeductionReason('None');
    setNote('');
    setRefNo('');
  };

  const activeHolders = Object.entries(summary.holderBalances).filter(([, v]) => v > 0);

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-content" style={{ maxWidth: 680, maxHeight: '92vh', overflowY: 'auto' }}>
        <div className="modal-header">
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: 7 }}>
              <Wallet size={18} style={{ color: 'var(--primary)' }} />
              <span>{inv.invoiceNumber} — Cashflow &amp; Settlement</span>
            </h2>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {inv.customerName || 'Customer'}{inv.customerContact ? ` · ${inv.customerContact}` : ''}
            </div>
          </div>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>

        {/* 4-Pill Reconciliation Summary */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(130px, 100%), 1fr))', gap: '0.55rem', marginBottom: '0.9rem' }}>
          <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
            <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Invoice Total</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800 }}>₹{summary.invoiceTotal.toLocaleString('en-IN')}</div>
          </div>
          <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
            <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Customer Paid</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>₹{summary.customerPaid.toLocaleString('en-IN')}</div>
            {summary.customerBalanceDue > 0 && (
              <div style={{ fontSize: '0.66rem', color: '#ef4444' }}>Due: ₹{summary.customerBalanceDue.toLocaleString('en-IN')}</div>
            )}
          </div>
          <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
            <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>In Company A/c</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#10b981' }}>₹{summary.settledToCompany.toLocaleString('en-IN')}</div>
            {summary.untrackedLegacyPaid > 0 && (
              <div style={{ fontSize: '0.64rem', color: '#fbbf24' }}>Legacy ₹{summary.untrackedLegacyPaid.toLocaleString('en-IN')}</div>
            )}
          </div>
          <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
            <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Held by Reps</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: summary.totalHeldByReps > 0 ? '#f59e0b' : '#10b981' }}>
              ₹{summary.totalHeldByReps.toLocaleString('en-IN')}
            </div>
            {summary.totalDeductions > 0 && (
              <div style={{ fontSize: '0.66rem', color: '#f59e0b' }}>Deducted: ₹{summary.totalDeductions.toLocaleString('en-IN')}</div>
            )}
          </div>
        </div>

        {/* Who is currently holding money + 1-click actions */}
        {activeHolders.length > 0 && (
          <div style={{
            padding: '0.65rem 0.85rem',
            marginBottom: '0.9rem',
            borderRadius: '0.7rem',
            background: 'rgba(245, 158, 11, 0.1)',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
          }}>
            <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#fbbf24', display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertCircle size={14} /> Pending Settlement to Company Account:
            </div>
            {activeHolders.map(([holder, amt]) => (
              <div key={holder} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: '0.8rem' }}>
                <span>
                  <strong style={{ color: 'var(--text-main)' }}>{holder}</strong> is holding{' '}
                  <strong style={{ color: '#fbbf24' }}>₹{amt.toLocaleString('en-IN')}</strong>
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {repNames.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ fontSize: '0.7rem', minHeight: 26, padding: '0.2rem 0.55rem' }}
                      onClick={() => switchTab('handover', holder, repNames.find(n => n !== holder), amt)}
                    >
                      <UserCheck size={12} /> Handover to Rep
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: '0.7rem', minHeight: 26, padding: '0.2rem 0.55rem' }}
                    onClick={() => switchTab('settlement', holder, COMPANY_ACCOUNT, amt)}
                  >
                    <Building2 size={12} /> Settle to Company
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Action Tabs */}
        <div style={{ display: 'flex', gap: '0.35rem', marginBottom: '0.85rem', flexWrap: 'wrap' }}>
          {[
            { id: 'collection', label: '1. Receive from Customer' },
            { id: 'handover', label: '2. Rep → Rep Handover' },
            { id: 'settlement', label: '3. Settle to Company' },
          ].map(t => (
            <button
              key={t.id}
              type="button"
              className={`tab-btn ${tab === t.id ? 'active' : ''}`}
              style={{ fontSize: '0.76rem', padding: '0.38rem 0.72rem' }}
              onClick={() => switchTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Add Cashflow Entry Form */}
        <form onSubmit={handleSubmit} className="glass-card" style={{ padding: '0.85rem', marginBottom: '1rem', background: 'var(--bg-card2)' }}>
          <div className="form-grid" style={{ gap: '0.65rem' }}>
            <div className="form-group">
              <label style={{ fontSize: '0.72rem' }}>Date</label>
              <input type="date" value={date} onChange={e => setDate(e.target.value)} required />
            </div>

            {tab === 'collection' ? (
              <div className="form-group">
                <label style={{ fontSize: '0.72rem' }}>Received Into (Who got the money?)</label>
                <select value={toAccount} onChange={e => setToAccount(e.target.value)}>
                  <option value={COMPANY_ACCOUNT}>🏢 Company Account (Direct)</option>
                  {repNames.map(name => (
                    <option key={name} value={name}>👤 {name}&apos;s Account / Cash</option>
                  ))}
                </select>
              </div>
            ) : tab === 'handover' ? (
              <>
                <div className="form-group">
                  <label style={{ fontSize: '0.72rem' }}>From Rep (Who collected)</label>
                  <select value={fromParty} onChange={e => setFromParty(e.target.value)}>
                    {repNames.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label style={{ fontSize: '0.72rem' }}>Handed Over To</label>
                  <select value={toAccount} onChange={e => setToAccount(e.target.value)}>
                    {repNames.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </div>
              </>
            ) : (
              <div className="form-group">
                <label style={{ fontSize: '0.72rem' }}>Paid By (From whose account?)</label>
                <select value={fromParty} onChange={e => setFromParty(e.target.value)}>
                  {repNames.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </div>
            )}

            <div className="form-group">
              <label style={{ fontSize: '0.72rem' }}>
                {tab === 'settlement' ? 'Amount Paid to Company (₹)' : 'Amount Received / Transferred (₹)'}
              </label>
              <input type="number" min="0" step="any" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" required />
            </div>

            <div className="form-group">
              <label style={{ fontSize: '0.72rem' }}>Payment Mode</label>
              <select value={mode} onChange={e => setMode(e.target.value)}>
                {PAYMENT_MODES.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>

            <div className="form-group">
              <label style={{ fontSize: '0.72rem' }}>UTR / Reference (Optional)</label>
              <input value={refNo} onChange={e => setRefNo(e.target.value)} placeholder="UPI Ref / Cheque / Cash" />
            </div>

            <div className="form-group">
              <label style={{ fontSize: '0.72rem' }}>Less Paid / Deduction (₹) <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>(Optional)</span></label>
              <input type="number" min="0" step="any" value={deductionAmount} onChange={e => setDeductionAmount(e.target.value)} placeholder="e.g. 450 courier" />
            </div>

            <div className="form-group">
              <label style={{ fontSize: '0.72rem' }}>Why Less? (Deduction Reason)</label>
              <select value={deductionReason} onChange={e => setDeductionReason(e.target.value)}>
                {DEDUCTION_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>

            <div className="form-group full-width">
              <label style={{ fontSize: '0.72rem' }}>Remarks / Explanation</label>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Paid ₹450 to VRL Transport, or Customer paid less for short weight" />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.75rem' }}>
            <button type="submit" className="btn btn-primary" style={{ fontSize: '0.8rem', minHeight: 34 }}>
              <Plus size={14} /> Save Entry
            </button>
          </div>
        </form>

        {/* Timeline History */}
        <div>
          <div style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.5rem' }}>
            Money Flow History ({summary.entries.length})
          </div>
          {summary.entries.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '1.25rem', color: 'var(--text-dim)', fontSize: '0.82rem', background: 'var(--bg-card2)', borderRadius: '0.65rem', border: '1px solid var(--glass-border)' }}>
              {summary.untrackedLegacyPaid > 0
                ? `Legacy payment of ₹${summary.untrackedLegacyPaid.toLocaleString('en-IN')} recorded without hop details. Add entries above to track who holds it & company settlement.`
                : 'No payment or settlement entries recorded yet.'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {summary.entries.map(e => {
                const isCompany = e.toAccount === COMPANY_ACCOUNT;
                return (
                  <div
                    key={e.id}
                    style={{
                      padding: '0.6rem 0.75rem',
                      borderRadius: '0.6rem',
                      background: 'var(--bg-card2)',
                      border: `1px solid ${isCompany ? 'rgba(16,185,129,0.3)' : 'var(--glass-border)'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: '0.82rem', fontWeight: 700 }}>
                        <span style={{ color: 'var(--text-dim)', fontSize: '0.72rem', fontWeight: 600 }}>{e.date || '—'}</span>
                        <span>{e.fromParty}</span>
                        <ArrowRight size={13} style={{ color: 'var(--primary)' }} />
                        <span style={{ color: isCompany ? '#10b981' : '#38bdf8' }}>
                          {isCompany ? '🏢 Company Account' : e.toAccount}
                        </span>
                        {isCompany && <CheckCircle2 size={13} style={{ color: '#10b981' }} />}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 2, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span>{e.mode || 'UPI'}</span>
                        {e.refNo && <span>Ref: {e.refNo}</span>}
                        {(parseFloat(e.deductionAmount) || 0) > 0 && (
                          <span style={{ color: '#fbbf24', fontWeight: 700 }}>
                            Less ₹{parseFloat(e.deductionAmount).toLocaleString('en-IN')} ({e.deductionReason})
                          </span>
                        )}
                        {e.note && <span style={{ color: 'var(--text-main)' }}>· {e.note}</span>}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <strong style={{ fontSize: '0.92rem', color: isCompany ? '#10b981' : '#38bdf8' }}>
                        ₹{(parseFloat(e.amount) || 0).toLocaleString('en-IN')}
                      </strong>
                      <button
                        type="button"
                        className="btn-icon"
                        style={{ color: '#ef4444', minWidth: 26, minHeight: 26 }}
                        title="Delete entry"
                        onClick={async () => {
                          if (await appConfirm({ title: 'Delete Cashflow Entry', message: 'Delete this cashflow entry?', confirmLabel: 'Delete', tone: 'danger' })) {
                            deleteInvoiceCashflowEntry(inv.invoiceNumber, e.id);
                          }
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
