import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Download, Trophy, BarChart3, ChevronDown, ChevronUp } from 'lucide-react';
import {
  Chart,
  BarController, BarElement,
  CategoryScale, LinearScale,
  Tooltip, Legend,
} from 'chart.js';
import { computeMonthlyBreakdown, getAvailableInvoiceYears } from '../utils/salesTeam';
import { getLocalYmd } from '../utils/dataConfig';
import { sanitizeSpreadsheetCell } from '../utils/security';
import { downloadBlobFile } from '../utils/exportReports';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

function formatCompactInr(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  if (abs >= 10000000) return `₹${(n / 10000000).toFixed(1)}Cr`;
  if (abs >= 100000) return `₹${(n / 100000).toFixed(n % 100000 === 0 ? 0 : 1)}L`;
  if (abs >= 1000) return `₹${Math.round(n / 1000)}k`;
  return `₹${Math.round(n)}`;
}

export default function MonthlySalesRepBreakdown({
  invoiceHistory = [],
  teamMembers = [],
  commissionBasis = 'collected',
  commissionEnabled = false,
  yearFilter: controlledYear,
  onYearChange,
  selectedRep = 'all',
  onSelectRep,
  onSelectMonth,
  activeMonthYm = '',
  compact = false,
  title = 'Month-by-Month Sales & Rep Performance',
  subtitle = 'Which month how much sales happened & who sold how much (multi-rep sales split equally)',
}) {
  const [internalYear, setInternalYear] = useState('all');
  const yearFilter = controlledYear !== undefined ? controlledYear : internalYear;
  const setYearFilter = onYearChange || setInternalYear;

  const [metric, setMetric] = useState('confirmedBilled'); // confirmedBilled | collectedRevenue | confirmedOrders | earnedCommission
  const [showAllMonths, setShowAllMonths] = useState(!compact);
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

  const availableYears = useMemo(
    () => getAvailableInvoiceYears(invoiceHistory),
    [invoiceHistory]
  );

  const { months, activeReps, totals } = useMemo(
    () => computeMonthlyBreakdown({
      invoiceHistory,
      teamMembers,
      commissionBasis,
      commissionEnabled,
      selectedRep,
      yearFilter,
    }),
    [invoiceHistory, teamMembers, commissionBasis, commissionEnabled, selectedRep, yearFilter]
  );

  const hasAnyCommission = useMemo(
    () => commissionEnabled && activeReps.some(r => r.earnedCommission > 0),
    [commissionEnabled, activeReps]
  );

  const effectiveMetric = (metric === 'earnedCommission' && !hasAnyCommission) ? 'confirmedBilled' : metric;

  // Chart: chronological (oldest -> newest), capped to last 12 dated months for readability
  const chartMonths = useMemo(() => {
    const dated = months.filter(m => m.ym !== 'Unknown');
    return dated.slice(0, 12).reverse();
  }, [months]);

  const canvasRef = useRef(null);
  const chartInstanceRef = useRef(null);

  useEffect(() => {
    chartInstanceRef.current?.destroy();
    chartInstanceRef.current = null;
    if (!canvasRef.current || chartMonths.length === 0 || activeReps.length === 0) return undefined;

    const isLight = themeMode === 'light';
    const gridColor = isLight ? 'rgba(15,23,42,0.07)' : 'rgba(255,255,255,0.06)';
    const textColor = isLight ? '#475569' : '#94a3b8';

    const datasets = activeReps.map(rep => ({
      label: rep.name,
      data: chartMonths.map(m => {
        const found = m.byRep.find(r => r.key === rep.key);
        return found ? (found[effectiveMetric] || 0) : 0;
      }),
      backgroundColor: `${rep.color}cc`,
      borderColor: rep.color,
      borderWidth: 1,
      borderRadius: 4,
      maxBarThickness: 36,
    }));

    chartInstanceRef.current = new Chart(canvasRef.current, {
      type: 'bar',
      data: {
        labels: chartMonths.map(m => m.label),
        datasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            ticks: { color: textColor, font: { size: 11, weight: '600' } },
          },
          y: {
            stacked: true,
            beginAtZero: true,
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              font: { size: 11 },
              callback: (v) => (effectiveMetric === 'confirmedOrders' ? v : formatCompactInr(v)),
            },
          },
        },
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              color: textColor,
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              pointStyle: 'circle',
              padding: 12,
              font: { size: 11, weight: '600' },
            },
          },
          tooltip: {
            backgroundColor: isLight ? 'rgba(15,23,42,0.94)' : 'rgba(7,13,24,0.95)',
            titleColor: '#f8fafc',
            bodyColor: '#e2e8f0',
            borderColor: 'rgba(255,255,255,0.14)',
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            callbacks: {
              label: (ctx) => {
                const v = Number(ctx.raw) || 0;
                if (v === 0) return null;
                const fmt = effectiveMetric === 'confirmedOrders'
                  ? `${v} order${v !== 1 ? 's' : ''}`
                  : `₹${Math.round(v).toLocaleString('en-IN')}`;
                return ` ${ctx.dataset.label}: ${fmt}`;
              },
              footer: (items) => {
                const sum = items.reduce((s, it) => s + (Number(it.raw) || 0), 0);
                const fmt = effectiveMetric === 'confirmedOrders'
                  ? `${Math.round(sum * 10) / 10} orders`
                  : `₹${Math.round(sum).toLocaleString('en-IN')}`;
                return `Month Total: ${fmt}`;
              },
            },
          },
        },
      },
    });

    return () => {
      chartInstanceRef.current?.destroy();
      chartInstanceRef.current = null;
    };
  }, [chartMonths, activeReps, effectiveMetric, themeMode]);

  const handleExportCsv = () => {
    const repCols = activeReps.map(r => r.name);
    const header = [
      'Month',
      'Orders',
      'Confirmed Billed (INR)',
      'Collected (INR)',
      'Pending Due (INR)',
      'Open Quotes',
      ...(hasAnyCommission ? ['Commission (INR)'] : []),
      ...repCols.map(n => `${n} (Billed)`),
    ];

    const rows = months.map(m => [
      m.label,
      m.confirmedOrders,
      Math.round(m.confirmedBilled),
      Math.round(m.collectedRevenue),
      Math.round(m.pendingDue),
      m.openQuotes,
      ...(hasAnyCommission ? [Math.round(m.earnedCommission)] : []),
      ...activeReps.map(rep => {
        const found = m.byRep.find(r => r.key === rep.key);
        return found ? Math.round(found.confirmedBilled) : 0;
      }),
    ]);

    const csv = [header, ...rows]
      .map(cols => cols.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    downloadBlobFile(blob, `Monthly_Sales_By_Rep_${yearFilter !== 'all' ? `${yearFilter}_` : ''}${getLocalYmd()}.csv`);
  };

  const visibleMonths = showAllMonths ? months : months.slice(0, compact ? 6 : 12);
  const metricOptions = [
    { id: 'confirmedBilled', label: 'Billed Sales' },
    { id: 'collectedRevenue', label: 'Collected' },
    { id: 'confirmedOrders', label: 'Orders' },
    ...(hasAnyCommission ? [{ id: 'earnedCommission', label: 'Commission' }] : []),
  ];

  const topMonth = useMemo(() => {
    if (!months.length) return null;
    return months.reduce((best, m) => (m.confirmedBilled > (best?.confirmedBilled || -1) ? m : best), months[0]);
  }, [months]);

  return (
    <div className="glass-card" style={{ marginBottom: '1.15rem', padding: '1rem 1.15rem' }}>
      {/* Header Row */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.9rem' }}>
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 800, color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: 7 }}>
            <BarChart3 size={17} style={{ color: 'var(--primary)', flexShrink: 0 }} />
            <span>{title}</span>
          </h3>
          <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
            {subtitle}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {controlledYear === undefined && availableYears.length > 0 && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: '0.55rem', background: 'var(--bg-input)', border: '1px solid var(--glass-border)' }}>
              <Calendar size={12} style={{ color: 'var(--primary)' }} />
              <select
                value={yearFilter}
                onChange={e => setYearFilter(e.target.value)}
                style={{ width: 'auto', minWidth: 82, padding: '0.2rem 0.25rem', fontSize: '0.75rem', fontWeight: 700, border: 'none', background: 'transparent' }}
                title="Filter by Year"
              >
                <option value="all">All Years</option>
                {availableYears.map(yr => (
                  <option key={yr} value={yr}>{yr}</option>
                ))}
              </select>
            </div>
          )}

          <div style={{ display: 'inline-flex', gap: 3, padding: 3, borderRadius: '0.6rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)', flexWrap: 'wrap' }}>
            {metricOptions.map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMetric(opt.id)}
                style={{
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  padding: '0.26rem 0.6rem',
                  borderRadius: '0.42rem',
                  background: effectiveMetric === opt.id ? 'var(--primary)' : 'transparent',
                  color: effectiveMetric === opt.id ? '#fff' : 'var(--text-dim)',
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {months.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleExportCsv}
              style={{ fontSize: '0.73rem', minHeight: 30, padding: '0.28rem 0.65rem' }}
              title="Export Month × Salesperson CSV"
            >
              <Download size={13} /> CSV
            </button>
          )}
        </div>
      </div>

      {/* Quick Totals Strip */}
      {months.length > 0 && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(150px, 100%), 1fr))',
          gap: '0.55rem',
          marginBottom: '0.95rem',
        }}>
          <div style={{ padding: '0.55rem 0.75rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
            <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Total Billed ({months.length} mo)</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8', fontVariantNumeric: 'tabular-nums' }}>
              ₹{Math.round(totals.confirmedBilled).toLocaleString('en-IN')}
            </div>
          </div>
          <div style={{ padding: '0.55rem 0.75rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
            <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Total Collected</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#10b981', fontVariantNumeric: 'tabular-nums' }}>
              ₹{Math.round(totals.collectedRevenue).toLocaleString('en-IN')}
            </div>
          </div>
          {topMonth && (
            <div style={{ padding: '0.55rem 0.75rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
              <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Best Month</div>
              <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#f59e0b', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {topMonth.label} · {formatCompactInr(topMonth.confirmedBilled)}
              </div>
            </div>
          )}
          {activeReps.length > 0 && !activeReps[0].isUnassigned && (
            <div style={{ padding: '0.55rem 0.75rem', borderRadius: '0.65rem', background: 'var(--bg-card2)', border: '1px solid var(--glass-border)' }}>
              <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', fontWeight: 700, textTransform: 'uppercase' }}>Top Seller</div>
              <div style={{ fontSize: '0.95rem', fontWeight: 800, color: activeReps[0].color, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {activeReps[0].name} · {formatCompactInr(activeReps[0].confirmedBilled)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stacked Bar Chart */}
      {chartMonths.length > 0 && (
        <div style={{ height: compact ? 215 : 250, width: '100%', marginBottom: '1rem' }}>
          <canvas ref={canvasRef} />
        </div>
      )}

      {/* Month-by-Month Who Sold How Much Cards */}
      {months.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '1.8rem 1rem', color: 'var(--text-dim)', fontSize: '0.84rem' }}>
          No monthly invoice records match the current filter.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
          {visibleMonths.map(m => {
            const metricTotal = m[effectiveMetric] || 0;
            const repDenominator = m.byRep.reduce((s, r) => s + (r[effectiveMetric] || 0), 0);
            const topSeller = m.byRep.find(r => !r.isUnassigned && (r.confirmedBilled > 0 || r.collectedRevenue > 0)) || m.byRep[0];
            const isHighlighted = activeMonthYm && activeMonthYm === m.ym;

            return (
              <div
                key={m.ym}
                style={{
                  padding: '0.7rem 0.85rem',
                  borderRadius: '0.75rem',
                  background: isHighlighted ? 'rgba(16,185,129,0.1)' : 'var(--bg-card2)',
                  border: `1px solid ${isHighlighted ? 'rgba(16,185,129,0.45)' : 'var(--glass-border)'}`,
                }}
              >
                {/* Top row: Month, Totals, Top Seller */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.45rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => onSelectMonth && m.ym !== 'Unknown' && onSelectMonth(m.ym)}
                      disabled={!onSelectMonth || m.ym === 'Unknown'}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        cursor: onSelectMonth && m.ym !== 'Unknown' ? 'pointer' : 'default',
                        fontWeight: 800,
                        fontSize: '0.9rem',
                        color: isHighlighted ? '#10b981' : 'var(--text-main)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                      title={onSelectMonth && m.ym !== 'Unknown' ? `Filter ledger to ${m.label}` : undefined}
                    >
                      <Calendar size={13} style={{ color: 'var(--primary)' }} />
                      <span>{m.label}</span>
                    </button>

                    <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)', fontWeight: 600 }}>
                      {m.confirmedOrders} order{m.confirmedOrders !== 1 ? 's' : ''}
                      {m.openQuotes > 0 ? ` · ${m.openQuotes} quote${m.openQuotes !== 1 ? 's' : ''}` : ''}
                    </span>

                    {topSeller && !topSeller.isUnassigned && m.byRep.length > 1 && (
                      <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: `${topSeller.color}1c`,
                        color: topSeller.color,
                        border: `1px solid ${topSeller.color}40`,
                      }}>
                        <Trophy size={10} /> Top: {topSeller.name}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', flexWrap: 'wrap', fontSize: '0.78rem', fontVariantNumeric: 'tabular-nums' }}>
                    <span>
                      Billed: <strong style={{ color: '#38bdf8' }}>₹{Math.round(m.confirmedBilled).toLocaleString('en-IN')}</strong>
                    </span>
                    <span>
                      Collected: <strong style={{ color: '#10b981' }}>₹{Math.round(m.collectedRevenue).toLocaleString('en-IN')}</strong>
                    </span>
                    {hasAnyCommission && m.earnedCommission > 0 && (
                      <span>
                        Comm: <strong style={{ color: '#f59e0b' }}>₹{Math.round(m.earnedCommission).toLocaleString('en-IN')}</strong>
                      </span>
                    )}
                  </div>
                </div>

                {/* Stacked Share Progress Bar */}
                {repDenominator > 0 && (
                  <div style={{
                    display: 'flex',
                    width: '100%',
                    height: 7,
                    borderRadius: 999,
                    overflow: 'hidden',
                    background: 'rgba(255,255,255,0.06)',
                    marginBottom: '0.5rem',
                  }}>
                    {m.byRep.map(rep => {
                      const val = rep[effectiveMetric] || 0;
                      if (val <= 0) return null;
                      const pct = (val / repDenominator) * 100;
                      return (
                        <div
                          key={rep.key}
                          title={`${rep.name}: ${effectiveMetric === 'confirmedOrders' ? `${val} orders` : `₹${Math.round(val).toLocaleString('en-IN')}`} (${Math.round(pct)}%)`}
                          style={{ width: `${pct}%`, background: rep.color, height: '100%' }}
                        />
                      );
                    })}
                  </div>
                )}

                {/* Who Sold How Much Chips */}
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  {m.byRep.map(rep => {
                    const repVal = rep[effectiveMetric] || 0;
                    const sharePct = metricTotal > 0 ? Math.round((repVal / metricTotal) * 100) : 0;
                    const isSelectedRep = selectedRep !== 'all' && selectedRep.toLowerCase() === rep.key;
                    const valText = effectiveMetric === 'confirmedOrders'
                      ? `${rep.confirmedOrders} ord`
                      : `₹${Math.round(repVal).toLocaleString('en-IN')}`;

                    return (
                      <button
                        key={rep.key}
                        type="button"
                        onClick={() => onSelectRep && onSelectRep(isSelectedRep ? 'all' : rep.key)}
                        disabled={!onSelectRep}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '0.24rem 0.55rem',
                          borderRadius: '0.5rem',
                          fontSize: '0.72rem',
                          cursor: onSelectRep ? 'pointer' : 'default',
                          background: isSelectedRep ? `${rep.color}26` : 'var(--bg-input)',
                          border: `1px solid ${isSelectedRep ? rep.color : 'var(--glass-border)'}`,
                          color: 'var(--text-main)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                        title={`${rep.name}: Billed ₹${Math.round(rep.confirmedBilled).toLocaleString('en-IN')} · Collected ₹${Math.round(rep.collectedRevenue).toLocaleString('en-IN')} · ${rep.confirmedOrders} order(s)`}
                      >
                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: rep.color, flexShrink: 0 }} />
                        <span style={{ fontWeight: 700, color: rep.color }}>{rep.name}</span>
                        <span style={{ fontWeight: 800 }}>{valText}</span>
                        {sharePct > 0 && (
                          <span style={{ color: 'var(--text-dim)', fontSize: '0.66rem' }}>({sharePct}%)</span>
                        )}
                        {effectiveMetric !== 'confirmedOrders' && rep.confirmedOrders > 0 && (
                          <span style={{ color: 'var(--text-dim)', fontSize: '0.66rem' }}>· {rep.confirmedOrders}o</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {months.length > (compact ? 6 : 12) && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowAllMonths(v => !v)}
            style={{ fontSize: '0.74rem', minHeight: 30, padding: '0.28rem 0.8rem' }}
          >
            {showAllMonths ? (
              <><ChevronUp size={13} /> Show Fewer Months</>
            ) : (
              <><ChevronDown size={13} /> Show All {months.length} Months</>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
