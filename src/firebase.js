import { initializeApp, getApps, deleteApp } from 'firebase/app';
import {
  initializeFirestore, getFirestore, persistentLocalCache,
  persistentMultipleTabManager, memoryLocalCache,
} from 'firebase/firestore';
import {
  getAuth, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence,
  signInWithEmailAndPassword, signOut as fbSignOut,
  onAuthStateChanged as fbOnAuthStateChanged,
  getMultiFactorResolver, TotpMultiFactorGenerator, sendEmailVerification,
} from 'firebase/auth';
import { isValidFirebaseConfig, purgeAllSensitiveBrowserCaches } from './utils/security';

const SESSION_CONFIG_KEY = 'indimart_session_firebase_config';

// Public Firebase Web SDK client configuration (env vars override bundled defaults).
// Note: Security relies on Firebase Auth + strict Firestore Security Rules, never on hiding client config.
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyBoh2yz_R2Pmt7il0xqrvL48VoNlAFlNYU',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'miklens-indiamart-tracker.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'miklens-indiamart-tracker',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'miklens-indiamart-tracker.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '731482437398',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:731482437398:web:f6f4c011c4b38a71408237',
};

function getEnvFirebaseConfig() {
  const cfg = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID,
  };
  return isValidFirebaseConfig(cfg) ? cfg : null;
}

export function getStoredFirebaseConfig() {
  try {
    // Scrub any legacy plaintext localStorage copy immediately
    localStorage.removeItem('indimart_firebase_config');
    const raw = sessionStorage.getItem(SESSION_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidFirebaseConfig(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveFirebaseConfig(config) {
  if (!isValidFirebaseConfig(config)) {
    throw new Error('Invalid Firebase configuration format');
  }
  localStorage.removeItem('indimart_firebase_config');
  sessionStorage.setItem(SESSION_CONFIG_KEY, JSON.stringify(config));
}

export function clearFirebaseConfig() {
  localStorage.removeItem('indimart_firebase_config');
  sessionStorage.removeItem(SESSION_CONFIG_KEY);
}

export function getFirebaseConfig() {
  return getEnvFirebaseConfig() || getStoredFirebaseConfig() || (isValidFirebaseConfig(DEFAULT_FIREBASE_CONFIG) ? DEFAULT_FIREBASE_CONFIG : null);
}

export function isFirebaseConfigured() {
  const cfg = getFirebaseConfig();
  return isValidFirebaseConfig(cfg);
}

let _app = null;
let _db = null;
let _auth = null;

function initFirestoreWithCache(app) {
  // Multi-tab persistent IndexedDB cache shares Watch streams across tabs and resumes deltas
  // across reloads without re-reading unchanged collections (cleared explicitly on Sign Out).
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    try {
      return initializeFirestore(app, { localCache: persistentLocalCache() });
    } catch {
      try {
        return initializeFirestore(app, { localCache: memoryLocalCache() });
      } catch {
        return getFirestore(app);
      }
    }
  }
}

function initSessionAuth(app) {
  try {
    // Persistent Firebase Auth across app close/reopen; app-level security (Biometric/PIN/2FA) gates access on reopen
    return initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
  } catch {
    return getAuth(app);
  }
}

export function getFirebaseApp() {
  if (_app) return _app;
  const cfg = getFirebaseConfig();
  if (!isValidFirebaseConfig(cfg)) return null;
  if (getApps().length > 0) {
    _app = getApps()[0];
  } else {
    _app = initializeApp(cfg);
  }
  return _app;
}

export function getDb() {
  if (_db) return _db;
  const app = getFirebaseApp();
  if (!app) return null;
  _db = initFirestoreWithCache(app);
  return _db;
}

export async function reinitFirebase(config) {
  if (!isValidFirebaseConfig(config)) {
    throw new Error('Invalid Firebase configuration fields');
  }
  if (_app) {
    try { await deleteApp(_app); } catch { /* ignore */ }
    _app = null;
    _db = null;
    _auth = null;
  }
  saveFirebaseConfig(config);
  _app = initializeApp(config);
  _auth = initSessionAuth(_app);
  _db = initFirestoreWithCache(_app);
  return _db;
}

// Call once on app start if already configured
export function initFirebaseIfConfigured() {
  if (!isFirebaseConfigured()) return null;
  getFirebaseAuth();
  return getDb();
}

export function getFirebaseAuth() {
  if (_auth) return _auth;
  const app = getFirebaseApp();
  if (!app) return null;
  _auth = initSessionAuth(app);
  return _auth;
}

export async function signInWithEmail(email, password) {
  const auth = getFirebaseAuth();
  if (!auth) throw new Error('Firebase not configured');
  const result = await signInWithEmailAndPassword(auth, email, password);
  return result.user;
}

export function resolveFirebaseMfa(error) {
  const auth = getFirebaseAuth();
  if (!auth) throw new Error('Firebase not configured');
  return getMultiFactorResolver(auth, error);
}

export async function completeFirebaseTotpMfa(resolver, hintUid, code) {
  const assertion = TotpMultiFactorGenerator.assertionForSignIn(hintUid, String(code || '').trim());
  const cred = await resolver.resolveSignIn(assertion);
  return cred.user;
}

export async function signOutUser() {
  const auth = getFirebaseAuth();
  if (auth) {
    try { await fbSignOut(auth); } catch { /* ignore */ }
  }
  await purgeAllSensitiveBrowserCaches();
}

export function onAuthStateChanged(callback) {
  const auth = getFirebaseAuth();
  if (!auth) { callback(null); return () => { }; }
  return fbOnAuthStateChanged(auth, callback);
}

export function getCurrentUser() {
  const auth = getFirebaseAuth();
  return auth?.currentUser || null;
}

export async function sendUserEmailVerification() {
  const user = getCurrentUser();
  if (!user) throw new Error('No signed-in Firebase user.');
  await sendEmailVerification(user);
}
