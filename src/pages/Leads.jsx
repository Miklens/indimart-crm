import { useState, useRef, useEffect, useMemo, lazy, Suspense } from 'react';
import { Plus, Search, Eye, FileText, Edit3, Trash2, MessageCircle, Filter, Upload, FolderPlus, Link, X, LayoutGrid, List, Phone, ShieldAlert } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { DATA_CONFIG, normalizeDisplayDate, getWhatsAppLink, getTelLink, normalizeContact, PRODUCT_CATEGORIES, stripHtmlTags, getEffectiveLeadDeliveryStatus, normalizeDeliveryStatus } from '../utils/dataConfig';
import { getSalesTeamMembers, getSalesPersonColor } from '../utils/salesTeam';
import { mergeProductPrices } from '../utils/customerPricing';
import { createProductResolver } from '../utils/productIntelligence';
import { importLeadsFromCsvFile } from '../utils/csvImport';
import { safeOpenExternalUrl } from '../utils/security';
import { useModalBackHistory, useEscapeClose } from '../hooks/useModalBackHistory';
import LeadModal from '../components/LeadModal';
import LeadDetails from '../components/LeadDetails';
import ProductPicker from '../components/ProductPicker';
import SalesPersonPromptModal from '../components/SalesPersonPromptModal';
const InvoiceModal = lazy(() => import('../components/InvoiceModal'));
import LeadRepairModal from '../components/LeadRepairModal';

export default function Leads() {
  const { leads, customers, invoiceHistory, updateLeadStatus, updateLeadDeliveryStatus, updateLead, deleteLead, addLead, showBanner, products, addProduct, companySettings, saveSettings } = useApp();
  const { openCustomer360, pendingLeadId, clearPendingLeadId } = useAppUI();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [productFilter, setProductFilter] = useState('all');
  const [salesPersonFilter, setSalesPersonFilter] = useState('all');
  const [activeTab, setActiveTab] = useState('all');
  const productResolver = useMemo(
    () => createProductResolver({ products, leads, invoiceHistory }),
    [products, leads, invoiceHistory]
  );
  const canonicalProductOptions = useMemo(() => {
    const counts = new Map();
    const bump = (rawName, linked) => {
      if (!rawName && !linked) return;
      const res = productResolver.resolve(rawName, linked);
      if (!res.canonicalName || !res.canonicalKey) return;
      const cur = counts.get(res.canonicalKey) || { key: res.canonicalKey, name: res.canonicalName, count: 0 };
      cur.count++;
      counts.set(res.canonicalKey, cur);
    };
    leads.forEach(l => {
      if (Array.isArray(l?.productList) && l.productList.length > 0) {
        l.productList.forEach(it => bump(it?.name, it?.linkedProduct || l?.linkedProduct));
      } else if (l?.product) {
        bump(l.product, l.linkedProduct);
      }
    });
    return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [leads, productResolver]);
  const teamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customers),
    [companySettings, invoiceHistory, leads, customers]
  );
  const [modalLeadId, setModalLeadId] = useState(undefined);
  const [showModal, setShowModal] = useState(false);
  const [visibleCount, setVisibleCount] = useState(50);

  const STATUS_FILTERS = DATA_CONFIG.getStatusFilterOptions();
  const STATUS_OPTIONS = DATA_CONFIG.getSimpleStatusOptions();
  const [detailsLeadId, setDetailsLeadId] = useState(null);
  const activeDetailsLeadId = detailsLeadId || pendingLeadId;
  const [salesPromptLead, setSalesPromptLead] = useState(null);
  const [pendingInvoiceRep, setPendingInvoiceRep] = useState(undefined);
  const [pickerLead, setPickerLead] = useState(null);
  const [invoiceLead, setInvoiceLead] = useState(null);
  const [invoiceItems, setInvoiceItems] = useState(null);
  const [quickAddProduct, setQuickAddProduct] = useState(null);
  const [linkProductContext, setLinkProductContext] = useState(null);
  const [repairOpen, setRepairOpen] = useState(false);
  const csvRef = useRef(null);

  const restoreModalHistory = useModalBackHistory(
    Boolean(salesPromptLead || pickerLead || invoiceLead || showModal || activeDetailsLeadId || quickAddProduct || linkProductContext)
  );

  // ── System Back Button / Gesture Navigation Listener ──
  useEffect(() => {
    const handleBack = (e) => {
      if (quickAddProduct) {
        setQuickAddProduct(null);
        if (linkProductContext || salesPromptLead || pickerLead || invoiceLead || showModal || activeDetailsLeadId) restoreModalHistory();
        e.preventDefault();
      } else if (linkProductContext) {
        setLinkProductContext(null);
        if (salesPromptLead || pickerLead || invoiceLead || showModal || activeDetailsLeadId) restoreModalHistory();
        e.preventDefault();
      } else if (pickerLead) {
        setPickerLead(null);
        if (activeDetailsLeadId || showModal || invoiceLead || salesPromptLead) restoreModalHistory();
        e.preventDefault();
      } else if (salesPromptLead) {
        setSalesPromptLead(null);
        if (activeDetailsLeadId || showModal || invoiceLead) restoreModalHistory();
        e.preventDefault();
      } else if (invoiceLead) {
        setInvoiceLead(null);
        setPendingInvoiceRep(undefined);
        if (activeDetailsLeadId || showModal) restoreModalHistory();
        e.preventDefault();
      } else if (showModal) {
        setShowModal(false);
        if (activeDetailsLeadId) restoreModalHistory();
        e.preventDefault();
      } else if (activeDetailsLeadId) {
        setDetailsLeadId(null);
        clearPendingLeadId();
        e.preventDefault();
      }
    };
    window.addEventListener('app:system-back', handleBack);
    return () => window.removeEventListener('app:system-back', handleBack);
  }, [activeDetailsLeadId, clearPendingLeadId, showModal, invoiceLead, salesPromptLead, pickerLead, quickAddProduct, linkProductContext, restoreModalHistory]);

  const getAvatarColor = (name) => {
    const colors = [
      'linear-gradient(135deg, #10b981, #059669)',
      'linear-gradient(135deg, #3b82f6, #1d4ed8)',
      'linear-gradient(135deg, #8b5cf6, #6d28d9)',
      'linear-gradient(135deg, #f59e0b, #b45309)',
      'linear-gradient(135deg, #ec4899, #be185d)',
      'linear-gradient(135deg, #06b6d4, #0e7490)'
    ];
    let hash = 0;
    for (let i = 0; i < (name || '').length; i++) hash += name.charCodeAt(i);
    return colors[hash % colors.length];
  };

  const handleQuickAddProduct = (name, price = 0, hsn = '', gst = '5') => {
    setQuickAddProduct({ name, price, hsn, gst });
  };

  const handleQuickAddSave = (productData, newCustomCategory) => {
    if (newCustomCategory) {
      const currentCustom = companySettings.customCategories || [];
      if (!currentCustom.includes(newCustomCategory)) {
        saveSettings({
          ...companySettings,
          customCategories: [...currentCustom, newCustomCategory]
        });
      }
    }
    addProduct(productData);
    showBanner(`Product "${productData.name}" added to catalog.`, 'success');
    setQuickAddProduct(null);
  };

  const handleLinkProductConfirm = (leadId, itemIdx, selectedProductName) => {
    const lead = leads.find(l => l.id === leadId);
    if (!lead) return;
    if (itemIdx === -1) {
      updateLead(leadId, { linkedProduct: selectedProductName });
    } else {
      const newList = [...(lead.productList || [])];
      if (newList[itemIdx]) {
        newList[itemIdx] = { ...newList[itemIdx], linkedProduct: selectedProductName };
      }
      updateLead(leadId, { productList: newList });
    }
    showBanner('Enquiry product mapped to catalog successfully.', 'success');
    setLinkProductContext(null);
  };

  const handleUnlinkProduct = (leadId, itemIdx) => {
    const lead = leads.find(l => l.id === leadId);
    if (!lead) return;
    if (itemIdx === -1) {
      updateLead(leadId, { linkedProduct: null });
    } else {
      const newList = [...(lead.productList || [])];
      if (newList[itemIdx]) {
        const itemCopy = { ...newList[itemIdx] };
        delete itemCopy.linkedProduct;
        newList[itemIdx] = itemCopy;
      }
      updateLead(leadId, { productList: newList });
    }
    showBanner('Mapping removed.', 'info');
  };

  const openAdd = () => { setModalLeadId(undefined); setShowModal(true); };
  const openEdit = (id) => { setModalLeadId(id); setShowModal(true); };

  const handleInvoiceClick = (lead) => {
    setSalesPromptLead(lead);
  };

  const handleSalesPromptConfirm = (chosenRep) => {
    const targetLead = salesPromptLead;
    setPendingInvoiceRep(chosenRep);
    setSalesPromptLead(null);
    if (targetLead) {
      setPickerLead(targetLead);
    }
  };

  const handlePickerConfirm = (items) => {
    setInvoiceItems(items);
    setInvoiceLead({ ...pickerLead, productList: items });
    setPickerLead(null);
  };

  const handleImportCSV = (e) => {
    importLeadsFromCsvFile({
      file: e.target.files?.[0],
      inputEl: e.target,
      existingLeads: leads,
      addLead,
      showBanner,
    });
  };

  // normC is imported as normalizeContact from dataConfig — no local duplicate needed
  const normC = (raw) => normalizeContact(raw);

  const leadCountsByContact = useMemo(() => {
    const counts = {};
    leads.forEach(l => {
      const key = normalizeContact(l.contact) || String(l.customerName || '').trim();
      if (key) counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  }, [leads]);

  const invoicesByLeadId = useMemo(() => {
    const map = {};
    (invoiceHistory || []).forEach(inv => {
      const lead = DATA_CONFIG.getLeadForInvoice(inv, leads);
      if (lead?.id) {
        if (!map[lead.id]) map[lead.id] = [];
        map[lead.id].push(inv);
      }
    });
    return map;
  }, [invoiceHistory, leads]);

  const unpaidBilledLeadIds = useMemo(() => new Set(
    invoiceHistory
      .filter(inv => {
        const l = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        return l && l.paymentStatus !== 'Paid';
      })
      .map(inv => {
        const lead = DATA_CONFIG.getLeadForInvoice(inv, leads);
        return lead ? lead.id : null;
      })
      .filter(Boolean)
  ), [invoiceHistory, leads]);

  const filtered = useMemo(() => leads.filter(l => {
    const s = search.toLowerCase();
    const leadItems = Array.isArray(l.productList) && l.productList.length > 0
      ? l.productList
      : (l.product ? [{ name: l.product, linkedProduct: l.linkedProduct }] : []);
    const matchProductSearch = s
      ? (productResolver.matchesQuery(l.product, s, l.linkedProduct) ||
        leadItems.some(it => productResolver.matchesQuery(it?.name, s, it?.linkedProduct || l.linkedProduct)))
      : false;
    const matchSearch = !search || String(l.customerName || '').toLowerCase().includes(s) || String(l.product || '').toLowerCase().includes(s) || String(l.contact || '').includes(s) || String(l.id || '').toLowerCase().includes(s) || String(l.trackingId || '').toLowerCase().includes(s) || String(l.city || '').toLowerCase().includes(s) || String(l.state || '').toLowerCase().includes(s) || String(l.salesPerson || '').toLowerCase().includes(s) || matchProductSearch;
    const matchProductFilter = productFilter === 'all' || leadItems.some(it => productResolver.resolve(it?.name, it?.linkedProduct || l.linkedProduct).canonicalKey === productFilter);
    const matchStatus = statusFilter === 'all' || DATA_CONFIG.getStatusGroupStatuses(statusFilter).includes(l.status);
    const matchSource = sourceFilter === 'all' || l.source === sourceFilter;
    const spLower = String(l.salesPerson || '').trim().toLowerCase();
    const matchSalesPerson = salesPersonFilter === 'all'
      || (salesPersonFilter === '__unassigned__' ? !spLower : spLower === salesPersonFilter);
    const effDelivery = getEffectiveLeadDeliveryStatus(l, invoicesByLeadId[l.id]);
    let matchTab = true;
    if (activeTab === 'payment') matchTab = unpaidBilledLeadIds.has(l.id);
    if (activeTab === 'dispatch') matchTab = effDelivery === 'Material Dispatched';
    if (activeTab === 'delivered') matchTab = effDelivery === 'Material Reached';
    return matchSearch && matchProductFilter && matchStatus && matchSource && matchSalesPerson && matchTab;
  }).sort((a, b) => {
    const toDate = (str) => {
      if (!str) return new Date(0);
      const clean = String(str).trim();
      if (/^\d{2}-\d{2}-\d{4}$/.test(clean)) {
        const [d, m, y] = clean.split('-');
        return new Date(`${y}-${m}-${d}`);
      }
      const parsed = new Date(clean);
      return isNaN(parsed.getTime()) ? new Date(0) : parsed;
    };
    const dateDiff = toDate(b.date) - toDate(a.date);
    if (dateDiff !== 0) return dateDiff;

    const timeDiff = (b.timestamp || 0) - (a.timestamp || 0);
    if (timeDiff !== 0) return timeDiff;

    const getNum = (id) => {
      const match = String(id || '').match(/\d+/);
      return match ? parseInt(match[0], 10) : 0;
    };
    return getNum(b.id) - getNum(a.id);
  }), [leads, search, productFilter, productResolver, statusFilter, sourceFilter, salesPersonFilter, activeTab, unpaidBilledLeadIds, invoicesByLeadId]);

  const handleDelete = (id) => {
    if (window.confirm('Delete this lead?')) { deleteLead(id); showBanner('Lead deleted.', 'info'); }
  };

  const payColor = (ps) => ps === 'Paid' ? '#10b981' : ps === 'Partial' ? '#f59e0b' : '#ef4444';

  const [viewMode, setViewMode] = useState('list');

  if (activeDetailsLeadId) return <LeadDetails leadId={activeDetailsLeadId} onBack={() => { setDetailsLeadId(null); clearPendingLeadId(); }} onEdit={openEdit} />;

  return (
    <div className="page-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">👥 Leads Tracker</h2>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
            Showing {Math.min(visibleCount, filtered.length)} of {filtered.length} leads
          </span>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* View switcher on desktop */}
          <div className="desktop-only" style={{ display: 'flex', background: 'var(--bg-input)', border: '1px solid var(--glass-border)', borderRadius: '0.6rem', padding: 3, marginRight: '0.5rem' }}>
            <button 
              className={`btn ${viewMode === 'list' ? 'btn-primary' : 'btn-secondary'}`} 
              onClick={() => setViewMode('list')} 
              style={{ fontSize: '0.75rem', padding: '0.35rem 0.75rem', border: 'none', minHeight: 32, borderRadius: '0.45rem', display: 'flex', alignItems: 'center', gap: 4 }}
            >
              <List size={13} /> List
            </button>
            <button 
              className={`btn ${viewMode === 'kanban' ? 'btn-primary' : 'btn-secondary'}`} 
              onClick={() => setViewMode('kanban')} 
              style={{ fontSize: '0.75rem', padding: '0.35rem 0.75rem', border: 'none', minHeight: 32, borderRadius: '0.45rem', display: 'flex', alignItems: 'center', gap: 4 }}
            >
              <LayoutGrid size={13} /> Kanban
            </button>
          </div>
          <input ref={csvRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleImportCSV} />
          <button
            className="btn btn-secondary"
            onClick={() => setRepairOpen(true)}
            style={{ fontSize: '0.82rem', borderColor: 'rgba(245,158,11,0.45)', color: '#fbbf24' }}
            title="Audit & Fix merged leads, mismatched invoices, and split multi-enquiry records"
          >
            <ShieldAlert size={14} /> Fix Merged Leads
          </button>
          <button className="btn btn-secondary desktop-only" onClick={() => csvRef.current?.click()} style={{ fontSize: '0.82rem' }}>
            <Upload size={14} /> Import CSV
          </button>
          <button className="btn btn-primary" onClick={openAdd} style={{ fontSize: '0.82rem' }}>
            <Plus size={15} /> New Lead
          </button>
        </div>
      </div>

      {/* Tabs with pill counts */}
      <div className="tabs">
        {[
          { id: 'all', label: 'All Leads', count: leads.length },
          { id: 'payment', label: 'Pending Payment', count: unpaidBilledLeadIds.size },
          { id: 'dispatch', label: 'In Transit', count: leads.filter(l => getEffectiveLeadDeliveryStatus(l, invoicesByLeadId[l.id]) === 'Material Dispatched').length },
          { id: 'delivered', label: 'Delivered', count: leads.filter(l => getEffectiveLeadDeliveryStatus(l, invoicesByLeadId[l.id]) === 'Material Reached').length },
        ].map(t => (
          <button key={t.id} className={`tab-btn ${activeTab === t.id ? 'active' : ''}`} onClick={() => { setActiveTab(t.id); setVisibleCount(50); }}>
            {t.label}
            {t.count > 0 && (
              <span style={{ 
                marginLeft: 6, 
                background: activeTab === t.id ? 'rgba(255,255,255,0.25)' : 'var(--primary-light)', 
                color: activeTab === t.id ? '#fff' : 'var(--primary)', 
                borderRadius: 999, 
                padding: '1px 6px', 
                fontSize: '0.68rem', 
                fontWeight: 800 
              }}>
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Search & Filter bar */}
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem', flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 160 }}>
          <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
          <input value={search} onChange={e => { setSearch(e.target.value); setVisibleCount(50); }} placeholder="Search customer, product, phone or ID..." style={{ paddingLeft: '2.25rem' }} />
        </div>
        <div style={{ position: 'relative', minWidth: 140 }}>
          <Filter size={14} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)', zIndex: 1 }} />
          <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setVisibleCount(50); }} style={{ paddingLeft: '2.25rem' }}>
            {STATUS_FILTERS.map(opt => (
              <option key={opt.id} value={opt.id}>{opt.label}</option>
            ))}
          </select>
        </div>
        <select value={sourceFilter} onChange={e => { setSourceFilter(e.target.value); setVisibleCount(50); }} style={{ width: 'auto', minWidth: 135, maxWidth: '100%', flex: '0 1 auto' }}>
          <option value="all">All Sources</option>
          {DATA_CONFIG.sources.map(s => <option key={s}>{s}</option>)}
        </select>
        <select
          value={productFilter}
          onChange={e => { setProductFilter(e.target.value); setVisibleCount(50); }}
          style={{ width: 'auto', minWidth: 150, maxWidth: 210, flex: '0 1 auto' }}
          title="Filter Leads by Unified Canonical Product"
        >
          <option value="all">All Products</option>
          {canonicalProductOptions.map(opt => (
            <option key={opt.key} value={opt.key}>{opt.name} ({opt.count})</option>
          ))}
        </select>
        <select
          value={salesPersonFilter}
          onChange={e => { setSalesPersonFilter(e.target.value); setVisibleCount(50); }}
          style={{ width: 'auto', minWidth: 145, maxWidth: '100%', flex: '0 1 auto' }}
          title="Filter Leads by Sales Person"
        >
          <option value="all">All Salespeople</option>
          {teamMembers.map(m => (
            <option key={m.id || m.name} value={m.name.toLowerCase()}>{m.name}</option>
          ))}
          <option value="__unassigned__">Unassigned Only</option>
        </select>
      </div>

      {/* ── MOBILE TOUCH CARDS (Shown on mobile screens) ── */}
      <div className="mobile-only">
        {filtered.length === 0 && (
          <div className="glass-card" style={{ textAlign: 'center', padding: '2.5rem 1rem', color: 'var(--text-dim)' }}>
            No leads matching your filters
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {filtered.slice(0, visibleCount).map(lead => (
            <div 
              key={lead.id} 
              className="glass-card"
              style={{
                padding: '1.1rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.65rem',
                borderLeft: `4px solid ${DATA_CONFIG.getStatusColor(lead.status)}`,
              }}
            >
              {/* Card Header: Avatar + Lead ID + Customer Name + Date + Call/WhatsApp */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', minWidth: 0, flex: 1 }}>
                  <div style={{
                    width: 38, height: 38, borderRadius: '50%',
                    background: getAvatarColor(lead.customerName),
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: '#fff', fontWeight: 800, fontSize: '0.85rem', flexShrink: 0,
                    boxShadow: '0 2px 8px rgba(0,0,0,0.2)'
                  }}>
                    {(String(stripHtmlTags(lead.customerName) || 'U').trim()[0] || 'U').toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: 2 }}>
                      <span
                        onClick={() => setDetailsLeadId(lead.id)}
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 800,
                          fontFamily: 'monospace',
                          color: 'var(--primary)',
                          background: 'rgba(16, 185, 129, 0.14)',
                          border: '1px solid rgba(16, 185, 129, 0.35)',
                          padding: '1px 7px',
                          borderRadius: 6,
                          cursor: 'pointer',
                          letterSpacing: '0.02em',
                        }}
                      >
                        {lead.id}
                      </span>
                      <span style={{ fontSize: '0.68rem', color: payColor(lead.paymentStatus), fontWeight: 700 }}>
                        ● {lead.paymentStatus || 'Pending'}
                      </span>
                      {(() => {
                        const effDeliv = getEffectiveLeadDeliveryStatus(lead, invoicesByLeadId[lead.id]);
                        if (effDeliv === 'Material Reached') {
                          return (
                            <span style={{ fontSize: '0.62rem', background: 'rgba(16,185,129,0.15)', color: '#10b981', padding: '1px 6px', borderRadius: 999, fontWeight: 800, border: '1px solid rgba(16,185,129,0.35)' }}>
                              📦 Delivered
                            </span>
                          );
                        }
                        if (effDeliv === 'Material Dispatched') {
                          return (
                            <span style={{ fontSize: '0.62rem', background: 'rgba(56,189,248,0.15)', color: '#38bdf8', padding: '1px 6px', borderRadius: 999, fontWeight: 800, border: '1px solid rgba(56,189,248,0.35)' }}>
                              🚚 In Transit
                            </span>
                          );
                        }
                        return null;
                      })()}
                      {(() => {
                        const key = normC(lead.contact) || String(lead.customerName || '').trim();
                        const count = leadCountsByContact[key] || 1;
                        if (count > 1) {
                          return (
                            <span style={{ fontSize: '0.62rem', background: 'rgba(59,130,246,0.15)', color: '#3b82f6', padding: '1px 6px', borderRadius: 999, fontWeight: 800, border: '1px solid rgba(59,130,246,0.3)' }}>
                              Repeat ({count})
                            </span>
                          );
                        }
                        return null;
                      })()}
                      {lead.salesPerson && (() => {
                        const spColor = getSalesPersonColor(lead.salesPerson, teamMembers);
                        return (
                          <span style={{ fontSize: '0.62rem', background: `${spColor}20`, color: spColor, padding: '1px 6px', borderRadius: 999, fontWeight: 700, border: `1px solid ${spColor}44` }}>
                            {lead.salesPerson}
                          </span>
                        );
                      })()}
                    </div>
                    <div 
                      style={{ fontWeight: 800, fontSize: '0.96rem', color: 'var(--text-main)', cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                      onClick={() => openCustomer360({ name: stripHtmlTags(lead.customerName), contact: lead.contact, city: stripHtmlTags(lead.city) })}
                    >
                      {stripHtmlTags(lead.customerName)}
                    </div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: '6px', marginTop: 2, flexWrap: 'wrap' }}>
                      <span>{normalizeDisplayDate(lead.date)}</span>
                      {stripHtmlTags(lead.city) && (
                        <span>• {stripHtmlTags(lead.city)}{stripHtmlTags(lead.state) ? `, ${stripHtmlTags(lead.state)}` : ''}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  {getTelLink(lead.contact) && (
                    <a
                      href={getTelLink(lead.contact)}
                      style={{
                        background: 'rgba(59, 130, 246, 0.14)',
                        border: '1px solid rgba(59, 130, 246, 0.35)',
                        color: '#60a5fa',
                        width: 32, height: 32,
                        borderRadius: '999px',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        textDecoration: 'none',
                      }}
                      title="Call Buyer"
                    >
                      <Phone size={14} />
                    </a>
                  )}
                  <button 
                    onClick={() => safeOpenExternalUrl(getWhatsAppLink(lead.contact))}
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
                    <MessageCircle size={14} /> <span>Chat</span>
                  </button>
                </div>
              </div>

              {/* Product enquiry & value */}
              <div style={{ background: 'var(--bg-input)', padding: '0.65rem 0.75rem', borderRadius: '0.65rem', border: '1px solid var(--glass-border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-main)' }}>{stripHtmlTags(lead.product) || 'No product specified'}</span>
                  <span style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--primary)', flexShrink: 0 }}>₹{(lead.orderValue || 0).toLocaleString()}</span>
                </div>
                {lead.contact && (
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Phone size={11} /> {/^[6-9]\d{9}$/.test(String(lead.contact).trim()) ? `+91 ${lead.contact}` : lead.contact}
                    </span>
                    {lead.trackingId && (
                      <span style={{ fontSize: '0.68rem', fontFamily: 'monospace', color: '#38bdf8', background: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)', padding: '1px 6px', borderRadius: 4 }}>
                        {lead.dispatchMethod ? `${lead.dispatchMethod} · ` : ''}{lead.trackingId}
                      </span>
                    )}
                  </div>
                )}
                {!lead.contact && lead.trackingId && (
                  <div style={{ marginTop: 4 }}>
                    <span style={{ fontSize: '0.68rem', fontFamily: 'monospace', color: '#38bdf8', background: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)', padding: '1px 6px', borderRadius: 4 }}>
                      {lead.dispatchMethod ? `${lead.dispatchMethod} · ` : ''}{lead.trackingId}
                    </span>
                  </div>
                )}
                {lead.productPrices?.length > 0 && (() => {
                  const uniqueRates = mergeProductPrices([], lead.productPrices);
                  return (
                    <div style={{ marginTop: 4, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {uniqueRates.slice(0, 2).map(pp => (
                        <span
                          key={pp.productName}
                          onClick={() => setDetailsLeadId(lead.id)}
                          style={{ fontSize: '0.66rem', color: '#38bdf8', background: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.28)', padding: '1px 6px', borderRadius: 4, cursor: 'pointer', fontWeight: 700 }}
                        >
                          🏷️ {pp.productName}: ₹{Number(pp.price || 0).toLocaleString()}
                        </span>
                      ))}
                      {uniqueRates.length > 2 && (
                        <span onClick={() => setDetailsLeadId(lead.id)} style={{ fontSize: '0.66rem', color: 'var(--text-dim)', cursor: 'pointer' }}>
                          +{uniqueRates.length - 2} more
                        </span>
                      )}
                    </div>
                  );
                })()}
                {stripHtmlTags(lead.remarks) && (
                  <div
                    onClick={() => setDetailsLeadId(lead.id)}
                    style={{
                      fontSize: '0.73rem',
                      color: 'var(--text-dim)',
                      marginTop: 6,
                      paddingTop: 6,
                      borderTop: '1px dashed var(--glass-border)',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      lineHeight: 1.4,
                      cursor: 'pointer',
                    }}
                  >
                    {stripHtmlTags(lead.remarks)}
                  </div>
                )}
              </div>

              {/* Status Picker & Follow-up Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-dim)', marginBottom: 3, fontWeight: 700 }}>STATUS</label>
                  <select 
                    value={DATA_CONFIG.getSimpleStatusLabel(lead.status)}
                    onChange={e => {
                      const resolved = DATA_CONFIG.resolveStatusFromSimple(e.target.value);
                      updateLeadStatus(lead.id, resolved);
                      showBanner(`✅ Updated status to ${e.target.value}`, 'success');
                    }}
                    style={{ fontSize: '0.82rem', padding: '0.5rem 0.6rem', minHeight: 38 }}
                  >
                    {STATUS_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-dim)', marginBottom: 3, fontWeight: 700 }}>FOLLOW-UP</label>
                  <input 
                    type="date"
                    value={lead.followUpDate || ''}
                    onChange={e => updateLead(lead.id, { followUpDate: e.target.value })}
                    style={{ fontSize: '0.82rem', padding: '0.5rem 0.6rem', minHeight: 38 }}
                  />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-dim)', marginBottom: 3, fontWeight: 700 }}>DELIVERY</label>
                <select
                  value={getEffectiveLeadDeliveryStatus(lead, invoicesByLeadId[lead.id])}
                  onChange={e => {
                    updateLeadDeliveryStatus(lead.id, e.target.value);
                    const lbl = e.target.value === 'Material Reached' ? 'Delivered' : e.target.value === 'Material Dispatched' ? 'In Transit' : 'Pending';
                    showBanner(`✅ ${lead.id} delivery → ${lbl}`, 'success');
                  }}
                  style={{
                    fontSize: '0.82rem',
                    padding: '0.45rem 0.6rem',
                    minHeight: 36,
                    color: getEffectiveLeadDeliveryStatus(lead, invoicesByLeadId[lead.id]) === 'Material Reached'
                      ? '#10b981'
                      : getEffectiveLeadDeliveryStatus(lead, invoicesByLeadId[lead.id]) === 'Material Dispatched'
                        ? '#38bdf8'
                        : undefined,
                    fontWeight: 700,
                  }}
                >
                  <option value="Pending">Pending Delivery</option>
                  <option value="Material Dispatched">🚚 In Transit</option>
                  <option value="Material Reached">📦 Delivered</option>
                </select>
              </div>

              {/* Action Buttons Toolbar */}
              <div style={{ display: 'flex', gap: '6px', borderTop: '1px solid var(--glass-border)', paddingTop: '0.65rem', marginTop: 2 }}>
                <button 
                  className="btn btn-secondary" 
                  onClick={() => setDetailsLeadId(lead.id)}
                  style={{ flex: 1, padding: '0.45rem', fontSize: '0.75rem', minHeight: 34, gap: 4 }}
                >
                  <Eye size={13} /> View
                </button>
                <button 
                  className="btn btn-secondary" 
                  onClick={() => openEdit(lead.id)}
                  style={{ flex: 1, padding: '0.45rem', fontSize: '0.75rem', minHeight: 34, gap: 4 }}
                >
                  <Edit3 size={13} /> Edit
                </button>
                <button 
                  className="btn btn-secondary" 
                  onClick={() => handleInvoiceClick(lead)}
                  style={{ flex: 1, padding: '0.45rem', fontSize: '0.75rem', minHeight: 34, gap: 4, color: '#f59e0b' }}
                >
                  <FileText size={13} /> Invoice
                </button>
                <button 
                  className="btn btn-danger" 
                  onClick={() => handleDelete(lead.id)}
                  style={{ padding: '0.45rem 0.65rem', fontSize: '0.75rem', minHeight: 34 }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── DESKTOP VIEW (Shown on wide screens) ── */}
      <div className="desktop-only">
        {viewMode === 'list' ? (
          <div className="table-wrapper compact-table">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 64 }}>ID</th>
                  <th style={{ width: 82 }}>Date</th>
                  <th>Customer</th>
                  <th>Product Enquiry</th>
                  <th>Status</th>
                  <th>Value</th>
                  <th>Remarks</th>
                  <th style={{ textAlign: 'center', width: 128 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr><td colSpan={8} style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-dim)' }}>No leads matching your filters</td></tr>
                )}
                {filtered.slice(0, visibleCount).map(lead => (
                  <tr key={lead.id}>
                    <td style={{ fontWeight: 800, color: 'var(--primary)', whiteSpace: 'nowrap' }}>{lead.id}</td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: '0.78rem', color: 'var(--text-dim)', fontWeight: 600 }}>
                      {normalizeDisplayDate(lead.date)}
                    </td>
                    <td style={{ minWidth: 130, maxWidth: 185 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                        <div style={{
                          width: 32, height: 32, borderRadius: '50%',
                          background: getAvatarColor(lead.customerName),
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          color: '#fff', fontWeight: 800, fontSize: '0.78rem', flexShrink: 0,
                          boxShadow: '0 2px 8px rgba(0,0,0,0.2)'
                        }}>
                          {(String(stripHtmlTags(lead.customerName) || 'U').trim()[0] || 'U').toUpperCase()}
                        </div>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}>
                            <span 
                              style={{ fontWeight: 700, color: 'var(--text-main)', cursor: 'pointer', fontSize: '0.88rem' }}
                              onClick={() => openCustomer360({ name: stripHtmlTags(lead.customerName), contact: lead.contact, city: stripHtmlTags(lead.city) })}
                              title="Open Customer 360"
                            >
                              {stripHtmlTags(lead.customerName)}
                            </span>
                            {(() => {
                              const key = normC(lead.contact) || String(lead.customerName || '').trim();
                              const count = leadCountsByContact[key] || 1;
                              if (count > 1) {
                                return (
                                  <span style={{ fontSize: '0.62rem', background: 'rgba(59,130,246,0.15)', color: '#3b82f6', padding: '1px 6px', borderRadius: 999, fontWeight: 800, border: '1px solid rgba(59,130,246,0.3)' }}>
                                    Repeat ({count})
                                  </span>
                                );
                              }
                              return null;
                            })()}
                            {lead.salesPerson && (() => {
                              const spColor = getSalesPersonColor(lead.salesPerson, teamMembers);
                              return (
                                <span style={{ fontSize: '0.6rem', background: `${spColor}20`, color: spColor, padding: '1px 6px', borderRadius: 999, fontWeight: 700, border: `1px solid ${spColor}44` }}>
                                  {lead.salesPerson}
                                </span>
                              );
                            })()}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 1 }}>
                            {lead.contact}{stripHtmlTags(lead.city) ? ` • ${stripHtmlTags(lead.city)}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td style={{ minWidth: 118, maxWidth: 175 }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: '0.84rem' }}>{stripHtmlTags(lead.product)}</span>
                          {!lead.linkedProduct && !lead.productList?.length && lead.product && (
                            <div style={{ display: 'flex', gap: '0.2rem' }}>
                              {!products.some(p => String(p.name || '').trim().toLowerCase() === String(lead.product || '').trim().toLowerCase()) && (
                                <button 
                                  type="button"
                                  className="btn-icon" 
                                  style={{ color: '#10b981', padding: 2, minWidth: 24, minHeight: 24 }} 
                                  title="Add to Product Catalog"
                                  onClick={() => handleQuickAddProduct(lead.product)}
                                >
                                  <FolderPlus size={13} />
                                </button>
                              )}
                              <button 
                                type="button"
                                className="btn-icon" 
                                style={{ color: '#3b82f6', padding: 2, minWidth: 24, minHeight: 24 }} 
                                title="Link to Catalog Product"
                                onClick={() => setLinkProductContext({ leadId: lead.id, itemIdx: -1, currentName: lead.product })}
                              >
                                <Link size={13} />
                              </button>
                            </div>
                          )}
                        </div>
                        {lead.linkedProduct && (
                          <div style={{ fontSize: '0.7rem', color: '#3b82f6', display: 'flex', alignItems: 'center', gap: '0.25rem', marginTop: '0.25rem' }}>
                            <span>Linked: <strong>{lead.linkedProduct}</strong></span>
                            <button 
                              type="button"
                              className="btn-icon" 
                              style={{ color: '#3b82f6', padding: 1, minWidth: 20, minHeight: 20 }} 
                              title="Change mapping"
                              onClick={() => setLinkProductContext({ leadId: lead.id, itemIdx: -1, currentName: lead.product })}
                            >
                              <Link size={10} />
                            </button>
                            <button 
                              type="button"
                              className="btn-icon" 
                              style={{ color: '#ef4444', padding: 1, minWidth: 20, minHeight: 20 }} 
                              title="Remove mapping"
                              onClick={() => handleUnlinkProduct(lead.id, -1)}
                            >
                              <X size={10} />
                            </button>
                          </div>
                        )}
                        {lead.productPrices?.length > 0 && (() => {
                          const uniqueRateCount = mergeProductPrices([], lead.productPrices).length;
                          return uniqueRateCount > 0 ? (
                            <div style={{ fontSize: '0.68rem', color: '#38bdf8', marginTop: 3, fontWeight: 700 }}>
                              🏷️ {uniqueRateCount} saved client rate{uniqueRateCount > 1 ? 's' : ''}
                            </div>
                          ) : null;
                        })()}
                      </div>
                    </td>
                    <td>
                      <div style={{ minWidth: 110 }}>
                        {(() => {
                          const simpleStatus = DATA_CONFIG.getSimpleStatusLabel(lead.status);
                          return (
                            <select className="table-inline-select" value={simpleStatus} onChange={e => {
                              const resolved = DATA_CONFIG.resolveStatusFromSimple(e.target.value);
                              updateLeadStatus(lead.id, resolved);
                              showBanner(`✅ ${lead.id} → ${e.target.value}`, 'success');
                            }}>
                              {STATUS_OPTIONS.map(opt => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          );
                        })()}
                        <div style={{ fontSize: '0.7rem', color: payColor(lead.paymentStatus), marginTop: 3, fontWeight: 700 }}>
                          ● {lead.paymentStatus || 'Pending'}
                        </div>
                        {(() => {
                          const leadInvs = invoicesByLeadId[lead.id] || [];
                          const effDeliv = getEffectiveLeadDeliveryStatus(lead, leadInvs);
                          const reachedInvCount = leadInvs.filter(inv => {
                            const ver = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
                            return normalizeDeliveryStatus(ver?.deliveryStatus ?? inv?.deliveryStatus) === 'Material Reached';
                          }).length;
                          const delivColor = effDeliv === 'Material Reached' ? '#10b981' : effDeliv === 'Material Dispatched' ? '#38bdf8' : 'var(--text-dim)';
                          return (
                            <>
                              <select
                                className="table-inline-select"
                                value={effDeliv}
                                onChange={e => {
                                  updateLeadDeliveryStatus(lead.id, e.target.value);
                                  const lbl = e.target.value === 'Material Reached' ? 'Delivered' : e.target.value === 'Material Dispatched' ? 'In Transit' : 'Pending';
                                  showBanner(`✅ ${lead.id} delivery → ${lbl}`, 'success');
                                }}
                                style={{ marginTop: 4, fontSize: '0.72rem', minHeight: 28, padding: '0.2rem 0.4rem', color: delivColor, fontWeight: 700 }}
                                title="Delivery Status (synced with Invoices)"
                              >
                                <option value="Pending">Delivery: Pending</option>
                                <option value="Material Dispatched">🚚 In Transit</option>
                                <option value="Material Reached">📦 Delivered</option>
                              </select>
                              {reachedInvCount > 1 && (
                                <div style={{ fontSize: '0.65rem', color: '#10b981', marginTop: 2, fontWeight: 700 }}>
                                  📦 {reachedInvCount} delivered invoices
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 2, background: 'var(--bg-input)', border: '1px solid var(--glass-border)', borderRadius: '0.5rem', padding: '0 0.35rem', minWidth: 74, maxWidth: 96 }}>
                        <span style={{ color: 'var(--text-dim)', fontSize: '0.8rem', fontWeight: 600 }}>₹</span>
                        <input type="number" className="table-inline-input"
                          key={lead.id + '-val-' + lead.orderValue}
                          defaultValue={lead.orderValue || 0}
                          onBlur={e => updateLead(lead.id, { orderValue: parseFloat(e.target.value) || 0 })}
                          style={{ border: 'none', padding: '0.35rem 0', background: 'transparent', fontWeight: 700, textAlign: 'right' }} />
                      </div>
                    </td>
                    <td style={{ minWidth: 100, maxWidth: 170 }}>
                      <input className="table-inline-input"
                        key={lead.id + '-rem-' + (lead.remarks || '').slice(0,10)}
                        defaultValue={stripHtmlTags(lead.remarks) || ''}
                        title={stripHtmlTags(lead.remarks) || ''}
                        placeholder="Remarks..."
                        onBlur={e => {
                          const prevClean = stripHtmlTags(lead.remarks || '');
                          if (e.target.value !== prevClean) updateLead(lead.id, { remarks: e.target.value });
                        }} />
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 2, justifyContent: 'center' }}>
                        <button
                          className="btn-icon"
                          style={{ color: '#25d366', opacity: lead.contact ? 1 : 0.35, minWidth: 28, minHeight: 28 }}
                          title={lead.contact ? 'WhatsApp' : 'No contact number'}
                          onClick={() => {
                            if (!lead.contact) { showBanner('⚠️ No contact number on this lead.', 'warning'); return; }
                            safeOpenExternalUrl(getWhatsAppLink(lead.contact));
                          }}
                        >
                          <MessageCircle size={14} />
                        </button>
                        <button className="btn-icon" style={{ color: '#38bdf8', minWidth: 28, minHeight: 28 }} title="View Details" onClick={() => setDetailsLeadId(lead.id)}>
                          <Eye size={14} />
                        </button>
                        <button className="btn-icon" style={{ color: 'var(--primary)', minWidth: 28, minHeight: 28 }} title="Edit Lead" onClick={() => openEdit(lead.id)}>
                          <Edit3 size={14} />
                        </button>
                        <button className="btn-icon" style={{ color: '#f59e0b', minWidth: 28, minHeight: 28 }} title="Create Invoice" onClick={() => handleInvoiceClick(lead)}>
                          <FileText size={14} />
                        </button>
                        <button className="btn-icon" style={{ color: '#ef4444', minWidth: 28, minHeight: 28 }} title="Delete Lead" onClick={() => handleDelete(lead.id)}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          /* Kanban View */
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))', gap: '1.25rem', marginTop: '1rem', alignItems: 'flex-start' }}>
            {STATUS_OPTIONS.map(col => {
              const colLeads = filtered.filter(l => DATA_CONFIG.getSimpleStatusLabel(l.status) === col.value);
              return (
                <div key={col.value} style={{ background: 'var(--bg-card)', borderRadius: '1rem', border: '1px solid var(--glass-border)', padding: '1rem', minHeight: '60vh', boxShadow: 'var(--shadow-card)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', paddingBottom: '0.6rem', borderBottom: '2px solid ' + DATA_CONFIG.getStatusColor(col.value) }}>
                    <span style={{ fontWeight: 800, fontSize: '0.9rem' }}>{col.label}</span>
                    <span style={{ fontSize: '0.72rem', background: 'var(--bg-input)', padding: '2px 8px', borderRadius: 999, fontWeight: 800, color: 'var(--text-dim)' }}>{colLeads.length}</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {colLeads.length === 0 && <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', textAlign: 'center', padding: '1.5rem 0' }}>No leads here</div>}
                    {colLeads.map(lead => (
                      <div 
                        key={lead.id} 
                        className="glass-card" 
                        style={{ padding: '0.9rem', fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', borderLeft: '3px solid ' + DATA_CONFIG.getStatusColor(lead.status), cursor: 'pointer' }}
                        onClick={() => setDetailsLeadId(lead.id)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800 }}>
                          <span style={{ color: 'var(--primary)' }}>{lead.id}</span>
                          <span>₹{(lead.orderValue || 0).toLocaleString()}</span>
                        </div>
                        <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>{stripHtmlTags(lead.customerName)}</div>
                        <div style={{ color: 'var(--text-dim)', fontSize: '0.75rem' }}>{stripHtmlTags(lead.product)}</div>
                        {(() => {
                          const effDeliv = getEffectiveLeadDeliveryStatus(lead, invoicesByLeadId[lead.id]);
                          if (effDeliv === 'Material Reached') {
                            return <div style={{ fontSize: '0.68rem', color: '#10b981', fontWeight: 700 }}>📦 Delivered</div>;
                          }
                          if (effDeliv === 'Material Dispatched') {
                            return <div style={{ fontSize: '0.68rem', color: '#38bdf8', fontWeight: 700 }}>🚚 In Transit</div>;
                          }
                          return null;
                        })()}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, paddingTop: 4, borderTop: '1px solid var(--glass-border)', fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                          <span>{normalizeDisplayDate(lead.date)}</span>
                          <span>{stripHtmlTags(lead.city) || 'Direct'}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {filtered.length > visibleCount && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '1.75rem' }}>
          <button className="btn btn-secondary" onClick={() => setVisibleCount(prev => prev + 50)} style={{ padding: '0.65rem 1.5rem', fontSize: '0.85rem' }}>
            Load More Leads ({filtered.length - visibleCount} remaining)
          </button>
        </div>
      )}

      {/* Modals */}
      {showModal && (
        <LeadModal leadId={modalLeadId} onClose={() => setShowModal(false)} />
      )}
      {salesPromptLead && (
        <SalesPersonPromptModal
          lead={salesPromptLead}
          onConfirm={handleSalesPromptConfirm}
          onClose={() => { setSalesPromptLead(null); setPendingInvoiceRep(undefined); }}
        />
      )}
      {pickerLead && (
        <ProductPicker lead={pickerLead} onClose={() => { setPickerLead(null); setPendingInvoiceRep(undefined); }} onConfirm={handlePickerConfirm} />
      )}
      {invoiceLead && (
        <Suspense fallback={null}>
          <InvoiceModal
            lead={invoiceLead}
            initialProducts={invoiceItems}
            initialSalesPerson={pendingInvoiceRep}
            onClose={() => { setInvoiceLead(null); setInvoiceItems(null); setPendingInvoiceRep(undefined); }}
          />
        </Suspense>
      )}
      {quickAddProduct && (
        <QuickProductModal
          productName={quickAddProduct.name}
          initialPrice={quickAddProduct.price}
          initialHsn={quickAddProduct.hsn}
          initialGst={quickAddProduct.gst}
          companySettings={companySettings}
          onClose={() => setQuickAddProduct(null)}
          onSave={handleQuickAddSave}
        />
      )}
      {linkProductContext && (
        <LinkProductModal
          context={linkProductContext}
          products={products}
          onClose={() => setLinkProductContext(null)}
          onSave={handleLinkProductConfirm}
        />
      )}
      {repairOpen && (
        <LeadRepairModal onClose={() => setRepairOpen(false)} />
      )}
    </div>
  );
}

function QuickProductModal({ productName, initialPrice, initialHsn, initialGst, onClose, onSave, companySettings }) {
  useEscapeClose(true, onClose);
  const [form, setForm] = useState({
    name: productName || '',
    price: initialPrice || '',
    hsn: initialHsn || '',
    gst: initialGst || '5',
    category: ''
  });
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [customCategoryName, setCustomCategoryName] = useState('');

  const allCategories = [
    ...PRODUCT_CATEGORIES,
    ...(companySettings?.customCategories || [])
  ];

  const handleSubmit = (e) => {
    e.preventDefault();
    const finalCategory = showCustomInput ? customCategoryName.trim() : form.category;
    onSave({
      ...form,
      category: finalCategory,
      price: parseFloat(form.price) || 0
    }, showCustomInput ? finalCategory : null);
  };

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-content" style={{ maxWidth: 400 }}>
        <div className="modal-header">
          <h2>Add to Product Catalog</h2>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label>Product Name</label>
            <input value={form.name} disabled style={{ opacity: 0.7 }} />
          </div>

          <div className="form-group">
            <label>Category / Group (Optional)</label>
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
              <option value="">Select category (optional)...</option>
              {allCategories.map(c => <option key={c} value={c}>{c}</option>)}
              <option value="__custom__" style={{ fontWeight: 'bold', color: 'var(--primary)' }}>+ Add Custom Category...</option>
            </select>
          </div>

          {showCustomInput && (
            <div className="form-group" style={{ marginTop: '0.5rem', padding: '0.5rem', background: 'var(--bg-input)', borderRadius: '0.4rem', border: '1px solid var(--glass-border)' }}>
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
            <div className="form-group"><label>Price (₹) (Optional)</label><input type="number" value={form.price} onChange={e => setForm(f => ({ ...f, price: e.target.value }))} min="0" step="any" /></div>
            <div className="form-group"><label>HSN Code (Optional)</label><input value={form.hsn} onChange={e => setForm(f => ({ ...f, hsn: e.target.value }))} /></div>
          </div>

          <div className="form-group"><label>GST % (Optional)</label>
            <select value={form.gst} onChange={e => setForm(f => ({ ...f, gst: e.target.value }))}>
              {['0','5','12','18','28'].map(g => <option key={g} value={g}>{g}%</option>)}
            </select>
          </div>

          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1rem' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary">Add Product</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function LinkProductModal({ context, products, onClose, onSave }) {
  useEscapeClose(true, onClose);
  const [search, setSearch] = useState('');
  const filtered = products.filter(p =>
    p.name?.toLowerCase().includes(search.toLowerCase()) ||
    p.category?.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-content" style={{ maxWidth: 420 }}>
        <div className="modal-header">
          <h2>Map to Catalog Product</h2>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <div style={{ padding: '0.25rem 0' }}>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '0.75rem' }}>
            Map enquiry product <strong>"{context.currentName}"</strong> to one of your catalog products below:
          </p>
          <div style={{ position: 'relative', marginBottom: '1rem' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search catalog products..."
              style={{ paddingLeft: '2rem', width: '100%', boxSizing: 'border-box' }}
            />
          </div>
          <div style={{ maxHeight: 250, overflowY: 'auto', border: '1px solid var(--glass-border)', borderRadius: '0.4rem', background: 'var(--bg-input)' }}>
            {filtered.length === 0 ? (
              <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.85rem' }}>No catalog products found.</div>
            ) : (
              filtered.map(p => (
                <div
                  key={p.id}
                  onClick={() => onSave(context.leadId, context.itemIdx, p.name)}
                  style={{
                    padding: '0.65rem 0.75rem',
                    cursor: 'pointer',
                    borderBottom: '1px solid var(--glass-border)',
                    transition: 'background 0.2s',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}
                  className="link-product-item"
                  onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <div>
                    <span style={{ fontWeight: 600, fontSize: '0.85rem', display: 'block' }}>{p.name}</span>
                    {p.category && <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{p.category}</span>}
                  </div>
                  <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--primary)' }}>₹{p.price}</span>
                </div>
              ))
            )}
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1rem' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
