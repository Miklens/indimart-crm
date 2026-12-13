import { useState, useRef, useEffect } from 'react';
import { LayoutDashboard, Users, ShoppingBag, Package, FileText, Repeat, ListChecks, MessageSquare, BarChart2, ShieldCheck, Settings, ChevronLeft, ChevronRight, Bell, Upload, Sun, Moon, Search, LogOut, X, FileSpreadsheet, Mail, RefreshCw, Lock, Download } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAppUI } from '../context/AppUIContext';
import { getCurrentUser } from '../firebase';
import { DATA_CONFIG, getLocalYmd } from '../utils/dataConfig';
import { findDuplicateLeadInList } from '../utils/deduplication';
import { exportExecutiveExcel } from '../utils/exportReports';
import { usePwaInstall } from '../utils/pwaInstall';

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads', icon: Users },
  { id: 'followups', label: 'Follow-ups', icon: Bell },
  { id: 'catalog', label: 'Catalog', icon: ShoppingBag },
  { id: 'products', label: 'Product Demand', icon: Package },
  { id: 'sales', label: 'Sales History', icon: Repeat },
  { id: 'invoices', label: 'Invoices', icon: FileText },
  { id: 'bulk', label: 'Bulk Tools', icon: ListChecks },
  { id: 'templates', label: 'Templates', icon: MessageSquare },
  { id: 'segments', label: 'Insights', icon: BarChart2 },
  { id: 'security', label: 'Security & 2FA', icon: ShieldCheck },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function Sidebar({ mobileOpen = false, onMobileClose, theme, onThemeToggle, onSignOut, onLock }) {
  const { currentSection, setCurrentSection, leads, addLead, showBanner, invoiceHistory, gsUrl, gmailSyncing, lastGmailSync, syncGmailLeadsNow, syncStatus } = useApp();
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
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showBanner('❌ CSV file too large (max 5 MB).', 'error');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const lines = String(ev.target?.result || '').split(/\r?\n/).filter(Boolean);
      if (lines.length < 2) {
        showBanner('⚠️ CSV file has no data rows.', 'info');
        e.target.value = '';
        return;
      }
      const headers = parseCsvLine(lines[0]).map(h => h.toLowerCase());
      let imported = 0;
      let merged = 0;
      const workingList = [...leads];
      lines.slice(1).forEach(line => {
        const vals = parseCsvLine(line);
        const row = {};
        headers.forEach((h, i) => { row[h] = vals[i] || ''; });
        if (!row.customername && !row['customer name']) return;
        const candidate = {
          customerName: row.customername || row['customer name'] || '',
          contact: row.contact || row.mobile || row.phone || '',
          product: row.product || '',
          city: row.city || '', state: row.state || '',
          date: row.date || getLocalYmd(),
          status: row.status || 'New Enquiry',
          source: row.source || 'Other',
          orderValue: parseFloat(String(row.ordervalue || row['order value'] || 0).replace(/[^0-9.-]/g, '')) || 0,
          remarks: row.remarks || '',
          followUpDate: row.followupdate || '',
          productList: [],
          history: [{ status: 'New Enquiry', timestamp: Date.now() }],
        };
        const dupMatch = findDuplicateLeadInList(workingList, candidate);
        addLead(candidate, { silentDupBanner: true });
        if (dupMatch) {
          merged++;
        } else {
          workingList.push(candidate);
          imported++;
        }
      });
      showBanner(
        merged > 0
          ? `✅ Imported ${imported} new lead(s) & merged ${merged} duplicate(s)`
          : `✅ Imported ${imported} leads`,
        'success'
      );
      e.target.value = '';
    };
    reader.readAsText(file);
  };

  // ── Executive Excel Export Engine ──────────────────────────────────────────
  const handleExportCSV = async () => {
    try {
      await exportExecutiveExcel({
        leads,
        invoiceHistory,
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
        width: collapsed ? 64 : 240,
        minWidth: collapsed ? 64 : 240,
        background: 'var(--bg-sidebar)',
        borderRight: '1px solid var(--glass-border)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* Brand Header */}
      <div style={{ padding: collapsed ? '1.2rem 0.6rem' : '1.2rem 1.1rem', borderBottom: '1px solid var(--glass-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 68 }}>
        {!collapsed && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <div style={{
              width: 34, height: 34,
              background: 'linear-gradient(135deg, #00d09c 0%, #059669 100%)',
              borderRadius: '0.65rem',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: '0.82rem', fontWeight: 800, color: '#fff',
              boxShadow: '0 4px 14px rgba(16,185,129,0.45)',
              flexShrink: 0
            }}>
              IM
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: '0.94rem', color: 'var(--text-main)', letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '5px' }}>
                IndiaMART CRM
                <span style={{ fontSize: '0.58rem', background: 'rgba(16,185,129,0.18)', color: '#10b981', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>PRO</span>
              </div>
              <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                {(() => {
                  const dotColor = !isOnline ? '#ef4444' : syncStatus?.status === 'error' ? '#ef4444' : syncStatus?.status === 'syncing' ? '#f59e0b' : '#10b981';
                  const statusLabel = !isOnline ? 'Offline' : syncStatus?.status === 'error' ? 'Sync Error' : syncStatus?.status === 'syncing' ? 'Syncing...' : 'Live Connected';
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
        <button className="btn-icon" onClick={() => { if (mobileOpen && onMobileClose) onMobileClose(); else setCollapsed(c => !c); }} style={{ marginLeft: collapsed ? 'auto' : 0, color: 'var(--text-dim)' }}>
          {mobileOpen ? <X size={18} /> : collapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
        </button>
      </div>

      {/* Global Search Bar */}
      {!collapsed && (
        <div style={{ padding: '0.75rem 0.85rem 0.25rem' }}>
          <button
            onClick={() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))}
            style={{
              display: 'flex', alignItems: 'center', gap: '0.6rem',
              width: '100%', padding: '0.55rem 0.75rem',
              borderRadius: '0.65rem',
              border: '1px solid var(--glass-border)',
              background: 'var(--bg-input)',
              color: 'var(--text-dim)',
              cursor: 'pointer',
              fontSize: '0.8rem',
              transition: 'all 0.2s var(--ease-spring)'
            }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--primary)'; e.currentTarget.style.color = 'var(--primary)'; e.currentTarget.style.background = 'rgba(16,185,129,0.06)'; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--glass-border)'; e.currentTarget.style.color = 'var(--text-dim)'; e.currentTarget.style.background = 'var(--bg-input)'; }}
          >
            <Search size={14} style={{ color: 'var(--primary)' }} />
            <span style={{ flex: 1, textAlign: 'left', fontWeight: 500 }}>Quick search...</span>
            <kbd style={{ fontSize: '0.65rem', background: 'rgba(255,255,255,0.08)', border: '1px solid var(--glass-border)', borderRadius: 4, padding: '2px 5px', color: 'var(--text-dim)', fontFamily: 'inherit', fontWeight: 600 }}>⌘K</kbd>
          </button>
        </div>
      )}

      {/* Navigation Items */}
      <nav style={{ flex: 1, padding: '0.5rem 0.65rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' }}>
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = currentSection === id;
          return (
            <button
              key={id}
              onClick={() => { goToSection(id); if (mobileOpen && onMobileClose) onMobileClose(); }}
              title={collapsed ? label : ''}
              style={{
                display: 'flex', alignItems: 'center', gap: '0.75rem',
                width: '100%', padding: collapsed ? '0.75rem' : '0.65rem 0.85rem',
                borderRadius: '0.75rem', cursor: 'pointer',
                background: active ? 'linear-gradient(135deg, rgba(16,185,129,0.18), rgba(16,185,129,0.08))' : 'transparent',
                color: active ? '#10b981' : 'var(--text-dim)',
                fontWeight: active ? 700 : 500,
                fontSize: '0.85rem',
                transition: 'all 0.2s var(--ease-spring)',
                justifyContent: collapsed ? 'center' : 'flex-start',
                position: 'relative',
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
              {!collapsed && <span style={{ letterSpacing: '-0.01em' }}>{label}</span>}
              {!collapsed && id === 'followups' && overdueFollowups > 0 && (
                <span style={{ marginLeft: 'auto', background: '#ef4444', color: '#fff', fontSize: '0.65rem', fontWeight: 800, padding: '2px 7px', borderRadius: 999, boxShadow: '0 0 10px rgba(239,68,68,0.5)' }}>{overdueFollowups}</span>
              )}
              {collapsed && id === 'followups' && overdueFollowups > 0 && (
                <span style={{ position: 'absolute', top: 6, right: 6, width: 8, height: 8, background: '#ef4444', borderRadius: '50%', boxShadow: '0 0 8px #ef4444' }} />
              )}
            </button>
          );
        })}
      </nav>

      {/* Quick actions & Professional Export */}
      {!collapsed && (
        <div style={{ padding: '0.75rem 0.85rem', borderTop: '1px solid var(--glass-border)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <input ref={csvRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleImportCSV} />
          
          {/* Professional Excel Export Button */}
          <button 
            className="btn btn-primary"
            onClick={handleExportCSV}
            title="Export executive formatted Excel report (Dashboard, Leads, Summary, Invoices)"
            style={{
              width: '100%',
              padding: '0.65rem 0.85rem',
              fontSize: '0.82rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.5rem',
              boxShadow: '0 4px 14px rgba(16,185,129,0.35)',
            }}
          >
            <FileSpreadsheet size={15} /> <span>Export Excel Report</span>
          </button>

          <button onClick={() => csvRef.current?.click()} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem', padding: '0.45rem', borderRadius: '0.5rem', border: '1px solid var(--glass-border)', cursor: 'pointer', background: 'var(--bg-input)', color: 'var(--text-dim)', fontSize: '0.75rem', fontWeight: 600 }}>
            <Upload size={12} /> Import Leads CSV
          </button>

          {/* Quick Gmail Auto-Sync Button (right above Theme Mode) */}
          <button
            type="button"
            onClick={handleQuickGmailSync}
            disabled={gmailSyncing}
            title={lastGmailSync?.error
              ? `Gmail Sync Error: ${lastGmailSync.error} (Click to retry)`
              : gsUrl
                ? `Sync IndiaMART Gmail leads now${lastGmailSync?.timestamp ? ' • Last checked: ' + new Date(lastGmailSync.timestamp).toLocaleTimeString() : ''}`
                : 'Configure Google Apps Script URL in Settings'}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              width: '100%',
              padding: '0.48rem 0.65rem',
              borderRadius: '0.55rem',
              border: `1px solid ${gsUrl ? 'rgba(16,185,129,0.32)' : 'var(--glass-border)'}`,
              background: gsUrl ? 'rgba(16,185,129,0.1)' : 'var(--bg-input)',
              color: gsUrl ? '#10b981' : 'var(--text-dim)',
              cursor: gmailSyncing ? 'wait' : 'pointer',
              fontSize: '0.76rem',
              fontWeight: 700,
              marginTop: '2px',
              transition: 'all 0.2s',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', minWidth: 0 }}>
              <span style={{
                width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
                background: gmailSyncing ? '#f59e0b' : (lastGmailSync?.error ? '#ef4444' : (gsUrl ? '#10b981' : '#64748b')),
                boxShadow: gsUrl && !gmailSyncing && !lastGmailSync?.error ? '0 0 6px #10b981' : 'none',
              }} />
              <Mail size={13} style={{ flexShrink: 0 }} />
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Gmail Sync</span>
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.68rem', fontWeight: 700, opacity: 0.92 }}>
              <span>{formatSyncAge()}</span>
              <RefreshCw size={12} className={gmailSyncing ? 'spin' : ''} />
            </span>
          </button>

          {/* Theme Switcher Pill */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.2rem 0.1rem', marginTop: '2px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)', fontWeight: 600 }}>Theme Mode</span>
            <div className="theme-toggle" onClick={onThemeToggle} title={theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}>
              <button className={`theme-toggle-btn${theme === 'light' ? ' active' : ''}`}><Sun size={13} /></button>
              <button className={`theme-toggle-btn${theme === 'dark' ? ' active' : ''}`}><Moon size={13} /></button>
            </div>
          </div>

          {canPromptInstall && (
            <button
              type="button"
              onClick={promptInstall}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem',
                padding: '0.5rem', borderRadius: '0.55rem', border: '1px solid rgba(59,130,246,0.32)',
                background: 'rgba(59,130,246,0.1)', color: '#60a5fa',
                fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', marginTop: '2px',
              }}
            >
              <Download size={13} /> Install Mobile App (PWA)
            </button>
          )}
        </div>
      )}

      {collapsed && (
        <div style={{ padding: '0.6rem 0.5rem', borderTop: '1px solid var(--glass-border)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.45rem' }}>
          <button
            type="button"
            className="btn-icon"
            onClick={handleQuickGmailSync}
            disabled={gmailSyncing}
            title={`Gmail Sync (${formatSyncAge()})`}
            style={{ color: gsUrl ? '#10b981' : 'var(--text-dim)', position: 'relative' }}
          >
            {gmailSyncing ? <RefreshCw size={16} className="spin" /> : <Mail size={16} />}
            {gsUrl && !gmailSyncing && (
              <span style={{ position: 'absolute', top: 4, right: 4, width: 6, height: 6, borderRadius: '50%', background: '#10b981' }} />
            )}
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={onThemeToggle}
            title={theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}
            style={{ color: 'var(--text-dim)' }}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      )}

      {/* Lock & Logout buttons */}
      <div style={{ padding: '0.5rem 0.85rem 0.85rem', borderTop: '1px solid var(--glass-border)', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        {onLock && (
          <button
            onClick={() => onLock()}
            title="Lock App (Fingerprint / PIN)"
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
              background: 'rgba(16,185,129,0.1)',
              border: '1px solid rgba(16,185,129,0.25)',
              borderRadius: '0.65rem',
              cursor: 'pointer',
              padding: '0.45rem',
              width: '100%',
              color: '#34d399',
              fontSize: '0.76rem',
              fontWeight: 700,
              transition: 'all 0.2s'
            }}
          >
            <Lock size={14} />
            {!collapsed && <span>Lock App</span>}
          </button>
        )}
        <button
          onClick={() => onSignOut && onSignOut()}
          title="Sign Out & Wipe Session Cache"
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
            background: 'rgba(239,68,68,0.08)',
            border: '1px solid rgba(239,68,68,0.2)',
            borderRadius: '0.65rem',
            cursor: 'pointer',
            padding: '0.5rem',
            width: '100%',
            color: '#f87171',
            fontSize: '0.78rem',
            fontWeight: 700,
            transition: 'all 0.2s'
          }}
        >
          <LogOut size={14} />
          {!collapsed && <span>Sign Out{getCurrentUser()?.email ? ` (${getCurrentUser().email.split('@')[0]})` : ''}</span>}
        </button>
      </div>
    </aside>
  );
}
