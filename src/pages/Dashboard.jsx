import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  Users, TrendingUp, AlertCircle, Truck, DollarSign, Zap,
  FileDown, FileText, ListChecks, ArrowRight, Sparkles, Award, Calendar,
} from 'lucide-react';
import {
  Chart,
  LineController, LineElement, PointElement,
  BarController, BarElement,
  DoughnutController, ArcElement,
  CategoryScale, LinearScale,
  Tooltip, Legend, Filler,
} from 'chart.js';
import { useApp } from '../context/AppContext';
import {
  DATA_CONFIG, getLocalYmd, isConfirmedOrderInvoice,
  getEffectiveLeadDeliveryStatus, normalizeDeliveryStatus,
} from '../utils/dataConfig';
import {
  getSalesTeamMembers,
  getAvailableInvoiceYears,
  parseInvoiceYmd,
  computeSalespersonAnalytics,
} from '../utils/salesTeam';
import { computeProductDemandAnalytics } from '../utils/productDemand';
import { computeProfitabilityAnalytics } from '../utils/profitability';
import { exportElementToPdf } from '../utils/exportReports';
import MonthlySalesRepBreakdown from '../components/MonthlySalesRepBreakdown';

Chart.register(
  LineController, LineElement, PointElement,
  BarController, BarElement,
  DoughnutController, ArcElement,
  CategoryScale, LinearScale,
  Tooltip, Legend, Filler
);

function formatCompactInr(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  if (abs >= 10000000) return `₹${(n / 10000000).toFixed(1)}Cr`;
  if (abs >= 100000) return `₹${(n / 100000).toFixed(n % 100000 === 0 ? 0 : 1)}L`;
  if (abs >= 1000) return `₹${Math.round(n / 1000)}k`;
  return `₹${Math.round(n)}`;
}

function formatMonthShort(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return ym;
  const dt = new Date(y, m - 1, 1);
  return dt.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
}

const ChartCard = ({ title, subtitle, badge, badgeColor = 'var(--primary)', spanClass = 'dash-span-6', height = 250, canvasRef, hasData = true }) => (
  <div className={`glass-card dash-bento-card ${spanClass}`}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.6rem', marginBottom: '0.9rem' }}>
      <div style={{ minWidth: 0 }}>
        <h4 style={{ fontSize: '0.9rem', color: 'var(--text-main)', fontWeight: 800, letterSpacing: '-0.01em' }}>
          {title}
        </h4>
        {subtitle && (
          <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>{subtitle}</div>
        )}
      </div>
      {badge && (
        <span style={{
          fontSize: '0.7rem',
          fontWeight: 700,
          padding: '0.22rem 0.6rem',
          borderRadius: 999,
          background: 'var(--bg-card2)',
          border: '1px solid var(--glass-border)',
          color: badgeColor,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}>
          {badge}
        </span>
      )}
    </div>
    <div className="dash-chart-box" style={{ height }}>
      {hasData ? (
        <canvas ref={canvasRef} />
      ) : (
        <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: '0.84rem', textAlign: 'center' }}>
          No data available yet
        </div>
      )}
    </div>
  </div>
);

export default function Dashboard() {
  const { leads, customers, invoiceHistory, setCurrentSection, products, showBanner, companySettings, saveSettings } = useApp();
  const [periodFilter, setPeriodFilter] = useState('all'); // 'all' | 'this_month' | 'last_month' | 'year:YYYY'
  const [monthlyCostDraft, setMonthlyCostDraft] = useState(null);
  const monthlyCost = typeof monthlyCostDraft === 'number'
    ? monthlyCostDraft
    : (typeof companySettings?.monthlyCost === 'number' ? companySettings.monthlyCost : 50000);
  const [themeMode, setThemeMode] = useState(() => (
    typeof document !== 'undefined' ? (document.documentElement.getAttribute('data-theme') || 'dark') : 'dark'
  ));

  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined;
    const obs = new MutationObserver(() => {
      setThemeMode(document.documentElement.getAttribute('data-theme') || 'dark');
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  const persistMonthlyCost = (val) => {
    setMonthlyCostDraft(null);
    saveSettings({ ...companySettings, monthlyCost: val });
  };

  const dashboardRef = useRef(null);
  const [exporting, setExporting] = useState(false);
  const chartsRef = useRef({});
  const refDist = useRef(null);
  const refProduct = useRef(null);
  const refCity = useRef(null);
  const refTrend = useRef(null);
  const canvasRefs = useMemo(() => ({ dist: refDist, product: refProduct, city: refCity, trend: refTrend }), []);

  const todayStr = getLocalYmd();
  const availableYears = useMemo(() => {
    const yrs = getAvailableInvoiceYears(invoiceHistory);
    const curYr = String(new Date().getFullYear());
    if (!yrs.includes(curYr)) yrs.unshift(curYr);
    return yrs;
  }, [invoiceHistory]);

  const periodRange = useMemo(() => {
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

  const periodLeads = useMemo(() => {
    if (!periodRange.from && !periodRange.to) return leads;
    return leads.filter(l => {
      const ymd = parseInvoiceYmd(l?.date);
      if (!ymd) return false;
      if (periodRange.from && ymd < periodRange.from) return false;
      if (periodRange.to && ymd > periodRange.to) return false;
      return true;
    });
  }, [leads, periodRange.from, periodRange.to]);

  const periodInvoices = useMemo(() => {
    if (!periodRange.from && !periodRange.to) return invoiceHistory;
    return invoiceHistory.filter(inv => {
      const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const ymd = parseInvoiceYmd(latest?.invoiceDate || inv?.invoiceDate, inv?.createdAt);
      if (!ymd) return false;
      if (periodRange.from && ymd < periodRange.from) return false;
      if (periodRange.to && ymd > periodRange.to) return false;
      return true;
    });
  }, [invoiceHistory, periodRange.from, periodRange.to]);

  const teamMembers = useMemo(
    () => getSalesTeamMembers(companySettings, invoiceHistory, leads, customers),
    [companySettings, invoiceHistory, leads, customers]
  );
  const commissionEnabled = companySettings?.commissionEnabled !== false;
  const commissionBasis = companySettings?.commissionBasis === 'billed' ? 'billed' : 'collected';
  const salesTeamSnapshot = useMemo(() => computeSalespersonAnalytics({
    teamMembers,
    invoiceHistory,
    leads,
    commissionBasis,
    commissionEnabled,
    dateFrom: periodRange.from,
    dateTo: periodRange.to,
  }), [teamMembers, invoiceHistory, leads, commissionBasis, commissionEnabled, periodRange.from, periodRange.to]);

  const demandSnapshot = useMemo(() => computeProductDemandAnalytics({
    leads: periodLeads,
    invoiceHistory: periodInvoices,
    products,
  }), [periodLeads, periodInvoices, products]);

  const profitabilitySnapshot = useMemo(() => computeProfitabilityAnalytics({
    invoiceHistory,
    products,
    dateFrom: periodRange.from,
    dateTo: periodRange.to,
  }), [invoiceHistory, products, periodRange.from, periodRange.to]);

  const overdueFollowUpsCount = useMemo(() => {
    const deadSet = new Set(DATA_CONFIG.getDeadStatusLabels());
    return leads.filter(l => l.followUpDate && l.followUpDate < todayStr && !deadSet.has(l.status)).length;
  }, [leads, todayStr]);

  const agingQuotesCount = useMemo(() => {
    const todayMs = new Date(`${todayStr}T12:00:00`).getTime();
    return invoiceHistory.filter(inv => {
      if (isConfirmedOrderInvoice(inv)) return false;
      const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const ymd = parseInvoiceYmd(latest?.invoiceDate || inv?.invoiceDate, inv?.createdAt);
      if (!ymd) return false;
      const days = Math.floor((todayMs - new Date(`${ymd}T12:00:00`).getTime()) / 86400000);
      return days >= 7;
    }).length;
  }, [invoiceHistory, todayStr]);

  const topRevenueProduct = useMemo(
    () => [...demandSnapshot.productsList].sort((a, b) => b.salesRevenue - a.salesRevenue)[0] || null,
    [demandSnapshot.productsList]
  );

  const todayLeadsCount = leads.filter(l => l.date && l.date.startsWith(todayStr)).length;
  const todayFollowUpsCount = leads.filter(l => l.followUpDate === todayStr && !DATA_CONFIG.getDeadStatusLabels().includes(l.status)).length;

  const paidInvoices = useMemo(
    () => periodInvoices.filter(inv => isConfirmedOrderInvoice(inv)),
    [periodInvoices]
  );
  const proformaInvoices = useMemo(
    () => periodInvoices.filter(inv => !isConfirmedOrderInvoice(inv)),
    [periodInvoices]
  );

  const proformaTotal = useMemo(() => proformaInvoices.reduce((sum, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return sum + (parseFloat(latest.totalAmount) || 0);
  }, 0), [proformaInvoices]);

  const confirmedRevenue = useMemo(() => paidInvoices.reduce((sum, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return sum + (parseFloat(latest.totalAmount) || 0);
  }, 0), [paidInvoices]);

  const totalReceived = useMemo(() => paidInvoices.reduce((sum, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    return sum + (parseFloat(latest.receivedAmount) || 0);
  }, 0), [paidInvoices]);

  const pendingPaymentTotal = useMemo(() => paidInvoices.reduce((sum, inv) => {
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const tot = parseFloat(latest.totalAmount) || 0;
    const rec = parseFloat(latest.receivedAmount) || 0;
    return sum + Math.max(0, tot - rec);
  }, 0), [paidInvoices]);

  const billedLeadIds = useMemo(() => new Set(
    paidInvoices
      .map(inv => {
        const lead = DATA_CONFIG.getLeadForInvoice(inv, leads);
        return lead ? lead.id : null;
      })
      .filter(Boolean)
  ), [paidInvoices, leads]);

  const paidOrderCount = paidInvoices.length;
  const projectedRevenue = useMemo(() => {
    const closedSet = new Set([...DATA_CONFIG.getWonStatusLabels(), ...DATA_CONFIG.getLostStatusLabels()]);
    return periodLeads
      .filter(l => !billedLeadIds.has(l.id) && !closedSet.has(l.status))
      .reduce((sum, l) => sum + (l.orderValue || 0), 0);
  }, [periodLeads, billedLeadIds]);

  const deliverySummary = useMemo(() => {
    const byLead = {};
    let dispatchedInvoices = 0;
    let deliveredInvoices = 0;
    const deliveredCustomerKeys = new Set();

    periodInvoices.forEach(inv => {
      const matched = DATA_CONFIG.getLeadForInvoice(inv, leads);
      if (matched?.id) {
        if (!byLead[matched.id]) byLead[matched.id] = [];
        byLead[matched.id].push(inv);
      }
      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const ds = normalizeDeliveryStatus(latest.deliveryStatus ?? inv.deliveryStatus);
      if (ds === 'Material Dispatched') dispatchedInvoices++;
      if (ds === 'Material Reached') {
        deliveredInvoices++;
        const key = matched?.id || DATA_CONFIG.normalizeContact(inv.customerContact) || (inv.customerName || '').trim().toLowerCase() || inv.invoiceNumber;
        if (key) deliveredCustomerKeys.add(key);
      }
    });

    let unbilledDispatched = 0;
    let unbilledDelivered = 0;
    periodLeads.forEach(l => {
      if (byLead[l.id]?.length) return;
      const ds = getEffectiveLeadDeliveryStatus(l, []);
      if (ds === 'Material Dispatched') unbilledDispatched++;
      if (ds === 'Material Reached') {
        unbilledDelivered++;
        deliveredCustomerKeys.add(l.id);
      }
    });

    return {
      inTransitCount: dispatchedInvoices + unbilledDispatched,
      deliveredCount: deliveredInvoices + unbilledDelivered,
      deliveredCustomers: deliveredCustomerKeys.size,
    };
  }, [periodInvoices, periodLeads, leads]);

  const lostLeads = useMemo(
    () => periodLeads.filter(l => DATA_CONFIG.getLostStatusLabels().includes(l.status)),
    [periodLeads]
  );
  const validLeads = periodLeads.length - lostLeads.length;
  const conversionRate = validLeads ? ((billedLeadIds.size / validLeads) * 100).toFixed(0) : 0;
  const contacted = useMemo(() => periodLeads.filter(l => DATA_CONFIG.getContactedStatusLabels().includes(l.status)), [periodLeads]);
  const contactRate = periodLeads.length ? ((contacted.length / periodLeads.length) * 100).toFixed(0) : 0;

  const statusBreakdown = useMemo(() => {
    const counts = {};
    periodLeads.forEach(l => {
      const label = DATA_CONFIG.getSimpleStatusLabel(l.status);
      counts[label] = (counts[label] || 0) + 1;
    });
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([status, count]) => ({
        status,
        count,
        pct: periodLeads.length ? ((count / periodLeads.length) * 100).toFixed(0) : 0,
        color: DATA_CONFIG.getStatusColor(status),
      }));
  }, [periodLeads]);

  const primaryKpis = [
    {
      label: 'Actual Billed Sales',
      value: `₹${confirmedRevenue.toLocaleString()}`,
      sub: `From ${paidOrderCount} Confirmed Order${paidOrderCount !== 1 ? 's' : ''}`,
      color: '#10b981',
      icon: TrendingUp,
      onClick: () => setCurrentSection('invoices'),
      bgGlow: 'rgba(16,185,129,0.16)',
    },
    {
      label: 'Outstanding Balance',
      value: `₹${Math.max(0, pendingPaymentTotal).toLocaleString()}`,
      sub: `Collected: ₹${totalReceived.toLocaleString()}`,
      color: pendingPaymentTotal > 0 ? '#ef4444' : '#10b981',
      icon: AlertCircle,
      onClick: () => setCurrentSection('invoices'),
      bgGlow: pendingPaymentTotal > 0 ? 'rgba(239,68,68,0.14)' : 'rgba(16,185,129,0.12)',
    },
    {
      label: 'Open Proforma Quotes',
      value: `₹${proformaTotal.toLocaleString()}`,
      sub: `${proformaInvoices.length} Unpaid Quote${proformaInvoices.length !== 1 ? 's' : ''}`,
      color: '#a855f7',
      icon: FileText,
      onClick: () => setCurrentSection('invoices'),
      bgGlow: 'rgba(168,85,247,0.14)',
    },
    {
      label: 'Projected Pipeline',
      value: `₹${projectedRevenue.toLocaleString()}`,
      sub: 'Open Unbilled Enquiries',
      color: '#f59e0b',
      icon: DollarSign,
      onClick: () => setCurrentSection('leads'),
      bgGlow: 'rgba(245,158,11,0.14)',
    },
  ];

  const secondaryKpis = [
    {
      label: 'Pipeline Leads',
      value: periodLeads.length.toLocaleString(),
      sub: `${contactRate}% Contacted (${contacted.length})`,
      color: '#38bdf8',
      icon: Users,
      onClick: () => setCurrentSection('leads'),
      bgGlow: 'rgba(56,189,248,0.14)',
    },
    {
      label: 'Conversion Success',
      value: `${conversionRate}%`,
      sub: `${billedLeadIds.size} Billed / ${validLeads} Active`,
      color: '#10b981',
      icon: Zap,
      onClick: () => setCurrentSection('leads'),
      bgGlow: 'rgba(16,185,129,0.14)',
    },
    {
      label: 'In-Transit / Delivered',
      value: `${deliverySummary.inTransitCount} / ${deliverySummary.deliveredCount}`,
      sub: `${deliverySummary.deliveredCustomers} Customers Delivered`,
      color: '#6366f1',
      icon: Truck,
      onClick: () => setCurrentSection('invoices'),
      bgGlow: 'rgba(99,102,241,0.14)',
    },
    ...(profitabilitySnapshot.summary.costedItemCount > 0 ? [{
      label: 'Gross Profit',
      value: `₹${Math.round(profitabilitySnapshot.summary.grossProfit).toLocaleString('en-IN')}`,
      sub: `${profitabilitySnapshot.summary.marginPct}% Margin (${profitabilitySnapshot.summary.costCoveragePct}% costed)`,
      color: profitabilitySnapshot.summary.grossProfit >= 0 ? '#10b981' : '#ef4444',
      icon: TrendingUp,
      onClick: () => setCurrentSection('products'),
      bgGlow: 'rgba(16,185,129,0.14)',
    }] : []),
  ];

  useEffect(() => {
    Object.values(chartsRef.current).forEach(c => c?.destroy());
    chartsRef.current = {};

    const isLight = themeMode === 'light';
    const chartColor = {
      grid: isLight ? 'rgba(15,23,42,0.07)' : 'rgba(255,255,255,0.06)',
      text: isLight ? '#475569' : '#94a3b8',
      tooltipBg: isLight ? 'rgba(15,23,42,0.92)' : 'rgba(7,13,24,0.94)',
      tooltipBorder: isLight ? 'rgba(148,163,184,0.25)' : 'rgba(255,255,255,0.14)',
    };

    const baseTooltip = {
      backgroundColor: chartColor.tooltipBg,
      titleColor: '#f8fafc',
      bodyColor: '#e2e8f0',
      borderColor: chartColor.tooltipBorder,
      borderWidth: 1,
      padding: 10,
      cornerRadius: 8,
    };

    // 1. Status distribution donut
    if (canvasRefs.dist.current && statusBreakdown.length) {
      chartsRef.current.dist = new Chart(canvasRefs.dist.current, {
        type: 'doughnut',
        data: {
          labels: statusBreakdown.map(s => s.status),
          datasets: [{
            data: statusBreakdown.map(s => s.count),
            backgroundColor: statusBreakdown.map(s => s.color),
            borderWidth: 2,
            borderColor: isLight ? '#ffffff' : '#0b1424',
            hoverOffset: 5,
          }],
        },
        options: {
          cutout: '73%',
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              ...baseTooltip,
              callbacks: {
                label: (ctx) => ` ${ctx.label}: ${ctx.raw} (${periodLeads.length ? ((ctx.raw / periodLeads.length) * 100).toFixed(0) : 0}%)`,
              },
            },
          },
        },
      });
    }

    // 2. Top product categories bar (sourced from confirmed invoice revenue + variant unification)
    const topCats = demandSnapshot.categoriesList
      .filter(c => c.salesRevenue > 0)
      .sort((a, b) => b.salesRevenue - a.salesRevenue)
      .slice(0, 6)
      .map(c => [c.name, c.salesRevenue]);
    if (canvasRefs.product.current && topCats.length) {
      chartsRef.current.product = new Chart(canvasRefs.product.current, {
        type: 'bar',
        data: {
          labels: topCats.map(c => (c[0].length > 18 ? `${c[0].slice(0, 16)}…` : c[0])),
          datasets: [{
            label: 'Revenue',
            data: topCats.map(c => c[1]),
            backgroundColor: 'rgba(16,185,129,0.78)',
            hoverBackgroundColor: '#10b981',
            borderRadius: 7,
            maxBarThickness: 40,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              ...baseTooltip,
              callbacks: {
                title: (items) => topCats[items[0]?.dataIndex]?.[0] || '',
                label: (ctx) => ` ₹${Math.round(ctx.raw).toLocaleString()}`,
              },
            },
          },
          scales: {
            y: {
              grid: { color: chartColor.grid },
              ticks: { color: chartColor.text, font: { size: 11 }, callback: v => formatCompactInr(v) },
            },
            x: {
              grid: { display: false },
              ticks: { color: chartColor.text, font: { size: 11 } },
            },
          },
        },
      });
    }

    // 3. City-wise revenue
    const cleanCityName = (rawCity, rawState) => {
      if (!rawCity) return 'Other';
      let city = rawCity.trim();
      if (city.includes(',')) {
        const parts = city.split(',').map(p => p.trim());
        const cleanParts = parts.filter(p => {
          const lower = p.toLowerCase();
          return lower !== 'india' && !/^\d{6}$/.test(lower) && !lower.startsWith('india -') && !/^\d+$/.test(lower);
        });
        if (cleanParts.length > 0) {
          const stateLower = (rawState || '').toLowerCase();
          const lastPart = cleanParts[cleanParts.length - 1];
          const lastPartLower = lastPart.toLowerCase();
          const indianStates = ['andhra pradesh','arunachal pradesh','assam','bihar','chhattisgarh','goa','gujarat','haryana','himachal pradesh','jharkhand','karnataka','kerala','madhya pradesh','maharashtra','manipur','meghalaya','mizoram','nagaland','odisha','punjab','rajasthan','sikkim','tamil nadu','telangana','tripura','uttar pradesh','uttarakhand','west bengal','delhi'];
          if (indianStates.includes(lastPartLower) || lastPartLower === stateLower) {
            city = cleanParts[cleanParts.length - 2] || lastPart;
          } else {
            city = lastPart;
          }
        }
      }
      return city.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    };

    const cityRevenue = {};
    if (paidInvoices.length) {
      paidInvoices.forEach(inv => {
        const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        const city = cleanCityName(inv.customerCity || inv.city, inv.customerState || inv.state);
        cityRevenue[city] = (cityRevenue[city] || 0) + (parseFloat(v.totalAmount) || 0);
      });
    }
    if (canvasRefs.city.current && Object.keys(cityRevenue).length) {
      const topCities = Object.entries(cityRevenue).sort((a, b) => b[1] - a[1]).slice(0, 6);
      chartsRef.current.city = new Chart(canvasRefs.city.current, {
        type: 'bar',
        data: {
          labels: topCities.map(c => c[0]),
          datasets: [{
            label: 'Revenue',
            data: topCities.map(c => c[1]),
            backgroundColor: 'rgba(56,189,248,0.78)',
            hoverBackgroundColor: '#38bdf8',
            borderRadius: 7,
            maxBarThickness: 40,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              ...baseTooltip,
              callbacks: {
                label: (ctx) => ` ₹${Math.round(ctx.raw).toLocaleString()}`,
              },
            },
          },
          scales: {
            y: {
              grid: { color: chartColor.grid },
              ticks: { color: chartColor.text, font: { size: 11 }, callback: v => formatCompactInr(v) },
            },
            x: {
              grid: { display: false },
              ticks: { color: chartColor.text, font: { size: 11 } },
            },
          },
        },
      });
    }

    // 4. Monthly Trend
    const extractMonth = (raw) => {
      const s = String(raw || '').trim();
      if (/^\d{4}-\d{2}/.test(s)) return s.substring(0, 7);
      if (/^\d{2}-\d{2}-\d{4}/.test(s)) {
        const p = s.split('-');
        return `${p[2]}-${p[1]}`;
      }
      if (/^\d{2}\/\d{2}\/\d{4}/.test(s)) {
        const p = s.split('/');
        return `${p[2]}-${p[1]}`;
      }
      return '';
    };
    const monthlyData = {};
    periodLeads.forEach(l => {
      const month = extractMonth(l.date);
      if (!month) return;
      if (!monthlyData[month]) monthlyData[month] = { revenue: 0, count: 0 };
      monthlyData[month].count++;
    });
    paidInvoices.forEach(inv => {
      const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const m = extractMonth(v.invoiceDate || inv.createdAt);
      if (!m) return;
      if (!monthlyData[m]) monthlyData[m] = { revenue: 0, count: 0 };
      monthlyData[m].revenue += (parseFloat(v.receivedAmount) || 0);
    });
    const months = Object.keys(monthlyData).sort().slice(periodFilter.startsWith('year:') ? -12 : -6);
    if (canvasRefs.trend.current && months.length) {
      const ctx2d = canvasRefs.trend.current.getContext('2d');
      const areaGradient = ctx2d ? ctx2d.createLinearGradient(0, 0, 0, 260) : null;
      if (areaGradient) {
        areaGradient.addColorStop(0, 'rgba(16, 185, 129, 0.28)');
        areaGradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');
      }

      chartsRef.current.trend = new Chart(canvasRefs.trend.current, {
        type: 'line',
        data: {
          labels: months.map(formatMonthShort),
          datasets: [
            {
              label: 'Collected Revenue',
              data: months.map(m => monthlyData[m].revenue),
              borderColor: '#10b981',
              backgroundColor: areaGradient || 'rgba(16,185,129,0.12)',
              borderWidth: 2.5,
              pointRadius: 4,
              pointHoverRadius: 6,
              pointBackgroundColor: '#10b981',
              fill: true,
              tension: 0.38,
              yAxisID: 'y',
            },
            {
              label: 'New Enquiries',
              data: months.map(m => monthlyData[m].count),
              borderColor: '#38bdf8',
              backgroundColor: 'transparent',
              borderWidth: 2,
              pointRadius: 3.5,
              pointHoverRadius: 5,
              pointBackgroundColor: '#38bdf8',
              fill: false,
              tension: 0.38,
              borderDash: [5, 4],
              yAxisID: 'y1',
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: {
              position: 'top',
              align: 'end',
              labels: { color: chartColor.text, usePointStyle: true, boxWidth: 8, font: { size: 11, weight: '600' } },
            },
            tooltip: {
              ...baseTooltip,
              callbacks: {
                label: (ctx) => ctx.datasetIndex === 0
                  ? ` Collected: ₹${Math.round(ctx.raw).toLocaleString()}`
                  : ` Enquiries: ${ctx.raw}`,
              },
            },
          },
          scales: {
            y: {
              position: 'left',
              grid: { color: chartColor.grid },
              ticks: { color: chartColor.text, font: { size: 11 }, callback: v => formatCompactInr(v) },
            },
            y1: {
              position: 'right',
              grid: { drawOnChartArea: false },
              ticks: { color: '#38bdf8', precision: 0, font: { size: 11 } },
            },
            x: {
              grid: { display: false },
              ticks: { color: chartColor.text, font: { size: 11 } },
            },
          },
        },
      });
    }

    return () => { Object.values(chartsRef.current).forEach(c => c?.destroy()); };
  }, [periodLeads, demandSnapshot.categoriesList, paidInvoices, statusBreakdown, canvasRefs, themeMode, periodFilter]);

  const exportPDF = useCallback(async () => {
    setExporting(true);
    try {
      await exportElementToPdf(dashboardRef.current, {
        filename: `IndiaMART_Dashboard_${getLocalYmd()}.pdf`,
        orientation: 'landscape',
      });
      showBanner('📄 Dashboard PDF exported successfully!', 'success');
    } catch (e) {
      showBanner('❌ PDF export failed: ' + (e?.message || 'Unknown error'), 'error');
    } finally {
      setExporting(false);
    }
  }, [showBanner]);

  const netReturn = confirmedRevenue - monthlyCost;
  const roiPct = monthlyCost > 0 ? ((confirmedRevenue / monthlyCost) * 100).toFixed(0) : null;
  const costPerLead = periodLeads.length && monthlyCost ? Math.round(monthlyCost / periodLeads.length) : null;
  const costPerOrder = billedLeadIds.size && monthlyCost ? Math.round(monthlyCost / billedLeadIds.size) : null;

  return (
    <div className="page-section" ref={dashboardRef}>
      <div className="dash-shell">
      {/* Live CRM Pulse Strip */}
      <div className="dash-pulse-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <div style={{ width: 9, height: 9, borderRadius: '50%', background: '#10b981', boxShadow: '0 0 10px #10b981', animation: 'pulseGlow 2s infinite', flexShrink: 0 }} />
          <span style={{ fontWeight: 800, fontSize: '0.84rem', color: 'var(--text-main)' }}>Today&apos;s CRM Pulse</span>
          <span style={{ fontSize: '0.8rem', color: 'var(--text-dim)' }}>
            <strong style={{ color: '#10b981' }}>{todayLeadsCount}</strong> new leads •{' '}
            <strong style={{ color: '#f59e0b' }}>{todayFollowUpsCount}</strong> due today
            {overdueFollowUpsCount > 0 && (
              <> • <strong style={{ color: '#ef4444' }}>{overdueFollowUpsCount} overdue</strong></>
            )}
            {agingQuotesCount > 0 && (
              <> • <strong style={{ color: '#c084fc', cursor: 'pointer' }} onClick={() => setCurrentSection('invoices')}>{agingQuotesCount} aging quotes (7d+)</strong></>
            )}
            {topRevenueProduct?.salesRevenue > 0 && (
              <> • #1 Product: <strong style={{ color: '#38bdf8', cursor: 'pointer' }} onClick={() => setCurrentSection('demand')}>{topRevenueProduct.name} (₹{topRevenueProduct.salesRevenue.toLocaleString('en-IN')})</strong></>
            )}
          </span>
        </div>
        <button
          className="btn btn-secondary"
          onClick={() => setCurrentSection('followups')}
          style={{ fontSize: '0.75rem', padding: '0.32rem 0.78rem', minHeight: 30, borderRadius: '999px', gap: 5 }}
        >
          <span>View Tasks</span> <ArrowRight size={12} />
        </button>
      </div>

      {/* Executive Command Header */}
      <div className="dash-header-bar">
        <div>
          <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.45rem' }}>
            <Sparkles size={20} style={{ color: 'var(--primary)' }} />
            <span>Overview &amp; Analytics</span>
          </h2>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginTop: 3 }}>
            {new Date().toLocaleDateString('en-IN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
          </div>
        </div>

        <div className="dash-quick-pills">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '0.22rem 0.55rem', borderRadius: '0.7rem', background: 'var(--bg-card)', border: '1px solid var(--glass-border)' }}>
            <Calendar size={13} style={{ color: 'var(--primary)', flexShrink: 0 }} />
            <select
              value={periodFilter}
              onChange={e => setPeriodFilter(e.target.value)}
              style={{ width: 'auto', minWidth: 112, padding: '0.2rem 0.35rem', fontSize: '0.78rem', fontWeight: 700, border: 'none', background: 'transparent' }}
              title="Filter Dashboard metrics by Year or Month"
            >
              <option value="all">All Time</option>
              <option value="this_month">This Month</option>
              <option value="last_month">Last Month</option>
              {availableYears.map(yr => (
                <option key={yr} value={`year:${yr}`}>Year {yr}</option>
              ))}
            </select>
          </div>
          <button className="dash-pill-btn primary" onClick={() => setCurrentSection('leads')}>
            <Users size={14} />
            <span>Leads</span>
            <span className="dash-pill-count">{periodLeads.length}</span>
          </button>
          <button className="dash-pill-btn" onClick={() => setCurrentSection('invoices')}>
            <FileText size={14} style={{ color: 'var(--primary)' }} />
            <span>Billing</span>
            <span className="dash-pill-count">{invoiceHistory.length}</span>
          </button>
          <button className="dash-pill-btn" onClick={() => setCurrentSection('bulk')}>
            <ListChecks size={14} style={{ color: '#f59e0b' }} />
            <span>Bulk Sync</span>
          </button>
          <button className="dash-pill-btn" onClick={exportPDF} disabled={exporting}>
            <FileDown size={14} style={{ color: '#38bdf8' }} />
            <span>{exporting ? 'Exporting…' : 'Export PDF'}</span>
          </button>
        </div>
      </div>

      {/* Primary Revenue & Cashflow KPI Row (4 equal columns) */}
      <div className="dash-kpi-primary">
        {primaryKpis.map((kpi, i) => (
          <div
            key={i}
            className="kpi-card"
            style={{
              cursor: kpi.onClick ? 'pointer' : 'default',
              borderTop: `3px solid ${kpi.color}`,
              '--kpi-glow': kpi.bgGlow,
            }}
            onClick={kpi.onClick}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
              <span className="kpi-label">{kpi.label}</span>
              <div style={{ width: 32, height: 32, borderRadius: '0.55rem', background: kpi.bgGlow, display: 'flex', alignItems: 'center', justifyContent: 'center', color: kpi.color, flexShrink: 0 }}>
                <kpi.icon size={16} />
              </div>
            </div>
            <span className="kpi-value" style={{ color: kpi.color }}>{kpi.value}</span>
            <div className="kpi-trend">
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: kpi.color, display: 'inline-block', flexShrink: 0 }} />
              <span>{kpi.sub}</span>
            </div>
          </div>
        ))}
      </div>

      {/* Operational & Velocity KPI Strip (3 equal columns, fills full width cleanly) */}
      <div className="dash-kpi-secondary">
        {secondaryKpis.map((kpi, i) => (
          <div
            key={i}
            className="kpi-card"
            style={{
              cursor: kpi.onClick ? 'pointer' : 'default',
              borderTop: `2px solid ${kpi.color}`,
              '--kpi-glow': kpi.bgGlow,
              padding: '1rem 1.2rem',
            }}
            onClick={kpi.onClick}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
              <span className="kpi-label">{kpi.label}</span>
              <div style={{ width: 28, height: 28, borderRadius: '0.45rem', background: kpi.bgGlow, display: 'flex', alignItems: 'center', justifyContent: 'center', color: kpi.color, flexShrink: 0 }}>
                <kpi.icon size={14} />
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span className="kpi-value" style={{ color: kpi.color, fontSize: 'clamp(1.3rem, 1.8vw, 1.65rem)' }}>{kpi.value}</span>
              <div className="kpi-trend">
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: kpi.color, display: 'inline-block', flexShrink: 0 }} />
                <span>{kpi.sub}</span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Marketing ROI & Acquisition Economics */}
      <div className="glass-card dash-roi-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div>
            <h3 style={{ fontSize: '0.95rem', color: 'var(--text-main)', fontWeight: 800 }}>
              Marketing ROI &amp; Acquisition Economics
            </h3>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Compare IndiaMART subscription spend against confirmed invoice revenue
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
            {[25000, 50000, 75000, 100000].map(amt => (
              <button
                key={amt}
                type="button"
                onClick={() => persistMonthlyCost(amt)}
                style={{
                  fontSize: '0.72rem',
                  padding: '0.25rem 0.6rem',
                  borderRadius: '999px',
                  background: monthlyCost === amt ? 'var(--primary)' : 'var(--bg-input)',
                  color: monthlyCost === amt ? '#fff' : 'var(--text-dim)',
                  border: `1px solid ${monthlyCost === amt ? 'transparent' : 'var(--glass-border)'}`,
                  cursor: 'pointer',
                  fontWeight: 700,
                }}
              >
                ₹{amt / 1000}k
              </button>
            ))}
          </div>
        </div>

        <div className="dash-roi-grid">
          <div className="dash-roi-stat">
            <label style={{ fontSize: '0.7rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Monthly Ad / Subscription Spend
            </label>
            <div className="dash-currency-input">
              <span className="dash-currency-prefix">₹</span>
              <input
                type="number"
                value={monthlyCost}
                onChange={e => setMonthlyCostDraft(parseFloat(e.target.value) || 0)}
                onBlur={e => persistMonthlyCost(parseFloat(e.target.value) || 0)}
                placeholder="50000"
              />
            </div>
          </div>

          <div className="dash-roi-stat" style={{ borderLeft: `3px solid ${netReturn >= 0 ? '#10b981' : '#ef4444'}` }}>
            <span className="kpi-label">Net Return</span>
            <span className="kpi-value" style={{ color: netReturn >= 0 ? '#10b981' : '#ef4444', fontSize: '1.4rem' }}>
              ₹{netReturn.toLocaleString()}
            </span>
            <div className="kpi-trend">
              <span style={{ color: netReturn >= 0 ? '#10b981' : '#ef4444', fontWeight: 800 }}>
                {roiPct !== null ? `${roiPct}% ROI` : 'Enter monthly spend'}
              </span>
            </div>
          </div>

          <div className="dash-roi-stat" style={{ borderLeft: '3px solid #38bdf8' }}>
            <span className="kpi-label">Cost Per Lead</span>
            <span className="kpi-value" style={{ color: '#38bdf8', fontSize: '1.4rem' }}>
              {costPerLead !== null ? `₹${costPerLead.toLocaleString()}` : '—'}
            </span>
            <div className="kpi-trend">{periodLeads.length.toLocaleString()} total captured</div>
          </div>

          <div className="dash-roi-stat" style={{ borderLeft: '3px solid #f59e0b' }}>
            <span className="kpi-label">Cost Per Paid Order</span>
            <span className="kpi-value" style={{ color: '#f59e0b', fontSize: '1.4rem' }}>
              {costPerOrder !== null ? `₹${costPerOrder.toLocaleString()}` : '—'}
            </span>
            <div className="kpi-trend">{billedLeadIds.size} billed conversion{billedLeadIds.size !== 1 ? 's' : ''}</div>
          </div>
        </div>
      </div>

      {/* 12-Column Executive Bento Analytics Grid */}
      <div className="dash-bento-grid">
        {/* Row 1 Left: Hero Monthly Trend (8 cols) */}
        <ChartCard
          spanClass="dash-span-8"
          height={255}
          title="Monthly Revenue & Pipeline Trend"
          subtitle={periodFilter.startsWith('year:') ? `Monthly cashflow & enquiries for ${periodFilter.slice(5)}` : 'Last 6 months collected revenue vs incoming enquiries'}
          badge={periodFilter.startsWith('year:') ? periodFilter.slice(5) : '6-Month Velocity'}
          badgeColor="#10b981"
          canvasRef={refTrend}
          hasData={periodLeads.some(l => l.date) || paidInvoices.length > 0}
        />

        {/* Row 1 Right: Lead Status Distribution Donut + Custom Breakdown (4 cols) */}
        <div className="glass-card dash-bento-card dash-span-4">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.6rem', marginBottom: '0.9rem' }}>
            <div>
              <h4 style={{ fontSize: '0.9rem', color: 'var(--text-main)', fontWeight: 800 }}>
                Lead Status Distribution
              </h4>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
                Live stage mix across pipeline
              </div>
            </div>
            <span style={{ fontSize: '0.69rem', fontWeight: 700, padding: '0.2rem 0.55rem', borderRadius: 999, background: 'var(--bg-card2)', border: '1px solid var(--glass-border)', color: '#38bdf8' }}>
              {periodLeads.length} Total
            </span>
          </div>

          {statusBreakdown.length ? (
            <div className="dash-donut-layout">
              <div className="dash-donut-canvas-wrap">
                <canvas ref={refDist} />
                <div className="dash-donut-center">
                  <span style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--text-main)', lineHeight: 1.05, fontVariantNumeric: 'tabular-nums' }}>
                    {periodLeads.length}
                  </span>
                  <span style={{ fontSize: '0.62rem', fontWeight: 700, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.07em', marginTop: 2 }}>
                    Leads
                  </span>
                </div>
              </div>
              <div className="dash-donut-legend">
                {statusBreakdown.map(item => (
                  <div key={item.status} className="dash-legend-row">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: item.color, flexShrink: 0 }} />
                      <span style={{ color: 'var(--text-main)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.status}
                      </span>
                    </span>
                    <span style={{ color: 'var(--text-dim)', fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                      {item.count} <span style={{ opacity: 0.7 }}>({item.pct}%)</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: '0.84rem' }}>
              No leads recorded yet
            </div>
          )}
        </div>

        {/* Row 2 Left: Top Categories by Revenue (6 cols) */}
        <ChartCard
          spanClass="dash-span-6"
          height={240}
          title="Top Categories by Revenue"
          subtitle="Confirmed invoice revenue split across unified product categories"
          badge="Verified Mix"
          badgeColor="#10b981"
          canvasRef={refProduct}
          hasData={demandSnapshot.categoriesList.some(c => c.salesRevenue > 0)}
        />

        {/* Row 2 Right: City-wise Revenue Performance (6 cols) */}
        <ChartCard
          spanClass="dash-span-6"
          height={240}
          title="City-wise Revenue Performance"
          subtitle="Highest-performing billing cities & regional hubs"
          badge="Top Cities"
          badgeColor="#38bdf8"
          canvasRef={refCity}
          hasData={paidInvoices.length > 0}
        />

        {/* Row 3: Sales Team Snapshot (12 cols) */}
        <div className="glass-card dash-bento-card" style={{ gridColumn: '1 / -1' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.85rem' }}>
            <div>
              <h4 style={{ fontSize: '0.94rem', color: 'var(--text-main)', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 7 }}>
                <Award size={16} style={{ color: 'var(--primary)' }} /> Sales Team Performance Snapshot
              </h4>
              <div style={{ fontSize: '0.73rem', color: 'var(--text-dim)', marginTop: 2 }}>
                Confirmed billed &amp; collected breakdown per salesperson (internal view only)
              </div>
            </div>
            <button type="button" className="btn btn-secondary" style={{ fontSize: '0.75rem', minHeight: 32, padding: '0.32rem 0.75rem' }} onClick={() => setCurrentSection('commissions')}>
              <span>Open Sales Team</span> <ArrowRight size={13} />
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: '0.7rem' }}>
            {salesTeamSnapshot.memberStats
              .filter(m => !m.isUnassigned || m.confirmedOrders > 0 || m.openQuotes > 0)
              .map(m => {
                const maxBilled = Math.max(1, ...salesTeamSnapshot.memberStats.map(x => x.confirmedBilled));
                const sharePct = Math.round((m.confirmedBilled / maxBilled) * 100);
                return (
                  <div
                    key={m.key}
                    onClick={() => setCurrentSection('commissions')}
                    style={{
                      background: 'var(--bg-card2)',
                      border: '1px solid var(--glass-border)',
                      borderTop: `3px solid ${m.color}`,
                      borderRadius: '0.75rem',
                      padding: '0.7rem 0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                      <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-main)' }}>{m.name}</span>
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, color: m.color }}>
                        {m.confirmedOrders} order{m.confirmedOrders !== 1 ? 's' : ''}
                      </span>
                    </div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: m.color, fontVariantNumeric: 'tabular-nums' }}>
                      ₹{m.confirmedBilled.toLocaleString('en-IN')}
                    </div>
                    <div style={{ width: '100%', height: 5, borderRadius: 999, background: 'rgba(255,255,255,0.06)', margin: '6px 0' }}>
                      <div style={{ width: `${sharePct}%`, height: '100%', borderRadius: 999, background: m.color }} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                      <span>Collected: <strong style={{ color: '#10b981' }}>₹{m.collectedRevenue.toLocaleString('en-IN')}</strong></span>
                      {commissionEnabled && m.commissionPct > 0 && (
                        <span>Comm: <strong style={{ color: '#f59e0b' }}>₹{m.earnedCommission.toLocaleString('en-IN')}</strong></span>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </div>

        {/* Row 4: Month-by-Month Sales & Who Sold How Much (12 cols) */}
        <div style={{ gridColumn: '1 / -1' }}>
          <MonthlySalesRepBreakdown
            compact
            invoiceHistory={invoiceHistory}
            teamMembers={teamMembers}
            commissionBasis={commissionBasis}
            commissionEnabled={commissionEnabled}
            yearFilter={periodFilter.startsWith('year:') ? periodFilter.slice(5) : undefined}
            onSelectRep={() => setCurrentSection('commissions')}
            onSelectMonth={() => setCurrentSection('commissions')}
          />
        </div>
      </div>
      </div>
    </div>
  );
}
