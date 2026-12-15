import { useMemo, useState } from 'react';
import { Search, Plus, RefreshCw, User, Phone, MapPin, Tag, X, Check, NotebookPen } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { DATA_CONFIG, parseLocation } from '../utils/dataConfig';
import { buildCustomerDirectory } from '../utils/customerProfiles';
import { createProductResolver } from '../utils/productIntelligence';
import { useEscapeClose } from '../hooks/useModalBackHistory';

export default function Insights() {
  const {
    leads,
    customers,
    customerNotes,
    invoiceHistory,
    products,
    syncPastInvoicePricesToProfiles,
    saveCustomerProfile,
    showBanner,
  } = useApp();
  const { openCustomer360 } = useAppUI() || {};

  const [search, setSearch] = useState('');
  const [filterTab, setFilterTab] = useState('all'); // all | vip | repeat | due | quotes | rates
  const [visibleCount, setVisibleCount] = useState(30);
  const [syncingRates, setSyncingRates] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  useEscapeClose(newOpen, () => setNewOpen(false));
  const [newForm, setNewForm] = useState({
    customerName: '', companyName: '', contact: '', email: '', gst: '', city: '', state: '', address: '', notes: '',
  });

  const productResolver = useMemo(
    () => createProductResolver({ products, leads, invoiceHistory }),
    [products, leads, invoiceHistory]
  );

  const directory = useMemo(
    () => buildCustomerDirectory({ leads, invoiceHistory, customers, customerNotes }),
    [leads, invoiceHistory, customers, customerNotes]
  );

  const [reorderCutoffMs] = useState(() => Date.now() - 30 * 86400000);
  const billedCustomers = useMemo(() => directory.filter(c => c.confirmedCount > 0), [directory]);
  const vipCustomers = useMemo(() => directory.filter(c => c.isVip), [directory]);
  const repeatCustomers = useMemo(() => directory.filter(c => c.isRepeat), [directory]);
  const reorderDueCustomers = useMemo(
    () => directory.filter(c => c.confirmedCount > 0 && c.lastActivityMs > 0 && c.lastActivityMs < reorderCutoffMs),
    [directory, reorderCutoffMs]
  );
  const dueCustomers = useMemo(() => directory.filter(c => c.totalOutstanding > 0), [directory]);
  const quoteCustomers = useMemo(() => directory.filter(c => c.openQuoteCount > 0), [directory]);
  const rateCustomers = useMemo(() => directory.filter(c => c.savedRatesCount > 0), [directory]);
  const notedCustomers = useMemo(() => directory.filter(c => c.notesCount > 0), [directory]);

  const filteredDirectory = useMemo(() => {
    let base = directory;
    if (filterTab === 'vip') base = vipCustomers;
    else if (filterTab === 'repeat') base = repeatCustomers;
    else if (filterTab === 'reorder') base = reorderDueCustomers;
    else if (filterTab === 'due') base = dueCustomers;
    else if (filterTab === 'quotes') base = quoteCustomers;
    else if (filterTab === 'rates') base = rateCustomers;
    else if (filterTab === 'notes') base = notedCustomers;

    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(c => {
      const productMatched =
        (c.productPrices || []).some(pp => productResolver.matchesQuery(pp?.productName, q)) ||
        (c.invoices || []).some(inv => {
          const lat = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
          return (lat?.items || []).some(it => productResolver.matchesQuery(it?.name, q, it?.linkedProduct));
        }) ||
        (c.leads || []).some(l =>
          productResolver.matchesQuery(l?.product, q, l?.linkedProduct) ||
          (l?.productList || []).some(it => productResolver.matchesQuery(it?.name, q, it?.linkedProduct))
        );
      return (
        c.name?.toLowerCase().includes(q) ||
        (c.contact || '').includes(q) ||
        c.city?.toLowerCase().includes(q) ||
        c.state?.toLowerCase().includes(q) ||
        c.gst?.toLowerCase().includes(q) ||
        c.email?.toLowerCase().includes(q) ||
        c.companyName?.toLowerCase().includes(q) ||
        productMatched
      );
    });
  }, [directory, vipCustomers, repeatCustomers, reorderDueCustomers, dueCustomers, quoteCustomers, rateCustomers, notedCustomers, filterTab, search, productResolver]);

  const activeLeads = leads.filter(l => !DATA_CONFIG.getDeadStatusLabels().includes(l.status)).length;
  const wonCount = leads.filter(l => DATA_CONFIG.getWonStatusLabels().includes(l.status)).length;
  const conversionRate = leads.length ? ((wonCount / leads.length) * 100).toFixed(1) : 0;

  const handleSyncAllRates = async () => {
    setSyncingRates(true);
    try {
      const res = await syncPastInvoicePricesToProfiles();
      showBanner(`✅ Synced rates across ${res.customersCount} customer profile(s) & ${res.leadsCount} lead(s).`, 'success');
    } catch (err) {
      showBanner(`❌ Rate sync failed: ${err?.message || 'Error'}`, 'error');
    } finally {
      setSyncingRates(false);
    }
  };

  const handleCreateCustomer = async (e) => {
    e.preventDefault();
    try {
      const saved = await saveCustomerProfile(newForm);
      showBanner(`✅ Saved customer profile "${saved.customerName}"`, 'success');
      setNewForm({ customerName: '', companyName: '', contact: '', email: '', gst: '', city: '', state: '', address: '', notes: '' });
      setNewOpen(false);
      openCustomer360?.({ name: saved.customerName, contact: saved.contact, city: saved.city, state: saved.state, gst: saved.gst });
    } catch (err) {
      showBanner(`❌ ${err?.message || 'Could not save customer'}`, 'error');
    }
  };

  // City breakdown (normalized so "Bengaluru, Karnataka" groups cleanly with "Bengaluru")
  const cityData = {};
  leads.forEach(l => {
    const parsedLoc = l.city ? parseLocation(l.city, l.state, l.country) : null;
    const c = (parsedLoc?.city && parsedLoc.city !== 'Direct') ? parsedLoc.city : 'Unknown';
    cityData[c] = (cityData[c] || 0) + 1;
  });
  const topCities = Object.entries(cityData).sort((a, b) => b[1] - a[1]).slice(0, 8);

  // State breakdown (case-insensitive normalization)
  const stateData = {};
  leads.forEach(l => {
    const raw = String(l.state || '').trim();
    const s = raw ? raw.replace(/\b\w/g, c => c.toUpperCase()) : 'Unknown';
    stateData[s] = (stateData[s] || 0) + 1;
  });
  const topStates = Object.entries(stateData).sort((a, b) => b[1] - a[1]).slice(0, 8);

  // Source breakdown
  const sourceData = {};
  leads.forEach(l => { const s = l.source || 'Unknown'; sourceData[s] = (sourceData[s] || 0) + 1; });

  return (
    <div className="page-section">
      <div className="section-header" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <h2 className="section-title">Customer Profiles &amp; Insights</h2>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 2 }}>
            {directory.length} customer profile{directory.length !== 1 ? 's' : ''} · {billedCustomers.length} billed · {repeatCustomers.length} repeat
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleSyncAllRates}
            disabled={syncingRates}
            style={{ fontSize: '0.8rem' }}
            title="Rebuild customer & lead saved rates from past invoices"
          >
            <RefreshCw size={14} className={syncingRates ? 'spin' : ''} /> {syncingRates ? 'Syncing...' : 'Sync Invoice Rates'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setNewOpen(true)}
            style={{ fontSize: '0.8rem' }}
          >
            <Plus size={14} /> New Customer
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(165px, 100%), 1fr))', gap: '0.85rem', marginBottom: '1.5rem' }}>
        <div className="segment-card"><h3>Total Profiles</h3><div className="value">{directory.length}</div><div className="desc">{billedCustomers.length} billed buyers</div></div>
        <div className="segment-card" style={{ borderColor: '#f59e0b' }}><h3>⭐ VIP Customers</h3><div className="value" style={{ color: '#f59e0b' }}>{vipCustomers.length}</div><div className="desc">₹50k+ or 3+ orders</div></div>
        <div className="segment-card" style={{ borderColor: '#3b82f6' }}><h3>🔁 Repeat Buyers</h3><div className="value" style={{ color: '#60a5fa' }}>{repeatCustomers.length}</div><div className="desc">Multiple enquiries/orders</div></div>
        <div className="segment-card"><h3>Active Pipeline</h3><div className="value">{activeLeads}</div><div className="desc">{conversionRate}% conversion ({wonCount} won)</div></div>
      </div>

      {/* Unified Customer Directory */}
      <div className="glass-card" style={{ marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.85rem' }}>
          <h3 style={{ margin: 0, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: 6 }}>
            <User size={16} color="var(--primary)" /> Customer Directory
          </h3>
          <div style={{ position: 'relative', minWidth: 'min(240px, 100%)', flex: '1 1 240px', maxWidth: 380 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
            <input
              value={search}
              onChange={e => { setSearch(e.target.value); setVisibleCount(30); }}
              placeholder="Search name, phone, city, product, GSTIN..."
              style={{ paddingLeft: '2rem', fontSize: '0.82rem' }}
            />
          </div>
        </div>

        <div className="tabs" style={{ marginBottom: '0.9rem' }}>
          {[
            { id: 'all', label: 'All', count: directory.length },
            { id: 'vip', label: 'VIP', count: vipCustomers.length },
            { id: 'repeat', label: 'Repeat', count: repeatCustomers.length },
            { id: 'reorder', label: 'Due Reorder (30d+)', count: reorderDueCustomers.length },
            { id: 'due', label: 'Balance Due', count: dueCustomers.length },
            { id: 'quotes', label: 'Open Quotes', count: quoteCustomers.length },
            { id: 'rates', label: 'Saved Rates', count: rateCustomers.length },
            { id: 'notes', label: 'With Notes', count: notedCustomers.length },
          ].map(t => (
            <button
              key={t.id}
              type="button"
              className={`tab-btn ${filterTab === t.id ? 'active' : ''}`}
              onClick={() => { setFilterTab(t.id); setVisibleCount(30); }}
            >
              {t.label}
              {t.count > 0 && (
                <span style={{
                  marginLeft: 6,
                  background: filterTab === t.id ? 'rgba(255,255,255,0.25)' : 'var(--primary-light)',
                  color: filterTab === t.id ? '#fff' : 'var(--primary)',
                  borderRadius: 999,
                  padding: '1px 6px',
                  fontSize: '0.68rem',
                  fontWeight: 800,
                }}>
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {filteredDirectory.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-dim)', fontSize: '0.85rem' }}>
            No matching customer profiles found.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(260px, 100%), 1fr))', gap: '0.75rem' }}>
            {filteredDirectory.slice(0, visibleCount).map(c => (
              <div
                key={c.id}
                onClick={() => openCustomer360?.({ name: c.name, contact: c.contact, city: c.city, state: c.state, gst: c.gst })}
                style={{
                  background: 'var(--bg-card2)',
                  border: '1px solid var(--glass-border)',
                  borderRadius: '0.65rem',
                  padding: '0.85rem',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-main)' }}>{c.name}</span>
                      {c.isVip && <span style={{ fontSize: '0.6rem', background: 'rgba(245,158,11,0.18)', color: '#f59e0b', padding: '1px 6px', borderRadius: 999, fontWeight: 700 }}>⭐ VIP</span>}
                      {c.isRepeat && <span style={{ fontSize: '0.6rem', background: 'rgba(59,130,246,0.16)', color: '#60a5fa', padding: '1px 6px', borderRadius: 999, fontWeight: 700 }}>🔁 Repeat</span>}
                    </div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 3 }}>
                      {c.contact && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}><Phone size={10} /> {c.contact}</span>}
                      {(c.city || c.state) && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}><MapPin size={10} /> {[c.city, c.state].filter(Boolean).join(', ')}</span>}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', color: c.isVip ? '#f59e0b' : 'var(--primary)' }}>
                      ₹{(c.totalBilled || 0).toLocaleString()}
                    </div>
                    <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)' }}>
                      {c.confirmedCount} order{c.confirmedCount !== 1 ? 's' : ''}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: '0.68rem', paddingTop: '0.4rem', borderTop: '1px solid var(--glass-border)' }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', color: 'var(--text-dim)' }}>
                    <span>{c.leadCount} lead{c.leadCount !== 1 ? 's' : ''}</span>
                    {c.deliveredCount > 0 && <span style={{ color: '#10b981', fontWeight: 700 }}>📦 {c.deliveredCount} delivered</span>}
                    {c.openQuoteCount > 0 && <span style={{ color: '#c084fc', fontWeight: 700 }}>📄 {c.openQuoteCount} quote{c.openQuoteCount !== 1 ? 's' : ''}</span>}
                    {c.savedRatesCount > 0 && <span style={{ color: '#38bdf8', fontWeight: 700 }}><Tag size={10} /> {c.savedRatesCount} rates</span>}
                    {c.notesCount > 0 && <span style={{ color: '#a78bfa', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}><NotebookPen size={10} /> {c.notesCount} note{c.notesCount !== 1 ? 's' : ''}</span>}
                  </div>
                  {c.totalOutstanding > 0 && (
                    <span style={{ color: '#ef4444', fontWeight: 700 }}>Due: ₹{c.totalOutstanding.toLocaleString()}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {filteredDirectory.length > visibleCount && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: '1rem' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setVisibleCount(v => v + 30)}>
              Show More ({filteredDirectory.length - visibleCount} remaining)
            </button>
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(260px, 100%), 1fr))', gap: '1.25rem' }}>
        {/* City breakdown */}
        <div className="glass-card">
          <h3 style={{ marginBottom: '1rem', fontSize: '0.9rem' }}>📍 Leads by City</h3>
          {topCities.length === 0 && <div style={{ color: 'var(--text-dim)', fontSize: '0.85rem' }}>No city data yet.</div>}
          {topCities.map(([city, count]) => (
            <div key={city} style={{ marginBottom: '0.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontSize: '0.83rem' }}>{city}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>{count}</span>
              </div>
              <div style={{ height: 5, background: 'var(--bg-input)', borderRadius: 3 }}>
                <div style={{ height: '100%', background: 'var(--primary)', borderRadius: 3, width: `${leads.length ? (count / leads.length) * 100 : 0}%` }} />
              </div>
            </div>
          ))}
        </div>

        {/* State breakdown */}
        <div className="glass-card">
          <h3 style={{ marginBottom: '1rem', fontSize: '0.9rem' }}>🗺️ Leads by State</h3>
          {topStates.length === 0 && <div style={{ color: 'var(--text-dim)', fontSize: '0.85rem' }}>No state data yet.</div>}
          {topStates.map(([state, count]) => (
            <div key={state} style={{ marginBottom: '0.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontSize: '0.83rem' }}>{state}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>{count} ({leads.length ? ((count / leads.length) * 100).toFixed(1) : 0}%)</span>
              </div>
              <div style={{ height: 5, background: 'var(--bg-input)', borderRadius: 3 }}>
                <div style={{ height: '100%', background: '#8b5cf6', borderRadius: 3, width: `${leads.length ? (count / leads.length) * 100 : 0}%` }} />
              </div>
            </div>
          ))}
        </div>

        {/* Source breakdown */}
        <div className="glass-card">
          <h3 style={{ marginBottom: '1rem', fontSize: '0.9rem' }}>🔗 Leads by Source</h3>
          {Object.entries(sourceData).length === 0 && <div style={{ color: 'var(--text-dim)', fontSize: '0.85rem' }}>No source data yet.</div>}
          {Object.entries(sourceData).sort((a, b) => b[1] - a[1]).map(([src, count]) => (
            <div key={src} style={{ marginBottom: '0.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontSize: '0.83rem' }}>{src}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>{count} ({leads.length ? ((count / leads.length) * 100).toFixed(1) : 0}%)</span>
              </div>
              <div style={{ height: 5, background: 'var(--bg-input)', borderRadius: 3 }}>
                <div style={{ height: '100%', background: '#6366f1', borderRadius: 3, width: `${leads.length ? (count / leads.length) * 100 : 0}%` }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Create New Customer Profile Modal */}
      {newOpen && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setNewOpen(false)}>
          <div className="modal-content" style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h2>New Customer Profile</h2>
              <button className="btn-icon" onClick={() => setNewOpen(false)}><X size={18} /></button>
            </div>
            <form onSubmit={handleCreateCustomer} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              <div className="form-row" style={{ gap: '0.6rem' }}>
                <div>
                  <label>Customer Name *</label>
                  <input required value={newForm.customerName} onChange={e => setNewForm(f => ({ ...f, customerName: e.target.value }))} />
                </div>
                <div>
                  <label>Phone *</label>
                  <input required value={newForm.contact} onChange={e => setNewForm(f => ({ ...f, contact: e.target.value }))} placeholder="10-digit mobile" />
                </div>
              </div>
              <div className="form-row" style={{ gap: '0.6rem' }}>
                <div>
                  <label>Company / Farm Name</label>
                  <input value={newForm.companyName} onChange={e => setNewForm(f => ({ ...f, companyName: e.target.value }))} />
                </div>
                <div>
                  <label>GSTIN</label>
                  <input value={newForm.gst} onChange={e => setNewForm(f => ({ ...f, gst: e.target.value.toUpperCase() }))} style={{ fontFamily: 'monospace' }} />
                </div>
              </div>
              <div className="form-row three" style={{ gap: '0.6rem' }}>
                <div>
                  <label>Email</label>
                  <input type="email" value={newForm.email} onChange={e => setNewForm(f => ({ ...f, email: e.target.value }))} />
                </div>
                <div>
                  <label>City</label>
                  <input value={newForm.city} onChange={e => setNewForm(f => ({ ...f, city: e.target.value }))} />
                </div>
                <div>
                  <label>State</label>
                  <input value={newForm.state} onChange={e => setNewForm(f => ({ ...f, state: e.target.value }))} />
                </div>
              </div>
              <div>
                <label>Billing / Delivery Address</label>
                <input value={newForm.address} onChange={e => setNewForm(f => ({ ...f, address: e.target.value }))} />
              </div>
              <div>
                <label>Notes</label>
                <input value={newForm.notes} onChange={e => setNewForm(f => ({ ...f, notes: e.target.value }))} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setNewOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary"><Check size={14} /> Save Customer</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
