/**
 * Google Sheets Backup Service
 *
 * Security hardened:
 * - Strictly validates gsUrl against official Google Apps Script HTTPS origins.
 * - Sends all actions via POST JSON body (never leaking secrets/API keys in GET query params).
 * - Authenticates requests with user-configured apiSecret.
 * - Stores zero data in localStorage/browser cache.
 */

import { flattenInvoices } from '../utils/dataConfig';
import { isValidAppsScriptUrl } from '../utils/security';
import { getCurrentUser } from '../firebase';

const GS_DEBOUNCE_MS = 2000;
let _timer = null;
let _pending = null;
let _inFlight = false;
let _lastGsUrl = '';

function assertValidGsUrl(gsUrl) {
  if (!isValidAppsScriptUrl(gsUrl)) {
    throw new Error('Invalid Google Apps Script URL. Must be https://script.google.com/...');
  }
}

const GS_REQUEST_TIMEOUT_MS = 45000;

async function gsPost(gsUrl, payload, timeoutMs = GS_REQUEST_TIMEOUT_MS, { preferKeepalive = false } = {}) {
  assertValidGsUrl(gsUrl);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const user = getCurrentUser();
    let idToken = payload?.idToken || '';
    if (!idToken && user && typeof user.getIdToken === 'function') {
      try {
        idToken = await user.getIdToken();
      } catch { /* ignore */ }
    }
    const enrichedPayload = {
      ...payload,
      ...(idToken ? { idToken } : {}),
      ...(user?.email ? { authEmail: payload?.authEmail || user.email } : {}),
    };
    const bodyStr = JSON.stringify(enrichedPayload);
    // Keepalive only works reliably under ~60 KB in browsers
    const canKeepalive = preferKeepalive && bodyStr.length < 60000;
    const res = await fetch(gsUrl.trim(), {
      method: 'POST',
      body: bodyStr,
      redirect: 'follow',
      keepalive: canKeepalive,
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Apps Script request failed');
    return data;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Request timed out — please check your connection and retry.', { cause: err });
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Schedule a background push to Google Sheets.
 * Debounced & serialized — multiple rapid writes collapse into one push and
 * newer edits arriving mid-flight flush automatically right after completion.
 */
export function scheduleGsBackup(gsUrl, { leads, customers = [], customerNotes = [], invoices, products, settings, templates, firebaseConfig, apiSecret = '', onStatus = null }) {
  if (!isValidAppsScriptUrl(gsUrl)) return;
  _lastGsUrl = gsUrl;
  _pending = { leads, customers, customerNotes, invoices, products, settings, templates, firebaseConfig, apiSecret, onStatus };
  onStatus?.({ status: 'pending', timestamp: null, error: '' });
  clearTimeout(_timer);
  _timer = setTimeout(() => _flushGsBackup(gsUrl), GS_DEBOUNCE_MS);
}

async function _flushGsBackup(gsUrl, { preferKeepalive = false } = {}) {
  const targetUrl = gsUrl || _lastGsUrl;
  if (!_pending || !isValidAppsScriptUrl(targetUrl)) return;
  if (_inFlight) return;

  const snapshot = { ..._pending };
  _pending = null;
  _inFlight = true;
  snapshot.onStatus?.({ status: 'syncing', timestamp: null, error: '' });

  try {
    await gsPost(targetUrl, {
      action: 'syncAll',
      apiSecret: snapshot.apiSecret || '',
      leads: snapshot.leads,
      customers: snapshot.customers || [],
      customerNotes: snapshot.customerNotes || [],
      products: snapshot.products,
      settings: snapshot.settings,
      templates: snapshot.templates,
      invoices: flattenInvoices(snapshot.invoices || []),
      firebaseConfig: snapshot.firebaseConfig || undefined,
    }, GS_REQUEST_TIMEOUT_MS, { preferKeepalive });
    snapshot.onStatus?.({ status: 'synced', timestamp: Date.now(), error: '' });
  } catch (err) {
    console.warn('[GS Backup] failed silently:', err.message);
    snapshot.onStatus?.({ status: 'error', timestamp: Date.now(), error: err.message });
  } finally {
    _inFlight = false;
    if (_pending && isValidAppsScriptUrl(_lastGsUrl || targetUrl)) {
      _flushGsBackup(_lastGsUrl || targetUrl, { preferKeepalive });
    }
  }
}

/**
 * Force-flush immediately (e.g. when tab switches hidden or page closes).
 */
export function flushGsBackupNow(gsUrl) {
  if (!_pending) return Promise.resolve();
  clearTimeout(_timer);
  return _flushGsBackup(gsUrl || _lastGsUrl, { preferKeepalive: true });
}

/**
 * Manual full sync push to Google Sheets using authenticated gsPost (with idToken & timeout).
 */
export async function gsSyncAll(gsUrl, { leads, customers = [], customerNotes = [], invoices, products, settings, templates, firebaseConfig, apiSecret = '' }) {
  return gsPost(gsUrl, {
    action: 'syncAll',
    apiSecret,
    leads,
    customers,
    customerNotes,
    products,
    settings,
    templates,
    invoices: flattenInvoices(invoices || []),
    firebaseConfig: firebaseConfig || undefined,
  });
}

/**
 * Pull all data from Google Sheets (for migration).
 */
export async function gsPullAll(gsUrl, apiSecret = '') {
  return gsPost(gsUrl, { action: 'getAll', apiSecret });
}

/**
 * Test GS connection & secret verification.
 */
export async function gsTestConnection(gsUrl, apiSecret = '') {
  await gsPost(gsUrl, { action: 'getSettings', apiSecret });
  return true;
}

/**
 * Push Firebase projectId / apiKey / sellerMobile into Apps Script Properties via authenticated POST body.
 */
export async function gsSyncFirebaseConfig(gsUrl, firebaseConfig, sellerMobile = '', apiSecret = '') {
  if (!isValidAppsScriptUrl(gsUrl) || !firebaseConfig?.projectId) return null;
  return gsPost(gsUrl, {
    action: 'saveFirebaseConfig',
    apiSecret,
    projectId: firebaseConfig.projectId,
    apiKey: firebaseConfig.apiKey || '',
    sellerMobile: sellerMobile || '',
  });
}

/**
 * Trigger an immediate Gmail -> Firestore + Google Sheets lead sync in Apps Script via authenticated POST body.
 */
export async function gsTriggerGmailSync(gsUrl, { projectId = '', apiKey = '', sellerMobile = '', apiSecret = '', idToken = '' } = {}) {
  return gsPost(gsUrl, {
    action: 'syncGmailLeads',
    apiSecret,
    projectId,
    apiKey,
    sellerMobile,
    idToken,
  });
}

/**
 * Retrieve or rotate the scoped write-only Bookmarklet lead-sync token from Apps Script.
 */
export async function gsGetBookmarkletToken(gsUrl, apiSecret = '', rotate = false) {
  if (!isValidAppsScriptUrl(gsUrl)) return null;
  const res = await gsPost(gsUrl, {
    action: rotate ? 'rotateBookmarkletToken' : 'getBookmarkletToken',
    apiSecret,
  });
  return res?.bookmarkletToken || '';
}
