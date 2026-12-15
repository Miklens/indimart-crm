import { useMemo, useState } from 'react';
import { RefreshCw, Search, Phone } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { normalizeContact, isValidContactPhone, isConfirmedOrderInvoice, normalizeDeliveryStatus, getTelLink, getLocalYmd } from '../utils/dataConfig';
import { getSalesTeamMembers, getSalesPersonColor, getInvoiceSalesPerson } from '../utils/salesTeam';
import { createProductResolver } from '../utils/productIntelligence';

const nowTimestamp = () => Date.now();

export default function SalesHistory() {
  const { invoiceHistory, leads, customers: customerProfiles, products, companySettings, addLead, showBanner } = useApp();
  const { openCustomer360, openInvoice } = useAppUI() || {};
  const [search, setSearch] = useState('');
  const [salesPersonFilter, setSalesPersonFilter] = useState('all');
  const [visibleCount, setVisibleCount] = useState(50);
  const productResolver = useMemo(
    () => createProductResolver({ products, leads, invoiceHistory }),
    [products, leads, invoiceHistory]
  );
  const teamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customerProfiles),
    [companySettings, invoiceHistory, leads, customerProfiles]
  );

  const normC = (r) => normalizeContact(r) || String(r || '').trim();
  const handleReorder = (contact, name) => {
    const nc = normC(contact);
    const cleanName = String(name || '').trim().toLowerCase();
    const lastLead = leads.slice().reverse().find(l => {
      if (nc) return normC(l.contact) === nc;
      return cleanName && String(l.customerName || '').trim().toLowerCase() === cleanName;
    });
    if (!lastLead) { showBanner('No lead found for this customer.', 'info'); return; }
    const rest = { ...lastLead };
    delete rest.id;
    delete rest.history;
    delete rest.manualStatus;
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
      followUpDate: '',
      lostReason: '',
      remarks: `Reorder from ${lastLead.id}`,
      history: [{ status: 'New Enquiry', timestamp: nowTimestamp() }],
    });
    showBanner(`✅ Reorder lead created for ${name}`, 'success');
  };

  if (!invoiceHistory.length) {
    return (
      <div className="page-section">
        <div className="section-header"><h2 className="section-title">Sales History</h2></div>
        <div style={{ textAlign: 'center', padding: '4rem', color: 'var(--text-dim)' }}>
          <div style={{ fontSize: '3rem', marginBottom: '1rem' }}>🛒</div>
          <p>No sales yet. Generate an invoice to see sales history here.</p>
        </div>
      </div>
    );
  }

  // Group by validated customer contact (fallback to non-empty name if contact missing/invalid)
  const customers = {};
  invoiceHistory.forEach(inv => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    if (!isConfirmedOrderInvoice(inv)) {
      return;
    }
    const sp = getInvoiceSalesPerson(inv);
    if (salesPersonFilter === '__unassigned__' && sp) return;
    if (salesPersonFilter !== 'all' && salesPersonFilter !== '__unassigned__' && sp.toLowerCase() !== salesPersonFilter) return;

    const rawContact = inv.customerContact || inv.contact || '';
    const contact = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
    const name = inv.customerName || '';
    const key = contact || name.trim().toLowerCase() || inv.invoiceNumber;
    if (!customers[key]) {
      customers[key] = { name, contact, key, invoices: [], totalValue: 0, totalReceived: 0, totalOrders: 0 };
    }
    customers[key].invoices.push({ ...inv, latest });
    customers[key].totalValue += parseFloat(latest.totalAmount || 0) || 0;
    customers[key].totalReceived += parseFloat(latest.receivedAmount || 0) || 0;
    customers[key].totalOrders++;
  });

  const sorted = Object.values(customers).sort((a, b) => b.totalValue - a.totalValue);

  const filtered = sorted.filter(c => {
    if (!search) return true;
    const s = search.toLowerCase();
    const nameMatch = c.name.toLowerCase().includes(s);
    const contactMatch = c.contact.includes(s);
    const productMatch = c.invoices.some(inv =>
      (inv.latest?.items || []).some(item =>
        productResolver.matchesQuery(item?.name, s, item?.linkedProduct)
      )
    );
    const invoiceMatch = c.invoices.some(inv => inv.invoiceNumber.toLowerCase().includes(s));
    return nameMatch || contactMatch || productMatch || invoiceMatch;
  });

  return (
    <div className="page-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">Sales History</h2>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 2 }}>
            {filtered.length} customer{filtered.length !== 1 ? 's' : ''} found
          </div>
        </div>
      </div>

      <div style={{ marginBottom: '1.5rem', display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 340 }}>
          <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
          <input 
            value={search} 
            onChange={e => { setSearch(e.target.value); setVisibleCount(50); }} 
            placeholder="Search customer, contact, product, invoice..." 
            style={{ paddingLeft: '2rem' }} 
          />
        </div>
        <select
          value={salesPersonFilter}
          onChange={e => { setSalesPersonFilter(e.target.value); setVisibleCount(50); }}
          style={{ width: 'auto', minWidth: 165, flex: '0 1 auto' }}
          title="Filter Sales History by Sales Person"
        >
          <option value="all">All Salespeople</option>
          {teamMembers.map(m => (
            <option key={m.id || m.name} value={m.name.toLowerCase()}>{m.name}</option>
          ))}
          <option value="__unassigned__">Unassigned Only</option>
        </select>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {filtered.slice(0, visibleCount).map(c => {
          const isVip = c.totalValue >= 50000 || c.totalOrders >= 3;
          return (
            <div key={c.key} className="glass-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                    <h3
                      style={{ fontSize: '1.08rem', wordBreak: 'break-word', cursor: openCustomer360 ? 'pointer' : 'default' }}
                      onClick={() => openCustomer360?.({ name: c.name, contact: c.contact })}
                      title="Open Customer 360 & Saved Prices"
                    >
                      {c.name}
                    </h3>
                    {isVip && <span style={{ background: 'rgba(245,158,11,0.15)', color: '#f59e0b', border: '1px solid rgba(245,158,11,0.3)', padding: '2px 8px', borderRadius: 999, fontSize: '0.68rem', fontWeight: 700 }}>⭐ VIP</span>}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: 4, display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {getTelLink(c.contact) ? (
                      <a href={getTelLink(c.contact)} style={{ color: 'var(--primary)', fontWeight: 600, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Phone size={12} /> {c.contact}
                      </a>
                    ) : c.contact ? (
                      <span>📞 {c.contact}</span>
                    ) : null}
                    <span>· {c.totalOrders} order{c.totalOrders !== 1 ? 's' : ''}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', marginLeft: 'auto' }}>
                  <div>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Lifetime Value</div>
                    <div style={{ fontSize: '1.45rem', fontWeight: 800, color: isVip ? '#f59e0b' : 'var(--primary)' }}>₹{c.totalValue.toLocaleString()}</div>
                  </div>
                  <button className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '0.45rem 0.85rem' }} onClick={() => handleReorder(c.contact, c.name)}>
                    <RefreshCw size={12} /> Reorder
                  </button>
                </div>
              </div>

              <div style={{ background: 'var(--bg-card2)', borderRadius: '0.5rem', padding: '1rem', border: '1px solid var(--glass-border)' }}>
                {c.invoices.map(inv => {
                  const deliv = normalizeDeliveryStatus(inv.latest.deliveryStatus ?? inv.deliveryStatus);
                  const invSp = getInvoiceSalesPerson(inv);
                  const spColor = getSalesPersonColor(invSp, teamMembers);
                  return (
                  <div key={inv.invoiceNumber} style={{ marginBottom: '0.75rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', paddingBottom: '0.4rem', borderBottom: '1px solid var(--glass-border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--primary)', cursor: openInvoice ? 'pointer' : 'default' }}
                          onClick={() => openInvoice?.(inv.invoiceNumber)}
                          title="View Invoice"
                        >
                          📄 {inv.invoiceNumber}
                        </span>
                        {invSp && (
                          <span style={{ fontSize: '0.62rem', fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: `${spColor}20`, color: spColor, border: `1px solid ${spColor}44` }}>
                            {invSp}
                          </span>
                        )}
                        {deliv === 'Material Reached' && <span style={{ fontSize: '0.62rem', color: '#10b981', fontWeight: 700 }}>📦 Delivered</span>}
                        {deliv === 'Material Dispatched' && <span style={{ fontSize: '0.62rem', color: '#38bdf8', fontWeight: 700 }}>🚚 In Transit</span>}
                      </div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{inv.latest.invoiceDate || '-'}</span>
                    </div>
                    {(inv.latest.items || []).map((item, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.35rem 0 0.35rem 0.5rem', borderBottom: '1px solid var(--td-border)' }}>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>{item.name}</div>
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: 1 }}>Qty: {item.qty} · ₹{(item.rate || item.price || 0).toLocaleString()}/unit</div>
                        </div>
                        <div style={{ fontWeight: 600, color: 'var(--text-main)' }}>₹{((item.rate || item.price || 0) * (item.qty || 1)).toLocaleString()}</div>
                      </div>
                    ))}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.4rem 0 0', marginTop: '0.2rem' }}>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Invoice Total</span>
                      <span style={{ fontWeight: 700, color: 'var(--primary)', fontSize: '0.9rem' }}>₹{(inv.latest.totalAmount || 0).toLocaleString()}</span>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {filtered.length > visibleCount && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '1.5rem' }}>
          <button className="btn btn-secondary" onClick={() => setVisibleCount(prev => prev + 50)}>
            Load More Customers ({filtered.length - visibleCount} remaining)
          </button>
        </div>
      )}
    </div>
  );
}
