import React, { useState, useEffect, useMemo, lazy, Suspense } from 'react';
import { Search, Trash2, Download, RefreshCw, Eye, Copy, MessageCircle, Plus, Bell, Wallet } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { getLocalYmd, normalizeDeliveryStatus, getWhatsAppLink } from '../utils/dataConfig';
import { sanitizeSpreadsheetCell, safeOpenExternalUrl } from '../utils/security';
import { downloadBlobFile } from '../utils/exportReports';
import { buildPaymentReminderMessage } from '../utils/paymentReminder';
import { computeGlobalCashflowSummary, summarizeInvoiceCashflow } from '../utils/paymentSettlement';
import { getSalesTeamMembers, getInvoiceSalesPerson, hasSalesPerson, parseInvoiceYmd } from '../utils/salesTeam';
import { createProductResolver } from '../utils/productIntelligence';
import { useModalBackHistory } from '../hooks/useModalBackHistory';
const InvoiceModal = lazy(() => import('../components/InvoiceModal'));
const InvoiceCashflowModal = lazy(() => import('../components/InvoiceCashflowModal'));
import LeadDetails from '../components/LeadDetails';
import SalesPersonSelector from '../components/SalesPersonSelector';

export default function Invoices() {
  const { invoiceHistory, leads, customers, products, companySettings, messageTemplates, updateInvoiceField, updateInvoicePayment, deleteInvoice, deleteInvoiceVersion, showBanner } = useApp();
  const { openCustomer360, pendingInvoiceNo, clearPendingInvoiceNo } = useAppUI();
  const [search, setSearch] = useState('');
  const [payFilter, setPayFilter] = useState('all');
  const [deliveryFilter, setDeliveryFilter] = useState('all');
  const [salesPersonFilter, setSalesPersonFilter] = useState('all');
  const productResolver = useMemo(
    () => createProductResolver({ products, leads, invoiceHistory }),
    [products, leads, invoiceHistory]
  );
  const teamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customers),
    [companySettings, invoiceHistory, leads, customers]
  );
  const [viewInvoice, setViewInvoice] = useState(null);
  const [duplicateInvoice, setDuplicateInvoice] = useState(null);
  const [newInvoiceOpen, setNewInvoiceOpen] = useState(false);
  const [viewLeadId, setViewLeadId] = useState(null);
  const [expandedVersions, setExpandedVersions] = useState(new Set());
  const [visibleCount, setVisibleCount] = useState(50);
  const [cashflowInvoiceNo, setCashflowInvoiceNo] = useState(null);
  const [showSettlementPanel, setShowSettlementPanel] = useState(false);
  const [heldByFilter, setHeldByFilter] = useState('all');
  const [settlementFilter, setSettlementFilter] = useState('all'); // 'all' | 'needs_settlement' | 'settled'

  const activeViewInvoice = useMemo(() => {
    if (viewInvoice) return viewInvoice;
    if (!pendingInvoiceNo) return null;
    const match = invoiceHistory.find(i => i.invoiceNumber === pendingInvoiceNo);
    if (!match) return null;
    return {
      ...match,
      _editMode: false,
      initialVersion: Math.max(0, (match.versions?.length || 1) - 1),
    };
  }, [viewInvoice, pendingInvoiceNo, invoiceHistory]);

  const restoreModalHistory = useModalBackHistory(Boolean(activeViewInvoice || duplicateInvoice || newInvoiceOpen || viewLeadId));

  // ── System Back Button / Gesture Navigation Listener ──
  useEffect(() => {
    const handleBack = (e) => {
      if (activeViewInvoice) {
        setViewInvoice(null);
        clearPendingInvoiceNo();
        if (duplicateInvoice || newInvoiceOpen || viewLeadId) restoreModalHistory();
        e.preventDefault();
      } else if (duplicateInvoice) {
        setDuplicateInvoice(null);
        if (newInvoiceOpen || viewLeadId) restoreModalHistory();
        e.preventDefault();
      } else if (newInvoiceOpen) {
        setNewInvoiceOpen(false);
        if (viewLeadId) restoreModalHistory();
        e.preventDefault();
      } else if (viewLeadId) {
        setViewLeadId(null);
        e.preventDefault();
      }
    };
    window.addEventListener('app:system-back', handleBack);
    return () => window.removeEventListener('app:system-back', handleBack);
  }, [activeViewInvoice, clearPendingInvoiceNo, duplicateInvoice, newInvoiceOpen, viewLeadId, restoreModalHistory]);

  const toggleVersions = (invNo) => setExpandedVersions(prev => {
    const next = new Set(prev);
    if (next.has(invNo)) next.delete(invNo); else next.add(invNo);
    return next;
  });

  const getInvNum = (inv) => {
    const m = inv.invoiceNumber?.match(/(\d+)$/);
    return m ? parseInt(m[1]) : 0;
  };

  const payCounts = useMemo(() => invoiceHistory.reduce((acc, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ps = latest.paymentStatus || 'Pending';
    acc.all++;
    if (ps === 'Paid') acc.Paid++;
    else if (ps === 'Partial') acc.Partial++;
    else acc.Pending++;
    return acc;
  }, { all: 0, Pending: 0, Partial: 0, Paid: 0 }), [invoiceHistory]);

  const deliveryCounts = useMemo(() => invoiceHistory.reduce((acc, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ds = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
    const ps = latest.paymentStatus || 'Pending';
    const rec = parseFloat(latest.receivedAmount) || 0;
    const hasPaid = ps === 'Paid' || ps === 'Partial' || rec > 0;
    acc.all++;
    if (ds === 'Pending') {
      if (hasPaid) acc.Pending++;
    } else {
      acc[ds] = (acc[ds] || 0) + 1;
    }
    return acc;
  }, { all: 0, Pending: 0, 'Material Dispatched': 0, 'Material Reached': 0 }), [invoiceHistory]);

  const globalCashflow = useMemo(
    () => computeGlobalCashflowSummary(invoiceHistory),
    [invoiceHistory]
  );

  const settlementCounts = useMemo(() => invoiceHistory.reduce((acc, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const received = parseFloat(latest?.receivedAmount) || 0;
    const cf = summarizeInvoiceCashflow(inv);
    acc.all++;
    if (received <= 0 && !cf.hasEntries) return acc;
    if (cf.totalHeldByReps > 0 || !cf.hasEntries || cf.settledToCompany <= 0) {
      acc.needs_settlement++;
    } else {
      acc.settled++;
    }
    return acc;
  }, { all: 0, needs_settlement: 0, settled: 0 }), [invoiceHistory]);

  const filtered = useMemo(() => invoiceHistory
    .filter(inv => {
      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const ps = latest.paymentStatus || 'Pending';
      const ds = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
      const rec = parseFloat(latest.receivedAmount) || 0;
      const hasPaid = ps === 'Paid' || ps === 'Partial' || rec > 0;
      if (payFilter !== 'all' && ps !== payFilter) return false;
      if (deliveryFilter !== 'all') {
        if (deliveryFilter === 'Pending' && !(ds === 'Pending' && hasPaid)) return false;
        if (deliveryFilter !== 'Pending' && ds !== deliveryFilter) return false;
      }
      const sp = getInvoiceSalesPerson(inv);
      if (salesPersonFilter !== 'all' && !hasSalesPerson(sp, salesPersonFilter)) return false;
      if (heldByFilter !== 'all' || settlementFilter !== 'all') {
        const cfSum = summarizeInvoiceCashflow(inv);
        const rec = parseFloat(latest.receivedAmount) || 0;
        if (heldByFilter !== 'all' && !(cfSum.holderBalances[heldByFilter] > 0)) return false;
        if (settlementFilter === 'needs_settlement') {
          if (rec <= 0 && !cfSum.hasEntries) return false;
          if (cfSum.hasEntries && cfSum.totalHeldByReps === 0 && cfSum.settledToCompany > 0) return false;
        } else if (settlementFilter === 'settled') {
          if (!(cfSum.hasEntries && cfSum.totalHeldByReps === 0 && cfSum.settledToCompany > 0)) return false;
        }
      }
      if (!search) return true;
      const s = search.toLowerCase();
      const name = (inv.customerName || '').toLowerCase();
      const contact = inv.customerContact || inv.contact || '';
      const city = (inv.customerCity || inv.city || '').toLowerCase();
      const leadId = (inv.leadId || '').toLowerCase();
      const itemNames = (latest.items || []).map(it => it?.name || '').join(' ').toLowerCase();
      const productMatched = (latest.items || []).some(it => productResolver.matchesQuery(it?.name, s, it?.linkedProduct));
      return inv.invoiceNumber.toLowerCase().includes(s) || name.includes(s) || contact.includes(s) || city.includes(s) || ps.toLowerCase().includes(s) || ds.toLowerCase().includes(s) || leadId.includes(s) || itemNames.includes(s) || sp.toLowerCase().includes(s) || productMatched;
    })
    .sort((a, b) => {
      const nd = getInvNum(b) - getInvNum(a);
      if (nd !== 0) return nd;
      return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    }), [invoiceHistory, payFilter, deliveryFilter, salesPersonFilter, heldByFilter, settlementFilter, search, productResolver]);

  const handlePaymentStatus = (invNo, val) => {
    const inv = invoiceHistory.find(i => i.invoiceNumber === invNo);
    if (!inv) return;
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const total = latest.totalAmount || 0;
    const received = val === 'Paid' ? total : val === 'Pending' ? 0 : (latest.receivedAmount || 0);
    updateInvoicePayment(invNo, received, total);
    showBanner(`Invoice ${invNo} payment → ${val}`, 'success');
  };

  const exportCSV = () => {
    const header = ['Invoice Number','Invoice Date','Customer Name','Contact','GST','City','State','Total Amount','Received Amount','Payment Status','Status'];
    const rows = invoiceHistory.map(inv => {
      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      return [inv.invoiceNumber, latest.invoiceDate || '', inv.customerName || '', inv.customerContact || '', inv.customerGst || '', inv.customerCity || '', inv.customerState || '', latest.totalAmount ?? '', latest.receivedAmount ?? '', latest.paymentStatus || '', latest.status || ''];
    });
    const csv = [header, ...rows].map(row => row.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    downloadBlobFile(blob, `invoices_${getLocalYmd()}.csv`);
  };

  const payColor = (ps) => ps === 'Paid' ? '#10b981' : ps === 'Partial' ? '#f59e0b' : '#ef4444';
  const formatCompactCity = (rawCity, rawState) => {
    const raw = String(rawCity || '').trim();
    if (!raw) return '—';
    const st = String(rawState || '').trim().toLowerCase();
    const parts = raw.split(',').map(p => p.trim()).filter(Boolean);
    const cleaned = parts
      .map(p => p.replace(/\b\d{6}\b/g, '').trim())
      .filter(p => {
        if (!p) return false;
        const l = p.toLowerCase();
        if (l === 'india' || l === st || /^(ka|tn|ap|ts|kl|mh|gj|rj|up|mp|dl|wb|pb|hr|br|or|as|jh|cg|uk|hp|ga)$/i.test(l)) return false;
        if (/^(karnataka|tamil nadu|andhra pradesh|telangana|kerala|maharashtra|gujarat|rajasthan|uttar pradesh|madhya pradesh)$/i.test(l)) return false;
        return true;
      });
    const lastSeg = (cleaned[cleaned.length - 1] || parts[parts.length - 1] || raw).trim();
    // If lastSeg still has a trailing state/pincode token after space (e.g. "Eswara Nagara KRISHNARAJANAGARA"), keep last 2 words max if > 24 chars
    if (lastSeg.length > 26) {
      const words = lastSeg.split(/\s+/).filter(Boolean);
      return words.slice(-2).join(' ');
    }
    return lastSeg || '—';
  };
  const getReceivedColor = (received, ps) => {
    const rec = parseFloat(received) || 0;
    if (rec <= 0) return 'var(--text-dim)';
    return ps === 'Paid' ? '#10b981' : '#f59e0b';
  };
  const getSettlementMeta = (inv, latest) => {
    const received = parseFloat(latest?.receivedAmount) || 0;
    const cf = summarizeInvoiceCashflow(inv);
    if (received <= 0 && !cf.hasEntries) {
      return { state: 'none', canSettle: false, label: 'Unpaid', color: '#ef4444', bg: 'rgba(239,68,68,0.1)', border: 'rgba(239,68,68,0.28)' };
    }
    if (cf.totalHeldByReps > 0) {
      const firstHolder = Object.entries(cf.holderBalances).find(([, v]) => v > 0);
      const label = firstHolder ? `Held: ${firstHolder[0]} ₹${Math.round(firstHolder[1]).toLocaleString('en-IN')}` : `Held ₹${Math.round(cf.totalHeldByReps).toLocaleString('en-IN')}`;
      return { state: 'held', canSettle: true, label, color: '#f59e0b', bg: 'rgba(245,158,11,0.14)', border: 'rgba(245,158,11,0.38)' };
    }
    if (cf.hasEntries && cf.settledToCompany > 0) {
      return { state: 'settled', canSettle: true, label: 'Settled ✓', color: '#10b981', bg: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.35)' };
    }
    return { state: 'untracked', canSettle: true, label: 'Needs Settlement', color: '#f59e0b', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.35)' };
  };
  const todayMs = useMemo(() => new Date(`${getLocalYmd()}T12:00:00`).getTime(), []);
  const getOpenAgeDays = (inv, latest) => {
    if ((latest?.paymentStatus || 'Pending') === 'Paid') return 0;
    const ymd = parseInvoiceYmd(latest?.invoiceDate || inv?.invoiceDate, inv?.createdAt);
    if (!ymd) return 0;
    const diff = Math.floor((todayMs - new Date(`${ymd}T12:00:00`).getTime()) / 86400000);
    return diff >= 7 ? diff : 0;
  };

  const filteredSummary = useMemo(() => {
    let confirmedBilled = 0;
    let confirmedCount = 0;
    let confirmedDue = 0;
    let openQuotesTotal = 0;
    let quoteCount = 0;
    let received = 0;
    let settledToCompany = 0;
    let heldByReps = 0;
    let repDeductions = 0;

    filtered.forEach(inv => {
      const lat = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const tot = parseFloat(lat?.totalAmount) || 0;
      const rec = parseFloat(lat?.receivedAmount) || 0;
      const ps = lat?.paymentStatus || 'Pending';
      const isConfirmed = ps === 'Paid' || ps === 'Partial' || rec > 0;
      const cf = summarizeInvoiceCashflow(inv);

      received += rec;
      settledToCompany += cf.settledToCompany || 0;
      heldByReps += cf.totalHeldByReps || 0;
      repDeductions += cf.repDeductions || 0;

      if (isConfirmed) {
        confirmedCount++;
        confirmedBilled += tot;
        confirmedDue += cf.customerBalanceDue ?? Math.max(0, tot - rec);
      } else {
        quoteCount++;
        openQuotesTotal += tot;
      }
    });

    return {
      count: filtered.length,
      confirmedCount,
      quoteCount,
      confirmedBilled: Math.round(confirmedBilled),
      openQuotesTotal: Math.round(openQuotesTotal),
      received: Math.round(received),
      settledToCompany: Math.round(settledToCompany),
      heldByReps: Math.round(heldByReps),
      repDeductions: Math.round(repDeductions),
      unsettledCollected: Math.max(0, Math.round(received - settledToCompany - repDeductions)),
      confirmedDue: Math.max(0, Math.round(confirmedDue)),
    };
  }, [filtered]);

  const sendPaymentReminder = (inv, latest) => {
    const phone = inv.customerContact || inv.contact || '';
    const link = getWhatsAppLink(phone);
    if (!link) {
      showBanner('⚠️ No valid customer phone number on this invoice.', 'warning');
      return;
    }
    const dueDays = getOpenAgeDays(inv, latest);
    const msg = buildPaymentReminderMessage({ inv, latest, companySettings, messageTemplates, dueDays });
    safeOpenExternalUrl(getWhatsAppLink(phone, msg));
  };

  const exportCashflowCsv = () => {
    const header = ['Date', 'Invoice #', 'Customer', 'Type', 'From', 'To', 'Amount (INR)', 'Deduction (INR)', 'Deduction Reason', 'Note', 'Mode', 'UTR / Ref'];
    const rows = globalCashflow.allTransactions.map(t => [
      t.date || '',
      t.invoiceNumber || '',
      t.customerName || '',
      t.type || '',
      t.fromParty || '',
      t.toAccount || '',
      t.amount || 0,
      t.deductionAmount || 0,
      t.deductionReason || 'None',
      t.note || '',
      t.mode || '',
      t.refNo || '',
    ]);
    const csv = [header, ...rows].map(r => r.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(',')).join('\n');
    downloadBlobFile(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }), `cashflow_settlement_${getLocalYmd()}.csv`);
    showBanner('💰 Cashflow & Settlement CSV exported!', 'success');
  };

  if (viewLeadId) return <LeadDetails leadId={viewLeadId} onBack={() => setViewLeadId(null)} />;

  return (
    <div className="page-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">📄 Invoices & Billing</h2>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 2 }}>{invoiceHistory.length} invoice{invoiceHistory.length !== 1 ? 's' : ''} total</div>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            className={`btn ${showSettlementPanel ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setShowSettlementPanel(v => !v)}
            title="Track who collected money, who holds it, and company settlement"
          >
            <Wallet size={14} /> Settlement
            {globalCashflow.totalHeldByReps > 0 && (
              <span style={{ marginLeft: 5, padding: '1px 6px', borderRadius: 999, fontSize: '0.68rem', fontWeight: 800, background: 'rgba(245,158,11,0.22)', color: '#fbbf24' }}>
                ₹{Math.round(globalCashflow.totalHeldByReps).toLocaleString('en-IN')}
              </span>
            )}
          </button>
          <button className="btn btn-secondary" onClick={() => { setSearch(''); setPayFilter('all'); setDeliveryFilter('all'); setSalesPersonFilter('all'); setHeldByFilter('all'); setSettlementFilter('all'); setVisibleCount(50); }}><RefreshCw size={14} /> Refresh</button>
          <button className="btn btn-secondary" onClick={exportCSV}><Download size={14} /> Export CSV</button>
          <button className="btn btn-primary" onClick={() => setNewInvoiceOpen(true)}><Plus size={14} /> New Invoice</button>
        </div>
      </div>

      {/* Filtered Totals Summary Strip (Context-aware for Settlement, Unpaid, vs Billing views) */}
      {(settlementFilter === 'needs_settlement' || settlementFilter === 'settled' || heldByFilter !== 'all') ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(155px, 100%), 1fr))', gap: '0.6rem', marginBottom: '0.9rem' }}>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid #38bdf8' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Actual Billed ({filteredSummary.count})</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>₹{filteredSummary.confirmedBilled.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.count} invoice{filteredSummary.count !== 1 ? 's' : ''} in {settlementFilter === 'settled' ? 'Settled' : 'Settlement'} view
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid var(--primary)' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Received from Buyers</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-main)' }}>₹{filteredSummary.received.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '0.66rem', color: filteredSummary.confirmedDue > 0 ? '#ef4444' : 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.confirmedDue > 0 ? `Customer Balance Due: ₹${filteredSummary.confirmedDue.toLocaleString('en-IN')}` : 'Full billed amount received'}
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid #10b981' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Settled to Company</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#10b981' }}>₹{filteredSummary.settledToCompany.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.repDeductions > 0 ? `Courier / Exp Deducted: ₹${filteredSummary.repDeductions.toLocaleString('en-IN')}` : 'Deposited in company A/c'}
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: `3px solid ${filteredSummary.unsettledCollected > 0 ? '#f59e0b' : '#10b981'}` }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Pending to Settle</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: filteredSummary.unsettledCollected > 0 ? '#f59e0b' : '#10b981' }}>
              ₹{filteredSummary.unsettledCollected.toLocaleString('en-IN')}
            </div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.unsettledCollected > 0
                ? (filteredSummary.heldByReps > 0 ? `Held by reps: ₹${filteredSummary.heldByReps.toLocaleString('en-IN')}` : 'Needs deposit / log to company')
                : 'All settled to company ✓'}
            </div>
          </div>
        </div>
      ) : payFilter === 'Pending' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(155px, 100%), 1fr))', gap: '0.6rem', marginBottom: '0.9rem' }}>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid #38bdf8' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Showing</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>
              {filteredSummary.count} unpaid quote{filteredSummary.count !== 1 ? 's' : ''}
            </div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Awaiting customer payment
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid #f59e0b' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Unpaid / Pending Value</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#f59e0b' }}>₹{filteredSummary.openQuotesTotal.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Open proforma quotes
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: `3px solid ${filteredSummary.received > 0 ? '#10b981' : 'var(--glass-border)'}` }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Collected</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: filteredSummary.received > 0 ? '#10b981' : 'var(--text-dim)' }}>
              ₹{filteredSummary.received.toLocaleString('en-IN')}
            </div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.received > 0 ? 'Partial payments received' : 'No payment received yet'}
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid #ef4444' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Balance to Collect</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ef4444' }}>
              ₹{Math.max(0, filteredSummary.openQuotesTotal - filteredSummary.received).toLocaleString('en-IN')}
            </div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Pending from customer{filteredSummary.count !== 1 ? 's' : ''}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(155px, 100%), 1fr))', gap: '0.6rem', marginBottom: '0.9rem' }}>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid #38bdf8' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Showing</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>{filteredSummary.count} invoice{filteredSummary.count !== 1 ? 's' : ''}</div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.confirmedCount} Confirmed · {filteredSummary.quoteCount} Unpaid Quotes
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid var(--primary)' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Confirmed Sales</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-main)' }}>₹{filteredSummary.confirmedBilled.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.openQuotesTotal > 0 ? `Open Quotes: ₹${filteredSummary.openQuotesTotal.toLocaleString('en-IN')}` : 'No unpaid quotes in view'}
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: '3px solid #10b981' }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Collected</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#10b981' }}>₹{filteredSummary.received.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              In Co.: ₹{filteredSummary.settledToCompany.toLocaleString('en-IN')} · To Settle: ₹{filteredSummary.unsettledCollected.toLocaleString('en-IN')}
            </div>
          </div>
          <div className="glass-card" style={{ padding: '0.6rem 0.8rem', borderLeft: `3px solid ${filteredSummary.confirmedDue > 0 ? '#ef4444' : '#10b981'}` }}>
            <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Order Balance Due</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: filteredSummary.confirmedDue > 0 ? '#ef4444' : '#10b981' }}>₹{filteredSummary.confirmedDue.toLocaleString('en-IN')}</div>
            <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', marginTop: 2 }}>
              {filteredSummary.confirmedDue > 0 ? 'Pending on partial orders' : 'All confirmed orders paid'}
            </div>
          </div>
        </div>
      )}

      {/* Multi-hop Cashflow & Company Settlement Tracker */}
      {(showSettlementPanel || heldByFilter !== 'all') && (
        <div className="glass-card" style={{ marginBottom: '1rem', padding: '0.9rem 1.05rem', borderColor: 'rgba(16,185,129,0.35)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Wallet size={16} style={{ color: 'var(--primary)' }} /> Cashflow &amp; Company Account Settlement
              </h3>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 2 }}>
                Track who collected money, rep-to-rep handovers, courier/expense deductions, and final deposits to Company Account
              </div>
            </div>
            {globalCashflow.allTransactions.length > 0 && (
              <button type="button" className="btn btn-secondary" style={{ fontSize: '0.74rem', minHeight: 30, padding: '0.25rem 0.65rem' }} onClick={exportCashflowCsv}>
                <Download size={13} /> Export Cashflow CSV
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(150px, 100%), 1fr))', gap: '0.55rem', marginBottom: globalCashflow.holders.length ? '0.75rem' : 0 }}>
            <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
              <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>In Company Account</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#10b981' }}>₹{globalCashflow.totalSettledToCompany.toLocaleString('en-IN')}</div>
            </div>
            <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
              <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Held by Team</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: globalCashflow.totalHeldByReps > 0 ? '#f59e0b' : '#10b981' }}>
                ₹{globalCashflow.totalHeldByReps.toLocaleString('en-IN')}
              </div>
            </div>
            <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
              <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Courier / Expenses</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>₹{globalCashflow.totalCourierAndExpenses.toLocaleString('en-IN')}</div>
            </div>
            <div style={{ padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
              <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Short-Paid / Discount</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#a855f7' }}>₹{globalCashflow.totalCustomerDiscountOrShort.toLocaleString('en-IN')}</div>
            </div>
          </div>

          {globalCashflow.holders.length > 0 && (
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#fbbf24' }}>Currently Held By:</span>
              {globalCashflow.holders.map(h => {
                const active = heldByFilter === h.name;
                return (
                  <button
                    key={h.name}
                    type="button"
                    onClick={() => setHeldByFilter(active ? 'all' : h.name)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '0.26rem 0.65rem',
                      borderRadius: 999,
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: active ? 'rgba(245,158,11,0.28)' : 'var(--bg-card2)',
                      border: `1px solid ${active ? '#f59e0b' : 'var(--glass-border)'}`,
                      color: 'var(--text-main)',
                    }}
                    title={`Click to filter invoices held by ${h.name}`}
                  >
                    <span>{h.name}</span>
                    <strong style={{ color: '#fbbf24' }}>₹{h.amount.toLocaleString('en-IN')}</strong>
                    <span style={{ fontSize: '0.66rem', color: 'var(--text-dim)' }}>({h.invoiceCount})</span>
                  </button>
                );
              })}
              {heldByFilter !== 'all' && (
                <button type="button" className="btn btn-secondary" style={{ fontSize: '0.7rem', minHeight: 26, padding: '0.2rem 0.55rem' }} onClick={() => setHeldByFilter('all')}>
                  Clear Filter
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Single Clean Quick-Filter Strip */}
      <div className="tabs" style={{ marginBottom: '0.75rem', alignItems: 'center' }}>
        <button
          type="button"
          className={`tab-btn ${payFilter === 'all' && deliveryFilter === 'all' && settlementFilter === 'all' ? 'active' : ''}`}
          onClick={() => { setPayFilter('all'); setDeliveryFilter('all'); setSettlementFilter('all'); setHeldByFilter('all'); setVisibleCount(50); }}
        >
          All <span style={{ marginLeft: 5, fontSize: '0.68rem', opacity: 0.85 }}>({payCounts.all})</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${payFilter === 'Pending' && deliveryFilter === 'all' && settlementFilter === 'all' ? 'active' : ''}`}
          style={payFilter === 'Pending' && deliveryFilter === 'all' && settlementFilter === 'all'
            ? { background: '#ef4444', borderColor: '#ef4444', color: '#fff' }
            : { color: '#ef4444' }}
          onClick={() => {
            const next = payFilter === 'Pending' ? 'all' : 'Pending';
            setPayFilter(next);
            setDeliveryFilter('all');
            setSettlementFilter('all');
            setHeldByFilter('all');
            setVisibleCount(50);
          }}
        >
          Unpaid <span style={{ marginLeft: 5, fontSize: '0.68rem', opacity: 0.85 }}>({payCounts.Pending})</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${settlementFilter === 'needs_settlement' ? 'active' : ''}`}
          style={settlementFilter === 'needs_settlement'
            ? { background: '#f59e0b', borderColor: '#f59e0b', color: '#0b1424' }
            : { color: '#f59e0b' }}
          onClick={() => {
            const next = settlementFilter === 'needs_settlement' ? 'all' : 'needs_settlement';
            setSettlementFilter(next);
            setPayFilter('all');
            setDeliveryFilter('all');
            setHeldByFilter('all');
            setVisibleCount(50);
          }}
        >
          Needs Settlement <span style={{ marginLeft: 5, fontSize: '0.68rem', opacity: 0.85 }}>({settlementCounts.needs_settlement})</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${settlementFilter === 'settled' ? 'active' : ''}`}
          style={settlementFilter !== 'settled' ? { color: '#10b981' } : undefined}
          onClick={() => {
            const next = settlementFilter === 'settled' ? 'all' : 'settled';
            setSettlementFilter(next);
            setPayFilter('all');
            setDeliveryFilter('all');
            setHeldByFilter('all');
            setVisibleCount(50);
          }}
        >
          Settled ✓ <span style={{ marginLeft: 5, fontSize: '0.68rem', opacity: 0.85 }}>({settlementCounts.settled})</span>
        </button>

        {/* Visual divider separating mutually exclusive status pills from overlapping Ready to Dispatch tag */}
        <span aria-hidden="true" style={{ width: 1, height: 22, background: 'var(--glass-border)', margin: '0 2px', flexShrink: 0 }} />

        <button
          type="button"
          className={`tab-btn ${deliveryFilter === 'Pending' ? 'active' : ''}`}
          style={deliveryFilter === 'Pending'
            ? { background: '#38bdf8', borderColor: '#38bdf8', color: '#0b1424' }
            : { color: '#38bdf8', borderStyle: 'dashed' }}
          onClick={() => {
            const next = deliveryFilter === 'Pending' ? 'all' : 'Pending';
            setDeliveryFilter(next);
            setPayFilter('all');
            setSettlementFilter('all');
            setHeldByFilter('all');
            setVisibleCount(50);
          }}
          title="Paid / Partial orders waiting for dispatch (overlaps with Needs Settlement / Settled)"
        >
          Ready to Dispatch <span style={{ marginLeft: 5, fontSize: '0.68rem', opacity: 0.85 }}>({deliveryCounts.Pending})</span>
        </button>
      </div>

      {/* Unified Search & Compact Filter Dropdowns */}
      <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', marginBottom: '1.15rem', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 210px', minWidth: 0, maxWidth: '100%' }}>
          <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
          <input value={search} onChange={e => { setSearch(e.target.value); setVisibleCount(50); }} placeholder="Search invoice #, customer, phone, sales rep..." style={{ paddingLeft: '2.25rem' }} />
        </div>
        <select
          value={payFilter}
          onChange={e => {
            const val = e.target.value;
            setPayFilter(val);
            if (val === 'Pending') {
              setSettlementFilter('all');
              setDeliveryFilter('all');
              setHeldByFilter('all');
            }
            setVisibleCount(50);
          }}
          style={{ width: 'auto', minWidth: 125, flex: '1 1 125px', maxWidth: '100%' }}
          title="Filter by Payment Status"
        >
          <option value="all">All Payments</option>
          <option value="Pending">Pending ({payCounts.Pending})</option>
          <option value="Partial">Partial ({payCounts.Partial})</option>
          <option value="Paid">Paid ({payCounts.Paid})</option>
        </select>
        <select
          value={deliveryFilter}
          onChange={e => {
            const val = e.target.value;
            setDeliveryFilter(val);
            if (val !== 'all' && payFilter === 'Pending') setPayFilter('all');
            setVisibleCount(50);
          }}
          style={{ width: 'auto', minWidth: 135, flex: '1 1 135px', maxWidth: '100%' }}
          title="Filter by Delivery Status"
        >
          <option value="all">All Deliveries</option>
          <option value="Pending">Ready to Dispatch ({deliveryCounts.Pending})</option>
          <option value="Material Dispatched">In Transit ({deliveryCounts['Material Dispatched']})</option>
          <option value="Material Reached">Delivered ({deliveryCounts['Material Reached']})</option>
        </select>
        <select
          value={settlementFilter}
          onChange={e => {
            const val = e.target.value;
            setSettlementFilter(val);
            if (val !== 'all') {
              if (payFilter === 'Pending') setPayFilter('all');
              setDeliveryFilter('all');
              setHeldByFilter('all');
            }
            setVisibleCount(50);
          }}
          style={{ width: 'auto', minWidth: 140, flex: '1 1 140px', maxWidth: '100%' }}
          title="Filter by Settlement Status"
        >
          <option value="all">All Settlement</option>
          <option value="needs_settlement">Needs Settlement ({settlementCounts.needs_settlement})</option>
          <option value="settled">Settled ✓ ({settlementCounts.settled})</option>
        </select>
        <select
          value={salesPersonFilter}
          onChange={e => { setSalesPersonFilter(e.target.value); setVisibleCount(50); }}
          style={{ width: 'auto', minWidth: 135, flex: '1 1 135px', maxWidth: '100%' }}
          title="Filter by Internal Sales Person"
        >
          <option value="all">All Salespeople</option>
          {teamMembers.map(m => (
            <option key={m.id || m.name} value={m.name.toLowerCase()}>{m.name}</option>
          ))}
          <option value="__unassigned__">Unassigned Only</option>
        </select>
      </div>

      {/* ── MOBILE TOUCH CARDS (Invoices) ── */}
      <div className="mobile-only">
        {filtered.length === 0 && (
          <div className="glass-card" style={{ textAlign: 'center', padding: '2.5rem 1rem', color: 'var(--text-dim)' }}>
            No invoices found
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {filtered.slice(0, visibleCount).map(inv => {
            const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
            const hasVersions = (inv.versions?.length || 0) > 1;
            const isExpanded = expandedVersions.has(inv.invoiceNumber);
            const total = parseFloat(latest.totalAmount) || 0;
            const received = parseFloat(latest.receivedAmount) || 0;
            const pending = Math.max(0, total - received);
            const ps = latest.paymentStatus || 'Pending';
            const openDays = getOpenAgeDays(inv, latest);
            const recColor = getReceivedColor(received, ps);
            const settleMeta = getSettlementMeta(inv, latest);

            return (
              <div 
                key={inv.invoiceNumber}
                className="glass-card"
                style={{
                  padding: '1.1rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.65rem',
                  borderLeft: `4px solid ${payColor(ps)}`,
                  background: ps === 'Paid'
                    ? 'rgba(16,185,129,0.04)'
                    : ps === 'Partial'
                      ? 'rgba(245,158,11,0.05)'
                      : 'rgba(239,68,68,0.03)',
                }}
              >
                {/* Header: Invoice # + Date + WhatsApp */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 800, fontSize: '0.96rem', color: 'var(--primary)' }}>
                        {inv.invoiceNumber}
                      </span>
                      {inv.leadId && (
                        <button
                          type="button"
                          onClick={() => setViewLeadId(inv.leadId)}
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            fontFamily: 'monospace',
                            padding: '1px 6px',
                            borderRadius: 5,
                            background: 'rgba(16,185,129,0.14)',
                            color: 'var(--primary)',
                            border: '1px solid rgba(16,185,129,0.35)',
                            cursor: 'pointer',
                          }}
                          title="View Lead Profile"
                        >
                          {inv.leadId}
                        </button>
                      )}
                      <span style={{ 
                        fontSize: '0.65rem', 
                        fontWeight: 800, 
                        padding: '2px 7px', 
                        borderRadius: 999,
                        background: `${payColor(ps)}18`,
                        color: payColor(ps),
                        border: `1px solid ${payColor(ps)}33`
                      }}>
                        {ps}
                      </span>
                      {openDays > 0 && (
                        <span style={{ fontSize: '0.62rem', fontWeight: 700, padding: '2px 6px', borderRadius: 999, background: 'rgba(245,158,11,0.14)', color: '#fbbf24', border: '1px solid rgba(245,158,11,0.35)' }}>
                          {openDays}d open
                        </span>
                      )}
                      {settleMeta.canSettle && (
                        <span style={{
                          fontSize: '0.62rem',
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: 999,
                          background: settleMeta.bg,
                          color: settleMeta.color,
                          border: `1px solid ${settleMeta.border}`,
                        }}>
                          {settleMeta.label}
                        </span>
                      )}
                      {hasVersions && (
                        <button
                          onClick={() => toggleVersions(inv.invoiceNumber)}
                          style={{
                            fontSize: '0.65rem',
                            fontWeight: 800,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background: isExpanded ? 'var(--primary)' : 'rgba(56, 189, 248, 0.15)',
                            color: isExpanded ? '#fff' : '#38bdf8',
                            border: '1px solid rgba(56, 189, 248, 0.35)',
                            cursor: 'pointer',
                          }}
                        >
                          v{inv.versions.length} versions {isExpanded ? '▲' : '▼'}
                        </button>
                      )}
                    </div>
                    <div 
                      style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-main)', marginTop: 4, cursor: 'pointer' }}
                      onClick={() => openCustomer360({ name: inv.customerName, contact: inv.customerContact, city: inv.customerCity })}
                    >
                      {inv.customerName}
                    </div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
                      {latest.invoiceDate || '—'} {inv.customerCity ? `• ${inv.customerCity}` : ''}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {ps !== 'Paid' && (inv.customerContact || inv.contact) && (
                      <button
                        type="button"
                        onClick={() => sendPaymentReminder(inv, latest)}
                        title="Send Payment Reminder on WhatsApp"
                        style={{
                          background: 'rgba(245, 158, 11, 0.14)',
                          border: '1px solid rgba(245, 158, 11, 0.35)',
                          color: '#f59e0b',
                          padding: '6px 10px',
                          borderRadius: '999px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                        }}
                      >
                        <Bell size={13} /> <span>Remind</span>
                      </button>
                    )}
                    <button
                      onClick={() => setViewInvoice({ ...inv, _editMode: false, initialVersion: Math.max(0, (inv.versions?.length || 1) - 1), autoSharePdf: true })}
                      title="Share Proforma Invoice PDF on WhatsApp"
                      style={{
                        background: 'rgba(37, 211, 102, 0.15)',
                        border: '1px solid rgba(37, 211, 102, 0.35)',
                        color: '#25d366',
                        padding: '6px 10px',
                        borderRadius: '999px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                      }}
                    >
                      <MessageCircle size={14} /> <span>Share PDF</span>
                    </button>
                  </div>
                </div>

                {/* Financials Strip */}
                <div style={{ background: 'var(--bg-input)', padding: '0.65rem 0.85rem', borderRadius: '0.65rem', border: '1px solid var(--glass-border)', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, textAlign: 'center' }}>
                  <div>
                    <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', fontWeight: 700 }}>BILLED</div>
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--text-main)' }}>₹{total.toLocaleString()}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', fontWeight: 700 }}>RECEIVED</div>
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', color: recColor }}>₹{received.toLocaleString()}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', fontWeight: 700 }}>BALANCE</div>
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', color: pending > 0 ? '#ef4444' : '#10b981' }}>₹{pending.toLocaleString()}</div>
                  </div>
                </div>

                {/* Quick Status Selectors */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.66rem', color: 'var(--text-dim)', marginBottom: 2, fontWeight: 700 }}>PAYMENT</label>
                    <select 
                      value={ps} 
                      onChange={e => handlePaymentStatus(inv.invoiceNumber, e.target.value)}
                      style={{ fontSize: '0.82rem', padding: '0.45rem 0.6rem', minHeight: 36, color: payColor(ps), fontWeight: 800, borderColor: `${payColor(ps)}55` }}
                    >
                      <option value="Pending">Pending</option>
                      <option value="Partial">Partial</option>
                      <option value="Paid">Paid</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.66rem', color: 'var(--text-dim)', marginBottom: 2, fontWeight: 700 }}>DELIVERY</label>
                    <select 
                      value={normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus)}
                      onChange={e => {
                        updateInvoiceField(inv.invoiceNumber, 'deliveryStatus', e.target.value);
                        showBanner(`Delivery status → ${e.target.value}`, 'success');
                      }}
                      style={{
                        fontSize: '0.82rem',
                        padding: '0.45rem 0.6rem',
                        minHeight: 36,
                        color: normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus) === 'Material Reached'
                          ? '#10b981'
                          : normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus) === 'Material Dispatched'
                            ? '#38bdf8'
                            : undefined,
                        fontWeight: 700,
                      }}
                    >
                      <option value="Pending">Pending</option>
                      <option value="Material Dispatched">Dispatched</option>
                      <option value="Material Reached">Reached</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.66rem', color: 'var(--text-dim)', marginBottom: 4, fontWeight: 700 }}>SALES PERSON (INTERNAL)</label>
                  <SalesPersonSelector
                    compact
                    value={getInvoiceSalesPerson(inv)}
                    teamMembers={teamMembers}
                    onChange={val => {
                      updateInvoiceField(inv.invoiceNumber, 'salesPerson', val);
                      showBanner(`${inv.invoiceNumber} → ${val || 'Unassigned'}`, 'success');
                    }}
                  />
                </div>

                {/* Action Buttons */}
                <div style={{ display: 'flex', gap: '6px', borderTop: '1px solid var(--glass-border)', paddingTop: '0.65rem' }}>
                  <button 
                    className="btn btn-primary" 
                    onClick={() => setViewInvoice({ ...inv, _editMode: false, initialVersion: Math.max(0, (inv.versions?.length || 1) - 1) })}
                    style={{ flex: 1, padding: '0.45rem', fontSize: '0.76rem', minHeight: 34, gap: 4 }}
                  >
                    <Eye size={13} /> View / Print
                  </button>
                  {settleMeta.canSettle && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => setCashflowInvoiceNo(inv.invoiceNumber)}
                      style={{
                        padding: '0.45rem 0.65rem',
                        fontSize: '0.76rem',
                        minHeight: 34,
                        gap: 4,
                        color: settleMeta.color,
                        borderColor: settleMeta.border,
                        background: settleMeta.bg,
                      }}
                      title={settleMeta.label}
                    >
                      <Wallet size={13} /> {settleMeta.state === 'settled' ? 'Settled' : 'Settle'}
                    </button>
                  )}
                  <button 
                    className="btn btn-secondary" 
                    onClick={() => setDuplicateInvoice(inv)}
                    style={{ padding: '0.45rem 0.75rem', fontSize: '0.76rem', minHeight: 34, gap: 4 }}
                  >
                    <Copy size={13} /> Copy
                  </button>
                  <button 
                    className="btn btn-danger" 
                    onClick={() => { if (window.confirm(`Delete invoice ${inv.invoiceNumber}?`)) { deleteInvoice(inv.invoiceNumber); showBanner('Invoice deleted', 'info'); } }}
                    style={{ padding: '0.45rem 0.65rem', fontSize: '0.76rem', minHeight: 34 }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>

                {/* Mobile Version History Drawer */}
                {isExpanded && (inv.versions || []).length > 1 && (
                  <div style={{ background: 'var(--bg-input)', borderRadius: '0.55rem', padding: '0.65rem 0.8rem', border: '1px solid var(--glass-border)', display: 'flex', flexDirection: 'column', gap: '0.45rem', marginTop: '0.2rem' }}>
                    <div style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-dim)', borderBottom: '1px solid var(--glass-border)', paddingBottom: '0.3rem', display: 'flex', justifyContent: 'space-between' }}>
                      <span>VERSION HISTORY ({inv.versions.length})</span>
                      <span>TAP TO VIEW / PRINT</span>
                    </div>
                    {inv.versions.map((ver, vIdx) => (
                      <div key={ver.id || `${inv.invoiceNumber}_v_${vIdx}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.75rem', padding: '0.35rem 0', borderBottom: vIdx < inv.versions.length - 1 ? '1px dashed var(--glass-border)' : 'none' }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span style={{ fontWeight: 800, color: '#38bdf8' }}>v{ver.version || vIdx + 1}</span>
                            {vIdx === inv.versions.length - 1 && <span style={{ fontSize: '0.6rem', background: 'var(--primary-light)', color: 'var(--primary)', padding: '0 4px', borderRadius: 3, fontWeight: 700 }}>Latest</span>}
                            <span style={{ color: 'var(--text-dim)', fontSize: '0.72rem' }}>• {ver.invoiceDate || '—'}</span>
                          </div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 2 }}>
                            ₹{(parseFloat(ver.totalAmount) || 0).toLocaleString()} • {ver.paymentStatus || 'Pending'}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: '0.72rem', minHeight: 26 }}
                            onClick={() => setViewInvoice({ ...inv, _editMode: false, initialVersion: vIdx })}>
                            <Eye size={12} /> View
                          </button>
                          {inv.versions.length > 1 && (
                            <button className="btn btn-danger" style={{ padding: '2px 6px', fontSize: '0.72rem', minHeight: 26 }}
                              onClick={() => {
                                if (window.confirm(`Delete version v${ver.version || vIdx + 1}?`)) {
                                  deleteInvoiceVersion(inv.invoiceNumber, vIdx);
                                  showBanner(`Version v${ver.version || vIdx + 1} deleted`, 'info');
                                }
                              }}>
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── DESKTOP TABLE VIEW ── */}
      <div className="desktop-only table-wrapper compact-table">
        <table>
          <thead>
            <tr>
              <th>Invoice #</th><th>Date</th><th>Customer</th><th>Contact</th><th>City</th>
              <th>Amount</th><th>Received</th><th style={{ minWidth: 96 }}>Payment</th><th style={{ minWidth: 112 }}>Delivery</th><th style={{ minWidth: 125 }}>Sales Rep</th><th>Settlement</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={12} style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-dim)' }}>No invoices found</td></tr>
            )}
            {filtered.slice(0, visibleCount).map(inv => {
              const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
              const hasVersions = (inv.versions?.length || 0) > 1;
              const isExpanded = expandedVersions.has(inv.invoiceNumber);
              const openDays = getOpenAgeDays(inv, latest);
              const ps = latest.paymentStatus || 'Pending';
              const recAmt = parseFloat(latest.receivedAmount) || 0;
              const recColor = getReceivedColor(recAmt, ps);
              const settleMeta = getSettlementMeta(inv, latest);

              return (
                <React.Fragment key={inv.invoiceNumber}>
                  <tr>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <span style={{ fontWeight: 800, color: 'var(--primary)', cursor: 'pointer' }}
                          onClick={() => setViewInvoice({ ...inv, _editMode: false, initialVersion: Math.max(0, (inv.versions?.length || 1) - 1) })}>
                          {inv.invoiceNumber}
                        </span>
                        {inv.leadId && (
                          <button
                            type="button"
                            onClick={() => setViewLeadId(inv.leadId)}
                            style={{ fontSize: '0.65rem', fontWeight: 800, fontFamily: 'monospace', padding: '1px 5px', borderRadius: 4, background: 'rgba(16,185,129,0.14)', color: 'var(--primary)', border: '1px solid rgba(16,185,129,0.35)', cursor: 'pointer' }}
                            title="View Lead Profile"
                          >
                            {inv.leadId}
                          </button>
                        )}
                        {hasVersions && (
                          <button className="btn-icon" style={{ padding: 1, minWidth: 20, minHeight: 20, fontSize: '0.65rem' }}
                            onClick={() => toggleVersions(inv.invoiceNumber)}>
                            v{inv.versions.length}
                          </button>
                        )}
                      </div>
                    </td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                      <div>{latest.invoiceDate || '—'}</div>
                      {openDays > 0 && (
                        <span style={{ fontSize: '0.62rem', fontWeight: 700, color: '#fbbf24' }}>{openDays}d open</span>
                      )}
                    </td>
                    <td>
                      <div style={{ fontWeight: 700, color: 'var(--text-main)', cursor: 'pointer' }}
                        onClick={() => openCustomer360({ name: inv.customerName, contact: inv.customerContact, city: inv.customerCity })}>
                        {inv.customerName}
                      </div>
                    </td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--text-dim)' }}>{inv.customerContact || '—'}</td>
                    <td
                      style={{ fontSize: '0.8rem', color: 'var(--text-dim)', maxWidth: 150, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                      title={inv.customerCity ? `${inv.customerCity}${inv.customerState ? `, ${inv.customerState}` : ''}` : undefined}
                    >
                      {formatCompactCity(inv.customerCity, inv.customerState)}
                    </td>
                    <td style={{ fontWeight: 700 }}>₹{(latest.totalAmount || 0).toLocaleString()}</td>
                    <td style={{ fontWeight: 700, color: recColor }}>₹{recAmt.toLocaleString()}</td>
                    <td style={{ minWidth: 96 }}>
                      <select className="table-inline-select" value={latest.paymentStatus || 'Pending'}
                        onChange={e => handlePaymentStatus(inv.invoiceNumber, e.target.value)}
                        style={{ color: payColor(latest.paymentStatus), fontWeight: 700, minWidth: 88, paddingRight: '1rem' }}>
                        <option value="Pending">Pending</option>
                        <option value="Partial">Partial</option>
                        <option value="Paid">Paid</option>
                      </select>
                    </td>
                    <td style={{ minWidth: 112 }}>
                      <select className="table-inline-select" value={normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus)}
                        onChange={e => { updateInvoiceField(inv.invoiceNumber, 'deliveryStatus', e.target.value); showBanner('Delivery status updated', 'success'); }}
                        style={{
                          minWidth: 104,
                          paddingRight: '1rem',
                          fontWeight: 700,
                          color: normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus) === 'Material Reached'
                            ? '#10b981'
                            : normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus) === 'Material Dispatched'
                              ? '#38bdf8'
                              : undefined,
                        }}>
                        <option value="Pending">Pending</option>
                        <option value="Material Dispatched">Dispatched</option>
                        <option value="Material Reached">Reached</option>
                      </select>
                    </td>
                    <td style={{ minWidth: 135 }}>
                      <SalesPersonSelector
                        compact
                        value={getInvoiceSalesPerson(inv)}
                        onChange={val => {
                          updateInvoiceField(inv.invoiceNumber, 'salesPerson', val);
                          showBanner(`${inv.invoiceNumber} assigned to ${val || 'Unassigned'}`, 'success');
                        }}
                        teamMembers={teamMembers}
                      />
                    </td>
                    <td>
                      {settleMeta.canSettle ? (
                        <button
                          type="button"
                          onClick={() => setCashflowInvoiceNo(inv.invoiceNumber)}
                          style={{
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 999,
                            cursor: 'pointer',
                            background: settleMeta.bg,
                            color: settleMeta.color,
                            border: `1px solid ${settleMeta.border}`,
                            whiteSpace: 'nowrap',
                          }}
                          title="Open Cashflow & Settlement"
                        >
                          {settleMeta.label}
                        </button>
                      ) : (
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>—</span>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 2 }}>
                        <button className="btn-icon" style={{ color: 'var(--primary)', minWidth: 28, minHeight: 28 }} title="View"
                          onClick={() => setViewInvoice({ ...inv, _editMode: false, initialVersion: Math.max(0, (inv.versions?.length || 1) - 1) })}>
                          <Eye size={14} />
                        </button>
                        {settleMeta.canSettle && (
                          <button
                            className="btn-icon"
                            style={{ color: settleMeta.color, minWidth: 28, minHeight: 28 }}
                            title={settleMeta.label}
                            onClick={() => setCashflowInvoiceNo(inv.invoiceNumber)}
                          >
                            <Wallet size={14} />
                          </button>
                        )}
                        <button className="btn-icon" style={{ color: '#25d366', minWidth: 28, minHeight: 28 }} title="Share Proforma Invoice PDF on WhatsApp"
                          onClick={() => setViewInvoice({ ...inv, _editMode: false, initialVersion: Math.max(0, (inv.versions?.length || 1) - 1), autoSharePdf: true })}>
                          <MessageCircle size={14} />
                        </button>
                        {(latest.paymentStatus || 'Pending') !== 'Paid' && (inv.customerContact || inv.contact) && (
                          <button className="btn-icon" style={{ color: '#f59e0b', minWidth: 28, minHeight: 28 }} title="Send Payment Reminder on WhatsApp"
                            onClick={() => sendPaymentReminder(inv, latest)}>
                            <Bell size={14} />
                          </button>
                        )}
                        <button className="btn-icon" style={{ color: '#38bdf8', minWidth: 28, minHeight: 28 }} title="Duplicate"
                          onClick={() => setDuplicateInvoice(inv)}>
                          <Copy size={14} />
                        </button>
                        <button className="btn-icon" style={{ color: '#ef4444', minWidth: 28, minHeight: 28 }} title="Delete"
                          onClick={() => { if (window.confirm(`Delete invoice ${inv.invoiceNumber}?`)) { deleteInvoice(inv.invoiceNumber); showBanner('Invoice deleted', 'info'); } }}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && (inv.versions || []).map((ver, vIdx) => (
                    <tr key={ver.id || `${inv.invoiceNumber}_v_${vIdx}`} style={{ background: 'rgba(56, 189, 248, 0.04)', fontSize: '0.8rem' }}>
                      <td style={{ paddingLeft: '1.75rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <span style={{ fontWeight: 800, color: '#38bdf8' }}>v{ver.version || vIdx + 1}</span>
                          {vIdx === (inv.versions.length - 1) && (
                            <span style={{ fontSize: '0.62rem', background: 'var(--primary-light)', color: 'var(--primary)', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>Latest</span>
                          )}
                        </div>
                      </td>
                      <td style={{ color: 'var(--text-dim)', fontSize: '0.78rem' }}>{ver.invoiceDate || '—'}</td>
                      <td colSpan={3} style={{ color: 'var(--text-dim)', fontSize: '0.78rem' }}>
                        <span style={{ fontWeight: 600, color: 'var(--text-main)' }}>{ver.items?.length || 0} item{(ver.items?.length || 0) !== 1 ? 's' : ''}:</span>{' '}
                        {(ver.items || []).map(i => i.name).filter(Boolean).join(', ').slice(0, 42) || '—'}
                      </td>
                      <td style={{ fontWeight: 700 }}>₹{(parseFloat(ver.totalAmount) || 0).toLocaleString()}</td>
                      <td style={{ fontWeight: 700, color: '#10b981' }}>₹{(parseFloat(ver.receivedAmount) || 0).toLocaleString()}</td>
                      <td>
                        <span style={{ color: payColor(ver.paymentStatus), fontWeight: 700, fontSize: '0.78rem' }}>
                          {ver.paymentStatus || 'Pending'}
                        </span>
                      </td>
                      <td style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>{ver.deliveryStatus || '—'}</td>
                      <td>
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                          {ver.createdAt ? new Date(ver.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button 
                            className="btn btn-secondary" 
                            style={{ padding: '2px 8px', fontSize: '0.7rem', minHeight: 24, gap: 3 }}
                            title={`View version v${ver.version || vIdx + 1}`}
                            onClick={() => setViewInvoice({ ...inv, _editMode: false, initialVersion: vIdx })}
                          >
                            <Eye size={12} /> View
                          </button>
                          {inv.versions.length > 1 && (
                            <button 
                              className="btn btn-danger" 
                              style={{ padding: '2px 6px', fontSize: '0.7rem', minHeight: 24 }}
                              title={`Delete version v${ver.version || vIdx + 1}`}
                              onClick={() => {
                                if (window.confirm(`Delete version v${ver.version || vIdx + 1} of invoice ${inv.invoiceNumber}?`)) {
                                  deleteInvoiceVersion(inv.invoiceNumber, vIdx);
                                  showBanner(`Version v${ver.version || vIdx + 1} deleted`, 'info');
                                }
                              }}
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {filtered.length > visibleCount && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '1.5rem' }}>
          <button className="btn btn-secondary" onClick={() => setVisibleCount(p => p + 50)}>
            Load More ({filtered.length - visibleCount} remaining)
          </button>
        </div>
      )}

      <Suspense fallback={null}>
        {activeViewInvoice && (
          <InvoiceModal lead={activeViewInvoice} editInvoice={activeViewInvoice} onClose={() => { setViewInvoice(null); clearPendingInvoiceNo(); }} />
        )}
        {duplicateInvoice && (
          <InvoiceModal duplicateFrom={duplicateInvoice} onClose={() => setDuplicateInvoice(null)} />
        )}
        {newInvoiceOpen && (
          <InvoiceModal onClose={() => setNewInvoiceOpen(false)} />
        )}
        {cashflowInvoiceNo && (
          <InvoiceCashflowModal
            invoiceNumber={cashflowInvoiceNo}
            onClose={() => setCashflowInvoiceNo(null)}
          />
        )}
      </Suspense>
    </div>
  );
}
