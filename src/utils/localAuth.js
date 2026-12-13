/**
 * Hardened Local Authentication (only active when Firebase is NOT configured).
 * - Uses Web Crypto PBKDF2-SHA256 (150,000 iterations) with random 16-byte salt.
 * - Zero hardcoded default credentials.
 * - Session stored only in sessionStorage with CSPRNG token, max TTL, and idle timeout.
 * - Brute-force lockout after repeated failed attempts.
 */

import { isFirebaseConfigured } from '../firebase';

const SS_LOCAL_ACCOUNT_KEY = 'indimart_local_account_v2';
const SS_SESSION_KEY = 'indimart_local_session_v2';
const SS_LOCKOUT_KEY = 'indimart_auth_lockout';

const PBKDF2_ITERATIONS = 150000;
const SESSION_MAX_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const SESSION_IDLE_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_ATTEMPTS = 5;

function toBase64(bytes) {
  let bin = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin);
}

function fromBase64(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function randomHex(byteLen = 24) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

async function deriveHash(password, saltBytes) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

export function validateStrongPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) {
    return 'Password must be at least 10 characters long.';
  }
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw) || !/[^A-Za-z0-9]/.test(pw)) {
    return 'Password must include uppercase, lowercase, number, and special character.';
  }
  return null;
}

function getLockoutState() {
  try {
    return JSON.parse(sessionStorage.getItem(SS_LOCKOUT_KEY) || 'null') || { failures: 0, lockedUntil: 0 };
  } catch {
    return { failures: 0, lockedUntil: 0 };
  }
}

function recordAuthFailure() {
  const state = getLockoutState();
  const baseFailures = (state.lockedUntil && Date.now() >= state.lockedUntil) ? 0 : (state.failures || 0);
  const failures = baseFailures + 1;
  let lockedUntil = 0;
  if (failures >= MAX_FAILED_ATTEMPTS) {
    const exponent = Math.min(4, failures - MAX_FAILED_ATTEMPTS);
    lockedUntil = Date.now() + (60 * 1000 * Math.pow(2, exponent));
  }
  sessionStorage.setItem(SS_LOCKOUT_KEY, JSON.stringify({ failures, lockedUntil }));
  return { failures, lockedUntil };
}

function clearAuthFailures() {
  sessionStorage.removeItem(SS_LOCKOUT_KEY);
}

export function getLockoutRemainingSeconds() {
  const { lockedUntil } = getLockoutState();
  if (!lockedUntil || Date.now() >= lockedUntil) return 0;
  return Math.ceil((lockedUntil - Date.now()) / 1000);
}

export function hasLocalAccount() {
  // Scrub legacy plaintext localStorage auth keys immediately
  try {
    localStorage.removeItem('indimart_local_users');
    localStorage.removeItem('indimart_local_session');
  } catch { /* ignore */ }
  try {
    const raw = JSON.parse(sessionStorage.getItem(SS_LOCAL_ACCOUNT_KEY) || 'null');
    return !!(raw && raw.username && raw.salt && raw.hash);
  } catch {
    return false;
  }
}

export async function setupLocalAccount(username, password) {
  if (isFirebaseConfigured()) {
    return { ok: false, error: 'Local accounts are disabled when Firebase is active.' };
  }
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(cleanUser)) {
    return { ok: false, error: 'Username must be 3-32 characters (letters, digits, . _ -).' };
  }
  const pwErr = validateStrongPassword(password);
  if (pwErr) return { ok: false, error: pwErr };

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hash = await deriveHash(password, salt);

  const record = {
    username: cleanUser,
    salt: toBase64(salt),
    hash: toBase64(hash),
    iterations: PBKDF2_ITERATIONS,
    createdAt: Date.now(),
  };
  sessionStorage.setItem(SS_LOCAL_ACCOUNT_KEY, JSON.stringify(record));
  clearAuthFailures();

  const session = createSessionObject(cleanUser);
  sessionStorage.setItem(SS_SESSION_KEY, JSON.stringify(session));
  return { ok: true, user: session };
}

function createSessionObject(username) {
  const now = Date.now();
  return {
    username,
    token: randomHex(24),
    loginAt: now,
    lastActivityAt: now,
    expiresAt: now + SESSION_MAX_TTL_MS,
  };
}

export async function localSignIn(username, password) {
  // Never allow local login to bypass Firebase Auth when Firebase is configured
  if (isFirebaseConfigured()) {
    return { ok: false, error: 'Please sign in with your authorized Firebase email & password.' };
  }

  const remaining = getLockoutRemainingSeconds();
  if (remaining > 0) {
    return { ok: false, error: `Too many failed attempts. Try again in ${remaining}s.` };
  }

  let account;
  try {
    account = JSON.parse(sessionStorage.getItem(SS_LOCAL_ACCOUNT_KEY) || 'null');
  } catch {
    account = null;
  }

  if (!account || !account.salt || !account.hash) {
    return { ok: false, error: 'No local admin account configured for this session.' };
  }

  const cleanUser = String(username || '').trim().toLowerCase();
  const saltBytes = fromBase64(account.salt);
  const expectedHash = fromBase64(account.hash);
  const actualHash = await deriveHash(String(password || ''), saltBytes);

  const userMatch = cleanUser === account.username;
  const hashMatch = constantTimeEqual(actualHash, expectedHash);

  if (!userMatch || !hashMatch) {
    const { lockedUntil } = recordAuthFailure();
    if (lockedUntil > Date.now()) {
      const secs = Math.ceil((lockedUntil - Date.now()) / 1000);
      return { ok: false, error: `Invalid credentials. Locked for ${secs}s.` };
    }
    return { ok: false, error: 'Invalid username or password.' };
  }

  clearAuthFailures();
  const session = createSessionObject(cleanUser);
  sessionStorage.setItem(SS_SESSION_KEY, JSON.stringify(session));
  return { ok: true, user: session };
}

export function getLocalSession() {
  if (isFirebaseConfigured()) {
    clearLocalSession();
    return null;
  }
  try {
    const raw = JSON.parse(sessionStorage.getItem(SS_SESSION_KEY) || 'null');
    if (!raw || !raw.token || !raw.username) return null;
    const now = Date.now();
    if (now > raw.expiresAt || (now - (raw.lastActivityAt || raw.loginAt)) > SESSION_IDLE_MS) {
      clearLocalSession();
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function touchLocalSession() {
  const s = getLocalSession();
  if (!s) return;
  s.lastActivityAt = Date.now();
  sessionStorage.setItem(SS_SESSION_KEY, JSON.stringify(s));
}

export function clearLocalSession() {
  try {
    sessionStorage.removeItem(SS_SESSION_KEY);
    localStorage.removeItem('indimart_local_session');
    localStorage.removeItem('indimart_local_users');
  } catch { /* ignore */ }
}
