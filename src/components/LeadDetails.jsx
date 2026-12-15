import { useState, lazy, Suspense } from 'react';
import { ArrowLeft, Edit, RefreshCw, Truck, PackageCheck, FileText, MessageCircle, Eye, Phone, User } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { DATA_CONFIG, detectCountry, getWhatsAppLink, getTelLink, stripHtmlTags, getLocalYmd, getEffectiveLeadDeliveryStatus } from '../utils/dataConfig';
import { safeOpenExternalUrl } from '../utils/security';
import { getSalesTeamMembers, getSalesPersonColor } from '../utils/salesTeam';
const InvoiceModal = lazy(() => import('./InvoiceModal'));
import ProductPicker from './ProductPicker';
import SalesPersonPromptModal from './SalesPersonPromptModal';
import LeadModal from './LeadModal';
import ClientPricingCard from './ClientPricingCard';
import CustomerNotepadCard from './CustomerNotepadCard';

const STATUS_OPTIONS = DATA_CONFIG.getSimpleStatusOptions();
const nowTimestamp = () => Date.now();

export default function LeadDetails({ leadId, onBack, onEdit }) {
  const { leads, customers, invoiceHistory, companySettings, updateLeadStatus, updateLeadDeliveryStatus, updateLead, addLead, showBanner } = useApp();
  const teamMembers = getSalesTeamMembers(companySettings, invoiceHistory, leads, customers);
  const { openCustomer360 } = useAppUI() || {};
  const [showInvoice, setShowInvoice] = useState(false);
  const [viewInvoice, setViewInvoice] = useState(null);
  const [salesPromptOpen, setSalesPromptOpen] = useState(false);
  const [pendingInvoiceRep, setPendingInvoiceRep] = useState(undefined);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [invoiceItems, setInvoiceItems] = useState(null);
  const [localEditOpen, setLocalEditOpen] = useState(false);
  const lead = leads.find(l => l.id === leadId);
  const currentSimpleStatus = lead ? DATA_CONFIG.getSimpleStatusLabel(lead.status) : 'New Enquiry';

  const handleGenerateInvoice = () => {
    setSalesPromptOpen(true);
  };

  const handleSalesPromptConfirm = (chosenRep) => {
    setPendingInvoiceRep(chosenRep);
    setSalesPromptOpen(false);
    const realItems = (lead?.productList || []).filter(it => it.name?.trim());
    if (realItems.length > 1) { setPickerOpen(true); }
    else { setInvoiceItems(null); setShowInvoice(true); }
  };

  if (!lead) return null;

  const countryInfo = detectCountry(`${lead.city || ''} ${lead.state || ''} ${lead.country || ''}`, lead.contact);

  const relatedInvoices = invoiceHistory.filter(inv => DATA_CONFIG.getLeadForInvoice(inv, leads)?.id === leadId);
  const effectiveDelivery = getEffectiveLeadDeliveryStatus(lead, relatedInvoices);
  const totalInvoiceValue = relatedInvoices.reduce((sum, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return sum + (parseFloat(latest.totalAmount) || 0);
  }, 0);
  const totalPaid = relatedInvoices.reduce((sum, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return sum + (parseFloat(latest.receivedAmount) || 0);
  }, 0);
  const balance = totalInvoiceValue - totalPaid;
  const payPercent = totalInvoiceValue > 0 ? Math.min((totalPaid / totalInvoiceValue) * 100, 100).toFixed(0) : 0;

  const reorder = () => {
    if (!window.confirm(`Create a new enquiry for ${lead.customerName}?`)) return;
    const rest = { ...lead };
    delete rest.id;
    delete rest.history;
    addLead({
      ...rest,
      date: getLocalYmd(),
      status: 'New Enquiry',
      paymentStatus: 'Pending',
      paymentReceivedAmount: 0,
      transactionId: '',
      dispatchDate: '',
      dispatchMethod: '',
      trackingId: '',
      materialReachedDate: '',
      remarks: `Reorder from ${lead.id}`,
      history: [{ status: 'New Enquiry', timestamp: nowTimestamp() }]
    });
    showBanner(`✅ Reorder enquiry created for ${lead.customerName}`, 'success');
    onBack();
  };

  const statusColor = DATA_CONFIG.getStatusColor(lead.status);

  return (
    <div className="page-section">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
        <button className="btn btn-secondary" onClick={onBack}><ArrowLeft size={14} /> Back to Leads</button>
        <span style={{ fontSize: '0.8rem', fontWeight: 800, fontFamily: 'monospace', color: 'var(--primary)', background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.35)', padding: '3px 9px', borderRadius: 6 }}>
          {lead.id}
        </span>
        <h2
          style={{ fontSize: '1.3rem', cursor: openCustomer360 ? 'pointer' : 'default' }}
          onClick={() => openCustomer360?.({ name: stripHtmlTags(lead.customerName), contact: lead.contact, city: stripHtmlTags(lead.city), state: stripHtmlTags(lead.state), gst: lead.gst || '' })}
          title={openCustomer360 ? 'Open Full Customer Profile (360°)' : undefined}
        >
          {stripHtmlTags(lead.customerName)}
        </h2>
        {countryInfo && (
          <span style={{ fontSize: '0.75rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)', padding: '2px 8px', borderRadius: 999, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>{countryInfo.flag}</span> <span>{countryInfo.name}</span>
          </span>
        )}
        <span style={{ color: 'var(--text-dim)', fontSize: '0.85rem' }}>{lead.contact}{stripHtmlTags(lead.city) ? ` · ${stripHtmlTags(lead.city)}${stripHtmlTags(lead.state) ? ', ' + stripHtmlTags(lead.state) : ''}` : ''}</span>
        <span style={{ marginLeft: 'auto', background: `${statusColor}22`, color: statusColor, border: `1px solid ${statusColor}44`, borderRadius: 999, padding: '3px 12px', fontSize: '0.75rem', fontWeight: 700 }}>{DATA_CONFIG.getSimpleStatusLabel(lead.status)}</span>
      </div>

      {/* Quick actions */}
      <div className="glass-card" style={{ marginBottom: '1.25rem' }}>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
          <button className="btn btn-secondary" onClick={() => { updateLeadDeliveryStatus(leadId, 'Material Dispatched'); showBanner('✅ Marked In Transit', 'success'); }}><Truck size={14} /> Mark In Transit</button>
          <button className="btn btn-secondary" onClick={() => { updateLeadDeliveryStatus(leadId, 'Material Reached'); showBanner('✅ Marked Delivered', 'success'); }}><PackageCheck size={14} /> Mark Delivered</button>
          {getTelLink(lead.contact) && (
            <a className="btn btn-secondary" href={getTelLink(lead.contact)} style={{ textDecoration: 'none' }}><Phone size={14} style={{ color: '#60a5fa' }} /> Call</a>
          )}
          <button className="btn btn-secondary" onClick={() => safeOpenExternalUrl(getWhatsAppLink(lead.contact))}><MessageCircle size={14} style={{ color: '#25d366' }} /> WhatsApp</button>
          <button className="btn btn-secondary" onClick={handleGenerateInvoice}><FileText size={14} /> Generate Invoice</button>
          <button className="btn btn-secondary" onClick={reorder}><RefreshCw size={14} /> Reorder</button>
          {openCustomer360 && (
            <button
              className="btn btn-secondary"
              onClick={() => openCustomer360({ name: stripHtmlTags(lead.customerName), contact: lead.contact, city: stripHtmlTags(lead.city), state: stripHtmlTags(lead.state), gst: lead.gst || '' })}
              style={{ borderColor: 'rgba(16,185,129,0.4)', color: 'var(--primary)' }}
            >
              <User size={14} /> Customer 360°
            </button>
          )}
          <button className="btn btn-primary" onClick={() => (onEdit ? onEdit(leadId) : setLocalEditOpen(true))}><Edit size={14} /> Edit Lead</button>
        </div>

        {/* Inline status update */}
        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid var(--glass-border)', paddingTop: '0.75rem' }}>
          <label style={{ fontSize: '0.72rem', color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>Update Status:</label>
          <select value={currentSimpleStatus} style={{ width: 'auto', minWidth: 0, maxWidth: '100%', flex: '1 1 170px' }} onChange={e => {
            const resolved = DATA_CONFIG.resolveStatusFromSimple(e.target.value);
            updateLeadStatus(leadId, resolved);
            showBanner(`✅ Updated status to ${e.target.value}`, 'success');
          }}>
            {STATUS_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
          {DATA_CONFIG.getLostStatusLabels().includes(lead.status) && (
            <input
              key={leadId + '-lr'}
              defaultValue={lead.lostReason || ''}
              onBlur={e => { if (e.target.value !== (lead.lostReason || '')) updateLead(leadId, { lostReason: e.target.value }); }}
              placeholder="Lost reason..."
              style={{ flex: 1, minWidth: 160 }}
            />
          )}
        </div>
      </div>

      {/* KPI cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(200px, 100%), 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
        <div className="kpi-card" style={{ borderLeft: '4px solid #10b981' }}>
          <div className="kpi-label">Payment Status</div>
          <div className="kpi-value" style={{ color: '#10b981', fontSize: '1.2rem' }}>₹{totalPaid.toLocaleString()} / ₹{totalInvoiceValue.toLocaleString()}</div>
          <div style={{ width: '100%', background: 'var(--bg-input)', height: 5, borderRadius: 3, marginTop: 6 }}>
            <div style={{ width: `${payPercent}%`, background: '#10b981', height: '100%', borderRadius: 3 }} />
          </div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 4 }}>Balance: ₹{balance.toLocaleString()}</div>
        </div>
        <div className="kpi-card" style={{ borderLeft: `4px solid ${effectiveDelivery === 'Material Reached' ? '#10b981' : '#3b82f6'}` }}>
          <div className="kpi-label">Shipping Status</div>
          <div className="kpi-value" style={{ color: effectiveDelivery === 'Material Reached' ? '#10b981' : '#3b82f6', fontSize: '1.1rem' }}>
            {effectiveDelivery === 'Material Reached' ? 'Delivered' : effectiveDelivery === 'Material Dispatched' ? 'In Transit' : 'Not Shipped'}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 6 }}>{lead.trackingId || 'No tracking info'}</div>
        </div>
        <div className="kpi-card" style={{ borderLeft: '4px solid #f59e0b' }}>
          <div className="kpi-label">Current Stage</div>
          <div className="kpi-value" style={{ color: '#f59e0b', fontSize: '1.1rem' }}>{DATA_CONFIG.getSimpleStatusLabel(lead.status)}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 6 }}>
            {lead.history?.length ? `Since ${new Date(lead.history[lead.history.length - 1].timestamp).toLocaleDateString()}` : 'N/A'}
          </div>
        </div>
      </div>

      <div className="lead-details-layout">
        {/* Transaction details */}
        <div className="glass-card">
          <h3 style={{ marginBottom: '1rem', color: 'var(--primary)', fontSize: '0.95rem' }}>Transaction Details</h3>
          <div className="lead-details-fields">
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Products Ordered</div>
              <div style={{ fontWeight: 600 }}>{lead.product || '-'}</div>
              {lead.productList?.length > 1 && (
                <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 2 }}>
                  {lead.productList.map((p, i) => <div key={i}>• {p.name} × {p.qty}</div>)}
                </div>
              )}
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Lead Source</div>
              <div style={{ fontWeight: 600 }}>{lead.source || '-'}</div>
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Sales Person (Internal)</div>
              <select
                value={lead.salesPerson || ''}
                onChange={e => { updateLead(leadId, { salesPerson: e.target.value }); showBanner(`Sales rep → ${e.target.value || 'Unassigned'}`, 'success'); }}
                className="table-inline-select"
                style={{ width: '100%', fontWeight: 700, color: getSalesPersonColor(lead.salesPerson, teamMembers) }}
              >
                <option value="">Unassigned</option>
                {teamMembers.filter(m => m.active !== false || m.name === lead.salesPerson).map(m => (
                  <option key={m.id || m.name} value={m.name}>{m.name}</option>
                ))}
              </select>
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Transaction ID</div>
              <input
                key={`${leadId}-txn-${lead.transactionId || ''}`}
                defaultValue={lead.transactionId || ''}
                onBlur={e => { if (e.target.value !== (lead.transactionId || '')) updateLead(leadId, { transactionId: e.target.value }); }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                className="table-inline-input" placeholder="Txn / UTR No." style={{ width: '100%' }}
              />
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Courier / Method</div>
              <input
                key={`${leadId}-dm-${lead.dispatchMethod || ''}`}
                defaultValue={lead.dispatchMethod || ''}
                onBlur={e => { if (e.target.value !== (lead.dispatchMethod || '')) updateLead(leadId, { dispatchMethod: e.target.value }); }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                className="table-inline-input" placeholder="e.g. DTDC" style={{ width: '100%' }}
              />
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Tracking / AWB #</div>
              <input
                key={`${leadId}-tid-${lead.trackingId || ''}`}
                defaultValue={lead.trackingId || ''}
                onBlur={e => { if (e.target.value !== (lead.trackingId || '')) updateLead(leadId, { trackingId: e.target.value }); }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                className="table-inline-input" placeholder="AWB number" style={{ width: '100%', fontFamily: 'monospace' }}
              />
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Dispatch Date</div>
              <input type="date" value={lead.dispatchDate || ''} onChange={e => updateLead(leadId, { dispatchDate: e.target.value })}
                className="table-inline-input" style={{ width: '100%' }} />
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Material Reached Date</div>
              <input type="date" value={lead.materialReachedDate || ''} onChange={e => updateLead(leadId, { materialReachedDate: e.target.value })}
                className="table-inline-input" style={{ width: '100%' }} />
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Payment Status</div>
              <select value={lead.paymentStatus || 'Pending'} onChange={e => updateLead(leadId, { paymentStatus: e.target.value })}
                className="table-inline-select" style={{ width: '100%', color: lead.paymentStatus === 'Paid' ? '#10b981' : lead.paymentStatus === 'Partial' ? '#f59e0b' : '#ef4444' }}>
                <option value="Pending">Pending</option>
                <option value="Partial">Partial</option>
                <option value="Paid">Paid</option>
              </select>
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Received Amount (₹)</div>
              <input
                type="number"
                key={`${leadId}-amt-${lead.paymentReceivedAmount || 0}`}
                defaultValue={lead.paymentReceivedAmount || ''}
                onBlur={e => {
                  const val = parseFloat(e.target.value) || 0;
                  if (val !== (lead.paymentReceivedAmount || 0)) updateLead(leadId, { paymentReceivedAmount: val });
                }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                className="table-inline-input" placeholder="0" style={{ width: '100%' }}
              />
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Follow-up Date</div>
              <input type="date" value={lead.followUpDate || ''} onChange={e => updateLead(leadId, { followUpDate: e.target.value })}
                className="table-inline-input" style={{ width: '100%', color: lead.followUpDate && lead.followUpDate < getLocalYmd() ? '#ef4444' : undefined }} />
            </div>
          </div>
          <div style={{ marginTop: '0.75rem' }}>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 3 }}>Customer Feedback / Rating</div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                key={`${leadId}-fb-${lead.customerFeedback || ''}`}
                defaultValue={lead.customerFeedback || ''}
                onBlur={e => { if (e.target.value !== (lead.customerFeedback || '')) updateLead(leadId, { customerFeedback: e.target.value }); }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                className="table-inline-input" placeholder="Customer feedback..." style={{ flex: 1 }}
              />
              <select value={lead.customerRating || ''} onChange={e => updateLead(leadId, { customerRating: e.target.value })}
                className="table-inline-select" style={{ width: 100 }}>
                <option value="">Rating</option>
                {['⭐','⭐⭐','⭐⭐⭐','⭐⭐⭐⭐','⭐⭐⭐⭐⭐'].map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
          </div>
          {lead.remarks && (
            <div style={{ marginTop: '0.85rem', marginBottom: '1rem' }}>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 4 }}>Remarks / Buyer Requirements</div>
              <div style={{ background: 'var(--bg-card2)', padding: '0.75rem', borderRadius: '0.5rem', fontSize: '0.82rem', border: '1px solid var(--glass-border)', display: 'flex', flexDirection: 'column', gap: '0.35rem', lineHeight: 1.45 }}>
                {stripHtmlTags(lead.remarks).split(' | ').filter(Boolean).map((part, idx) => (
                  <div key={idx}>{part}</div>
                ))}
              </div>
            </div>
          )}

          {/* Client / Lead Saved Product Prices */}
          <ClientPricingCard lead={lead} />

          {/* Customer Notepad & Discussions */}
          <CustomerNotepadCard
            contact={lead.contact}
            customerName={stripHtmlTags(lead.customerName)}
            city={stripHtmlTags(lead.city)}
            state={stripHtmlTags(lead.state)}
            productSuggestions={[
              ...(lead.product ? [stripHtmlTags(lead.product)] : []),
              ...((lead.productList || []).map(p => p?.name).filter(Boolean)),
            ]}
          />

          {/* Related invoices */}
          {relatedInvoices.length > 0 && (
            <div style={{ marginTop: '1rem' }}>
              <h4 style={{ fontSize: '0.82rem', color: 'var(--text-dim)', marginBottom: '0.5rem' }}>
                Invoices ({relatedInvoices.length})
              </h4>
              <div className="table-wrapper" style={{ maxHeight: 200, overflowY: 'auto' }}>
                <table>
                  <thead><tr><th>Invoice #</th><th>Date</th><th>Amount</th><th>Payment</th><th></th></tr></thead>
                  <tbody>
                    {relatedInvoices.map(inv => {
                      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
                      return (
                        <tr key={inv.invoiceNumber}>
                          <td style={{ fontWeight: 600, color: 'var(--primary)' }}>{inv.invoiceNumber}</td>
                          <td>{latest.invoiceDate || '-'}</td>
                          <td>₹{(latest.totalAmount || 0).toLocaleString()}</td>
                          <td style={{ color: latest.paymentStatus === 'Paid' ? '#10b981' : latest.paymentStatus === 'Partial' ? '#f59e0b' : '#ef4444' }}>
                            {latest.paymentStatus || 'Pending'}
                          </td>
                          <td>
                            <button className="btn-icon" style={{ color: '#f59e0b' }} title="View Invoice" onClick={() => setViewInvoice(inv)}>
                              <Eye size={13} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Timeline */}
        <div className="glass-card" style={{ maxHeight: 450, overflowY: 'auto' }}>
          <h3 style={{ marginBottom: '1rem', color: 'var(--primary)', fontSize: '0.95rem' }}>Lead Timeline</h3>
          {lead.history?.length ? (
            lead.history.slice().reverse().map((item, i) => (
              <div key={i} style={{ position: 'relative', paddingLeft: '1.25rem', marginBottom: '1.25rem' }}>
                <div style={{ position: 'absolute', left: 0, top: 0, bottom: -12, width: 2, background: 'var(--glass-border-strong)' }} />
                <div style={{ position: 'absolute', left: -3, top: 2, width: 8, height: 8, borderRadius: '50%', background: DATA_CONFIG.getStatusColor(item.status) }} />
                <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>{item.status}</div>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>{new Date(item.timestamp).toLocaleString()}</div>
                {item.note && <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', fontStyle: 'italic', marginTop: 2 }}>{item.note}</div>}
              </div>
            ))
          ) : (
            <div style={{ color: 'var(--text-dim)', fontSize: '0.85rem' }}>No history recorded</div>
          )}
        </div>
      </div>

      {salesPromptOpen && (
        <SalesPersonPromptModal
          lead={lead}
          onConfirm={handleSalesPromptConfirm}
          onClose={() => { setSalesPromptOpen(false); setPendingInvoiceRep(undefined); }}
        />
      )}
      {pickerOpen && (
        <ProductPicker
          lead={lead}
          onConfirm={(items) => { setInvoiceItems(items); setPickerOpen(false); setShowInvoice(true); }}
          onClose={() => { setPickerOpen(false); setPendingInvoiceRep(undefined); }}
        />
      )}
      <Suspense fallback={null}>
        {showInvoice && (
          <InvoiceModal
            leadId={leadId}
            initialItems={invoiceItems}
            initialSalesPerson={pendingInvoiceRep}
            onClose={() => { setShowInvoice(false); setInvoiceItems(null); setPendingInvoiceRep(undefined); }}
          />
        )}
        {viewInvoice && <InvoiceModal invoice={invoiceHistory.find(i => i.invoiceNumber === viewInvoice.invoiceNumber) || viewInvoice} onClose={() => setViewInvoice(null)} />}
      </Suspense>
      {localEditOpen && <LeadModal leadId={leadId} onClose={() => setLocalEditOpen(false)} />}
    </div>
  );
}
