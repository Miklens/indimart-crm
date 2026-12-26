/** 
 * ============================================================ 
 * INDIMART CRM - Google Apps Script Backend (PRO UPGRADED)
 * ============================================================ 
 * SETUP INSTRUCTIONS: 
 * 1. Open Google Sheets → Extensions → Apps Script 
 * 2. Paste this ENTIRE file into the editor 
 * 3. Click "Run" → select "setupSheets" → authorize when prompted 
 * 4. Click Deploy → New Deployment → Web App 
 *    - Execute as: Me 
 *    - Who has access: Anyone 
 * 5. Copy the Deployment URL and paste it in the app's Settings page 
 * ============================================================ 
 */

const SHEET_NAMES = {
  LEADS: 'Leads',
  CUSTOMERS: 'Customers',
  CUSTOMER_NOTES: 'CustomerNotes',
  CLIENT_PRICES: 'ClientProductPrices',
  PRODUCTS: 'Products',
  SETTINGS: 'CompanySettings',
  INVOICES: 'Invoices',
  TEMPLATES: 'MessageTemplates',
  SYNC_LOG: 'SyncLog'
};

// ─── MERGED-LEAD REPAIR TOOL ─────────────────────────────────────────────────

/**
 * STEP 1 — AUDIT: Scan Firestore + Leads sheet for leads that were incorrectly
 * merged due to the same-name bug (different buyers with the same name collapsed
 * into one IMxxx lead). Logs a report to the SyncLog sheet and returns a JSON
 * summary you can inspect in the Execution Log.
 *
 * Run this FIRST (dry-run). No data is changed.
 */
function auditMergedLeads() {
  const cfg = getGmailSyncConfig_();
  if (!cfg.projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured. Run configureGmailSync() first.');
  }

  const firestoreLeads = loadFirestoreLeadsRaw_(cfg);
  Logger.log('Total Firestore leads loaded: ' + firestoreLeads.length);

  // Group by customerName (case-insensitive, trimmed), ignore generic names
  const byName = {};
  firestoreLeads.forEach(l => {
    const name = String(l.customerName || '').trim().toLowerCase();
    if (!name || name === 'unknown buyer' || name === 'indiamart buyer') return;
    if (!byName[name]) byName[name] = [];
    byName[name].push(l);
  });

  const suspicious = [];
  Object.keys(byName).forEach(name => {
    const group = byName[name];
    // A "merge problem" = multiple distinct valid phones mapped to the same name,
    // yet they all share the SAME IMxxx ID (over-merge), OR different IMxxx IDs
    // but we want to flag same-name groups with different phones for manual review.
    const phones = [...new Set(group.map(l => normalizeIndianMobile_(l.contact)).filter(p => p && p !== '0000000000'))];
    if (phones.length > 1) {
      // Different phones for same name → at least some were incorrectly skipped/merged
      suspicious.push({ name, ids: group.map(l => l.id), phones, count: group.length });
    } else if (group.length > 1 && phones.length <= 1) {
      // Same name, same (or no) phone, multiple IDs → might be duplicate entries
      suspicious.push({ name, ids: group.map(l => l.id), phones, count: group.length, note: 'same-phone or no-phone duplicates' });
    }
  });

  Logger.log('Suspicious groups: ' + suspicious.length);
  Logger.log(JSON.stringify(suspicious, null, 2));

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES.SYNC_LOG);
  if (sheet) {
    sheet.appendRow([new Date().toISOString(), 'AUDIT_MERGED_LEADS', '', suspicious.length + ' suspicious groups', JSON.stringify(suspicious)]);
  }

  return { success: true, totalLeads: firestoreLeads.length, suspiciousGroups: suspicious.length, groups: suspicious };
}

/**
 * STEP 2 — REPAIR: For each group of leads sharing the same customerName but
 * different valid phone numbers, keeps the OLDEST lead (lowest IMxxx number) as-is
 * and creates NEW sequential IMxxx documents for the remaining leads so each buyer
 * gets their own distinct entry. The original merged document is NOT deleted so no
 * invoice links are broken — a note is appended to its remarks field instead.
 *
 * Run ONLY after reviewing auditMergedLeads() output.
 */
function repairMergedLeads() {
  const cfg = getGmailSyncConfig_();
  if (!cfg.projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured. Run configureGmailSync() first.');
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const firestoreLeads = loadFirestoreLeadsRaw_(cfg);
  const allLeads = firestoreLeads.slice();

  // Calculate nextIdNum from all existing IDs
  let nextIdNum = 1;
  allLeads.forEach(l => {
    const m = String(l.id || '').match(/^IM(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n >= nextIdNum) nextIdNum = n + 1;
    }
  });

  const byName = {};
  allLeads.forEach(l => {
    const name = String(l.customerName || '').trim().toLowerCase();
    if (!name || name === 'unknown buyer' || name === 'indiamart buyer') return;
    if (!byName[name]) byName[name] = [];
    byName[name].push(l);
  });

  let repairedCount = 0;
  const repairs = [];

  Object.keys(byName).forEach(name => {
    const group = byName[name];
    // Find leads with distinct valid phones
    const seenPhones = {};
    const needsNewId = [];
    // Sort by IMxxx number ascending — oldest ID keeps its slot
    group.sort((a, b) => {
      const na = parseInt((String(a.id || '').match(/^IM(\d+)$/)||['','0'])[1], 10);
      const nb = parseInt((String(b.id || '').match(/^IM(\d+)$/)||['','0'])[1], 10);
      return na - nb;
    });
    group.forEach(l => {
      const phone = normalizeIndianMobile_(l.contact);
      if (!phone || phone === '0000000000') {
        seenPhones['__no_phone__' + l.id] = l.id; // unique key so it's kept
        return;
      }
      if (seenPhones[phone]) {
        // Idempotency guard: skip leads that were already split in a previous run
        if (String(l.remarks || '').includes('[REPAIR]')) {
          Logger.log('SKIP (already repaired): ' + l.id + ' (' + l.customerName + ')');
          return;
        }
        // This lead's phone was already claimed by an earlier (older) lead → needs new ID
        needsNewId.push(l);
      } else {
        seenPhones[phone] = l.id;
      }
    });

    needsNewId.forEach(original => {
      const newId = 'IM' + String(nextIdNum++).padStart(3, '0');
      // Build the new corrected lead document
      const newLead = Object.assign({}, original, {
        id: newId,
        remarks: (original.remarks ? original.remarks + ' | ' : '') + '[REPAIR] Split from ' + original.id + ' due to same-name merge bug',
        updatedAt: new Date().toISOString()
      });

      // Write new document to Firestore
      const fsRes = pushLeadToFirestore_(cfg, newLead);
      if (!fsRes.ok) {
        Logger.log('ERROR creating new lead ' + newId + ': HTTP ' + fsRes.code + ' ' + fsRes.body);
        return;
      }

      // Annotate the original merged document so it's not reprocessed
      const annotated = Object.assign({}, original, {
        remarks: (original.remarks ? original.remarks + ' | ' : '') + '[REPAIR] Phone ' + normalizeIndianMobile_(original.contact) + ' split to ' + newId,
        updatedAt: new Date().toISOString()
      });
      pushLeadToFirestore_(cfg, annotated);

      // Append new lead row to Leads sheet
      appendLeadToSheet_(ss, newLead);

      logAction('REPAIR_SPLIT', original.id, newId, 'Split "' + original.customerName + '" phone ' + normalizeIndianMobile_(original.contact) + ' → new ID ' + newId);
      repairs.push({ original: original.id, newId, customerName: original.customerName, contact: normalizeIndianMobile_(original.contact) });
      repairedCount++;
    });
  });

  Logger.log('Repaired: ' + repairedCount + ' leads split');
  Logger.log(JSON.stringify(repairs, null, 2));

  return { success: true, repairedCount, repairs };
}

/**
 * Load all Firestore leads as raw objects (no sheet fallback) for the repair tools.
 */
function loadFirestoreLeadsRaw_(cfg) {
  const leads = [];
  try {
    let pageToken = '';
    let pages = 0;
    do {
      let url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(cfg.projectId) +
        '/databases/(default)/documents/leads?pageSize=500';
      if (cfg.apiKey) url += '&key=' + encodeURIComponent(cfg.apiKey);
      if (pageToken) url += '&pageToken=' + encodeURIComponent(pageToken);

      const headers = getFirestoreAuthHeaders_(cfg);
      let firestoreError = '';
      const res = UrlFetchApp.fetch(url, { method: 'get', headers: headers, muteHttpExceptions: true });
      const code = res.getResponseCode();
      if (code < 200 || code >= 300) {
        firestoreError = (code === 401 || code === 403)
          ? 'Firestore read HTTP ' + code + ' (Permission denied — run configureFirestoreAuthUser in Apps Script)'
          : 'Firestore read HTTP ' + code;
        Logger.log('loadExistingLeadsState_ error: ' + firestoreError);
        break;
      }

      const json = JSON.parse(res.getContentText() || '{}');
      (json.documents || []).forEach(doc => {
        const f = doc.fields || {};
        const getStr = (k) => (f[k] && (f[k].stringValue !== undefined ? f[k].stringValue : '')) || '';
        const getNum = (k) => Number((f[k] && (f[k].doubleValue !== undefined ? f[k].doubleValue : f[k].integerValue !== undefined ? f[k].integerValue : 0)) || 0);
        const getArr = (k) => {
          if (!f[k] || !f[k].arrayValue || !f[k].arrayValue.values) return [];
          return f[k].arrayValue.values.map(v => {
            if (!v.mapValue || !v.mapValue.fields) return {};
            const mv = v.mapValue.fields;
            const obj = {};
            Object.keys(mv).forEach(mk => {
              obj[mk] = mv[mk].stringValue !== undefined ? mv[mk].stringValue :
                        mv[mk].doubleValue !== undefined ? mv[mk].doubleValue : '';
            });
            return obj;
          });
        };
        leads.push({
          id: getStr('id') || doc.name.split('/').pop(),
          date: getStr('date'),
          customerName: getStr('customerName'),
          contact: getStr('contact'),
          gst: getStr('gst'),
          product: getStr('product'),
          city: getStr('city'),
          state: getStr('state'),
          status: getStr('status'),
          paymentStatus: getStr('paymentStatus'),
          paymentReceivedAmount: getNum('paymentReceivedAmount'),
          transactionId: getStr('transactionId'),
          orderValue: getNum('orderValue'),
          dispatchDate: getStr('dispatchDate'),
          dispatchMethod: getStr('dispatchMethod'),
          trackingId: getStr('trackingId'),
          materialReachedDate: getStr('materialReachedDate'),
          followUpDate: getStr('followUpDate'),
          lostReason: getStr('lostReason'),
          remarks: getStr('remarks'),
          customerFeedback: getStr('customerFeedback'),
          customerRating: getStr('customerRating'),
          source: getStr('source'),
          timestamp: getNum('timestamp'),
          history: getArr('history'),
          productList: getArr('productList'),
          productPrices: getArr('productPrices'),
          salesPerson: getStr('salesPerson'),
          updatedAt: getStr('updatedAt')
        });
      });
      pageToken = json.nextPageToken || '';
      pages++;
    } while (pageToken && pages < 20);
  } catch (e) {
    Logger.log('Error loading Firestore leads: ' + e.message);
  }
  return leads;
}

// ─── SETUP ──────────────────────────────────────────────────────────────────── 

function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const ensureHeaderRow = (sheet, headers, bgColor, fontColor) => {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length)
      .setBackground(bgColor).setFontColor(fontColor || '#ffffff').setFontWeight('bold');
    sheet.setFrozenRows(1);
  };

  // 1. LEADS SHEET
  let leadsSheet = ss.getSheetByName(SHEET_NAMES.LEADS);
  if (!leadsSheet) leadsSheet = ss.insertSheet(SHEET_NAMES.LEADS);
  const leadsHeaders = [
    'id', 'date', 'customerName', 'contact', 'gst', 'product', 'city', 'state',
    'status', 'paymentStatus', 'paymentReceivedAmount', 'transactionId', 'orderValue',
    'dispatchDate', 'dispatchMethod', 'trackingId', 'materialReachedDate',
    'followUpDate', 'lostReason', 'remarks', 'customerFeedback', 'customerRating',
    'source', 'timestamp', 'history', 'productList', 'productPrices', 'salesPerson', 'updatedAt'
  ];
  ensureHeaderRow(leadsSheet, leadsHeaders, '#1a73e8', '#ffffff');
  leadsSheet.setColumnWidth(1, 80);
  leadsSheet.setColumnWidth(3, 180);
  leadsSheet.setColumnWidth(6, 160);
  leadsSheet.setColumnWidth(9, 140);
  leadsSheet.setColumnWidth(20, 300); // remarks
  leadsSheet.setColumnWidth(25, 300); // history
  leadsSheet.setColumnWidth(26, 300); // productList
  leadsSheet.setColumnWidth(27, 320); // productPrices

  // 1b. CUSTOMERS SHEET (Per-Client Latest Product Pricing & Profile)
  let customersSheet = ss.getSheetByName(SHEET_NAMES.CUSTOMERS);
  if (!customersSheet) customersSheet = ss.insertSheet(SHEET_NAMES.CUSTOMERS);
  const customersHeaders = [
    'id', 'customerName', 'contact', 'city', 'state', 'gst', 'salesPerson',
    'priceSummary', 'productPrices', 'latestInvoiceNumber', 'latestInvoiceDate', 'updatedAt'
  ];
  ensureHeaderRow(customersSheet, customersHeaders, '#0ea5e9', '#ffffff');
  customersSheet.setColumnWidth(2, 180);
  customersSheet.setColumnWidth(7, 340);
  customersSheet.setColumnWidth(8, 340);

  // 1c. CLIENT PRODUCT PRICES SHEET (Flat human-readable 1 row per Customer x Product)
  let clientPricesSheet = ss.getSheetByName(SHEET_NAMES.CLIENT_PRICES);
  if (!clientPricesSheet) clientPricesSheet = ss.insertSheet(SHEET_NAMES.CLIENT_PRICES);
  const clientPricesHeaders = [
    'customerId', 'customerName', 'contact', 'city', 'productName',
    'price', 'unit', 'gst', 'hsn', 'invoiceNumber', 'version', 'invoiceDate', 'leadId', 'source', 'updatedAt'
  ];
  ensureHeaderRow(clientPricesSheet, clientPricesHeaders, '#0284c7', '#ffffff');
  clientPricesSheet.setColumnWidth(2, 180);
  clientPricesSheet.setColumnWidth(5, 220);

  // 1d. CUSTOMER NOTES SHEET (Customer Notepad & Discussion Logs)
  let customerNotesSheet = ss.getSheetByName(SHEET_NAMES.CUSTOMER_NOTES);
  if (!customerNotesSheet) customerNotesSheet = ss.insertSheet(SHEET_NAMES.CUSTOMER_NOTES);
  const customerNotesHeaders = [
    'id', 'customerId', 'customerName', 'contact', 'city', 'state',
    'noteType', 'category', 'productName', 'title', 'content', 'pinned',
    'createdAt', 'updatedAt'
  ];
  ensureHeaderRow(customerNotesSheet, customerNotesHeaders, '#8b5cf6', '#ffffff');
  customerNotesSheet.setColumnWidth(3, 180);
  customerNotesSheet.setColumnWidth(9, 180);
  customerNotesSheet.setColumnWidth(10, 200);
  customerNotesSheet.setColumnWidth(11, 420);

  // 2. PRODUCTS SHEET 
  let productsSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  if (!productsSheet) productsSheet = ss.insertSheet(SHEET_NAMES.PRODUCTS);
  const productsHeaders = ['id', 'name', 'price', 'costPrice', 'hsn', 'gst', 'unit', 'category', 'updatedAt'];
  ensureHeaderRow(productsSheet, productsHeaders, '#34a853', '#ffffff');

  // 3. COMPANY SETTINGS SHEET 
  let settingsSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (!settingsSheet) settingsSheet = ss.insertSheet(SHEET_NAMES.SETTINGS);
  const settingsHeaders = ['key', 'value'];
  ensureHeaderRow(settingsSheet, settingsHeaders, '#fbbc04', '#000000');
  if (settingsSheet.getLastRow() < 2) {
    const defaultSettings = [
      ['name', ''],
      ['gst', ''],
      ['address', ''],
      ['email', ''],
      ['mobile', '']
    ];
    settingsSheet.getRange(2, 1, defaultSettings.length, 2).setValues(defaultSettings);
  }

  // Ensure API Secret exists for authenticating CRM requests
  const secret = ensureApiSecret_();
  Logger.log('CRM API Secret (copy to Settings -> Google Sheets -> API Secret): ' + secret);

  // 4. INVOICES SHEET 
  let invoicesSheet = ss.getSheetByName(SHEET_NAMES.INVOICES);
  if (!invoicesSheet) invoicesSheet = ss.insertSheet(SHEET_NAMES.INVOICES);
  const invoiceHeaders = [
    'id', 'invoiceNumber', 'invoiceDate', 'customerName', 'customerContact',
    'customerGst', 'customerCity', 'customerState', 'leadId', 'salesPerson', 'items',
    'totalAmount', 'otherCharges', 'roundOff', 'receivedAmount', 'paymentStatus', 'status', 'versions', 'latestVersion', 'createdAt', 'updatedAt'
  ];
  ensureHeaderRow(invoicesSheet, invoiceHeaders, '#9334e6', '#ffffff');

  // 5. MESSAGE TEMPLATES SHEET
  let templatesSheet = ss.getSheetByName(SHEET_NAMES.TEMPLATES);
  if (!templatesSheet) templatesSheet = ss.insertSheet(SHEET_NAMES.TEMPLATES);
  const templateHeaders = ['id', 'name', 'content', 'category', 'updatedAt'];
  ensureHeaderRow(templatesSheet, templateHeaders, '#ff5722', '#ffffff');

  // 6. SYNC LOG SHEET 
  let logSheet = ss.getSheetByName(SHEET_NAMES.SYNC_LOG);
  if (!logSheet) logSheet = ss.insertSheet(SHEET_NAMES.SYNC_LOG);
  const logHeaders = ['timestamp', 'action', 'recordId', 'status', 'details'];
  ensureHeaderRow(logSheet, logHeaders, '#ea4335', '#ffffff');

  Logger.log('✅ SYNC SETUP COMPLETE!');
  try {
    SpreadsheetApp.getUi().alert('✅ SYNC SETUP COMPLETE!\n\nCheck Apps Script Execution Log (View -> Logs) for your CRM_API_SECRET and paste it into CRM Settings.');
  } catch (e) {
    // getUi() is unavailable when executed directly from the standalone Apps Script editor
  }
}

// ─── SECURITY & AUTHENTICATION HELPERS ───────────────────────────────────────

function generateRandomHex_(byteLen) {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < byteLen * 2; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function ensureApiSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('CRM_API_SECRET');
  if (!secret) {
    // Combine Utilities.getUuid() entropy for a strong random secret
    secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('CRM_API_SECRET', secret);
  }
  return secret;
}

/**
 * Run this in Apps Script editor to generate/rotate your CRM_API_SECRET,
 * or view the current secret in Execution Log.
 */
function rotateApiSecret() {
  const props = PropertiesService.getScriptProperties();
  const secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  props.setProperty('CRM_API_SECRET', secret);
  Logger.log('NEW CRM_API_SECRET: ' + secret);
  return { success: true, secret: secret };
}

/**
 * Store Firebase Auth credentials for server-side Gmail -> Firestore sync
 * so Firestore Security Rules can strictly require authenticated users.
 */
function configureFirestoreAuthUser(email, password) {
  const props = PropertiesService.getScriptProperties();
  if (email) props.setProperty('CRM_FB_EMAIL', String(email).trim());
  if (password) props.setProperty('CRM_FB_PASSWORD', String(password));
  CacheService.getScriptCache().remove('CRM_FB_ID_TOKEN');
  props.deleteProperty('CRM_FB_AUTH_ERROR');
  Logger.log('Firestore sync auth user configured.');
  return { success: true };
}

function getFirestoreAuthHeaders_(cfg, fallbackIdToken) {
  const props = PropertiesService.getScriptProperties();
  const email = props.getProperty('CRM_FB_EMAIL');
  const password = props.getProperty('CRM_FB_PASSWORD');
  const cache = CacheService.getScriptCache();

  if (email && password && cfg.apiKey) {
    let token = cache.get('CRM_FB_ID_TOKEN');
    if (!token) {
      try {
        const authUrl = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + encodeURIComponent(cfg.apiKey);
        const res = UrlFetchApp.fetch(authUrl, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify({ email: email, password: password, returnSecureToken: true }),
          muteHttpExceptions: true
        });
        const code = res.getResponseCode();
        const text = res.getContentText() || '{}';
        if (code === 200) {
          const json = JSON.parse(text);
          if (json.idToken) {
            token = json.idToken;
            cache.put('CRM_FB_ID_TOKEN', token, 3000); // 50 mins
            props.deleteProperty('CRM_FB_AUTH_ERROR');
          }
        } else {
          let errMsg = 'HTTP ' + code;
          try {
            const errJson = JSON.parse(text);
            errMsg = (errJson.error && errJson.error.message) || errMsg;
          } catch (ignore) { }
          props.setProperty('CRM_FB_AUTH_ERROR', errMsg);
          Logger.log('Firestore Auth signInWithPassword failed: ' + errMsg);
        }
      } catch (e) {
        props.setProperty('CRM_FB_AUTH_ERROR', e.message);
        Logger.log('Firestore Auth signIn error: ' + e.message);
      }
    }
    if (token) return { Authorization: 'Bearer ' + token };
  }

  // Fallback: use authenticated Firebase ID token forwarded by the signed-in CRM app
  if (fallbackIdToken && String(fallbackIdToken).trim()) {
    const cleanToken = String(fallbackIdToken).trim();
    cache.put('CRM_FB_APP_ID_TOKEN', cleanToken, 2400); // 40 mins
    return { Authorization: 'Bearer ' + cleanToken };
  }

  const cachedAppToken = cache.get('CRM_FB_APP_ID_TOKEN');
  if (cachedAppToken) {
    return { Authorization: 'Bearer ' + cachedAppToken };
  }

  return {};
}

function constantTimeEquals_(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (!strA || !strB || strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

function verifyApiSecret_(provided) {
  const expected = PropertiesService.getScriptProperties().getProperty('CRM_API_SECRET');
  if (!expected) return false;
  return constantTimeEquals_(provided, expected);
}

// ─── SERVER-SIDE EMAIL OTP & NEW DEVICE SECURITY ALERTS ─────────────────────

function sha256Hex_(input) {
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(input), Utilities.Charset.UTF_8);
  return raw.map(b => ('0' + ((b < 0 ? b + 256 : b).toString(16))).slice(-2)).join('');
}

function escapeHtmlBasic_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseFirebaseJwtPayload_(idToken) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const bytes = Utilities.base64DecodeWebSafe(parts[1]);
    const jsonStr = Utilities.newBlob(bytes).getDataAsString('UTF-8');
    return JSON.parse(jsonStr);
  } catch (e) {
    return null;
  }
}

function getAllowedAuthEmails_() {
  const props = PropertiesService.getScriptProperties();
  const set = {};
  const addEmails = (raw) => {
    String(raw || '').split(/[,;\s]+/).forEach(part => {
      const clean = part.trim().toLowerCase();
      if (clean && clean.indexOf('@') !== -1) set[clean] = true;
    });
  };
  addEmails(props.getProperty('ALLOWED_AUTH_EMAILS'));
  addEmails(props.getProperty('CRM_FB_EMAIL'));
  return Object.keys(set);
}

function verifyFirebaseIdToken_(idToken, expectedEmail) {
  const cfg = getGmailSyncConfig_();
  const token = String(idToken || '').trim();
  if (!token) {
    return { ok: false, error: 'Authentication required: missing Firebase ID token.' };
  }
  if (!cfg.apiKey || !cfg.projectId) {
    return { ok: false, error: 'Server Firebase configuration is incomplete. Run configureGmailSync() or save settings in CRM.' };
  }

  // Strictly bind JWT claims to this Firebase project before calling Identity Toolkit
  const claims = parseFirebaseJwtPayload_(token);
  if (!claims || claims.aud !== cfg.projectId || claims.iss !== ('https://securetoken.google.com/' + cfg.projectId)) {
    return { ok: false, error: 'Firebase token does not belong to this CRM project.' };
  }
  if (!claims.exp || (claims.exp * 1000) <= Date.now()) {
    return { ok: false, error: 'Session token expired. Please refresh or sign in again.' };
  }

  try {
    const url = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(cfg.apiKey);
    const res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ idToken: token }),
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) {
      return { ok: false, error: 'Invalid or revoked Firebase session token.' };
    }
    const json = JSON.parse(res.getContentText() || '{}');
    const user = json.users && json.users[0];
    if (!user || !user.email || user.disabled) {
      return { ok: false, error: 'Could not verify active Firebase user.' };
    }
    const verifiedEmail = String(user.email).trim().toLowerCase();
    if (expectedEmail && verifiedEmail !== String(expectedEmail).trim().toLowerCase()) {
      return { ok: false, error: 'Token email mismatch.' };
    }

    const allowed = getAllowedAuthEmails_();
    if (allowed.length > 0 && allowed.indexOf(verifiedEmail) === -1) {
      logAction('AUTH_DENIED', 'token', '', 'Rejected non-owner email: ' + verifiedEmail);
      return { ok: false, error: 'Access denied: account ' + verifiedEmail + ' is not in the authorized owner allowlist.' };
    }

    return { ok: true, email: verifiedEmail, uid: String(user.localId || '') };
  } catch (e) {
    return { ok: false, error: 'Token verification error: ' + e.message };
  }
}

function getTrustedSecurityRecipients_(verifiedEmail) {
  const props = PropertiesService.getScriptProperties();
  const overrideEmail = String(props.getProperty('SECURITY_ALERT_EMAIL') || '').trim().toLowerCase();
  if (overrideEmail && overrideEmail.indexOf('@') !== -1) {
    return { primary: overrideEmail, allowed: [overrideEmail], locked: true };
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsData(ss, SHEET_NAMES.SETTINGS);
  const sellerEmail = String(settings.email || '').trim().toLowerCase();
  const crmFbEmail = String(props.getProperty('CRM_FB_EMAIL') || '').trim().toLowerCase();
  const allowSet = {};
  const add = (em) => {
    const clean = String(em || '').trim().toLowerCase();
    if (clean && clean.indexOf('@') !== -1) allowSet[clean] = true;
  };
  add(verifiedEmail);
  add(crmFbEmail);
  add(sellerEmail);
  getAllowedAuthEmails_().forEach(add);

  const list = Object.keys(allowSet);
  const primary = String(verifiedEmail || crmFbEmail || sellerEmail || list[0] || '').trim().toLowerCase();
  return { primary: primary, allowed: list, locked: false };
}

function resolveSecurityRecipient_(requestedEmail, verifiedEmail) {
  const info = getTrustedSecurityRecipients_(verifiedEmail);
  const req = String(requestedEmail || '').trim().toLowerCase();
  if (req) {
    if (info.allowed.indexOf(req) === -1) {
      return { ok: false, error: 'Unauthorized security email address. OTP can only be sent to your verified owner email.' };
    }
    return { ok: true, email: req };
  }
  if (!info.primary || info.primary.indexOf('@') === -1) {
    return { ok: false, error: 'No verified owner email configured for security delivery.' };
  }
  return { ok: true, email: info.primary };
}

function incrementRateWindow_(cacheKey, windowSeconds, maxCount) {
  const cache = CacheService.getScriptCache();
  const now = Date.now();
  let rec = null;
  try {
    const raw = cache.get(cacheKey);
    if (raw) rec = JSON.parse(raw);
  } catch (e) { rec = null; }

  if (!rec || !rec.resetAt || rec.resetAt <= now) {
    rec = { count: 1, resetAt: now + windowSeconds * 1000 };
    cache.put(cacheKey, JSON.stringify(rec), windowSeconds);
    return { allowed: true, count: 1, remainingSecs: windowSeconds };
  }

  if (rec.count >= maxCount) {
    return { allowed: false, count: rec.count, remainingSecs: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
  }

  rec.count += 1;
  const ttl = Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
  cache.put(cacheKey, JSON.stringify(rec), ttl);
  return { allowed: true, count: rec.count, remainingSecs: ttl };
}

function incrementDailyOtpCount_(maxPerDay) {
  const props = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Kolkata', 'yyyy-MM-dd');
  let rec = null;
  try {
    const raw = props.getProperty('CRM_OTP_DAILY_COUNT');
    if (raw) rec = JSON.parse(raw);
  } catch (e) { rec = null; }

  if (!rec || rec.day !== today) {
    rec = { day: today, count: 1 };
    props.setProperty('CRM_OTP_DAILY_COUNT', JSON.stringify(rec));
    return true;
  }
  if (rec.count >= maxPerDay) {
    return false;
  }
  rec.count += 1;
  props.setProperty('CRM_OTP_DAILY_COUNT', JSON.stringify(rec));
  return true;
}

function handleRequestLoginOtp_(body) {
  const tokenCheck = verifyFirebaseIdToken_(body.idToken, body.authEmail);
  if (!tokenCheck.ok) {
    logAction('OTP_REJECTED', 'auth', '', tokenCheck.error);
    return { success: false, error: tokenCheck.error };
  }

  const recipientRes = resolveSecurityRecipient_(body.alertEmail, tokenCheck.email);
  if (!recipientRes.ok) {
    logAction('OTP_HIJACK_BLOCKED', String(body.deviceId || '').slice(0, 12), '', 'Blocked unapproved OTP email target: ' + String(body.alertEmail || ''));
    return { success: false, error: recipientRes.error };
  }
  const recipient = recipientRes.email;
  const deviceId = String(body.deviceId || '').trim();
  if (!deviceId || deviceId.length < 12) {
    return { success: false, error: 'Missing valid device identifier.' };
  }

  const cache = CacheService.getScriptCache();
  const cooldownKey = 'OTP_CD_' + sha256Hex_(recipient).slice(0, 24);
  if (cache.get(cooldownKey)) {
    return { success: false, error: 'Please wait 60 seconds before requesting another OTP.' };
  }

  const sendRateWarningOnce = (titleMsg, detailMsg) => {
    const warnKey = 'OTP_RATE_WARN_' + sha256Hex_(recipient).slice(0, 16);
    if (!cache.get(warnKey)) {
      cache.put(warnKey, '1', 3600);
      try {
        sendSecurityEmail_(
          recipient,
          '[IndiaMART CRM SECURITY] ' + titleMsg,
          titleMsg + '\n\n' + detailMsg + '\nDevice: ' + (body.deviceLabel || 'Unknown Device') + '\nIf this was not you, change your Firebase password immediately.',
          '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;background:#0f172a;color:#f8fafc;padding:24px;border-radius:12px;border:1px solid #ef4444;">' +
            '<h2 style="margin:0 0 10px;color:#ef4444;">' + escapeHtmlBasic_(titleMsg) + '</h2>' +
            '<p style="font-size:13px;color:#cbd5e1;">' + escapeHtmlBasic_(detailMsg) + '</p>' +
            '<p style="font-size:12px;color:#fca5a5;"><strong>Device:</strong> ' + escapeHtmlBasic_(body.deviceLabel || 'Unknown Device') + '</p>' +
            '<p style="font-size:12px;color:#fca5a5;">OTP requests are temporarily throttled. Change your password immediately if you did not initiate these requests.</p>' +
          '</div>'
        );
      } catch (e) { /* ignore alert failure */ }
    }
  };

  // Strict multi-tier anti-abuse limits: 3/hour per device, 6/hour globally, 15/day globally
  const devLimit = incrementRateWindow_('OTP_DEV_' + sha256Hex_(deviceId).slice(0, 24), 3600, 3);
  if (!devLimit.allowed) {
    logAction('OTP_RATE_LIMIT', deviceId.slice(0, 12), '', 'Per-device hourly OTP limit exceeded');
    sendRateWarningOnce('Repeated OTP Requests Blocked', 'This device exceeded 3 OTP requests within 1 hour.');
    return { success: false, error: 'Too many OTP requests from this device. Try again in ' + Math.ceil(devLimit.remainingSecs / 60) + ' minute(s).' };
  }

  const globalHourLimit = incrementRateWindow_('OTP_GLB_HR', 3600, 6);
  if (!globalHourLimit.allowed) {
    logAction('OTP_RATE_LIMIT', deviceId.slice(0, 12), '', 'Global hourly OTP limit exceeded');
    sendRateWarningOnce('High OTP Request Volume Blocked', 'Global hourly limit of 6 OTP emails reached across devices.');
    return { success: false, error: 'Too many OTP requests across devices. Try again in ' + Math.ceil(globalHourLimit.remainingSecs / 60) + ' minute(s).' };
  }

  if (!incrementDailyOtpCount_(15)) {
    logAction('OTP_DAILY_LIMIT', deviceId.slice(0, 12), '', 'Daily OTP cap (15) exceeded');
    return { success: false, error: 'Daily Email OTP limit reached (15/day) for security protection. Use Authenticator App or Backup Code.' };
  }

  // Generate 6-digit OTP using UUID entropy
  const entropyHex = Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  const otpNum = 100000 + (parseInt(entropyHex, 16) % 900000);
  const otp = String(otpNum);
  const salt = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  const hash = sha256Hex_(salt + ':' + otp);

  const otpKey = 'OTP_DATA_' + sha256Hex_(recipient + ':' + deviceId).slice(0, 24);

  const reason = escapeHtmlBasic_(body.reason || 'Sign-In Verification');
  const deviceLabel = escapeHtmlBasic_(body.deviceLabel || 'Unknown Device');
  const timeStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Kolkata', 'dd MMM yyyy, hh:mm:ss a z');

  const subject = '[IndiaMART CRM] ' + otp + ' is your security verification code';
  const plainBody =
    'IndiaMART CRM Security Verification\n\n' +
    'Your 6-digit verification code is: ' + otp + '\n' +
    'Valid for: 10 minutes\n' +
    'Reason: ' + (body.reason || 'Sign-In Verification') + '\n' +
    'Device: ' + (body.deviceLabel || 'Unknown Device') + '\n' +
    'Time: ' + timeStr + '\n\n' +
    'SECURITY WARNING: If you did NOT attempt to sign in, someone may have your password. Change your password immediately and revoke trusted devices in Settings.';

  const htmlBody =
    '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;background:#0f172a;color:#f8fafc;padding:24px;border-radius:12px;border:1px solid #1e293b;">' +
      '<h2 style="margin:0 0 8px;color:#10b981;">IndiaMART CRM Security</h2>' +
      '<p style="margin:0 0 16px;color:#94a3b8;font-size:13px;">' + reason + '</p>' +
      '<div style="background:#020617;border:1px solid #10b981;border-radius:10px;padding:18px;text-align:center;margin-bottom:18px;">' +
        '<div style="font-size:11px;color:#94a3b8;letter-spacing:1.5px;text-transform:uppercase;margin-bottom:6px;">One-Time Verification Code</div>' +
        '<div style="font-size:32px;font-weight:800;letter-spacing:6px;color:#10b981;font-family:monospace;">' + otp + '</div>' +
        '<div style="font-size:12px;color:#cbd5e1;margin-top:6px;">Expires in 10 minutes</div>' +
      '</div>' +
      '<table style="width:100%;font-size:12px;color:#cbd5e1;border-collapse:collapse;margin-bottom:16px;">' +
        '<tr><td style="padding:4px 0;color:#94a3b8;">Device:</td><td style="padding:4px 0;font-weight:bold;">' + deviceLabel + '</td></tr>' +
        '<tr><td style="padding:4px 0;color:#94a3b8;">Time:</td><td style="padding:4px 0;">' + escapeHtmlBasic_(timeStr) + '</td></tr>' +
      '</table>' +
      '<div style="background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);border-radius:8px;padding:12px;font-size:12px;color:#fca5a5;">' +
        '<strong>Did not recognize this login?</strong> Someone may know your password. Do NOT share this code. Change your Firebase password immediately.' +
      '</div>' +
    '</div>';

  // Send email FIRST before writing OTP cache or 60s cooldown so failed sends do not trigger cooldown
  sendSecurityEmail_(recipient, subject, plainBody, htmlBody);

  cache.put(otpKey, JSON.stringify({
    hash: hash,
    salt: salt,
    attempts: 0,
    deviceId: deviceId,
    email: recipient,
    createdAt: Date.now()
  }), 600); // 10 minutes
  cache.put(cooldownKey, '1', 60); // 60s cooldown

  logAction('OTP_SENT', deviceId.slice(0, 12), '', 'Sent OTP to ' + recipient + ' (' + (body.deviceLabel || 'Unknown') + ')');
  return { success: true, sentTo: 'your registered email', cooldownSecs: 60 };
}

/**
 * Run this function ONCE in Google Apps Script Editor (Run -> authorizeEmailOtp)
 * to grant permission to send security OTP and New Device Alert emails.
 */
function authorizeEmailOtp() {
  const recRes = resolveSecurityRecipient_('', '');
  const email = Session.getActiveUser().getEmail() || (recRes.ok ? recRes.email : '');
  if (email) {
    MailApp.sendEmail({
      to: email,
      subject: '[IndiaMART CRM] Email OTP & Security Alerts Authorized',
      body: 'Email OTP and New Device Security Alerts are now authorized for IndiaMART CRM.'
    });
  }
  Logger.log('Email OTP permission authorized for: ' + email);
  return { success: true, authorizedFor: email };
}

function sendSecurityEmail_(recipient, subject, plainBody, htmlBody) {
  try {
    MailApp.sendEmail({
      to: recipient,
      subject: subject,
      body: plainBody,
      htmlBody: htmlBody
    });
    return;
  } catch (mailErr) {
    try {
      GmailApp.sendEmail(recipient, subject, plainBody, { htmlBody: htmlBody });
      return;
    } catch (gmailErr) {
      throw new Error('Email permission not authorized yet. In Google Apps Script Editor, select "authorizeEmailOtp", click Run to allow email permission, then Deploy -> Manage deployments -> New version. (' + mailErr.message + ')');
    }
  }
}

function handleVerifyLoginOtp_(body) {
  const tokenCheck = verifyFirebaseIdToken_(body.idToken, body.authEmail);
  if (!tokenCheck.ok) {
    return { success: false, error: tokenCheck.error };
  }

  const recipientRes = resolveSecurityRecipient_(body.alertEmail, tokenCheck.email);
  if (!recipientRes.ok) {
    return { success: false, error: recipientRes.error };
  }
  const recipient = recipientRes.email;
  const deviceId = String(body.deviceId || '').trim();
  const otp = String(body.otp || '').replace(/\s+/g, '');
  if (!recipient || !deviceId || !/^\d{6}$/.test(otp)) {
    return { success: false, error: 'Enter a valid 6-digit verification code.' };
  }

  const cache = CacheService.getScriptCache();
  const otpKey = 'OTP_DATA_' + sha256Hex_(recipient + ':' + deviceId).slice(0, 24);
  const raw = cache.get(otpKey);
  if (!raw) {
    return { success: false, error: 'Verification code expired or not requested for this device. Please send a new code.' };
  }

  let record;
  try {
    record = JSON.parse(raw);
  } catch (e) {
    cache.remove(otpKey);
    return { success: false, error: 'Invalid OTP state. Please request a new code.' };
  }

  if (record.deviceId !== deviceId || record.email !== recipient) {
    return { success: false, error: 'Verification code does not match this device session.' };
  }

  const actualHash = sha256Hex_(record.salt + ':' + otp);
  if (!constantTimeEquals_(actualHash, record.hash)) {
    const attempts = (record.attempts || 0) + 1;
    if (attempts >= 5) {
      cache.remove(otpKey);
      logAction('OTP_LOCKOUT', deviceId.slice(0, 12), '', 'Max OTP attempts exceeded for ' + recipient);
      return { success: false, error: 'Too many invalid attempts. Request a new verification code.' };
    }
    record.attempts = attempts;
    cache.put(otpKey, JSON.stringify(record), 600);
    return { success: false, error: 'Invalid verification code (' + (5 - attempts) + ' attempts left).' };
  }

  cache.remove(otpKey);
  logAction('OTP_VERIFIED', deviceId.slice(0, 12), '', 'Verified login OTP for ' + recipient);
  return { success: true, verified: true };
}

function handleSendSecurityAlert_(body) {
  const tokenCheck = verifyFirebaseIdToken_(body.idToken, body.authEmail);
  if (!tokenCheck.ok) return { success: false, error: tokenCheck.error };

  const recipientRes = resolveSecurityRecipient_(body.alertEmail, tokenCheck.email);
  if (!recipientRes.ok) return { success: false, error: recipientRes.error };
  const recipient = recipientRes.email;

  const deviceId = String(body.deviceId || '').slice(0, 24);
  const alertRateKey = 'ALERT_CD_' + sha256Hex_(recipient + ':' + deviceId + ':' + String(body.title || '')).slice(0, 20);
  const cache = CacheService.getScriptCache();
  if (cache.get(alertRateKey)) {
    return { success: true, throttled: true };
  }
  cache.put(alertRateKey, '1', 300); // Max 1 identical security alert per 5 min

  const eventTitle = escapeHtmlBasic_(body.title || 'New Device Sign-In Alert');
  const deviceLabel = escapeHtmlBasic_(body.deviceLabel || 'Unknown Device');
  const method = escapeHtmlBasic_(body.method || 'Verified');
  const timeStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Kolkata', 'dd MMM yyyy, hh:mm:ss a z');

  sendSecurityEmail_(
    recipient,
    '[IndiaMART CRM Security Alert] ' + (body.title || 'New Device Sign-In'),
    'Security Alert: ' + (body.title || 'New Device Sign-In') + '\n' +
      'Device: ' + (body.deviceLabel || 'Unknown Device') + '\n' +
      'Method: ' + (body.method || 'Verified') + '\n' +
      'Time: ' + timeStr + '\n\n' +
      'If this was not you, change your password and revoke all trusted devices immediately in CRM Settings.',
    '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;background:#0f172a;color:#f8fafc;padding:24px;border-radius:12px;border:1px solid #334155;">' +
      '<h2 style="margin:0 0 10px;color:#f59e0b;">' + eventTitle + '</h2>' +
      '<p style="font-size:13px;color:#cbd5e1;margin:0 0 14px;">A sign-in event was detected on your IndiaMART CRM account.</p>' +
      '<div style="background:#020617;border-radius:8px;padding:12px 14px;font-size:12px;color:#cbd5e1;margin-bottom:14px;">' +
        '<div><strong>Device:</strong> ' + deviceLabel + '</div>' +
        '<div style="margin-top:4px;"><strong>Verification:</strong> ' + method + '</div>' +
        '<div style="margin-top:4px;"><strong>Time:</strong> ' + escapeHtmlBasic_(timeStr) + '</div>' +
      '</div>' +
      '<div style="font-size:12px;color:#fca5a5;">If you do not recognize this device, sign in from a trusted device, change your password, and click <strong>Revoke All Devices</strong> in Settings.</div>' +
    '</div>'
  );

  logAction('SECURITY_ALERT', deviceId.slice(0, 12), '', (body.title || 'Alert') + ' -> ' + recipient);
  return { success: true };
}

// ─── SERVER-SIDE TOTP SECRET VAULT & OWNER EMAIL LOCK ─────────────────────────

function base32DecodeBytes_(str) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = alphabet.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return out;
}

function verifyTotpSecret_(secret, code) {
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode) || !secret) return false;
  const secretBytes = base32DecodeBytes_(secret);
  if (secretBytes.length < 10) return false;

  const keySigned = secretBytes.map(b => (b > 127 ? b - 256 : b));
  const currentStep = Math.floor(Date.now() / 1000 / 30);
  for (let delta = -1; delta <= 1; delta++) {
    const step = currentStep + delta;
    const msgBytes = [];
    let tmp = step;
    for (let j = 7; j >= 0; j--) {
      const ub = tmp & 0xff;
      msgBytes[j] = ub > 127 ? ub - 256 : ub;
      tmp = Math.floor(tmp / 256);
    }
    const hmacSigned = Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_1, msgBytes, keySigned);
    const sig = hmacSigned.map(b => (b < 0 ? b + 256 : b));
    const offset = sig[sig.length - 1] & 0x0f;
    const binCode = ((sig[offset] & 0x7f) << 24) |
      ((sig[offset + 1] & 0xff) << 16) |
      ((sig[offset + 2] & 0xff) << 8) |
      (sig[offset + 3] & 0xff);
    const expected = ('000000' + (binCode % 1000000)).slice(-6);
    if (constantTimeEquals_(cleanCode, expected)) return true;
  }
  return false;
}

function configureSecurityPolicy(alertEmail, allowedEmailsCsv) {
  const props = PropertiesService.getScriptProperties();
  if (alertEmail && String(alertEmail).indexOf('@') !== -1) {
    props.setProperty('SECURITY_ALERT_EMAIL', String(alertEmail).trim().toLowerCase());
  }
  if (allowedEmailsCsv) {
    props.setProperty('ALLOWED_AUTH_EMAILS', String(allowedEmailsCsv).trim().toLowerCase());
  }
  return {
    success: true,
    securityAlertEmail: props.getProperty('SECURITY_ALERT_EMAIL') || '',
    allowedAuthEmails: getAllowedAuthEmails_()
  };
}

function handleSaveServerTotp_(body) {
  const tokenCheck = verifyFirebaseIdToken_(body.idToken, body.authEmail);
  if (!tokenCheck.ok) return { success: false, error: tokenCheck.error };

  const props = PropertiesService.getScriptProperties();
  const existingSecret = String(props.getProperty('CRM_TOTP_SECRET') || '').trim();
  const actionType = body.enabled ? 'enable' : 'disable';

  if (actionType === 'enable') {
    const newSecret = String(body.secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    const code = String(body.code || '').replace(/\s+/g, '');
    if (newSecret.length < 16 || !/^\d{6}$/.test(code)) {
      return { success: false, error: 'Valid TOTP secret and 6-digit verification code are required.' };
    }
    if (existingSecret && existingSecret !== newSecret && !body.confirmExistingCode && !body.bypassReason) {
      return { success: false, error: 'Disable existing Authenticator 2FA first before replacing secret.' };
    }
    if (!verifyTotpSecret_(newSecret, code)) {
      return { success: false, error: 'Invalid 6-digit Authenticator verification code.' };
    }
    props.setProperty('CRM_TOTP_SECRET', newSecret);
    logAction('SERVER_TOTP_SAVED', String(body.deviceId || '').slice(0, 12), '', 'Server-side TOTP secret vaulted by ' + tokenCheck.email);
    return { success: true, totpServerStored: true };
  }

  // Disable server TOTP: require EITHER valid TOTP code OR verified Email OTP
  if (existingSecret) {
    const totpCode = String(body.code || '').replace(/\s+/g, '');
    if (/^\d{6}$/.test(totpCode) && verifyTotpSecret_(existingSecret, totpCode)) {
      props.deleteProperty('CRM_TOTP_SECRET');
      logAction('SERVER_TOTP_DISABLED', String(body.deviceId || '').slice(0, 12), '', 'Disabled via TOTP by ' + tokenCheck.email);
      return { success: true, totpServerStored: false };
    }
    if (/^\d{6}$/.test(String(body.emailOtp || '').replace(/\s+/g, ''))) {
      const otpCheck = handleVerifyLoginOtp_({
        idToken: body.idToken,
        authEmail: body.authEmail,
        alertEmail: body.alertEmail,
        otp: body.emailOtp,
        deviceId: body.deviceId,
      });
      if (!otpCheck.success) return otpCheck;
      props.deleteProperty('CRM_TOTP_SECRET');
      logAction('SERVER_TOTP_RESET_EMAIL', String(body.deviceId || '').slice(0, 12), '', 'Disabled via Email OTP by ' + tokenCheck.email);
      return { success: true, totpServerStored: false };
    }
    return { success: false, error: 'Valid Authenticator code or Email OTP required to disable 2FA.' };
  }

  props.deleteProperty('CRM_TOTP_SECRET');
  return { success: true, totpServerStored: false };
}

function handleVerifyServerTotp_(body) {
  const tokenCheck = verifyFirebaseIdToken_(body.idToken, body.authEmail);
  if (!tokenCheck.ok) return { success: false, error: tokenCheck.error };

  const deviceId = String(body.deviceId || 'unknown').slice(0, 24);
  const limit = incrementRateWindow_('TOTP_TRY_' + sha256Hex_(tokenCheck.email + ':' + deviceId).slice(0, 20), 300, 6);
  if (!limit.allowed) {
    return { success: false, error: 'Too many invalid 2FA attempts. Wait ' + limit.remainingSecs + 's before retrying.' };
  }

  const secret = String(PropertiesService.getScriptProperties().getProperty('CRM_TOTP_SECRET') || '').trim();
  if (!secret) {
    return { success: false, error: 'Server TOTP secret is not configured.' };
  }

  if (!verifyTotpSecret_(secret, body.code)) {
    logAction('TOTP_FAILED', deviceId.slice(0, 12), '', 'Invalid server TOTP attempt for ' + tokenCheck.email);
    return { success: false, error: 'Invalid 6-digit Authenticator code.' };
  }

  logAction('TOTP_VERIFIED', deviceId.slice(0, 12), '', 'Verified server TOTP for ' + tokenCheck.email);
  return { success: true, verified: true };
}

function handleSaveSecurityPolicy_(body) {
  const tokenCheck = verifyFirebaseIdToken_(body.idToken, body.authEmail);
  if (!tokenCheck.ok) return { success: false, error: tokenCheck.error };

  const props = PropertiesService.getScriptProperties();
  const currentOverride = String(props.getProperty('SECURITY_ALERT_EMAIL') || '').trim().toLowerCase();
  const nextAlertEmail = String(body.securityAlertEmail || '').trim().toLowerCase();

  // Updating server security alert email requires either matching current verified owner email OR valid Email OTP / TOTP proof
  if (nextAlertEmail) {
    if (nextAlertEmail.indexOf('@') === -1) {
      return { success: false, error: 'Invalid security email format.' };
    }
    const serverSecret = String(props.getProperty('CRM_TOTP_SECRET') || '').trim();
    const hasTotpProof = serverSecret && /^\d{6}$/.test(String(body.totpCode || '')) && verifyTotpSecret_(serverSecret, body.totpCode);
    const isSelfOwner = nextAlertEmail === tokenCheck.email;

    if (!isSelfOwner && currentOverride !== nextAlertEmail && !hasTotpProof) {
      // Must verify OTP sent to the currently trusted recipient (tokenCheck.email / currentOverride) first
      if (!/^\d{6}$/.test(String(body.emailOtp || ''))) {
        return { success: false, error: 'Changing security email to a different address requires verifying a current TOTP code or Email OTP.' };
      }
      const otpRes = handleVerifyLoginOtp_({
        idToken: body.idToken,
        authEmail: body.authEmail,
        alertEmail: currentOverride || tokenCheck.email,
        otp: body.emailOtp,
        deviceId: body.deviceId,
      });
      if (!otpRes.success) return otpRes;
    }

    props.setProperty('SECURITY_ALERT_EMAIL', nextAlertEmail);
    logAction('SECURITY_EMAIL_LOCKED', String(body.deviceId || '').slice(0, 12), '', 'Locked security alert email to ' + nextAlertEmail);
  }

  if (Array.isArray(body.allowedAuthEmails)) {
    const cleanList = body.allowedAuthEmails
      .map(e => String(e || '').trim().toLowerCase())
      .filter(e => e && e.indexOf('@') !== -1);
    if (cleanList.indexOf(tokenCheck.email) === -1) {
      cleanList.unshift(tokenCheck.email);
    }
    const unique = [];
    cleanList.forEach(e => { if (unique.indexOf(e) === -1) unique.push(e); });
    props.setProperty('ALLOWED_AUTH_EMAILS', unique.join(','));
    logAction('OWNER_ALLOWLIST_SAVED', String(body.deviceId || '').slice(0, 12), '', 'Allowed emails: ' + unique.join(', '));
  }

  return {
    success: true,
    securityAlertEmail: props.getProperty('SECURITY_ALERT_EMAIL') || '',
    allowedAuthEmails: getAllowedAuthEmails_()
  };
}

// ─── SCOPED BOOKMARKLET LEAD SYNC (WRITE-ONLY TO LEADS) ──────────────────────

function getOrRotateBookmarkletToken_(rotate) {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('BOOKMARKLET_SYNC_TOKEN');
  if (!token || rotate) {
    token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('BOOKMARKLET_SYNC_TOKEN', token);
    if (rotate) {
      logAction('BOOKMARKLET_TOKEN_ROTATED', 'auth', '', 'Rotated scoped bookmarklet sync token');
    }
  }
  return token;
}

function handleBookmarkletSyncLeads_(body) {
  const expectedToken = PropertiesService.getScriptProperties().getProperty('BOOKMARKLET_SYNC_TOKEN');
  if (!expectedToken || !constantTimeEquals_(body.bookmarkletToken, expectedToken)) {
    logAction('BOOKMARKLET_UNAUTHORIZED', 'sync', '', 'Rejected bookmarklet sync with invalid/missing token');
    return { success: false, error: 'Unauthorized bookmarklet token. Re-drag Sync to CRM from CRM Settings.' };
  }

  const limit = incrementRateWindow_('BM_SYNC_10M', 600, 30);
  if (!limit.allowed) {
    return { success: false, error: 'Rate limit exceeded. Try again in ' + limit.remainingSecs + 's.' };
  }

  const items = Array.isArray(body.leads) ? body.leads.slice(0, 25) : [];
  if (items.length === 0) {
    return { success: true, results: [] };
  }

  const cfg = getGmailSyncConfig_();
  if (!cfg.projectId) {
    return { success: false, error: 'Firebase Project ID not configured in Apps Script.' };
  }

  const authHeaders = getFirestoreAuthHeaders_(cfg, body.fallbackIdToken || '');
  if (!authHeaders || !authHeaders.Authorization) {
    return {
      success: false,
      error: 'Apps Script Firebase session missing. Click Gmail Sync once in CRM tab or run configureFirestoreAuthUser() in Apps Script.'
    };
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lock = LockService.getScriptLock();
  lock.tryLock(8000);

  const results = [];
  try {
    // Load live recent/matching Firestore + Sheet leads so stale bookmarklets NEVER create duplicates (e.g. IM568 + IM569)
    const existingState = loadExistingLeadsState_(ss, cfg, authHeaders, items);
    const existingLeads = existingState.leads || [];
    const existingById = {};
    existingLeads.forEach(ex => { if (ex && ex.id) existingById[ex.id] = ex; });
    let nextIdNum = existingState.nextIdNum || 1;

    for (let i = 0; i < items.length; i++) {
      const l = items[i];
      const requestedId = String(l && l.id || '').trim();
      const customerName = String(l && l.customerName || '').trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(requestedId) || !customerName) {
        results.push({ id: requestedId || 'unknown', ok: false, error: 'Invalid lead id or customerName' });
        continue;
      }

      const incomingCandidate = {
        id: requestedId,
        date: String(l.date || ''),
        customerName: customerName.slice(0, 140),
        contact: normalizeContactAny_(l.contact) || normalizeIndianMobile_(l.contact) || String(l.contact || '').slice(0, 32),
        product: String(l.product || 'IndiaMART Enquiry').slice(0, 200),
        status: String(l.status || 'New Enquiry').slice(0, 60),
        followUpDate: String(l.followUpDate || '').slice(0, 32),
        orderValue: Number(l.orderValue) || 0,
        remarks: String(l.remarks || '').slice(0, 1000),
        state: String(l.state || '').slice(0, 80),
        city: String(l.city || '').slice(0, 80),
        source: String(l.source || 'IndiaMART Direct').slice(0, 80),
        timestamp: Number(l.timestamp) || Date.now(),
        productList: Array.isArray(l.productList) ? l.productList.slice(0, 20) : [],
        history: Array.isArray(l.history) && l.history.length ? l.history.slice(0, 30) : [{ status: String(l.status || 'New Enquiry'), timestamp: Date.now() }],
        updatedAt: new Date().toISOString()
      };

      let matchedExisting = null;
      if (l.isExisting && existingById[requestedId]) {
        const exById = existingById[requestedId];
        const exPh = normalizeContactAny_(exById.contact) || normalizeIndianMobile_(exById.contact);
        const inPh = normalizeContactAny_(incomingCandidate.contact) || normalizeIndianMobile_(incomingCandidate.contact);
        // Never overwrite an existing doc via stale ID match if both have distinct valid phone numbers
        if (!(exPh && inPh && exPh !== inPh)) {
          matchedExisting = exById;
        }
      }
      if (!matchedExisting) {
        matchedExisting = findDuplicateLead_(existingLeads, incomingCandidate);
      }

      if (matchedExisting) {
        const bestName = !isGenericName_(matchedExisting.customerName)
          ? matchedExisting.customerName
          : (!isGenericName_(incomingCandidate.customerName) ? incomingCandidate.customerName : (matchedExisting.customerName || incomingCandidate.customerName));
        const bestCity = matchedExisting.city || incomingCandidate.city || '';
        const bestState = matchedExisting.state || incomingCandidate.state || '';
        const existingPhone = normalizeContactAny_(matchedExisting.contact) || normalizeIndianMobile_(matchedExisting.contact);
        const bestContact = existingPhone ? matchedExisting.contact : incomingCandidate.contact;
        const bestDate = matchedExisting.date || incomingCandidate.date;
        const bestTimestamp = Number(matchedExisting.timestamp) > 0 ? matchedExisting.timestamp : incomingCandidate.timestamp;
        const bestProduct = !isGenericProduct_(matchedExisting.product)
          ? matchedExisting.product
          : (!isGenericProduct_(incomingCandidate.product) ? incomingCandidate.product : matchedExisting.product);

        const mergedPayload = Object.assign({}, matchedExisting, {
          id: matchedExisting.id,
          date: bestDate,
          customerName: bestName,
          contact: bestContact,
          product: bestProduct,
          city: bestCity,
          state: bestState,
          timestamp: bestTimestamp,
          updatedAt: new Date().toISOString()
        });
        const updateFields = ['id', 'customerName', 'contact', 'city', 'state', 'product', 'updatedAt'];
        if (!matchedExisting.date && bestDate) updateFields.push('date');
        if (!(Number(matchedExisting.timestamp) > 0) && bestTimestamp) updateFields.push('timestamp');

        const fsRes = pushLeadToFirestore_(cfg, mergedPayload, authHeaders, updateFields);
        if (fsRes.ok) {
          matchedExisting.customerName = bestName;
          matchedExisting.contact = bestContact;
          matchedExisting.city = bestCity;
          matchedExisting.state = bestState;
          matchedExisting.product = bestProduct;
          matchedExisting.date = bestDate;
          matchedExisting.timestamp = bestTimestamp;
          results.push({ id: matchedExisting.id, ok: true, deduped: true });
        } else {
          results.push({ id: matchedExisting.id, ok: false, code: fsRes.code, error: 'Firestore HTTP ' + fsRes.code });
        }
        continue;
      }

      // Truly new lead: ensure collision-free ID on server with currentDocument.exists=false retry
      let docId = existingById[requestedId]
        ? ('IM' + String(nextIdNum++).padStart(3, '0'))
        : requestedId;
      const numMatch = docId.match(/^IM(\d+)$/);
      if (numMatch) {
        const nVal = parseInt(numMatch[1], 10);
        if (!isNaN(nVal) && nVal >= nextIdNum) nextIdNum = nVal + 1;
      }

      let payload = Object.assign({}, incomingCandidate, { id: docId });
      let fsRes = pushLeadToFirestore_(cfg, payload, authHeaders, null, true);
      let retries = 0;
      while (!fsRes.ok && (fsRes.code === 400 || fsRes.code === 409 || fsRes.code === 412) && retries < 15) {
        retries++;
        docId = 'IM' + String(nextIdNum++).padStart(3, '0');
        while (existingById[docId]) {
          docId = 'IM' + String(nextIdNum++).padStart(3, '0');
        }
        payload = Object.assign({}, incomingCandidate, { id: docId });
        fsRes = pushLeadToFirestore_(cfg, payload, authHeaders, null, true);
      }

      if (fsRes.ok) {
        appendLeadToSheet_(ss, payload);
        const tracked = {
          id: docId,
          customerName: payload.customerName,
          date: payload.date,
          contact: normalizeContactAny_(payload.contact) || payload.contact,
          product: payload.product,
          status: payload.status,
          city: payload.city,
          state: payload.state,
          remarks: payload.remarks,
          timestamp: payload.timestamp
        };
        existingLeads.push(tracked);
        existingById[docId] = tracked;
        results.push({ id: docId, ok: true, deduped: false });
      } else {
        results.push({ id: docId, ok: false, code: fsRes.code, error: 'Firestore HTTP ' + fsRes.code });
      }
    }
  } finally {
    try { lock.releaseLock(); } catch (ignore) { }
  }

  const okCount = results.filter(r => r.ok).length;
  logAction('BOOKMARKLET_SYNC', 'batch', '', 'Synced ' + okCount + '/' + results.length + ' leads from Seller Panel');
  return { success: true, results: results };
}

// ─── HTTP ROUTER ────────────────────────────────────────────────────────────── 

function doGet(e) {
  // GET disabled for security: prevents secret leakage in URLs/logs and CSRF/GET state mutation.
  return buildResponse({ success: false, error: 'GET requests are disabled. Use authenticated POST requests.' });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return buildResponse({ success: false, error: 'Invalid JSON body' });
  }

  const action = body.action;

  // Scoped write-only Bookmarklet endpoint: authenticated by dedicated BOOKMARKLET_SYNC_TOKEN
  // (never exposes CRM_API_SECRET or full database read permissions to the Seller Panel bookmarklet).
  if (action === 'bookmarkletSyncLeads') {
    try {
      return buildResponse(handleBookmarkletSyncLeads_(body));
    } catch (err) {
      logAction('ERROR', action, '', err.message);
      return buildResponse({ success: false, error: err.message });
    }
  }

  if (!verifyApiSecret_(body.apiSecret)) {
    logAction('UNAUTHORIZED', String(body.action || 'unknown'), '', 'Rejected request with invalid/missing apiSecret');
    return buildResponse({ success: false, error: 'Unauthorized: invalid or missing API secret.' });
  }

  // Enforce verified Firebase ID Token + Owner Allowlist on every Apps Script action whenever Firebase is configured
  const fbCfg = getGmailSyncConfig_();
  if (fbCfg.projectId && fbCfg.apiKey) {
    const authCheck = verifyFirebaseIdToken_(body.idToken, body.authEmail);
    if (!authCheck.ok) {
      logAction('TOKEN_REJECTED', String(action || 'unknown'), '', authCheck.error);
      return buildResponse({ success: false, error: authCheck.error });
    }
  }

  let result;
  try {
    switch (action) {
      case 'getAll': result = getAll(); break;
      case 'getSettings':
        result = { success: true, settings: getSettingsData(SpreadsheetApp.getActiveSpreadsheet(), SHEET_NAMES.SETTINGS) };
        break;
      case 'syncAll': result = syncAll(body); break;
      case 'saveFirebaseConfig':
        result = configureGmailSync(body.projectId, body.sellerMobile, body.apiKey);
        break;
      case 'syncGmailLeads':
        if (body.projectId || body.apiKey || body.sellerMobile) {
          configureGmailSync(body.projectId, body.sellerMobile, body.apiKey);
        }
        result = syncIndiaMartGmailLeads(body.idToken || '');
        break;
      case 'requestLoginOtp':
        result = handleRequestLoginOtp_(body);
        break;
      case 'verifyLoginOtp':
        result = handleVerifyLoginOtp_(body);
        break;
      case 'sendSecurityAlert':
        result = handleSendSecurityAlert_(body);
        break;
      case 'saveServerTotp':
        result = handleSaveServerTotp_(body);
        break;
      case 'verifyServerTotp':
        result = handleVerifyServerTotp_(body);
        break;
      case 'saveSecurityPolicy':
        result = handleSaveSecurityPolicy_(body);
        break;
      case 'getBookmarkletToken':
        result = { success: true, bookmarkletToken: getOrRotateBookmarkletToken_(false) };
        break;
      case 'rotateBookmarkletToken':
        result = { success: true, bookmarkletToken: getOrRotateBookmarkletToken_(true) };
        break;
      default:
        result = { success: false, error: 'Unknown POST action: ' + action };
    }
  } catch (err) {
    result = { success: false, error: err.message };
    logAction('ERROR', action, '', err.message);
  }

  return buildResponse(result);
}

function buildResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

// ─── SYNC OPERATIONS ────────────────────────────────────────────────────────── 

function getAll() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return {
    success: true,
    leads: getSheetData(ss, SHEET_NAMES.LEADS),
    customers: getSheetData(ss, SHEET_NAMES.CUSTOMERS),
    customerNotes: getSheetData(ss, SHEET_NAMES.CUSTOMER_NOTES),
    products: getSheetData(ss, SHEET_NAMES.PRODUCTS),
    settings: getSettingsData(ss, SHEET_NAMES.SETTINGS),
    invoices: getSheetData(ss, SHEET_NAMES.INVOICES),
    templates: getSheetData(ss, SHEET_NAMES.TEMPLATES),
    serverTime: new Date().toISOString()
  };
}

function getSheetData(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) return [];
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];

  const headers = data[0];
  return data.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, i) => {
      let val = row[i];
      // Auto-parse JSON
      if (typeof val === 'string' && (val.startsWith('[') || val.startsWith('{'))) {
        try { val = JSON.parse(val); } catch (e) { }
      }
      obj[h] = val;
    });
    return obj;
  });
}

function getSettingsData(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) return {};
  const data = sheet.getDataRange().getValues();
  const settings = {};
  data.slice(1).forEach(row => {
    if (row[0]) {
      const key = String(row[0]);
      if (key === 'firebaseApiKey' || key === 'apiSecret' || key === 'CRM_API_SECRET') return;
      let val = row[1];
      if (typeof val === 'string' && (val.startsWith('[') || val.startsWith('{'))) {
        try { val = JSON.parse(val); } catch (e) { }
      }
      settings[key] = val;
    }
  });
  return settings;
}

function syncAll(data) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Another backup sync is already running.' };
  }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // Helpers for natural alphanumeric sorting
    const naturalSortAsc = (key) => (a, b) => {
      return String(a[key] || '').localeCompare(String(b[key] || ''), undefined, { numeric: true, sensitivity: 'base' });
    };
    const naturalSortDesc = (key) => (a, b) => {
      return String(b[key] || '').localeCompare(String(a[key] || ''), undefined, { numeric: true, sensitivity: 'base' });
    };

    // Sync Leads (Sorted by ID descending - newest first)
    if (data.leads) {
      const sortedLeads = data.leads.slice().sort(naturalSortDesc('id'));
      updateSheet(ss, SHEET_NAMES.LEADS, sortedLeads, [
        'id', 'date', 'customerName', 'contact', 'gst', 'product', 'city', 'state',
        'status', 'paymentStatus', 'paymentReceivedAmount', 'transactionId', 'orderValue',
        'dispatchDate', 'dispatchMethod', 'trackingId', 'materialReachedDate',
        'followUpDate', 'lostReason', 'remarks', 'customerFeedback', 'customerRating',
        'source', 'timestamp', 'history', 'productList', 'productPrices', 'salesPerson', 'updatedAt'
      ], '#1a73e8');
    }

    // Sync Customers (Per-Client Latest Product Pricing & Profile) + Flat ClientProductPrices
    if (data.customers) {
      const sortedCustomers = data.customers.slice().sort(naturalSortAsc('customerName')).map(c => {
        const prices = Array.isArray(c.productPrices) ? c.productPrices : [];
        const summary = prices.map(p => `${p.productName}: ₹${p.price}/${p.unit || 'Ltr'}`).join(' | ');
        return Object.assign({}, c, { priceSummary: summary });
      });
      updateSheet(ss, SHEET_NAMES.CUSTOMERS, sortedCustomers, [
        'id', 'customerName', 'contact', 'city', 'state', 'gst', 'salesPerson',
        'priceSummary', 'productPrices', 'latestInvoiceNumber', 'latestInvoiceDate', 'updatedAt'
      ], '#0ea5e9');

      const flatClientPrices = [];
      sortedCustomers.forEach(c => {
        const prices = Array.isArray(c.productPrices) ? c.productPrices : [];
        prices.forEach(p => {
          flatClientPrices.push({
            customerId: c.id || '',
            customerName: c.customerName || '',
            contact: c.contact || '',
            city: c.city || '',
            productName: p.productName || '',
            price: p.price !== undefined ? p.price : 0,
            unit: p.unit || 'Ltr',
            gst: p.gst !== undefined ? p.gst : '5',
            hsn: p.hsn || '',
            invoiceNumber: p.invoiceNumber || '',
            version: p.version || 1,
            invoiceDate: p.invoiceDate || '',
            leadId: p.leadId || '',
            source: p.source || '',
            updatedAt: p.updatedAt || c.updatedAt || ''
          });
        });
      });
      updateSheet(ss, SHEET_NAMES.CLIENT_PRICES, flatClientPrices, [
        'customerId', 'customerName', 'contact', 'city', 'productName',
        'price', 'unit', 'gst', 'hsn', 'invoiceNumber', 'version', 'invoiceDate', 'leadId', 'source', 'updatedAt'
      ], '#0284c7');
    }

    // Sync Customer Notes (Notepad & Discussion Logs)
    if (data.customerNotes) {
      const sortedNotes = data.customerNotes.slice().sort((a, b) => {
        const nameCmp = String(a.customerName || '').localeCompare(String(b.customerName || ''), undefined, { numeric: true, sensitivity: 'base' });
        if (nameCmp !== 0) return nameCmp;
        if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
        return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
      });
      updateSheet(ss, SHEET_NAMES.CUSTOMER_NOTES, sortedNotes, [
        'id', 'customerId', 'customerName', 'contact', 'city', 'state',
        'noteType', 'category', 'productName', 'title', 'content', 'pinned',
        'createdAt', 'updatedAt'
      ], '#8b5cf6');
    }

    // Sync Products (Sorted by ID ascending)
    if (data.products) {
      const sortedProducts = data.products.slice().sort(naturalSortAsc('id'));
      updateSheet(ss, SHEET_NAMES.PRODUCTS, sortedProducts, ['id', 'name', 'price', 'costPrice', 'hsn', 'gst', 'unit', 'category', 'updatedAt'], '#34a853');
    }

    // Sync Settings (preserve/update Firebase sync properties automatically if provided)
    const fbCfg = data.firebaseConfig || {};
    const fbProj = String(fbCfg.projectId || (data.settings && data.settings.firebaseProjectId) || '').trim();
    const fbKey = String(fbCfg.apiKey || (data.settings && data.settings.firebaseApiKey) || '').trim();
    const fbMob = String((data.settings && data.settings.mobile) || '').trim();
    if (fbProj || fbKey || fbMob) {
      configureGmailSync(fbProj, fbMob, fbKey);
    }

    if (data.settings) {
      const settingsSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
      const mergedSettings = Object.assign({}, data.settings);
      const savedCfg = getGmailSyncConfig_();
      if (!mergedSettings.firebaseProjectId && savedCfg.projectId) mergedSettings.firebaseProjectId = savedCfg.projectId;
      if (!mergedSettings.firebaseApiKey && savedCfg.apiKey) mergedSettings.firebaseApiKey = savedCfg.apiKey;
      settingsSheet.clearContents();
      settingsSheet.getRange(1, 1, 1, 2).setValues([['key', 'value']]);
      settingsSheet.getRange(1, 1, 1, 2)
        .setBackground('#fbbc04').setFontColor('#000000').setFontWeight('bold');
      const rows = Object.entries(mergedSettings).map(([k, v]) => {
        return [k, safeCellValue(v)];
      });
      // Sort settings keys alphabetically ascending
      rows.sort((a, b) => a[0].localeCompare(b[0]));
      if (rows.length > 0) settingsSheet.getRange(2, 1, rows.length, 2).setValues(rows);
    }

    // Sync Invoices (Sorted by invoiceNumber descending - newest first)
    if (data.invoices) {
      const sortedInvoices = data.invoices.slice().sort(naturalSortDesc('invoiceNumber'));
      updateSheet(ss, SHEET_NAMES.INVOICES, sortedInvoices, [
        'id', 'invoiceNumber', 'invoiceDate', 'customerName', 'customerContact',
        'customerGst', 'customerCity', 'customerState', 'leadId', 'salesPerson', 'items',
        'totalAmount', 'otherCharges', 'roundOff', 'receivedAmount', 'paymentStatus', 'status', 'versions', 'latestVersion', 'createdAt', 'updatedAt'
      ], '#9334e6');
    }

    // Sync Templates (Sorted by ID ascending)
    if (data.templates) {
      const sortedTemplates = data.templates.slice().sort(naturalSortAsc('id'));
      updateSheet(ss, SHEET_NAMES.TEMPLATES, sortedTemplates, ['id', 'name', 'content', 'category', 'updatedAt'], '#ff5722');
    }

    logAction('FULL_SYNC', 'all', '', `Synced all data points`);
    return { success: true };
  } finally {
    try { lock.releaseLock(); } catch (e) { }
  }
}

function safeCellValue(val) {
  if (val === undefined || val === null) return '';
  var str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  if (str.length > 49900) {
    return str.substring(0, 49900) + '...[TRUNCATED]';
  }
  return str;
}

function updateSheet(ss, name, data, headers, headerColor) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  
  // Remove any active filters to ensure all rows are visible
  try {
    if (sheet.getFilter()) {
      sheet.getFilter().remove();
    }
  } catch (e) { }

  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  
  // Apply formatting to header row automatically
  const headerRange = sheet.getRange(1, 1, 1, headers.length);
  headerRange.setFontWeight('bold').setFontColor(headerColor === '#fbbc04' ? '#000000' : '#ffffff');
  if (headerColor) headerRange.setBackground(headerColor);
  sheet.setFrozenRows(1);

  if (data && data.length > 0) {
    const rows = data.map(item => {
      return headers.map(h => {
        return safeCellValue(item[h]);
      });
    });
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
}

function logAction(action, recordId, id, details) {
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES.SYNC_LOG);
    if (sheet) sheet.appendRow([new Date().toISOString(), action, recordId, 'OK', details]);
  } catch (e) { }
}

// ─── GMAIL → FIRESTORE + SHEETS AUTO-SYNC ───────────────────────────────────

const GMAIL_SYNC_LABEL = 'CRM-Synced';
const GMAIL_SENDER_FILTER = '(from:indiamart.com OR from:@indiamart.com OR from:buyers@indiamart.com OR from:enquiries@indiamart.com)';
const GMAIL_SUBJECT_FILTER = '(subject:"Enquiry" OR subject:"BuyLead" OR subject:"Buy Lead" OR subject:"Lead" OR subject:"Call" OR subject:"Query" OR subject:"Requirement" OR subject:"Buyer" OR subject:"PNS" OR subject:"Message")';
const GMAIL_SYNC_QUERY = GMAIL_SENDER_FILTER + ' ' + GMAIL_SUBJECT_FILTER + ' -label:CRM-Synced newer_than:14d';
const GMAIL_RECHECK_LABELED_QUERY = GMAIL_SENDER_FILTER + ' ' + GMAIL_SUBJECT_FILTER + ' label:CRM-Synced newer_than:3d';
const GMAIL_MAX_THREADS_PER_RUN = 30;
const GMAIL_PROCESSED_CHUNK_SIZE = 250;
const GMAIL_PROCESSED_CHUNK_COUNT = 4; // Up to 1,000 IDs within Apps Script 9 KB/property limit
const GMAIL_MAX_PROCESSED_IDS = GMAIL_PROCESSED_CHUNK_SIZE * GMAIL_PROCESSED_CHUNK_COUNT;
const DUPLICATE_WINDOW_MS = 72 * 60 * 60 * 1000;
const ACTIVE_GENERIC_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const PRODUCT_DEDUP_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Store Firebase & Seller config in Script Properties (not hardcoded).
 * Run once from the Apps Script editor, e.g.:
 *   configureGmailSync('your-firebase-project-id', '7813805264');
 */
function configureGmailSync(projectId, sellerMobile, apiKey) {
  const props = PropertiesService.getScriptProperties();
  if (projectId && String(projectId).trim()) {
    props.setProperty('FIREBASE_PROJECT_ID', String(projectId).trim());
  }
  if (sellerMobile !== undefined && sellerMobile !== null && String(sellerMobile).trim()) {
    props.setProperty('SELLER_MOBILE', normalizeIndianMobile_(String(sellerMobile)) || String(sellerMobile).trim());
  }
  if (apiKey !== undefined && apiKey !== null && String(apiKey).trim()) {
    props.setProperty('FIREBASE_API_KEY', String(apiKey).trim());
  }
  Logger.log('Gmail Sync configured: ' + JSON.stringify(getGmailSyncConfig_()));
  return { success: true, config: getGmailSyncConfig_() };
}

function getGmailSyncConfig_() {
  const props = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsData(ss, SHEET_NAMES.SETTINGS);

  const projectId = (props.getProperty('FIREBASE_PROJECT_ID') || settings.firebaseProjectId || '').trim();
  const apiKey = (props.getProperty('FIREBASE_API_KEY') || settings.firebaseApiKey || '').trim();
  const rawSellerMobile = props.getProperty('SELLER_MOBILE') || settings.mobile || '';
  const sellerMobile = normalizeIndianMobile_(String(rawSellerMobile));
  const sellerEmail = String(settings.email || '').trim().toLowerCase();

  return { projectId, apiKey, sellerMobile, sellerEmail };
}

/**
 * Install a 5-minute time-driven trigger for syncIndiaMartGmailLeads().
 * Removes any existing triggers for the same handler first to prevent duplicates.
 */
function installGmailSyncTrigger() {
  removeGmailSyncTrigger();
  ScriptApp.newTrigger('syncIndiaMartGmailLeads')
    .timeBased()
    .everyMinutes(5)
    .create();
  logAction('TRIGGER_INSTALL', 'syncIndiaMartGmailLeads', '', 'Installed 5-minute Gmail sync trigger');
  return { success: true, intervalMinutes: 5 };
}

/**
 * Remove all time-driven triggers for syncIndiaMartGmailLeads().
 */
function removeGmailSyncTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  triggers.forEach(t => {
    if (t.getHandlerFunction() === 'syncIndiaMartGmailLeads') {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  if (removed > 0) {
    logAction('TRIGGER_REMOVE', 'syncIndiaMartGmailLeads', '', 'Removed ' + removed + ' trigger(s)');
  }
  return { success: true, removed };
}

/**
 * Dry-run helper: parses the 5 most recent IndiaMART emails and logs output
 * without writing to Firestore/Sheets or applying Gmail labels.
 */
function testGmailParser() {
  const cfg = getGmailSyncConfig_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catalogProducts = getSheetData(ss, SHEET_NAMES.PRODUCTS);
  const threads = GmailApp.search('from:indiamart.com', 0, 5);
  const results = [];

  threads.forEach(thread => {
    const messages = thread.getMessages();
    const lastMsg = messages[messages.length - 1];
    const parsed = parseIndiaMartEmail(lastMsg, {
      sellerMobile: cfg.sellerMobile,
      sellerEmail: cfg.sellerEmail,
      catalogProducts: catalogProducts
    });
    results.push({
      subject: lastMsg.getSubject(),
      from: lastMsg.getFrom(),
      date: lastMsg.getDate().toISOString(),
      parsed: parsed
    });
  });

  Logger.log(JSON.stringify(results, null, 2));
  return results;
}

function ensureGmailSyncTrigger_() {
  try {
    const triggers = ScriptApp.getProjectTriggers();
    const hasTrigger = triggers.some(t => t.getHandlerFunction() === 'syncIndiaMartGmailLeads');
    if (!hasTrigger) {
      ScriptApp.newTrigger('syncIndiaMartGmailLeads')
        .timeBased()
        .everyMinutes(5)
        .create();
      logAction('TRIGGER_INSTALL', 'syncIndiaMartGmailLeads', '', 'Auto-installed 5-minute Gmail sync trigger');
    }
  } catch (e) {
    // Web App may need one-time editor authorization if ScriptApp trigger scope wasn't granted yet
    Logger.log('ensureGmailSyncTrigger_ skipped: ' + e.message);
  }
}

function loadProcessedGmailMsgIds_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const list = [];
    const set = {};
    for (let i = 0; i < GMAIL_PROCESSED_CHUNK_COUNT; i++) {
      const key = i === 0 ? 'GMAIL_PROCESSED_MSG_IDS' : 'GMAIL_PROCESSED_MSG_IDS_' + i;
      const raw = props.getProperty(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      parsed.forEach(id => {
        if (id && !set[id]) {
          set[id] = true;
          list.push(id);
        }
      });
    }
    return { list: list.slice(-GMAIL_MAX_PROCESSED_IDS), set: set };
  } catch (e) {
    return { list: [], set: {} };
  }
}

function saveProcessedGmailMsgIds_(list) {
  try {
    const props = PropertiesService.getScriptProperties();
    const trimmed = list.slice(-GMAIL_MAX_PROCESSED_IDS);
    for (let i = 0; i < GMAIL_PROCESSED_CHUNK_COUNT; i++) {
      const key = i === 0 ? 'GMAIL_PROCESSED_MSG_IDS' : 'GMAIL_PROCESSED_MSG_IDS_' + i;
      const slice = trimmed.slice(i * GMAIL_PROCESSED_CHUNK_SIZE, (i + 1) * GMAIL_PROCESSED_CHUNK_SIZE);
      if (slice.length > 0) {
        props.setProperty(key, JSON.stringify(slice));
      } else {
        props.deleteProperty(key);
      }
    }
  } catch (e) {
    Logger.log('saveProcessedGmailMsgIds_ error: ' + e.message);
  }
}

/**
 * Main Gmail → Firestore + Google Sheets auto-sync entry point.
 * Called by time-driven trigger every 5 minutes or manually via authenticated POST (action: syncGmailLeads).
 */
function syncIndiaMartGmailLeads(fallbackIdToken) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Another Gmail sync is already in progress.' };
  }

  try {
    ensureGmailSyncTrigger_();
    const cfg = getGmailSyncConfig_();
    if (!cfg.projectId) {
      const msg = 'FIREBASE_PROJECT_ID is not configured. Run configureGmailSync(projectId, sellerMobile) in Apps Script.';
      logAction('GMAIL_SYNC_ERROR', 'config', '', msg);
      return { success: false, error: msg };
    }

    const authHeaders = getFirestoreAuthHeaders_(cfg, fallbackIdToken);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const label = getOrCreateGmailLabel_(GMAIL_SYNC_LABEL);

    const processedState = loadProcessedGmailMsgIds_();
    let processedListChanged = false;
    const props = PropertiesService.getScriptProperties();
    const parserUpgradeNeeded = props.getProperty('GMAIL_PARSER_VERSION') !== '4';

    // Search unlabeled threads (up to 14d) AND recently updated labeled threads (last 3d, or 60d/100 threads during parser upgrade)
    const unlabeledThreads = GmailApp.search(GMAIL_SYNC_QUERY, 0, GMAIL_MAX_THREADS_PER_RUN) || [];
    const labeledQuery = parserUpgradeNeeded
      ? (GMAIL_SENDER_FILTER + ' ' + GMAIL_SUBJECT_FILTER + ' label:CRM-Synced newer_than:60d')
      : GMAIL_RECHECK_LABELED_QUERY;
    const labeledLimit = parserUpgradeNeeded ? 100 : GMAIL_MAX_THREADS_PER_RUN;
    const labeledRecentThreads = GmailApp.search(labeledQuery, 0, labeledLimit) || [];
    const seenThreadIds = {};
    const threads = [];
    unlabeledThreads.concat(labeledRecentThreads).forEach(th => {
      const tid = th.getId();
      if (!seenThreadIds[tid]) {
        seenThreadIds[tid] = true;
        threads.push(th);
      }
    });

    if (threads.length === 0) {
      if (parserUpgradeNeeded) props.setProperty('GMAIL_PARSER_VERSION', '4');
      return { success: true, scanned: 0, synced: 0, enriched: 0, skipped: 0, errors: 0 };
    }

    const catalogProducts = getSheetData(ss, SHEET_NAMES.PRODUCTS);

    let scanned = 0;
    let synced = 0;
    let enriched = 0;
    let skipped = 0;
    let errors = 0;
    let firstError = '';
    const details = [];

    // Phase 1: Parse ONLY unprocessed messages first (0 Firestore reads if 0 new emails)
    const candidateEntries = [];
    const threadStates = [];

    for (let t = 0; t < threads.length; t++) {
      const thread = threads[t];
      const messages = thread.getMessages();
      const alreadyLabeled = thread.getLabels().some(l => l.getName() === GMAIL_SYNC_LABEL);
      const tState = { thread: thread, alreadyLabeled: alreadyLabeled, hasWriteError: false };
      threadStates.push(tState);

      for (let m = 0; m < messages.length; m++) {
        const message = messages[m];
        const msgId = message.getId();
        if (processedState.set[msgId] && !parserUpgradeNeeded) {
          continue;
        }

        scanned++;

        const parsed = parseIndiaMartEmail(message, {
          sellerMobile: cfg.sellerMobile,
          sellerEmail: cfg.sellerEmail,
          catalogProducts: catalogProducts
        });

        if (!parsed.isLead) {
          skipped++;
          if (!processedState.set[msgId]) {
            processedState.set[msgId] = true;
            processedState.list.push(msgId);
            processedListChanged = true;
          }
          logAction('SKIPPED', 'gmail', '', parsed.reason + ' | Subject: ' + (message.getSubject() || ''));
          details.push({ status: 'SKIPPED', reason: parsed.reason, subject: message.getSubject() });
          continue;
        }

        candidateEntries.push({
          tState: tState,
          msgId: msgId,
          parsed: parsed
        });
      }
    }

    // Early zero-read exit: all recent threads were already processed or skipped
    if (candidateEntries.length === 0) {
      for (let tsIdx = 0; tsIdx < threadStates.length; tsIdx++) {
        if (!threadStates[tsIdx].alreadyLabeled) {
          threadStates[tsIdx].thread.addLabel(label);
        }
      }
      if (processedListChanged) {
        saveProcessedGmailMsgIds_(processedState.list);
      }
      if (parserUpgradeNeeded) {
        props.setProperty('GMAIL_PARSER_VERSION', '4');
      }
      return {
        success: true,
        scanned: scanned,
        synced: 0,
        enriched: 0,
        skipped: skipped,
        errors: 0,
        details: details
      };
    }

    // Phase 2: Only hit Firestore when 1+ genuinely new lead emails need deduplication/saving
    const existingState = loadExistingLeadsState_(
      ss,
      cfg,
      authHeaders,
      candidateEntries.map(c => c.parsed.lead)
    );
    const existingLeads = existingState.leads;
    let nextIdNum = existingState.nextIdNum;
    let highestCreatedNum = 0;
    firstError = existingState.firestoreError || '';

    for (let cIdx = 0; cIdx < candidateEntries.length; cIdx++) {
      const entry = candidateEntries[cIdx];
      const tState = entry.tState;
      const msgId = entry.msgId;
      const parsed = entry.parsed;

      const dupLead = findDuplicateLead_(existingLeads, parsed.lead);
      if (dupLead) {
        // Enrich placeholder fields if Gmail email has real buyer details missing on existing lead
        const enrichRes = enrichExistingLeadOnDup_(cfg, dupLead, parsed.lead, authHeaders);
        if (enrichRes) {
          enriched++;
        } else {
          skipped++;
        }
        if (!processedState.set[msgId]) {
          processedState.set[msgId] = true;
          processedState.list.push(msgId);
          processedListChanged = true;
        }
        logAction(enrichRes ? 'ENRICHED' : 'SKIPPED', dupLead.id || 'duplicate', '', (enrichRes ? 'Enriched & repaired ' : 'Duplicate lead ') + '(' + parsed.lead.contact + ' / ' + parsed.lead.product + ')');
        details.push({ status: enrichRes ? 'ENRICHED' : 'SKIPPED', reason: (enrichRes ? 'Repaired ' : 'Duplicate of ') + (dupLead.id || 'existing lead'), contact: parsed.lead.contact });
        continue;
      }

      let allocatedNum = nextIdNum++;
      let docId = 'IM' + String(allocatedNum).padStart(3, '0');
      let leadPayload = Object.assign({}, parsed.lead, { id: docId });

      let fsRes = pushLeadToFirestore_(cfg, leadPayload, authHeaders, null, true);
      let retries = 0;
      while (!fsRes.ok && (fsRes.code === 400 || fsRes.code === 409 || fsRes.code === 412) && retries < 15) {
        retries++;
        allocatedNum = nextIdNum++;
        docId = 'IM' + String(allocatedNum).padStart(3, '0');
        leadPayload = Object.assign({}, parsed.lead, { id: docId });
        fsRes = pushLeadToFirestore_(cfg, leadPayload, authHeaders, null, true);
      }
      if (!fsRes.ok) {
        errors++;
        tState.hasWriteError = true;
        const errDetail = (fsRes.code === 401 || fsRes.code === 403)
          ? 'Firestore HTTP ' + fsRes.code + ' (Permission denied — run configureFirestoreAuthUser in Apps Script)'
          : 'Firestore HTTP ' + fsRes.code;
        if (!firstError) firstError = errDetail;
        logAction('ERROR', docId, '', 'Firestore PATCH failed (' + fsRes.code + '): ' + fsRes.body);
        details.push({ status: 'ERROR', docId: docId, error: errDetail });
        continue;
      }

      if (allocatedNum > highestCreatedNum) {
        highestCreatedNum = allocatedNum;
      }

      appendLeadToSheet_(ss, leadPayload);
      existingLeads.push({
        id: leadPayload.id,
        customerName: leadPayload.customerName,
        date: leadPayload.date,
        contact: normalizeContactAny_(leadPayload.contact) || leadPayload.contact,
        product: leadPayload.product,
        status: leadPayload.status,
        city: leadPayload.city,
        state: leadPayload.state,
        orderValue: leadPayload.orderValue,
        remarks: leadPayload.remarks,
        timestamp: leadPayload.timestamp
      });

      processedState.set[msgId] = true;
      processedState.list.push(msgId);
      processedListChanged = true;

      synced++;
      logAction('GMAIL_SYNC', docId, '', 'Synced ' + leadPayload.customerName + ' (' + leadPayload.contact + ') - ' + leadPayload.product);
      details.push({ status: 'SYNCED', docId: docId, customerName: leadPayload.customerName, contact: leadPayload.contact, product: leadPayload.product });
    }

    // Keep meta/app.lastLeadNumber synced so future runs know the exact counter in 1 read
    if (highestCreatedNum > 0) {
      updateMetaLastLeadNumber_(cfg, highestCreatedNum, authHeaders);
    }

    // Only label threads if all lead writes in that thread succeeded so failed writes retry automatically
    for (let tsIdx = 0; tsIdx < threadStates.length; tsIdx++) {
      const ts = threadStates[tsIdx];
      if (!ts.hasWriteError && !ts.alreadyLabeled) {
        ts.thread.addLabel(label);
      }
    }

    if (processedListChanged) {
      saveProcessedGmailMsgIds_(processedState.list);
    }
    if (parserUpgradeNeeded && errors === 0) {
      props.setProperty('GMAIL_PARSER_VERSION', '4');
    }

    const result = {
      success: !(errors > 0 && synced === 0),
      scanned: scanned,
      synced: synced,
      enriched: enriched,
      skipped: skipped,
      errors: errors,
      details: details
    };
    if (errors > 0 && firstError) {
      result.lastError = firstError;
      if (synced === 0) result.error = firstError;
    }
    return result;
  } catch (err) {
    logAction('GMAIL_SYNC_ERROR', 'syncIndiaMartGmailLeads', '', err.message);
    return { success: false, error: err.message };
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateGmailLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

/**
 * Parse an IndiaMART notification email (Direct Enquiry, Consumed BuyLead, or PNS Call alert).
 * Returns { isLead: true, lead: {...}, queryId: '...' } or { isLead: false, reason: '...' }.
 */
function parseIndiaMartEmail(message, options) {
  const opts = options || {};
  const sellerMobile = opts.sellerMobile || '';
  const sellerEmail = opts.sellerEmail || '';
  const catalogProducts = opts.catalogProducts || [];

  const subject = String(message.getSubject() || '').trim();
  const fromHeader = String(message.getFrom() || '').trim();
  const rawPlain = String(message.getPlainBody() || '');
  const plainBody = /<[a-z][^>]*>/i.test(rawPlain) ? stripHtmlToText_(rawPlain) : rawPlain;
  const htmlText = stripHtmlToText_(String(message.getBody() || ''));
  const combinedText = (plainBody.trim().length >= 40 ? plainBody : htmlText) || plainBody || htmlText;
  const fullSearchText = subject + '\n' + combinedText + (htmlText && htmlText !== combinedText ? '\n' + htmlText : '');

  if (isNonLeadIndiaMartEmail_(subject, combinedText, fromHeader)) {
    return { isLead: false, reason: 'Non-lead IndiaMART notification/reminder/feedback/OTP email' };
  }

  const toLines_ = (txt) => String(txt || '')
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(l => l.length > 0);

  const lines = toLines_(combinedText);
  const htmlLines = htmlText && htmlText !== combinedText ? toLines_(htmlText) : lines;

  const contact = extractBuyerMobile_(fullSearchText, sellerMobile);
  const buyerEmail = extractBuyerEmail_(fullSearchText, sellerEmail);
  const queryId = extractIndiaMartQueryId_(fullSearchText);

  // Never create junk leads without any valid buyer phone or email
  if (contact === '0000000000' && !buyerEmail) {
    return { isLead: false, reason: 'No valid buyer mobile number or email found' };
  }

  // If neither a phone number, buyer email, nor query ID is found and subject lacks clear lead markers, skip safely
  const hasLeadKeywords = /\b(enquir|buylead|buy\s*lead|buyer|pns|missed\s*call|incoming\s*call|query|requirement)\b/i.test(subject + ' ' + combinedText);
  if (!hasLeadKeywords && contact === '0000000000' && !buyerEmail && !queryId) {
    return { isLead: false, reason: 'No buyer contact or lead indicators found' };
  }
  if (contact === '0000000000' && !buyerEmail && !queryId && lines.length < 3) {
    return { isLead: false, reason: 'Insufficient lead data in email body' };
  }

  let customerName = extractBuyerName_(lines, combinedText, subject, fromHeader);
  if (customerName === 'IndiaMART Buyer' && htmlLines !== lines) {
    customerName = extractBuyerName_(htmlLines, htmlText, subject, fromHeader);
  }
  let location = extractBuyerLocation_(lines, combinedText);
  if (!location.city && !location.state && htmlLines !== lines) {
    location = extractBuyerLocation_(htmlLines, htmlText);
  }
  let rawProduct = extractProductName_(lines, combinedText, subject);
  if (rawProduct === 'IndiaMART Enquiry' && htmlLines !== lines) {
    rawProduct = extractProductName_(htmlLines, htmlText, subject);
  }
  const cleanField_ = (v) => String(v || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  customerName = cleanField_(customerName) || 'IndiaMART Buyer';
  location.city = cleanField_(location.city);
  location.state = cleanField_(location.state);
  rawProduct = cleanField_(rawProduct);
  const matchedCatalog = matchCatalogProduct_(rawProduct, catalogProducts);

  let displayProduct = rawProduct || 'IndiaMART Enquiry';
  let productPrice = 0;
  let productGst = '5';
  let productHsn = '';

  if (matchedCatalog) {
    displayProduct = matchedCatalog.name;
    productPrice = parseFloat(matchedCatalog.price) || 0;
    productGst = String(matchedCatalog.gst || '5');
    productHsn = String(matchedCatalog.hsn || '');
  } else if (displayProduct && displayProduct !== 'IndiaMART Enquiry' && displayProduct.indexOf('[NEW]') !== 0) {
    displayProduct = '[NEW] ' + displayProduct;
  }

  let buyerMessage = extractBuyerMessage_(lines, combinedText);
  if (!buyerMessage && htmlLines !== lines) {
    buyerMessage = extractBuyerMessage_(htmlLines, htmlText);
  }
  const remarkParts = [];
  if (buyerMessage) remarkParts.push(buyerMessage);
  if (subject) remarkParts.push('Subject: ' + subject);
  if (buyerEmail) remarkParts.push('Email: ' + buyerEmail);
  if (queryId) remarkParts.push('Query ID: ' + queryId);
  const remarks = remarkParts.join(' | ');

  const msgDate = message.getDate() || new Date();
  const tz = Session.getScriptTimeZone() || 'Asia/Kolkata';
  const formattedDate = Utilities.formatDate(msgDate, tz, 'yyyy-MM-dd');
  const timestamp = msgDate.getTime();
  const nowTs = Date.now();

  return {
    isLead: true,
    queryId: queryId,
    lead: {
      date: formattedDate,
      customerName: customerName,
      contact: contact,
      gst: '',
      product: displayProduct,
      city: location.city,
      state: location.state,
      status: 'New Enquiry',
      followUpDate: '',
      orderValue: productPrice,
      remarks: remarks,
      source: 'IndiaMART Gmail',
      timestamp: timestamp,
      productList: [{
        name: displayProduct,
        qty: 1,
        price: productPrice,
        gst: productGst,
        hsn: productHsn
      }],
      history: [{
        status: 'New Enquiry',
        timestamp: nowTs
      }],
      updatedAt: new Date(nowTs).toISOString()
    }
  };
}

function stripHtmlToText_(html) {
  if (!html) return '';
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/th|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<td\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&rsquo;|&#x27;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;|&mdash;/gi, '-')
    .replace(/&#8377;/gi, '₹')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function isNonLeadIndiaMartEmail_(subject, body, fromHeader) {
  const s = (subject || '').toLowerCase();
  const b = (body || '').toLowerCase();
  const f = (fromHeader || '').toLowerCase();

  // Skip IndiaMART Reminder & Feedback/Deal-confirmation emails (not new enquiries)
  if (/indiamart\s+(?:reminder|feedback)\b/i.test(f) || /buyershelp(?:\+reply)?@indiamart\.com/i.test(f)) {
    if (/\b(reminder|confirmed|deal\s*\?|feedback|rate your|did you close)\b/i.test(s)) {
      return true;
    }
  }
  if (/(?:^|\W)reminder\s+(?:for|about|on)\s+your\b/i.test(s)) {
    return true;
  }
  if (/confirmed\s*["']?.+?["']?\s*deal\s*\?/i.test(s)) {
    return true;
  }

  // Explicit OTP / login / billing / newsletter / digest patterns
  const nonLeadSubjectRe = /\b(otp|one time password|verification code|verify your|login alert|password reset|newsletter|webinar|renew|subscription|payment receipt|tax invoice|gst invoice|weekly summary|monthly report|account suspended|profile update|catalog score|tips to grow|feedback|survey|rate your experience)\b/i;
  if (nonLeadSubjectRe.test(s) && !/\b(buylead|buy lead|buyer enquiry|enquiry for|missed call|pns call)\b/i.test(s)) {
    return true;
  }
  if (/\b(your otp is|use otp|verification code is)\b/i.test(b) && !/\b(buyer|enquir|buylead)\b/i.test(b)) {
    return true;
  }
  return false;
}

function normalizeIndianMobile_(raw) {
  if (!raw) return '';
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (digits.length < 10) return '';
  const last10 = digits.slice(-10);
  return /^[6-9]\d{9}$/.test(last10) ? last10 : '';
}

function extractBuyerMobile_(text, sellerMobile) {
  if (!text) return '0000000000';
  // Strip IndiaMART footer/helpline section so IndiaMART support numbers never match as buyer numbers
  const bodyOnly = String(text).split(/(?:IndiaMART\s+InterMESH|Call\s+Us\s*:\s*\+?91|Need\s+Help\s*\?|Download\s+IndiaMART\s+App)/i)[0] || String(text);
  const sellerLast10 = normalizeIndianMobile_(sellerMobile);
  const blockedNumbers = { '9696969696': true, '0000000000': true };
  // Match +91 / 91 / 0 prefixed or bare 10-digit Indian mobile numbers, allowing spaces or hyphens
  const regex = /(?:^|[^0-9])(?:\+?91[\s\-]?|0)?([6-9]\d{4}[\s\-]?\d{5}|[6-9]\d{2}[\s\-]?\d{3}[\s\-]?\d{4})\b/g;
  let match;
  while ((match = regex.exec(bodyOnly)) !== null) {
    const candidate = normalizeIndianMobile_(match[1]);
    if (candidate && candidate !== sellerLast10 && !blockedNumbers[candidate]) {
      return candidate;
    }
  }
  // Fallback for international buyer phone numbers (e.g. +1-555-123-4567, +971-50-1234567)
  const intlRegex = /\+[1-9]\d{0,2}[\s\-]?(?:\d[\s\-]?){7,13}\d/g;
  let intlMatch;
  while ((intlMatch = intlRegex.exec(bodyOnly)) !== null) {
    const digits = intlMatch[0].replace(/[^0-9]/g, '');
    if (digits.length >= 8 && digits.length <= 15 && digits.slice(-10) !== sellerLast10 && !blockedNumbers[digits.slice(-10)]) {
      return '+' + digits;
    }
  }
  return '0000000000';
}

function extractBuyerEmail_(text, sellerEmail) {
  if (!text) return '';
  const matches = text.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) || [];
  for (let i = 0; i < matches.length; i++) {
    const email = matches[i].toLowerCase();
    if (email === sellerEmail) continue;
    if (email.indexOf('indiamart.com') !== -1) continue;
    if (/^(noreply|no-reply|donotreply|mailer|support|info|notifications?)@/i.test(email)) continue;
    return email;
  }
  return '';
}

function extractIndiaMartQueryId_(text) {
  if (!text) return '';
  const m = String(text).match(/(?:Query\s*ID|Lead\s*ID|Enquiry\s*ID|Ref(?:erence)?\s*(?:No|ID)|IM\s*ID)\s*[:#\-]?\s*([A-Z0-9\-]{6,30})/i);
  const candidate = m ? m[1].trim() : '';
  return (candidate && /\d/.test(candidate)) ? candidate : '';
}

function extractLabeledField_(lines, labelPatterns) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (let p = 0; p < labelPatterns.length; p++) {
      const re = new RegExp('^(?:' + labelPatterns[p] + ')\\s*[:\\-]\\s*(.+)$', 'i');
      const m = line.match(re);
      if (m && m[1] && m[1].trim()) {
        return m[1].trim();
      }
      // Handle label on one line, value on next line
      const bareRe = new RegExp('^(?:' + labelPatterns[p] + ')\\s*[:\\-]?$', 'i');
      if (bareRe.test(line) && i + 1 < lines.length) {
        const nextVal = lines[i + 1].trim();
        if (nextVal && !/^(?:Buyer'?s?\s*Contact\s*Details|Buylead\s*Details|Buy\s*Lead\s*Details|Enquiry\s*Details|Product\s*Details)\s*:?$/i.test(nextVal)) {
          return nextVal;
        }
      }
    }
  }
  return '';
}

function isValidBuyerNameCandidate_(name) {
  if (!name) return false;
  const cleaned = String(name).replace(/[\(\<].*?[\)\>]/g, '').replace(/^["']|["']$/g, '').trim();
  if (cleaned.length < 2 || cleaned.length > 60) return false;
  if (/indiamart|buyershelp|noreply|no-reply|support|feedback|reminder|notification|team\s+indiamart/i.test(cleaned)) return false;
  if (/^(?:phone|email|mobile|verified|whatsapp|call|gst|member\s+since|buy\s*lead|buylead|buyer'?s?\s*contact\s*details|buylead\s*details|enquiry\s*details|product\s*details|quantity|packaging\s*size|type\s*of\s*requirement|need\s*delivery|buyer\s*filled|probable\s*order|reply\s*to|sample\s*only|click\s*here)\b/i.test(cleaned)) return false;
  if (/^[0-9+\-\s().]+$/.test(cleaned)) return false;
  if (/@|https?:\/\/|www\./i.test(cleaned)) return false;
  return true;
}

function isLocationOrBadgeLine_(line) {
  if (!line) return true;
  const s = String(line).trim();
  if (/^[,|\-•✓✔]+$/.test(s)) return true;
  if (s.charAt(0) === ',') return true;
  if (/^(?:phone|email|mobile|verified|whatsapp|call|gst|gstin)\b/i.test(s) && s.length < 25) return true;
  if (/^member\s+since\b/i.test(s)) return true;
  if (/(?:\+?91[\s\-]?|0)?[6-9]\d{4}[\s\-]?\d{5}/.test(s)) return true;
  if (/@/.test(s)) return true;
  if (s.indexOf(',') !== -1) {
    const locCheck = extractBuyerLocation_([s], s);
    if (locCheck.city || locCheck.state) return true;
  }
  return false;
}

function extractBuyerName_(lines, body, subject, fromHeader) {
  const labeled = extractLabeledField_(lines, [
    'Buyer\\s*Name', 'Customer\\s*Name', 'Contact\\s*Person', 'Sender\\s*Name',
    'Caller\\s*Name', 'Enquired\\s*By', 'Name', 'From', 'Company\\s*Name', 'Company', 'Buyer'
  ]);
  if (isValidBuyerNameCandidate_(labeled)) {
    return labeled.replace(/[\(\<].*?[\)\>]/g, '').replace(/^["']|["']$/g, '').trim();
  }

  // Handle IndiaMART BuyLead "Buyer's Contact Details:" block
  for (let i = 0; i < lines.length; i++) {
    if (/^Buyer'?s?\s*Contact\s*Details\s*:?$/i.test(lines[i])) {
      for (let j = i + 1; j < Math.min(lines.length, i + 7); j++) {
        const cand = lines[j];
        if (/^(?:Buylead|Buy\s*Lead|Enquiry|Product)\s*Details/i.test(cand)) break;
        if (isLocationOrBadgeLine_(cand)) continue;
        if (cand.indexOf(':') === -1 && isValidBuyerNameCandidate_(cand)) {
          return cand.replace(/[\(\<].*?[\)\>]/g, '').replace(/^["']|["']$/g, '').trim();
        }
      }
    }
  }

  const subjMatch = String(subject || '').match(/(?:from|by)\s+([A-Za-z][A-Za-z0-9\s.&'\-]{1,50})(?:\s+for|\s+on|\s*\-|\s*\||$)/i);
  if (subjMatch && isValidBuyerNameCandidate_(subjMatch[1])) {
    return subjMatch[1].trim();
  }

  // Extract display name from From header (e.g. "Azad <buyershelpdesk@indiamart.com>")
  if (fromHeader) {
    const fromMatch = String(fromHeader).match(/^([^<]+)<[^>]+>/);
    if (fromMatch && isValidBuyerNameCandidate_(fromMatch[1])) {
      return fromMatch[1].replace(/^["']|["']$/g, '').trim();
    }
  }

  // Fallback: look 1-3 lines before a mobile number, skipping location/badge lines
  for (let i = 1; i < lines.length; i++) {
    if (/(?:\+?91[\s\-]?|0)?[6-9]\d{4}[\s\-]?\d{5}/.test(lines[i])) {
      for (let back = 1; back <= 3 && (i - back) >= 0; back++) {
        const prev = lines[i - back];
        if (!prev || prev.indexOf(':') !== -1 || isLocationOrBadgeLine_(prev)) continue;
        if (/^[A-Za-z][A-Za-z0-9\s.&'\-]{1,50}$/.test(prev) && isValidBuyerNameCandidate_(prev)) {
          return prev.trim();
        }
      }
    }
  }

  return 'IndiaMART Buyer';
}

function extractProductName_(lines, body, subject) {
  // Handle IndiaMART BuyLead "Buylead Details:" section where the product title is on the next line
  for (let i = 0; i < lines.length; i++) {
    if (/^(?:Buylead|Buy\s*Lead|Enquiry|Product)\s*Details\s*:?$/i.test(lines[i]) && i + 1 < lines.length) {
      const nextLine = lines[i + 1].trim();
      if (
        nextLine &&
        nextLine.length > 2 &&
        !/^(?:Quantity|Packaging\s*Size|Type\s*of\s*Requirement|Need\s*Delivery|Buyer\s*Filled|Probable\s*Order|Member\s*Since|Reply\s*To)\b/i.test(nextLine)
      ) {
        return nextLine;
      }
    }
  }

  const labeled = extractLabeledField_(lines, [
    'Product\\s*Name', 'Enquired\\s*(?:Product|For)', 'Product\\s*Required',
    'Requirement\\s*For', 'Looking\\s*For', 'Query\\s*For', 'Product', 'Item'
  ]);
  if (labeled && labeled.length > 1) {
    return labeled;
  }

  const subjMatch = subject.match(/(?:Buyer\s*Details|Enquiry|BuyLead|Buy\s*Lead|Query|Requirement|Call)\s*(?:for|on|regarding|:)\s*(.+?)(?:\s+from\s+|\s*\|\s*|$)/i);
  if (subjMatch && subjMatch[1] && subjMatch[1].trim().length > 2) {
    return subjMatch[1].trim();
  }

  return 'IndiaMART Enquiry';
}

function extractBuyerLocation_(lines, body) {
  const stateCodeMap = {
    ap: 'Andhra Pradesh', ar: 'Arunachal Pradesh', as: 'Assam', br: 'Bihar',
    cg: 'Chhattisgarh', ct: 'Chhattisgarh', ga: 'Goa', gj: 'Gujarat',
    hr: 'Haryana', hp: 'Himachal Pradesh', jh: 'Jharkhand', jk: 'Jammu and Kashmir',
    ka: 'Karnataka', kl: 'Kerala', la: 'Ladakh', mp: 'Madhya Pradesh',
    mh: 'Maharashtra', mn: 'Manipur', ml: 'Meghalaya', mz: 'Mizoram',
    nl: 'Nagaland', od: 'Odisha', or: 'Odisha', pb: 'Punjab',
    rj: 'Rajasthan', sk: 'Sikkim', tn: 'Tamil Nadu', ts: 'Telangana', tg: 'Telangana',
    tr: 'Tripura', up: 'Uttar Pradesh', uk: 'Uttarakhand', ua: 'Uttarakhand',
    wb: 'West Bengal', dl: 'Delhi', ch: 'Chandigarh', py: 'Puducherry',
    an: 'Andaman and Nicobar Islands', dn: 'Dadra and Nagar Haveli', dd: 'Daman and Diu', ld: 'Lakshadweep'
  };
  const indianStates = [
    'andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat',
    'haryana', 'himachal pradesh', 'jharkhand', 'karnataka', 'kerala', 'madhya pradesh',
    'maharashtra', 'manipur', 'meghalaya', 'mizoram', 'nagaland', 'odisha', 'punjab',
    'rajasthan', 'sikkim', 'tamil nadu', 'telangana', 'tripura', 'uttar pradesh',
    'uttarakhand', 'west bengal', 'delhi', 'chandigarh', 'puducherry', 'jammu and kashmir', 'ladakh'
  ];

  const resolveState_ = (rawPart) => {
    const cleaned = String(rawPart || '').replace(/[\s\-–]+\d{6}$/, '').trim();
    const low = cleaned.toLowerCase();
    if (stateCodeMap[low]) return stateCodeMap[low];
    const full = indianStates.find(s => low.indexOf(s) !== -1);
    return full ? cleaned : '';
  };

  let city = extractLabeledField_(lines, ['City', 'Buyer\\s*City']);
  let state = extractLabeledField_(lines, ['State', 'Buyer\\s*State']);
  if (state) state = resolveState_(state) || state;
  if (city || state) {
    return { city: city, state: state };
  }

  const locLine = extractLabeledField_(lines, ['Location', 'Address', 'Place', 'Buyer\\s*Location']);
  const candidates = locLine ? [locLine].concat(lines) : lines;

  for (let i = 0; i < candidates.length; i++) {
    const line = candidates[i];
    if (line.indexOf(',') !== -1) {
      const parts = line.split(',').map(p => p.replace(/[\s\-–]+\d{6}$/, '').trim()).filter(p => {
        const low = p.toLowerCase();
        return low && low !== 'india' && !/^\d{6}$/.test(low) && low.indexOf('india -') !== 0 && !/^\d+$/.test(low);
      });
      if (parts.length >= 2) {
        const lastPart = parts[parts.length - 1];
        const matchedState = resolveState_(lastPart);
        if (matchedState) {
          state = matchedState;
          city = parts[parts.length - 2] || '';
          break;
        }
      }
    }
  }

  if (!city) {
    const deliveryCity = extractLabeledField_(lines, ['Need\\s*Delivery\\s*at', 'Delivery\\s*at', 'Delivery\\s*Location']);
    if (deliveryCity && deliveryCity.length <= 50 && deliveryCity.indexOf(':') === -1) {
      city = deliveryCity;
    }
  }

  return { city: city, state: state };
}

function extractBuyerMessage_(lines, body) {
  const details = [];
  const addDetail_ = (label, patternList) => {
    const val = extractLabeledField_(lines, patternList);
    if (val) details.push(label + ': ' + val);
  };

  addDetail_('Requirement', ['Buyer\\s*Filled\\s*Details', 'Buyer\\s*Message', 'Requirement\\s*Details', 'Requirement', 'Message', 'Description', 'Query']);
  addDetail_('Qty', ['Quantity']);
  addDetail_('Pack', ['Packaging\\s*Size']);
  addDetail_('Type', ['Type\\s*of\\s*Requirement']);
  addDetail_('Delivery', ['Need\\s*Delivery\\s*at']);
  addDetail_('Est. Value', ['Probable\\s*Order\\s*Value']);

  if (details.length > 0) {
    return details.join(' | ').slice(0, 450);
  }
  return '';
}

function matchCatalogProduct_(productName, catalogProducts) {
  if (!productName || !Array.isArray(catalogProducts) || catalogProducts.length === 0) return null;
  const cleanFn = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(w => w.length > 2);
  const scrapedTokens = cleanFn(productName);
  const cleanScraped = String(productName).toLowerCase().replace(/[^a-z0-9]/g, '');

  let bestScore = 0;
  let matched = null;

  for (let i = 0; i < catalogProducts.length; i++) {
    const item = catalogProducts[i];
    if (!item || !item.name) continue;
    const catalogTokens = cleanFn(item.name);
    const intersection = scrapedTokens.filter(t => catalogTokens.indexOf(t) !== -1);
    const unionMap = {};
    scrapedTokens.forEach(t => { unionMap[t] = true; });
    catalogTokens.forEach(t => { unionMap[t] = true; });
    const unionSize = Object.keys(unionMap).length;
    const jaccard = unionSize > 0 ? (intersection.length / unionSize) : 0;

    const cleanCatalog = String(item.name).toLowerCase().replace(/[^a-z0-9]/g, '');
    let contain = 0;
    if (cleanScraped && cleanCatalog && (cleanScraped.indexOf(cleanCatalog) !== -1 || cleanCatalog.indexOf(cleanScraped) !== -1)) {
      contain = 0.6;
    }

    const score = Math.max(jaccard, contain);
    if (score >= 0.4 && score > bestScore) {
      bestScore = score;
      matched = item;
    }
  }
  return matched;
}

function runFirestoreStructuredQuery_(cfg, headers, structuredQuery) {
  let url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(cfg.projectId) +
    '/databases/(default)/documents:runQuery';
  if (cfg.apiKey) url += '?key=' + encodeURIComponent(cfg.apiKey);

  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify({ structuredQuery: structuredQuery }),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    return { ok: false, code: code, docs: [] };
  }
  const rows = JSON.parse(res.getContentText() || '[]');
  const docs = [];
  if (Array.isArray(rows)) {
    for (let i = 0; i < rows.length; i++) {
      if (rows[i] && rows[i].document && rows[i].document.fields) {
        docs.push(rows[i].document);
      }
    }
  }
  return { ok: true, code: code, docs: docs };
}

function updateMetaLastLeadNumber_(cfg, lastLeadNumber, authHeaders) {
  try {
    const headers = authHeaders || getFirestoreAuthHeaders_(cfg);
    let url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(cfg.projectId) +
      '/databases/(default)/documents/meta/app?updateMask.fieldPaths=lastLeadNumber';
    if (cfg.apiKey) url += '&key=' + encodeURIComponent(cfg.apiKey);
    UrlFetchApp.fetch(url, {
      method: 'patch',
      contentType: 'application/json',
      headers: headers,
      payload: JSON.stringify({
        name: 'projects/' + cfg.projectId + '/databases/(default)/documents/meta/app',
        fields: { lastLeadNumber: { integerValue: String(lastLeadNumber) } }
      }),
      muteHttpExceptions: true
    });
  } catch (e) {
    Logger.log('updateMetaLastLeadNumber_ skipped: ' + e.message);
  }
}

/**
 * Load existing leads from Leads sheet + targeted Firestore REST queries
 * (meta/app counter + recent 35 days + exact phone lookups when incomingCandidates are passed)
 * to support duplicate detection and collision-free IM<number> ID generation without full-collection scans.
 */
function loadExistingLeadsState_(ss, cfg, authHeaders, incomingCandidates) {
  const byId = {};
  let nextIdNum = 1;
  let firestoreError = '';
  const headers = authHeaders || getFirestoreAuthHeaders_(cfg);

  const trackId = (id) => {
    const m = String(id || '').match(/^IM(\d+)$/);
    if (m) {
      const num = parseInt(m[1], 10);
      if (!isNaN(num) && num >= nextIdNum) {
        nextIdNum = num + 1;
      }
    }
  };

  const parseLeadTs = (tsVal, dateStr) => {
    const n = Number(tsVal);
    if (n && !isNaN(n) && n > 1000000000) return n;
    if (dateStr) {
      const s = String(dateStr).trim();
      const dmy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
      const parsed = dmy ? new Date(dmy[3] + '-' + dmy[2] + '-' + dmy[1]).getTime() : new Date(s).getTime();
      if (!isNaN(parsed)) return parsed;
    }
    return 0;
  };

  const mapFirestoreDoc = (doc) => {
    const fields = doc.fields || {};
    const docId = (fields.id && fields.id.stringValue) || doc.name.split('/').pop();
    const docDate = (fields.date && fields.date.stringValue) || '';
    trackId(docId);
    byId[docId] = {
      id: docId,
      customerName: (fields.customerName && fields.customerName.stringValue) || '',
      date: docDate,
      contact: normalizeContactAny_(fields.contact && fields.contact.stringValue) || (fields.contact && fields.contact.stringValue) || '',
      product: (fields.product && fields.product.stringValue) || '',
      status: (fields.status && fields.status.stringValue) || 'New Enquiry',
      city: (fields.city && fields.city.stringValue) || '',
      state: (fields.state && fields.state.stringValue) || '',
      orderValue: Number((fields.orderValue && (fields.orderValue.doubleValue !== undefined ? fields.orderValue.doubleValue : fields.orderValue.integerValue)) || 0),
      remarks: (fields.remarks && fields.remarks.stringValue) || '',
      timestamp: parseLeadTs(fields.timestamp && (fields.timestamp.doubleValue || fields.timestamp.integerValue), docDate)
    };
  };

  // 1. Read from Leads sheet first (0 Firestore reads)
  const sheetLeads = getSheetData(ss, SHEET_NAMES.LEADS);
  sheetLeads.forEach(l => {
    if (!l || !l.id) return;
    trackId(l.id);
    byId[l.id] = {
      id: String(l.id),
      customerName: String(l.customerName || ''),
      date: String(l.date || ''),
      contact: normalizeContactAny_(l.contact) || String(l.contact || ''),
      product: String(l.product || ''),
      status: String(l.status || 'New Enquiry'),
      city: String(l.city || ''),
      state: String(l.state || ''),
      orderValue: Number(l.orderValue) || 0,
      remarks: String(l.remarks || ''),
      timestamp: parseLeadTs(l.timestamp, l.date)
    };
  });

  // 2. Targeted low-read Firestore queries when candidates are provided
  if (Array.isArray(incomingCandidates) && incomingCandidates.length > 0) {
    try {
      // 2a. Single read on meta/app for accurate lastLeadNumber sequence
      let metaUrl = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(cfg.projectId) +
        '/databases/(default)/documents/meta/app';
      if (cfg.apiKey) metaUrl += '?key=' + encodeURIComponent(cfg.apiKey);
      const metaRes = UrlFetchApp.fetch(metaUrl, { method: 'get', headers: headers, muteHttpExceptions: true });
      const metaCode = metaRes.getResponseCode();
      if (metaCode >= 200 && metaCode < 300) {
        const metaJson = JSON.parse(metaRes.getContentText() || '{}');
        const mf = metaJson.fields || {};
        const lastNum = Number((mf.lastLeadNumber && (mf.lastLeadNumber.integerValue || mf.lastLeadNumber.doubleValue)) || 0);
        if (lastNum >= nextIdNum) nextIdNum = lastNum + 1;
      } else if (metaCode === 401 || metaCode === 403) {
        firestoreError = 'Firestore read HTTP ' + metaCode + ' (Permission denied — run configureFirestoreAuthUser in Apps Script)';
      }

      if (!firestoreError) {
        // 2b. Recent 35 days only (covers 72h / 14d / 30d dedup windows with ~15-50 reads instead of 500+)
        const cutoffMs = Date.now() - (35 * 24 * 60 * 60 * 1000);
        const recentRes = runFirestoreStructuredQuery_(cfg, headers, {
          from: [{ collectionId: 'leads' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'timestamp' },
              op: 'GREATER_THAN_OR_EQUAL',
              value: { doubleValue: cutoffMs }
            }
          },
          orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }],
          limit: 80
        });
        if (recentRes.ok) {
          recentRes.docs.forEach(mapFirestoreDoc);

          // 2c. Exact contact lookup for any candidate phone not already present in recent docs
          const seenContacts = {};
          Object.keys(byId).forEach(k => {
            const c = normalizeContactAny_(byId[k].contact);
            if (c) seenContacts[c] = true;
          });
          const lookupPhones = [];
          const lookupSet = {};
          incomingCandidates.forEach(cand => {
            const p = normalizeContactAny_(cand && cand.contact);
            if (p && !seenContacts[p] && !lookupSet[p] && lookupPhones.length < 10) {
              lookupSet[p] = true;
              lookupPhones.push(p);
            }
          });
          for (let li = 0; li < lookupPhones.length; li++) {
            const qRes = runFirestoreStructuredQuery_(cfg, headers, {
              from: [{ collectionId: 'leads' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'contact' },
                  op: 'EQUAL',
                  value: { stringValue: lookupPhones[li] }
                }
              },
              limit: 5
            });
            if (qRes.ok) qRes.docs.forEach(mapFirestoreDoc);
          }
        } else {
          firestoreError = (recentRes.code === 401 || recentRes.code === 403)
            ? 'Firestore read HTTP ' + recentRes.code + ' (Permission denied — run configureFirestoreAuthUser in Apps Script)'
            : 'Firestore read HTTP ' + recentRes.code;
          Logger.log('loadExistingLeadsState_ query error: ' + firestoreError);
        }
      }
    } catch (e) {
      firestoreError = e.message;
      Logger.log('Firestore targeted lead query fallback to sheet only: ' + e.message);
    }

    return {
      leads: Object.keys(byId).map(k => byId[k]),
      nextIdNum: nextIdNum,
      firestoreError: firestoreError
    };
  }

  // 3. Full collection scan only when explicitly called without candidate filtering
  try {
    let pageToken = '';
    let pages = 0;
    do {
      let url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(cfg.projectId) +
        '/databases/(default)/documents/leads?pageSize=500';
      if (cfg.apiKey) url += '&key=' + encodeURIComponent(cfg.apiKey);
      if (pageToken) url += '&pageToken=' + encodeURIComponent(pageToken);

      const res = UrlFetchApp.fetch(url, { method: 'get', headers: headers, muteHttpExceptions: true });
      const code = res.getResponseCode();
      if (code < 200 || code >= 300) {
        firestoreError = (code === 401 || code === 403)
          ? 'Firestore read HTTP ' + code + ' (Permission denied — run configureFirestoreAuthUser in Apps Script)'
          : 'Firestore read HTTP ' + code;
        Logger.log('loadExistingLeadsState_ error: ' + firestoreError);
        break;
      }

      const json = JSON.parse(res.getContentText() || '{}');
      (json.documents || []).forEach(mapFirestoreDoc);
      pageToken = json.nextPageToken || '';
      pages++;
    } while (pageToken && pages < 50);
  } catch (e) {
    firestoreError = e.message;
    Logger.log('Firestore lead list fallback to sheet only: ' + e.message);
  }

  return {
    leads: Object.keys(byId).map(k => byId[k]),
    nextIdNum: nextIdNum,
    firestoreError: firestoreError
  };
}

function normalizeContactAny_(raw) {
  if (!raw) return '';
  const indian = normalizeIndianMobile_(raw);
  if (indian) return indian;
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (!digits || /^0+$/.test(digits) || digits.length < 7) return '';
  return digits;
}

function normalizeDateYmd_(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) return dmy[3] + '-' + dmy[2] + '-' + dmy[1];
  if (s.indexOf('T') !== -1) {
    const p = s.split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
  }
  return '';
}

function isGenericName_(name) {
  const n = String(name || '').trim().toLowerCase();
  return !n || n === 'unknown buyer' || n === 'indiamart buyer' || n === 'buyer' || n === 'customer';
}

function isGenericProduct_(product) {
  const clean = String(product || '').replace(/^\[NEW\]\s*/i, '').trim().toLowerCase();
  return !clean || clean === 'indiamart enquiry' || clean === 'general enquiry';
}

function findDuplicateLead_(existingLeads, newLead) {
  const newContact = normalizeContactAny_(newLead.contact);
  const newProductNorm = String(newLead.product || '').replace(/^\[NEW\]\s*/i, '').trim().toLowerCase();
  const newDateYmd = normalizeDateYmd_(newLead.date);
  const newIsGenericProd = isGenericProduct_(newLead.product);
  const newQueryId = extractIndiaMartQueryId_(newLead.remarks || '').toLowerCase();
  const emailMatch = String(newLead.remarks || '').match(/Email:\s*([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/i);
  const newEmail = emailMatch ? emailMatch[1].toLowerCase() : '';

  for (let i = 0; i < existingLeads.length; i++) {
    const ex = existingLeads[i];
    const exContact = normalizeContactAny_(ex.contact);

    // Never merge two leads that explicitly carry different valid phone numbers
    if (newContact && exContact && exContact !== newContact) {
      continue;
    }

    const exQueryId = extractIndiaMartQueryId_(ex.remarks || '').toLowerCase();
    if (newQueryId && exQueryId && newQueryId === exQueryId) {
      return ex;
    }
    const exDateYmd = normalizeDateYmd_(ex.date);
    const sameDate = Boolean(exDateYmd && newDateYmd && exDateYmd === newDateYmd);
    const timeDiff = Math.abs((newLead.timestamp || 0) - (ex.timestamp || 0));

    if (newContact && exContact && exContact === newContact) {
      // Within 72 hours or same normalized date: never create a duplicate lead for the same buyer phone
      if (sameDate || timeDiff <= DUPLICATE_WINDOW_MS) {
        return ex;
      }
      // Open early-stage enquiry with a generic placeholder product within 14 days -> same active enquiry
      const exIsGenericProd = isGenericProduct_(ex.product);
      const isOpen = ['New Enquiry', 'Contacted', 'Requirement Discussed'].indexOf(ex.status || 'New Enquiry') !== -1;
      if (isOpen && (newIsGenericProd || exIsGenericProd) && timeDiff <= ACTIVE_GENERIC_WINDOW_MS) {
        return ex;
      }
      // Same normalized product enquiries from the same buyer within 30 days dedup
      const exProductNorm = String(ex.product || '').replace(/^\[NEW\]\s*/i, '').trim().toLowerCase();
      if (timeDiff <= PRODUCT_DEDUP_WINDOW_MS && exProductNorm && newProductNorm && exProductNorm === newProductNorm) {
        return ex;
      }
    } else if (!newContact && !exContact && newEmail && ex.remarks) {
      // Email-only leads (without buyer phone): deduplicate within 72h window by extracted buyer email
      if ((sameDate || timeDiff <= DUPLICATE_WINDOW_MS) && ex.remarks.toLowerCase().indexOf('email: ' + newEmail) !== -1) {
        return ex;
      }
    }
  }
  return null;
}

function enrichExistingLeadOnDup_(cfg, existingLead, incomingLead, authHeaders) {
  if (!existingLead || !existingLead.id || !incomingLead) return false;
  const patchFields = ['id'];
  const patchPayload = { id: existingLead.id };
  let changed = false;

  const hasHtml_ = (v) => /<[a-z\/][^>]*>/i.test(String(v || ''));

  if ((isGenericName_(existingLead.customerName) || hasHtml_(existingLead.customerName)) && !isGenericName_(incomingLead.customerName)) {
    patchPayload.customerName = incomingLead.customerName;
    patchFields.push('customerName');
    existingLead.customerName = incomingLead.customerName;
    changed = true;
  }
  if ((!existingLead.city || hasHtml_(existingLead.city)) && incomingLead.city) {
    patchPayload.city = incomingLead.city;
    patchFields.push('city');
    existingLead.city = incomingLead.city;
    changed = true;
  }
  if ((!existingLead.state || hasHtml_(existingLead.state)) && incomingLead.state) {
    patchPayload.state = incomingLead.state;
    patchFields.push('state');
    existingLead.state = incomingLead.state;
    changed = true;
  }
  if ((isGenericProduct_(existingLead.product) || hasHtml_(existingLead.product)) && !isGenericProduct_(incomingLead.product)) {
    patchPayload.product = incomingLead.product;
    patchFields.push('product');
    existingLead.product = incomingLead.product;
    if (Array.isArray(incomingLead.productList) && incomingLead.productList.length) {
      patchPayload.productList = incomingLead.productList;
      patchFields.push('productList');
    }
    if ((Number(existingLead.orderValue) || 0) <= 0 && (Number(incomingLead.orderValue) || 0) > 0) {
      patchPayload.orderValue = incomingLead.orderValue;
      patchFields.push('orderValue');
    }
    changed = true;
  }
  if (incomingLead.remarks && (!existingLead.remarks || (existingLead.remarks.indexOf('Subject:') === 0 && incomingLead.remarks.length > existingLead.remarks.length + 10))) {
    patchPayload.remarks = incomingLead.remarks;
    patchFields.push('remarks');
    existingLead.remarks = incomingLead.remarks;
    changed = true;
  }

  if (!changed) return false;
  patchPayload.updatedAt = new Date().toISOString();
  patchFields.push('updatedAt');
  const res = pushLeadToFirestore_(cfg, patchPayload, authHeaders, patchFields);
  return Boolean(res && res.ok);
}

function toFirestoreValue_(val) {
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'number') return { doubleValue: Number.isFinite(val) ? val : 0 };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map(item => {
          const itemFields = {};
          Object.keys(item).forEach(k => {
            const v = item[k];
            itemFields[k] = typeof v === 'number'
              ? { doubleValue: Number.isFinite(v) ? v : 0 }
              : { stringValue: String(v === undefined || v === null ? '' : v) };
          });
          return { mapValue: { fields: itemFields } };
        })
      }
    };
  }
  return { stringValue: String(val === undefined || val === null ? '' : val) };
}

function pushLeadToFirestore_(cfg, leadPayload, authHeaders, fieldsOverride, createIfMissing) {
  const patchFieldsList = Array.isArray(fieldsOverride) && fieldsOverride.length
    ? fieldsOverride
    : [
        'id', 'date', 'customerName', 'contact', 'product', 'status',
        'followUpDate', 'orderValue', 'remarks', 'state', 'city',
        'source', 'timestamp', 'productList', 'history', 'updatedAt'
      ];

  const firestoreFields = {};
  patchFieldsList.forEach(k => {
    firestoreFields[k] = toFirestoreValue_(leadPayload[k]);
  });

  const maskParams = patchFieldsList.map(f => 'updateMask.fieldPaths=' + encodeURIComponent(f)).join('&');
  let patchUrl = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(cfg.projectId) +
    '/databases/(default)/documents/leads/' + encodeURIComponent(leadPayload.id) + '?' + maskParams;
  if (createIfMissing === true) {
    patchUrl += '&currentDocument.exists=false';
  }
  if (cfg.apiKey) {
    patchUrl += '&key=' + encodeURIComponent(cfg.apiKey);
  }

  const patchDocName = 'projects/' + cfg.projectId + '/databases/(default)/documents/leads/' + leadPayload.id;
  const response = UrlFetchApp.fetch(patchUrl, {
    method: 'patch',
    contentType: 'application/json',
    headers: authHeaders || getFirestoreAuthHeaders_(cfg),
    payload: JSON.stringify({ name: patchDocName, fields: firestoreFields }),
    muteHttpExceptions: true
  });

  const code = response.getResponseCode();
  return {
    ok: code >= 200 && code < 300,
    code: code,
    body: response.getContentText()
  };
}

function appendLeadToSheet_(ss, leadPayload) {
  let sheet = ss.getSheetByName(SHEET_NAMES.LEADS);
  if (!sheet) return;
  const leadsHeaders = [
    'id', 'date', 'customerName', 'contact', 'gst', 'product', 'city', 'state',
    'status', 'paymentStatus', 'paymentReceivedAmount', 'transactionId', 'orderValue',
    'dispatchDate', 'dispatchMethod', 'trackingId', 'materialReachedDate',
    'followUpDate', 'lostReason', 'remarks', 'customerFeedback', 'customerRating',
    'source', 'timestamp', 'history', 'productList', 'productPrices', 'salesPerson', 'updatedAt'
  ];
  const row = leadsHeaders.map(h => safeCellValue(leadPayload[h]));
  sheet.appendRow(row);
}
