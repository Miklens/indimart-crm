import { useMemo, useState } from 'react';
import {
  TrendingUp, Package, FileText, Users, Sparkles, Search, Download,
  Calendar, ArrowUpDown, LayoutGrid, List, Repeat, AlertCircle, MapPin, Plus, Layers,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getLocalYmd } from '../utils/dataConfig';
import { getAvailableInvoiceYears } from '../utils/salesTeam';
import { computeProductDemandAnalytics } from '../utils/productDemand';
import { computeProfitabilityAnalytics } from '../utils/profitability';
import { sanitizeSpreadsheetCell } from '../utils/security';
import { downloadBlobFile } from '../utils/exportReports';

const STAGE_META = {
  confirmed_sales: { label: 'Confirmed Sales', color: '#10b981', bg: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.35)' },
  quoted_pipeline: { label: 'Open Quotes', color: '#a855f7', bg: 'rgba(168,85,247,0.14)', border: 'rgba(168,85,247,0.35)' },
  enquiry_only: { label: 'Leads Only (₹0 Sales)', color: '#f59e0b', bg: 'rgba(245,158,11,0.14)', border: 'rgba(245,158,11,0.35)' },
};

export default function ProductDemand() {
  const { leads, invoiceHistory, products, addProduct, showBanner } = useApp();

  const [activeMode, setActiveMode] = useState('products'); // 'products' | 'categories'
  const [stageFilter, setStageFilter] = useState('all'); // 'all' | 'sales' | 'quotes' | 'leads_only' | 'repeat'
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [periodFilter, setPeriodFilter] = useState('all'); // 'all' | 'this_month' | 'last_month' | 'year:YYYY'
  const [sortBy, setSortBy] = useState('sales_revenue');
  const [search, setSearch] = useState('');
  const [viewLayout, setViewLayout] = useState('cards'); // 'cards' | 'table'

  const availableYears = useMemo(() => {
    const yrs = getAvailableInvoiceYears(invoiceHistory);
    const curYr = String(new Date().getFullYear());
    if (!yrs.includes(curYr)) yrs.unshift(curYr);
    return yrs;
  }, [invoiceHistory]);

  const dateRange = useMemo(() => {
    if (periodFilter === 'this_month') {
      const now = new Date();
      return {
        from: getLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1)),
        to: getLocalYmd(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
      };
    }
    if (periodFilter === 'last_month') {
      const now = new Date();
      return {
        from: getLocalYmd(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        to: getLocalYmd(new Date(now.getFullYear(), now.getMonth(), 0)),
      };
    }
    if (periodFilter.startsWith('year:')) {
      const yr = periodFilter.slice(5);
      return { from: `${yr}-01-01`, to: `${yr}-12-31` };
    }
    return { from: '', to: '' };
  }, [periodFilter]);

  const { productsList, categoriesList, summary } = useMemo(() => computeProductDemandAnalytics({
    leads,
    invoiceHistory,
    products,
    dateFrom: dateRange.from,
    dateTo: dateRange.to,
  }), [leads, invoiceHistory, products, dateRange.from, dateRange.to]);

  const profitability = useMemo(() => computeProfitabilityAnalytics({
    invoiceHistory,
    products,
    dateFrom: dateRange.from,
    dateTo: dateRange.to,
  }), [invoiceHistory, products, dateRange.from, dateRange.to]);

  const baseDataset = activeMode === 'products' ? productsList : categoriesList;

  const categoryChoices = useMemo(() => {
    const set = new Set(productsList.map(p => p.category).filter(Boolean));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [productsList]);

  const lensCounts = useMemo(() => ({
    all: baseDataset.length,
    sales: baseDataset.filter(item => item.salesOrders > 0 && item.salesRevenue > 0).length,
    quotes: baseDataset.filter(item => item.quoteCount > 0).length,
    leads_only: baseDataset.filter(item => item.salesOrders === 0 && item.quoteCount === 0 && item.leadEnquiries > 0).length,
    repeat: baseDataset.filter(item => item.repeatBuyers > 0 || item.salesOrders >= 2).length,
  }), [baseDataset]);

  const filteredAndSorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = baseDataset.filter(item => {
      if (stageFilter === 'sales' && !(item.salesOrders > 0 && item.salesRevenue > 0)) return false;
      if (stageFilter === 'quotes' && !(item.quoteCount > 0)) return false;
      if (stageFilter === 'leads_only' && !(item.salesOrders === 0 && item.quoteCount === 0 && item.leadEnquiries > 0)) return false;
      if (stageFilter === 'repeat' && !(item.repeatBuyers > 0 || item.salesOrders >= 2)) return false;
      if (activeMode === 'products' && categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      const inAliases = Array.isArray(item.aliasesMerged)
        && item.aliasesMerged.some(a => a.toLowerCase().includes(q));
      return (
        String(item.name || '').toLowerCase().includes(q)
        || String(item.category || '').toLowerCase().includes(q)
        || inAliases
      );
    });

    return [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'collected_revenue':
          return (b.collectedRevenue - a.collectedRevenue) || (b.salesRevenue - a.salesRevenue);
        case 'sold_qty':
          return (b.soldQty - a.soldQty) || (b.salesRevenue - a.salesRevenue);
        case 'sales_orders':
          return (b.salesOrders - a.salesOrders) || (b.salesRevenue - a.salesRevenue);
        case 'quote_value':
          return (b.quoteValue - a.quoteValue) || (b.quoteCount - a.quoteCount);
        case 'lead_enquiries':
          return (b.leadEnquiries - a.leadEnquiries) || (b.salesRevenue - a.salesRevenue);
        case 'conversion_rate':
          return (b.conversionRate - a.conversionRate) || (b.salesRevenue - a.salesRevenue);
        case 'demand_score':
          return (b.demandScore - a.demandScore) || (b.salesRevenue - a.salesRevenue);
        case 'city_reach':
          return (b.cityCount - a.cityCount) || (b.salesRevenue - a.salesRevenue);
        case 'repeat_buyers':
          return (b.repeatBuyers - a.repeatBuyers) || (b.salesOrders - a.salesOrders);
        case 'sales_revenue':
        default:
          return (b.salesRevenue - a.salesRevenue)
            || (b.salesOrders - a.salesOrders)
            || (b.quoteValue - a.quoteValue)
            || (b.leadEnquiries - a.leadEnquiries);
      }
    });
  }, [baseDataset, stageFilter, categoryFilter, activeMode, search, sortBy]);

  const maxMetricForBar = useMemo(() => {
    if (filteredAndSorted.length === 0) return 1;
    if (sortBy === 'lead_enquiries') return Math.max(1, ...filteredAndSorted.map(x => x.leadEnquiries));
    if (sortBy === 'quote_value') return Math.max(1, ...filteredAndSorted.map(x => x.quoteValue));
    if (sortBy === 'sold_qty') return Math.max(1, ...filteredAndSorted.map(x => x.soldQty));
    return Math.max(1, ...filteredAndSorted.map(x => x.salesRevenue || x.quoteValue || x.leadEnquiries));
  }, [filteredAndSorted, sortBy]);

  const exportCsv = () => {
    if (activeMode === 'profitability') {
      const header = ['Rank', 'Product', 'Category', 'Qty', 'Revenue (INR)', 'Cost (INR)', 'Gross Profit (INR)', 'Margin %', 'Orders'];
      const rows = profitability.byProduct.map((item, idx) => [
        idx + 1,
        item.name,
        item.category,
        item.qty,
        item.revenue,
        item.cost,
        item.profit,
        item.marginPct !== null ? `${item.marginPct}%` : 'No Cost',
        item.orders,
      ]);
      const csv = [header, ...rows]
        .map(row => row.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(','))
        .join('\n');
      downloadBlobFile(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `product_profitability_${getLocalYmd()}.csv`);
      showBanner('💰 Product Profitability CSV exported!', 'success');
      return;
    }
    const header = [
      'Rank', activeMode === 'products' ? 'Product Name' : 'Category',
      'Category', 'Demand Stage',
      'Confirmed Sales Revenue (INR)', 'Collected Cash (INR)', 'Confirmed Orders', 'Units Sold', 'Avg Order Value (INR)',
      'Open Quotes Value (INR)', 'Open Quotes Count', 'Quoted Qty',
      'Lead Enquiries', 'Requested Qty', 'Open Lead Pipeline (INR)',
      'Conversion Rate %', 'Unique Buyers', 'Repeat Buyers', 'Cities', 'Demand Score',
    ];
    const rows = filteredAndSorted.map((item, idx) => [
      idx + 1,
      item.name,
      item.category,
      STAGE_META[item.stage]?.label || item.stage,
      item.salesRevenue,
      item.collectedRevenue,
      item.salesOrders,
      item.soldQty,
      item.avgOrderValue,
      item.quoteValue,
      item.quoteCount,
      item.quotedQty,
      item.leadEnquiries,
      item.requestedQty,
      item.openPipelineValue,
      `${item.conversionRate}%`,
      item.buyerCount,
      item.repeatBuyers,
      item.cityCount,
      item.demandScore,
    ]);
    const csv = [header, ...rows]
      .map(row => row.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    downloadBlobFile(
      new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
      `product_demand_${activeMode}_${getLocalYmd()}.csv`
    );
    showBanner('📊 Product Demand CSV exported!', 'success');
  };

  const renderProgressPct = (item) => {
    if (sortBy === 'lead_enquiries') return Math.round((item.leadEnquiries / maxMetricForBar) * 100);
    if (sortBy === 'quote_value') return Math.round((item.quoteValue / maxMetricForBar) * 100);
    if (sortBy === 'sold_qty') return Math.round((item.soldQty / maxMetricForBar) * 100);
    if (item.salesRevenue > 0) return Math.round((item.salesRevenue / maxMetricForBar) * 100);
    return Math.min(100, Math.round(((item.quoteValue || item.leadEnquiries) / maxMetricForBar) * 100));
  };

  return (
    <div className="page-section">
      <div className="dash-shell">
        {/* Header */}
        <div className="section-header">
          <div>
            <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Package size={22} style={{ color: 'var(--primary)' }} />
              <span>Product Demand Analytics</span>
            </h2>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Real demand ranked across Confirmed Sales Revenue, Open Proforma Quotes &amp; Lead Enquiries
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '0.2rem 0.55rem', borderRadius: '0.65rem', background: 'var(--bg-card)', border: '1px solid var(--glass-border)' }}>
              <Calendar size={13} style={{ color: 'var(--primary)', flexShrink: 0 }} />
              <select
                value={periodFilter}
                onChange={e => setPeriodFilter(e.target.value)}
                style={{ width: 'auto', minWidth: 105, padding: '0.22rem 0.35rem', fontSize: '0.76rem', fontWeight: 700, border: 'none', background: 'transparent' }}
              >
                <option value="all">All Time</option>
                <option value="this_month">This Month</option>
                <option value="last_month">Last Month</option>
                {availableYears.map(yr => (
                  <option key={yr} value={`year:${yr}`}>Year {yr}</option>
                ))}
              </select>
            </div>

            <div style={{ display: 'inline-flex', background: 'rgba(255,255,255,0.05)', padding: '3px', borderRadius: '0.65rem', border: '1px solid var(--glass-border)', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn ${activeMode === 'products' ? 'btn-primary' : ''}`}
                onClick={() => setActiveMode('products')}
                style={{ fontSize: '0.74rem', padding: '0.32rem 0.72rem', minHeight: 30, background: activeMode === 'products' ? undefined : 'transparent', border: 'none', color: activeMode === 'products' ? '#fff' : 'var(--text-dim)' }}
              >
                Products
              </button>
              <button
                type="button"
                className={`btn ${activeMode === 'categories' ? 'btn-primary' : ''}`}
                onClick={() => setActiveMode('categories')}
                style={{ fontSize: '0.74rem', padding: '0.32rem 0.72rem', minHeight: 30, background: activeMode === 'categories' ? undefined : 'transparent', border: 'none', color: activeMode === 'categories' ? '#fff' : 'var(--text-dim)' }}
              >
                Categories
              </button>
              <button
                type="button"
                className={`btn ${activeMode === 'profitability' ? 'btn-primary' : ''}`}
                onClick={() => setActiveMode('profitability')}
                style={{ fontSize: '0.74rem', padding: '0.32rem 0.72rem', minHeight: 30, background: activeMode === 'profitability' ? undefined : 'transparent', border: 'none', color: activeMode === 'profitability' ? '#fff' : 'var(--text-dim)' }}
              >
                Profitability
              </button>
            </div>

            <button type="button" className="btn btn-secondary" style={{ minHeight: 34, padding: '0.38rem 0.75rem', fontSize: '0.76rem' }} onClick={exportCsv}>
              <Download size={14} /> Export CSV
            </button>
          </div>
        </div>

        {/* Executive Summary KPI Strip */}
        {activeMode === 'profitability' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.05rem' }}>
            {/* Profitability KPI Row */}
            <div className="dash-kpi-primary">
              <div className="kpi-card" style={{ borderTop: '3px solid #38bdf8', '--kpi-glow': 'rgba(56,189,248,0.16)' }}>
                <span className="kpi-label">Costed Sales Revenue</span>
                <span className="kpi-value" style={{ color: '#38bdf8' }}>₹{Math.round(profitability.summary.costedRevenue).toLocaleString('en-IN')}</span>
                <div className="kpi-trend">{profitability.summary.costCoveragePct}% of ₹{Math.round(profitability.summary.totalRevenue).toLocaleString('en-IN')} total</div>
              </div>
              <div className="kpi-card" style={{ borderTop: '3px solid #f59e0b', '--kpi-glow': 'rgba(245,158,11,0.16)' }}>
                <span className="kpi-label">Total Product Cost (COGS)</span>
                <span className="kpi-value" style={{ color: '#f59e0b' }}>₹{Math.round(profitability.summary.totalCost).toLocaleString('en-IN')}</span>
                <div className="kpi-trend">{profitability.summary.costedItemCount} costed line items</div>
              </div>
              <div className="kpi-card" style={{ borderTop: '3px solid #10b981', '--kpi-glow': 'rgba(16,185,129,0.16)' }}>
                <span className="kpi-label">Gross Profit</span>
                <span className="kpi-value" style={{ color: profitability.summary.grossProfit >= 0 ? '#10b981' : '#ef4444' }}>
                  ₹{Math.round(profitability.summary.grossProfit).toLocaleString('en-IN')}
                </span>
                <div className="kpi-trend">Across {profitability.summary.orderCount} confirmed orders</div>
              </div>
              <div className="kpi-card" style={{ borderTop: '3px solid #a855f7', '--kpi-glow': 'rgba(168,85,247,0.16)' }}>
                <span className="kpi-label">Gross Margin %</span>
                <span className="kpi-value" style={{ color: '#a855f7' }}>{profitability.summary.marginPct}%</span>
                <div className="kpi-trend">Pre-tax product gross margin</div>
              </div>
            </div>

            {profitability.missingCostProducts.length > 0 && (
              <div className="glass-card" style={{ padding: '0.8rem 1rem', borderColor: 'rgba(245,158,11,0.35)', background: 'rgba(245,158,11,0.08)', fontSize: '0.78rem' }}>
                <div style={{ fontWeight: 700, color: '#fbbf24', marginBottom: 4 }}>
                  ⚠ {profitability.missingCostProducts.length} sold product(s) don&apos;t have a Cost Price in Catalog yet (₹{Math.round(profitability.summary.uncostedRevenue).toLocaleString('en-IN')} uncosted revenue):
                </div>
                <div style={{ color: 'var(--text-dim)', display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  {profitability.missingCostProducts.slice(0, 6).map(mp => (
                    <span key={mp.key} style={{ padding: '2px 7px', borderRadius: 6, background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
                      {mp.name} (₹{Math.round(mp.revenue).toLocaleString('en-IN')})
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Month-by-Month Profit & Margin */}
            {profitability.byMonth.length > 0 && (
              <div className="glass-card" style={{ padding: '0.95rem 1.05rem' }}>
                <h3 style={{ margin: '0 0 0.75rem', fontSize: '0.94rem', fontWeight: 800 }}>Month-by-Month Profit &amp; Margin</h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(210px, 100%), 1fr))', gap: '0.6rem' }}>
                  {profitability.byMonth.slice(0, 12).map(m => (
                    <div key={m.ym} style={{ padding: '0.65rem 0.8rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <strong style={{ fontSize: '0.84rem' }}>{m.label}</strong>
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: m.marginPct >= 25 ? '#10b981' : m.marginPct >= 10 ? '#f59e0b' : 'var(--text-dim)' }}>
                          {m.marginPct !== null ? `${m.marginPct}% margin` : 'No cost'}
                        </span>
                      </div>
                      <div style={{ fontSize: '1.05rem', fontWeight: 800, color: m.profit >= 0 ? '#10b981' : '#ef4444' }}>
                        ₹{Math.round(m.profit).toLocaleString('en-IN')}
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: 2 }}>
                        Rev: ₹{Math.round(m.revenue).toLocaleString('en-IN')} · Cost: ₹{Math.round(m.cost).toLocaleString('en-IN')} · {m.orders}o
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Product-wise & Customer-wise Profitability */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: '0.9rem' }}>
              <div className="glass-card" style={{ padding: '0.95rem 1.05rem' }}>
                <h3 style={{ margin: '0 0 0.75rem', fontSize: '0.94rem', fontWeight: 800 }}>Product-Wise Profit &amp; Margin</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {profitability.byProduct.slice(0, 15).map(p => (
                    <div key={p.key} style={{ padding: '0.55rem 0.75rem', borderRadius: '0.6rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: '0.84rem', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                        <strong style={{ color: p.hasCost ? (p.profit >= 0 ? '#10b981' : '#ef4444') : 'var(--text-dim)', fontSize: '0.86rem', flexShrink: 0 }}>
                          {p.hasCost ? `₹${Math.round(p.profit).toLocaleString('en-IN')}` : 'No Cost'}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 3 }}>
                        <span>Rev: ₹{Math.round(p.revenue).toLocaleString('en-IN')} · Qty: {p.qty}</span>
                        <span style={{ fontWeight: 700, color: p.marginPct >= 25 ? '#10b981' : p.marginPct >= 10 ? '#f59e0b' : 'var(--text-dim)' }}>
                          {p.marginPct !== null ? `${p.marginPct}% margin` : 'Set cost in Catalog'}
                        </span>
                      </div>
                    </div>
                  ))}
                  {profitability.byProduct.length === 0 && (
                    <div style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-dim)', fontSize: '0.82rem' }}>No confirmed orders in this period.</div>
                  )}
                </div>
              </div>

              <div className="glass-card" style={{ padding: '0.95rem 1.05rem' }}>
                <h3 style={{ margin: '0 0 0.75rem', fontSize: '0.94rem', fontWeight: 800 }}>Top Profitable Customers</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {profitability.byCustomer.slice(0, 15).map(c => (
                    <div key={c.key} style={{ padding: '0.55rem 0.75rem', borderRadius: '0.6rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: '0.84rem', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                        <strong style={{ color: c.profit > 0 ? '#10b981' : 'var(--text-dim)', fontSize: '0.86rem', flexShrink: 0 }}>
                          {c.costedRevenue > 0 ? `₹${Math.round(c.profit).toLocaleString('en-IN')}` : '—'}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 3 }}>
                        <span>Rev: ₹{Math.round(c.revenue).toLocaleString('en-IN')} · {c.orders} order{c.orders !== 1 ? 's' : ''}</span>
                        <span style={{ fontWeight: 700, color: c.marginPct >= 25 ? '#10b981' : c.marginPct >= 10 ? '#f59e0b' : 'var(--text-dim)' }}>
                          {c.marginPct !== null ? `${c.marginPct}% margin` : 'No cost'}
                        </span>
                      </div>
                    </div>
                  ))}
                  {profitability.byCustomer.length === 0 && (
                    <div style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-dim)', fontSize: '0.82rem' }}>No confirmed orders in this period.</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
        <>
        {/* Executive Summary KPI Strip */}
        <div className="dash-kpi-primary" style={{ marginBottom: '1.1rem' }}>
          <div className="kpi-card" style={{ borderTop: '3px solid #10b981', cursor: 'pointer', '--kpi-glow': 'rgba(16,185,129,0.16)' }} onClick={() => { setStageFilter('sales'); setSortBy('sales_revenue'); }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="kpi-label">Confirmed Sales Demand</span>
              <TrendingUp size={16} style={{ color: '#10b981' }} />
            </div>
            <span className="kpi-value" style={{ color: '#10b981' }}>₹{summary.totalSalesRevenue.toLocaleString('en-IN')}</span>
            <div className="kpi-trend">
              <span>{summary.withSalesCount} revenue products · ₹{summary.totalCollectedRevenue.toLocaleString('en-IN')} collected</span>
            </div>
          </div>

          <div className="kpi-card" style={{ borderTop: '3px solid #a855f7', cursor: 'pointer', '--kpi-glow': 'rgba(168,85,247,0.16)' }} onClick={() => { setStageFilter('quotes'); setSortBy('quote_value'); }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="kpi-label">Quoted Pipeline</span>
              <FileText size={16} style={{ color: '#a855f7' }} />
            </div>
            <span className="kpi-value" style={{ color: '#a855f7' }}>₹{summary.totalQuoteValue.toLocaleString('en-IN')}</span>
            <div className="kpi-trend">
              <span>{summary.quotedOnlyCount} quote-stage · awaiting confirmation</span>
            </div>
          </div>

          <div className="kpi-card" style={{ borderTop: '3px solid #38bdf8', cursor: 'pointer', '--kpi-glow': 'rgba(56,189,248,0.16)' }} onClick={() => { setStageFilter('all'); setSortBy('lead_enquiries'); }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="kpi-label">Total Lead Enquiries</span>
              <Users size={16} style={{ color: '#38bdf8' }} />
            </div>
            <span className="kpi-value" style={{ color: '#38bdf8' }}>{summary.totalLeadEnquiries.toLocaleString('en-IN')}</span>
            <div className="kpi-trend">
              <span>Across {summary.totalProducts} canonical products{summary.unifiedVariantsCount > 0 ? ` (${summary.unifiedVariantsCount} variants unified)` : ''}</span>
            </div>
          </div>

          <div className="kpi-card" style={{ borderTop: '3px solid #f59e0b', cursor: 'pointer', '--kpi-glow': 'rgba(245,158,11,0.16)' }} onClick={() => { setStageFilter('leads_only'); setSortBy('lead_enquiries'); }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="kpi-label">Enquiry-Only (₹0 Sales)</span>
              <AlertCircle size={16} style={{ color: '#f59e0b' }} />
            </div>
            <span className="kpi-value" style={{ color: '#f59e0b' }}>{summary.enquiryOnlyCount}</span>
            <div className="kpi-trend">
              <span>High enquiry, no quotes/sales yet</span>
            </div>
          </div>
        </div>

        {/* Demand Lens Tabs (Sales / Quotes / Leads / Repeat) */}
        <div className="tabs" style={{ marginBottom: '0.85rem' }}>
          {[
            { id: 'all', label: 'All Products', count: lensCounts.all },
            { id: 'sales', label: 'Confirmed Sales (₹)', count: lensCounts.sales },
            { id: 'quotes', label: 'Open Quotes', count: lensCounts.quotes },
            { id: 'leads_only', label: 'Leads Only (No Sales)', count: lensCounts.leads_only },
            { id: 'repeat', label: 'Repeat Demand', count: lensCounts.repeat },
          ].map(t => (
            <button
              key={t.id}
              type="button"
              className={`tab-btn ${stageFilter === t.id ? 'active' : ''}`}
              onClick={() => setStageFilter(t.id)}
            >
              {t.label}
              <span style={{
                marginLeft: 6,
                background: stageFilter === t.id ? 'rgba(255,255,255,0.22)' : 'var(--primary-light)',
                color: stageFilter === t.id ? '#fff' : 'var(--primary)',
                borderRadius: 999,
                padding: '1px 6px',
                fontSize: '0.68rem',
                fontWeight: 800,
              }}>
                {t.count}
              </span>
            </button>
          ))}
        </div>

        {/* Search, Category Filter, Sort Parameter & Layout Toggle */}
        <div className="glass-card" style={{ marginBottom: '1.1rem', padding: '0.85rem 1rem' }}>
          <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 0 }}>
              <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={`Search ${activeMode === 'products' ? 'product or category' : 'category'}...`}
                style={{ paddingLeft: '2rem' }}
              />
            </div>

            {activeMode === 'products' && (
              <select
                value={categoryFilter}
                onChange={e => setCategoryFilter(e.target.value)}
                style={{ width: 'auto', minWidth: 0, maxWidth: '100%', flex: '1 1 140px' }}
              >
                <option value="all">All Categories</option>
                {categoryChoices.map(cat => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            )}

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: '100%', flex: '1 1 210px', minWidth: 0 }}>
              <ArrowUpDown size={14} style={{ color: 'var(--primary)', flexShrink: 0 }} />
              <select
                value={sortBy}
                onChange={e => setSortBy(e.target.value)}
                style={{ width: '100%', minWidth: 0, maxWidth: '100%', flex: 1, fontWeight: 700 }}
                title="Sort demand by revenue, quotes, leads, quantity, conversion, or reach"
              >
                <option value="sales_revenue">Sort: Confirmed Sales Revenue (High → Low)</option>
                <option value="collected_revenue">Sort: Collected Cash (High → Low)</option>
                <option value="sold_qty">Sort: Units Sold (High → Low)</option>
                <option value="sales_orders">Sort: Confirmed Orders Count</option>
                <option value="quote_value">Sort: Open Quotes Value (High → Low)</option>
                <option value="lead_enquiries">Sort: Lead Enquiries (High → Low)</option>
                <option value="conversion_rate">Sort: Conversion Rate %</option>
                <option value="demand_score">Sort: Composite Demand Score</option>
                <option value="repeat_buyers">Sort: Repeat Buyers</option>
                <option value="city_reach">Sort: Geographic Reach (Cities)</option>
              </select>
            </div>

            <div className="desktop-only" style={{ display: 'inline-flex', gap: 3, background: 'var(--bg-input)', padding: 3, borderRadius: '0.55rem', border: '1px solid var(--glass-border)' }}>
              <button
                type="button"
                className={`btn-icon ${viewLayout === 'cards' ? 'active' : ''}`}
                onClick={() => setViewLayout('cards')}
                title="Card Grid View"
                style={{ minWidth: 30, minHeight: 30, background: viewLayout === 'cards' ? 'var(--primary)' : 'transparent', color: viewLayout === 'cards' ? '#fff' : 'var(--text-dim)' }}
              >
                <LayoutGrid size={14} />
              </button>
              <button
                type="button"
                className={`btn-icon ${viewLayout === 'table' ? 'active' : ''}`}
                onClick={() => setViewLayout('table')}
                title="Comparison Table View"
                style={{ minWidth: 30, minHeight: 30, background: viewLayout === 'table' ? 'var(--primary)' : 'transparent', color: viewLayout === 'table' ? '#fff' : 'var(--text-dim)' }}
              >
                <List size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Empty State */}
        {filteredAndSorted.length === 0 ? (
          <div className="glass-card" style={{ textAlign: 'center', padding: '3rem 1.25rem', color: 'var(--text-dim)' }}>
            <div style={{ fontSize: '2.5rem', marginBottom: '0.75rem' }}>📦</div>
            <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-main)' }}>No matching products found</div>
            <div style={{ fontSize: '0.82rem', marginTop: 4 }}>
              Try switching to <strong>All Products</strong> or clearing search/period filters.
            </div>
          </div>
        ) : viewLayout === 'table' ? (
          /* Desktop Comparison Table */
          <div className="table-wrapper compact-table">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 42 }}>#</th>
                  <th>{activeMode === 'products' ? 'Product' : 'Category'}</th>
                  <th>Stage</th>
                  <th>Confirmed Sales</th>
                  <th>Collected</th>
                  <th>Sold Qty / Orders</th>
                  <th>Open Quotes</th>
                  <th>Lead Enquiries</th>
                  <th>Conv %</th>
                  <th>Reach / Repeat</th>
                  <th>Score</th>
                </tr>
              </thead>
              <tbody>
                {filteredAndSorted.map((item, idx) => {
                  const st = STAGE_META[item.stage] || STAGE_META.enquiry_only;
                  return (
                    <tr key={item.name}>
                      <td style={{ fontWeight: 800, color: idx < 3 ? '#10b981' : 'var(--text-dim)' }}>#{idx + 1}</td>
                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--text-main)' }}>{item.name}</div>
                        {activeMode === 'products' && (
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                            <span>{item.category}</span>
                            {item.variantCount > 0 && (
                              <span
                                style={{ color: '#38bdf8', fontWeight: 700 }}
                                title={`Merged names: ${item.aliasesMerged.join(', ')}`}
                              >
                                · +{item.variantCount} variant{item.variantCount > 1 ? 's' : ''}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        <span style={{ fontSize: '0.66rem', fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}`, whiteSpace: 'nowrap' }}>
                          {st.label}
                        </span>
                      </td>
                      <td style={{ fontWeight: 800, color: item.salesRevenue > 0 ? '#10b981' : 'var(--text-dim)' }}>
                        ₹{item.salesRevenue.toLocaleString('en-IN')}
                      </td>
                      <td style={{ fontWeight: 700, color: item.collectedRevenue > 0 ? '#38bdf8' : 'var(--text-dim)' }}>
                        ₹{item.collectedRevenue.toLocaleString('en-IN')}
                      </td>
                      <td style={{ fontSize: '0.78rem' }}>
                        <strong>{item.soldQty}</strong> · {item.salesOrders} order{item.salesOrders !== 1 ? 's' : ''}
                      </td>
                      <td style={{ fontWeight: 700, color: item.quoteValue > 0 ? '#a855f7' : 'var(--text-dim)' }}>
                        ₹{item.quoteValue.toLocaleString('en-IN')} <span style={{ fontSize: '0.68rem', opacity: 0.8 }}>({item.quoteCount})</span>
                      </td>
                      <td>
                        <strong>{item.leadEnquiries}</strong> <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>({item.requestedQty} qty)</span>
                      </td>
                      <td style={{ fontWeight: 800, color: item.conversionRate > 0 ? '#f59e0b' : 'var(--text-dim)' }}>
                        {item.conversionRate}%
                      </td>
                      <td style={{ fontSize: '0.74rem', color: 'var(--text-dim)' }}>
                        {item.cityCount} cit{item.cityCount === 1 ? 'y' : 'ies'} · {item.repeatBuyers} repeat
                      </td>
                      <td>
                        <span style={{ fontWeight: 800, color: 'var(--primary)' }}>{item.demandScore}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          /* Glassmorphism Demand Cards */
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(305px, 100%), 1fr))', gap: '0.95rem' }}>
            {filteredAndSorted.map((item, idx) => {
              const st = STAGE_META[item.stage] || STAGE_META.enquiry_only;
              const barPct = renderProgressPct(item);
              const barColor = item.stage === 'confirmed_sales' ? '#10b981' : item.stage === 'quoted_pipeline' ? '#a855f7' : '#f59e0b';
              return (
                <div
                  key={item.name}
                  className="glass-card"
                  style={{
                    padding: '1.05rem',
                    borderTop: `3px solid ${st.color}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.7rem',
                  }}
                >
                  {/* Top Title + Rank + Stage Badge */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 }}>
                        <span style={{ fontSize: '0.68rem', fontWeight: 800, fontFamily: 'monospace', color: idx < 3 ? '#10b981' : 'var(--text-dim)', background: 'var(--bg-input)', padding: '1px 6px', borderRadius: 5, border: '1px solid var(--glass-border)' }}>
                          #{idx + 1}
                        </span>
                        <span style={{ fontSize: '0.64rem', fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>
                          {st.label}
                        </span>
                        {item.repeatBuyers > 0 && (
                          <span style={{ fontSize: '0.62rem', fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'rgba(56,189,248,0.14)', color: '#38bdf8', border: '1px solid rgba(56,189,248,0.3)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <Repeat size={9} /> {item.repeatBuyers} Repeat
                          </span>
                        )}
                      </div>
                      <h3 style={{ fontSize: '0.98rem', fontWeight: 800, color: 'var(--text-main)', overflowWrap: 'anywhere', lineHeight: 1.25 }}>
                        {item.name}
                      </h3>
                      {activeMode === 'products' && (
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span>
                            {item.category}{item.catalogPrice > 0 ? ` · Std: ₹${item.catalogPrice}/${item.unit}` : ''}
                          </span>
                          {!item.catalogLinked && (
                            <button
                              type="button"
                              onClick={() => {
                                const avgUnitPrice = item.soldQty > 0 && item.salesRevenue > 0
                                  ? Math.round(item.salesRevenue / item.soldQty)
                                  : 0;
                                addProduct({
                                  name: item.name,
                                  category: item.category !== 'Other / Unlinked' ? item.category : '',
                                  price: avgUnitPrice,
                                  gst: '5',
                                  hsn: '',
                                  aliases: item.aliasesMerged || [],
                                });
                                showBanner(`✅ "${item.name}" added to Catalog${item.aliasesMerged?.length ? ` with ${item.aliasesMerged.length} alias(es)` : ''}!`, 'success');
                              }}
                              style={{
                                fontSize: '0.62rem',
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: 999,
                                border: '1px solid rgba(16,185,129,0.35)',
                                background: 'rgba(16,185,129,0.1)',
                                color: '#10b981',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                              }}
                              title="Save this canonical product & merged aliases to your Product Catalog"
                            >
                              <Plus size={9} /> Add to Catalog
                            </button>
                          )}
                        </div>
                      )}
                      {activeMode === 'products' && item.variantCount > 0 && (
                        <div
                          style={{
                            marginTop: 4,
                            fontSize: '0.66rem',
                            color: '#38bdf8',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            flexWrap: 'wrap',
                          }}
                          title={`Unified variants: ${item.aliasesMerged.join(', ')}`}
                        >
                          <Layers size={10} />
                          <span style={{ fontWeight: 700 }}>
                            {item.variantCount} variant{item.variantCount > 1 ? 's' : ''} merged:
                          </span>
                          <span style={{ color: 'var(--text-dim)', overflowWrap: 'anywhere' }}>
                            {item.aliasesMerged.slice(0, 2).join(', ')}{item.aliasesMerged.length > 2 ? ` +${item.aliasesMerged.length - 2} more` : ''}
                          </span>
                        </div>
                      )}
                    </div>

                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div style={{ fontSize: '0.62rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Score</div>
                      <div style={{ fontSize: '0.95rem', fontWeight: 800, color: st.color, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <Sparkles size={11} /> {item.demandScore}
                      </div>
                    </div>
                  </div>

                  {/* Relative Demand Bar */}
                  <div style={{ width: '100%', height: 5, borderRadius: 999, background: 'rgba(255,255,255,0.06)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.max(item.salesRevenue || item.quoteValue || item.leadEnquiries ? 6 : 0, barPct)}%`, height: '100%', borderRadius: 999, background: barColor }} />
                  </div>

                  {/* 3-Stage Funnel Grid: Sales | Quotes | Enquiries */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.45rem' }}>
                    <div style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.2)', borderRadius: '0.55rem', padding: '0.45rem 0.4rem', textAlign: 'center' }}>
                      <div style={{ fontSize: '0.6rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Sales</div>
                      <div style={{ fontSize: '0.92rem', fontWeight: 800, color: item.salesRevenue > 0 ? '#10b981' : 'var(--text-dim)', marginTop: 1, overflowWrap: 'anywhere' }}>
                        ₹{item.salesRevenue.toLocaleString('en-IN')}
                      </div>
                      <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', marginTop: 1 }}>
                        {item.salesOrders} ord · {item.soldQty} qty
                      </div>
                    </div>

                    <div style={{ background: 'rgba(168,85,247,0.08)', border: '1px solid rgba(168,85,247,0.2)', borderRadius: '0.55rem', padding: '0.45rem 0.4rem', textAlign: 'center' }}>
                      <div style={{ fontSize: '0.6rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Quotes</div>
                      <div style={{ fontSize: '0.92rem', fontWeight: 800, color: item.quoteValue > 0 ? '#c084fc' : 'var(--text-dim)', marginTop: 1, overflowWrap: 'anywhere' }}>
                        ₹{item.quoteValue.toLocaleString('en-IN')}
                      </div>
                      <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', marginTop: 1 }}>
                        {item.quoteCount} quo · {item.quotedQty} qty
                      </div>
                    </div>

                    <div style={{ background: 'rgba(56,189,248,0.08)', border: '1px solid rgba(56,189,248,0.2)', borderRadius: '0.55rem', padding: '0.45rem 0.4rem', textAlign: 'center' }}>
                      <div style={{ fontSize: '0.6rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Leads</div>
                      <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#38bdf8', marginTop: 1 }}>
                        {item.leadEnquiries}
                      </div>
                      <div style={{ fontSize: '0.64rem', color: item.conversionRate > 0 ? '#f59e0b' : 'var(--text-dim)', fontWeight: item.conversionRate > 0 ? 700 : 400, marginTop: 1 }}>
                        {item.conversionRate}% conv
                      </div>
                    </div>
                  </div>

                  {/* Footer Reach & Avg Order Stats */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: '0.72rem', color: 'var(--text-dim)', paddingTop: '0.45rem', borderTop: '1px solid var(--glass-border)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <MapPin size={11} /> <strong style={{ color: 'var(--text-main)' }}>{item.cityCount}</strong> cities · <strong style={{ color: 'var(--text-main)' }}>{item.buyerCount}</strong> buyers
                    </span>
                    <span>
                      {item.avgOrderValue > 0 ? (
                        <>Avg Order: <strong style={{ color: '#10b981' }}>₹{item.avgOrderValue.toLocaleString('en-IN')}</strong></>
                      ) : item.openPipelineValue > 0 ? (
                        <>Pipeline: <strong style={{ color: '#f59e0b' }}>₹{item.openPipelineValue.toLocaleString('en-IN')}</strong></>
                      ) : (
                        <>Req Qty: <strong style={{ color: 'var(--text-main)' }}>{item.requestedQty}</strong></>
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
}
