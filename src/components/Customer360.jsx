import { useMemo, useState, lazy, Suspense } from 'react';
import {
  X, Phone, MapPin, TrendingUp, FileText, Clock, MessageCircle,
  ChevronDown, ChevronUp, ExternalLink, Edit3, Check, Plus,
  RefreshCw, Mail, Building2, Eye, Copy, Share2, NotebookPen, UserCheck, FileDown, Bell, Wallet,
} from 'lucide-react';
import { buildPaymentReminderMessage } from '../utils/paymentReminder';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import {
  DATA_CONFIG,
  normalizeDisplayDate,
  detectCountry,
  getWhatsAppLink,
  getTelLink,
  normalizeContact,
  isValidContactPhone,
  getLeadForInvoice,
  getEffectiveLeadDeliveryStatus,
  isConfirmedOrderInvoice,
  normalizeDeliveryStatus,
  getLocalYmd,
  stripHtmlTags,
} from '../utils/dataConfig';
import { findCustomerProfile, compareInvoicesChronological, getCustomerProfileId } from '../utils/customerPricing';
import { parseFlexibleDateMs, summarizeCustomerFinancials, getNotesForCustomer } from '../utils/customerProfiles';
import { getSalesTeamMembers, getSalesPersonEntries } from '../utils/salesTeam';
import { shareOrDownloadBlobFile } from '../utils/exportReports';
import { safeOpenExternalUrl } from '../utils/security';
import { summarizeInvoiceCashflow } from '../utils/paymentSettlement';
import { useEscapeClose } from '../hooks/useModalBackHistory';
const InvoiceModal = lazy(() => import('./InvoiceModal'));
const InvoiceCashflowModal = lazy(() => import('./InvoiceCashflowModal'));
import ClientPricingCard from './ClientPricingCard';
import CustomerNotepadCard from './CustomerNotepadCard';
import SalesPersonSelector from './SalesPersonSelector';

function isGenericName(name) {
  const n = String(name || '').trim().toLowerCase();
  return !n || n === 'unknown buyer' || n === 'indiamart buyer' || n === 'buyer' || n === 'customer';
}

function StatPill({ label, value, sub, color = 'var(--primary)' }) {
  return (
    <div style={{ textAlign: 'center', padding: '0.6rem 0.75rem', background: 'var(--bg-card2)', borderRadius: '0.75rem', border: '1px solid var(--glass-border)', minWidth: 92, flex: '1 1 100px', minHeight: 0 }}>
      <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 3, fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: '1.1rem', fontWeight: 800, color, wordBreak: 'break-word' }}>{value}</div>
      {sub && <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

const PAY_COLOR = { Paid: '#10b981', Partial: '#f59e0b', Pending: '#ef4444' };

export default function Customer360({ customer, onClose }) {
  const { leads, customers, customerNotes, invoiceHistory, companySettings, messageTemplates, saveCustomerProfile, batchAssignSalesPerson, addLead, showBanner } = useApp();
  useEscapeClose(true, onClose);
  const { openLead, openCustomer360 } = useAppUI() || {};
  const [expandedLead, setExpandedLead] = useState(null);
  const [viewInvoice, setViewInvoice] = useState(null);
  const [createInvoiceOpen, setCreateInvoiceOpen] = useState(false);
  const [duplicateInvoice, setDuplicateInvoice] = useState(null);
  const [cashflowInvoiceNo, setCashflowInvoiceNo] = useState(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [assignExistingOrders, setAssignExistingOrders] = useState(false);
  const [exportingStmt, setExportingStmt] = useState(false);

  const salesTeamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customers),
    [companySettings, invoiceHistory, leads, customers]
  );

  const custContactRaw = customer?.contact || '';
  const custHasPhone = isValidContactPhone(custContactRaw);
  const custContact = custHasPhone ? normalizeContact(custContactRaw) : '';
  const custNameNorm = stripHtmlTags(customer?.name || customer?.customerName || '').trim().toLowerCase();

  const storedProfile = useMemo(
    () => findCustomerProfile(customers, { contact: custContact, customerName: customer?.name || customer?.customerName || '' }),
    [customers, custContact, customer?.name, customer?.customerName]
  );

  const custLeads = useMemo(() => {
    const matched = leads.filter(l => {
      const cHas = isValidContactPhone(l?.contact);
      const c = cHas ? normalizeContact(l.contact) : '';
      if (custHasPhone && cHas) return c === custContact;
      if (custHasPhone || cHas) return false;
      const lName = stripHtmlTags(l?.customerName || '').trim().toLowerCase();
      return !isGenericName(custNameNorm) && lName === custNameNorm;
    });
    return matched.sort((a, b) => parseFlexibleDateMs(b.date, b.timestamp) - parseFlexibleDateMs(a.date, a.timestamp));
  }, [leads, custHasPhone, custContact, custNameNorm]);

  const custInvoices = useMemo(() => {
    const matched = invoiceHistory.filter(inv => {
      const rawC = inv.customerContact || inv.contact || '';
      const cHas = isValidContactPhone(rawC);
      const c = cHas ? normalizeContact(rawC) : '';
      if (custHasPhone && cHas) return c === custContact;
      if (custHasPhone || cHas) return false;
      const invName = String(inv.customerName || '').trim().toLowerCase();
      return !isGenericName(custNameNorm) && invName === custNameNorm;
    });
    return matched.sort((a, b) => compareInvoicesChronological(b, a));
  }, [invoiceHistory, custHasPhone, custContact, custNameNorm]);

  const displayName = useMemo(() => {
    const candidates = [
      storedProfile?.customerName,
      customer?.name,
      customer?.customerName,
      ...custLeads.map(l => stripHtmlTags(l.customerName)),
      ...custInvoices.map(i => i.customerName),
    ];
    return candidates.find(n => n && !isGenericName(n)) || candidates.find(Boolean) || 'Customer';
  }, [storedProfile, customer, custLeads, custInvoices]);

  const displayContact = custContact || (isValidContactPhone(storedProfile?.contact) ? normalizeContact(storedProfile.contact) : '');
  const displayCity = storedProfile?.city || customer?.city || custLeads.find(l => l.city)?.city || custInvoices.find(i => i.customerCity)?.customerCity || '';
  const displayState = storedProfile?.state || customer?.state || custLeads.find(l => l.state)?.state || custInvoices.find(i => i.customerState)?.customerState || '';
  const displayGst = (storedProfile?.gst && storedProfile.gst !== '-') ? storedProfile.gst : (custLeads.find(l => l.gst && l.gst !== '-')?.gst || custInvoices.find(i => i.customerGst && i.customerGst !== '-')?.customerGst || '');
  const displayEmail = storedProfile?.email || customer?.email || custLeads.find(l => l.email)?.email || '';
  const displayCompany = storedProfile?.companyName || customer?.companyName || '';
  const displayAddress = storedProfile?.address || customer?.address || custInvoices.map(i => (i.versions?.[i.versions.length - 1]?.consigneeAddr || i.consigneeAddr)).find(Boolean) || '';
  const displayNotes = storedProfile?.notes || customer?.notes || '';
  const displaySalesPerson = storedProfile?.salesPerson
    || custLeads.find(l => l.salesPerson)?.salesPerson
    || custInvoices.map(i => (i.versions?.[i.versions.length - 1]?.salesPerson ?? i.salesPerson)).find(Boolean)
    || customer?.salesPerson
    || '';

  const [form, setForm] = useState({
    customerName: displayName,
    companyName: displayCompany,
    contact: displayContact,
    email: displayEmail,
    gst: displayGst,
    city: displayCity,
    state: displayState,
    address: displayAddress,
    notes: displayNotes,
    salesPerson: displaySalesPerson,
  });

  const openEditProfile = () => {
    setForm({
      customerName: displayName,
      companyName: displayCompany,
      contact: displayContact,
      email: displayEmail,
      gst: displayGst,
      city: displayCity,
      state: displayState,
      address: displayAddress,
      notes: displayNotes,
      salesPerson: displaySalesPerson,
    });
    setAssignExistingOrders(false);
    setEditingProfile(true);
  };

  const phoneEditInfo = useMemo(() => {
    if (!editingProfile) return null;
    const raw = String(form.contact || '').trim();
    if (!raw) return null;
    if (!isValidContactPhone(raw)) {
      return { invalid: true };
    }
    const nextNorm = normalizeContact(raw);
    const curNorm = displayContact ? normalizeContact(displayContact) : '';
    if (!nextNorm || nextNorm === curNorm) return null;

    const existingProf = customers.find(c => isValidContactPhone(c?.contact) && normalizeContact(c.contact) === nextNorm);
    const matchedLeads = leads.filter(l => isValidContactPhone(l?.contact) && normalizeContact(l.contact) === nextNorm);
    const matchedInvs = invoiceHistory.filter(inv => {
      const cRaw = inv?.customerContact || inv?.contact || '';
      return isValidContactPhone(cRaw) && normalizeContact(cRaw) === nextNorm;
    });
    const exists = Boolean(existingProf || matchedLeads.length || matchedInvs.length);
    const targetName = existingProf?.customerName
      || matchedInvs.find(i => i?.customerName && !isGenericName(i.customerName))?.customerName
      || matchedLeads.find(l => l?.customerName && !isGenericName(l.customerName))?.customerName
      || 'Existing Customer';

    return {
      invalid: false,
      changed: true,
      nextNorm,
      exists,
      targetName,
      invoiceCount: matchedInvs.length,
      leadCount: matchedLeads.length,
    };
  }, [editingProfile, form.contact, displayContact, customers, leads, invoiceHistory]);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const saved = await saveCustomerProfile({
        id: storedProfile?.id || resolvedCustomerId,
        previousCustomerId: resolvedCustomerId,
        previousContact: displayContact,
        ...form,
      });
      if (assignExistingOrders && custInvoices.length > 0 && batchAssignSalesPerson) {
        await batchAssignSalesPerson({
          invoiceNumbers: custInvoices.map(i => i.invoiceNumber),
          salesPerson: form.salesPerson || '',
        });
      }
      const meta = saved?._mergeMeta || {};
      if (meta.mergedExisting) {
        const parts = [];
        if (meta.updatedInvoicesCount) parts.push(`${meta.updatedInvoicesCount} invoice${meta.updatedInvoicesCount !== 1 ? 's' : ''}`);
        if (meta.updatedLeadsCount) parts.push(`${meta.updatedLeadsCount} lead${meta.updatedLeadsCount !== 1 ? 's' : ''}`);
        if (meta.updatedNotesCount) parts.push(`${meta.updatedNotesCount} note${meta.updatedNotesCount !== 1 ? 's' : ''}`);
        const detail = parts.length ? ` (moved ${parts.join(', ')})` : '';
        showBanner(`✅ Merged into ${saved.customerName} (${saved.contact})${detail}`, 'success');
      } else if (meta.phoneChanged) {
        const parts = [];
        if (meta.updatedInvoicesCount) parts.push(`${meta.updatedInvoicesCount} invoice${meta.updatedInvoicesCount !== 1 ? 's' : ''}`);
        if (meta.updatedLeadsCount) parts.push(`${meta.updatedLeadsCount} lead${meta.updatedLeadsCount !== 1 ? 's' : ''}`);
        if (meta.updatedNotesCount) parts.push(`${meta.updatedNotesCount} note${meta.updatedNotesCount !== 1 ? 's' : ''}`);
        const detail = parts.length ? ` across ${parts.join(', ')}` : '';
        showBanner(`✅ Updated phone to ${saved.contact}${detail}`, 'success');
      } else {
        showBanner(assignExistingOrders && custInvoices.length > 0 ? '✅ Profile & existing orders rep updated' : '✅ Customer profile updated', 'success');
      }
      setEditingProfile(false);
      if (saved && (meta.phoneChanged || meta.mergedExisting)) {
        openCustomer360?.({
          ...customer,
          name: saved.customerName,
          customerName: saved.customerName,
          contact: saved.contact,
          city: saved.city,
          state: saved.state,
          gst: saved.gst,
          email: saved.email,
          companyName: saved.companyName,
          address: saved.address,
          notes: saved.notes,
          salesPerson: saved.salesPerson || form.salesPerson || '',
        });
      }
    } catch (err) {
      showBanner(`❌ Failed to save profile: ${err?.message || 'Error'}`, 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleQuickReorder = () => {
    const latestLead = custLeads[0];
    const baseLead = latestLead ? { ...latestLead } : {};
    delete baseLead.id;
    delete baseLead.history;
    delete baseLead.manualStatus;
    addLead({
      ...baseLead,
      customerName: displayName,
      contact: displayContact,
      city: displayCity,
      state: displayState,
      gst: displayGst,
      email: displayEmail,
      date: getLocalYmd(),
      status: 'New Enquiry',
      paymentStatus: 'Pending',
      paymentReceivedAmount: 0,
      transactionId: '',
      dispatchDate: '',
      dispatchMethod: '',
      trackingId: '',
      materialReachedDate: '',
      deliveryStatus: 'Pending',
      followUpDate: '',
      lostReason: '',
      salesPerson: displaySalesPerson || baseLead.salesPerson || '',
      remarks: latestLead ? `Reorder from ${latestLead.id} (Customer 360)` : 'Reorder from Customer 360',
    });
    showBanner(`✅ Created new enquiry / reorder for ${displayName}`, 'success');
  };

  const financials = useMemo(() => summarizeCustomerFinancials(custInvoices), [custInvoices]);

  const lastContact = useMemo(() => {
    let bestMs = 0;
    let bestRaw = '';
    custLeads.forEach(l => {
      const raw = l.followUpDate || l.date;
      const ms = parseFlexibleDateMs(raw, l.timestamp);
      if (ms > bestMs) { bestMs = ms; bestRaw = raw; }
    });
    custInvoices.forEach(inv => {
      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const raw = latest.invoiceDate || inv.invoiceDate;
      const ms = parseFlexibleDateMs(raw, inv.updatedAt || inv.createdAt);
      if (ms > bestMs) { bestMs = ms; bestRaw = raw; }
    });
    return bestRaw ? normalizeDisplayDate(bestRaw) : (bestMs ? new Date(bestMs).toLocaleDateString('en-IN') : '—');
  }, [custLeads, custInvoices]);

  const countryInfo = detectCountry(`${displayCity} ${displayState} ${customer?.country || ''}`, displayContact);
  const latestLead = custLeads[0] || null;

  const resolvedCustomerId = storedProfile?.id || getCustomerProfileId({ contact: displayContact, customerName: displayName });
  const customerProductSuggestions = useMemo(() => {
    const names = [];
    custLeads.forEach(l => {
      if (l?.product) names.push(stripHtmlTags(l.product));
      (l?.productList || []).forEach(it => { if (it?.name) names.push(it.name); });
    });
    custInvoices.forEach(inv => {
      const ver = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      (ver?.items || []).forEach(it => { if (it?.name) names.push(it.name); });
    });
    return names;
  }, [custLeads, custInvoices]);
  const customerNotesCount = useMemo(
    () => getNotesForCustomer(customerNotes, {
      customerId: resolvedCustomerId,
      contact: displayContact,
      customerName: displayName,
    }).filter(n => String(n?.content || '').trim().length > 0).length,
    [customerNotes, resolvedCustomerId, displayContact, displayName]
  );

  const exportCustomerStatementPdf = async () => {
    if (exportingStmt) return;
    setExportingStmt(true);
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const compName = companySettings?.name || 'IndiaMART CRM';
      const today = getLocalYmd();

      doc.setFillColor(16, 185, 129);
      doc.rect(0, 0, 210, 26, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(15);
      doc.text(compName, 14, 12);
      doc.setFontSize(10);
      doc.setFont('helvetica', 'normal');
      doc.text(`CUSTOMER ACCOUNT STATEMENT  ·  Date: ${today}`, 14, 19);

      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text(`Account: ${displayName}`, 14, 36);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      const subParts = [
        displayContact ? `Phone: ${displayContact}` : '',
        [displayCity, displayState].filter(Boolean).join(', '),
        displayGst ? `GSTIN: ${displayGst}` : '',
      ].filter(Boolean);
      if (subParts.length) doc.text(subParts.join('  |  '), 14, 42);

      // Summary box
      doc.setFillColor(241, 245, 249);
      doc.roundedRect(14, 47, 182, 18, 2, 2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text(`Confirmed Sales: Rs. ${Math.round(financials.totalBilled).toLocaleString('en-IN')}`, 18, 54);
      doc.text(`Collected: Rs. ${Math.round(financials.totalReceived).toLocaleString('en-IN')}`, 78, 54);
      doc.text(`Balance Due: Rs. ${Math.round(financials.totalOutstanding).toLocaleString('en-IN')}`, 138, 54);
      doc.setFont('helvetica', 'normal');
      doc.text(`Confirmed Orders: ${financials.confirmedCount}   |   Open Quotes: ${financials.openQuoteCount} (Rs. ${Math.round(financials.openQuoteTotal).toLocaleString('en-IN')})`, 18, 61);

      let y = 74;
      doc.setFillColor(15, 23, 42);
      doc.rect(14, y, 182, 8, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text('Invoice #', 17, y + 5.5);
      doc.text('Date', 62, y + 5.5);
      doc.text('Status', 90, y + 5.5);
      doc.text('Total (Rs.)', 135, y + 5.5, { align: 'right' });
      doc.text('Paid (Rs.)', 165, y + 5.5, { align: 'right' });
      doc.text('Due (Rs.)', 193, y + 5.5, { align: 'right' });
      y += 10;

      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'normal');
      custInvoices.forEach((inv, idx) => {
        if (y > 275) {
          doc.addPage();
          y = 18;
        }
        const lat = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        const tot = Math.round(parseFloat(lat.totalAmount) || 0);
        const rec = Math.round(parseFloat(lat.receivedAmount) || 0);
        const due = Math.max(0, tot - rec);
        if (idx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(14, y - 4, 182, 7, 'F');
        }
        doc.text(String(inv.invoiceNumber || ''), 17, y);
        doc.text(String(lat.invoiceDate || '-'), 62, y);
        doc.text(String(lat.paymentStatus || 'Pending'), 90, y);
        doc.text(tot.toLocaleString('en-IN'), 135, y, { align: 'right' });
        doc.text(rec.toLocaleString('en-IN'), 165, y, { align: 'right' });
        doc.text(due.toLocaleString('en-IN'), 193, y, { align: 'right' });
        y += 7;
      });

      const blob = doc.output('blob');
      const safeName = String(displayName || 'Customer').replace(/[^a-z0-9]+/gi, '_').slice(0, 40);
      await shareOrDownloadBlobFile(blob, `Statement_${safeName}_${today}.pdf`, `Account Statement - ${displayName}`);
      showBanner('📄 Customer Account Statement exported!', 'success');
    } catch (err) {
      showBanner(`❌ Statement export failed: ${err?.message || 'Error'}`, 'error');
    } finally {
      setExportingStmt(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box customer360-modal" style={{ padding: 0 }} onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="customer360-header">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 0, flex: '1 1 220px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
                <div style={{ width: 44, height: 44, borderRadius: '50%', background: 'linear-gradient(135deg, var(--primary), #3b82f6)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.15rem', fontWeight: 800, color: '#fff', flexShrink: 0 }}>
                  {displayName?.[0]?.toUpperCase() || '?'}
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, overflowWrap: 'anywhere' }}>{displayName}</h2>
                    {displayCompany && (
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <Building2 size={11} /> {displayCompany}
                      </span>
                    )}
                    {countryInfo && (
                      <span style={{ fontSize: '0.7rem', background: 'var(--bg-input)', border: '1px solid var(--glass-border)', padding: '2px 8px', borderRadius: 999, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span>{countryInfo.flag}</span> <span>{countryInfo.name}</span>
                      </span>
                    )}
                    {financials.isVip && (
                      <span style={{ fontSize: '0.64rem', background: 'rgba(245,158,11,0.2)', color: '#f59e0b', padding: '2px 8px', borderRadius: 999, fontWeight: 700, border: '1px solid rgba(245,158,11,0.3)' }}>
                        ⭐ VIP
                      </span>
                    )}
                    {(custLeads.length > 1 || financials.confirmedCount > 1) && (
                      <span style={{ fontSize: '0.64rem', background: 'rgba(59,130,246,0.16)', color: '#60a5fa', padding: '2px 8px', borderRadius: 999, fontWeight: 700, border: '1px solid rgba(59,130,246,0.3)' }}>
                        🔁 Repeat
                      </span>
                    )}
                    {getSalesPersonEntries(displaySalesPerson, salesTeamMembers).map(rep => (
                      <span
                        key={rep.name}
                        style={{ fontSize: '0.64rem', background: `${rep.color}22`, color: rep.color, padding: '2px 8px', borderRadius: 999, fontWeight: 700, border: `1px solid ${rep.color}44`, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        title="Internal Account Owner (never printed on invoices)"
                      >
                        <UserCheck size={10} /> {rep.name}
                      </span>
                    ))}
                    <button
                      type="button"
                      onClick={() => document.getElementById('customer-notepad-section')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })}
                      style={{
                        fontSize: '0.64rem',
                        background: 'rgba(139,92,246,0.18)',
                        color: '#c4b5fd',
                        padding: '2px 8px',
                        borderRadius: 999,
                        fontWeight: 700,
                        border: '1px solid rgba(139,92,246,0.35)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        cursor: 'pointer',
                      }}
                      title="Jump to Customer Notepad"
                    >
                      <NotebookPen size={10} /> {customerNotesCount > 0 ? `${customerNotesCount} Note${customerNotesCount !== 1 ? 's' : ''}` : 'Notepad'}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: '0.75rem', marginTop: 4, flexWrap: 'wrap', fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                    {displayContact && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}><Phone size={11} /> {displayContact}</span>}
                    {displayEmail && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}><Mail size={11} /> {displayEmail}</span>}
                    {(displayCity || displayState) && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <MapPin size={11} /> {[displayCity, displayState].filter(Boolean).join(', ')}
                      </span>
                    )}
                    {displayGst && <span style={{ fontFamily: 'monospace', color: '#38bdf8', fontWeight: 600 }}>GST: {displayGst}</span>}
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}><Clock size={11} /> Last activity: {lastContact}</span>
                  </div>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={editingProfile ? () => setEditingProfile(false) : openEditProfile}
                style={{ fontSize: '0.74rem', padding: '0.35rem 0.65rem', minHeight: 32 }}
                title="Edit Customer Details, GSTIN, Address & Notes"
              >
                <Edit3 size={13} /> {editingProfile ? 'Cancel' : 'Edit Profile'}
              </button>
              <button className="btn-icon" onClick={onClose} style={{ flexShrink: 0 }} title="Close">
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Stats row */}
          <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.9rem', flexWrap: 'wrap' }}>
            <StatPill label="Confirmed Sales" value={`₹${financials.totalBilled.toLocaleString()}`} sub={`${financials.confirmedCount} order${financials.confirmedCount !== 1 ? 's' : ''}`} color="var(--primary)" />
            <StatPill label="Collected" value={`₹${financials.totalReceived.toLocaleString()}`} color="#10b981" />
            <StatPill label="Balance Due" value={`₹${financials.totalOutstanding.toLocaleString()}`} color={financials.totalOutstanding > 0 ? '#ef4444' : '#10b981'} />
            <StatPill label="Open Quotes" value={`₹${financials.openQuoteTotal.toLocaleString()}`} sub={`${financials.openQuoteCount} proforma`} color="#a855f7" />
            <StatPill label="Deliveries" value={`${financials.deliveredCount} Delivered`} sub={financials.inTransitCount ? `${financials.inTransitCount} in transit` : `${custLeads.length} lead${custLeads.length !== 1 ? 's' : ''}`} color="#38bdf8" />
          </div>
        </div>

        {/* Inline Edit Profile Drawer */}
        {editingProfile && (
          <form onSubmit={handleSaveProfile} style={{ padding: 'clamp(0.75rem, 3vw, 1.25rem)', background: 'var(--bg-input)', borderBottom: '1px solid var(--glass-border)' }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.65rem' }}>
              Edit Customer Profile Details
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: '0.6rem' }}>
              <div>
                <label style={{ fontSize: '0.7rem' }}>Customer Name *</label>
                <input required value={form.customerName} onChange={e => setForm(f => ({ ...f, customerName: e.target.value }))} />
              </div>
              <div>
                <label style={{ fontSize: '0.7rem' }}>Company / Farm Name</label>
                <input value={form.companyName} onChange={e => setForm(f => ({ ...f, companyName: e.target.value }))} placeholder="Optional" />
              </div>
              <div>
                <label style={{ fontSize: '0.7rem' }}>Phone</label>
                <input value={form.contact} onChange={e => setForm(f => ({ ...f, contact: e.target.value }))} placeholder="10-digit mobile" />
              </div>
              <div>
                <label style={{ fontSize: '0.7rem' }}>Email</label>
                <input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} placeholder="buyer@example.com" />
              </div>
              <div>
                <label style={{ fontSize: '0.7rem' }}>GSTIN</label>
                <input value={form.gst} onChange={e => setForm(f => ({ ...f, gst: e.target.value.toUpperCase() }))} placeholder="29AAAAA0000A1Z5" style={{ fontFamily: 'monospace' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.7rem' }}>City</label>
                <input value={form.city} onChange={e => setForm(f => ({ ...f, city: e.target.value }))} />
              </div>
              <div>
                <label style={{ fontSize: '0.7rem' }}>State</label>
                <input value={form.state} onChange={e => setForm(f => ({ ...f, state: e.target.value }))} />
              </div>
            </div>
            <div className="form-row" style={{ gap: '0.6rem', marginTop: '0.6rem' }}>
              <div>
                <label style={{ fontSize: '0.7rem' }}>Billing / Delivery Address</label>
                <input value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} placeholder="Full street / pincode address" />
              </div>
              <div>
                <label style={{ fontSize: '0.7rem' }}>Quick Profile Summary (header)</label>
                <input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Short header summary (preferred transport, terms...)" />
              </div>
            </div>
            <div className="form-row" style={{ gap: '0.6rem', marginTop: '0.6rem', alignItems: 'end' }}>
              <div>
                <label style={{ fontSize: '0.7rem', color: '#34d399', fontWeight: 700, display: 'block', marginBottom: 4 }}>
                  Assigned Sales Person(s) (Internal Only)
                </label>
                <SalesPersonSelector
                  value={form.salesPerson || ''}
                  onChange={val => setForm(f => ({ ...f, salesPerson: val }))}
                  teamMembers={salesTeamMembers}
                />
              </div>
              {custInvoices.length > 0 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.73rem', color: 'var(--text-dim)', cursor: 'pointer', paddingBottom: '0.45rem' }}>
                  <input
                    type="checkbox"
                    checked={assignExistingOrders}
                    onChange={e => setAssignExistingOrders(e.target.checked)}
                    style={{ width: 15, height: 15, accentColor: '#10b981' }}
                  />
                  <span>Also attribute all {custInvoices.length} existing invoice{custInvoices.length !== 1 ? 's' : ''} to this rep</span>
                </label>
              )}
            </div>
            {phoneEditInfo?.invalid && (
              <div style={{ marginTop: '0.6rem', padding: '0.5rem 0.75rem', borderRadius: '0.5rem', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: '#fca5a5', fontSize: '0.74rem' }}>
                ⚠️ Enter a valid phone number (at least 7 digits).
              </div>
            )}
            {phoneEditInfo && !phoneEditInfo.invalid && phoneEditInfo.exists && (
              <div style={{ marginTop: '0.6rem', padding: '0.55rem 0.75rem', borderRadius: '0.5rem', background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.35)', color: '#6ee7b7', fontSize: '0.75rem', lineHeight: 1.4 }}>
                🔗 Existing account found for <strong>{phoneEditInfo.nextNorm}</strong>: <strong>{phoneEditInfo.targetName}</strong>
                {phoneEditInfo.invoiceCount || phoneEditInfo.leadCount ? ` (${phoneEditInfo.invoiceCount} invoice${phoneEditInfo.invoiceCount !== 1 ? 's' : ''}, ${phoneEditInfo.leadCount} lead${phoneEditInfo.leadCount !== 1 ? 's' : ''})` : ''}.
                Saving will merge this account&apos;s orders, leads, prices &amp; notes into that single account.
              </div>
            )}
            {phoneEditInfo && !phoneEditInfo.invalid && !phoneEditInfo.exists && (
              <div style={{ marginTop: '0.6rem', padding: '0.5rem 0.75rem', borderRadius: '0.5rem', background: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)', color: '#7dd3fc', fontSize: '0.74rem' }}>
                ℹ️ Saving will update this phone number across all linked invoices, leads, client prices &amp; notes.
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setEditingProfile(false)} style={{ fontSize: '0.76rem', minHeight: 32 }}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={savingProfile || phoneEditInfo?.invalid} style={{ fontSize: '0.76rem', minHeight: 32 }}>
                <Check size={14} /> {savingProfile ? 'Saving...' : (phoneEditInfo?.exists ? 'Merge & Save Profile' : 'Save Profile')}
              </button>
            </div>
          </form>
        )}

        {/* Saved Address / Notes strip */}
        {!editingProfile && (displayAddress || displayNotes) && (
          <div style={{ padding: '0.65rem 1.5rem', background: 'var(--bg-card2)', borderBottom: '1px solid var(--glass-border)', fontSize: '0.75rem', color: 'var(--text-dim)', display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1.5rem' }}>
            {displayAddress && <span><strong style={{ color: 'var(--text-main)' }}>Address:</strong> {displayAddress}</span>}
            {displayNotes && <span><strong style={{ color: 'var(--text-main)' }}>Notes:</strong> {displayNotes}</span>}
          </div>
        )}

        <div className="customer360-grid">

          {/* LEFT — Leads */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', minWidth: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: '0.88rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <TrendingUp size={14} /> Lead History ({custLeads.length})
              </h3>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleQuickReorder}
                style={{ fontSize: '0.72rem', padding: '3px 9px', minHeight: 28 }}
              >
                <RefreshCw size={11} /> New Enquiry / Reorder
              </button>
            </div>

            {custLeads.length === 0 && <div style={{ color: 'var(--text-dim)', fontSize: '0.82rem', padding: '1rem', textAlign: 'center', background: 'var(--bg-card2)', borderRadius: '0.6rem' }}>No leads found</div>}

            {custLeads.map(lead => {
              const isExpanded = expandedLead === lead.id;
              const statusColor = DATA_CONFIG.getStatusColor(lead.status);
              const leadInvs = custInvoices.filter(inv => getLeadForInvoice(inv, custLeads)?.id === lead.id);
              const effDeliv = getEffectiveLeadDeliveryStatus(lead, leadInvs);

              return (
                <div key={lead.id} style={{ background: 'var(--bg-card2)', borderRadius: '0.6rem', border: '1px solid var(--glass-border)', overflow: 'hidden' }}>
                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.65rem 0.85rem', cursor: 'pointer', flexWrap: 'wrap' }}
                    onClick={() => setExpandedLead(isExpanded ? null : lead.id)}
                  >
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: statusColor, flexShrink: 0 }} />
                    <div style={{ flex: '1 1 150px', minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span style={{ fontSize: '0.68rem', fontWeight: 800, fontFamily: 'monospace', color: 'var(--primary)', background: 'rgba(16,185,129,0.14)', padding: '1px 5px', borderRadius: 4, flexShrink: 0 }}>
                          {lead.id}
                        </span>
                        <div style={{ fontWeight: 600, fontSize: '0.82rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{stripHtmlTags(lead.product) || 'No product'}</div>
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: 2 }}>{normalizeDisplayDate(lead.date)} · ₹{(lead.orderValue || 0).toLocaleString()}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, flexWrap: 'wrap' }}>
                      {effDeliv === 'Material Reached' && (
                        <span style={{ fontSize: '0.62rem', background: 'rgba(16,185,129,0.16)', color: '#10b981', padding: '2px 6px', borderRadius: 999, fontWeight: 700 }}>📦 Delivered</span>
                      )}
                      {effDeliv === 'Material Dispatched' && (
                        <span style={{ fontSize: '0.62rem', background: 'rgba(56,189,248,0.16)', color: '#38bdf8', padding: '2px 6px', borderRadius: 999, fontWeight: 700 }}>🚚 In Transit</span>
                      )}
                      <span style={{ fontSize: '0.65rem', background: `${statusColor}22`, color: statusColor, padding: '2px 7px', borderRadius: 999, fontWeight: 600 }}>{lead.status}</span>
                    </div>
                    {isExpanded ? <ChevronUp size={12} style={{ color: 'var(--text-dim)', flexShrink: 0 }} /> : <ChevronDown size={12} style={{ color: 'var(--text-dim)', flexShrink: 0 }} />}
                  </div>

                  {isExpanded && (
                    <div style={{ padding: '0.6rem 0.85rem 0.85rem', borderTop: '1px solid var(--glass-border)', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '0.4rem 1rem', fontSize: '0.75rem' }}>
                      {[
                        ['Source', lead.source],
                        ['City', [lead.city, lead.state].filter(Boolean).join(', ')],
                        ['Follow-up', normalizeDisplayDate(lead.followUpDate)],
                        ['Payment', lead.paymentStatus || 'Pending'],
                        ['Dispatch', normalizeDisplayDate(lead.dispatchDate)],
                        ['Tracking', lead.trackingId],
                      ].filter(([, v]) => v).map(([k, v]) => (
                        <div key={k}>
                          <span style={{ color: 'var(--text-dim)' }}>{k}: </span>
                          <span style={{ fontWeight: 600 }}>{v}</span>
                        </div>
                      ))}
                      {lead.remarks && (
                        <div style={{ gridColumn: '1/-1', marginTop: 4, fontStyle: 'italic', color: 'var(--text-dim)' }}>"{stripHtmlTags(lead.remarks)}"</div>
                      )}
                      {openLead && (
                        <div style={{ gridColumn: '1/-1', marginTop: 4, display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ fontSize: '0.7rem', padding: '3px 9px', minHeight: 26, gap: 4 }}
                            onClick={() => { openLead(lead.id); onClose(); }}
                          >
                            <ExternalLink size={11} /> Open {lead.id}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            <CustomerNotepadCard
              customerId={resolvedCustomerId}
              contact={displayContact}
              customerName={displayName}
              city={displayCity}
              state={displayState}
              productSuggestions={customerProductSuggestions}
              compact
            />
          </div>

          {/* RIGHT — Invoices, Client Pricing & Activity */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
            <ClientPricingCard
              contact={displayContact}
              customerName={displayName}
              city={displayCity}
              state={displayState}
              gst={displayGst}
              compact
            />

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
                <h3 style={{ margin: 0, fontSize: '0.88rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <FileText size={14} /> Invoices & Quotes ({custInvoices.length})
                </h3>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setCreateInvoiceOpen(true)}
                  style={{ fontSize: '0.72rem', padding: '3px 10px', minHeight: 28 }}
                >
                  <Plus size={12} /> New Invoice
                </button>
              </div>

              {custInvoices.length === 0 && <div style={{ color: 'var(--text-dim)', fontSize: '0.82rem', padding: '0.75rem', textAlign: 'center', background: 'var(--bg-card2)', borderRadius: '0.6rem' }}>No invoices created yet</div>}

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {custInvoices.map(inv => {
                  const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
                  const total = parseFloat(latest.totalAmount) || 0;
                  const received = parseFloat(latest.receivedAmount) || 0;
                  const pending = Math.max(0, total - received);
                  const ps = latest.paymentStatus || 'Pending';
                  const confirmed = isConfirmedOrderInvoice(inv);
                  const deliv = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);

                  return (
                    <div key={inv.invoiceNumber} style={{ background: 'var(--bg-card2)', borderRadius: '0.6rem', border: '1px solid var(--glass-border)', padding: '0.65rem 0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--primary)', cursor: 'pointer' }} onClick={() => setViewInvoice(inv)}>
                            {inv.invoiceNumber}
                          </span>
                          {deliv === 'Material Reached' && <span style={{ fontSize: '0.6rem', color: '#10b981', fontWeight: 700 }}>📦 Delivered</span>}
                          {deliv === 'Material Dispatched' && <span style={{ fontSize: '0.6rem', color: '#38bdf8', fontWeight: 700 }}>🚚 In Transit</span>}
                          {!confirmed && <span style={{ fontSize: '0.6rem', background: 'rgba(168,85,247,0.16)', color: '#c084fc', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>Quote</span>}
                        </div>
                        <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: 2 }}>{latest.invoiceDate || '—'}</div>
                        {(latest.items || []).some(it => it?.name) && (
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {(latest.items || []).map(it => it?.name).filter(Boolean).join(', ')}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: '0.85rem' }}>₹{total.toLocaleString()}</div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end', marginTop: 2 }}>
                          <span style={{ fontSize: '0.65rem', color: confirmed ? (PAY_COLOR[ps] || '#ef4444') : '#c084fc', fontWeight: 700 }}>
                            ● {confirmed ? ps : 'Proforma'}
                          </span>
                          {confirmed && pending > 0 && <span style={{ fontSize: '0.65rem', color: '#ef4444' }}>Due: ₹{pending.toLocaleString()}</span>}
                        </div>
                        <div style={{ display: 'flex', gap: 3, justifyContent: 'flex-end', marginTop: 4 }}>
                          <button className="btn-icon" style={{ minWidth: 24, minHeight: 24, color: 'var(--primary)' }} title="View / Print" onClick={() => setViewInvoice(inv)}>
                            <Eye size={12} />
                          </button>
                          {(received > 0 || (inv.cashflowEntries?.length > 0)) && (() => {
                            const cfSum = summarizeInvoiceCashflow(inv);
                            const color = cfSum.totalHeldByReps > 0 ? '#f59e0b' : (cfSum.hasEntries && cfSum.settledToCompany > 0 ? '#10b981' : '#f59e0b');
                            const title = cfSum.totalHeldByReps > 0 ? `Held by Rep: ₹${cfSum.totalHeldByReps}` : (cfSum.hasEntries && cfSum.settledToCompany > 0 ? 'Settled to Company ✓' : 'Needs Settlement Log');
                            return (
                              <button className="btn-icon" style={{ minWidth: 24, minHeight: 24, color }} title={title} onClick={() => setCashflowInvoiceNo(inv.invoiceNumber)}>
                                <Wallet size={12} />
                              </button>
                            );
                          })()}
                          <button className="btn-icon" style={{ minWidth: 24, minHeight: 24, color: '#25d366' }} title="Share PDF on WhatsApp" onClick={() => setViewInvoice({ ...inv, autoSharePdf: true })}>
                            <Share2 size={12} />
                          </button>
                          {ps !== 'Paid' && (inv.customerContact || inv.contact || displayContact) && (
                            <button
                              className="btn-icon"
                              style={{ minWidth: 24, minHeight: 24, color: '#f59e0b' }}
                              title="Send Payment Reminder on WhatsApp"
                              onClick={() => {
                                const phone = inv.customerContact || inv.contact || displayContact;
                                const msg = buildPaymentReminderMessage({ inv, latest, companySettings, messageTemplates });
                                const wa = getWhatsAppLink(phone, msg);
                                if (wa) safeOpenExternalUrl(wa);
                                else showBanner('⚠️ No valid phone number for WhatsApp reminder.', 'warning');
                              }}
                            >
                              <Bell size={12} />
                            </button>
                          )}
                          <button className="btn-icon" style={{ minWidth: 24, minHeight: 24, color: '#38bdf8' }} title="Copy / New Quote" onClick={() => setDuplicateInvoice(inv)}>
                            <Copy size={12} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Quick Actions */}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {custInvoices.length > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={exportingStmt}
                  onClick={exportCustomerStatementPdf}
                  style={{ justifyContent: 'center', fontSize: '0.78rem', color: '#38bdf8', borderColor: 'rgba(56,189,248,0.35)' }}
                  title="Download or Share Customer Account Statement PDF (works offline)"
                >
                  <FileDown size={14} /> {exportingStmt ? 'Generating...' : 'Statement PDF'}
                </button>
              )}
              {displayContact && getTelLink(displayContact) && (
                <a
                  href={getTelLink(displayContact)}
                  className="btn btn-secondary"
                  style={{ textDecoration: 'none', justifyContent: 'center', fontSize: '0.78rem', color: '#60a5fa', borderColor: 'rgba(59,130,246,0.3)' }}
                >
                  <Phone size={14} /> Call
                </a>
              )}
              {displayContact && (
                <a
                  href={getWhatsAppLink(displayContact)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary"
                  style={{ flex: 1, textDecoration: 'none', justifyContent: 'center', fontSize: '0.78rem', color: '#25d366', borderColor: 'rgba(37,211,102,0.3)' }}
                >
                  <MessageCircle size={14} /> WhatsApp Chat
                </a>
              )}
              {displayContact && financials.totalOutstanding > 0 && (
                <a
                  href={getWhatsAppLink(displayContact, `Dear ${displayName}, your outstanding balance of ₹${financials.totalOutstanding.toLocaleString()} is pending on confirmed order(s). Please clear at your earliest. Thank you!`)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary"
                  style={{ flex: 1, textDecoration: 'none', justifyContent: 'center', fontSize: '0.78rem', color: '#f59e0b', borderColor: 'rgba(245,158,11,0.3)' }}
                >
                  💰 Payment Reminder
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Invoice View / Create / Duplicate Modals */}
        <Suspense fallback={null}>
          {viewInvoice && (
            <InvoiceModal
              invoice={invoiceHistory.find(i => i.invoiceNumber === viewInvoice.invoiceNumber) || viewInvoice}
              autoSharePdf={Boolean(viewInvoice.autoSharePdf)}
              onClose={() => setViewInvoice(null)}
            />
          )}
          {createInvoiceOpen && (
            <InvoiceModal
              lead={{
                id: latestLead?.id || '',
                customerName: displayName,
                contact: displayContact,
                city: displayCity,
                state: displayState,
                gst: displayGst,
                productList: latestLead?.productList || [],
                product: latestLead?.product || '',
              }}
              onClose={() => setCreateInvoiceOpen(false)}
            />
          )}
          {duplicateInvoice && (
            <InvoiceModal
              duplicateFrom={duplicateInvoice}
              isDuplicate
              onClose={() => setDuplicateInvoice(null)}
            />
          )}
          {cashflowInvoiceNo && (
            <InvoiceCashflowModal
              invoiceNumber={cashflowInvoiceNo}
              onClose={() => setCashflowInvoiceNo(null)}
            />
          )}
        </Suspense>
      </div>
    </div>
  );
}
