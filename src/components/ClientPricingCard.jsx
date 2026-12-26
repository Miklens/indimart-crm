import { useState, useMemo } from 'react';
import { Tag, Plus, Edit3, Trash2, Check, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { findCustomerProfile, getSavedPricesForClient } from '../utils/customerPricing';
import { createProductResolver } from '../utils/productIntelligence';
import { appConfirm } from '../utils/dialogBus';

export default function ClientPricingCard({ lead = null, contact = '', customerName = '', city = '', state = '', gst = '', compact = false }) {
  const { customers, invoiceHistory, products, upsertClientProductPrice, removeClientProductPrice, showBanner } = useApp();

  const resolvedContact = contact || lead?.contact || '';
  const resolvedName = customerName || lead?.customerName || '';
  const resolvedCity = city || lead?.city || '';
  const resolvedState = state || lead?.state || '';
  const resolvedGst = gst || lead?.gst || '';

  const customerProfile = useMemo(
    () => findCustomerProfile(customers, { contact: resolvedContact, customerName: resolvedName, lead }),
    [customers, resolvedContact, resolvedName, lead]
  );

  const savedPrices = useMemo(
    () => getSavedPricesForClient({
      lead,
      customer: customerProfile,
      customers,
      invoiceHistory,
      contact: resolvedContact,
      customerName: resolvedName,
    }),
    [lead, customerProfile, customers, invoiceHistory, resolvedContact, resolvedName]
  );

  const [editing, setEditing] = useState(null); // null | { productName, price, unit, gst, hsn, isNew }
  const datalistId = `client-pricing-prods-${lead?.id || 'cust'}`;

  const openNew = () => {
    setEditing({
      productName: lead?.product || '',
      price: '',
      unit: 'Ltr',
      gst: '5',
      hsn: '',
      isNew: true,
    });
  };

  const openEdit = (entry) => {
    setEditing({
      productName: entry.productName || '',
      price: entry.price ?? '',
      unit: entry.unit || 'Ltr',
      gst: String(entry.gst ?? '5').replace('%', ''),
      hsn: entry.hsn || '',
      isNew: false,
    });
  };

  const handleProductNameChange = (val) => {
    const resolver = createProductResolver({ products });
    const resolved = resolver.resolve(val);
    const cat = resolved.catalogProduct || null;
    setEditing(prev => ({
      ...prev,
      productName: val,
      ...(cat ? {
        price: prev.price === '' ? (cat.price ?? '') : prev.price,
        gst: String(cat.gst ?? prev.gst ?? '5').replace('%', ''),
        hsn: prev.hsn || cat.hsn || '',
        unit: cat.unit || prev.unit || 'Ltr',
      } : {}),
    }));
  };

  const handleSave = (e) => {
    e.preventDefault();
    const name = String(editing?.productName || '').trim();
    if (!name) return;
    const price = parseFloat(editing.price);
    if (!Number.isFinite(price) || price < 0) {
      showBanner('❌ Enter a valid non-negative price.', 'error');
      return;
    }
    upsertClientProductPrice({
      leadId: lead?.id || '',
      contact: resolvedContact,
      customerName: resolvedName,
      city: resolvedCity,
      state: resolvedState,
      gst: resolvedGst,
      entry: {
        productName: name,
        price,
        unit: editing.unit || 'Ltr',
        gst: editing.gst || '5',
        hsn: editing.hsn || '',
        source: 'manual',
      },
    });
    showBanner(`✅ Saved ₹${price.toLocaleString()} for "${name}"`, 'success');
    setEditing(null);
  };

  const handleDelete = async (productName) => {
    if (!(await appConfirm({ title: 'Remove Saved Rate', message: `Remove saved client rate for "${productName}"?`, confirmLabel: 'Remove', tone: 'danger' }))) return;
    removeClientProductPrice({
      leadId: lead?.id || '',
      contact: resolvedContact,
      customerName: resolvedName,
      productName,
    });
    showBanner(`Removed saved rate for "${productName}"`, 'info');
  };

  return (
    <div
      className={compact ? undefined : 'glass-card'}
      style={compact
        ? { background: 'var(--bg-card2)', borderRadius: '0.65rem', border: '1px solid var(--glass-border)', padding: '0.85rem', minWidth: 0 }
        : { marginTop: '1rem', minWidth: 0 }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.65rem', flexWrap: 'wrap' }}>
        <h4 style={{ margin: 0, fontSize: compact ? '0.84rem' : '0.9rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Tag size={14} />
          <span>Client Product Prices</span>
          {savedPrices.length > 0 && (
            <span style={{ fontSize: '0.66rem', background: 'rgba(16,185,129,0.16)', color: '#10b981', padding: '1px 7px', borderRadius: 999, fontWeight: 800 }}>
              {savedPrices.length}
            </span>
          )}
        </h4>
        {!editing && (
          <button type="button" className="btn btn-secondary" onClick={openNew} style={{ fontSize: '0.72rem', padding: '3px 9px', minHeight: 28 }}>
            <Plus size={12} /> Set Price
          </button>
        )}
      </div>

      {editing && (
        <form
          onSubmit={handleSave}
          style={{ background: 'var(--bg-input)', border: '1px solid var(--glass-border)', borderRadius: '0.55rem', padding: '0.7rem', marginBottom: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
        >
          <datalist id={datalistId}>
            {products.map(p => <option key={p.id} value={p.name} />)}
          </datalist>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 96px', gap: '0.45rem' }}>
            <input
              list={datalistId}
              placeholder="Product name *"
              value={editing.productName}
              onChange={e => handleProductNameChange(e.target.value)}
              required
              disabled={!editing.isNew}
              style={{ fontSize: '0.8rem', opacity: editing.isNew ? 1 : 0.75, minWidth: 0 }}
            />
            <input
              type="number"
              placeholder="Rate ₹ *"
              min="0"
              step="any"
              value={editing.price}
              onChange={e => setEditing(prev => ({ ...prev, price: e.target.value }))}
              required
              style={{ fontSize: '0.8rem', fontWeight: 700, minWidth: 0 }}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 82px minmax(0, 1fr)', gap: '0.45rem' }}>
            <input
              placeholder="Unit (Ltr/Kg)"
              value={editing.unit}
              onChange={e => setEditing(prev => ({ ...prev, unit: e.target.value }))}
              style={{ fontSize: '0.76rem' }}
            />
            <select
              value={editing.gst}
              onChange={e => setEditing(prev => ({ ...prev, gst: e.target.value }))}
              style={{ fontSize: '0.76rem' }}
            >
              {['0', '5', '12', '18', '28'].map(g => <option key={g} value={g}>{g}% GST</option>)}
            </select>
            <input
              placeholder="HSN (opt)"
              value={editing.hsn}
              onChange={e => setEditing(prev => ({ ...prev, hsn: e.target.value }))}
              style={{ fontSize: '0.76rem' }}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.4rem' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)} style={{ fontSize: '0.72rem', padding: '3px 9px', minHeight: 28 }}>
              <X size={12} /> Cancel
            </button>
            <button type="submit" className="btn btn-primary" style={{ fontSize: '0.72rem', padding: '3px 10px', minHeight: 28 }}>
              <Check size={12} /> Save Rate
            </button>
          </div>
        </form>
      )}

      {savedPrices.length === 0 ? (
        <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', padding: '0.45rem 0' }}>
          No custom product prices saved yet. Generating an invoice automatically saves the latest version rates here.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
          {savedPrices.map(entry => (
            <div
              key={entry.productName}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.5rem',
                padding: '0.5rem 0.65rem',
                borderRadius: '0.5rem',
                background: 'var(--bg-input)',
                border: '1px solid var(--glass-border)',
              }}
            >
              <div style={{ minWidth: 0, flex: '1 1 140px' }}>
                <div style={{ fontWeight: 700, fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {entry.productName}
                </div>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                  <span>GST {entry.gst || '5'}%</span>
                  {entry.hsn && <span>• HSN {entry.hsn}</span>}
                  {entry.invoiceNumber ? (
                    <span style={{ color: '#38bdf8', fontWeight: 600 }}>
                      • {entry.invoiceNumber} (v{entry.version || 1}{entry.invoiceDate ? `, ${entry.invoiceDate}` : ''})
                    </span>
                  ) : (
                    <span style={{ color: '#f59e0b', fontWeight: 600 }}>• Custom Rate</span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexShrink: 0 }}>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--primary)' }}>
                    ₹{(parseFloat(entry.price) || 0).toLocaleString()}
                  </div>
                  <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)' }}>per {entry.unit || 'Ltr'}</div>
                </div>
                <button type="button" className="btn-icon" style={{ color: 'var(--primary)', minWidth: 26, minHeight: 26 }} title="Edit Rate" onClick={() => openEdit(entry)}>
                  <Edit3 size={12} />
                </button>
                <button type="button" className="btn-icon" style={{ color: '#ef4444', minWidth: 26, minHeight: 26 }} title="Remove Rate" onClick={() => handleDelete(entry.productName)}>
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
