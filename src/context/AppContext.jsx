/* eslint-disable react-hooks/set-state-in-effect, react-refresh/only-export-components */
import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { generateInvoiceNumber, DATA_CONFIG, normalizeContact, getLeadForInvoice } from '../utils/dataConfig';
import { findDuplicateLeadInList, mergeLeadEnrichment } from '../utils/deduplication';
import { isFirebaseConfigured, initFirebaseIfConfigured, getFirebaseConfig, getCurrentUser } from '../firebase';
import {
  fsSetLead, fsUpdateLead, fsBatchUpdateLeads, fsDeleteLead, fsListenLeads,
  fsSetInvoice, fsDeleteInvoice, fsListenInvoices,
  fsSetProduct, fsDeleteProduct, fsGetProducts,
  fsSetTemplate, fsDeleteTemplate, fsGetTemplates,
  fsGetSettings, fsSetSettings, fsGetMaxInvoiceNumber,
  fsSetMeta, fsListenMeta,
} from '../services/firestoreService';
import { scheduleGsBackup, flushGsBackupNow, gsTestConnection, gsPullAll, gsSyncAll, gsSyncFirebaseConfig, gsTriggerGmailSync } from '../services/gsBackupService';
import { isValidAppsScriptUrl, sanitizeJsonObject, purgeAllSensitiveBrowserCaches } from '../utils/security';

const AppContext = createContext(null);

const DEFAULT_SETTINGS = {
  name: '', gst: '', companyGst: '', vat: '', cst: '', pan: '',
  state: '', address: '', email: '', mobile: '',
  bankName: '', accNo: '', branch: '', ifsc: '',
  invoicePrefix: '', invoiceFormat: 'standard', seal: '',
  invoiceFinYear: 'auto', invoiceStartNumber: ''
};

function sanitizeInvoiceNumbers(history) {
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
      const fixedVersions = rawVersions.map((v, idx) => ({
        ...v,
        invoiceNumber: fixedNum,
        version: v.version || idx + 1,
        items: parseItems(v.items)
      }));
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
        leadId: latest.leadId ?? inv.leadId ?? '',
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
        deliveryStatus: latest.deliveryStatus ?? inv.deliveryStatus ?? 'Converted',
        versions: fixedVersions,
        latestVersion: fixedVersions.length,
        createdAt: inv.createdAt ?? latest.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    return normalized;
  });
}

export function AppProvider({ children, authUser }) {
  const fbEnabled = isFirebaseConfigured();

  // ── State — strictly in-memory only (zero plaintext browser cache) ────────
  const [leads, setLeads] = useState([]);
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
  const [catalogLoaded, setCatalogLoaded] = useState(!fbEnabled);
  const [syncStatus, setSyncStatus] = useState({ status: fbEnabled ? 'syncing' : 'idle', text: fbEnabled ? 'Connecting...' : 'No Firebase' });
  const [syncBanner, setSyncBanner] = useState(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [lastGmailSync, setLastGmailSync] = useState(null);
  const [currentSection, setCurrentSection] = useState(() => {
    try {
      const sec = new URLSearchParams(window.location.search).get('section');
      const allowed = ['dashboard', 'leads', 'followups', 'catalog', 'products', 'sales', 'invoices', 'bulk', 'templates', 'segments', 'settings'];
      return allowed.includes(sec) ? sec : 'dashboard';
    } catch {
      return 'dashboard';
    }
  });
  const unsubLeadsRef = useRef(null);
  const unsubInvoicesRef = useRef(null);
  const unsubMetaRef = useRef(null);
  const gmailSyncInFlightRef = useRef(false);
  const gmailSyncPromiseRef = useRef(null);
  const lastGmailAttemptRef = useRef(0);
  const bannerTimerRef = useRef(null);
  const gsUrlRef = useRef(gsUrl);
  const gsApiSecretRef = useRef(gsApiSecret);
  const autoSyncRef = useRef(autoSyncEnabled);
  const sellerMobileRef = useRef(companySettings.mobile || '');
  const lastFbSyncedSigRef = useRef('');
  const mirroredSnapshotRef = useRef(null);
  const prevGsUrlForBackupRef = useRef('');
  useEffect(() => {
    gsUrlRef.current = gsUrl;
    gsApiSecretRef.current = gsApiSecret;
    autoSyncRef.current = autoSyncEnabled;
    sellerMobileRef.current = companySettings.mobile || '';
  }, [gsUrl, gsApiSecret, autoSyncEnabled, companySettings.mobile]);
  // Ref-based ID counter: always tracks the highest IM-number seen across Firestore pushes,
  // preventing collisions when leads arrive via listener while addLead() is also called.
  const nextLeadNumRef = useRef(1);

  // ── Helpers (no-op persist — zero disk/cache persistence) ─────────────────
  const persist = useCallback(() => {}, []);

  const showBanner = useCallback((msg, type = 'info') => {
    setSyncBanner({ msg, type });
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => setSyncBanner(null), 5000);
  }, []);

  const updateSyncStatus = useCallback((status, text) => {
    setSyncStatus({ status, text });
  }, []);

  // ── GS background backup scheduler ───────────────────────────────────────
  const gsBackup = useCallback((overrides = {}) => {
    if (!gsUrl || !isValidAppsScriptUrl(gsUrl)) return;
    const fbCfg = getFirebaseConfig();
    scheduleGsBackup(gsUrl, {
      leads, invoices: invoiceHistory, products,
      settings: companySettings, templates: messageTemplates,
      apiSecret: gsApiSecret,
      firebaseConfig: fbCfg?.projectId ? { projectId: fbCfg.projectId, apiKey: fbCfg.apiKey || '' } : undefined,
      onStatus: (next) => setLastGsBackup(next),
      ...overrides,
    });
  }, [gsUrl, gsApiSecret, leads, invoiceHistory, products, companySettings, messageTemplates]);

  // ── Firebase real-time listeners (strictly gated on authUser) ─────────────
  useEffect(() => {
    if (!fbEnabled || !authUser) return;
    try { initFirebaseIfConfigured(); } catch (e) { console.error('Firebase init:', e); return; }

    // Leads listener
    unsubLeadsRef.current = fsListenLeads((fsLeads) => {
      setLeads(fsLeads);
      setLeadsLoaded(true);
      updateSyncStatus('connected', 'Live ✓');
      // Keep the ref-based counter in sync with real-time Firestore leads
      const maxNum = fsLeads.reduce((m, l) => {
        const n = parseInt((l.id || '').replace('IM', ''));
        return (!isNaN(n) && n > m) ? n : m;
      }, 0);
      if (maxNum + 1 > nextLeadNumRef.current) nextLeadNumRef.current = maxNum + 1;
    });

    // Invoices listener
    unsubInvoicesRef.current = fsListenInvoices((fsInvoices) => {
      const sanitized = sanitizeInvoiceNumbers(fsInvoices);
      setInvoiceHistory(sanitized);
      setInvoicesLoaded(true);
    });

    // Meta listener (keeps Google Apps Script URL, API secret & auto-sync preferences synced via Firebase across all devices)
    unsubMetaRef.current = fsListenMeta((meta) => {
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

    // One-time fetch for products, templates, settings
    Promise.all([fsGetProducts(), fsGetTemplates(), fsGetSettings()]).then(([prods, tmpls, sett]) => {
      if (prods?.length) setProducts(prods);
      if (tmpls?.length) setMessageTemplates(tmpls);
      if (sett) setCompanySettings(s => ({ ...s, ...sett }));
    }).catch(e => console.warn('Firebase initial fetch:', e))
      .finally(() => setCatalogLoaded(true));

    return () => {
      unsubLeadsRef.current?.();
      unsubInvoicesRef.current?.();
      unsubMetaRef.current?.();
    };
  }, [fbEnabled, authUser]); // eslint-disable-line

  // Retroactive sync of lead statuses based on invoice payment history
  // Business rule: Invoice generated + no payment = Quoted, Payment received = Won
  // If no invoice exists, demote from Won or Quoted status back to early pipeline stage.
  useEffect(() => {
    if (!invoicesLoaded || !leadsLoaded) return;

    // Build a map of leadId -> invoices for efficient lookup, utilizing contact-matching validation
    const invoicesByLeadId = {};
    (invoiceHistory || []).forEach(inv => {
      // 1. If explicit leadId is set on invoice, use it directly (highly robust for duplicates)
      if (inv.leadId) {
        if (!invoicesByLeadId[inv.leadId]) invoicesByLeadId[inv.leadId] = [];
        invoicesByLeadId[inv.leadId].push(inv);
        return;
      }
      // 2. Otherwise fall back to getLeadForInvoice contact matching
      const matchedLead = getLeadForInvoice(inv, leads);
      if (!matchedLead) return;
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
      
      const statusDiff = newStatus !== l.status;
      const amountDiff = l.paymentReceivedAmount !== totalReceived;
      const statusPayDiff = l.paymentStatus !== paymentStatus;
      
      if (statusDiff || amountDiff || statusPayDiff) {
        needsUpdate = true;
        const history = [...(l.history || [])];
        if (statusDiff) {
          history.push({ status: newStatus, timestamp: Date.now(), note: `Status auto-synced to ${newStatus} based on invoice payments` });
        }
        const updatedLead = {
          ...l,
          paymentReceivedAmount: totalReceived,
          paymentStatus: paymentStatus,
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
    let mergedTargetId = null;
    setLeads(prev => {
      const candidate = {
        ...leadData,
        contact: normalizeContact(leadData.contact || '') || String(leadData.contact || '').trim(),
        orderValue: parseFloat(leadData.orderValue) || 0,
        timestamp: leadData.timestamp || Date.now(),
      };

      const dup = options.allowDuplicate
        ? null
        : findDuplicateLeadInList(prev, candidate, { allowReorder: !options.forceDedup });

      if (dup) {
        mergedTargetId = dup.id;
        const enriched = mergeLeadEnrichment(dup, candidate);
        const updated = prev.map(l => (l.id === dup.id ? enriched : l));
        persist('indimart_leads', updated);
        if (fbEnabled) fsSetLead(enriched).catch(console.error);
        return updated;
      }

      // Use ref-based counter to avoid ID collisions with concurrent Firestore listener updates.
      // Falls back to scanning prev state as a safety net for the first call before ref is seeded.
      const maxFromPrev = prev.filter(l => l.id?.startsWith('IM'))
        .map(l => parseInt(l.id.replace('IM', ''))).filter(n => !isNaN(n)).sort((a, b) => b - a)[0] || 0;
      if (maxFromPrev + 1 > nextLeadNumRef.current) nextLeadNumRef.current = maxFromPrev + 1;
      const idNum = nextLeadNumRef.current++;
      const resolvedStatus = leadData.status || 'New Enquiry';
      const newLead = {
        paymentStatus: 'Pending', paymentReceivedAmount: 0, transactionId: '',
        dispatchDate: '', dispatchMethod: '', trackingId: '', materialReachedDate: '',
        customerFeedback: '', customerRating: '',
        ...leadData,
        contact: normalizeContact(leadData.contact || ''),
        id: 'IM' + idNum.toString().padStart(3, '0'),
        status: resolvedStatus,
        orderValue: parseFloat(leadData.orderValue) || 0,
        timestamp: Date.now(),
        history: leadData.history?.length ? leadData.history : [{ status: resolvedStatus, timestamp: Date.now(), note: 'Lead created' }],
      };
      const updated = [...prev, newLead];
      persist('indimart_leads', updated);
      if (fbEnabled) fsSetLead(newLead).catch(console.error);
      return updated;
    });
    if (mergedTargetId && !options.silentDupBanner) {
      queueMicrotask(() => {
        showBanner(`ℹ️ Duplicate prevented — merged into existing lead ${mergedTargetId}`, 'info');
      });
    }
    return { mergedLeadId: mergedTargetId };
  }, [persist, fbEnabled, showBanner]);

  const updateLead = useCallback((id, updates) => {
    // Normalize contact if being updated; mark manualStatus when status is explicitly edited
    const normalizedUpdates = {
      ...updates,
      ...(updates.contact !== undefined ? { contact: normalizeContact(updates.contact) } : {}),
      ...(updates.status !== undefined ? { manualStatus: true } : {}),
    };

    setLeads(prev => {
      const updated = prev.map(l => l.id === id ? { ...l, ...normalizedUpdates } : l);
      persist('indimart_leads', updated);
      if (fbEnabled) fsUpdateLead(id, normalizedUpdates).catch(console.error);
      return updated;
    });

    // If name or contact changed, propagate to all linked invoices (outside setLeads to avoid nested updaters)
    if (normalizedUpdates.customerName !== undefined || normalizedUpdates.contact !== undefined) {
      setInvoiceHistory(prevInv => {
        const hasLinked = prevInv.some(inv => inv.leadId === id);
        if (!hasLinked) return prevInv;
        const changed = prevInv.map(inv => {
          if (inv.leadId !== id) return inv;
          const patch = {};
          if (normalizedUpdates.customerName !== undefined) patch.customerName = normalizedUpdates.customerName;
          if (normalizedUpdates.contact !== undefined) patch.customerContact = normalizeContact(normalizedUpdates.contact);
          const updatedInv = { ...inv, ...patch };
          if (fbEnabled) fsSetInvoice(updatedInv).catch(console.error);
          return updatedInv;
        });
        persist('indimart_invoice_history', changed);
        return changed;
      });
    }
  }, [persist, fbEnabled]);

  const updateLeadStatus = useCallback((id, newStatus) => {
    setLeads(prev => {
      const updated = prev.map(l => {
        if (l.id !== id) return l;
        const history = [...(l.history || []), { status: newStatus, timestamp: Date.now(), note: `Quick update from ${l.status}` }];
        const extra = {};
        if (newStatus === 'Material Dispatched' && !l.dispatchDate) extra.dispatchDate = new Date().toISOString().split('T')[0];
        if (newStatus === 'Material Reached' && !l.materialReachedDate) extra.materialReachedDate = new Date().toISOString().split('T')[0];
        return { ...l, status: newStatus, manualStatus: true, history, ...extra };
      });
      persist('indimart_leads', updated);
      const lead = updated.find(l => l.id === id);
      if (fbEnabled && lead) fsSetLead(lead).catch(console.error);
      return updated;
    });
  }, [persist, fbEnabled]);

  const deleteLead = useCallback((id) => {
    setLeads(prev => {
      const u = prev.filter(l => l.id !== id);
      persist('indimart_leads', u);
      if (fbEnabled) fsDeleteLead(id).catch(console.error);
      return u;
    });
  }, [persist, fbEnabled]);

  // ── Product operations ────────────────────────────────────────────────────
  const addProduct = useCallback((productData) => {
    setProducts(prev => {
      const newProduct = { ...productData, id: 'P' + Date.now().toString().slice(-6) };
      const updated = [...prev, newProduct];
      persist('indimart_products', updated);
      if (fbEnabled) fsSetProduct(newProduct).catch(console.error);
      return updated;
    });
  }, [persist, fbEnabled]);

  const updateProduct = useCallback((id, updates) => {
    setProducts(prev => {
      const updated = prev.map(p => p.id === id ? { ...p, ...updates } : p);
      persist('indimart_products', updated);
      if (fbEnabled) fsSetProduct(updated.find(p => p.id === id)).catch(console.error);
      return updated;
    });
  }, [persist, fbEnabled]);

  const deleteProduct = useCallback((id) => {
    setProducts(prev => {
      const u = prev.filter(p => p.id !== id);
      persist('indimart_products', u);
      if (fbEnabled) fsDeleteProduct(id).catch(console.error);
      return u;
    });
  }, [persist, fbEnabled]);

  // ── Template operations ───────────────────────────────────────────────────
  const saveTemplate = useCallback((templateData) => {
    setMessageTemplates(prev => {
      let updated;
      if (templateData.id && prev.find(t => t.id === templateData.id)) {
        updated = prev.map(t => t.id === templateData.id ? { ...t, ...templateData } : t);
      } else {
        updated = [...prev, { ...templateData, id: 'TPL' + Date.now() }];
      }
      const tpl = updated.find(t => t.id === (templateData.id || updated[updated.length - 1]?.id));
      persist('indimart_templates', updated);
      if (fbEnabled && tpl) fsSetTemplate(tpl).catch(console.error);
      return updated;
    });
  }, [persist, fbEnabled]);

  const deleteTemplate = useCallback((id) => {
    setMessageTemplates(prev => {
      const u = prev.filter(t => t.id !== id);
      persist('indimart_templates', u);
      if (fbEnabled) fsDeleteTemplate(id).catch(console.error);
      return u;
    });
  }, [persist, fbEnabled]);

  // ── Invoice operations ────────────────────────────────────────────────────
  const saveInvoiceToHistory = useCallback((invoiceData) => {
    setInvoiceHistory(prev => {
      if (!invoiceData.totalAmount && invoiceData.items) {
        invoiceData.totalAmount = invoiceData.items.reduce((s, it) => s + ((parseFloat(it.price) || 0) * (parseFloat(it.qty) || 1)), 0);
      }
      // Normalize contact for consistent cross-device matching
      const normContact = normalizeContact(invoiceData.customerContact || '');
      
      // Use getLeadForInvoice to find the correct lead based on customer contact
      const matchedLead = getLeadForInvoice({ ...invoiceData, customerContact: normContact }, leads);
      const resolvedLeadId = matchedLead ? matchedLead.id : '';

      const existing = prev.find(inv => inv.invoiceNumber === invoiceData.invoiceNumber);
      let updated, upserted;
      if (existing) {
        let existingVersions = existing.versions;
        if (typeof existingVersions === 'string') {
          try { existingVersions = JSON.parse(existingVersions); } catch { existingVersions = []; }
        }
        if (!Array.isArray(existingVersions)) {
          existingVersions = [];
        }
        const maxV = existingVersions.reduce((m, v) => Math.max(m, parseInt(v.version, 10) || 0), 0);
        const nextVersion = Math.max(maxV + 1, existingVersions.length + 1);
        const versionEntry = {
          ...invoiceData,
          customerContact: normContact,
          leadId: resolvedLeadId,
          version: nextVersion,
          createdAt: new Date().toISOString(),
          id: `INV${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          deliveryStatus: invoiceData.deliveryStatus || existing.deliveryStatus || 'Converted'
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
        const rootCreatedAt = existing.createdAt || invoiceData.createdAt || (versions[0] && versions[0].createdAt) || new Date().toISOString();
        upserted = { ...existing,
          customerName: invoiceData.customerName,
          customerContact: normContact,
          customerGst: invoiceData.customerGst,
          customerCity: invoiceData.customerCity,
          customerState: invoiceData.customerState,
          leadId: resolvedLeadId || existing.leadId || '',
          deliveryStatus: invoiceData.deliveryStatus || existing.deliveryStatus || 'Converted',
          consigneeName: invoiceData.consigneeName || '',
          consigneeAddr: invoiceData.consigneeAddr || '',
          consigneeState: invoiceData.consigneeState || '',
          consigneeMob: invoiceData.consigneeMob || '',
          consigneeGst: invoiceData.consigneeGst || '',
          invoiceDate: invoiceData.invoiceDate,
          items: invoiceData.items,
          totalAmount: invoiceData.totalAmount,
          otherCharges: invoiceData.otherCharges,
          roundOff: invoiceData.roundOff,
          receivedAmount: invoiceData.receivedAmount,
          paymentStatus: invoiceData.paymentStatus,
          status: invoiceData.status,
          companyName: invoiceData.companyName || '',
          companyAddress: invoiceData.companyAddress || '',
          companyGst: invoiceData.companyGst || '',
          companyMobile: invoiceData.companyMobile || '',
          companyEmail: invoiceData.companyEmail || '',
          companyBankName: invoiceData.companyBankName || '',
          companyAccNo: invoiceData.companyAccNo || '',
          companyBranch: invoiceData.companyBranch || '',
          companyIfsc: invoiceData.companyIfsc || '',
          companyVat: invoiceData.companyVat || '',
          companyCst: invoiceData.companyCst || '',
          companyPan: invoiceData.companyPan || '',
          deliveryNote: invoiceData.deliveryNote || '',
          paymentTerms: invoiceData.paymentTerms || '',
          supplierRef: invoiceData.supplierRef || '',
          otherRef: invoiceData.otherRef || '',
          buyerOrderNo: invoiceData.buyerOrderNo || '',
          buyerOrderDate: invoiceData.buyerOrderDate || '',
          despatchedThrough: invoiceData.despatchedThrough || '',
          destination: invoiceData.destination || '',
          termsOfDelivery: invoiceData.termsOfDelivery || '',
          createdAt: rootCreatedAt,
          updatedAt: new Date().toISOString(),
          versions,
          latestVersion: versions.length
        };
        updated = prev.map(inv => inv.invoiceNumber === invoiceData.invoiceNumber ? upserted : inv);
      } else {
        const initialDeliveryStatus = invoiceData.deliveryStatus || 'Converted';
        upserted = {
          invoiceNumber: invoiceData.invoiceNumber,
          customerName: invoiceData.customerName,
          customerContact: normContact,
          customerGst: invoiceData.customerGst,
          customerCity: invoiceData.customerCity,
          customerState: invoiceData.customerState,
          leadId: resolvedLeadId, latestVersion: 1,
          deliveryStatus: initialDeliveryStatus,
          consigneeName: invoiceData.consigneeName || '',
          consigneeAddr: invoiceData.consigneeAddr || '',
          consigneeState: invoiceData.consigneeState || '',
          consigneeMob: invoiceData.consigneeMob || '',
          consigneeGst: invoiceData.consigneeGst || '',
          invoiceDate: invoiceData.invoiceDate,
          items: invoiceData.items,
          totalAmount: invoiceData.totalAmount,
          otherCharges: invoiceData.otherCharges,
          roundOff: invoiceData.roundOff,
          receivedAmount: invoiceData.receivedAmount,
          paymentStatus: invoiceData.paymentStatus,
          status: invoiceData.status,
          companyName: invoiceData.companyName || '',
          companyAddress: invoiceData.companyAddress || '',
          companyGst: invoiceData.companyGst || '',
          companyMobile: invoiceData.companyMobile || '',
          companyEmail: invoiceData.companyEmail || '',
          companyBankName: invoiceData.companyBankName || '',
          companyAccNo: invoiceData.companyAccNo || '',
          companyBranch: invoiceData.companyBranch || '',
          companyIfsc: invoiceData.companyIfsc || '',
          companyVat: invoiceData.companyVat || '',
          companyCst: invoiceData.companyCst || '',
          companyPan: invoiceData.companyPan || '',
          deliveryNote: invoiceData.deliveryNote || '',
          paymentTerms: invoiceData.paymentTerms || '',
          supplierRef: invoiceData.supplierRef || '',
          otherRef: invoiceData.otherRef || '',
          buyerOrderNo: invoiceData.buyerOrderNo || '',
          buyerOrderDate: invoiceData.buyerOrderDate || '',
          despatchedThrough: invoiceData.despatchedThrough || '',
          destination: invoiceData.destination || '',
          termsOfDelivery: invoiceData.termsOfDelivery || '',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          versions: [{ ...invoiceData, customerContact: normContact, leadId: resolvedLeadId, version: 1, createdAt: new Date().toISOString(), id: `INV${Date.now()}`, deliveryStatus: initialDeliveryStatus }],
        };
        updated = [...prev, upserted];
      }
      persist('indimart_invoice_history', updated);
      if (fbEnabled) fsSetInvoice(upserted).catch(console.error);

      // Auto update lead status when invoice is generated
      if (resolvedLeadId) {
        setLeads(prevLeads => {
          const updatedLeads = prevLeads.map(l => {
            if (l.id !== resolvedLeadId) return l;
            const newPayStatus = invoiceData.paymentStatus || 'Pending';
            let newStatus = l.status;
            if (['Paid', 'Partial'].includes(newPayStatus)) {
              if (!DATA_CONFIG.getWonStatusLabels().includes(l.status)) {
                newStatus = 'Won';
              }
            } else {
              // If payment is pending/0, set it to Quoted if it was in early pipeline stages
              if (['New Enquiry', 'Contacted', 'Requirement Discussed'].includes(l.status)) {
                newStatus = 'Quoted';
              }
            }
            
            const updatedLead = { ...l, paymentStatus: newPayStatus, status: newStatus };
            if (fbEnabled) fsSetLead(updatedLead).catch(console.error);
            return updatedLead;
          });
          persist('indimart_leads', updatedLeads);
          return updatedLeads;
        });
      }

      return updated;
    });
  }, [persist, fbEnabled, leads]);

  function syncPaymentToLead(updatedHistory, invoiceNumber) {
    const inv = updatedHistory.find(i => i.invoiceNumber === invoiceNumber);
    if (!inv) return;
    setLeads(prevLeads => {
      const matchedLead = getLeadForInvoice(inv, prevLeads);
      if (!matchedLead) return prevLeads;
      
      const leadInvoices = updatedHistory.filter(i => {
        if (i.leadId && matchedLead.id) return i.leadId === matchedLead.id;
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
      
      const updatedLeads = prevLeads.map(l => {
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
        return { ...l, paymentReceivedAmount: totalReceived, paymentStatus: newPayStatus, ...extra };
      });
      persist('indimart_leads', updatedLeads);
      const updatedLead = updatedLeads.find(l => l.id === matchedLead.id);
      if (fbEnabled && updatedLead) {
        fsUpdateLead(matchedLead.id, { 
          paymentReceivedAmount: updatedLead.paymentReceivedAmount, 
          paymentStatus: updatedLead.paymentStatus,
          status: updatedLead.status,
          history: updatedLead.history
        }).catch(console.error);
      }
      return updatedLeads;
    });
  }

  const updateInvoiceField = useCallback((invoiceNumber, field, value) => {
    setInvoiceHistory(prev => {
      const updated = prev.map(inv => {
        if (inv.invoiceNumber !== invoiceNumber) return inv;
        const versions = [...(inv.versions || [])];
        if (versions.length > 0) versions[versions.length - 1] = { ...versions[versions.length - 1], [field]: value };
        return { ...inv, [field]: value, versions };
      });
      persist('indimart_invoice_history', updated);
      syncPaymentToLead(updated, invoiceNumber);
      const upserted = updated.find(i => i.invoiceNumber === invoiceNumber);
      if (fbEnabled && upserted) fsSetInvoice(upserted).catch(console.error);
      return updated;
    });
  }, [persist, fbEnabled]); // eslint-disable-line
  
  const updateInvoicePayment = useCallback((invoiceNumber, receivedAmount, totalAmount) => {
    const amt = parseFloat(receivedAmount) || 0;
    const total = parseFloat(totalAmount) || 0;
    const paymentStatus = amt >= total && total > 0 ? 'Paid' : amt > 0 ? 'Partial' : 'Pending';
    setInvoiceHistory(prev => {
      const updated = prev.map(inv => {
        if (inv.invoiceNumber !== invoiceNumber) return inv;
        const versions = [...(inv.versions || [])];
        if (versions.length > 0) versions[versions.length - 1] = { ...versions[versions.length - 1], receivedAmount: amt, paymentStatus };
        return { ...inv, receivedAmount: amt, paymentStatus, versions };
      });
      persist('indimart_invoice_history', updated);
      syncPaymentToLead(updated, invoiceNumber);
      const upserted = updated.find(i => i.invoiceNumber === invoiceNumber);
      if (fbEnabled && upserted) fsSetInvoice(upserted).catch(console.error);
      return updated;
    });
  }, [persist, fbEnabled]); // eslint-disable-line

  const deleteInvoice = useCallback((invoiceNumber) => {
    setInvoiceHistory(prev => {
      const u = prev.filter(inv => inv.invoiceNumber !== invoiceNumber);
      persist('indimart_invoice_history', u);
      if (fbEnabled) fsDeleteInvoice(invoiceNumber).catch(console.error);
      return u;
    });
  }, [persist, fbEnabled]);

  const deleteInvoiceVersion = useCallback((invoiceNumber, versionIndex) => {
    setInvoiceHistory(prev => {
      const inv = prev.find(i => i.invoiceNumber === invoiceNumber);
      if (!inv) return prev;
      const versions = (inv.versions || []).filter((_, i) => i !== versionIndex);
      let updated;
      if (versions.length === 0) {
        // No versions left — delete whole invoice
        updated = prev.filter(i => i.invoiceNumber !== invoiceNumber);
        if (fbEnabled) fsDeleteInvoice(invoiceNumber).catch(console.error);
      } else {
        const latest = versions[versions.length - 1];
        // Sync ALL top-level fields from the new latest version
        const upserted = {
          ...inv,
          versions,
          latestVersion: versions.length,
          updatedAt: new Date().toISOString(),
          customerName: latest.customerName || inv.customerName || '',
          customerContact: latest.customerContact || inv.customerContact || '',
          customerGst: latest.customerGst || inv.customerGst || '',
          customerCity: latest.customerCity || inv.customerCity || '',
          customerState: latest.customerState || inv.customerState || '',
          consigneeName: latest.consigneeName || '',
          consigneeAddr: latest.consigneeAddr || '',
          consigneeState: latest.consigneeState || '',
          consigneeMob: latest.consigneeMob || '',
          consigneeGst: latest.consigneeGst || '',
          invoiceDate: latest.invoiceDate || inv.invoiceDate || '',
          items: latest.items || [],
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
        updated = prev.map(i => i.invoiceNumber === invoiceNumber ? upserted : i);
        if (fbEnabled) fsSetInvoice(upserted).catch(console.error);
      }
      persist('indimart_invoice_history', updated);
      return updated;
    });
  }, [persist, fbEnabled]);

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
          skipped: res.skipped || 0,
          errors: res.errors || 0,
          lastError: res.lastError || '',
        };
        setLastGmailSync(summary);

        if (summary.synced > 0 && summary.errors > 0) {
          showBanner(`⚠️ Synced ${summary.synced} lead(s), but ${summary.errors} failed: ${summary.lastError || 'check Apps Script SyncLog'}`, 'warning');
        } else if (summary.synced > 0) {
          showBanner(`✅ Synced ${summary.synced} new lead(s) from Gmail (${summary.skipped} duplicates skipped).`, 'success');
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
      const nextNumber = startOverride || (maxNum + 1);
      if (invoiceFormat === 'custom' && invoicePrefix) {
        return `${invoicePrefix}/${resolveFY()}/IN${nextNumber}`;
      }
      return `IN${nextNumber}`;
    };
    if (fbEnabled) {
      try {
        const maxNum = await fsGetMaxInvoiceNumber();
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

  // pullFromSheets: used for migration — pulls GS data into in-memory state
  const pullFromSheets = useCallback(async () => {
    if (isSyncing || !gsUrl) return;
    setIsSyncing(true);
    updateSyncStatus('syncing', 'Pulling from Google Sheets...');
    try {
      const res = await gsPullAll(gsUrl, gsApiSecret);
      if (res.leads) setLeads(res.leads);
      if (res.products?.length) setProducts(res.products);
      if (res.settings) setCompanySettings(s => ({ ...s, ...res.settings }));
      if (res.templates) setMessageTemplates(res.templates);
      if (res.invoices) {
        const mapped = res.invoices.map(wrapInvoice);
        setInvoiceHistory(mapped);
      }
      updateSyncStatus('connected', 'Pulled ✓');
      showBanner(`✅ Pulled data from Google Sheets.`, 'success');
    } catch (err) {
      updateSyncStatus('error', 'Pull failed');
      showBanner('❌ Pull failed: ' + err.message, 'error');
    } finally { setIsSyncing(false); }
  }, [isSyncing, gsUrl, gsApiSecret, updateSyncStatus, showBanner]);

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
        products,
        settings: companySettings,
        invoices: invoiceHistory,
        templates: messageTemplates,
        firebaseConfig: fbCfg?.projectId ? { projectId: fbCfg.projectId, apiKey: fbCfg.apiKey || '' } : undefined,
      });
      setLastGsBackup({ status: 'synced', timestamp: Date.now(), error: '' });
      updateSyncStatus('connected', 'Synced ✓');
      showBanner(`✅ Pushed ${leads.length} leads to Google Sheets.`, 'success');
    } catch (err) {
      updateSyncStatus('error', 'Push failed');
      showBanner('❌ Push failed: ' + err.message, 'error');
    } finally { setIsSyncing(false); }
  }, [isSyncing, gsUrl, gsApiSecret, leads, products, companySettings, invoiceHistory, messageTemplates, updateSyncStatus, showBanner]);

  const fullSync = pushToSheets; // kept for API compat

  const clearLocalCache = useCallback(async () => {
    await purgeAllSensitiveBrowserCaches({ preserveSessionAuth: true });
    if (!fbEnabled) {
      setLeads([]); setInvoiceHistory([]); setProducts([]); setMessageTemplates([]);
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
    if (Array.isArray(data.products)) {
      setProducts(data.products);
    }
    if (data.companySettings && typeof data.companySettings === 'object' && !Array.isArray(data.companySettings)) {
      setCompanySettings(s => ({ ...DEFAULT_SETTINGS, ...s, ...data.companySettings }));
    }
    if (Array.isArray(data.messageTemplates)) {
      setMessageTemplates(data.messageTemplates);
    }
    if (Array.isArray(data.invoiceHistory)) {
      const mapped = sanitizeInvoiceNumbers(data.invoiceHistory);
      setInvoiceHistory(mapped);
    }
    if (typeof data.gsUrl === 'string' && (!data.gsUrl || isValidAppsScriptUrl(data.gsUrl))) {
      setGsUrl(data.gsUrl);
    }

    // 2. If Firebase is active, sync all imported data to Firestore
    if (fbEnabled) {
      showBanner('Syncing imported data to Firebase...', 'info');
      try {
        if (data.companySettings && typeof data.companySettings === 'object') {
          await fsSetSettings(data.companySettings);
        }
        if (Array.isArray(data.leads)) {
          for (const l of data.leads) {
            if (l && l.id) await fsSetLead(l);
          }
        }
        if (Array.isArray(data.products)) {
          for (const p of data.products) {
            if (p && p.id) await fsSetProduct(p);
          }
        }
        if (Array.isArray(data.messageTemplates)) {
          for (const t of data.messageTemplates) {
            if (t && t.id) await fsSetTemplate(t);
          }
        }
        if (Array.isArray(data.invoiceHistory)) {
          for (const inv of data.invoiceHistory) {
            if (inv && inv.invoiceNumber) await fsSetInvoice(inv);
          }
        }
        showBanner('✅ Backup restored & synced to Firebase!', 'success');
      } catch (err) {
        showBanner('⚠️ In-memory restore succeeded, but Firebase sync failed: ' + err.message, 'warning');
      }
    } else {
      showBanner('✅ Backup restored to active session!', 'success');
    }
  }, [fbEnabled, showBanner]);

  // ── Auto GS backup whenever any Firebase-backed data changes ─────────────
  useEffect(() => {
    const dataReady = !fbEnabled || (leadsLoaded && invoicesLoaded && catalogLoaded);
    if (!dataReady) return;

    const currentSnapshot = JSON.stringify({
      leads,
      invoiceHistory,
      products,
      companySettings,
      messageTemplates,
    });

    // Establish initial hydrated baseline without firing an unnecessary rewrite on read-only open
    if (mirroredSnapshotRef.current === null) {
      mirroredSnapshotRef.current = currentSnapshot;
      prevGsUrlForBackupRef.current = gsUrl;
      return;
    }

    const urlJustConfigured = gsUrl && gsUrl !== prevGsUrlForBackupRef.current;
    prevGsUrlForBackupRef.current = gsUrl;

    if (currentSnapshot === mirroredSnapshotRef.current && !urlJustConfigured) {
      return;
    }

    mirroredSnapshotRef.current = currentSnapshot;
    if (!autoSyncEnabled || !gsUrl || !isValidAppsScriptUrl(gsUrl)) return;
    gsBackup();
  }, [fbEnabled, leadsLoaded, invoicesLoaded, catalogLoaded, autoSyncEnabled, gsUrl, leads, invoiceHistory, products, companySettings, messageTemplates, gsBackup]);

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

  // ── Auto-sync Gmail leads on app open, tab focus/resume & 3-min interval ──
  useEffect(() => {
    if (!gsUrl || !fbEnabled || !authUser) return;

    // Immediate check on app open / once gsUrl arrives from Firebase
    const bootTimer = setTimeout(() => {
      syncGmailLeadsNow({ silent: true });
    }, 1200);

    // Check when returning to tab, resuming mobile PWA, or regaining network connectivity
    let resumeTimer = null;
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        if (resumeTimer) clearTimeout(resumeTimer);
        // Short 700ms settle delay gives mobile radios/DNS time to wake up after app resume
        resumeTimer = setTimeout(() => {
          if (Date.now() - lastGmailAttemptRef.current >= 90000) {
            syncGmailLeadsNow({ silent: true });
          }
        }, 700);
      }
    };
    const handleOnline = () => {
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        syncGmailLeadsNow({ silent: true });
      }, 1000);
    };
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnline);

    // Keep fresh every 3 minutes while app stays open & visible
    const pollInterval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        syncGmailLeadsNow({ silent: true });
      }
    }, 3 * 60 * 1000);

    return () => {
      clearTimeout(bootTimer);
      if (resumeTimer) clearTimeout(resumeTimer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnline);
      clearInterval(pollInterval);
    };
  }, [gsUrl, fbEnabled, authUser, syncGmailLeadsNow]);

  const value = {
    leads, products, invoiceHistory, companySettings, messageTemplates,
    gsUrl, gsApiSecret, autoSyncEnabled, lastGsBackup, syncStatus, syncBanner, isSyncing, currentSection,
    fbEnabled, gmailSyncing, lastGmailSync,
    setCurrentSection, addLead, updateLead, updateLeadStatus, deleteLead,
    addProduct, updateProduct, deleteProduct,
    saveTemplate, deleteTemplate,
    saveInvoiceToHistory, updateInvoiceField, updateInvoicePayment, deleteInvoice, deleteInvoiceVersion,
    saveSettings, saveGsUrl, saveGsApiSecret, toggleAutoSync, getNextInvoiceNumber,
    testConnection, pullFromSheets, pushToSheets, fullSync, clearLocalCache,
    importCompleteData, syncGmailLeadsNow,
    showBanner,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}

function wrapInvoice(inv) {
  const parseItems = (raw) => {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try { return JSON.parse(raw); } catch { return []; }
  };
  let parsedVersions = inv.versions;
  if (typeof parsedVersions === 'string') {
    try { parsedVersions = JSON.parse(parsedVersions); } catch { parsedVersions = []; }
  }
  if (Array.isArray(parsedVersions) && parsedVersions.length > 0) {
    return {
      ...inv,
      versions: parsedVersions.map(v => ({ ...v, items: parseItems(v.items) })),
    };
  }
  const items = parseItems(inv.items);
  return {
    invoiceNumber: inv.invoiceNumber, customerName: inv.customerName, customerContact: inv.customerContact, customerGst: inv.customerGst, customerCity: inv.customerCity, customerState: inv.customerState, leadId: inv.leadId, latestVersion: 1, createdAt: inv.createdAt, updatedAt: inv.updatedAt,
    consigneeName: inv.consigneeName || inv.customerName || '',
    consigneeAddr: inv.consigneeAddr || (inv.customerCity ? `${inv.customerCity}${inv.customerState ? ', ' + inv.customerState : ''}` : ''),
    consigneeState: inv.consigneeState || inv.customerState || '',
    consigneeMob: inv.consigneeMob || inv.customerContact || '',
    consigneeGst: inv.consigneeGst || inv.customerGst || '-',
    versions: [{ 
      id: inv.id || `INV${Date.now()}`, 
      invoiceNumber: inv.invoiceNumber, 
      invoiceDate: inv.invoiceDate || '', 
      items, 
      totalAmount: inv.totalAmount, 
      otherCharges: inv.otherCharges || 0, 
      roundOff: inv.roundOff || 0, 
      status: inv.status || 'Pending', 
      receivedAmount: inv.receivedAmount || 0, 
      paymentStatus: inv.paymentStatus || 'Pending', 
      version: 1, 
      createdAt: inv.createdAt || new Date().toISOString(),
      consigneeName: inv.consigneeName || inv.customerName || '',
      consigneeAddr: inv.consigneeAddr || (inv.customerCity ? `${inv.customerCity}${inv.customerState ? ', ' + inv.customerState : ''}` : ''),
      consigneeState: inv.consigneeState || inv.customerState || '',
      consigneeMob: inv.consigneeMob || inv.customerContact || '',
      consigneeGst: inv.consigneeGst || inv.customerGst || '-',
    }],
  };
}
