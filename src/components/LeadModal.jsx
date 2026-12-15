import { useState } from 'react';
import { X, Plus, Trash2, Globe } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { DATA_CONFIG, COUNTRIES, detectCountry, normalizeContact, getLocalYmd } from '../utils/dataConfig';
import { findDuplicateLeadInList } from '../utils/deduplication';
import { resolveClientProductPrice } from '../utils/customerPricing';
import { useEscapeClose } from '../hooks/useModalBackHistory';
import { getSalesTeamMembers } from '../utils/salesTeam';

const EMPTY_ROW = { name: '', qty: 1, price: 0, gst: '5', hsn: '', _lastHint: null };

export default function LeadModal({ leadId, onClose }) {
  useEscapeClose(true, onClose);
  const { leads, customers, invoiceHistory, products, companySettings, addLead, updateLead, showBanner } = useApp();
  const teamMembers = getSalesTeamMembers(companySettings, invoiceHistory, leads, customers);
  const [autofillToast, setAutofillToast] = useState(false);
  const [allowDuplicateAnyway, setAllowDuplicateAnyway] = useState(false);
  const existing = leadId ? leads.find(l => l.id === leadId) : null;

  const [form, setForm] = useState(() => {
    if (existing) {
      const detected = detectCountry(`${existing.city || ''} ${existing.state || ''}`, existing.contact);
      return {
        date: existing.date?.includes('T') ? existing.date.split('T')[0] : (existing.date || ''),
        customerName: existing.customerName || '',
        contact: existing.contact || '',
        city: existing.city || '',
        state: existing.state || '',
        country: existing.country || detected.name,
        gst: existing.gst || '',
        source: existing.source || 'IndiaMART Direct',
        status: existing.status || 'New Enquiry',
        followUpDate: existing.followUpDate || '',
        salesPerson: existing.salesPerson || '',
        remarks: existing.remarks || '',
        lostReason: existing.lostReason || '',
      };
    }
    return {
      date: getLocalYmd(),
      customerName: '', contact: '', city: '', state: '', country: 'India', gst: '',
      source: 'IndiaMART Direct', status: 'New Enquiry',
      followUpDate: '', salesPerson: companySettings?.defaultSalesPerson || '', remarks: '', lostReason: '',
    };
  });

  const [productRows, setProductRows] = useState(() => {
    if (existing) {
      return existing.productList?.length
        ? existing.productList
        : [{ name: existing.product || '', qty: 1, price: existing.orderValue || 0, gst: '5', hsn: '' }];
    }
    return [{ ...EMPTY_ROW }];
  });

  const orderValue = parseFloat(productRows.reduce((sum, row) => {
    const base = (parseFloat(row.price) || 0) * (parseFloat(row.qty) || 0);
    const tax = base * ((parseFloat(row.gst) || 0) / 100);
    return sum + base + tax;
  }, 0).toFixed(2));

  const updateRow = (idx, field, value) => {
    setProductRows(prev => {
      const updated = [...prev];
      updated[idx] = { ...updated[idx], [field]: value };
      if (field === 'name') {
        const resolved = resolveClientProductPrice({
          productName: value,
          lead: existing || { contact: form.contact, customerName: form.customerName },
          customers,
          leads,
          invoiceHistory,
          products,
        });
        if (resolved.source !== 'none') {
          updated[idx].price = resolved.price;
          updated[idx].gst = resolved.gst || '5';
          updated[idx].hsn = resolved.hsn || '';
          updated[idx].unit = resolved.unit || updated[idx].unit || 'Ltr';
          updated[idx]._lastHint = resolved.source !== 'catalog'
            ? { price: resolved.price, source: resolved.source, invoiceNumber: resolved.invoiceNumber }
            : null;
        } else {
          updated[idx]._lastHint = null;
        }
      }
      return updated;
    });
  };

  const normFn = r => normalizeContact(r) || String(r || '').trim();
  const autoFill = (phone) => {
    if (!phone || phone.length < 5) return;
    const detected = detectCountry('', phone);
    if (detected.name !== 'India') {
      setForm(f => ({ ...f, country: detected.name }));
    }
    const pastLead = leads.slice().reverse().find(l => normFn(l.contact) === normFn(phone));
    if (pastLead) {
      setForm(f => ({
        ...f,
        customerName: f.customerName || pastLead.customerName,
        city: f.city || pastLead.city || '',
        state: f.state || pastLead.state || '',
        country: f.country || pastLead.country || detected.name,
        gst: f.gst || pastLead.gst || '',
      }));
      const firstRowEmpty = productRows.length === 1 && !productRows[0].name;
      if (firstRowEmpty) {
        const lastOrder = leads.slice().reverse().find(l => normFn(l.contact) === normFn(phone) && (l.productList?.length || l.product));
        if (lastOrder) {
          const items = lastOrder.productList?.length
            ? lastOrder.productList
            : [{ name: lastOrder.product, qty: 1, price: Math.round(((parseFloat(lastOrder.orderValue) || 0) / 1.05) * 100) / 100, gst: '5', hsn: '' }];
          setProductRows(items);
          setAutofillToast(true);
          setTimeout(() => setAutofillToast(false), 2500);
        }
      }
    }
  };

  const handleCityChange = (cityVal) => {
    const detected = detectCountry(cityVal);
    setForm(f => ({
      ...f,
      city: cityVal,
      country: detected.name !== 'India' ? detected.name : f.country,
    }));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const productList = productRows.filter(r => r.name?.trim());
    const baseData = {
      ...form,
      contact: form.contact.trim(),
      productList,
      product: productList.map(p => p.name).join(', '),
      orderValue,
      timestamp: Date.now(),
    };
    if (existing) {
      const oldStatus = existing.status;
      const history = [...(existing.history || [])];
      if (oldStatus !== form.status) {
        history.push({ status: form.status, timestamp: Date.now(), note: `Updated from ${oldStatus}` });
      }
      updateLead(leadId, { ...baseData, history });
      showBanner(`✅ Lead ${leadId} updated.`, 'success');
    } else {
      const res = addLead(baseData, { allowDuplicate: allowDuplicateAnyway });
      if (!res?.mergedLeadId) {
        showBanner('✅ New lead created!', 'success');
      }
    }
    onClose();
  };

  const potentialDuplicate = !existing && form.contact?.trim()
    ? findDuplicateLeadInList(leads, {
        ...form,
        product: productRows.map(r => r.name).filter(Boolean).join(', '),
      })
    : null;

  const isLost = DATA_CONFIG.getLostStatusLabels().includes(form.status);
  const customerSuggestions = [...new Map(leads.map(l => [l.contact, l])).values()];

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-content wide">
        <div className="modal-header">
          <h2>{existing ? 'Edit Lead' : 'New Enquiry'}</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            {autofillToast && (
              <span style={{ background: 'var(--primary)', color: '#fff', fontSize: '0.7rem', fontWeight: 600, padding: '3px 12px', borderRadius: 20, animation: 'fadeIn 0.2s' }}>
                ✅ Last Order Pre-filled
              </span>
            )}
            <button className="btn-icon" onClick={onClose}><X size={18} /></button>
          </div>
        </div>

        {/* Datalists for autocomplete */}
        <datalist id="contact-suggestions">
          {customerSuggestions.map(l => <option key={l.contact} value={l.contact}>{l.customerName}</option>)}
        </datalist>
        <datalist id="name-suggestions">
          {customerSuggestions.map(l => <option key={l.contact} value={l.customerName} />)}
        </datalist>
        <datalist id="city-suggestions">
          {[...new Set(leads.map(l => l.city).filter(Boolean))].map(c => <option key={c} value={c} />)}
        </datalist>

        <form onSubmit={handleSubmit}>
          <div className="form-row three" style={{ marginBottom: '0.75rem' }}>
            <div className="form-group">
              <label>Date</label>
              <input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} required />
            </div>
            <div className="form-group">
              <label>Contact (Mobile / International Phone)</label>
              <input 
                type="text" 
                list="contact-suggestions" 
                value={form.contact} 
                onChange={e => { setForm(f => ({ ...f, contact: e.target.value })); autoFill(e.target.value); }} 
                placeholder="e.g. 9876543210 or +1..., +971..." 
                required 
              />
            </div>
            <div className="form-group">
              <label>Customer / Business Name</label>
              <input type="text" list="name-suggestions" value={form.customerName} onChange={e => setForm(f => ({ ...f, customerName: e.target.value }))} required />
            </div>
          </div>

          {potentialDuplicate && (
            <div style={{
              marginBottom: '0.75rem',
              padding: '0.6rem 0.85rem',
              borderRadius: '0.5rem',
              background: 'rgba(245,158,11,0.1)',
              border: '1px solid rgba(245,158,11,0.35)',
              fontSize: '0.76rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              flexWrap: 'wrap',
              color: '#fbbf24',
            }}>
              <span>
                ⚠️ Matching active lead exists: <strong>{potentialDuplicate.id}</strong> ({potentialDuplicate.customerName} · {potentialDuplicate.date || 'recent'}). Saving will merge into it automatically.
              </span>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: 'var(--text-main)', fontSize: '0.74rem', margin: 0 }}>
                <input
                  type="checkbox"
                  checked={allowDuplicateAnyway}
                  onChange={e => setAllowDuplicateAnyway(e.target.checked)}
                />
                Create separate lead anyway
              </label>
            </div>
          )}

          <div className="form-row-4">
            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <Globe size={13} style={{ color: 'var(--primary)' }} /> Country
              </label>
              <select value={form.country} onChange={e => setForm(f => ({ ...f, country: e.target.value }))}>
                {COUNTRIES.map(c => (
                  <option key={c.code} value={c.name}>
                    {c.flag} {c.name} ({c.dial})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>City / Location</label>
              <input type="text" list="city-suggestions" value={form.city} onChange={e => handleCityChange(e.target.value)} placeholder="City / Province" />
            </div>
            <div className="form-group">
              <label>State / Region</label>
              <input type="text" value={form.state} onChange={e => setForm(f => ({ ...f, state: e.target.value }))} placeholder="State / Emirate" />
            </div>
            <div className="form-group">
              <label>GST / Tax ID</label>
              <input type="text" value={form.gst} onChange={e => setForm(f => ({ ...f, gst: e.target.value }))} placeholder="GSTIN or Tax Reg #" />
            </div>
          </div>

          <div className="form-row" style={{ marginBottom: '0.75rem' }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Lead Source</label>
              <select value={form.source} onChange={e => setForm(f => ({ ...f, source: e.target.value }))}>
                {DATA_CONFIG.sources.map(s => <option key={s}>{s}</option>)}
              </select>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Sales Person (Internal)</label>
              <select value={form.salesPerson} onChange={e => setForm(f => ({ ...f, salesPerson: e.target.value }))}>
                <option value="">Unassigned</option>
                {teamMembers.filter(m => m.active !== false || m.name === form.salesPerson).map(m => (
                  <option key={m.id || m.name} value={m.name}>{m.name}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Product Rows */}
          <div style={{ marginBottom: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
              <label style={{ fontSize: '0.75rem', color: 'var(--text-dim)', fontWeight: 600, textTransform: 'uppercase' }}>Products / Items</label>
              <button type="button" className="btn btn-secondary" style={{ padding: '0.25rem 0.6rem', fontSize: '0.72rem' }} onClick={() => setProductRows(r => [...r, { ...EMPTY_ROW }])}>
                <Plus size={12} /> Add Row
              </button>
            </div>
            {productRows.map((row, idx) => {
              const rowBase = (parseFloat(row.price) || 0) * (parseFloat(row.qty) || 0);
              const rowTax = rowBase * ((parseFloat(row.gst) || 0) / 100);
              const rowTotal = rowBase + rowTax;
              return (
                <div key={idx} style={{ marginBottom: '0.5rem', background: 'rgba(255,255,255,0.02)', padding: '0.5rem', borderRadius: '0.5rem' }}>
                  <div className="product-row-grid">
                    <div>
                      <input list="prod-suggestions" placeholder="Product name" value={row.name} onChange={e => updateRow(idx, 'name', e.target.value)} required style={{ width: '100%' }} />
                      {row._lastHint != null && (
                        <div style={{ fontSize: '0.62rem', color: '#38bdf8', fontWeight: 700, marginTop: 2 }}>
                          {typeof row._lastHint === 'object'
                            ? `Client Rate: ₹${Number(row._lastHint.price).toLocaleString()}${row._lastHint.invoiceNumber ? ` (${row._lastHint.invoiceNumber})` : ''}`
                            : `Last: ₹${Number(row._lastHint).toLocaleString()}`}
                        </div>
                      )}
                    </div>
                    <input type="number" placeholder="Qty" value={row.qty} onChange={e => updateRow(idx, 'qty', e.target.value)} min="0" step="any" />
                    <input type="number" placeholder="Price" value={row.price} onChange={e => updateRow(idx, 'price', e.target.value)} min="0" step="any" />
                    <select value={row.gst} onChange={e => updateRow(idx, 'gst', e.target.value)}>
                      {['0','5','12','18','28'].map(g => <option key={g} value={g}>{g}%</option>)}
                    </select>
                    <div style={{ textAlign: 'right', fontWeight: 600, color: 'var(--primary)', fontSize: '0.8rem' }}>₹{rowTotal.toLocaleString()}</div>
                    <button type="button" className="btn-icon" style={{ color: '#ef4444' }} onClick={() => setProductRows(r => r.filter((_, i) => i !== idx))} disabled={productRows.length === 1}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
            <datalist id="prod-suggestions">
              {products.map(p => <option key={p.id} value={p.name} />)}
            </datalist>
            <div style={{ textAlign: 'right', fontWeight: 700, color: 'var(--primary)' }}>
              Total: ₹{orderValue.toLocaleString()}
            </div>
          </div>

          <div className="form-row" style={{ marginBottom: '0.75rem' }}>
            {existing && (
              <div className="form-group">
                <label>Status</label>
                <select value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value }))}>
                  <optgroup label="Pipeline">
                    {['New Enquiry','Contacted','Requirement Discussed','Quotation Requested','Quotation Sent','Negotiation'].map(s => <option key={s}>{s}</option>)}
                  </optgroup>
                  <optgroup label="Won">
                    {['Converted','Purchased','Repeat Customer','Material Dispatched','Material Reached'].map(s => <option key={s}>{s}</option>)}
                  </optgroup>
                  <optgroup label="Lost">
                    {['No Response','Not Interested','No Current Requirement','Invalid Lead','Closed Lost'].map(s => <option key={s}>{s}</option>)}
                  </optgroup>
                </select>
              </div>
            )}
            <div className="form-group">
              <label>Follow-up Date</label>
              <input type="date" value={form.followUpDate} onChange={e => setForm(f => ({ ...f, followUpDate: e.target.value }))} />
            </div>
          </div>

          {isLost && (
            <div className="form-group">
              <label>Lost Reason</label>
              <select value={form.lostReason} onChange={e => setForm(f => ({ ...f, lostReason: e.target.value }))}>
                <option value="">Select reason...</option>
                {DATA_CONFIG.lostReasons.map(r => <option key={r}>{r}</option>)}
              </select>
            </div>
          )}

          <div className="form-group">
            <label>Remarks</label>
            <textarea value={form.remarks} onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))} rows={2} style={{ resize: 'vertical' }} />
          </div>

          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1rem' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary">{existing ? 'Save Changes' : (potentialDuplicate && !allowDuplicateAnyway ? `Merge into ${potentialDuplicate.id}` : 'Create Lead')}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
