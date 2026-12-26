import { useMemo, useState } from 'react';
import { Plus, Edit3, Trash2, X, Search, Sparkles, Link2, Layers } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { PRODUCT_CATEGORIES } from '../utils/dataConfig';
import {
  createProductResolver,
  inferProductCategory,
  normalizeCatalogAliases,
} from '../utils/productIntelligence';
import { computeProductDemandAnalytics } from '../utils/productDemand';
import { useEscapeClose } from '../hooks/useModalBackHistory';
import { appConfirm } from '../utils/dialogBus';

function ProductModal({ product, onClose, onSave, companySettings }) {
  useEscapeClose(true, onClose);
  const existingAliases = normalizeCatalogAliases(product?.aliases);
  const [form, setForm] = useState({
    name: product?.name || '',
    price: product?.price || '',
    costPrice: product?.costPrice || '',
    unit: product?.unit || 'Ltr',
    hsn: product?.hsn || '',
    gst: product?.gst || '5',
    category: product?.category || '',
    aliasesText: existingAliases.join(', '),
  });
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [customCategoryName, setCustomCategoryName] = useState('');

  const allCategories = [
    ...PRODUCT_CATEGORIES,
    ...(companySettings?.customCategories || []),
  ];

  const handle = (e) => {
    e.preventDefault();
    const finalCategory = showCustomInput ? customCategoryName.trim() : form.category;
    const aliases = normalizeCatalogAliases(form.aliasesText);
    onSave({
      name: form.name,
      hsn: form.hsn,
      gst: form.gst,
      unit: form.unit || 'Ltr',
      category: finalCategory,
      price: parseFloat(form.price) || 0,
      costPrice: parseFloat(form.costPrice) || 0,
      aliases,
    }, showCustomInput ? finalCategory : null);
  };

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-content" style={{ maxWidth: 460 }}>
        <div className="modal-header">
          <h2>{product ? 'Edit Product' : 'Add New Product'}</h2>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handle}>
          <div className="form-group">
            <label>Product Name</label>
            <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required />
          </div>

          <div className="form-group">
            <label>Category / Group</label>
            <select
              value={showCustomInput ? '__custom__' : form.category}
              onChange={e => {
                if (e.target.value === '__custom__') {
                  setShowCustomInput(true);
                  setForm(f => ({ ...f, category: '' }));
                } else {
                  setShowCustomInput(false);
                  setForm(f => ({ ...f, category: e.target.value }));
                }
              }}
            >
              <option value="">Select category...</option>
              {allCategories.map(c => <option key={c} value={c}>{c}</option>)}
              <option value="__custom__" style={{ fontWeight: 'bold', color: 'var(--primary)' }}>+ Add Custom Category...</option>
            </select>
          </div>

          {showCustomInput && (
            <div className="form-group animate-fade-in" style={{ marginTop: '0.5rem', padding: '0.5rem', background: 'var(--bg-input)', borderRadius: '0.4rem', border: '1px solid var(--glass-border)' }}>
              <label style={{ fontSize: '0.72rem' }}>Custom Category Name</label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  value={customCategoryName}
                  onChange={e => setCustomCategoryName(e.target.value)}
                  placeholder="e.g. Organic Soil"
                  required
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setShowCustomInput(false);
                    setCustomCategoryName('');
                  }}
                  style={{ padding: '0 0.75rem', fontSize: '0.75rem' }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="form-row">
            <div className="form-group"><label>Selling Price (₹)</label><input type="number" value={form.price} onChange={e => setForm(f => ({ ...f, price: e.target.value }))} min="0" step="any" required /></div>
            <div className="form-group"><label>Cost Price (₹) <span style={{ fontSize: '0.68rem', color: 'var(--text-dim)', fontWeight: 400 }}>(Internal)</span></label><input type="number" value={form.costPrice} onChange={e => setForm(f => ({ ...f, costPrice: e.target.value }))} min="0" step="any" placeholder="Optional" /></div>
          </div>
          {(parseFloat(form.price) > 0 && parseFloat(form.costPrice) > 0) && (
            <div style={{ fontSize: '0.74rem', marginBottom: '0.75rem', padding: '0.4rem 0.65rem', borderRadius: '0.45rem', background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', color: '#10b981', fontWeight: 700 }}>
              Unit Gross Profit: ₹{Math.round((parseFloat(form.price) - parseFloat(form.costPrice)) * 100) / 100} ({(((parseFloat(form.price) - parseFloat(form.costPrice)) / parseFloat(form.price)) * 100).toFixed(1)}% margin)
            </div>
          )}
          <div className="form-row">
            <div className="form-group"><label>HSN Code</label><input value={form.hsn} onChange={e => setForm(f => ({ ...f, hsn: e.target.value }))} /></div>
            <div className="form-group">
              <label>Unit</label>
              <select value={form.unit} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))}>
                {['Ltr', 'Kg', 'Bottle', 'Bag', 'Can', 'Packet', 'Unit', 'Pcs'].map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
          </div>
          <div className="form-group">
            <label>GST %</label>
            <select value={form.gst} onChange={e => setForm(f => ({ ...f, gst: e.target.value }))}>
              {['0', '5', '12', '18', '28'].map(g => <option key={g} value={g}>{g}%</option>)}
            </select>
          </div>
          <div className="form-group">
            <label>Alternate Names / Aliases (comma-separated)</label>
            <input
              value={form.aliasesText}
              onChange={e => setForm(f => ({ ...f, aliasesText: e.target.value }))}
              placeholder="e.g. Trichoderma Viride, Mikderma-Trichoderma"
            />
            <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 4 }}>
              Any lead enquiry, IndiaMART subject, or invoice line matching these aliases automatically links to this product.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1rem' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary">{product ? 'Save' : 'Add Product'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function Catalog() {
  const { products, leads, invoiceHistory, addProduct, updateProduct, deleteProduct, showBanner, companySettings, saveSettings } = useApp();
  const [editProduct, setEditProduct] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showOnlyCatalogStats, setShowOnlyCatalogStats] = useState(true);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [aliasTargetByKey, setAliasTargetByKey] = useState({});

  const allCategoryChoices = [
    ...new Set([
      ...PRODUCT_CATEGORIES,
      ...(companySettings?.customCategories || []),
      ...products.map(p => p.category).filter(Boolean),
    ]),
  ];

  const resolver = useMemo(
    () => createProductResolver({ products, leads, invoiceHistory }),
    [products, leads, invoiceHistory]
  );

  const catalogAudit = useMemo(() => resolver.auditCatalogHealth(), [resolver]);

  const { productsList } = useMemo(
    () => computeProductDemandAnalytics({ leads, invoiceHistory, products }),
    [leads, invoiceHistory, products]
  );

  const filteredProducts = products.filter(p => {
    const q = search.trim().toLowerCase();
    const aliases = normalizeCatalogAliases(p.aliases);
    const matchSearch = !q ||
      String(p.name || '').toLowerCase().includes(q) ||
      String(p.hsn || '').toLowerCase().includes(q) ||
      String(p.category || '').toLowerCase().includes(q) ||
      aliases.some(a => a.toLowerCase().includes(q));
    const matchCat = categoryFilter === 'all' || (p.category || '') === categoryFilter;
    return matchSearch && matchCat;
  });

  const handleSave = (data, newCustomCategory) => {
    if (newCustomCategory) {
      const currentCustom = companySettings?.customCategories || [];
      if (!currentCustom.includes(newCustomCategory)) {
        saveSettings({
          ...(companySettings || {}),
          customCategories: [...currentCustom, newCustomCategory],
        });
      }
    }
    if (editProduct) {
      updateProduct(editProduct.id, data);
      showBanner('Product updated.', 'success');
      setEditProduct(null);
    } else {
      addProduct(data);
      showBanner('Product added.', 'success');
      setShowAdd(false);
    }
  };

  const handleLinkAliasToProduct = (suggestion, targetProductId) => {
    const target = products.find(p => p.id === targetProductId);
    if (!target) return;
    const existing = normalizeCatalogAliases(target.aliases);
    const toAdd = [suggestion.name, ...(suggestion.variants || [])].filter(Boolean);
    const nextAliases = Array.from(new Set([...existing, ...toAdd]));
    updateProduct(target.id, { aliases: nextAliases });
    showBanner(`🔗 Linked "${suggestion.name}" as alias of "${target.name}".`, 'success');
  };

  const statsEntries = useMemo(() => {
    return productsList
      .filter(st => !showOnlyCatalogStats || st.catalogLinked)
      .sort((a, b) => (b.salesRevenue - a.salesRevenue) || (b.leadEnquiries - a.leadEnquiries));
  }, [productsList, showOnlyCatalogStats]);

  const topUncatalogued = catalogAudit.uncataloguedSuggestions.slice(0, 6);

  return (
    <div className="page-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">Product Catalog</h2>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 2 }}>
            Showing {filteredProducts.length} of {products.length} product{products.length !== 1 ? 's' : ''}
            {catalogAudit.unifiedVariants.length > 0 && ` · Smart engine auto-unified variants for ${catalogAudit.unifiedVariants.length} product${catalogAudit.unifiedVariants.length !== 1 ? 's' : ''}`}
          </div>
        </div>
        <button className="btn btn-primary" onClick={() => setShowAdd(true)}><Plus size={14} /> Add Product</button>
      </div>

      {/* Smart Uncatalogued & Alias Discovery Banner */}
      {topUncatalogued.length > 0 && (
        <div className="glass-card" style={{ marginBottom: '1.15rem', borderLeft: '3px solid #38bdf8' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: '0.65rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: '0.88rem' }}>
              <Sparkles size={15} style={{ color: '#38bdf8' }} />
              <span>Smart Product Intelligence: Unlinked Items Found in Leads &amp; Invoices</span>
            </div>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
              Add to Catalog or link as an alias of an existing product
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(270px, 100%), 1fr))', gap: '0.55rem' }}>
            {topUncatalogued.map(item => {
              const inferredCat = item.category !== 'Other / Unlinked' ? item.category : inferProductCategory(item.name);
              const targetId = aliasTargetByKey[item.canonicalKey] || '';
              return (
                <div
                  key={item.canonicalKey}
                  style={{
                    background: 'var(--bg-card2)',
                    border: '1px solid var(--glass-border)',
                    borderRadius: '0.55rem',
                    padding: '0.6rem 0.7rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.45rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.84rem', overflowWrap: 'anywhere' }}>{item.name}</div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>
                        {inferredCat} · {item.invoiceCount} inv · {item.leadCount} lead{item.leadCount !== 1 ? 's' : ''}
                      </div>
                    </div>
                    {item.revenue > 0 && (
                      <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#10b981', flexShrink: 0 }}>
                        ₹{Math.round(item.revenue).toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ fontSize: '0.68rem', minHeight: 26, padding: '0.2rem 0.5rem', color: '#10b981', borderColor: 'rgba(16,185,129,0.35)' }}
                      onClick={() => {
                        addProduct({
                          name: item.name,
                          category: inferredCat !== 'Other / Unlinked' ? inferredCat : '',
                          price: 0,
                          gst: '5',
                          hsn: '',
                          aliases: item.variants || [],
                        });
                        showBanner(`✅ Added "${item.name}" to Catalog.`, 'success');
                      }}
                    >
                      <Plus size={11} /> Add New
                    </button>
                    {products.length > 0 && (
                      <div style={{ display: 'flex', gap: 4, flex: 1, minWidth: 140 }}>
                        <select
                          value={targetId}
                          onChange={e => setAliasTargetByKey(prev => ({ ...prev, [item.canonicalKey]: e.target.value }))}
                          style={{ fontSize: '0.68rem', padding: '0.18rem 0.35rem', minHeight: 26, flex: 1 }}
                        >
                          <option value="">Map to existing...</option>
                          {products.map(p => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                        {targetId && (
                          <button
                            type="button"
                            className="btn btn-primary"
                            style={{ fontSize: '0.68rem', minHeight: 26, padding: '0.2rem 0.45rem' }}
                            onClick={() => handleLinkAliasToProduct(item, targetId)}
                            title="Link as Alias"
                          >
                            <Link2 size={11} /> Link
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.65rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', flex: '1 1 180px', minWidth: 0 }}>
          <Search size={14} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search product name, alias, HSN, or category..."
            style={{ paddingLeft: '2.2rem' }}
          />
        </div>
        <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)} style={{ minWidth: 0, width: 'auto', flex: '0 1 180px' }}>
          <option value="all">All Categories</option>
          {allCategoryChoices.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {/* Mobile Touch Cards for Catalog */}
      <div className="mobile-only" style={{ marginBottom: '1.25rem' }}>
        {filteredProducts.length === 0 ? (
          <div className="glass-card" style={{ textAlign: 'center', padding: '1.75rem 1rem', color: 'var(--text-dim)', fontSize: '0.84rem' }}>
            {products.length === 0 ? 'No products yet. Add products to auto-fill in lead forms.' : 'No products matching search/filter.'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {filteredProducts.map(p => {
              const aliases = normalizeCatalogAliases(p.aliases);
              return (
                <div key={p.id} className="glass-card" style={{ padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.94rem', color: 'var(--text-main)', overflowWrap: 'anywhere' }}>{p.name}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 2 }}>
                        {p.category || 'Uncategorized'} · {p.unit || 'Ltr'} · HSN: {p.hsn || '-'} · GST: {p.gst || '5'}%
                      </div>
                      {(parseFloat(p.costPrice) > 0 && parseFloat(p.price) > 0) && (
                        <div style={{ fontSize: '0.7rem', color: '#10b981', fontWeight: 700, marginTop: 2 }}>
                          Cost: ₹{parseFloat(p.costPrice).toLocaleString()} · Margin: {(((p.price - p.costPrice) / p.price) * 100).toFixed(1)}%
                        </div>
                      )}
                    </div>
                    <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--primary)', flexShrink: 0 }}>
                      ₹{(p.price || 0).toLocaleString()}
                    </div>
                  </div>
                  {aliases.length > 0 && (
                    <div style={{ fontSize: '0.68rem', color: '#38bdf8', display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                      <Layers size={10} /> Aliases: {aliases.join(', ')}
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, paddingTop: '0.35rem', borderTop: '1px solid var(--glass-border)' }}>
                    <button className="btn btn-secondary" style={{ fontSize: '0.74rem', minHeight: 30, padding: '0.25rem 0.65rem', color: 'var(--primary)' }} onClick={() => setEditProduct(p)}>
                      <Edit3 size={13} /> Edit
                    </button>
                    <button className="btn btn-danger" style={{ fontSize: '0.74rem', minHeight: 30, padding: '0.25rem 0.65rem' }} onClick={async () => { if (await appConfirm({ title: 'Delete Product', message: `Delete "${p.name}" from catalog?`, confirmLabel: 'Delete', tone: 'danger' })) { deleteProduct(p.id); showBanner('Product deleted.', 'info'); } }}>
                      <Trash2 size={13} /> Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="table-wrapper desktop-only" style={{ marginBottom: '1.5rem' }}>
        <table>
          <thead><tr><th>Product Name</th><th>Category</th><th>HSN</th><th>GST</th><th>Sell Price</th><th>Cost / Margin</th><th>Actions</th></tr></thead>
          <tbody>
            {filteredProducts.length === 0 && (
              <tr><td colSpan={7} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-dim)' }}>{products.length === 0 ? 'No products yet. Add products to auto-fill in lead forms.' : 'No products matching search/filter.'}</td></tr>
            )}
            {filteredProducts.map(p => {
              const aliases = normalizeCatalogAliases(p.aliases);
              return (
                <tr key={p.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{p.name}</div>
                    {aliases.length > 0 && (
                      <div style={{ fontSize: '0.68rem', color: '#38bdf8', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                        <Layers size={10} /> Aliases: {aliases.join(', ')}
                      </div>
                    )}
                  </td>
                  <td style={{ color: 'var(--text-dim)', fontSize: '0.85rem' }}>{p.category || '-'}</td>
                  <td>{p.hsn || '-'}</td>
                  <td>{p.gst || '5'}%</td>
                  <td style={{ fontWeight: 700, color: 'var(--primary)' }}>₹{(p.price || 0).toLocaleString()} <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)', fontWeight: 500 }}>/{p.unit || 'Ltr'}</span></td>
                  <td style={{ fontSize: '0.8rem' }}>
                    {parseFloat(p.costPrice) > 0 ? (
                      <div>
                        <span style={{ color: 'var(--text-dim)' }}>₹{parseFloat(p.costPrice).toLocaleString()}</span>
                        {parseFloat(p.price) > 0 && (
                          <span style={{ marginLeft: 6, fontSize: '0.72rem', fontWeight: 700, color: p.price >= p.costPrice ? '#10b981' : '#ef4444' }}>
                            ({(((p.price - p.costPrice) / p.price) * 100).toFixed(1)}%)
                          </span>
                        )}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--text-dim)' }}>—</span>
                    )}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="btn-icon" style={{ color: 'var(--primary)' }} onClick={() => setEditProduct(p)}><Edit3 size={15} /></button>
                      <button className="btn-icon" style={{ color: '#ef4444' }} onClick={async () => { if (await appConfirm({ title: 'Delete Product', message: `Delete "${p.name}" from catalog?`, confirmLabel: 'Delete', tone: 'danger' })) { deleteProduct(p.id); showBanner('Product deleted.', 'info'); } }}><Trash2 size={15} /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Product Performance (Consolidated Invoice Sales + Lead Enquiries) */}
      {productsList.length > 0 && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>Product Performance (Confirmed Sales &amp; Enquiries)</h3>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', cursor: 'pointer', color: 'var(--text-dim)' }}>
              <input
                type="checkbox"
                checked={showOnlyCatalogStats}
                onChange={e => setShowOnlyCatalogStats(e.target.checked)}
              />
              Show only catalog products
            </label>
          </div>
          <div className="table-wrapper">
            <table>
              <thead><tr><th>Product</th><th>Enquiries</th><th>Orders</th><th>Confirmed Sales</th><th>Open Quotes</th><th>Conv. Rate</th></tr></thead>
              <tbody>
                {statsEntries.length === 0 ? (
                  <tr><td colSpan={6} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-dim)', fontSize: '0.85rem' }}>No matching catalog products with enquiries.</td></tr>
                ) : (
                  statsEntries.map(stats => (
                    <tr key={stats.name}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{stats.name}</div>
                        {stats.variantCount > 0 && (
                          <div style={{ fontSize: '0.68rem', color: '#38bdf8' }}>
                            +{stats.variantCount} unified variant{stats.variantCount > 1 ? 's' : ''}
                          </div>
                        )}
                      </td>
                      <td>{stats.leadEnquiries}</td>
                      <td>{stats.salesOrders}</td>
                      <td style={{ fontWeight: 700, color: stats.salesRevenue > 0 ? '#10b981' : 'var(--text-dim)' }}>
                        ₹{stats.salesRevenue.toLocaleString('en-IN')}
                      </td>
                      <td style={{ color: stats.quoteValue > 0 ? '#c084fc' : 'var(--text-dim)' }}>
                        ₹{stats.quoteValue.toLocaleString('en-IN')}
                      </td>
                      <td>{stats.conversionRate}%</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {(showAdd || editProduct) && (
        <ProductModal
          product={editProduct}
          onClose={() => { setShowAdd(false); setEditProduct(null); }}
          onSave={handleSave}
          companySettings={companySettings}
        />
      )}
    </div>
  );
}
