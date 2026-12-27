import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import { LayoutDashboard, Users, Bell, FileText, Menu, Sun, Moon, Search, ArrowLeft, Mail, RefreshCw, WifiOff, Lock } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import Sidebar from './components/Sidebar';
import SyncBanner from './components/SyncBanner';
const GlobalSearch = lazy(() => import('./components/GlobalSearch'));
const Customer360 = lazy(() => import('./components/Customer360'));
import PwaInstallPrompt from './components/PwaInstallPrompt';
import ErrorBoundary from './components/ErrorBoundary';
import ConfirmDialogHost from './components/ConfirmDialogHost';
import { appConfirm } from './utils/dialogBus';
import { activatePendingSwUpdate, vibrateTap, setThemeColorMeta } from './utils/pwaInstall';
import LoginPage from './pages/LoginPage';
import TwoFactorGate from './components/TwoFactorGate';
import { clearMfaTabSession, clearMfaTrustedPass, getLocalSecurityPrefs } from './services/mfaService';
import { getLocalSession, clearLocalSession, touchLocalSession } from './utils/localAuth';
import { isFirebaseConfigured, onAuthStateChanged, initFirebaseIfConfigured, signOutUser } from './firebase';
import { purgeAllSensitiveBrowserCaches } from './utils/security';
import { DATA_CONFIG, getLocalYmd } from './utils/dataConfig';
import { consumeIgnoredPop } from './hooks/useModalBackHistory';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Leads = lazy(() => import('./pages/Leads'));
const FollowUps = lazy(() => import('./pages/FollowUps'));
const Invoices = lazy(() => import('./pages/Invoices'));
const Settings = lazy(() => import('./pages/Settings'));

const Catalog = lazy(() => import('./pages/Catalog'));
const ProductDemand = lazy(() => import('./pages/ProductDemand'));
const SalesHistory = lazy(() => import('./pages/SalesHistory'));
const BulkTools = lazy(() => import('./pages/BulkTools'));
const Templates = lazy(() => import('./pages/Templates'));
const Insights = lazy(() => import('./pages/Insights'));
const SecurityPage = lazy(() => import('./pages/SecurityPage'));
const Commissions = lazy(() => import('./pages/Commissions'));

import { AppUIContext } from './context/AppUIContext';

const PAGES = {
  dashboard: Dashboard,
  leads: Leads,
  followups: FollowUps,
  catalog: Catalog,
  products: ProductDemand,
  sales: SalesHistory,
  invoices: Invoices,
  commissions: Commissions,
  bulk: BulkTools,
  templates: Templates,
  segments: Insights,
  security: SecurityPage,
  settings: Settings,
};

const SECTION_TITLES = {
  dashboard: 'Overview',
  leads: 'Leads Tracker',
  followups: 'Daily Tasks',
  catalog: 'Product Catalog',
  products: 'Product Demand',
  sales: 'Sales History',
  invoices: 'Invoices & Billing',
  commissions: 'Sales Team & Commissions',
  bulk: 'Bulk Sync Tools',
  templates: 'Message Templates',
  segments: 'Customer Insights',
  security: 'Security & 2FA',
  settings: 'Settings',
};

const MOBILE_NAV = [
  { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads', icon: Users },
  { id: 'followups', label: 'Tasks', icon: Bell },
  { id: 'invoices', label: 'Invoices', icon: FileText },
  { id: 'settings', label: 'More', icon: Menu },
];

function AuthenticatedShell({ theme, onThemeToggle, onSignOut, onLock }) {
  const { currentSection, setCurrentSection, leads, gsUrl, gmailSyncing, lastGmailSync, syncGmailLeadsNow, showBanner, pendingSyncCount } = useApp();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [customer360, setCustomer360] = useState(null);
  const [pendingLeadId, setPendingLeadId] = useState(null);
  const [pendingInvoiceNo, setPendingInvoiceNo] = useState(null);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [pullOffset, setPullOffset] = useState(0);
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const mainRef = useRef(null);
  const pullStartYRef = useRef(null);
  const drawerTouchStartXRef = useRef(null);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Keep track of active overlays for system back button
  const drawerOpenRef = useRef(drawerOpen);
  const searchOpenRef = useRef(searchOpen);
  const customer360Ref = useRef(customer360);
  const currentSectionRef = useRef(currentSection);

  useEffect(() => { drawerOpenRef.current = drawerOpen; }, [drawerOpen]);
  useEffect(() => { searchOpenRef.current = searchOpen; }, [searchOpen]);
  useEffect(() => { customer360Ref.current = customer360; }, [customer360]);
  useEffect(() => { currentSectionRef.current = currentSection; }, [currentSection]);

  // ── Browser / System Navigation Integration (Hardware Back Button & Swipe Gesture) ──
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const secParam = params.get('section');
    if (secParam && PAGES[secParam]) {
      setCurrentSection(secParam);
      window.history.replaceState({ section: secParam, isRoot: true }, '');
    } else if (!window.history.state) {
      window.history.replaceState({ section: 'dashboard', isRoot: true }, '');
    }

    const handlePopState = (e) => {
      if (consumeIgnoredPop()) return;
      if (customer360Ref.current) {
        setCustomer360(null);
        return;
      }
      if (searchOpenRef.current) {
        setSearchOpen(false);
        return;
      }
      if (drawerOpenRef.current) {
        setDrawerOpen(false);
        return;
      }

      const handled = window.dispatchEvent(new CustomEvent('app:system-back', { cancelable: true }));
      if (!handled) return;

      if (e.state && e.state.section) {
        setCurrentSection(e.state.section);
      } else if (currentSectionRef.current !== 'dashboard') {
        setCurrentSection('dashboard');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [setCurrentSection]);

  const navigateToSection = useCallback((sec) => {
    setPendingLeadId(null);
    setPendingInvoiceNo(null);
    if (sec === currentSectionRef.current) return;
    window.history.pushState({ section: sec }, '');
    setCurrentSection(sec);
    setDrawerOpen(false);
  }, [setCurrentSection]);

  const openLead = useCallback((leadId) => {
    if (!leadId) return;
    if (currentSectionRef.current !== 'leads') {
      window.history.pushState({ section: 'leads' }, '');
      setCurrentSection('leads');
    }
    setPendingInvoiceNo(null);
    setPendingLeadId(leadId);
    setDrawerOpen(false);
  }, [setCurrentSection]);

  const openInvoice = useCallback((invoiceNumber) => {
    if (!invoiceNumber) return;
    if (currentSectionRef.current !== 'invoices') {
      window.history.pushState({ section: 'invoices' }, '');
      setCurrentSection('invoices');
    }
    setPendingLeadId(null);
    setPendingInvoiceNo(invoiceNumber);
    setDrawerOpen(false);
  }, [setCurrentSection]);

  const clearPendingLeadId = useCallback(() => setPendingLeadId(null), []);
  const clearPendingInvoiceNo = useCallback(() => setPendingInvoiceNo(null), []);

  const handleSystemBack = () => {
    if (customer360) {
      openCustomer360WithHistory(null);
    } else if (searchOpen) {
      openSearchWithHistory(false);
    } else if (drawerOpen) {
      openDrawerWithHistory(false);
    } else if (currentSection !== 'dashboard') {
      window.history.back();
    }
  };

  const openSearchWithHistory = useCallback((open) => {
    if (open) {
      window.history.pushState({ overlay: 'search', section: currentSectionRef.current }, '');
      setSearchOpen(true);
    } else {
      setSearchOpen(false);
      if (window.history.state?.overlay === 'search') window.history.back();
    }
  }, []);

  const openCustomer360WithHistory = (cust) => {
    if (cust) {
      if (window.history.state?.overlay === 'customer360') {
        window.history.replaceState({ overlay: 'customer360', section: currentSection }, '');
      } else {
        window.history.pushState({ overlay: 'customer360', section: currentSection }, '');
      }
      setCustomer360(cust);
    } else {
      setCustomer360(null);
      if (window.history.state?.overlay === 'customer360') window.history.back();
    }
  };

  const openDrawerWithHistory = (open) => {
    if (open) {
      window.history.pushState({ overlay: 'drawer', section: currentSection }, '');
      setDrawerOpen(true);
    } else {
      setDrawerOpen(false);
      if (window.history.state?.overlay === 'drawer') window.history.back();
    }
  };

  const Page = PAGES[currentSection] || Dashboard;

  useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        openSearchWithHistory(!searchOpen);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [searchOpen, openSearchWithHistory]);

  const today = getLocalYmd();
  const overdueCount = leads.filter(l =>
    l.followUpDate && l.followUpDate <= today &&
    !DATA_CONFIG.getDeadStatusLabels().includes(l.status)
  ).length;

  const handleMobileNav = (id) => {
    vibrateTap(8);
    if (id === 'settings') {
      openDrawerWithHistory(true);
    } else {
      navigateToSection(id);
    }
  };

  const handleMainTouchStart = (e) => {
    if (e.touches.length !== 1) return;
    const scroller = mainRef.current;
    if (!scroller || scroller.scrollTop > 0 || isPullRefreshing) {
      pullStartYRef.current = null;
      return;
    }
    const target = e.target;
    if (target?.closest?.('.modal-overlay, input, select, textarea, .table-wrapper')) {
      pullStartYRef.current = null;
      return;
    }
    // Check nested scrollable containers (such as .page-section) so pull-to-refresh never triggers mid-scroll
    let node = target;
    while (node && node !== scroller) {
      if (node.scrollTop > 0) {
        pullStartYRef.current = null;
        return;
      }
      node = node.parentElement;
    }
    pullStartYRef.current = e.touches[0].clientY;
  };

  const handleMainTouchMove = (e) => {
    if (pullStartYRef.current === null) return;
    const delta = e.touches[0].clientY - pullStartYRef.current;
    if (delta > 12 && mainRef.current?.scrollTop <= 0) {
      setPullOffset(Math.min(72, (delta - 12) * 0.45));
    } else if (delta <= 0) {
      setPullOffset(0);
    }
  };

  const handleMainTouchEnd = async () => {
    if (pullStartYRef.current === null) return;
    pullStartYRef.current = null;
    if (pullOffset >= 52 && !isPullRefreshing) {
      setIsPullRefreshing(true);
      setPullOffset(48);
      vibrateTap(12);
      try {
        if (gsUrl) {
          await syncGmailLeadsNow({ silent: false, force: true });
        } else {
          showBanner('✓ Live Firebase sync active', 'info');
        }
      } finally {
        setIsPullRefreshing(false);
        setPullOffset(0);
      }
    } else {
      setPullOffset(0);
    }
  };

  useEffect(() => {
    const onSwUpdate = (e) => {
      showBanner('🔄 App update ready — tap Reload to get the latest version.', 'info', {
        actionLabel: 'Reload App',
        onAction: () => activatePendingSwUpdate(e?.detail),
        sticky: true,
      });
    };
    window.addEventListener('app:sw-update', onSwUpdate);
    return () => window.removeEventListener('app:sw-update', onSwUpdate);
  }, [showBanner]);

  // Handle Web Share Target payloads (?share_text=... / ?share_title=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shared = (params.get('share_text') || params.get('share_title') || params.get('share_url') || '').trim();
    if (!shared) return;
    try {
      navigator.clipboard?.writeText(shared);
    } catch { /* ignore */ }
    showBanner(`📲 Shared text copied: "${shared.slice(0, 60)}${shared.length > 60 ? '…' : ''}"`, 'info');
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [showBanner]);

  const confirmAndSignOut = async () => {
    const ok = await appConfirm({
      title: 'Sign Out',
      message: 'Sign out of IndiaMART CRM? This will clear your trusted device pass and require re-verification on next login.',
      confirmLabel: 'Sign Out',
      tone: 'danger',
    });
    if (ok) onSignOut();
  };

  const isHome = currentSection === 'dashboard';

  return (
    <AppUIContext.Provider value={{
      openCustomer360: openCustomer360WithHistory,
      openLead,
      openInvoice,
      navigateToSection,
      pendingLeadId,
      clearPendingLeadId,
      pendingInvoiceNo,
      clearPendingInvoiceNo,
    }}>
    <div
      style={{ display: 'flex', flex: 1, width: '100%', minWidth: 0, height: '100dvh', overflow: 'hidden', position: 'relative' }}
      onTouchStart={(e) => {
        if (drawerOpen && e.touches.length === 1) {
          drawerTouchStartXRef.current = e.touches[0].clientX;
        }
      }}
      onTouchEnd={(e) => {
        if (drawerOpen && drawerTouchStartXRef.current !== null && e.changedTouches.length === 1) {
          const dx = e.changedTouches[0].clientX - drawerTouchStartXRef.current;
          if (dx < -60) openDrawerWithHistory(false);
        }
        drawerTouchStartXRef.current = null;
      }}
    >
      <Sidebar
        mobileOpen={drawerOpen}
        onMobileClose={() => openDrawerWithHistory(false)}
        theme={theme}
        onThemeToggle={onThemeToggle}
        onSignOut={confirmAndSignOut}
        onLock={onLock}
      />

      {drawerOpen && (
        <div className="sidebar-overlay" onClick={() => openDrawerWithHistory(false)} />
      )}

      <main
        ref={mainRef}
        onTouchStart={handleMainTouchStart}
        onTouchMove={handleMainTouchMove}
        onTouchEnd={handleMainTouchEnd}
        style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', minWidth: 0, height: '100dvh' }}
      >
        {/* Mobile Top App Bar with Native Back & Section Title */}
        <header className="mobile-top-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            {!isHome ? (
              <button
                className="btn-icon"
                onClick={handleSystemBack}
                title="Go Back"
                style={{ background: 'var(--bg-input)', border: '1px solid var(--glass-border)', borderRadius: '50%', width: 34, height: 34 }}
              >
                <ArrowLeft size={18} style={{ color: 'var(--primary)' }} />
              </button>
            ) : (
              <button className="btn-icon" onClick={() => openDrawerWithHistory(true)} title="Open Navigation Menu">
                <Menu size={22} />
              </button>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, overflow: 'hidden' }}>
              {isHome ? (
                <>
                  <div style={{
                    width: 26, height: 26, borderRadius: '7px',
                    background: 'linear-gradient(135deg, #00d09c, #059669)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '0.72rem', fontWeight: 800, color: '#fff',
                    boxShadow: '0 2px 8px rgba(16,185,129,0.4)',
                    flexShrink: 0
                  }}>IM</div>
                  <span style={{ fontWeight: 800, fontSize: '0.9rem', letterSpacing: '-0.02em', color: 'var(--text-main)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>IndiaMART CRM</span>
                </>
              ) : (
                <div style={{ fontWeight: 800, fontSize: '1.02rem', color: 'var(--text-main)', letterSpacing: '-0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {SECTION_TITLES[currentSection] || 'IndiaMART CRM'}
                </div>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
            <button
              className="btn-icon"
              onClick={() => {
                if (!gsUrl) {
                  navigateToSection('settings');
                  showBanner('⚠️ Paste your Google Apps Script URL in Settings once — it saves to Firebase automatically.', 'info');
                  return;
                }
                syncGmailLeadsNow({ silent: false, force: true });
              }}
              disabled={gmailSyncing}
              title={gsUrl
                ? `Sync Gmail Leads Now${lastGmailSync?.timestamp ? ' (Last: ' + new Date(lastGmailSync.timestamp).toLocaleTimeString() + ')' : ''}`
                : 'Setup Gmail Auto-Sync in Settings'}
              style={{
                position: 'relative',
                color: gsUrl ? '#10b981' : 'var(--text-dim)',
                background: gsUrl ? 'rgba(16,185,129,0.1)' : 'transparent',
                borderRadius: '0.5rem',
              }}
            >
              {gmailSyncing ? <RefreshCw size={17} className="spin" /> : <Mail size={18} />}
              {gsUrl && !gmailSyncing && (
                <span style={{
                  position: 'absolute', top: 4, right: 4,
                  width: 6, height: 6, borderRadius: '50%',
                  background: lastGmailSync?.error ? '#ef4444' : '#10b981',
                  boxShadow: '0 0 6px rgba(16,185,129,0.7)',
                }} />
              )}
            </button>
            <button className="btn-icon" onClick={() => openSearchWithHistory(true)} title="Search (⌘K)">
              <Search size={18} />
            </button>
            <button className="btn-icon" onClick={onThemeToggle} title="Toggle Dark/Light Mode">
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={19} />}
            </button>
            {onLock && (
              <button className="btn-icon" onClick={onLock} title="Lock App (Fingerprint / PIN)" style={{ color: '#10b981' }}>
                <Lock size={17} />
              </button>
            )}
          </div>
        </header>

        {!isOnline && (
          <div className="offline-pill" role="status">
            <WifiOff size={13} /> Offline Mode — invoices &amp; leads saved locally{pendingSyncCount > 0 ? ` (${pendingSyncCount} queued for Firebase sync)` : ''}
          </div>
        )}
        {isOnline && pendingSyncCount > 0 && (
          <div className="offline-pill" role="status" style={{ background: 'rgba(16,185,129,0.14)', borderColor: 'rgba(16,185,129,0.35)', color: '#10b981' }}>
            <RefreshCw size={13} className="spin" /> Syncing {pendingSyncCount} queued change{pendingSyncCount !== 1 ? 's' : ''} to Firebase...
          </div>
        )}

        {(pullOffset > 6 || isPullRefreshing) && (
          <div
            className="pull-refresh-indicator"
            style={{ height: `${pullOffset}px`, opacity: Math.min(1, pullOffset / 44) }}
          >
            <RefreshCw size={16} className={isPullRefreshing ? 'spin' : ''} style={{ color: 'var(--primary)', transform: isPullRefreshing ? undefined : `rotate(${pullOffset * 4}deg)` }} />
            <span>{isPullRefreshing ? 'Syncing...' : pullOffset >= 52 ? 'Release to sync' : 'Pull to sync'}</span>
          </div>
        )}

        <SyncBanner />
        <ErrorBoundary key={currentSection}>
          <Suspense fallback={
            <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.85rem' }}>
              Loading section...
            </div>
          }>
            <Page />
          </Suspense>
        </ErrorBoundary>
      </main>

      <PwaInstallPrompt />

      {/* Mobile bottom navigation dock */}
      <nav className="mobile-nav">
        {MOBILE_NAV.map(({ id, label, icon: Icon }) => {
          const drawerSections = ['catalog', 'products', 'sales', 'commissions', 'bulk', 'templates', 'segments', 'security', 'settings'];
          const isActive = id === 'settings' ? (drawerOpen || drawerSections.includes(currentSection)) : currentSection === id;
          return (
            <button key={id} className={`mobile-nav-item${isActive ? ' active' : ''}`} onClick={() => handleMobileNav(id)}>
              <Icon size={20} />
              <span>{label}</span>
              {id === 'followups' && overdueCount > 0 && (
                <span style={{ position: 'absolute', top: 5, right: 'calc(50% - 18px)', background: '#ef4444', color: '#fff', fontSize: '0.5rem', fontWeight: 700, padding: '1px 4px', borderRadius: 999, minWidth: 14, textAlign: 'center' }}>{overdueCount}</span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Global search overlay */}
      {searchOpen && (
        <Suspense fallback={null}>
          <GlobalSearch
            onClose={() => openSearchWithHistory(false)}
            onOpenCustomer360={(c) => {
              setSearchOpen(false);
              if (c) {
                if (window.history.state?.overlay === 'search') {
                  window.history.replaceState({ overlay: 'customer360', section: currentSection }, '');
                } else {
                  window.history.pushState({ overlay: 'customer360', section: currentSection }, '');
                }
                setCustomer360(c);
              }
            }}
          />
        </Suspense>
      )}

      {/* Customer 360 modal */}
      {customer360 && (
        <Suspense fallback={null}>
          <Customer360 customer={customer360} onClose={() => openCustomer360WithHistory(null)} />
        </Suspense>
      )}
    </div>
    </AppUIContext.Provider>
  );
}

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('indimart_theme') || 'dark');
  const [authUser, setAuthUser] = useState(() => {
    if (isFirebaseConfigured()) return null;
    const localSession = getLocalSession();
    return localSession || false;
  });
  const [mfaVerified, setMfaVerified] = useState(false);
  const [lockReason, setLockReason] = useState('boot'); // 'boot' | 'idle' | 'manual'
  const [securityPrefs, setSecurityPrefs] = useState(() => getLocalSecurityPrefs());
  const lastActivityAtRef = useRef(0);

  useEffect(() => {
    lastActivityAtRef.current = Date.now();
    const onPrefs = (e) => {
      if (e?.detail) setSecurityPrefs(e.detail);
      else setSecurityPrefs(getLocalSecurityPrefs());
    };
    window.addEventListener('app:security-prefs-updated', onPrefs);
    return () => window.removeEventListener('app:security-prefs-updated', onPrefs);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('indimart_theme', theme);
    setThemeColorMeta(theme);
  }, [theme]);

  const toggleTheme = () => setTheme(t => t === 'dark' ? 'light' : 'dark');

  // Scrub any legacy plaintext caches on initial boot & prevent bfcache exposure (keep offline Firestore DB while signed in)
  useEffect(() => {
    purgeAllSensitiveBrowserCaches({ preserveSessionAuth: true, preserveOfflineDb: true });
    const handlePageShow = (e) => {
      if (e.persisted) {
        window.location.reload();
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  // Auth listener (Firebase Auth is authoritative whenever Firebase is configured)
  useEffect(() => {
    if (!isFirebaseConfigured()) return;
    initFirebaseIfConfigured();
    const unsub = onAuthStateChanged((user) => {
      if (!user) {
        clearMfaTabSession();
        purgeAllSensitiveBrowserCaches({ preserveSessionAuth: true, preserveOfflineDb: false });
        setMfaVerified(false);
        setAuthUser(false);
      } else {
        setAuthUser(user);
      }
    });
    return unsub;
  }, []);

  const handleSignOut = useCallback(async () => {
    clearLocalSession();
    clearMfaTabSession();
    clearMfaTrustedPass();
    setMfaVerified(false);
    setLockReason('boot');
    await signOutUser();
    await purgeAllSensitiveBrowserCaches();
    setAuthUser(false);
  }, []);

  const handleLockNow = useCallback(() => {
    clearMfaTabSession();
    setLockReason('manual');
    setMfaVerified(false);
  }, []);

  // Configurable inactivity auto-lock (triggers quick Fingerprint/PIN lock when configured,
  // or signs out if idleLockMinutes > 0 without quick-unlock; 0 = stay unlocked).
  useEffect(() => {
    if (!authUser || !mfaVerified) return;
    const idleMins = securityPrefs.idleLockMinutes;
    if (!idleMins || idleMins <= 0) return;

    const idleMs = idleMins * 60 * 1000;
    lastActivityAtRef.current = Date.now();

    const triggerIdleLock = () => {
      if (securityPrefs.hasQuickUnlock) {
        clearMfaTabSession();
        setLockReason('idle');
        setMfaVerified(false);
      } else {
        handleSignOut();
      }
    };

    let idleTimer = setTimeout(triggerIdleLock, idleMs);

    const resetIdleTimer = () => {
      lastActivityAtRef.current = Date.now();
      clearTimeout(idleTimer);
      if (!isFirebaseConfigured()) touchLocalSession();
      idleTimer = setTimeout(triggerIdleLock, idleMs);
    };

    const handleVisibilityCheck = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastActivityAtRef.current >= idleMs) {
          triggerIdleLock();
        } else {
          resetIdleTimer();
        }
      }
    };

    const events = ['mousemove', 'keydown', 'pointerdown', 'touchstart', 'scroll'];
    events.forEach(evt => window.addEventListener(evt, resetIdleTimer, { passive: true }));
    document.addEventListener('visibilitychange', handleVisibilityCheck);
    return () => {
      clearTimeout(idleTimer);
      events.forEach(evt => window.removeEventListener(evt, resetIdleTimer));
      document.removeEventListener('visibilitychange', handleVisibilityCheck);
    };
  }, [authUser, mfaVerified, securityPrefs.idleLockMinutes, securityPrefs.hasQuickUnlock, handleSignOut]);

  if (authUser === null) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)' }}>
        <div style={{ textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.85rem' }}>
          <div style={{ width: 36, height: 36, border: '3px solid var(--glass-border)', borderTop: '3px solid var(--primary)', borderRadius: '50%', animation: 'spin 0.8s linear infinite', margin: '0 auto 1rem' }} />
          Verifying session...
        </div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <LoginPage
        onLogin={(user) => {
          if (!user) return;
          setMfaVerified(false);
          setAuthUser(user);
        }}
      />
    );
  }

  if (!mfaVerified) {
    return (
      <TwoFactorGate
        authUser={authUser}
        lockReason={lockReason}
        onVerified={() => {
          lastActivityAtRef.current = Date.now();
          setSecurityPrefs(getLocalSecurityPrefs());
          setLockReason('boot');
          setMfaVerified(true);
        }}
        onSignOut={handleSignOut}
      />
    );
  }

  // AppProvider is ONLY mounted after password + Biometric / 2FA / New Device OTP verification succeed.
  return (
    <AppProvider authUser={authUser}>
      <AuthenticatedShell
        theme={theme}
        onThemeToggle={toggleTheme}
        onSignOut={handleSignOut}
        onLock={securityPrefs.hasQuickUnlock ? handleLockNow : null}
      />
      <ConfirmDialogHost />
    </AppProvider>
  );
}
