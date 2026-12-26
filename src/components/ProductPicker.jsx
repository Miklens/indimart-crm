import { useState } from 'react';
import { X, Plus, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { resolveClientProductPrice } from '../utils/customerPricing';
import { useEscapeClose } from '../hooks/useModalBackHistory';

const EMPTY_NEW = { name: '', qty: 1, price: 0, gst: '5', hsn: '' };

export default function ProductPicker({ lead, onConfirm, onClose }) {
  useEscapeClose(true, onClose);
  const { products, customers, leads, invoiceHistory, showBanner } = useApp();

  const rawBaseItems = lead?.productList?.length
    ? lead.productList
    : lead?.product
      ? [{ name: lead.product, qty: lead.qty || 1, price: lead.orderValue || 0, gst: '5', hsn: '' }]
      : [];

  const baseItems = rawBaseItems.map(item => {
    const resolved = resolveClientProductPrice({
      productName: item.name,
      linkedProduct: item.linkedProduct || lead?.linkedProduct || '',
      lead,
      customers,
      leads,
      invoiceHistory,
      products,
    });
    const rawPrice = parseFloat(item.price) || 0;
    const useResolved = rawPrice <= 0 && resolved.price > 0;
    return {
      ...item,
      qty: parseFloat(item.qty) || 1,
      price: useResolved ? resolved.price : rawPrice,
      gst: item.gst || resolved.gst || '5',
      hsn: item.hsn || resolved.hsn || '',
      unit: item.unit || resolved.unit || 'Ltr',
      _priceBadge: useResolved
        ? (resolved.source === 'catalog' ? 'Catalog Rate' : 'Client Rate')
        : (resolved.price > 0 && resolved.price === rawPrice && resolved.source !== 'catalog' && resolved.source !== 'none' ? 'Client Rate' : null),
    };
  });

  const [items, setItems] = useState(baseItems);
  const [selected, setSelected] = useState(new Set(baseItems.map((_, i) => i)));
  const [newRow, setNewRow] = useState(null); // null = hidden, object = adding row

  const toggle = (i) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });

  const selectAll = (val) => setSelected(val ? new Set(items.map((_, i) => i)) : new Set());

  const updateExistingItem = (idx, field, val) => {
    setItems(prev => prev.map((it, i) => (i === idx ? { ...it, [field]: val, ...(field === 'price' ? { _priceBadge: null } : {}) } : it)));
  };

  const removeItem = (i) => {
    setItems(prev => prev.filter((_, idx) => idx !== i));
    setSelected(prev => {
      const next = new Set();
      prev.forEach(idx => { if (idx < i) next.add(idx); else if (idx > i) next.add(idx - 1); });
      return next;
    });
  };

  const handleAddRow = () => {
    if (!newRow?.name?.trim()) { return; }
    const resolved = resolveClientProductPrice({
      productName: newRow.name.trim(),
      lead,
      customers,
      leads,
      invoiceHistory,
      products,
    });
    const row = {
      name: newRow.name.trim(),
      qty: parseFloat(newRow.qty) || 1,
      price: parseFloat(newRow.price) || resolved.price || 0,
      gst: newRow.gst || resolved.gst || '5',
      hsn: newRow.hsn || resolved.hsn || '',
      unit: resolved.unit || 'Ltr',
      _priceBadge: resolved.price > 0 && resolved.source !== 'catalog' && resolved.source !== 'none' ? 'Client Rate' : null,
    };
    setItems(prev => {
      const next = [...prev, row];
      setSelected(s => new Set([...s, next.length - 1]));
      return next;
    });
    setNewRow(null);
  };

  const updateNewRow = (field, val) => {
    setNewRow(prev => {
      const updated = { ...prev, [field]: val };
      if (field === 'name') {
        const resolved = resolveClientProductPrice({
          productName: val,
          lead,
          customers,
          leads,
          invoiceHistory,
          products,
        });
        if (resolved.source !== 'none') {
          updated.price = resolved.price;
          updated.gst = resolved.gst || '5';
          updated.hsn = resolved.hsn || '';
          updated._hint = resolved.source !== 'catalog' ? `Client Rate: ₹${resolved.price}` : null;
        } else {
          updated._hint = null;
        }
      }
      return updated;
    });
  };

  const handleConfirm = () => {
    const chosen = items.filter((_, i) => selected.has(i));
    if (!chosen.length) { showBanner('⚠️ Please select at least one product.', 'warning'); return; }
    onConfirm(chosen);
  };

  return (
    <div className="modal-overlay" style={{ zIndex: 1100 }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-content" style={{ maxWidth: 560, padding: 0 }}>
        <div style={{ padding: '1rem', borderBottom: '1px solid var(--glass-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>Select Products for Invoice</h3>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              {lead?.id ? `${lead.id} · ` : ''}{lead?.customerName}
            </p>
          </div>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>

        <div style={{ padding: '0.85rem 1rem', maxHeight: '62dvh', overflowY: 'auto' }}>
          {items.length === 0 && !newRow && (
            <div style={{ color: 'var(--text-dim)', textAlign: 'center', padding: '1.5rem' }}>No products yet. Add one below.</div>
          )}

          {/* Existing items */}
          {items.map((item, i) => (
            <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', padding: '0.65rem 0.75rem', borderRadius: '0.5rem', background: selected.has(i) ? 'rgba(16,185,129,0.08)' : 'transparent', border: `1px solid ${selected.has(i) ? 'rgba(16,185,129,0.3)' : 'var(--glass-border)'}`, marginBottom: '0.5rem', transition: 'all 0.15s' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <input type="checkbox" checked={selected.has(i)} onChange={() => toggle(i)} style={{ accentColor: 'var(--primary)', width: 16, height: 16, flexShrink: 0, cursor: 'pointer' }} />
                <div style={{ flex: 1, cursor: 'pointer', minWidth: 0 }} onClick={() => toggle(i)}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>{item.name}</span>
                    {item._priceBadge && (
                      <span style={{
                        fontSize: '0.62rem',
                        fontWeight: 800,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: item._priceBadge === 'Client Rate' ? 'rgba(56,189,248,0.16)' : 'rgba(245,158,11,0.16)',
                        color: item._priceBadge === 'Client Rate' ? '#38bdf8' : '#f59e0b',
                      }}>
                        {item._priceBadge}
                      </span>
                    )}
                  </div>
                </div>
                <div style={{ fontWeight: 700, color: 'var(--primary)', fontSize: '0.9rem', minWidth: 65, textAlign: 'right' }}>
                  ₹{((parseFloat(item.price) || 0) * (parseFloat(item.qty) || 1)).toLocaleString()}
                </div>
                <button className="btn-icon" style={{ color: '#ef4444', padding: '2px 4px', flexShrink: 0 }} onClick={() => removeItem(i)} title="Remove">
                  <Trash2 size={13} />
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) minmax(64px, 0.85fr)', gap: '0.45rem', paddingLeft: '0.25rem' }}>
                <div>
                  <label style={{ fontSize: '0.62rem', color: 'var(--text-dim)', display: 'block' }}>Qty</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={item.qty}
                    onChange={e => updateExistingItem(i, 'qty', e.target.value)}
                    style={{ fontSize: '0.78rem', padding: '0.28rem 0.45rem', minHeight: 28 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.62rem', color: 'var(--text-dim)', display: 'block' }}>Rate (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={item.price}
                    onChange={e => updateExistingItem(i, 'price', e.target.value)}
                    style={{ fontSize: '0.78rem', padding: '0.28rem 0.45rem', minHeight: 28, fontWeight: 700 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.62rem', color: 'var(--text-dim)', display: 'block' }}>GST %</label>
                  <select
                    value={String(item.gst || '5').replace('%', '')}
                    onChange={e => updateExistingItem(i, 'gst', e.target.value)}
                    style={{ fontSize: '0.78rem', padding: '0.28rem 0.35rem', minHeight: 28 }}
                  >
                    {['0', '5', '12', '18', '28'].map(g => <option key={g} value={g}>{g}%</option>)}
                  </select>
                </div>
              </div>
            </div>
          ))}

          {/* Add new product row */}
          {newRow !== null && (
            <div style={{ background: 'rgba(59,130,246,0.06)', border: '1px dashed rgba(59,130,246,0.4)', borderRadius: '0.5rem', padding: '0.75rem', marginTop: '0.25rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                <span style={{ fontSize: '0.72rem', color: '#3b82f6', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>New Product</span>
                {newRow._hint && <span style={{ fontSize: '0.68rem', color: '#38bdf8', fontWeight: 700 }}>{newRow._hint}</span>}
              </div>
              <div className="picker-new-row">
                <div>
                  <input
                    list="picker-prod-list"
                    placeholder="Product name *"
                    value={newRow.name}
                    onChange={e => updateNewRow('name', e.target.value)}
                    autoFocus
                    style={{ width: '100%', fontSize: '0.82rem' }}
                  />
                  <datalist id="picker-prod-list">
                    {products.map(p => <option key={p.id} value={p.name} />)}
                  </datalist>
                </div>
                <input type="number" placeholder="Qty" min="0" step="any"
                  value={newRow.qty} onChange={e => updateNewRow('qty', e.target.value)}
                  style={{ fontSize: '0.82rem' }} />
                <input type="number" placeholder="Rate ₹" min="0" step="any"
                  value={newRow.price} onChange={e => updateNewRow('price', e.target.value)}
                  style={{ fontSize: '0.82rem' }} />
                <select value={newRow.gst} onChange={e => updateNewRow('gst', e.target.value)} style={{ fontSize: '0.82rem' }}>
                  {['0','5','12','18','28'].map(g => <option key={g} value={g}>{g}%</option>)}
                </select>
              </div>
              <input placeholder="HSN code (optional)" value={newRow.hsn}
                onChange={e => updateNewRow('hsn', e.target.value)}
                style={{ width: '100%', fontSize: '0.78rem', marginBottom: '0.5rem' }} />
              <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                <button className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '3px 10px' }} onClick={() => setNewRow(null)}>Cancel</button>
                <button className="btn btn-primary" style={{ fontSize: '0.75rem', padding: '3px 10px' }}
                  onClick={handleAddRow} disabled={!newRow.name?.trim()}>
                  Add →
                </button>
              </div>
            </div>
          )}

          {/* Add product button */}
          {newRow === null && (
            <button className="btn btn-secondary" style={{ width: '100%', marginTop: '0.5rem', fontSize: '0.8rem', borderStyle: 'dashed', color: 'var(--primary)', justifyContent: 'center' }}
              onClick={() => setNewRow({ ...EMPTY_NEW })}>
              <Plus size={13} /> Add Product
            </button>
          )}
        </div>

        <div style={{ padding: '0.85rem 1.1rem', borderTop: '1px solid var(--glass-border)', display: 'flex', gap: '0.6rem', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" onClick={() => selectAll(true)} style={{ fontSize: '0.78rem', padding: '0.5rem 0.85rem' }}>Select All</button>
            <button className="btn btn-secondary" onClick={() => selectAll(false)} style={{ fontSize: '0.78rem', padding: '0.5rem 0.85rem' }}>Clear All</button>
          </div>
          <button className="btn btn-primary" onClick={handleConfirm} disabled={selected.size === 0} style={{ flex: '1 1 auto', justifyContent: 'center' }}>
            Generate Invoice ({selected.size}) →
          </button>
        </div>
      </div>
    </div>
  );
}
