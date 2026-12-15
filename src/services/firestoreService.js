/**
 * Firestore Service — all CRUD + real-time listeners for Indimart CRM
 *
 * Collections layout:
 *   /leads/{leadId}
 *   /customers/{customerId}
 *   /customerNotes/{noteId}
 *   /invoices/{invoiceNumber}
 *   /products/{productId}
 *   /templates/{templateId}
 *   /settings/company          (single doc)
 *   /meta/app                  (single doc: lastSync, version, etc.)
 */

import {
  collection, doc, setDoc, getDoc, getDocFromCache, getDocs, updateDoc,
  deleteDoc, writeBatch, onSnapshot, serverTimestamp,
  query, orderBy, limit, runTransaction, waitForPendingWrites
} from 'firebase/firestore';
import { getDb } from '../firebase';

async function getDocOfflineSafe(docRef, timeoutMs = 2500) {
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isOffline) {
    try {
      return await getDocFromCache(docRef);
    } catch {
      return await getDoc(docRef);
    }
  }
  try {
    return await Promise.race([
      getDoc(docRef),
      new Promise((_, reject) => setTimeout(() => reject(new Error('firestore-timeout')), timeoutMs)),
    ]);
  } catch {
    return await getDocFromCache(docRef);
  }
}

// ─── Collection refs ────────────────────────────────────────────────────────

const col = (name) => collection(getDb(), name);
const ref = (col, id) => doc(getDb(), col, id);

// ─── Generic helpers ─────────────────────────────────────────────────────────

function clean(obj) {
  // Remove undefined values — Firestore rejects them
  return JSON.parse(JSON.stringify(obj));
}

// Firestore doc IDs cannot contain '/' — sanitize invoice numbers (e.g. PI/26-27/IN105 → PI_26-27_IN105)
function safeInvoiceId(invoiceNumber) {
  return (invoiceNumber || '').replace(/\//g, '_');
}

// ─── Leads ───────────────────────────────────────────────────────────────────

export async function fsCreateLeadSafe(leadDataWithoutId, minFallbackNum = 1) {
  const db = getDb();
  if (!db) {
    const id = 'IM' + String(minFallbackNum).padStart(3, '0');
    return { id, data: { ...leadDataWithoutId, id } };
  }
  const queueOfflineLead = () => {
    const fallbackId = 'IM' + String(minFallbackNum).padStart(3, '0');
    const payload = { ...leadDataWithoutId, id: fallbackId };
    setDoc(ref('leads', fallbackId), clean({ ...payload, _updatedAt: serverTimestamp() }), { merge: true }).catch(() => {});
    setDoc(ref('meta', 'app'), { lastLeadNumber: minFallbackNum, _updatedAt: serverTimestamp() }, { merge: true }).catch(() => {});
    return { id: fallbackId, data: payload, queuedOffline: true };
  };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return queueOfflineLead();
  }
  const metaRef = ref('meta', 'app');
  try {
    return await Promise.race([
      runTransaction(db, async (tx) => {
        const metaSnap = await tx.get(metaRef);
        const cur = metaSnap.exists() ? (parseInt(metaSnap.data()?.lastLeadNumber, 10) || 0) : 0;
        let candidateNum = Math.max(cur + 1, minFallbackNum);
        let finalId = 'IM' + String(candidateNum).padStart(3, '0');
        let leadRef = ref('leads', finalId);

        // Verify slot is genuinely unused in Firestore before writing (prevents overwriting/merging into existing leads)
        for (let attempt = 0; attempt < 25; attempt++) {
          const existingSnap = await tx.get(leadRef);
          if (!existingSnap.exists()) break;
          candidateNum++;
          finalId = 'IM' + String(candidateNum).padStart(3, '0');
          leadRef = ref('leads', finalId);
        }

        const payload = { ...leadDataWithoutId, id: finalId };
        tx.set(leadRef, clean({ ...payload, _updatedAt: serverTimestamp() }));
        tx.set(metaRef, { lastLeadNumber: candidateNum, _updatedAt: serverTimestamp() }, { merge: true });
        return { id: finalId, data: payload };
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('tx-offline-timeout')), 3500)),
    ]);
  } catch (err) {
    console.warn('fsCreateLeadSafe offline/timeout fallback, queuing in IndexedDB:', err?.code || err?.message);
    return queueOfflineLead();
  }
}

export async function fsBatchSetInvoices(invoicesList) {
  if (!Array.isArray(invoicesList) || invoicesList.length === 0) return;
  const db = getDb();
  if (!db) return;
  const BATCH_SIZE = 400;
  for (let i = 0; i < invoicesList.length; i += BATCH_SIZE) {
    const chunk = invoicesList.slice(i, i + BATCH_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((inv) => {
      const id = safeInvoiceId(inv?.invoiceNumber);
      if (!id) return;
      const createdAt = inv.createdAt || (inv.versions?.length ? inv.versions[0].createdAt : null) || new Date().toISOString();
      batch.set(doc(db, 'invoices', id), clean({ ...inv, createdAt, _updatedAt: serverTimestamp() }));
    });
    await batch.commit();
  }
}

export async function fsSetLead(lead) {
  const id = lead.id || lead._fsId;
  if (!id) throw new Error('Lead id required');
  await setDoc(ref('leads', id), clean({ ...lead, _updatedAt: serverTimestamp() }), { merge: true });
}

export async function fsUpdateLead(id, updates) {
  await updateDoc(ref('leads', id), clean({ ...updates, _updatedAt: serverTimestamp() }));
}

/**
 * Batch-update multiple lead documents in chunks of 400 to avoid N+1 network round-trips.
 */
export async function fsBatchUpdateLeads(updatesList) {
  if (!Array.isArray(updatesList) || updatesList.length === 0) return;
  const db = getDb();
  if (!db) return;
  const BATCH_SIZE = 400;
  for (let i = 0; i < updatesList.length; i += BATCH_SIZE) {
    const chunk = updatesList.slice(i, i + BATCH_SIZE);
    const batch = writeBatch(db);
    chunk.forEach(({ id, data }) => {
      if (!id || !data) return;
      batch.set(doc(db, 'leads', id), clean({ ...data, _updatedAt: serverTimestamp() }), { merge: true });
    });
    await batch.commit();
  }
}

export async function fsDeleteLead(id) {
  await deleteDoc(ref('leads', id));
}

export function fsListenLeads(callback, maxDocs = 2000, onMeta = null) {
  const q = maxDocs > 0
    ? query(col('leads'), orderBy('timestamp', 'desc'), limit(maxDocs))
    : query(col('leads'), orderBy('timestamp', 'desc'));
  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    snap => {
      const pendingCount = snap.docs.reduce((c, d) => c + (d.metadata?.hasPendingWrites ? 1 : 0), 0);
      onMeta?.({ hasPendingWrites: snap.metadata?.hasPendingWrites || pendingCount > 0, pendingCount, fromCache: Boolean(snap.metadata?.fromCache) });
      callback(snap.docs.map(d => ({ ...d.data(), _fsId: d.id })));
    },
    err => console.error('leads listener:', err)
  );
}

// ─── Invoices ────────────────────────────────────────────────────────────────

export async function fsSetInvoice(invoice) {
  const id = safeInvoiceId(invoice.invoiceNumber);
  if (!id) throw new Error('invoiceNumber required');
  // IMPORTANT: Ensure createdAt is ALWAYS present so Firestore queries with orderBy('createdAt', 'desc')
  // never omit this document. Firestore silently drops documents from query results if the ordered field is missing.
  const createdAt = invoice.createdAt || (invoice.versions?.length ? invoice.versions[0].createdAt : null) || new Date().toISOString();
  // IMPORTANT: Do NOT use merge:true for invoices.
  // merge:true does deep-merge on arrays, so removed items/versions persist in Firestore
  // and overwrite local state when the listener fires. Full overwrite ensures deletions stick.
  await setDoc(ref('invoices', id), clean({ ...invoice, createdAt, _updatedAt: serverTimestamp() }));
  const numMatch = String(invoice.invoiceNumber || '').match(/(\d+)$/);
  if (numMatch) {
    const parsedNum = parseInt(numMatch[1], 10);
    if (!isNaN(parsedNum) && parsedNum > 0) {
      fsGetMeta().then(meta => {
        const curMax = parseInt(meta?.lastInvoiceNumber, 10) || 0;
        if (parsedNum > curMax) {
          return fsSetMeta({ lastInvoiceNumber: parsedNum });
        }
      }).catch(() => {});
    }
  }
}

export async function fsDeleteInvoice(invoiceNumber) {
  await deleteDoc(ref('invoices', safeInvoiceId(invoiceNumber)));
}

export function fsListenInvoices(callback, maxDocs = 2000, onMeta = null) {
  const q = maxDocs > 0
    ? query(col('invoices'), orderBy('createdAt', 'desc'), limit(maxDocs))
    : query(col('invoices'), orderBy('createdAt', 'desc'));
  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    snap => {
      const pendingCount = snap.docs.reduce((c, d) => c + (d.metadata?.hasPendingWrites ? 1 : 0), 0);
      onMeta?.({ hasPendingWrites: snap.metadata?.hasPendingWrites || pendingCount > 0, pendingCount, fromCache: Boolean(snap.metadata?.fromCache) });
      callback(snap.docs.map(d => ({ ...d.data(), _fsId: d.id })));
    },
    err => console.error('invoices listener:', err)
  );
}

// ─── Customers (Per-Client Latest Product Pricing & Profile) ─────────────────

export async function fsSetCustomer(customer) {
  const id = customer?.id || customer?._fsId;
  if (!id) throw new Error('Customer id required');
  await setDoc(ref('customers', id), clean({ ...customer, _updatedAt: serverTimestamp() }), { merge: true });
}

export async function fsUpdateCustomer(id, updates) {
  await updateDoc(ref('customers', id), clean({ ...updates, _updatedAt: serverTimestamp() }));
}

export async function fsDeleteCustomer(id) {
  await deleteDoc(ref('customers', id));
}

export async function fsGetCustomers() {
  const snap = await getDocs(col('customers'));
  return snap.docs.map(d => ({ ...d.data(), _fsId: d.id }));
}

export function fsListenCustomers(callback, maxDocs = 2000, onError = null) {
  const q = maxDocs > 0
    ? query(col('customers'), limit(maxDocs))
    : col('customers');
  return onSnapshot(
    q,
    snap => callback(snap.docs.map(d => ({ ...d.data(), _fsId: d.id }))),
    err => {
      console.warn('customers listener:', err?.code || err?.message || err);
      onError?.(err);
    }
  );
}

// ─── Customer Notes (Notepad & Discussion Logs) ──────────────────────────────

export async function fsSetCustomerNote(note) {
  const id = note?.id || note?._fsId;
  if (!id) throw new Error('Customer note id required');
  await setDoc(ref('customerNotes', id), clean({ ...note, _updatedAt: serverTimestamp() }), { merge: true });
}

export async function fsDeleteCustomerNote(id) {
  if (!id) return;
  await deleteDoc(ref('customerNotes', id));
}

export async function fsGetCustomerNotes() {
  const snap = await getDocs(col('customerNotes'));
  return snap.docs.map(d => ({ ...d.data(), _fsId: d.id }));
}

export function fsListenCustomerNotes(callback, maxDocs = 2000, onError = null) {
  const q = maxDocs > 0
    ? query(col('customerNotes'), limit(maxDocs))
    : col('customerNotes');
  return onSnapshot(
    q,
    snap => callback(snap.docs.map(d => ({ ...d.data(), _fsId: d.id }))),
    err => {
      console.warn('customerNotes listener:', err?.code || err?.message || err);
      onError?.(err);
    }
  );
}

// ─── Products ────────────────────────────────────────────────────────────────

export async function fsGetProducts() {
  const snap = await getDocs(col('products'));
  return snap.docs.map(d => ({ ...d.data(), _fsId: d.id }));
}

export function fsListenProducts(callback, onError = null) {
  return onSnapshot(
    col('products'),
    snap => callback(snap.docs.map(d => ({ ...d.data(), _fsId: d.id }))),
    err => {
      console.warn('products listener:', err?.code || err?.message || err);
      onError?.(err);
    }
  );
}

export async function fsSetProduct(product) {
  const id = product.id || product._fsId;
  if (!id) throw new Error('Product id required');
  await setDoc(ref('products', id), clean({ ...product, _updatedAt: serverTimestamp() }), { merge: true });
}

export async function fsDeleteProduct(id) {
  await deleteDoc(ref('products', id));
}

// ─── Templates ───────────────────────────────────────────────────────────────

export async function fsGetTemplates() {
  const snap = await getDocs(col('templates'));
  return snap.docs.map(d => ({ ...d.data(), _fsId: d.id }));
}

export function fsListenTemplates(callback, onError = null) {
  return onSnapshot(
    col('templates'),
    snap => callback(snap.docs.map(d => ({ ...d.data(), _fsId: d.id }))),
    err => {
      console.warn('templates listener:', err?.code || err?.message || err);
      onError?.(err);
    }
  );
}

export async function fsSetTemplate(template) {
  const id = template.id || template._fsId;
  if (!id) throw new Error('Template id required');
  await setDoc(ref('templates', id), clean({ ...template, _updatedAt: serverTimestamp() }), { merge: true });
}

export async function fsDeleteTemplate(id) {
  await deleteDoc(ref('templates', id));
}

// ─── Settings ────────────────────────────────────────────────────────────────

export async function fsGetSettings() {
  const snap = await getDoc(ref('settings', 'company'));
  return snap.exists() ? snap.data() : null;
}

export function fsListenSettings(callback, onError = null) {
  return onSnapshot(
    ref('settings', 'company'),
    snap => callback(snap.exists() ? snap.data() : null),
    err => {
      console.warn('settings listener:', err?.code || err?.message || err);
      onError?.(err);
    }
  );
}

export async function fsGetMeta() {
  const db = getDb();
  if (!db) return null;
  try {
    const snap = await getDocOfflineSafe(ref('meta', 'app'));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function fsSetSettings(settings) {
  await setDoc(ref('settings', 'company'), clean({ ...settings, _updatedAt: serverTimestamp() }), { merge: true });
}

// ─── Invoice number sequencing ───────────────────────────────────────────────

export async function fsAllocateNextLeadId(minFallbackNum = 1) {
  const db = getDb();
  if (!db) return 'IM' + String(minFallbackNum).padStart(3, '0');
  const metaRef = ref('meta', 'app');
  const nextNum = await runTransaction(db, async (tx) => {
    const snap = await tx.get(metaRef);
    const cur = snap.exists() ? (parseInt(snap.data()?.lastLeadNumber, 10) || 0) : 0;
    const allocated = Math.max(cur + 1, minFallbackNum);
    tx.set(metaRef, { lastLeadNumber: allocated, _updatedAt: serverTimestamp() }, { merge: true });
    return allocated;
  });
  return 'IM' + String(nextNum).padStart(3, '0');
}

export async function fsGetMaxInvoiceNumber(localFallbackMax = 100) {
  let max = Number.isFinite(Number(localFallbackMax)) ? Math.max(100, Number(localFallbackMax)) : 100;
  try {
    const metaSnap = await getDocOfflineSafe(ref('meta', 'app'), 2000);
    const cachedNum = metaSnap.exists() ? Number(metaSnap.data()?.lastInvoiceNumber) : NaN;
    if (Number.isFinite(cachedNum) && cachedNum > max) {
      return cachedNum;
    }
    if (Number.isFinite(cachedNum) && cachedNum >= 100) {
      return max;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return max;
    }
    // Only backfill from newest 25 invoices if meta/app doesn't have lastInvoiceNumber yet
    const recentSnap = await getDocs(query(col('invoices'), orderBy('createdAt', 'desc'), limit(25)));
    recentSnap.docs.forEach(d => {
      const match = d.id.match(/(\d+)$/);
      if (match) {
        const n = parseInt(match[1], 10);
        if (n > max) max = n;
      }
    });
  } catch {
    // Fall back safely to local max without scanning the whole collection
  }
  if (max > 100) {
    fsSetMeta({ lastInvoiceNumber: max }).catch(() => {});
  }
  return max;
}

export async function fsWaitForPendingWrites() {
  const db = getDb();
  if (!db) return;
  await waitForPendingWrites(db);
}

// ─── Meta ────────────────────────────────────────────────────────────────────

export async function fsSetMeta(data) {
  await setDoc(ref('meta', 'app'), clean({ ...data, _updatedAt: serverTimestamp() }), { merge: true });
}

export function fsListenMeta(callback) {
  return onSnapshot(
    ref('meta', 'app'),
    snap => callback(snap.exists() ? snap.data() : null),
    err => console.error('meta listener:', err)
  );
}

// ─── Batch migration ─────────────────────────────────────────────────────────

/**
 * Migrate all local data to Firestore in batches of 500 (Firestore limit).
 * onProgress(done, total, label) called throughout.
 */
export async function fsMigrateAll({ leads, customers = [], customerNotes = [], invoices, products, templates, settings }, onProgress) {
  const db = getDb();
  if (!db) throw new Error('Firebase is not initialized');
  const allOps = [];

  leads.forEach(l => allOps.push({ col: 'leads', id: l.id, data: l }));
  customers.forEach(c => {
    if (c?.id) allOps.push({ col: 'customers', id: c.id, data: c });
  });
  customerNotes.forEach(n => {
    if (n?.id) allOps.push({ col: 'customerNotes', id: n.id, data: n });
  });
  invoices.forEach(i => {
    const safeId = safeInvoiceId(i.invoiceNumber);
    const createdAt = i.createdAt || (i.versions?.length ? i.versions[0].createdAt : null) || new Date().toISOString();
    allOps.push({ col: 'invoices', id: safeId, data: { ...i, createdAt, _docId: safeId } });
  });
  products.forEach(p => allOps.push({ col: 'products', id: p.id, data: p }));
  templates.forEach(t => allOps.push({ col: 'templates', id: t.id, data: t }));
  if (settings) allOps.push({ col: 'settings', id: 'company', data: settings });

  const total = allOps.length;
  let done = 0;
  const BATCH_SIZE = 400;

  for (let i = 0; i < allOps.length; i += BATCH_SIZE) {
    const chunk = allOps.slice(i, i + BATCH_SIZE);
    const batch = writeBatch(db);
    chunk.forEach(op => {
      const docRef = doc(db, op.col, op.id);
      batch.set(docRef, clean({ ...op.data, _updatedAt: serverTimestamp() }), { merge: true });
    });
    await batch.commit();
    done += chunk.length;
    onProgress?.(done, total, `Migrated ${done}/${total} records`);
  }

  await fsSetMeta({ migratedAt: new Date().toISOString(), totalRecords: total });
  return { done, total };
}
