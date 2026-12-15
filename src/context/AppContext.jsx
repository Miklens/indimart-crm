/* eslint-disable react-hooks/set-state-in-effect, react-refresh/only-export-components */
import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { generateInvoiceNumber, DATA_CONFIG, normalizeContact, isValidContactPhone, getLeadForInvoice, getLocalYmd, normalizeDeliveryStatus, getEffectiveLeadDeliveryStatus } from '../utils/dataConfig';
import { findDuplicateLeadInList, mergeLeadEnrichment, normalizeProductKey, isGenericBuyerName } from '../utils/deduplication';
import {
  getCustomerProfileId,
  buildProductPriceEntriesFromInvoice,
  mergeProductPrices,
  removeProductPriceFromList,
  normalizeProductPriceEntry,
  syncLeadProductsFromInvoice,
  compareInvoicesChronological,
} from '../utils/customerPricing';
import { isFirebaseConfigured, initFirebaseIfConfigured, getFirebaseConfig, getCurrentUser } from '../firebase';
import {
  fsSetLead, fsUpdateLead, fsBatchUpdateLeads, fsDeleteLead, fsListenLeads, fsCreateLeadSafe,
  fsSetCustomer, fsDeleteCustomer, fsListenCustomers,
  fsSetCustomerNote, fsDeleteCustomerNote, fsListenCustomerNotes,
  fsSetInvoice, fsBatchSetInvoices, fsDeleteInvoice, fsListenInvoices,
  fsSetProduct, fsDeleteProduct, fsListenProducts,
  fsSetTemplate, fsDeleteTemplate, fsListenTemplates,
  fsSetSettings, fsListenSettings, fsGetMaxInvoiceNumber,
  fsSetMeta, fsListenMeta, fsMigrateAll, fsWaitForPendingWrites,
} from '../services/firestoreService';
import { scheduleGsBackup, flushGsBackupNow, gsTestConnection, gsSyncAll, gsSyncFirebaseConfig, gsTriggerGmailSync } from '../services/gsBackupService';
import { isValidAppsScriptUrl, sanitizeJsonObject, purgeAllSensitiveBrowserCaches } from '../utils/security';

const AppContext = createContext(null);

const DEFAULT_SALES_TEAM = [
  { id: 'rep_1', name: 'Sales Person 1', commissionPct: 0, color: '#10b981', active: true },
  { id: 'rep_2', name: 'Sales Person 2', commissionPct: 0, color: '#38bdf8', active: true },
];

const DEFAULT_SETTINGS = {
  name: '', gst: '', companyGst: '', vat: '', cst: '', pan: '',
  state: '', address: '', email: '', mobile: '',
  bankName: '', accNo: '', branch: '', ifsc: '', upiId: '', upiMode: 'personal', paymentQr: '', logo: '',
  invoicePrefix: '', invoiceFormat: 'standard', seal: '',
  invoiceFinYear: 'auto', invoiceStartNumber: '',
  salesTeam: DEFAULT_SALES_TEAM,
  commissionEnabled: true,
  commissionBasis: 'collected',
  defaultSalesPerson: '',
};

export function sanitizeInvoiceNumbers(history) {
  const fix = str => {
    if (!str) return str;
    const customMatches = [...str.matchAll(/([A-Z]+\/\d{2}-\d{2}\/I?N?\d+)/gi)];
    if (customMatches.length > 1) {
      const prefix = customMatches[0][1].match(/^([A-Z]+\/\d{2}-\d{2}\/)/i)?.[1] || '';
      const lastSeg = customMatches[customMatches.length - 1][1];
      const lastNum = lastSeg.match(/(\d+)$/)?.[1] || '';
      return prefix + 'IN' + lastNum;
    }
    const stdMatches = [...str.matchAll(/IN(\d+)/gi)];
    if (stdMatches.length > 1) return 'IN' + stdMatches[stdMatches.length - 1][1];
    return str;
  };

  return history.map(inv => {
    // Fix duplicate invoice number strings
    const fixedNum = fix(inv.invoiceNumber);

    // Parse items if stored as JSON string (from GS migration)
    const parseItems = (raw) => {
      if (!raw) return [];
      if (Array.isArray(raw)) return raw;
      try { return JSON.parse(raw); } catch { return []; }
    };

    // Parse versions if stored as JSON string
    const parseVersions = (raw) => {
      if (!raw) return [];
      if (Array.isArray(raw)) return raw;
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };

    const rawVersions = parseVersions(inv.versions);

    // Normalize flat GS-migrated invoice into versioned shape
    // A properly shaped invoice has a `versions` array; flat ones don't
    let normalized;
    if (!Array.isArray(rawVersions) || rawVersions.length === 0) {
      const versionEntry = {
        invoiceNumber: fixedNum,
        invoiceDate: inv.invoiceDate || inv.date || '',
        items: parseItems(inv.items),
        totalAmount: parseFloat(inv.totalAmount) || 0,
        otherCharges: parseFloat(inv.otherCharges) || 0,
        roundOff: parseFloat(inv.roundOff) || 0,
        receivedAmount: parseFloat(inv.receivedAmount) || 0,
        paymentStatus: inv.paymentStatus || 'Pending',
        status: inv.status || 'Pending',
        version: 1,
        createdAt: inv.createdAt || new Date().toISOString(),
        id: inv.id || inv.invoiceNumber,
        consigneeName: inv.consigneeName || inv.customerName || '',
        consigneeAddr: inv.consigneeAddr || (inv.customerCity ? `${inv.customerCity}${inv.customerState ? ', ' + inv.customerState : ''}` : ''),
        consigneeState: inv.consigneeState || inv.customerState || '',
        consigneeMob: inv.consigneeMob || inv.customerContact || '',
        consigneeGst: inv.consigneeGst || inv.customerGst || '-',
      };
      normalized = {
        ...inv,
        invoiceNumber: fixedNum,
        customerName: inv.customerName || '',
        customerContact: normalizeContact(inv.customerContact || inv.contact || ''),
        customerGst: inv.customerGst || inv.gst || '',
        customerCity: inv.customerCity || inv.city || '',
        customerState: inv.customerState || inv.state || '',
        leadId: inv.leadId || '',
        latestVersion: 1,
        consigneeName: inv.consigneeName || inv.customerName || '',
        consigneeAddr: inv.consigneeAddr || (inv.customerCity ? `${inv.customerCity}${inv.customerState ? ', ' + inv.customerState : ''}` : ''),
        consigneeState: inv.consigneeState || inv.customerState || '',
        consigneeMob: inv.consigneeMob || inv.customerContact || '',
        consigneeGst: inv.consigneeGst || inv.customerGst || '-',
        items: versionEntry.items,
        totalAmount: versionEntry.totalAmount,
        otherCharges: versionEntry.otherCharges,
        roundOff: versionEntry.roundOff,
        receivedAmount: versionEntry.receivedAmount,
        paymentStatus: versionEntry.paymentStatus,
        status: versionEntry.status,
        deliveryStatus: inv.deliveryStatus || 'Converted',
        createdAt: inv.createdAt || versionEntry.createdAt || new Date().toISOString(),
        updatedAt: inv.updatedAt || new Date().toISOString(),
        versions: [versionEntry],
      };
    } else {
      const fixedVersions = rawVersions.map((v, idx) => {
        const isLast = idx === rawVersions.length - 1;
        // If root inv.leadId was explicitly cleared ("") or updated away from an old stale version leadId,
        // keep versions synced with root instead of letting stale version.leadId resurrect a cross-link.
        const resolvedVerLeadId = (isLast && inv.leadId !== undefined) ? inv.leadId : v.leadId;
        return {
          ...v,
          ...(resolvedVerLeadId !== undefined ? { leadId: resolvedVerLeadId } : {}),
          invoiceNumber: fixedNum,
          version: v.version || idx + 1,
          items: parseItems(v.items),
        };
      });
      const latest = fixedVersions[fixedVersions.length - 1];
      // IMPORTANT: Use ?? (nullish coalescing) instead of || for all fields.
      // The || operator treats empty strings as falsy, so if the user CLEARS a field
      // (sets it to ""), || falls back to the old inv value. ?? only falls back on null/undefined.
      normalized = {
        ...inv,
        invoiceNumber: fixedNum,
        customerName: latest.customerName ?? inv.customerName ?? '',
        customerContact: normalizeContact(latest.customerContact ?? inv.customerContact ?? inv.contact ?? ''),
        customerGst: latest.customerGst ?? inv.customerGst ?? '',
        customerCity: latest.customerCity ?? inv.customerCity ?? '',
        customerState: latest.customerState ?? inv.customerState ?? '',
        leadId: (inv.leadId !== undefined ? inv.leadId : latest.leadId) ?? '',
        consigneeName: latest.consigneeName ?? inv.consigneeName ?? '',
        consigneeAddr: latest.consigneeAddr ?? inv.consigneeAddr ?? '',
        consigneeState: latest.consigneeState ?? inv.consigneeState ?? '',
        consigneeMob: latest.consigneeMob ?? inv.consigneeMob ?? '',
        consigneeGst: latest.consigneeGst ?? inv.consigneeGst ?? '',
        companyName: latest.companyName ?? inv.companyName ?? '',
        companyAddress: latest.companyAddress ?? inv.companyAddress ?? '',
        companyGst: latest.companyGst ?? inv.companyGst ?? '',
        companyMobile: latest.companyMobile ?? inv.companyMobile ?? '',
        companyEmail: latest.companyEmail ?? inv.companyEmail ?? '',
        companyBankName: latest.companyBankName ?? inv.companyBankName ?? '',
        companyAccNo: latest.companyAccNo ?? inv.companyAccNo ?? '',
        companyBranch: latest.companyBranch ?? inv.companyBranch ?? '',
        companyIfsc: latest.companyIfsc ?? inv.companyIfsc ?? '',
        companyVat: latest.companyVat ?? inv.companyVat ?? '',
        companyCst: latest.companyCst ?? inv.companyCst ?? '',
        companyPan: latest.companyPan ?? inv.companyPan ?? '',
        deliveryNote: latest.deliveryNote ?? inv.deliveryNote ?? '',
        paymentTerms: latest.paymentTerms ?? inv.paymentTerms ?? '',
        supplierRef: latest.supplierRef ?? inv.supplierRef ?? '',
        otherRef: latest.otherRef ?? inv.otherRef ?? '',
        buyerOrderNo: latest.buyerOrderNo ?? inv.buyerOrderNo ?? '',
        buyerOrderDate: latest.buyerOrderDate ?? inv.buyerOrderDate ?? '',
        despatchedThrough: latest.despatchedThrough ?? inv.despatchedThrough ?? '',
        destination: latest.destination ?? inv.destination ?? '',
        termsOfDelivery: latest.termsOfDelivery ?? inv.termsOfDelivery ?? '',
        invoiceDate: latest.invoiceDate ?? inv.invoiceDate ?? '',
        items: latest.items || [],
        totalAmount: parseFloat(latest.totalAmount) || 0,
        otherCharges: parseFloat(latest.otherCharges) || 0,
        roundOff: parseFloat(latest.roundOff) || 0,
        receivedAmount: parseFloat(latest.receivedAmount) || 0,
        paymentStatus: latest.paymentStatus || 'Pending',
        status: latest.status || 'Pending',
        salesPerson: latest.salesPerson ?? inv.salesPerson ?? '',
        deliveryStatus: latest.deliveryStatus ?? inv.deliveryStatus ?? 'Converted',
        versions: fixedVersions,
        latestVersion: fixedVersions.length,
        createdAt: inv.createdAt ?? latest.createdAt ?? '',
        updatedAt: inv.updatedAt ?? latest.createdAt ?? '',
      };
    }
    return normalized;
  });
}

export function AppProvider({ children, authUser }) {
  const fbEnabled = isFirebaseConfigured();

  // ── State — strictly in-memory only (zero plaintext browser cache) ────────
  const [leads, setLeads] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [customerNotes, setCustomerNotes] = useState([]);
  const [products, setProducts] = useState([]);
  const [invoiceHistory, setInvoiceHistory] = useState([]);
  const [companySettings, setCompanySettings] = useState(DEFAULT_SETTINGS);
  const [messageTemplates, setMessageTemplates] = useState([]);

  // ── Firebase + GS state (in-memory only) ──────────────────────────────────
  const [gsUrl, setGsUrl] = useState('');
  const [gsApiSecret, setGsApiSecret] = useState('');
  // Firebase is always the source of truth; Google Sheets auto-backups on every change by default
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(true);
  const [lastGsBackup, setLastGsBackup] = useState({ status: 'idle', timestamp: null, error: '' });
  const [invoicesLoaded, setInvoicesLoaded] = useState(!fbEnabled);
  const [leadsLoaded, setLeadsLoaded] = useState(!fbEnabled);
  const [customersLoaded, setCustomersLoaded] = useState(!fbEnabled);
  const [customerNotesLoaded, setCustomerNotesLoaded] = useState(!fbEnabled);
  const [catalogLoaded, setCatalogLoaded] = useState(!fbEnabled);
  const [syncStatus, setSyncStatus] = useState({ status: fbEnabled ? 'syncing' : 'idle', text: fbEnabled ? 'Connecting...' : 'No Firebase' });
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const pendingLeadsWritesRef = useRef(0);
  const pendingInvoicesWritesRef = useRef(0);
  const wasOfflineWithQueueRef = useRef(false);
  const [syncBanner, setSyncBanner] = useState(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [lastGmailSync, setLastGmailSync] = useState(null);
  const [currentSection, setCurrentSection] = useState(() => {
    try {
      const sec = new URLSearchParams(window.location.search).get('section');
      const allowed = ['dashboard', 'leads', 'followups', 'catalog', 'products', 'sales', 'invoices', 'commissions', 'bulk', 'templates', 'segments', 'security', 'settings'];
      return allowed.includes(sec) ? sec : 'dashboard';
    } catch {
      return 'dashboard';
    }
  });
  const unsubLeadsRef = useRef(null);
  const unsubCustomersRef = useRef(null);
  const unsubCustomerNotesRef = useRef(null);
  const unsubInvoicesRef = useRef(null);
  const unsubMetaRef = useRef(null);
  const unsubProductsRef = useRef(null);
  const unsubTemplatesRef = useRef(null);
  const unsubSettingsRef = useRef(null);
  const metaLastInvoiceNumRef = useRef(0);
  const gmailSyncInFlightRef = useRef(false);
  const gmailSyncPromiseRef = useRef(null);
  const lastGmailAttemptRef = useRef((() => {
    try { return Number(sessionStorage.getItem('indimart_last_gmail_sync_ts')) || 0; } catch { return 0; }
  })());
  const bannerTimerRef = useRef(null);
  const gsUrlRef = useRef(gsUrl);
  const gsApiSecretRef = useRef(gsApiSecret);
  const autoSyncRef = useRef(autoSyncEnabled);
  const sellerMobileRef = useRef(companySettings.mobile || '');
  const leadsRef = useRef(leads);
  const customersRef = useRef(customers);
  const customerNotesRef = useRef(customerNotes);
  const invoiceHistoryRef = useRef(invoiceHistory);
  const productsRef = useRef(products);
  const messageTemplatesRef = useRef(messageTemplates);
  const lastFbSyncedSigRef = useRef('');
  const [dataRevision, setDataRevision] = useState(0);
  const mirroredRevisionRef = useRef(0);
  const prevGsUrlForBackupRef = useRef('');
  const createLeadQueueRef = useRef(Promise.resolve());
  useEffect(() => {
    gsUrlRef.current = gsUrl;
    gsApiSecretRef.current = gsApiSecret;
    autoSyncRef.current = autoSyncEnabled;
    sellerMobileRef.current = companySettings.mobile || '';
  }, [gsUrl, gsApiSecret, autoSyncEnabled, companySettings.mobile]);
  useEffect(() => { leadsRef.current = leads; }, [leads]);
  useEffect(() => { customersRef.current = customers; }, [customers]);
  useEffect(() => { customerNotesRef.current = customerNotes; }, [customerNotes]);
  useEffect(() => { invoiceHistoryRef.current = invoiceHistory; }, [invoiceHistory]);
  useEffect(() => { productsRef.current = products; }, [products]);
  useEffect(() => { messageTemplatesRef.current = messageTemplates; }, [messageTemplates]);
  // Ref-based ID counter: always tracks the highest IM-number seen across Firestore pushes,
  // preventing collisions when leads arrive via listener while addLead() is also called.
  const nextLeadNumRef = useRef(1);

  // ── Helpers (lightweight revision bump for throttled GS backup — zero disk/cache persistence) ──
  const persist = useCallback(() => {
    setDataRevision(r => r + 1);
  }, []);

  const showBanner = useCallback((msg, type = 'info', options = {}) => {
    setSyncBanner({
      msg,
      type,
      actionLabel: options?.actionLabel || null,
      onAction: typeof options?.onAction === 'function' ? options.onAction : null,
    });
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    if (options?.sticky || options?.actionLabel) return;
    const duration = Number(options?.duration) > 0 ? Number(options.duration) : 5000;
    bannerTimerRef.current = setTimeout(() => setSyncBanner(null), duration);
  }, []);

  const clearBanner = useCallback(() => {
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    setSyncBanner(null);
  }, []);

  const updateSyncStatus = useCallback((status, text) => {
    setSyncStatus({ status, text });
  }, []);

  // ── GS background backup scheduler ───────────────────────────────────────
  const gsBackup = useCallback((overrides = {}) => {
    if (!gsUrl || !isValidAppsScriptUrl(gsUrl)) return;
    const fbCfg = getFirebaseConfig();
    scheduleGsBackup(gsUrl, {
      leads, customers, customerNotes, invoices: invoiceHistory, products,
      settings: companySettings, templates: messageTemplates,
      apiSecret: gsApiSecret,
      firebaseConfig: fbCfg?.projectId ? { projectId: fbCfg.projectId, apiKey: fbCfg.apiKey || '' } : undefined,
      onStatus: (next) => setLastGsBackup(next),
      ...overrides,
    });
  }, [gsUrl, gsApiSecret, leads, customers, customerNotes, invoiceHistory, products, companySettings, messageTemplates]);

  // ── Firebase real-time listeners (strictly gated on authUser) ─────────────
  useEffect(() => {
    if (!fbEnabled || !authUser) {
      setLeads([]);
      setCustomers([]);
      setCustomerNotes([]);
      setProducts([]);
      setInvoiceHistory([]);
      setGsUrl('');
      setGsApiSecret('');
      setLeadsLoaded(false);
      setCustomersLoaded(false);
      setCustomerNotesLoaded(false);
      setInvoicesLoaded(false);
      setCatalogLoaded(false);
      mirroredRevisionRef.current = 0;
      setDataRevision(0);
      return;
    }
    try { initFirebaseIfConfigured(); } catch (e) { console.error('Firebase init:', e); return; }

    const refreshPendingSyncState = () => {
      const totalPending = pendingLeadsWritesRef.current + pendingInvoicesWritesRef.current;
      setPendingSyncCount(totalPending);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        updateSyncStatus('offline', totalPending > 0 ? `Offline (${totalPending} queued)` : 'Offline Mode');
      } else if (totalPending > 0) {
        updateSyncStatus('syncing', `Syncing ${totalPending}...`);
      } else {
        updateSyncStatus('connected', 'Live ✓');
      }
    };

    // Leads listener
    unsubLeadsRef.current = fsListenLeads((fsLeads) => {
      setLeads(fsLeads);
      setLeadsLoaded(true);
      refreshPendingSyncState();
      // Keep the ref-based counter in sync with real-time Firestore leads
      const maxNum = fsLeads.reduce((m, l) => {
        const n = parseInt((l.id || '').replace('IM', ''));
        return (!isNaN(n) && n > m) ? n : m;
      }, 0);
      if (maxNum + 1 > nextLeadNumRef.current) nextLeadNumRef.current = maxNum + 1;
    }, 2000, (meta) => {
      pendingLeadsWritesRef.current = meta?.pendingCount || 0;
      refreshPendingSyncState();
    });

    // Customers listener (per-client latest product pricing & profile)
    unsubCustomersRef.current = fsListenCustomers(
      (fsCustomers) => {
        setCustomers(fsCustomers);
        setCustomersLoaded(true);
      },
      2000,
      () => setCustomersLoaded(true)
    );

    // Customer Notes listener (per-client notepad & discussion logs)
    unsubCustomerNotesRef.current = fsListenCustomerNotes(
      (fsNotes) => {
        setCustomerNotes(fsNotes);
        setCustomerNotesLoaded(true);
      },
      2000,
      (err) => {
        setCustomerNotesLoaded(true);
        if (err?.code === 'permission-denied') {
          showBanner('⚠️ Firestore Rules need update for Customer Notepad (customerNotes). Open Settings → Firebase to copy & publish updated rules.', 'warning', {
            actionLabel: 'Go to Settings',
            onAction: () => setCurrentSection('settings'),
            sticky: true,
          });
        }
      }
    );

    // Invoices listener
    unsubInvoicesRef.current = fsListenInvoices((fsInvoices) => {
      const sanitized = sanitizeInvoiceNumbers(fsInvoices);
      setInvoiceHistory(sanitized);
      setInvoicesLoaded(true);
      refreshPendingSyncState();
    }, 2000, (meta) => {
      pendingInvoicesWritesRef.current = meta?.pendingCount || 0;
      refreshPendingSyncState();
    });

    // Meta listener (keeps Google Apps Script URL, API secret & auto-sync preferences synced via Firebase across all devices)
    unsubMetaRef.current = fsListenMeta((meta) => {
      if (meta && Number.isFinite(Number(meta.lastInvoiceNumber))) {
        metaLastInvoiceNumRef.current = Math.max(metaLastInvoiceNumRef.current, Number(meta.lastInvoiceNumber));
      }
      if (meta && typeof meta.gsUrl === 'string' && isValidAppsScriptUrl(meta.gsUrl)) {
        if (meta.gsUrl !== gsUrlRef.current) {
          setGsUrl(meta.gsUrl);
        }
      }
      if (meta && typeof meta.gsApiSecret === 'string') {
        if (meta.gsApiSecret !== gsApiSecretRef.current) {
          setGsApiSecret(meta.gsApiSecret);
        }
      }
      if (meta && typeof meta.autoSyncEnabled === 'boolean') {
        setAutoSyncEnabled(meta.autoSyncEnabled);
      }
    });

    // Cached real-time listeners for products, templates & settings (avoids eager getDocs reads on every reload/unlock)
    let gotProds = false;
    let gotTmpls = false;
    let gotSett = false;
    const checkCatalogReady = () => {
      if (gotProds && gotTmpls && gotSett) setCatalogLoaded(true);
    };
    unsubProductsRef.current = fsListenProducts(
      (prods) => {
        if (prods?.length) setProducts(prods);
        gotProds = true;
        checkCatalogReady();
      },
      () => { gotProds = true; checkCatalogReady(); }
    );
    unsubTemplatesRef.current = fsListenTemplates(
      (tmpls) => {
        if (tmpls?.length) setMessageTemplates(tmpls);
        gotTmpls = true;
        checkCatalogReady();
      },
      () => { gotTmpls = true; checkCatalogReady(); }
    );
    unsubSettingsRef.current = fsListenSettings(
      (sett) => {
        if (sett) setCompanySettings(s => ({ ...s, ...sett }));
        gotSett = true;
        checkCatalogReady();
      },
      () => { gotSett = true; checkCatalogReady(); }
    );

    return () => {
      unsubLeadsRef.current?.();
      unsubCustomersRef.current?.();
      unsubCustomerNotesRef.current?.();
      unsubInvoicesRef.current?.();
      unsubMetaRef.current?.();
      unsubProductsRef.current?.();
      unsubTemplatesRef.current?.();
      unsubSettingsRef.current?.();
    };
  }, [fbEnabled, authUser]); // eslint-disable-line

  // Retroactive sync of lead statuses based on invoice payment history
  // Business rule: Invoice generated + no payment = Quoted, Payment received = Won
  // If no invoice exists, demote from Won or Quoted status back to early pipeline stage.
  useEffect(() => {
    if (!invoicesLoaded || !leadsLoaded) return;

    // Build a map of leadId -> invoices using validated phone/lead matching (getLeadForInvoice)
    const invoicesByLeadId = {};
    (invoiceHistory || []).forEach(inv => {
      const matchedLead = getLeadForInvoice(inv, leads);
      if (!matchedLead?.id) return;
      if (!invoicesByLeadId[matchedLead.id]) invoicesByLeadId[matchedLead.id] = [];
      invoicesByLeadId[matchedLead.id].push(inv);
    });

    let needsUpdate = false;
    const fsUpdates = [];

    const updatedLeadsList = leads.map(l => {
      const leadInvoices = invoicesByLeadId[l.id] || [];
      
      if (leadInvoices.length === 0) {
        const isWon = DATA_CONFIG.getWonStatusLabels().includes(l.status);
        const isQuoted = DATA_CONFIG.getStatusGroupStatuses('quoted').includes(l.status);
        const hasPayment = l.paymentStatus !== 'Pending' || l.paymentReceivedAmount > 0;
        
        // Guard: never auto-demote leads whose status was manually set by the user
        // (e.g. cash deals without an invoice) or newly auto-synced Gmail leads.
        const isAutoSyncedNewLead = (
          l.source === 'IndiaMART Gmail' &&
          ['New Enquiry', 'Contacted'].includes(l.status)
        );

        if ((isWon || isQuoted || hasPayment) && !isAutoSyncedNewLead && !l.manualStatus) {
          needsUpdate = true;
          let newStatus = l.status;
          
          if (isWon || isQuoted) {
            let fallback = 'Contacted';
            const nonWonQuotedHistory = (l.history || [])
              .slice()
              .reverse()
              .find(h => h.status && 
                !DATA_CONFIG.getWonStatusLabels().includes(h.status) && 
                !DATA_CONFIG.getStatusGroupStatuses('quoted').includes(h.status)
              );
            if (nonWonQuotedHistory) {
              fallback = nonWonQuotedHistory.status;
            }
            newStatus = fallback;
          }
          
          const history = [...(l.history || [])];
          if (newStatus !== l.status) {
            history.push({ 
              status: newStatus, 
              timestamp: Date.now(), 
              note: `Demoted because no linked invoices exist` 
            });
          }
          
          const updatedLead = {
            ...l,
            paymentReceivedAmount: 0,
            paymentStatus: 'Pending',
            status: newStatus,
            history
          };
          fsUpdates.push({ id: l.id, data: {
            status: updatedLead.status,
            paymentReceivedAmount: updatedLead.paymentReceivedAmount,
            paymentStatus: updatedLead.paymentStatus,
            history: updatedLead.history
          }});
          return updatedLead;
        }
        return l;
      }

      // Process leads WITH invoices
      const totalReceived = leadInvoices.reduce((sum, inv) => {
        const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        return sum + (parseFloat(v.receivedAmount) || 0);
      }, 0);
      const totalValue = leadInvoices.reduce((sum, inv) => {
        const v = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        return sum + (parseFloat(v.totalAmount) || 0);
      }, 0);
      const paymentStatus = totalReceived >= totalValue && totalValue > 0 ? 'Paid' : totalReceived > 0 ? 'Partial' : 'Pending';

      const sortedLeadInvs = [...leadInvoices].sort(compareInvoicesChronological);
      const invDeliveryStatuses = sortedLeadInvs.map(inv => {
        const ver = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        return normalizeDeliveryStatus(ver?.deliveryStatus ?? inv?.deliveryStatus);
      });
      const invDelivery = invDeliveryStatuses.includes('Material Dispatched')
        ? 'Material Dispatched'
        : invDeliveryStatuses.includes('Material Reached')
          ? 'Material Reached'
          : 'Pending';

      let newStatus = l.status;
      if (totalReceived > 0) {
        // Payment received -> auto-sync to 'Won' only if it's not already in a Won status category
        if (!DATA_CONFIG.getWonStatusLabels().includes(l.status)) {
          newStatus = 'Won';
        }
      } else {
        // If payment is pending/0, set it to Quoted if it was in early pipeline stages
        if (['New Enquiry', 'Contacted', 'Requirement Discussed'].includes(l.status)) {
          newStatus = 'Quoted';
        }
      }

      // Reconcile delivery status from linked invoices whenever lead has not recorded delivery yet
      let nextDeliveryStatus = l.deliveryStatus;
      let nextDispatchDate = l.dispatchDate;
      let nextReachedDate = l.materialReachedDate;
      const todayYmd = getLocalYmd();
      if (normalizeDeliveryStatus(nextDeliveryStatus) === 'Pending') {
        if (invDelivery !== 'Pending') {
          nextDeliveryStatus = invDelivery;
          if (invDelivery === 'Material Reached') {
            newStatus = 'Material Reached';
            if (!nextDispatchDate) nextDispatchDate = todayYmd;
            if (!nextReachedDate) nextReachedDate = todayYmd;
          } else if (invDelivery === 'Material Dispatched' && newStatus !== 'Material Reached') {
            newStatus = 'Material Dispatched';
            if (!nextDispatchDate) nextDispatchDate = todayYmd;
          }
        } else if (l.status === 'Material Reached' || l.status === 'Material Dispatched') {
          nextDeliveryStatus = l.status;
        }
      }

      const statusDiff = newStatus !== l.status;
      const amountDiff = (Number(l.paymentReceivedAmount) || 0) !== totalReceived;
      const statusPayDiff = l.paymentStatus !== paymentStatus;
      const deliveryDiff = nextDeliveryStatus !== l.deliveryStatus;
      const dispatchDateDiff = nextDispatchDate !== l.dispatchDate;
      const reachedDateDiff = nextReachedDate !== l.materialReachedDate;

      if (statusDiff || amountDiff || statusPayDiff || deliveryDiff || dispatchDateDiff || reachedDateDiff) {
        needsUpdate = true;
        const history = [...(l.history || [])];
        if (statusDiff) {
          history.push({
            status: newStatus,
            timestamp: Date.now(),
            note: (newStatus === 'Material Dispatched' || newStatus === 'Material Reached')
              ? `Delivery status synced from invoice (${newStatus})`
              : `Status auto-synced to ${newStatus} based on invoice payments`,
          });
        }
        const updatedLead = {
          ...l,
          paymentReceivedAmount: totalReceived,
          paymentStatus: paymentStatus,
          status: newStatus,
          ...(nextDeliveryStatus !== undefined ? { deliveryStatus: nextDeliveryStatus } : {}),
          ...(nextDispatchDate !== undefined ? { dispatchDate: nextDispatchDate } : {}),
          ...(nextReachedDate !== undefined ? { materialReachedDate: nextReachedDate } : {}),
          history
        };
        fsUpdates.push({ id: l.id, data: {
          status: updatedLead.status,
          paymentReceivedAmount: updatedLead.paymentReceivedAmount,
          paymentStatus: updatedLead.paymentStatus,
          ...(nextDeliveryStatus !== undefined ? { deliveryStatus: nextDeliveryStatus } : {}),
          ...(nextDispatchDate !== undefined ? { dispatchDate: nextDispatchDate } : {}),
          ...(nextReachedDate !== undefined ? { materialReachedDate: nextReachedDate } : {}),
          history: updatedLead.history
        }});
        return updatedLead;
      }
      return l;
    });

    if (needsUpdate) {
      setLeads(updatedLeadsList);
      persist('indimart_leads', updatedLeadsList);
      if (fbEnabled && fsUpdates.length > 0) {
        fsBatchUpdateLeads(fsUpdates).catch(console.error);
      }
    }
  }, [invoiceHistory, leads, fbEnabled, persist, invoicesLoaded, leadsLoaded]);

  // ── Lead operations ───────────────────────────────────────────────────────
  const addLead = useCallback((leadData, options = {}) => {
    const currentLeads = leadsRef.current || leads;
    const candidate = {
      ...leadData,
      contact: normalizeContact(leadData.contact || '') || String(leadData.contact || '').trim(),
      orderValue: parseFloat(leadData.orderValue) || 0,
      timestamp: leadData.timestamp || Date.now(),
    };

    const dup = options.allowDuplicate
      ? null
      : findDuplicateLeadInList(currentLeads, candidate, { allowReorder: !options.forceDedup });

    if (dup) {
      const enriched = mergeLeadEnrichment(dup, candidate);
      leadsRef.current = currentLeads.map(l => (l.id === dup.id ? enriched : l));
      setLeads(prev => {
        const updated = prev.map(l => (l.id === dup.id ? enriched : l));
        persist('indimart_leads', updated);
        return updated;
      });
      if (fbEnabled) fsSetLead(enriched).catch(console.error);
      if (!options.silentDupBanner) {
        showBanner(`ℹ️ Duplicate prevented — merged into existing lead ${dup.id}`, 'info');
      }
      return { mergedLeadId: dup.id };
    }

    const maxFromState = currentLeads.filter(l => l.id?.startsWith('IM'))
      .map(l => parseInt(l.id.replace('IM', ''))).filter(n => !isNaN(n)).sort((a, b) => b - a)[0] || 0;
    if (maxFromState + 1 > nextLeadNumRef.current) nextLeadNumRef.current = maxFromState + 1;
    const idNum = nextLeadNumRef.current++;
    const resolvedStatus = leadData.status || 'New Enquiry';
    const isManualStatus = leadData.manualStatus !== undefined
      ? Boolean(leadData.manualStatus)
      : resolvedStatus !== 'New Enquiry';
    const tempId = 'IM' + idNum.toString().padStart(3, '0');
    const nowTs = Date.now();
    const leadBase = {
      paymentStatus: 'Pending', paymentReceivedAmount: 0, transactionId: '',
      dispatchDate: '', dispatchMethod: '', trackingId: '', materialReachedDate: '',
      customerFeedback: '', customerRating: '',
      ...leadData,
      contact: normalizeContact(leadData.contact || ''),
      status: resolvedStatus,
      manualStatus: isManualStatus,
      orderValue: parseFloat(leadData.orderValue) || 0,
      timestamp: leadData.timestamp || nowTs,
      history: leadData.history?.length ? leadData.history : [{ status: resolvedStatus, timestamp: nowTs, note: 'Lead created' }],
    };
    const newLead = { ...leadBase, id: tempId };

    leadsRef.current = [...currentLeads, newLead];
    setLeads(prev => {
      const updated = [...prev, newLead];
      persist('indimart_leads', updated);
      return updated;
    });

    if (fbEnabled) {
      createLeadQueueRef.current = createLeadQueueRef.current
        .then(async () => {
          const createdRes = await fsCreateLeadSafe(leadBase, idNum);
          const savedLead = createdRes?.data || (createdRes?.id ? createdRes : null);
          const assignedId = createdRes?.id || savedLead?.id;
          if (!savedLead || !assignedId) return;
          const allocatedNum = parseInt(String(assignedId).replace(/^IM/i, ''), 10);
          if (!isNaN(allocatedNum) && allocatedNum + 1 > nextLeadNumRef.current) {
            nextLeadNumRef.current = allocatedNum + 1;
          }
          leadsRef.current = (leadsRef.current || []).filter(Boolean).map(l => (l.id === tempId ? savedLead : l));
          setLeads(prev => {
            const cleanPrev = prev.filter(Boolean);
            const hasTemp = cleanPrev.some(l => l.id === tempId);
            const updated = hasTemp
              ? cleanPrev.map(l => (l.id === tempId ? savedLead : l))
              : (cleanPrev.some(l => l.id === assignedId) ? cleanPrev : [...cleanPrev, savedLead]);
            persist('indimart_leads', updated);
            return updated;
          });
        })
        .catch(console.error);
    }
    return { mergedLeadId: null };
  }, [leads, persist, fbEnabled, showBanner]);

  const updateLead = useCallback((id, updates) => {
    const normalizedUpdates = {
      ...updates,
      ...(updates.contact !== undefined ? { contact: normalizeContact(updates.contact) } : {}),
      ...(updates.status !== undefined ? { manualStatus: true } : {}),
    };

    const nextLeads = leadsRef.current.map(l => (l.id === id ? { ...l, ...normalizedUpdates } : l));
    leadsRef.current = nextLeads;
    setLeads(nextLeads);
    persist('indimart_leads', nextLeads);
    if (fbEnabled) fsUpdateLead(id, normalizedUpdates).catch(console.error);

    if (normalizedUpdates.customerName !== undefined || normalizedUpdates.contact !== undefined) {
      const curInv = invoiceHistoryRef.current;
      const changedInv = [];
      const nextInv = curInv.map(inv => {
        if (getLeadForInvoice(inv, nextLeads)?.id !== id) return inv;
        const patch = {};
        if (normalizedUpdates.customerName !== undefined) patch.customerName = normalizedUpdates.customerName;
        if (normalizedUpdates.contact !== undefined) patch.customerContact = normalizeContact(normalizedUpdates.contact);
        const versions = Array.isArray(inv.versions)
          ? inv.versions.map((v, idx) => (idx === inv.versions.length - 1 ? { ...v, ...patch } : v))
          : inv.versions;
        const updatedInv = { ...inv, ...patch, versions };
        changedInv.push(updatedInv);
        return updatedInv;
      });
      if (changedInv.length > 0) {
        invoiceHistoryRef.current = nextInv;
        setInvoiceHistory(nextInv);
        persist('indimart_invoice_history', nextInv);
        if (fbEnabled) {
          changedInv.forEach(u => fsSetInvoice(u).catch(console.error));
        }
      }
    }
  }, [persist, fbEnabled]);

  const syncLeadDeliveryToInvoices = useCallback((leadId, nextDelivery) => {
    const curInv = invoiceHistoryRef.current;
    const prevLeads = leadsRef.current;
    const matching = curInv
      .filter(inv => getLeadForInvoice(inv, prevLeads)?.id === leadId)
      .sort(compareInvoicesChronological);
    if (matching.length === 0) return;

    // For repeat customers with multiple invoices, never overwrite already-delivered historical invoices
    // when updating a newer shipment to Pending/Dispatched — target only the active/newest non-Reached invoice.
    const targetInvNums = new Set();
    if (matching.length === 1) {
      targetInvNums.add(matching[0].invoiceNumber);
    } else if (nextDelivery === 'Material Reached') {
      const unreached = matching.filter(inv => {
        const ver = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        return normalizeDeliveryStatus(ver?.deliveryStatus ?? inv?.deliveryStatus) !== 'Material Reached';
      });
      const toMark = unreached.length > 0 ? unreached[unreached.length - 1] : matching[matching.length - 1];
      if (toMark?.invoiceNumber) targetInvNums.add(toMark.invoiceNumber);
    } else {
      const nonReached = matching.filter(inv => {
        const ver = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
        return normalizeDeliveryStatus(ver?.deliveryStatus ?? inv?.deliveryStatus) !== 'Material Reached';
      });
      const candidate = nonReached.length > 0 ? nonReached[nonReached.length - 1] : null;
      if (candidate?.invoiceNumber) targetInvNums.add(candidate.invoiceNumber);
    }
    if (targetInvNums.size === 0) return;

    const changedInv = [];
    const nextInv = curInv.map(inv => {
      if (!targetInvNums.has(inv.invoiceNumber)) return inv;
      const versions = [...(inv.versions || [])];
      if (versions.length > 0) {
        versions[versions.length - 1] = { ...versions[versions.length - 1], deliveryStatus: nextDelivery };
      }
      const updatedInv = { ...inv, deliveryStatus: nextDelivery, versions };
      changedInv.push(updatedInv);
      return updatedInv;
    });
    if (changedInv.length > 0) {
      invoiceHistoryRef.current = nextInv;
      setInvoiceHistory(nextInv);
      persist('indimart_invoice_history', nextInv);
      if (fbEnabled) {
        changedInv.forEach(u => fsSetInvoice(u).catch(console.error));
      }
    }
  }, [persist, fbEnabled]);

  const updateLeadDeliveryStatus = useCallback((id, nextDeliveryRaw) => {
    const nextDelivery = normalizeDeliveryStatus(nextDeliveryRaw);
    const todayYmd = getLocalYmd();
    let updatedTarget = null;

    const nextLeads = leadsRef.current.map(l => {
      if (l.id !== id) return l;
      const hasLinkedInvoice = invoiceHistoryRef.current.some(inv =>
        inv.leadId ? inv.leadId === id : (getLeadForInvoice(inv, leadsRef.current)?.id === id)
      );
      let nextStatus = l.status;
      if (nextDelivery === 'Material Dispatched') {
        nextStatus = 'Material Dispatched';
      } else if (nextDelivery === 'Material Reached') {
        nextStatus = 'Material Reached';
      } else if (l.status === 'Material Dispatched' || l.status === 'Material Reached') {
        const hasPayment = (parseFloat(l.paymentReceivedAmount) || 0) > 0 || l.paymentStatus === 'Paid' || l.paymentStatus === 'Partial';
        nextStatus = hasPayment ? 'Won' : (hasLinkedInvoice ? 'Quoted' : 'Won');
      }

      const history = [...(l.history || [])];
      if (nextStatus !== l.status) {
        history.push({ status: nextStatus, timestamp: Date.now(), note: `Delivery updated to ${nextDelivery}` });
      }
      const extra = {};
      if (nextDelivery === 'Material Dispatched' && !l.dispatchDate) extra.dispatchDate = todayYmd;
      if (nextDelivery === 'Material Reached') {
        if (!l.dispatchDate) extra.dispatchDate = todayYmd;
        if (!l.materialReachedDate) extra.materialReachedDate = todayYmd;
      }

      updatedTarget = {
        ...l,
        deliveryStatus: nextDelivery,
        status: nextStatus,
        manualStatus: true,
        history,
        ...extra,
      };
      return updatedTarget;
    });

    leadsRef.current = nextLeads;
    setLeads(nextLeads);
    persist('indimart_leads', nextLeads);
    if (fbEnabled && updatedTarget) {
      fsSetLead(updatedTarget).catch(console.error);
    }
    syncLeadDeliveryToInvoices(id, nextDelivery);
  }, [persist, fbEnabled, syncLeadDeliveryToInvoices]);

  const updateLeadStatus = useCallback((id, newStatus) => {
    const todayYmd = getLocalYmd();
    let updatedTarget = null;
    const isDeliveryStage = newStatus === 'Material Dispatched' || newStatus === 'Material Reached';
    const nextLeads = leadsRef.current.map(l => {
      if (l.id !== id) return l;
      const history = [...(l.history || []), { status: newStatus, timestamp: Date.now(), note: `Quick update from ${l.status}` }];
      const extra = {};
      if (newStatus === 'Material Dispatched') {
        extra.deliveryStatus = 'Material Dispatched';
        if (!l.dispatchDate) extra.dispatchDate = todayYmd;
      } else if (newStatus === 'Material Reached') {
        extra.deliveryStatus = 'Material Reached';
        if (!l.dispatchDate) extra.dispatchDate = todayYmd;
        if (!l.materialReachedDate) extra.materialReachedDate = todayYmd;
      }
      updatedTarget = { ...l, status: newStatus, manualStatus: true, history, ...extra };
      return updatedTarget;
    });
    leadsRef.current = nextLeads;
    setLeads(nextLeads);
    persist('indimart_leads', nextLeads);
    if (fbEnabled && updatedTarget) fsSetLead(updatedTarget).catch(console.error);
    if (isDeliveryStage) {
      syncLeadDeliveryToInvoices(id, newStatus);
    }
  }, [persist, fbEnabled, syncLeadDeliveryToInvoices]);

  const deleteLead = useCallback((id) => {
    const nextLeads = leadsRef.current.filter(l => l.id !== id);
    leadsRef.current = nextLeads;
    setLeads(nextLeads);
    persist('indimart_leads', nextLeads);
    if (fbEnabled) fsDeleteLead(id).catch(console.error);
  }, [persist, fbEnabled]);

  // ── Product operations ────────────────────────────────────────────────────
  const addProduct = useCallback((productData) => {
    const newProduct = { ...productData, id: 'P' + Date.now().toString().slice(-6) };
    const nextProducts = [...productsRef.current, newProduct];
    productsRef.current = nextProducts;
    setProducts(nextProducts);
    persist('indimart_products', nextProducts);
    if (fbEnabled) fsSetProduct(newProduct).catch(console.error);
  }, [persist, fbEnabled]);

  const updateProduct = useCallback((id, updates) => {
    let updatedProd = null;
    const nextProducts = productsRef.current.map(p => {
      if (p.id !== id) return p;
      updatedProd = { ...p, ...updates };
      return updatedProd;
    });
    productsRef.current = nextProducts;
    setProducts(nextProducts);
    persist('indimart_products', nextProducts);
    if (fbEnabled && updatedProd) fsSetProduct(updatedProd).catch(console.error);
  }, [persist, fbEnabled]);

  const deleteProduct = useCallback((id) => {
    const nextProducts = productsRef.current.filter(p => p.id !== id);
    productsRef.current = nextProducts;
    setProducts(nextProducts);
    persist('indimart_products', nextProducts);
    if (fbEnabled) fsDeleteProduct(id).catch(console.error);
  }, [persist, fbEnabled]);

  // ── Template operations ───────────────────────────────────────────────────
  const saveTemplate = useCallback((templateData) => {
    const prev = messageTemplatesRef.current;
    let savedTpl = null;
    let nextTemplates;
    if (templateData.id && prev.find(t => t.id === templateData.id)) {
      nextTemplates = prev.map(t => {
        if (t.id !== templateData.id) return t;
        savedTpl = { ...t, ...templateData };
        return savedTpl;
      });
    } else {
      savedTpl = { ...templateData, id: 'TPL' + Date.now() };
      nextTemplates = [...prev, savedTpl];
    }
    messageTemplatesRef.current = nextTemplates;
    setMessageTemplates(nextTemplates);
    persist('indimart_templates', nextTemplates);
    if (fbEnabled && savedTpl) fsSetTemplate(savedTpl).catch(console.error);
  }, [persist, fbEnabled]);

  const deleteTemplate = useCallback((id) => {
    const nextTemplates = messageTemplatesRef.current.filter(t => t.id !== id);
    messageTemplatesRef.current = nextTemplates;
    setMessageTemplates(nextTemplates);
    persist('indimart_templates', nextTemplates);
    if (fbEnabled) fsDeleteTemplate(id).catch(console.error);
  }, [persist, fbEnabled]);

  // ── Customer & Lead Product Pricing Helpers ───────────────────────────────
  const syncCustomerProfileFromInvoice = useCallback((invoiceObj, { allowZeroOverride = false } = {}) => {
    if (!invoiceObj) return;
    const entries = buildProductPriceEntriesFromInvoice(invoiceObj);
    if (entries.length === 0) return;

    const rawContact = invoiceObj.customerContact || invoiceObj.contact || '';
    const normContact = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
    const customerId = getCustomerProfileId({
      contact: normContact,
      customerName: invoiceObj.customerName || '',
    });
    if (!customerId) return;

    const prevCustomers = customersRef.current;
    const existingCust = prevCustomers.find(c => c.id === customerId);
    const entryKeys = new Set(entries.map(e => normalizeProductKey(e.productName)).filter(Boolean));
    const nextRemovedKeys = (existingCust?.removedProductPriceKeys || []).filter(k => !entryKeys.has(normalizeProductKey(k)));
    const nextProductPrices = mergeProductPrices(existingCust?.productPrices || [], entries, { allowZeroOverride });

    const nextCustomer = {
      ...(existingCust || {}),
      id: customerId,
      customerName: invoiceObj.customerName || existingCust?.customerName || 'Customer',
      contact: normContact || existingCust?.contact || '',
      city: invoiceObj.customerCity || existingCust?.city || '',
      state: invoiceObj.customerState || existingCust?.state || '',
      gst: (invoiceObj.customerGst && invoiceObj.customerGst !== '-') ? invoiceObj.customerGst : (existingCust?.gst || ''),
      salesPerson: existingCust?.salesPerson || invoiceObj.salesPerson || '',
      productPrices: nextProductPrices,
      removedProductPriceKeys: nextRemovedKeys,
      latestInvoiceNumber: invoiceObj.invoiceNumber || existingCust?.latestInvoiceNumber || '',
      latestInvoiceDate: invoiceObj.invoiceDate || existingCust?.latestInvoiceDate || '',
      updatedAt: new Date().toISOString(),
    };

    const nextCustomers = existingCust
      ? prevCustomers.map(c => (c.id === customerId ? nextCustomer : c))
      : [...prevCustomers, nextCustomer];

    customersRef.current = nextCustomers;
    setCustomers(nextCustomers);
    persist('indimart_customers', nextCustomers);
    if (fbEnabled) {
      fsSetCustomer(nextCustomer).catch(e => console.warn('fsSetCustomer:', e?.message || e));
    }
  }, [persist, fbEnabled]);

  const upsertClientProductPrice = useCallback(({
    leadId = '',
    contact = '',
    customerName = '',
    city = '',
    state = '',
    gst = '',
    entry = {},
  }) => {
    const normalizedEntry = normalizeProductPriceEntry({
      ...entry,
      leadId: leadId || entry.leadId || '',
      source: entry.source || 'manual',
      updatedAt: new Date().toISOString(),
    });
    if (!normalizedEntry) return;
    const entryKey = normalizeProductKey(normalizedEntry.productName);

    // 1. Update matching Lead if leadId is given
    if (leadId) {
      let updatedLead = null;
      const nextLeads = leadsRef.current.map(l => {
        if (l.id !== leadId) return l;
        const nextPrices = mergeProductPrices(l.productPrices || [], [normalizedEntry], { allowZeroOverride: true });
        const nextRemoved = (l.removedProductPriceKeys || []).filter(k => normalizeProductKey(k) !== entryKey);
        updatedLead = { ...l, productPrices: nextPrices, removedProductPriceKeys: nextRemoved };
        return updatedLead;
      });
      if (updatedLead) {
        leadsRef.current = nextLeads;
        setLeads(nextLeads);
        persist('indimart_leads', nextLeads);
        if (fbEnabled) {
          fsUpdateLead(leadId, {
            productPrices: updatedLead.productPrices,
            removedProductPriceKeys: updatedLead.removedProductPriceKeys,
          }).catch(console.error);
        }
      }
    }

    // 2. Update Customer profile
    const normContact = isValidContactPhone(contact) ? normalizeContact(contact) : '';
    const customerId = getCustomerProfileId({ contact: normContact, customerName });
    if (customerId) {
      const prevCustomers = customersRef.current;
      const existingCust = prevCustomers.find(c => c.id === customerId);
      const nextPrices = mergeProductPrices(existingCust?.productPrices || [], [normalizedEntry], { allowZeroOverride: true });
      const nextRemoved = (existingCust?.removedProductPriceKeys || []).filter(k => normalizeProductKey(k) !== entryKey);
      const nextCustomer = {
        ...(existingCust || {}),
        id: customerId,
        customerName: customerName || existingCust?.customerName || 'Customer',
        contact: normContact || existingCust?.contact || '',
        city: city || existingCust?.city || '',
        state: state || existingCust?.state || '',
        gst: (gst && gst !== '-') ? gst : (existingCust?.gst || ''),
        productPrices: nextPrices,
        removedProductPriceKeys: nextRemoved,
        updatedAt: new Date().toISOString(),
      };
      const nextCustomers = existingCust
        ? prevCustomers.map(c => (c.id === customerId ? nextCustomer : c))
        : [...prevCustomers, nextCustomer];
      customersRef.current = nextCustomers;
      setCustomers(nextCustomers);
      persist('indimart_customers', nextCustomers);
      if (fbEnabled) {
        fsSetCustomer(nextCustomer).catch(e => console.warn('fsSetCustomer:', e?.message || e));
      }
    }
  }, [persist, fbEnabled]);

  const removeClientProductPrice = useCallback(({
    leadId = '',
    contact = '',
    customerName = '',
    productName = '',
  }) => {
    const key = normalizeProductKey(productName);
    if (!key) return;

    if (leadId) {
      let updatedLead = null;
      const nextLeads = leadsRef.current.map(l => {
        if (l.id !== leadId) return l;
        const nextPrices = removeProductPriceFromList(l.productPrices || [], productName);
        const nextRemoved = Array.from(new Set([...(l.removedProductPriceKeys || []), key]));
        updatedLead = { ...l, productPrices: nextPrices, removedProductPriceKeys: nextRemoved };
        return updatedLead;
      });
      if (updatedLead) {
        leadsRef.current = nextLeads;
        setLeads(nextLeads);
        persist('indimart_leads', nextLeads);
        if (fbEnabled) {
          fsUpdateLead(leadId, {
            productPrices: updatedLead.productPrices,
            removedProductPriceKeys: updatedLead.removedProductPriceKeys,
          }).catch(console.error);
        }
      }
    }

    const normContact = isValidContactPhone(contact) ? normalizeContact(contact) : '';
    const customerId = getCustomerProfileId({ contact: normContact, customerName });
    if (customerId) {
      const prevCustomers = customersRef.current;
      const existingCust = prevCustomers.find(c => c.id === customerId);
      if (existingCust) {
        const nextPrices = removeProductPriceFromList(existingCust.productPrices || [], productName);
        const nextRemoved = Array.from(new Set([...(existingCust.removedProductPriceKeys || []), key]));
        const nextCustomer = {
          ...existingCust,
          productPrices: nextPrices,
          removedProductPriceKeys: nextRemoved,
          updatedAt: new Date().toISOString(),
        };
        const nextCustomers = prevCustomers.map(c => (c.id === customerId ? nextCustomer : c));
        customersRef.current = nextCustomers;
        setCustomers(nextCustomers);
        persist('indimart_customers', nextCustomers);
        if (fbEnabled) {
          fsSetCustomer(nextCustomer).catch(e => console.warn('fsSetCustomer:', e?.message || e));
        }
      }
    }
  }, [persist, fbEnabled]);

  const syncPastInvoicePricesToProfiles = useCallback(async () => {
    const sortedInv = [...invoiceHistoryRef.current].sort(compareInvoicesChronological);

    const custMap = new Map();
    customersRef.current.forEach(c => { if (c?.id) custMap.set(c.id, { ...c }); });
    const leadUpdatesMap = new Map();
    let nextLeads = [...leadsRef.current];

    sortedInv.forEach(inv => {
      const entries = buildProductPriceEntriesFromInvoice(inv);
      if (!entries.length) return;
      const rawInvContact = inv.customerContact || inv.contact || '';
      const normContact = isValidContactPhone(rawInvContact) ? normalizeContact(rawInvContact) : '';
      const custId = getCustomerProfileId({ contact: normContact, customerName: inv.customerName || '' });
      if (custId) {
        const prev = custMap.get(custId) || { id: custId };
        const removed = new Set((prev.removedProductPriceKeys || []).map(k => normalizeProductKey(k)));
        const allowedEntries = entries.filter(e => !removed.has(normalizeProductKey(e.productName)));
        if (allowedEntries.length) {
          custMap.set(custId, {
            ...prev,
            id: custId,
            customerName: inv.customerName || prev.customerName || 'Customer',
            contact: normContact || prev.contact || '',
            city: inv.customerCity || prev.city || '',
            state: inv.customerState || prev.state || '',
            gst: (inv.customerGst && inv.customerGst !== '-') ? inv.customerGst : (prev.gst || ''),
            productPrices: mergeProductPrices(prev.productPrices || [], allowedEntries),
            latestInvoiceNumber: inv.invoiceNumber || prev.latestInvoiceNumber || '',
            latestInvoiceDate: inv.invoiceDate || prev.latestInvoiceDate || '',
            updatedAt: new Date().toISOString(),
          });
        }
      }

      const matchedLead = getLeadForInvoice({ ...inv, customerContact: normContact }, nextLeads);
      if (matchedLead) {
        const patch = syncLeadProductsFromInvoice(matchedLead, inv);
        if (patch) {
          const mergedLead = { ...matchedLead, ...patch };
          nextLeads = nextLeads.map(l => (l.id === matchedLead.id ? mergedLead : l));
          leadUpdatesMap.set(matchedLead.id, { id: matchedLead.id, data: patch });
        }
      }
    });

    const nextCustomers = Array.from(custMap.values());
    customersRef.current = nextCustomers;
    setCustomers(nextCustomers);
    leadsRef.current = nextLeads;
    setLeads(nextLeads);
    persist('indimart_customers', nextCustomers);

    if (fbEnabled) {
      if (leadUpdatesMap.size > 0) {
        await fsBatchUpdateLeads(Array.from(leadUpdatesMap.values())).catch(console.error);
      }
      await Promise.all(nextCustomers.map(c => fsSetCustomer(c).catch(() => {})));
    }
    return { customersCount: nextCustomers.length, leadsCount: leadUpdatesMap.size };
  }, [persist, fbEnabled]);

  // ── Invoice operations ────────────────────────────────────────────────────
  const syncPaymentToLead = useCallback((updatedHistory, invoiceNumber, invoiceForPrices = null) => {
    const inv = updatedHistory.find(i => i.invoiceNumber === invoiceNumber);
    if (!inv) return;
    const prevLeads = leadsRef.current;
    const matchedLead = getLeadForInvoice(inv, prevLeads);
    if (!matchedLead) return;

    const leadInvoices = updatedHistory.filter(i => {
      const targetLead = getLeadForInvoice(i, prevLeads);
      return targetLead && targetLead.id === matchedLead.id;
    });
    const totalReceived = leadInvoices.reduce((sum, i) => {
      const v = i.versions?.length ? i.versions[i.versions.length - 1] : i;
      return sum + (parseFloat(v.receivedAmount) || 0);
    }, 0);
    const totalValue = leadInvoices.reduce((sum, i) => {
      const v = i.versions?.length ? i.versions[i.versions.length - 1] : i;
      return sum + (parseFloat(v.totalAmount) || 0);
    }, 0);
    const newPayStatus = totalReceived >= totalValue && totalValue > 0 ? 'Paid' : totalReceived > 0 ? 'Partial' : 'Pending';

    let updatedLeadObj = null;
    let fsPayload = null;
    const nextLeads = prevLeads.map(l => {
      if (l.id !== matchedLead.id) return l;
      let newStatus = l.status;
      if (totalReceived > 0 && !DATA_CONFIG.getWonStatusLabels().includes(l.status)) {
        newStatus = 'Won';
      }
      const extra = {};
      if (newStatus !== l.status) {
        extra.status = newStatus;
        extra.history = [...(l.history || []), { status: newStatus, timestamp: Date.now(), note: `Status auto-synced to ${newStatus} based on invoice payments` }];
      }
      const pricePatch = invoiceForPrices ? syncLeadProductsFromInvoice(l, invoiceForPrices) : null;
      const nextRemoved = pricePatch?.productPrices?.length
        ? (l.removedProductPriceKeys || []).filter(k => !pricePatch.productPrices.some(p => normalizeProductKey(p.productName) === normalizeProductKey(k)))
        : l.removedProductPriceKeys;

      updatedLeadObj = {
        ...l,
        paymentReceivedAmount: totalReceived,
        paymentStatus: newPayStatus,
        ...extra,
        ...(pricePatch || {}),
        ...(nextRemoved !== undefined ? { removedProductPriceKeys: nextRemoved } : {}),
      };
      fsPayload = {
        paymentReceivedAmount: updatedLeadObj.paymentReceivedAmount,
        paymentStatus: updatedLeadObj.paymentStatus,
        status: updatedLeadObj.status,
        history: updatedLeadObj.history,
        ...(pricePatch ? {
          productPrices: pricePatch.productPrices,
          productList: pricePatch.productList,
          orderValue: pricePatch.orderValue,
          removedProductPriceKeys: nextRemoved || [],
        } : {}),
      };
      return updatedLeadObj;
    });
    leadsRef.current = nextLeads;
    setLeads(nextLeads);
    persist('indimart_leads', nextLeads);
    if (fbEnabled && fsPayload) {
      fsUpdateLead(matchedLead.id, fsPayload).catch(console.error);
    }
  }, [persist, fbEnabled]);

  const propagateSalesPersonToLeadAndCustomer = useCallback((invoiceObj, salesPersonRaw) => {
    const cleanSp = String(salesPersonRaw || '').trim();
    if (!cleanSp || !invoiceObj) return;

    const matchedLead = getLeadForInvoice(invoiceObj, leadsRef.current);
    if (matchedLead && !String(matchedLead.salesPerson || '').trim()) {
      const nextLeads = leadsRef.current.map(l => (l.id === matchedLead.id ? { ...l, salesPerson: cleanSp } : l));
      leadsRef.current = nextLeads;
      setLeads(nextLeads);
      persist('indimart_leads', nextLeads);
      if (fbEnabled) fsUpdateLead(matchedLead.id, { salesPerson: cleanSp }).catch(console.error);
    }

    const rawContact = invoiceObj.customerContact || invoiceObj.contact || '';
    const normPhone = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
    const customerId = getCustomerProfileId({ contact: normPhone, customerName: invoiceObj.customerName || '' });
    if (customerId) {
      const prevCustomers = customersRef.current;
      const existingCust = prevCustomers.find(c => c.id === customerId)
        || (normPhone ? prevCustomers.find(c => isValidContactPhone(c?.contact) && normalizeContact(c.contact) === normPhone) : null);
      if (existingCust && !String(existingCust.salesPerson || '').trim()) {
        const updatedCust = { ...existingCust, salesPerson: cleanSp, updatedAt: new Date().toISOString() };
        const nextCustomers = prevCustomers.map(c => (c.id === existingCust.id ? updatedCust : c));
        customersRef.current = nextCustomers;
        setCustomers(nextCustomers);
        persist('indimart_customers', nextCustomers);
        if (fbEnabled) fsSetCustomer(updatedCust).catch(console.error);
      } else if (!existingCust && String(invoiceObj.customerName || '').trim()) {
        const newCust = {
          id: customerId,
          customerName: String(invoiceObj.customerName || '').trim(),
          contact: normPhone,
          city: invoiceObj.customerCity || '',
          state: invoiceObj.customerState || '',
          gst: (invoiceObj.customerGst && invoiceObj.customerGst !== '-') ? invoiceObj.customerGst : '',
          salesPerson: cleanSp,
          productPrices: [],
          removedProductPriceKeys: [],
          updatedAt: new Date().toISOString(),
        };
        const nextCustomers = [...prevCustomers, newCust];
        customersRef.current = nextCustomers;
        setCustomers(nextCustomers);
        persist('indimart_customers', nextCustomers);
        if (fbEnabled) fsSetCustomer(newCust).catch(console.error);
      }
    }
  }, [persist, fbEnabled]);

  const saveInvoiceToHistory = useCallback((invoiceData, options = {}) => {
    const shouldSaveClientPrices = options.saveClientPrices !== false;
    const invPayload = { ...invoiceData };
    if (!invPayload.totalAmount && invPayload.items) {
      invPayload.totalAmount = invPayload.items.reduce((s, it) => s + ((parseFloat(it.price) || 0) * (parseFloat(it.qty) || 1)), 0);
    }
    const normContact = normalizeContact(invPayload.customerContact || '');
    const currentLeads = leadsRef.current;
    const matchedLead = getLeadForInvoice({ ...invPayload, customerContact: normContact }, currentLeads);
    const resolvedLeadId = matchedLead ? matchedLead.id : '';

    const prev = invoiceHistoryRef.current;
    const existing = prev.find(inv => inv.invoiceNumber === invPayload.invoiceNumber);
    let updated, upserted;
    if (existing) {
      let existingVersions = existing.versions;
      if (typeof existingVersions === 'string') {
        try { existingVersions = JSON.parse(existingVersions); } catch { existingVersions = []; }
      }
      if (!Array.isArray(existingVersions)) existingVersions = [];
      const maxV = existingVersions.reduce((m, v) => Math.max(m, parseInt(v.version, 10) || 0), 0);
      const nextVersion = Math.max(maxV + 1, existingVersions.length + 1);
      const versionEntry = {
        ...invPayload,
        customerContact: normContact,
        leadId: resolvedLeadId,
        version: nextVersion,
        createdAt: new Date().toISOString(),
        id: `INV${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        deliveryStatus: invPayload.deliveryStatus || (existing.deliveryStatus === 'Converted' ? 'Pending' : existing.deliveryStatus) || 'Pending'
      };
      let versions;
      if (existingVersions.length > 0) {
        versions = [...existingVersions, versionEntry];
      } else {
        const existingHadData = (existing.items && existing.items.length > 0) || (parseFloat(existing.totalAmount) || 0) > 0;
        if (existingHadData) {
          const v1 = {
            ...existing,
            version: 1,
            createdAt: existing.createdAt || new Date().toISOString(),
            id: existing.id || `INV${Date.now()}_v1`
          };
          versions = [v1, versionEntry];
        } else {
          versionEntry.version = 1;
          versions = [versionEntry];
        }
      }
      const rootCreatedAt = existing.createdAt || invPayload.createdAt || (versions[0] && versions[0].createdAt) || new Date().toISOString();
      upserted = {
        ...existing,
        customerName: invPayload.customerName,
        customerContact: normContact,
        customerGst: invPayload.customerGst,
        customerCity: invPayload.customerCity,
        customerState: invPayload.customerState,
        leadId: resolvedLeadId || existing.leadId || '',
        deliveryStatus: invPayload.deliveryStatus || (existing.deliveryStatus === 'Converted' ? 'Pending' : existing.deliveryStatus) || 'Pending',
        consigneeName: invPayload.consigneeName || '',
        consigneeAddr: invPayload.consigneeAddr || '',
        consigneeState: invPayload.consigneeState || '',
        consigneeMob: invPayload.consigneeMob || '',
        consigneeGst: invPayload.consigneeGst || '',
        invoiceDate: invPayload.invoiceDate,
        items: invPayload.items,
        totalAmount: invPayload.totalAmount,
        otherCharges: invPayload.otherCharges,
        roundOff: invPayload.roundOff,
        receivedAmount: invPayload.receivedAmount,
        paymentStatus: invPayload.paymentStatus,
        status: invPayload.status,
        salesPerson: invPayload.salesPerson ?? existing.salesPerson ?? '',
        companyName: invPayload.companyName || '',
        companyAddress: invPayload.companyAddress || '',
        companyGst: invPayload.companyGst || '',
        companyMobile: invPayload.companyMobile || '',
        companyEmail: invPayload.companyEmail || '',
        companyBankName: invPayload.companyBankName || '',
        companyAccNo: invPayload.companyAccNo || '',
        companyBranch: invPayload.companyBranch || '',
        companyIfsc: invPayload.companyIfsc || '',
        companyVat: invPayload.companyVat || '',
        companyCst: invPayload.companyCst || '',
        companyPan: invPayload.companyPan || '',
        deliveryNote: invPayload.deliveryNote || '',
        paymentTerms: invPayload.paymentTerms || '',
        supplierRef: invPayload.supplierRef || '',
        otherRef: invPayload.otherRef || '',
        buyerOrderNo: invPayload.buyerOrderNo || '',
        buyerOrderDate: invPayload.buyerOrderDate || '',
        despatchedThrough: invPayload.despatchedThrough || '',
        destination: invPayload.destination || '',
        termsOfDelivery: invPayload.termsOfDelivery || '',
        createdAt: rootCreatedAt,
        updatedAt: new Date().toISOString(),
        versions,
        latestVersion: versions.length
      };
      updated = prev.map(inv => (inv.invoiceNumber === invPayload.invoiceNumber ? upserted : inv));
    } else {
      const initialDeliveryStatus = normalizeDeliveryStatus(invPayload.deliveryStatus || 'Pending');
      upserted = {
        invoiceNumber: invPayload.invoiceNumber,
        customerName: invPayload.customerName,
        customerContact: normContact,
        customerGst: invPayload.customerGst,
        customerCity: invPayload.customerCity,
        customerState: invPayload.customerState,
        leadId: resolvedLeadId, latestVersion: 1,
        deliveryStatus: initialDeliveryStatus,
        consigneeName: invPayload.consigneeName || '',
        consigneeAddr: invPayload.consigneeAddr || '',
        consigneeState: invPayload.consigneeState || '',
        consigneeMob: invPayload.consigneeMob || '',
        consigneeGst: invPayload.consigneeGst || '',
        invoiceDate: invPayload.invoiceDate,
        items: invPayload.items,
        totalAmount: invPayload.totalAmount,
        otherCharges: invPayload.otherCharges,
        roundOff: invPayload.roundOff,
        receivedAmount: invPayload.receivedAmount,
        paymentStatus: invPayload.paymentStatus,
        status: invPayload.status,
        salesPerson: invPayload.salesPerson ?? '',
        companyName: invPayload.companyName || '',
        companyAddress: invPayload.companyAddress || '',
        companyGst: invPayload.companyGst || '',
        companyMobile: invPayload.companyMobile || '',
        companyEmail: invPayload.companyEmail || '',
        companyBankName: invPayload.companyBankName || '',
        companyAccNo: invPayload.companyAccNo || '',
        companyBranch: invPayload.companyBranch || '',
        companyIfsc: invPayload.companyIfsc || '',
        companyVat: invPayload.companyVat || '',
        companyCst: invPayload.companyCst || '',
        companyPan: invPayload.companyPan || '',
        deliveryNote: invPayload.deliveryNote || '',
        paymentTerms: invPayload.paymentTerms || '',
        supplierRef: invPayload.supplierRef || '',
        otherRef: invPayload.otherRef || '',
        buyerOrderNo: invPayload.buyerOrderNo || '',
        buyerOrderDate: invPayload.buyerOrderDate || '',
        despatchedThrough: invPayload.despatchedThrough || '',
        destination: invPayload.destination || '',
        termsOfDelivery: invPayload.termsOfDelivery || '',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        versions: [{ ...invPayload, customerContact: normContact, leadId: resolvedLeadId, version: 1, createdAt: new Date().toISOString(), id: `INV${Date.now()}`, deliveryStatus: initialDeliveryStatus }],
      };
      updated = [...prev, upserted];
    }

    invoiceHistoryRef.current = updated;
    setInvoiceHistory(updated);
    persist('indimart_invoice_history', updated);
    if (fbEnabled) fsSetInvoice(upserted).catch(console.error);

    if (resolvedLeadId) {
      syncPaymentToLead(updated, invPayload.invoiceNumber, shouldSaveClientPrices ? upserted : null);
    }
    if (shouldSaveClientPrices) {
      syncCustomerProfileFromInvoice(upserted);
    }
    if (invPayload.salesPerson) {
      propagateSalesPersonToLeadAndCustomer(upserted, invPayload.salesPerson);
    }
  }, [persist, fbEnabled, syncPaymentToLead, syncCustomerProfileFromInvoice, propagateSalesPersonToLeadAndCustomer]);

  const updateInvoiceField = useCallback((invoiceNumber, field, value) => {
    let upserted = null;
    const updated = invoiceHistoryRef.current.map(inv => {
      if (inv.invoiceNumber !== invoiceNumber) return inv;
      let versions = [...(inv.versions || [])];
      if (field === 'leadId' || field === 'salesPerson') {
        versions = versions.map(v => (v ? { ...v, [field]: value } : v));
      } else if (versions.length > 0) {
        versions[versions.length - 1] = { ...versions[versions.length - 1], [field]: value };
      }
      upserted = { ...inv, [field]: value, versions };
      return upserted;
    });
    invoiceHistoryRef.current = updated;
    setInvoiceHistory(updated);
    persist('indimart_invoice_history', updated);
    if (fbEnabled && upserted) fsSetInvoice(upserted).catch(console.error);

    if (field === 'salesPerson' && upserted && value) {
      propagateSalesPersonToLeadAndCustomer(upserted, value);
    }

    if (field === 'deliveryStatus' && upserted) {
      const matchedLead = getLeadForInvoice(upserted, leadsRef.current);
      if (matchedLead) {
        const matchedInvoices = updated.filter(inv => getLeadForInvoice(inv, leadsRef.current)?.id === matchedLead.id);
        const nextDelivery = matchedInvoices.length > 1
          ? getEffectiveLeadDeliveryStatus({ ...matchedLead, deliveryStatus: '', status: '' }, matchedInvoices)
          : normalizeDeliveryStatus(value);
        const todayYmd = getLocalYmd();
        let updatedLead = null;
        const nextLeads = leadsRef.current.map(l => {
          if (l.id !== matchedLead.id) return l;
          let nextStatus = l.status;
          if (nextDelivery === 'Material Dispatched') {
            nextStatus = 'Material Dispatched';
          } else if (nextDelivery === 'Material Reached') {
            nextStatus = 'Material Reached';
          } else if (l.status === 'Material Dispatched' || l.status === 'Material Reached') {
            const hasPayment = (parseFloat(l.paymentReceivedAmount) || 0) > 0 || l.paymentStatus === 'Paid' || l.paymentStatus === 'Partial';
            nextStatus = hasPayment ? 'Won' : 'Quoted';
          }
          const history = [...(l.history || [])];
          if (nextStatus !== l.status) {
            history.push({ status: nextStatus, timestamp: Date.now(), note: `Delivery synced from invoice ${invoiceNumber} (${nextDelivery})` });
          }
          const extra = {};
          if (nextDelivery === 'Material Dispatched' && !l.dispatchDate) extra.dispatchDate = todayYmd;
          if (nextDelivery === 'Material Reached') {
            if (!l.dispatchDate) extra.dispatchDate = todayYmd;
            if (!l.materialReachedDate) extra.materialReachedDate = todayYmd;
          }
          updatedLead = {
            ...l,
            deliveryStatus: nextDelivery,
            status: nextStatus,
            manualStatus: true,
            history,
            ...extra,
          };
          return updatedLead;
        });
        leadsRef.current = nextLeads;
        setLeads(nextLeads);
        persist('indimart_leads', nextLeads);
        if (fbEnabled && updatedLead) {
          fsUpdateLead(matchedLead.id, {
            deliveryStatus: updatedLead.deliveryStatus,
            status: updatedLead.status,
            manualStatus: true,
            history: updatedLead.history,
            ...(updatedLead.dispatchDate ? { dispatchDate: updatedLead.dispatchDate } : {}),
            ...(updatedLead.materialReachedDate ? { materialReachedDate: updatedLead.materialReachedDate } : {}),
          }).catch(console.error);
        }
        return;
      }
    }
    syncPaymentToLead(updated, invoiceNumber);
  }, [persist, fbEnabled, syncPaymentToLead, propagateSalesPersonToLeadAndCustomer]);

  const updateInvoicePayment = useCallback((invoiceNumber, receivedAmount, totalAmount) => {
    const amt = parseFloat(receivedAmount) || 0;
    const total = parseFloat(totalAmount) || 0;
    const paymentStatus = amt >= total && total > 0 ? 'Paid' : amt > 0 ? 'Partial' : 'Pending';
    let upserted = null;
    const updated = invoiceHistoryRef.current.map(inv => {
      if (inv.invoiceNumber !== invoiceNumber) return inv;
      const versions = [...(inv.versions || [])];
      if (versions.length > 0) versions[versions.length - 1] = { ...versions[versions.length - 1], receivedAmount: amt, paymentStatus };
      upserted = { ...inv, receivedAmount: amt, paymentStatus, versions };
      return upserted;
    });
    invoiceHistoryRef.current = updated;
    setInvoiceHistory(updated);
    persist('indimart_invoice_history', updated);
    syncPaymentToLead(updated, invoiceNumber);
    if (fbEnabled && upserted) fsSetInvoice(upserted).catch(console.error);
  }, [persist, fbEnabled, syncPaymentToLead]);

  const deleteInvoice = useCallback((invoiceNumber) => {
    const updated = invoiceHistoryRef.current.filter(inv => inv.invoiceNumber !== invoiceNumber);
    invoiceHistoryRef.current = updated;
    setInvoiceHistory(updated);
    persist('indimart_invoice_history', updated);
    if (fbEnabled) fsDeleteInvoice(invoiceNumber).catch(console.error);
  }, [persist, fbEnabled]);

  const deleteInvoiceVersion = useCallback((invoiceNumber, versionIndex) => {
    const prev = invoiceHistoryRef.current;
    const inv = prev.find(i => i.invoiceNumber === invoiceNumber);
    if (!inv) return;
    const versions = (inv.versions || []).filter((_, i) => i !== versionIndex);
    let updated;
    let deletedWhole = false;
    let upserted = null;
    if (versions.length === 0) {
      updated = prev.filter(i => i.invoiceNumber !== invoiceNumber);
      deletedWhole = true;
    } else {
      const latest = versions[versions.length - 1];
      upserted = {
        ...inv,
        versions,
        latestVersion: versions.length,
        updatedAt: new Date().toISOString(),
        customerName: latest.customerName ?? inv.customerName ?? '',
        customerContact: latest.customerContact ?? inv.customerContact ?? '',
        customerGst: latest.customerGst ?? inv.customerGst ?? '',
        customerCity: latest.customerCity ?? inv.customerCity ?? '',
        customerState: latest.customerState ?? inv.customerState ?? '',
        consigneeName: latest.consigneeName ?? '',
        consigneeAddr: latest.consigneeAddr ?? '',
        consigneeState: latest.consigneeState ?? '',
        consigneeMob: latest.consigneeMob ?? '',
        consigneeGst: latest.consigneeGst ?? '',
        invoiceDate: latest.invoiceDate ?? inv.invoiceDate ?? '',
        items: latest.items ?? [],
        totalAmount: parseFloat(latest.totalAmount) || 0,
        otherCharges: parseFloat(latest.otherCharges) || 0,
        roundOff: parseFloat(latest.roundOff) || 0,
        receivedAmount: parseFloat(latest.receivedAmount) || 0,
        paymentStatus: latest.paymentStatus || 'Pending',
        status: latest.status || 'Pending',
        companyName: latest.companyName || inv.companyName || '',
        companyAddress: latest.companyAddress || inv.companyAddress || '',
        companyGst: latest.companyGst || inv.companyGst || '',
        companyMobile: latest.companyMobile || inv.companyMobile || '',
        companyEmail: latest.companyEmail || inv.companyEmail || '',
        companyBankName: latest.companyBankName || inv.companyBankName || '',
        companyAccNo: latest.companyAccNo || inv.companyAccNo || '',
        companyBranch: latest.companyBranch || inv.companyBranch || '',
        companyIfsc: latest.companyIfsc || inv.companyIfsc || '',
        companyVat: latest.companyVat || inv.companyVat || '',
        companyCst: latest.companyCst || inv.companyCst || '',
        companyPan: latest.companyPan || inv.companyPan || '',
        deliveryNote: latest.deliveryNote || '',
        paymentTerms: latest.paymentTerms || '',
        supplierRef: latest.supplierRef || '',
        otherRef: latest.otherRef || '',
        buyerOrderNo: latest.buyerOrderNo || '',
        buyerOrderDate: latest.buyerOrderDate || '',
        despatchedThrough: latest.despatchedThrough || '',
        destination: latest.destination || '',
        termsOfDelivery: latest.termsOfDelivery || '',
      };
      updated = prev.map(i => (i.invoiceNumber === invoiceNumber ? upserted : i));
    }
    invoiceHistoryRef.current = updated;
    setInvoiceHistory(updated);
    persist('indimart_invoice_history', updated);
    if (fbEnabled) {
      if (deletedWhole) fsDeleteInvoice(invoiceNumber).catch(console.error);
      else if (upserted) fsSetInvoice(upserted).catch(console.error);
    }
    if (upserted) {
      syncPaymentToLead(updated, invoiceNumber, upserted);
      syncCustomerProfileFromInvoice(upserted);
    }
  }, [persist, fbEnabled, syncPaymentToLead, syncCustomerProfileFromInvoice]);

  // ── Settings ──────────────────────────────────────────────────────────────
  const saveSettings = useCallback((newSettings) => {
    setCompanySettings(newSettings);
    persist('indimart_settings', newSettings);
    if (fbEnabled) fsSetSettings(newSettings).catch(console.error);
  }, [persist, fbEnabled]);

  // ── GS helpers (kept for migration + backup + synced via Firebase /meta/app) ─
  const saveGsUrl = useCallback((url) => {
    const cleanUrl = String(url || '').trim();
    if (cleanUrl && !isValidAppsScriptUrl(cleanUrl)) {
      showBanner('❌ Invalid Apps Script URL. Must start with https://script.google.com/', 'error');
      return false;
    }
    setGsUrl(cleanUrl);
    if (fbEnabled) {
      fsSetMeta({ gsUrl: cleanUrl }).catch(console.error);
    }
    return true;
  }, [fbEnabled, showBanner]);

  const saveGsApiSecret = useCallback((secret) => {
    const cleanSecret = String(secret || '').trim();
    setGsApiSecret(cleanSecret);
    if (fbEnabled) {
      fsSetMeta({ gsApiSecret: cleanSecret }).catch(console.error);
    }
  }, [fbEnabled]);

  const toggleAutoSync = useCallback((enabled) => {
    setAutoSyncEnabled(enabled);
    if (fbEnabled) {
      fsSetMeta({ autoSyncEnabled: enabled }).catch(console.error);
    }
  }, [fbEnabled]);

  // ── Gmail → Firestore + Sheets Sync (auto on open/focus + 1-click manual) ─
  const syncGmailLeadsNow = useCallback(async ({ silent = false, force = false, customUrl = '', customSecret = '' } = {}) => {
    const targetUrl = String(customUrl || gsUrl || '').trim();
    const targetSecret = String(customSecret || gsApiSecret || '').trim();
    if (!targetUrl || !isValidAppsScriptUrl(targetUrl)) {
      if (!silent) {
        showBanner('⚠️ Set a valid Google Apps Script HTTPS URL in Settings once — it will save in Firebase automatically.', 'info');
      }
      return null;
    }

    const now = Date.now();
    if (gmailSyncInFlightRef.current && gmailSyncPromiseRef.current) {
      // If user explicitly tapped sync on mobile while a silent boot/resume sync is already running,
      // wait for that in-flight sync and show its outcome instead of dropping the tap.
      if (!force && silent) return null;
      if (!silent) showBanner('📧 Syncing Gmail leads...', 'info');
      const existingResult = await gmailSyncPromiseRef.current;
      if (!silent && existingResult) {
        if (existingResult.error) {
          showBanner('❌ Gmail sync failed: ' + existingResult.error, 'error');
        } else if (existingResult.synced > 0) {
          showBanner(`✅ Synced ${existingResult.synced} new lead(s) from Gmail (${existingResult.skipped} duplicates skipped).`, 'success');
        } else {
          showBanner(`📧 Gmail checked — all caught up (${existingResult.scanned || 0} scanned, ${existingResult.skipped || 0} skipped, 0 new).`, 'success');
        }
      }
      return existingResult;
    }
    if (!force && now - lastGmailAttemptRef.current < 60000) return null;

    gmailSyncInFlightRef.current = true;
    lastGmailAttemptRef.current = now;
    try { sessionStorage.setItem('indimart_last_gmail_sync_ts', String(now)); } catch { /* ignore */ }
    setGmailSyncing(true);
    if (force && !silent) {
      showBanner('📧 Checking Gmail for new leads...', 'info');
    }

    const runPromise = (async () => {
      try {
        const fbCfg = getFirebaseConfig();
        let idToken = '';
        try {
          const user = getCurrentUser();
          if (user && typeof user.getIdToken === 'function') {
            idToken = await user.getIdToken();
          }
        } catch { /* ignore */ }

        const res = await gsTriggerGmailSync(targetUrl, {
          projectId: fbCfg?.projectId || '',
          apiKey: fbCfg?.apiKey || '',
          sellerMobile: sellerMobileRef.current || '',
          apiSecret: targetSecret,
          idToken,
        });
        const summary = {
          timestamp: Date.now(),
          scanned: res.scanned || 0,
          synced: res.synced || 0,
          enriched: res.enriched || 0,
          skipped: res.skipped || 0,
          errors: res.errors || 0,
          lastError: res.lastError || '',
        };
        setLastGmailSync(summary);

        if (summary.synced > 0 && summary.errors > 0) {
          showBanner(`⚠️ Synced ${summary.synced} lead(s), but ${summary.errors} failed: ${summary.lastError || 'check Apps Script SyncLog'}`, 'warning');
        } else if (summary.synced > 0) {
          const repairedNote = summary.enriched > 0 ? `, ${summary.enriched} repaired` : '';
          showBanner(`✅ Synced ${summary.synced} new lead(s) from Gmail (${summary.skipped} skipped${repairedNote}).`, 'success');
        } else if (summary.enriched > 0) {
          showBanner(`✅ Repaired ${summary.enriched} incomplete lead(s) from Gmail.`, 'success');
        } else if (summary.errors > 0) {
          const errMsg = summary.lastError || `${summary.errors} lead(s) failed to save`;
          const errSummary = { ...summary, error: errMsg };
          setLastGmailSync(errSummary);
          if (!silent) {
            showBanner(`❌ Gmail sync error: ${errMsg}`, 'error');
          }
          return errSummary;
        } else if (!silent) {
          showBanner(`📧 Gmail checked — all caught up (${summary.scanned} scanned, ${summary.skipped} skipped, 0 new).`, 'success');
        }
        return summary;
      } catch (err) {
        const msg = String(err?.message || 'Unknown error');
        const isTransientNet = /failed to fetch|network|timed out|abort|load failed/i.test(msg);
        if (isTransientNet && silent) {
          // Allow rapid retry (10s) after mobile wake-up / transient radio reconnect failures
          lastGmailAttemptRef.current = Date.now() - 50000;
        }
        const failSummary = { timestamp: Date.now(), error: msg };
        setLastGmailSync(failSummary);
        if (!silent) {
          showBanner('❌ Gmail sync failed: ' + msg, 'error');
        }
        return failSummary;
      } finally {
        gmailSyncInFlightRef.current = false;
        gmailSyncPromiseRef.current = null;
        setGmailSyncing(false);
      }
    })();

    gmailSyncPromiseRef.current = runPromise;
    return runPromise;
  }, [gsUrl, gsApiSecret, showBanner]);

  const getNextInvoiceNumber = useCallback(async () => {
    const invoiceFormat = companySettings.invoiceFormat || 'standard';
    const invoicePrefix = (companySettings.invoicePrefix || '').trim();
    // Resolve financial year string
    const resolveFY = () => {
      const saved = companySettings.invoiceFinYear;
      if (saved && saved !== 'auto') return saved;
      const now = new Date(); const y = now.getFullYear(); const m = now.getMonth();
      return m >= 3
        ? `${String(y).slice(-2)}-${String(y+1).slice(-2)}`
        : `${String(y-1).slice(-2)}-${String(y).slice(-2)}`;
    };
    // Resolve start number override (for new financial year)
    const startOverride = parseInt(companySettings.invoiceStartNumber) || null;
    const buildNumber = (maxNum) => {
      const nextNumber = startOverride ? Math.max(startOverride, maxNum + 1) : (maxNum + 1);
      if (invoiceFormat === 'custom' && invoicePrefix) {
        return `${invoicePrefix}/${resolveFY()}/IN${nextNumber}`;
      }
      return `IN${nextNumber}`;
    };
    const localMax = (invoiceHistory || []).reduce((acc, inv) => {
      const m = String(inv?.invoiceNumber || '').match(/(\d+)$/);
      const n = m ? parseInt(m[1], 10) : 0;
      return n > acc ? n : acc;
    }, 100);
    if (fbEnabled) {
      if (metaLastInvoiceNumRef.current > 100) {
        return buildNumber(Math.max(metaLastInvoiceNumRef.current, localMax));
      }
      try {
        const maxNum = await fsGetMaxInvoiceNumber(localMax);
        return buildNumber(maxNum);
      } catch (e) {
        console.warn('fsGetMaxInvoiceNumber failed, falling back to local state:', e);
      }
    }
    // Fallback: derive from local state (offline / no Firebase)
    return generateInvoiceNumber(invoiceHistory, companySettings);
  }, [fbEnabled, invoiceHistory, companySettings]);

  const testConnection = useCallback(async (url, secret = gsApiSecret) => {
    try {
      if (!isValidAppsScriptUrl(url)) {
        throw new Error('URL must start with https://script.google.com/');
      }
      updateSyncStatus('syncing', 'Testing...');
      await gsTestConnection(url, secret);
      const fbCfg = getFirebaseConfig();
      if (fbCfg?.projectId) {
        gsSyncFirebaseConfig(url, fbCfg, companySettings.mobile || '', secret).catch(() => {});
      }
      updateSyncStatus('connected', 'GS Connected ✓');
      showBanner('✅ Google Sheets connection successful!', 'success');
      return true;
    } catch (err) {
      updateSyncStatus('error', 'GS connection failed');
      showBanner('❌ GS Connection failed: ' + err.message, 'error');
      return false;
    }
  }, [updateSyncStatus, showBanner, companySettings.mobile, gsApiSecret]);

  // pushToSheets: manual backup push (authenticated with idToken + timeout via gsSyncAll)
  const pushToSheets = useCallback(async () => {
    if (isSyncing || !gsUrl) return;
    if (!isValidAppsScriptUrl(gsUrl)) {
      showBanner('❌ Invalid Apps Script URL', 'error');
      return;
    }
    setIsSyncing(true);
    updateSyncStatus('syncing', 'Pushing to Google Sheets...');
    try {
      const fbCfg = getFirebaseConfig();
      await gsSyncAll(gsUrl, {
        apiSecret: gsApiSecret,
        leads,
        customers,
        customerNotes,
        products,
        settings: companySettings,
        invoices: invoiceHistory,
        templates: messageTemplates,
        firebaseConfig: fbCfg?.projectId ? { projectId: fbCfg.projectId, apiKey: fbCfg.apiKey || '' } : undefined,
      });
      setLastGsBackup({ status: 'synced', timestamp: Date.now(), error: '' });
      updateSyncStatus('connected', 'Synced ✓');
      showBanner(`✅ Pushed ${leads.length} leads, ${customers.length} customers & ${customerNotes.length} notes to Google Sheets.`, 'success');
    } catch (err) {
      updateSyncStatus('error', 'Push failed');
      showBanner('❌ Push failed: ' + err.message, 'error');
    } finally { setIsSyncing(false); }
  }, [isSyncing, gsUrl, gsApiSecret, leads, customers, customerNotes, products, companySettings, invoiceHistory, messageTemplates, updateSyncStatus, showBanner]);

  const clearLocalCache = useCallback(async () => {
    await purgeAllSensitiveBrowserCaches({ preserveSessionAuth: true });
    if (!fbEnabled) {
      setLeads([]); setCustomers([]); setCustomerNotes([]); setInvoiceHistory([]); setProducts([]); setMessageTemplates([]);
    }
    showBanner('🗑️ Browser cache & storage purged.', 'info');
  }, [showBanner, fbEnabled]);

  const importCompleteData = useCallback(async (rawData) => {
    if (!rawData || typeof rawData !== 'object') throw new Error('Invalid backup data');
    const data = sanitizeJsonObject(rawData);
    if (!data) throw new Error('Backup data rejected');

    // 1. Validate & update in-memory state
    if (Array.isArray(data.leads)) {
      setLeads(data.leads);
    }
    if (Array.isArray(data.customers)) {
      setCustomers(data.customers);
    }
    if (Array.isArray(data.customerNotes)) {
      setCustomerNotes(data.customerNotes);
    }
    if (Array.isArray(data.products)) {
      setProducts(data.products);
    }
    if (data.companySettings && typeof data.companySettings === 'object' && !Array.isArray(data.companySettings)) {
      setCompanySettings(s => ({ ...DEFAULT_SETTINGS, ...s, ...data.companySettings }));
    }
    if (Array.isArray(data.messageTemplates)) {
      setMessageTemplates(data.messageTemplates);
    }
    const mappedInvoices = Array.isArray(data.invoiceHistory)
      ? sanitizeInvoiceNumbers(data.invoiceHistory)
      : null;
    if (mappedInvoices) {
      setInvoiceHistory(mappedInvoices);
    }
    if (typeof data.gsUrl === 'string' && (!data.gsUrl || isValidAppsScriptUrl(data.gsUrl))) {
      setGsUrl(data.gsUrl);
    }

    // 2. If Firebase is active, batch-sync all imported data to Firestore
    if (fbEnabled) {
      showBanner('Syncing imported data to Firebase...', 'info');
      try {
        await fsMigrateAll({
          leads: Array.isArray(data.leads) ? data.leads.filter(l => l && l.id) : [],
          customers: Array.isArray(data.customers) ? data.customers.filter(c => c && c.id) : [],
          customerNotes: Array.isArray(data.customerNotes) ? data.customerNotes.filter(n => n && n.id) : [],
          invoices: mappedInvoices ? mappedInvoices.filter(inv => inv && inv.invoiceNumber) : [],
          products: Array.isArray(data.products) ? data.products.filter(p => p && p.id) : [],
          templates: Array.isArray(data.messageTemplates) ? data.messageTemplates.filter(t => t && t.id) : [],
          settings: (data.companySettings && typeof data.companySettings === 'object') ? data.companySettings : null,
        });
        showBanner('✅ Backup restored & synced to Firebase!', 'success');
      } catch (err) {
        showBanner('⚠️ In-memory restore succeeded, but Firebase sync failed: ' + err.message, 'warning');
      }
    } else {
      showBanner('✅ Backup restored to active session!', 'success');
    }
  }, [fbEnabled, showBanner]);

  // ── Auto GS backup (debounced 60s on local mutations — avoids JSON.stringify on every render) ─
  useEffect(() => {
    const dataReady = !fbEnabled || (leadsLoaded && customersLoaded && customerNotesLoaded && invoicesLoaded && catalogLoaded);
    if (!dataReady) return;

    const urlJustConfigured = gsUrl && gsUrl !== prevGsUrlForBackupRef.current;
    prevGsUrlForBackupRef.current = gsUrl;

    if (dataRevision === 0 && !urlJustConfigured) return;
    if (dataRevision === mirroredRevisionRef.current && !urlJustConfigured) return;

    if (!autoSyncEnabled || !gsUrl || !isValidAppsScriptUrl(gsUrl)) return;
    const t = setTimeout(() => {
      mirroredRevisionRef.current = dataRevision;
      gsBackup();
    }, 60000);
    return () => clearTimeout(t);
  }, [fbEnabled, leadsLoaded, customersLoaded, customerNotesLoaded, invoicesLoaded, catalogLoaded, autoSyncEnabled, gsUrl, dataRevision, gsBackup]);

  // Flush any pending Sheets backup cleanly when switching away or closing tab
  useEffect(() => {
    const flushNow = () => {
      if (autoSyncRef.current && isValidAppsScriptUrl(gsUrlRef.current)) {
        flushGsBackupNow(gsUrlRef.current);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flushNow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushNow);
    };
  }, []);

  // ── Automatically push Firebase Project ID & seller mobile to Apps Script ──
  useEffect(() => {
    if (!gsUrl || !fbEnabled || !isValidAppsScriptUrl(gsUrl)) return;
    const fbCfg = getFirebaseConfig();
    if (!fbCfg?.projectId) return;
    const sig = `${gsUrl}|${fbCfg.projectId}|${fbCfg.apiKey || ''}|${companySettings.mobile || ''}|${gsApiSecret}`;
    if (lastFbSyncedSigRef.current === sig) return;
    gsSyncFirebaseConfig(gsUrl, fbCfg, companySettings.mobile || '', gsApiSecret)
      .then(() => { lastFbSyncedSigRef.current = sig; })
      .catch(() => {});
  }, [gsUrl, gsApiSecret, fbEnabled, companySettings.mobile]);

  // ── Auto-sync Gmail leads on app open (cooldown-gated), tab focus & 10-min interval ──
  useEffect(() => {
    if (!gsUrl || !fbEnabled || !authUser) return;

    const GMAIL_AUTO_COOLDOWN_MS = 5 * 60 * 1000;
    const GMAIL_POLL_INTERVAL_MS = 10 * 60 * 1000;

    // Only run boot sync if not synced in the last 5 minutes (prevents F5/unlock read bursts)
    const bootTimer = setTimeout(() => {
      if (Date.now() - lastGmailAttemptRef.current >= GMAIL_AUTO_COOLDOWN_MS) {
        syncGmailLeadsNow({ silent: true });
      }
    }, 1500);

    // Check when returning to tab, resuming mobile PWA, or regaining network connectivity
    let resumeTimer = null;
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        if (resumeTimer) clearTimeout(resumeTimer);
        resumeTimer = setTimeout(() => {
          if (Date.now() - lastGmailAttemptRef.current >= GMAIL_AUTO_COOLDOWN_MS) {
            syncGmailLeadsNow({ silent: true });
          }
        }, 700);
      }
    };
    const handleOnline = () => {
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        if (Date.now() - lastGmailAttemptRef.current >= GMAIL_AUTO_COOLDOWN_MS) {
          syncGmailLeadsNow({ silent: true });
        }
      }, 1000);
    };
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnline);

    // Background foreground poll every 10 minutes while visible (Apps Script trigger handles 5-min server-side checks)
    const pollInterval = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastGmailAttemptRef.current >= GMAIL_AUTO_COOLDOWN_MS) {
        syncGmailLeadsNow({ silent: true });
      }
    }, GMAIL_POLL_INTERVAL_MS);

    return () => {
      clearTimeout(bootTimer);
      if (resumeTimer) clearTimeout(resumeTimer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnline);
      clearInterval(pollInterval);
    };
  }, [gsUrl, fbEnabled, authUser, syncGmailLeadsNow]);

  // ── Integrity Audit & Bulk Repair (Cross-Linked Invoices, Merged Leads, Split Enquiries) ──
  const applyIntegrityRepairs = useCallback(async (plan = {}) => {
    const {
      leadUpdates = [],
      invoiceUpdates = [],
      customerUpdates = [],
      splitNewLeads = [],
      deletedLeadIds = [],
    } = plan;

    const deletedSet = new Set(deletedLeadIds);
    const createdLeads = [];

    if (fbEnabled) {
      if (leadUpdates.length > 0) {
        await fsBatchUpdateLeads(
          leadUpdates
            .filter(l => l && (l._fsId || l.id))
            .map(l => ({ id: l._fsId || l.id, data: { ...l, id: l.id || l._fsId } }))
        );
      }
      if (invoiceUpdates.length > 0) {
        await fsBatchSetInvoices(invoiceUpdates);
      }
      if (customerUpdates.length > 0) {
        await Promise.all(
          customerUpdates
            .filter(c => c && (c.id || c._fsId || c.customerName || c.name))
            .map(c => fsSetCustomer({
              ...c,
              id: c.id || c._fsId,
              customerName: c.customerName || c.name || 'Customer',
            }))
        );
      }
      for (const rawSplit of splitNewLeads) {
        const minNum = Math.max(nextLeadNumRef.current || 1, 1);
        const createdRes = await fsCreateLeadSafe(rawSplit, minNum);
        const savedLead = createdRes?.data || (createdRes?.id ? createdRes : null);
        const newId = createdRes?.id || savedLead?.id;
        const numVal = parseInt(String(newId || '').replace(/^IM/i, ''), 10);
        if (!isNaN(numVal) && numVal + 1 > nextLeadNumRef.current) {
          nextLeadNumRef.current = numVal + 1;
        }
        if (savedLead) createdLeads.push(savedLead);
      }
      if (deletedLeadIds.length > 0) {
        await Promise.all(deletedLeadIds.map(id => fsDeleteLead(id)));
      }
    } else {
      let localMax = (leadsRef.current || []).filter(l => l?.id?.startsWith('IM'))
        .map(l => parseInt(l.id.replace('IM', ''), 10)).filter(n => !isNaN(n)).sort((a, b) => b - a)[0] || 0;
      for (const rawSplit of splitNewLeads) {
        localMax = Math.max(localMax + 1, nextLeadNumRef.current || 1);
        nextLeadNumRef.current = localMax + 1;
        createdLeads.push({
          ...rawSplit,
          id: 'IM' + String(localMax).padStart(3, '0'),
        });
      }
    }

    if (leadUpdates.length > 0 || createdLeads.length > 0 || deletedSet.size > 0) {
      const leadUpdateMap = new Map(leadUpdates.filter(l => l?.id).map(l => [l.id, l]));
      setLeads(prev => {
        const base = prev
          .filter(l => l?.id && !deletedSet.has(l.id))
          .map(l => leadUpdateMap.get(l.id) || l);
        const existingIds = new Set(base.map(l => l.id));
        const toAdd = createdLeads.filter(l => l?.id && !existingIds.has(l.id));
        const updated = [...base, ...toAdd];
        leadsRef.current = updated;
        persist('indimart_leads', updated);
        return updated;
      });
    }

    if (invoiceUpdates.length > 0) {
      const invUpdateMap = new Map(invoiceUpdates.filter(inv => inv?.invoiceNumber).map(inv => [inv.invoiceNumber, inv]));
      setInvoiceHistory(prev => {
        const updated = prev.filter(Boolean).map(inv => invUpdateMap.get(inv.invoiceNumber) || inv);
        invoiceHistoryRef.current = updated;
        persist('indimart_invoices', updated);
        return updated;
      });
    }

    if (customerUpdates.length > 0) {
      const custKey = c => c?.id || c?._fsId || '';
      const custUpdateMap = new Map(customerUpdates.filter(c => custKey(c)).map(c => [custKey(c), c]));
      setCustomers(prev => {
        const base = prev.filter(Boolean).map(c => custUpdateMap.get(custKey(c)) || c);
        const existingIds = new Set(base.map(c => custKey(c)).filter(Boolean));
        const extra = customerUpdates.filter(c => custKey(c) && !existingIds.has(custKey(c)));
        const updated = [...base, ...extra];
        customersRef.current = updated;
        persist('indimart_customers', updated);
        return updated;
      });
    }

    showBanner(
      `✅ Applied repairs: ${leadUpdates.length} leads, ${invoiceUpdates.length} invoices, ${createdLeads.length} split leads` +
      (deletedLeadIds.length ? `, ${deletedLeadIds.length} duplicate removed` : ''),
      'success'
    );

    return {
      updatedLeads: leadUpdates.length,
      updatedInvoices: invoiceUpdates.length,
      updatedCustomers: customerUpdates.length,
      createdLeads,
      deletedLeads: deletedLeadIds.length,
    };
  }, [fbEnabled, persist, showBanner]);

  const saveCustomerProfile = useCallback(async (profileData = {}) => {
    const rawContactInput = String(profileData.contact ?? '').trim();
    if (rawContactInput && !isValidContactPhone(rawContactInput)) {
      throw new Error('Please enter a valid phone number (at least 7 digits)');
    }
    const validPhone = rawContactInput ? normalizeContact(rawContactInput) : '';
    const prevRawContact = String(profileData.previousContact ?? '').trim();
    const prevValidPhone = isValidContactPhone(prevRawContact) ? normalizeContact(prevRawContact) : '';
    const cleanName = String(profileData.customerName || profileData.name || '').trim();

    const prevCustomers = customersRef.current;
    const requestedOldId = (profileData.previousCustomerId || profileData.id || '').trim();
    const validRequestedOldId = requestedOldId && !/^c_0+$/.test(requestedOldId) ? requestedOldId : '';

    const sourceCust = (validRequestedOldId ? prevCustomers.find(c => c.id === validRequestedOldId) : null)
      || (prevValidPhone ? prevCustomers.find(c => isValidContactPhone(c?.contact) && normalizeContact(c.contact) === prevValidPhone) : null)
      || null;

    const oldPhone = prevValidPhone
      || (isValidContactPhone(sourceCust?.contact) ? normalizeContact(sourceCust.contact) : '');
    const oldCustomerId = sourceCust?.id
      || validRequestedOldId
      || getCustomerProfileId({ contact: oldPhone, customerName: cleanName });

    const phoneChanged = Boolean(validPhone && oldPhone && validPhone !== oldPhone);
    const assignedPhoneFirstTime = Boolean(validPhone && !oldPhone);

    const computedTargetId = validPhone
      ? getCustomerProfileId({ contact: validPhone, customerName: cleanName })
      : (oldCustomerId || getCustomerProfileId({ contact: '', customerName: cleanName }));
    if (!computedTargetId) throw new Error('Customer name or valid phone number required');

    const targetCust = prevCustomers.find(c => c.id === computedTargetId)
      || (validPhone ? prevCustomers.find(c => isValidContactPhone(c?.contact) && normalizeContact(c.contact) === validPhone) : null)
      || null;

    const finalId = targetCust?.id || computedTargetId;
    const isMergingDistinctProfile = Boolean(targetCust && sourceCust && targetCust.id !== sourceCust.id);
    const baseCust = targetCust || sourceCust;

    // Detect if another existing account (invoices/leads/customers/notes) already uses the new phone number
    const existingTargetActivity = (phoneChanged || assignedPhoneFirstTime) && (
      Boolean(targetCust && targetCust.id !== sourceCust?.id)
      || leadsRef.current.some(l => isValidContactPhone(l?.contact) && normalizeContact(l.contact) === validPhone)
      || invoiceHistoryRef.current.some(inv => {
        const rawC = inv?.customerContact || inv?.contact || '';
        return isValidContactPhone(rawC) && normalizeContact(rawC) === validPhone;
      })
    );

    const pickMergedField = (incomingVal, targetVal, sourceVal = '') => {
      const inc = incomingVal !== undefined ? String(incomingVal).trim() : undefined;
      if (isMergingDistinctProfile || (existingTargetActivity && targetCust)) {
        return String(targetVal || inc || sourceVal || '').trim();
      }
      if (inc !== undefined) return inc;
      return String(targetVal || sourceVal || '').trim();
    };

    const mergedPrices = mergeProductPrices(
      targetCust?.productPrices || [],
      sourceCust && sourceCust.id !== targetCust?.id ? (sourceCust.productPrices || []) : []
    );
    const mergedRemovedKeys = Array.from(new Set([
      ...(targetCust?.removedProductPriceKeys || []),
      ...(sourceCust && sourceCust.id !== targetCust?.id ? (sourceCust.removedProductPriceKeys || []) : []),
    ]));

    const nextCustomer = {
      ...(baseCust || {}),
      id: finalId,
      customerName: (isMergingDistinctProfile && targetCust?.customerName && !isGenericBuyerName(targetCust.customerName))
        ? targetCust.customerName
        : (cleanName || baseCust?.customerName || 'Customer'),
      contact: validPhone || baseCust?.contact || '',
      city: pickMergedField(profileData.city, targetCust?.city, sourceCust?.city),
      state: pickMergedField(profileData.state, targetCust?.state, sourceCust?.state),
      gst: pickMergedField(
        profileData.gst !== undefined ? String(profileData.gst).toUpperCase() : undefined,
        targetCust?.gst,
        sourceCust?.gst
      ).toUpperCase(),
      email: pickMergedField(profileData.email, targetCust?.email, sourceCust?.email),
      address: pickMergedField(profileData.address, targetCust?.address, sourceCust?.address),
      companyName: pickMergedField(profileData.companyName, targetCust?.companyName, sourceCust?.companyName),
      notes: pickMergedField(profileData.notes, targetCust?.notes, sourceCust?.notes),
      salesPerson: pickMergedField(profileData.salesPerson, targetCust?.salesPerson, sourceCust?.salesPerson),
      productPrices: mergedPrices,
      removedProductPriceKeys: mergedRemovedKeys,
      updatedAt: new Date().toISOString(),
    };

    // Update customers state (remove stale source doc if ID changed / merged)
    const staleSourceId = sourceCust && sourceCust.id !== nextCustomer.id ? sourceCust.id : null;
    const filteredCustomers = prevCustomers.filter(c => c.id !== nextCustomer.id && c.id !== staleSourceId);
    const nextCustomers = [...filteredCustomers, nextCustomer];
    customersRef.current = nextCustomers;
    setCustomers(nextCustomers);
    persist('indimart_customers', nextCustomers);
    if (fbEnabled) {
      await fsSetCustomer(nextCustomer);
      if (staleSourceId) {
        await fsDeleteCustomer(staleSourceId).catch(console.error);
      }
    }

    // Re-assign phone on matching invoices & backfill missing city/state/gst
    let updatedInvoicesCount = 0;
    if (validPhone && (phoneChanged || assignedPhoneFirstTime)) {
      const changedInvoices = [];
      const nextInvoices = invoiceHistoryRef.current.map(inv => {
        if (!inv) return inv;
        const rawC = inv.customerContact || inv.contact || '';
        const invPhone = isValidContactPhone(rawC) ? normalizeContact(rawC) : '';
        const matchesOld = Boolean(oldPhone && invPhone === oldPhone);
        const matchesNameless = Boolean(
          assignedPhoneFirstTime && !invPhone && cleanName && !isGenericBuyerName(cleanName)
          && String(inv.customerName || '').trim().toLowerCase() === cleanName.toLowerCase()
        );
        if (!matchesOld && !matchesNameless) return inv;

        updatedInvoicesCount++;
        const updatedVersions = Array.isArray(inv.versions)
          ? inv.versions.map(v => ({
            ...v,
            customerContact: validPhone,
            ...(v.customerCity ? {} : (nextCustomer.city ? { customerCity: nextCustomer.city } : {})),
            ...(v.customerState ? {} : (nextCustomer.state ? { customerState: nextCustomer.state } : {})),
            ...(v.customerGst ? {} : (nextCustomer.gst ? { customerGst: nextCustomer.gst } : {})),
          }))
          : inv.versions;

        const nextInv = {
          ...inv,
          customerContact: validPhone,
          ...(inv.contact !== undefined ? { contact: validPhone } : {}),
          ...(inv.customerCity ? {} : (nextCustomer.city ? { customerCity: nextCustomer.city } : {})),
          ...(inv.customerState ? {} : (nextCustomer.state ? { customerState: nextCustomer.state } : {})),
          ...(inv.customerGst ? {} : (nextCustomer.gst ? { customerGst: nextCustomer.gst } : {})),
          versions: updatedVersions,
          updatedAt: new Date().toISOString(),
        };
        changedInvoices.push(nextInv);
        return nextInv;
      });

      if (changedInvoices.length > 0) {
        invoiceHistoryRef.current = nextInvoices;
        setInvoiceHistory(nextInvoices);
        persist('indimart_invoices', nextInvoices);
        if (fbEnabled) {
          await fsBatchSetInvoices(changedInvoices).catch(console.error);
        }
      }
    }

    // Re-assign phone on matching leads & backfill missing city/state/gst
    let updatedLeadsCount = 0;
    if (validPhone || cleanName) {
      const leadBatch = [];
      const nextLeads = leadsRef.current.map(l => {
        const lPhone = isValidContactPhone(l?.contact) ? normalizeContact(l.contact) : '';
        const matchesOld = Boolean(oldPhone && lPhone === oldPhone && phoneChanged);
        const matchesNameless = Boolean(
          assignedPhoneFirstTime && !lPhone && cleanName && !isGenericBuyerName(cleanName)
          && String(l?.customerName || '').trim().toLowerCase() === cleanName.toLowerCase()
        );
        const matchesTarget = Boolean(
          (validPhone && lPhone === validPhone)
          || (!validPhone && !lPhone && cleanName && String(l?.customerName || '').trim().toLowerCase() === cleanName.toLowerCase())
        );

        if (!matchesOld && !matchesNameless && !matchesTarget) return l;

        const patch = {};
        if ((matchesOld || matchesNameless) && validPhone && lPhone !== validPhone) {
          patch.contact = validPhone;
          updatedLeadsCount++;
        }
        if (nextCustomer.city && !l.city) patch.city = nextCustomer.city;
        if (nextCustomer.state && !l.state) patch.state = nextCustomer.state;
        if (nextCustomer.gst && !l.gst) patch.gst = nextCustomer.gst;
        if (nextCustomer.email && !l.email) patch.email = nextCustomer.email;
        if (Object.keys(patch).length === 0) return l;
        leadBatch.push({ id: l.id, data: patch });
        return { ...l, ...patch };
      });
      if (leadBatch.length > 0) {
        leadsRef.current = nextLeads;
        setLeads(nextLeads);
        persist('indimart_leads', nextLeads);
        if (fbEnabled) {
          await fsBatchUpdateLeads(leadBatch).catch(console.error);
        }
      }
    }

    // Re-assign / merge customerNotes when phone or customerId changed
    let updatedNotesCount = 0;
    if (validPhone && (phoneChanged || assignedPhoneFirstTime || (oldCustomerId && oldCustomerId !== nextCustomer.id))) {
      const currentNotes = customerNotesRef.current;
      const targetPadId = `pad_${nextCustomer.id}`.slice(0, 96);
      const oldPadId = oldCustomerId ? `pad_${oldCustomerId}`.slice(0, 96) : '';
      const existingTargetPad = currentNotes.find(n => n && n.id === targetPadId);

      const notesToSave = [];
      const noteIdsToDelete = new Set();
      let workingNotes = [...currentNotes];

      currentNotes.forEach(note => {
        if (!note) return;
        const notePhone = isValidContactPhone(note.contact) ? normalizeContact(note.contact) : '';
        const matchesOldNote = Boolean(
          (oldCustomerId && note.customerId === oldCustomerId && oldCustomerId !== nextCustomer.id)
          || (oldPhone && notePhone === oldPhone)
          || (oldPadId && note.id === oldPadId && oldPadId !== targetPadId)
        );
        if (!matchesOldNote) return;

        updatedNotesCount++;
        if ((note.noteType === 'scratchpad' || String(note.id || '').startsWith('pad_')) && note.id !== targetPadId) {
          const oldContent = String(note.content || '').trim();
          if (oldContent) {
            const baseTarget = notesToSave.find(n => n.id === targetPadId) || existingTargetPad;
            if (baseTarget) {
              const baseContent = String(baseTarget.content || '').trim();
              const mergedContent = (!baseContent || baseContent === oldContent)
                ? (baseContent || oldContent)
                : (baseContent.includes(oldContent) ? baseContent : `${baseContent}\n\n---\n${oldContent}`);
              const mergedPad = {
                ...baseTarget,
                customerId: nextCustomer.id,
                customerName: nextCustomer.customerName,
                contact: validPhone,
                content: mergedContent,
                updatedAt: new Date().toISOString(),
              };
              const idx = notesToSave.findIndex(n => n.id === targetPadId);
              if (idx >= 0) notesToSave[idx] = mergedPad;
              else notesToSave.push(mergedPad);
              workingNotes = workingNotes.map(n => (n.id === targetPadId ? mergedPad : n));
            } else {
              const movedPad = {
                ...note,
                id: targetPadId,
                customerId: nextCustomer.id,
                customerName: nextCustomer.customerName,
                contact: validPhone,
                updatedAt: new Date().toISOString(),
              };
              notesToSave.push(movedPad);
              workingNotes = [movedPad, ...workingNotes];
            }
          }
          noteIdsToDelete.add(note.id);
        } else {
          const movedNote = {
            ...note,
            customerId: nextCustomer.id,
            customerName: nextCustomer.customerName,
            contact: validPhone,
            updatedAt: new Date().toISOString(),
          };
          notesToSave.push(movedNote);
          workingNotes = workingNotes.map(n => (n.id === note.id ? movedNote : n));
        }
      });

      if (noteIdsToDelete.size > 0) {
        workingNotes = workingNotes.filter(n => !noteIdsToDelete.has(n.id));
      }

      if (notesToSave.length > 0 || noteIdsToDelete.size > 0) {
        customerNotesRef.current = workingNotes;
        setCustomerNotes(workingNotes);
        persist('indimart_customer_notes', workingNotes);
        if (fbEnabled) {
          for (const n of notesToSave) {
            await fsSetCustomerNote(n).catch(console.error);
          }
          for (const delId of noteIdsToDelete) {
            await fsDeleteCustomerNote(delId).catch(console.error);
          }
        }
      }
    }

    return {
      ...nextCustomer,
      _mergeMeta: {
        mergedExisting: Boolean(existingTargetActivity),
        phoneChanged: Boolean(phoneChanged || assignedPhoneFirstTime),
        updatedLeadsCount,
        updatedInvoicesCount,
        updatedNotesCount,
      },
    };
  }, [persist, fbEnabled]);

  // ── Customer Notes (Notepad Scratchpad + Discussion Entries) ────────────────
  const saveCustomerScratchpad = useCallback(async ({ customerId = '', contact = '', customerName = '', city = '', state = '', content = '' } = {}) => {
    const validPhone = isValidContactPhone(contact) ? normalizeContact(contact) : '';
    const cleanName = String(customerName || '').trim();
    const resolvedCustomerId = (customerId && !/^c_0+$/.test(customerId))
      ? customerId
      : getCustomerProfileId({ contact: validPhone, customerName: cleanName });
    if (!resolvedCustomerId) throw new Error('Customer identifier required');

    const padId = `pad_${resolvedCustomerId}`.slice(0, 96);
    const trimmed = String(content || '').trim();
    const existing = customerNotesRef.current.find(n => n && n.id === padId);

    if (!trimmed) {
      if (!existing) return null;
      const nextNotes = customerNotesRef.current.filter(n => n.id !== padId);
      customerNotesRef.current = nextNotes;
      setCustomerNotes(nextNotes);
      persist('indimart_customer_notes', nextNotes);
      if (fbEnabled) {
        await fsDeleteCustomerNote(padId);
      }
      return null;
    }

    const nowIso = new Date().toISOString();
    const nextDoc = {
      ...(existing || {}),
      id: padId,
      customerId: resolvedCustomerId,
      customerName: cleanName || existing?.customerName || 'Customer',
      contact: validPhone || existing?.contact || '',
      city: String(city || existing?.city || '').trim(),
      state: String(state || existing?.state || '').trim(),
      noteType: 'scratchpad',
      category: 'General',
      productName: '',
      title: 'Quick Notepad',
      content: String(content || '').trimEnd(),
      pinned: true,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
      timestamp: Date.now(),
    };

    const nextNotes = existing
      ? customerNotesRef.current.map(n => (n.id === padId ? nextDoc : n))
      : [nextDoc, ...customerNotesRef.current];
    customerNotesRef.current = nextNotes;
    setCustomerNotes(nextNotes);
    persist('indimart_customer_notes', nextNotes);
    if (fbEnabled) {
      await fsSetCustomerNote(nextDoc);
    }
    return nextDoc;
  }, [persist, fbEnabled]);

  const saveCustomerNote = useCallback(async ({
    id = '',
    customerId = '',
    contact = '',
    customerName = '',
    city = '',
    state = '',
    category = 'Discussion',
    productName = '',
    title = '',
    content = '',
    pinned = false,
  } = {}) => {
    const validPhone = isValidContactPhone(contact) ? normalizeContact(contact) : '';
    const cleanName = String(customerName || '').trim();
    const resolvedCustomerId = (customerId && !/^c_0+$/.test(customerId))
      ? customerId
      : getCustomerProfileId({ contact: validPhone, customerName: cleanName });
    if (!resolvedCustomerId) throw new Error('Customer identifier required');

    const cleanContent = String(content || '').trim();
    if (!cleanContent) throw new Error('Note content cannot be empty');

    const nowTs = Date.now();
    const nowIso = new Date(nowTs).toISOString();
    const existing = id ? customerNotesRef.current.find(n => n && n.id === id) : null;
    const noteId = existing?.id || id || `cn_${nowTs}_${Math.random().toString(36).slice(2, 7)}`;

    const nextNote = {
      ...(existing || {}),
      id: noteId,
      customerId: resolvedCustomerId,
      customerName: cleanName || existing?.customerName || 'Customer',
      contact: validPhone || existing?.contact || '',
      city: String(city || existing?.city || '').trim(),
      state: String(state || existing?.state || '').trim(),
      noteType: 'discussion',
      category: String(category || 'Discussion').trim() || 'Discussion',
      productName: String(productName || '').trim(),
      title: String(title || '').trim(),
      content: cleanContent,
      pinned: Boolean(pinned),
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
      timestamp: existing?.timestamp || nowTs,
    };

    const nextNotes = existing
      ? customerNotesRef.current.map(n => (n.id === noteId ? nextNote : n))
      : [nextNote, ...customerNotesRef.current];
    customerNotesRef.current = nextNotes;
    setCustomerNotes(nextNotes);
    persist('indimart_customer_notes', nextNotes);
    if (fbEnabled) {
      await fsSetCustomerNote(nextNote);
    }
    return nextNote;
  }, [persist, fbEnabled]);

  const deleteCustomerNote = useCallback(async (id) => {
    if (!id) return;
    const nextNotes = customerNotesRef.current.filter(n => n && n.id !== id);
    customerNotesRef.current = nextNotes;
    setCustomerNotes(nextNotes);
    persist('indimart_customer_notes', nextNotes);
    if (fbEnabled) {
      await fsDeleteCustomerNote(id);
    }
  }, [persist, fbEnabled]);

  const togglePinCustomerNote = useCallback(async (id) => {
    const existing = customerNotesRef.current.find(n => n && n.id === id);
    if (!existing) return null;
    const updated = {
      ...existing,
      pinned: !existing.pinned,
      updatedAt: new Date().toISOString(),
    };
    const nextNotes = customerNotesRef.current.map(n => (n.id === id ? updated : n));
    customerNotesRef.current = nextNotes;
    setCustomerNotes(nextNotes);
    persist('indimart_customer_notes', nextNotes);
    if (fbEnabled) {
      await fsSetCustomerNote(updated);
    }
    return updated;
  }, [persist, fbEnabled]);

  const batchAssignSalesPerson = useCallback(async ({
    invoiceNumbers = [],
    salesPerson = '',
    linkMatchingLeadsAndCustomers = true,
  } = {}) => {
    const cleanSp = String(salesPerson || '').trim();
    const invSet = new Set((Array.isArray(invoiceNumbers) ? invoiceNumbers : []).filter(Boolean));
    if (invSet.size === 0) return { updatedInvoices: 0 };

    const changedInvoices = [];
    const nextInvoices = invoiceHistoryRef.current.map(inv => {
      if (!inv || !invSet.has(inv.invoiceNumber)) return inv;
      const versions = Array.isArray(inv.versions) && inv.versions.length > 0
        ? inv.versions.map((v, idx) => (idx === inv.versions.length - 1 ? { ...v, salesPerson: cleanSp } : v))
        : inv.versions;
      const nextInv = { ...inv, salesPerson: cleanSp, versions, updatedAt: new Date().toISOString() };
      changedInvoices.push(nextInv);
      return nextInv;
    });

    if (changedInvoices.length > 0) {
      invoiceHistoryRef.current = nextInvoices;
      setInvoiceHistory(nextInvoices);
      persist('indimart_invoice_history', nextInvoices);
      if (fbEnabled) {
        await fsBatchSetInvoices(changedInvoices).catch(console.error);
      }
      if (cleanSp && linkMatchingLeadsAndCustomers) {
        const leadBatch = [];
        const matchedPhones = new Set();
        const nextLeads = leadsRef.current.map(l => {
          const matchedInv = changedInvoices.find(inv => getLeadForInvoice(inv, [l])?.id === l.id);
          if (!matchedInv) return l;
          const p = isValidContactPhone(l.contact) ? normalizeContact(l.contact) : '';
          if (p) matchedPhones.add(p);
          if (String(l.salesPerson || '').trim()) return l;
          leadBatch.push({ id: l.id, data: { salesPerson: cleanSp } });
          return { ...l, salesPerson: cleanSp };
        });
        if (leadBatch.length > 0) {
          leadsRef.current = nextLeads;
          setLeads(nextLeads);
          persist('indimart_leads', nextLeads);
          if (fbEnabled) await fsBatchUpdateLeads(leadBatch).catch(console.error);
        }

        changedInvoices.forEach(inv => {
          const p = isValidContactPhone(inv.customerContact || inv.contact) ? normalizeContact(inv.customerContact || inv.contact) : '';
          if (p) matchedPhones.add(p);
        });
        if (matchedPhones.size > 0) {
          const changedCusts = [];
          const nextCusts = customersRef.current.map(c => {
            const cp = isValidContactPhone(c?.contact) ? normalizeContact(c.contact) : '';
            if (!cp || !matchedPhones.has(cp) || String(c.salesPerson || '').trim()) return c;
            const upd = { ...c, salesPerson: cleanSp, updatedAt: new Date().toISOString() };
            changedCusts.push(upd);
            return upd;
          });
          if (changedCusts.length > 0) {
            customersRef.current = nextCusts;
            setCustomers(nextCusts);
            persist('indimart_customers', nextCusts);
            if (fbEnabled) {
              for (const cu of changedCusts) {
                await fsSetCustomer(cu).catch(console.error);
              }
            }
          }
        }
      }
    }
    return { updatedInvoices: changedInvoices.length };
  }, [persist, fbEnabled]);

  const renameSalesPersonRecords = useCallback(async (oldName, newName) => {
    const oldClean = String(oldName || '').trim();
    const newClean = String(newName || '').trim();
    if (!oldClean || !newClean || oldClean.toLowerCase() === newClean.toLowerCase()) return { invoices: 0, leads: 0, customers: 0 };
    const oldLower = oldClean.toLowerCase();

    const changedInvoices = [];
    const nextInvoices = invoiceHistoryRef.current.map(inv => {
      if (!inv) return inv;
      const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const topSp = String(inv.salesPerson || '').trim().toLowerCase();
      const verSp = String(latest?.salesPerson || '').trim().toLowerCase();
      if (topSp !== oldLower && verSp !== oldLower) return inv;
      const versions = Array.isArray(inv.versions)
        ? inv.versions.map(v => (String(v?.salesPerson || '').trim().toLowerCase() === oldLower ? { ...v, salesPerson: newClean } : v))
        : inv.versions;
      const nextInv = { ...inv, salesPerson: newClean, versions, updatedAt: new Date().toISOString() };
      changedInvoices.push(nextInv);
      return nextInv;
    });
    if (changedInvoices.length > 0) {
      invoiceHistoryRef.current = nextInvoices;
      setInvoiceHistory(nextInvoices);
      persist('indimart_invoice_history', nextInvoices);
      if (fbEnabled) await fsBatchSetInvoices(changedInvoices).catch(console.error);
    }

    const leadBatch = [];
    const nextLeads = leadsRef.current.map(l => {
      if (String(l?.salesPerson || '').trim().toLowerCase() !== oldLower) return l;
      leadBatch.push({ id: l.id, data: { salesPerson: newClean } });
      return { ...l, salesPerson: newClean };
    });
    if (leadBatch.length > 0) {
      leadsRef.current = nextLeads;
      setLeads(nextLeads);
      persist('indimart_leads', nextLeads);
      if (fbEnabled) await fsBatchUpdateLeads(leadBatch).catch(console.error);
    }

    const changedCusts = [];
    const nextCusts = customersRef.current.map(c => {
      if (String(c?.salesPerson || '').trim().toLowerCase() !== oldLower) return c;
      const upd = { ...c, salesPerson: newClean, updatedAt: new Date().toISOString() };
      changedCusts.push(upd);
      return upd;
    });
    if (changedCusts.length > 0) {
      customersRef.current = nextCusts;
      setCustomers(nextCusts);
      persist('indimart_customers', nextCusts);
      if (fbEnabled) {
        for (const cu of changedCusts) {
          await fsSetCustomer(cu).catch(console.error);
        }
      }
    }

    return { invoices: changedInvoices.length, leads: leadBatch.length, customers: changedCusts.length };
  }, [persist, fbEnabled]);

  // Monitor online/offline transitions & flush queued Firestore offline writes on reconnect
  useEffect(() => {
    const onOffline = () => {
      setIsOnline(false);
      const total = pendingLeadsWritesRef.current + pendingInvoicesWritesRef.current;
      wasOfflineWithQueueRef.current = true;
      updateSyncStatus('offline', total > 0 ? `Offline (${total} queued)` : 'Offline Mode');
    };
    const onOnline = async () => {
      setIsOnline(true);
      if (!fbEnabled || !authUser) return;
      const total = pendingLeadsWritesRef.current + pendingInvoicesWritesRef.current;
      if (total > 0 || wasOfflineWithQueueRef.current) {
        updateSyncStatus('syncing', total > 0 ? `Syncing ${total}...` : 'Reconnecting...');
        try {
          await fsWaitForPendingWrites();
          pendingLeadsWritesRef.current = 0;
          pendingInvoicesWritesRef.current = 0;
          setPendingSyncCount(0);
          updateSyncStatus('connected', 'Live ✓');
          if (total > 0) {
            showBanner(`✅ Synced ${total} offline change${total !== 1 ? 's' : ''} to Firebase!`, 'success');
          }
        } catch {
          updateSyncStatus('connected', 'Live ✓');
        } finally {
          wasOfflineWithQueueRef.current = false;
        }
      }
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [fbEnabled, authUser, updateSyncStatus, showBanner]);

  const value = {
    leads, customers, customerNotes, products, invoiceHistory, companySettings, messageTemplates,
    gsUrl, gsApiSecret, autoSyncEnabled, lastGsBackup, syncStatus, syncBanner, isSyncing, currentSection,
    pendingSyncCount, isOnline,
    fbEnabled, gmailSyncing, lastGmailSync,
    setCurrentSection, addLead, updateLead, updateLeadStatus, updateLeadDeliveryStatus, deleteLead,
    addProduct, updateProduct, deleteProduct,
    saveTemplate, deleteTemplate,
    saveInvoiceToHistory, updateInvoiceField, updateInvoicePayment, deleteInvoice, deleteInvoiceVersion,
    batchAssignSalesPerson, renameSalesPersonRecords,
    upsertClientProductPrice, removeClientProductPrice, syncPastInvoicePricesToProfiles, saveCustomerProfile,
    saveCustomerScratchpad, saveCustomerNote, deleteCustomerNote, togglePinCustomerNote,
    saveSettings, saveGsUrl, saveGsApiSecret, toggleAutoSync, getNextInvoiceNumber,
    testConnection, pushToSheets, clearLocalCache,
    importCompleteData, syncGmailLeadsNow, applyIntegrityRepairs,
    showBanner, clearBanner,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
