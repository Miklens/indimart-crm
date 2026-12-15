import { useState, useRef, useEffect } from 'react';
import { LayoutDashboard, Users, ShoppingBag, Package, FileText, Repeat, ListChecks, MessageSquare, BarChart2, ShieldCheck, Settings, ChevronLeft, ChevronRight, Bell, Upload, Sun, Moon, Search, LogOut, X, FileSpreadsheet, Mail, RefreshCw, Lock, Download, Award } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { getCurrentUser } from '../firebase';
import { DATA_CONFIG, getLocalYmd } from '../utils/dataConfig';
import { importLeadsFromCsvFile } from '../utils/csvImport';
import { exportExecutiveExcel } from '../utils/exportReports';
import { usePwaInstall } from '../utils/pwaInstall';

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads', icon: Users },
  { id: 'followups', label: 'Follow-ups', icon: Bell },
  { id: 'catalog', label: 'Catalog', icon: ShoppingBag },
  { id: 'products', label: 'Product Demand', icon: Package },
  { id: 'sales', label: 'Sales History', icon: Repeat },
  { id: 'invoices', label: 'Invoices', icon: FileText },
  { id: 'commissions', label: 'Sales Team', icon: Award },
  { id: 'bulk', label: 'Bulk Tools', icon: ListChecks },
  { id: 'templates', label: 'Templates', icon: MessageSquare },
  { id: 'segments', label: 'Insights', icon: BarChart2 },
  { id: 'security', label: 'Security & 2FA', icon: ShieldCheck },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function Sidebar({ mobileOpen = false, onMobileClose, theme, onThemeToggle, onSignOut, onLock }) {
  const { currentSection, setCurrentSection, leads, addLead, showBanner, invoiceHistory, products, companySettings, gsUrl, gmailSyncing, lastGmailSync, syncGmailLeadsNow, syncStatus, pendingSyncCount } = useApp();
  const { navigateToSection } = useAppUI() || {};
  const goToSection = (sec) => (navigateToSection ? navigateToSection(sec) : setCurrentSection(sec));
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  useEffect(() => {
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  const { canPromptInstall, promptInstall } = usePwaInstall();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const [collapsed, setCollapsed] = useState(() => (
    typeof window !== 'undefined' ? (window.innerWidth >= 640 && window.innerWidth <= 900) : false
  ));
  const isCollapsed = collapsed && !mobileOpen;
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth >= 640 && window.innerWidth <= 900) setCollapsed(true);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const csvRef = useRef(null);

  const handleQuickGmailSync = () => {
    if (!gsUrl) {
      goToSection('settings');
      if (onMobileClose) onMobileClose();
      showBanner('⚠️ Paste your Google Apps Script URL in Settings once — it saves to Firebase automatically.', 'info');
      return;
    }
    syncGmailLeadsNow({ silent: false, force: true });
  };

  const formatSyncAge = () => {
    if (gmailSyncing) return 'Syncing...';
    if (!gsUrl) return 'Setup URL';
    if (!lastGmailSync?.timestamp) return 'Auto';
    if (lastGmailSync.error) return 'Retry';
    if (lastGmailSync.synced > 0) return `+${lastGmailSync.synced} new`;
    const mins = Math.floor((nowMs - lastGmailSync.timestamp) / 60000);
    return mins < 1 ? 'Live' : `${mins}m ago`;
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

  // ── Executive Excel Export Engine ──────────────────────────────────────────
  const handleExportCSV = async () => {
    try {
      await exportExecutiveExcel({
        leads,
        invoiceHistory,
        products,
        companySettings,
        reportTitle: 'IndiaMART CRM — Executive Report',
        filename: `IndiaMART_Executive_Report_${getLocalYmd()}.xlsx`,
      });
      showBanner('📊 Professional Excel Report exported successfully!', 'success');
    } catch (err) {
      showBanner('❌ Export failed: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  const today = getLocalYmd();
  const overdueFollowups = leads.filter(l => l.followUpDate && l.followUpDate <= today && !DATA_CONFIG.getDeadStatusLabels().includes(l.status)).length;

  return (
    <aside 
      className={`app-sidebar${mobileOpen ? ' mobile-open' : ''}`}
      style={{
        width: mobileOpen ? 'min(265px, 84vw)' : (isCollapsed ? 64 : 240),
        minWidth: mobileOpen ? 'min(265px, 84vw)' : (isCollapsed ? 64 : 240),
        background: 'var(--bg-sidebar)',
        borderRight: '1px solid var(--glass-border)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* Brand Header */}
      <div style={{ padding: isCollapsed ? '0.85rem 0.6rem' : '0.85rem 0.95rem', borderBottom: '1px solid var(--glass-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 56, flexShrink: 0 }}>
        {!isCollapsed && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
            <div style={{
              width: 32, height: 32,
              background: 'linear-gradient(135deg, #00d09c 0%, #059669 100%)',
              borderRadius: '0.6rem',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: '0.78rem', fontWeight: 800, color: '#fff',
              boxShadow: '0 4px 14px rgba(16,185,129,0.45)',
              flexShrink: 0
            }}>
              IM
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: '0.9rem', color: 'var(--text-main)', letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '5px' }}>
                IndiaMART CRM
                <span style={{ fontSize: '0.56rem', background: 'rgba(16,185,129,0.18)', color: '#10b981', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>PRO</span>
              </div>
              <div style={{ fontSize: '0.66rem', color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                {(() => {
                  const dotColor = !isOnline ? '#f59e0b' : syncStatus?.status === 'error' ? '#ef4444' : (syncStatus?.status === 'syncing' || pendingSyncCount > 0) ? '#f59e0b' : '#10b981';
                  const statusLabel = !isOnline
                    ? (pendingSyncCount > 0 ? `Offline · ${pendingSyncCount} queued` : 'Offline Mode')
                    : syncStatus?.status === 'error'
                      ? 'Sync Error'
                      : pendingSyncCount > 0
                        ? `Syncing ${pendingSyncCount}...`
                        : syncStatus?.status === 'syncing'
                          ? 'Syncing...'
                          : 'Live Connected';
                  return (
                    <>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor, boxShadow: `0 0 6px ${dotColor}` }} />
                      {statusLabel}
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        )}
        <button className="btn-icon" onClick={() => { if (mobileOpen && onMobileClose) onMobileClose(); else setCollapsed(c => !c); }} style={{ marginLeft: isCollapsed ? 'auto' : 0, color: 'var(--text-dim)', minWidth: 30, minHeight: 30 }}>
          {mobileOpen ? <X size={18} /> : isCollapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
        </button>
      </div>

      {/* Global Search Bar */}
      {!isCollapsed && (
        <div style={{ padding: '0.55rem 0.7rem 0.25rem', flexShrink: 0 }}>
          <button
            onClick={() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))}
            style={{
              display: 'flex', alignItems: 'center', gap: '0.55rem',
              width: '100%', padding: '0.45rem 0.65rem',
              borderRadius: '0.6rem',
              border: '1px solid var(--glass-border)',
              background: 'var(--bg-input)',
              color: 'var(--text-dim)',
              cursor: 'pointer',
              fontSize: '0.78rem',
              transition: 'all 0.2s var(--ease-spring)'
            }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--primary)'; e.currentTarget.style.color = 'var(--primary)'; e.currentTarget.style.background = 'rgba(16,185,129,0.06)'; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--glass-border)'; e.currentTarget.style.color = 'var(--text-dim)'; e.currentTarget.style.background = 'var(--bg-input)'; }}
          >
            <Search size={13} style={{ color: 'var(--primary)' }} />
            <span style={{ flex: 1, textAlign: 'left', fontWeight: 500 }}>Quick search...</span>
            <kbd style={{ fontSize: '0.62rem', background: 'rgba(255,255,255,0.08)', border: '1px solid var(--glass-border)', borderRadius: 4, padding: '1px 5px', color: 'var(--text-dim)', fontFamily: 'inherit', fontWeight: 600 }}>⌘K</kbd>
          </button>
        </div>
      )}

      {/* Navigation Items (Max vertical room + smooth scroll) */}
      <nav className="sidebar-nav" style={{ flex: '1 1 0%', minHeight: 0, padding: '0.35rem 0.55rem', overflowY: 'auto', overflowX: 'hidden', display: 'flex', flexDirection: 'column', gap: '2px', WebkitOverflowScrolling: 'touch' }}>
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = currentSection === id;
          return (
            <button
              key={id}
              onClick={() => { goToSection(id); if (mobileOpen && onMobileClose) onMobileClose(); }}
              title={isCollapsed ? label : ''}
              style={{
                display: 'flex', alignItems: 'center', gap: '0.68rem',
                width: '100%', padding: isCollapsed ? '0.62rem' : '0.5rem 0.75rem',
                borderRadius: '0.65rem', cursor: 'pointer',
                background: active ? 'linear-gradient(135deg, rgba(16,185,129,0.18), rgba(16,185,129,0.08))' : 'transparent',
                color: active ? '#10b981' : 'var(--text-dim)',
                fontWeight: active ? 700 : 500,
                fontSize: '0.83rem',
                transition: 'all 0.18s var(--ease-spring)',
                justifyContent: isCollapsed ? 'center' : 'flex-start',
                position: 'relative',
                flexShrink: 0,
                border: active ? '1px solid rgba(16,185,129,0.3)' : '1px solid transparent',
              }}
              onMouseEnter={e => {
                if (!active) {
                  e.currentTarget.style.background = 'rgba(255,255,255,0.05)';
                  e.currentTarget.style.color = 'var(--text-main)';
                  e.currentTarget.style.transform = 'translateX(2px)';
                }
              }}
              onMouseLeave={e => {
                if (!active) {
                  e.currentTarget.style.background = 'transparent';
                  e.currentTarget.style.color = 'var(--text-dim)';
                  e.currentTarget.style.transform = 'none';
                }
              }}
            >
              <Icon size={18} style={{ flexShrink: 0, color: active ? '#10b981' : 'inherit' }} />
              {!isCollapsed && <span style={{ letterSpacing: '-0.01em' }}>{label}</span>}
              {!isCollapsed && id === 'followups' && overdueFollowups > 0 && (
                <span style={{ marginLeft: 'auto', background: '#ef4444', color: '#fff', fontSize: '0.65rem', fontWeight: 800, padding: '2px 7px', borderRadius: 999, boxShadow: '0 0 10px rgba(239,68,68,0.5)' }}>{overdueFollowups}</span>
              )}
              {isCollapsed && id === 'followups' && overdueFollowups > 0 && (
                <span style={{ position: 'absolute', top: 6, right: 6, width: 8, height: 8, background: '#ef4444', borderRadius: '50%', boxShadow: '0 0 8px #ef4444' }} />
              )}
            </button>
          );
        })}
      </nav>

      {/* Compact Bottom Utility Icon Dock + Session Strip */}
      <input ref={csvRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleImportCSV} />
      {!isCollapsed ? (
        <div style={{ padding: '0.5rem 0.6rem 0.6rem', borderTop: '1px solid var(--glass-border)', display: 'flex', flexDirection: 'column', gap: '0.45rem', flexShrink: 0 }}>
          {/* Compact Icon Dock (Export Excel, Import CSV, Gmail Sync, Theme, PWA Install) */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '3px',
              padding: '3px',
              borderRadius: '0.65rem',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--glass-border)',
            }}
          >
            <button
              type="button"
              className="sidebar-dock-btn"
              onClick={handleExportCSV}
              title="Export Executive Excel Report (Dashboard, Commissions, Orders, Leads)"
              aria-label="Export Excel Report"
              style={{ color: '#10b981', background: 'rgba(16,185,129,0.12)', borderColor: 'rgba(16,185,129,0.24)' }}
            >
              <FileSpreadsheet size={16} />
            </button>

            <button
              type="button"
              className="sidebar-dock-btn"
              onClick={() => csvRef.current?.click()}
              title="Import Leads CSV"
              aria-label="Import Leads CSV"
              style={{ color: '#38bdf8' }}
            >
              <Upload size={16} />
            </button>

            <button
              type="button"
              className="sidebar-dock-btn"
              onClick={handleQuickGmailSync}
              disabled={gmailSyncing}
              aria-label="Gmail Sync"
              title={lastGmailSync?.error
                ? `Gmail Sync Error: ${lastGmailSync.error} (Click to retry)`
                : gsUrl
                  ? `Gmail Sync (${formatSyncAge()}) — click to sync now`
                  : 'Configure Google Apps Script URL in Settings'}
              style={{ color: gsUrl ? '#10b981' : 'var(--text-dim)', cursor: gmailSyncing ? 'wait' : 'pointer' }}
            >
              {gmailSyncing ? <RefreshCw size={15} className="spin" /> : <Mail size={16} />}
              <span
                style={{
                  position: 'absolute',
                  top: 5,
                  right: 6,
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: gmailSyncing ? '#f59e0b' : (lastGmailSync?.error ? '#ef4444' : (gsUrl ? '#10b981' : '#64748b')),
                  boxShadow: gsUrl && !gmailSyncing && !lastGmailSync?.error ? '0 0 6px #10b981' : 'none',
                }}
              />
            </button>

            <button
              type="button"
              className="sidebar-dock-btn"
              onClick={onThemeToggle}
              title={theme === 'dark' ? 'Theme: Dark (Click for Light Mode)' : 'Theme: Light (Click for Dark Mode)'}
              aria-label="Toggle Theme Mode"
              style={{ color: theme === 'dark' ? '#fbbf24' : '#6366f1' }}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>

            {canPromptInstall && (
              <button
                type="button"
                className="sidebar-dock-btn"
                onClick={promptInstall}
                title="Install Mobile App (PWA)"
                aria-label="Install Mobile App"
                style={{ color: '#60a5fa' }}
              >
                <Download size={16} />
              </button>
            )}
          </div>

          {/* Slim Session Controls Row */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            {onLock && (
              <button
                type="button"
                onClick={() => onLock()}
                title="Lock App (Fingerprint / PIN)"
                aria-label="Lock App"
                style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  background: 'rgba(16,185,129,0.1)',
                  border: '1px solid rgba(16,185,129,0.25)',
                  borderRadius: '0.55rem',
                  cursor: 'pointer',
                  width: 34,
                  height: 32,
                  flexShrink: 0,
                  color: '#34d399',
                }}
              >
                <Lock size={14} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onSignOut && onSignOut()}
              title="Sign Out & Wipe Session Cache"
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem',
                background: 'rgba(239,68,68,0.08)',
                border: '1px solid rgba(239,68,68,0.2)',
                borderRadius: '0.55rem',
                cursor: 'pointer',
                padding: '0.35rem 0.5rem',
                flex: 1,
                minWidth: 0,
                height: 32,
                color: '#f87171',
                fontSize: '0.73rem',
                fontWeight: 700,
              }}
            >
              <LogOut size={13} style={{ flexShrink: 0 }} />
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                Sign Out{getCurrentUser()?.email ? ` (${getCurrentUser().email.split('@')[0]})` : ''}
              </span>
            </button>
          </div>
        </div>
      ) : (
        <div style={{ padding: '0.5rem 0.4rem 0.65rem', borderTop: '1px solid var(--glass-border)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.35rem', flexShrink: 0 }}>
          <button type="button" className="btn-icon" onClick={handleExportCSV} title="Export Excel Report" style={{ color: '#10b981' }}>
            <FileSpreadsheet size={16} />
          </button>
          <button type="button" className="btn-icon" onClick={() => csvRef.current?.click()} title="Import Leads CSV" style={{ color: '#38bdf8' }}>
            <Upload size={15} />
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={handleQuickGmailSync}
            disabled={gmailSyncing}
            title={`Gmail Sync (${formatSyncAge()})`}
            style={{ color: gsUrl ? '#10b981' : 'var(--text-dim)', position: 'relative' }}
          >
            {gmailSyncing ? <RefreshCw size={15} className="spin" /> : <Mail size={15} />}
            {gsUrl && !gmailSyncing && (
              <span style={{ position: 'absolute', top: 4, right: 4, width: 6, height: 6, borderRadius: '50%', background: '#10b981' }} />
            )}
          </button>
          <button type="button" className="btn-icon" onClick={onThemeToggle} title={theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'} style={{ color: theme === 'dark' ? '#fbbf24' : '#6366f1' }}>
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          {onLock && (
            <button type="button" className="btn-icon" onClick={() => onLock()} title="Lock App" style={{ color: '#34d399' }}>
              <Lock size={14} />
            </button>
          )}
          <button type="button" className="btn-icon" onClick={() => onSignOut && onSignOut()} title="Sign Out" style={{ color: '#f87171' }}>
            <LogOut size={14} />
          </button>
        </div>
      )}
    </aside>
  );
}
