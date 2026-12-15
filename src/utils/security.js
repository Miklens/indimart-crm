/**
 * Core Security Utilities for IndiaMART CRM
 * Handles cache purging, prototype-pollution-safe JSON sanitization,
 * URL validation, spreadsheet formula injection prevention, and XSS escaping.
 */

const SENSITIVE_STORAGE_KEYS = [
  'indimart_leads',
  'indimart_products',
  'indimart_invoice_history',
  'indimart_settings',
  'indimart_templates',
  'indimart_gsUrl',
  'indimart_autoSync',
  'indimart_lastGmailSync',
  'indimart_lastSync',
  'indimart_gsLastBackup',
  'indimart_gsFbSyncedSig',
  'indimart_monthlyCost',
  'indimart_firebase_config',
  'indimart_local_users',
  'indimart_local_session',
  'indimart_fb_setup_skipped',
  'indimart_gsApiSecret',
];

/**
 * Purges all sensitive CRM data from browser caches (localStorage, sessionStorage,
 * IndexedDB, and CacheStorage) so nothing remains accessible on disk or cache.
 */
export async function purgeAllSensitiveBrowserCaches({ preserveSessionAuth = false, preserveOfflineDb = preserveSessionAuth } = {}) {
  try {
    for (const key of SENSITIVE_STORAGE_KEYS) {
      try { localStorage.removeItem(key); } catch { /* ignore */ }
      if (!preserveSessionAuth || (key !== 'indimart_local_session')) {
        try { sessionStorage.removeItem(key); } catch { /* ignore */ }
      }
    }

    // Remove sensitive CRM/Firestore keys from localStorage while preserving device identity,
    // theme, and (when preserveSessionAuth=true) Firebase Auth + biometric enrollment + trusted-device pass.
    const preservedOnLock = new Set([
      'indimart_theme',
      'indimart_device_id',
      'indimart_biometric_creds',
      'indimart_mfa_trusted_pass',
      'indimart_security_prefs',
      'indimart_pwa_dismissed_at',
    ]);
    const preservedOnSignOut = new Set([
      'indimart_theme',
      'indimart_device_id',
      'indimart_biometric_creds',
      'indimart_pwa_dismissed_at',
    ]);
    try {
      const lsKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (preserveSessionAuth) {
          if (k.startsWith('indimart_') && !preservedOnLock.has(k) && !k.startsWith('indimart_mfa_lockout_')) {
            lsKeys.push(k);
          }
        } else if (k.startsWith('firebase:') || (k.startsWith('indimart_') && !preservedOnSignOut.has(k) && !k.startsWith('indimart_mfa_lockout_'))) {
          lsKeys.push(k);
        }
      }
      lsKeys.forEach(k => localStorage.removeItem(k));
    } catch { /* ignore */ }

    try {
      const ssKeys = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (!k) continue;
        if (preserveSessionAuth) {
          if (
            k.startsWith('indimart_') &&
            k !== 'indimart_local_session' &&
            k !== 'indimart_local_session_v2' &&
            k !== 'indimart_mfa_tab_verified' &&
            !k.startsWith('indimart_mfa_lockout_')
          ) {
            ssKeys.push(k);
          }
        } else if ((k.startsWith('firebase:') || k.startsWith('indimart_')) && !k.startsWith('indimart_mfa_lockout_')) {
          ssKeys.push(k);
        }
      }
      ssKeys.forEach(k => sessionStorage.removeItem(k));
    } catch { /* ignore */ }

    // Purge Cache API caches (keep only static immutable shell cache while logged in; wipe all on sign-out)
    if (typeof caches !== 'undefined' && caches.keys) {
      try {
        const names = await caches.keys();
        const toDelete = preserveSessionAuth
          ? names.filter(name => !name.startsWith('indimart-shell-'))
          : names;
        await Promise.all(toDelete.map(name => caches.delete(name)));
      } catch { /* ignore */ }
    }

    // Purge Firestore IndexedDB caches on sign-out or when unauthenticated;
    // keep Firestore persistentLocalCache intact across reloads when signed in so offline mode & MFA work.
    if (!preserveOfflineDb && typeof indexedDB !== 'undefined') {
      const deleteDb = (name) => new Promise((resolve) => {
        try {
          const req = indexedDB.deleteDatabase(name);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        } catch {
          resolve();
        }
      });

      const knownDbs = preserveSessionAuth
        ? []
        : ['firebaseLocalStorageDb', 'firebase-installations-database', 'firebase-heartbeat-database'];
      if (typeof indexedDB.databases === 'function') {
        try {
          const dbs = await indexedDB.databases();
          for (const db of dbs) {
            if (!db?.name) continue;
            if (db.name.startsWith('firestore/')) {
              knownDbs.push(db.name);
            } else if (!preserveSessionAuth && db.name.includes('firebase')) {
              knownDbs.push(db.name);
            }
          }
        } catch { /* ignore */ }
      }
      await Promise.all([...new Set(knownDbs)].map(deleteDb));
    }
  } catch { /* ignore */ }
}

/**
 * Recursively clones JSON data while stripping prototype-pollution keys
 * (__proto__, constructor, prototype) and bounding nesting depth.
 */
export function sanitizeJsonObject(value, depth = 0) {
  if (depth > 16) return null;
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map(item => sanitizeJsonObject(item, depth + 1));
  }
  if (t === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = sanitizeJsonObject(value[key], depth + 1);
    }
    return out;
  }
  return null;
}

/**
 * Validates that a Google Apps Script Web App URL uses HTTPS and an official Google Apps Script host.
 */
export function isValidAppsScriptUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === 'script.google.com' || host === 'script.googleusercontent.com';
  } catch {
    return false;
  }
}

/**
 * Validates Firebase Web configuration object fields.
 */
export function isValidFirebaseConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  const apiKeyOk = typeof cfg.apiKey === 'string' && /^[A-Za-z0-9_-]{20,80}$/.test(cfg.apiKey.trim());
  const projectIdOk = typeof cfg.projectId === 'string' && /^[a-z0-9-]{4,64}$/.test(cfg.projectId.trim());
  const appIdOk = typeof cfg.appId === 'string' && /^[0-9]+:[0-9]+:web:[a-f0-9]+$/i.test(cfg.appId.trim());
  const authDomainOk = !cfg.authDomain || (typeof cfg.authDomain === 'string' && /^[a-z0-9.-]+$/i.test(cfg.authDomain.trim()));
  return apiKeyOk && projectIdOk && appIdOk && authDomainOk;
}

/**
 * Prevents CSV / Excel Formula Injection (DDE / formula execution when opened in spreadsheets).
 * Numeric values are preserved; strings starting with =, +, -, @, tab, or CR are prefixed with `'`.
 */
export function sanitizeSpreadsheetCell(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const str = String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

/**
 * Escapes HTML special characters to prevent XSS in string templates.
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely opens an external HTTPS URL in a new tab with noopener,noreferrer.
 */
export function safeOpenExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return;
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
  } catch {
    // Ignore malformed URLs
  }
}
