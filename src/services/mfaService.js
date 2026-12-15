/**
 * MFA, New Device Verification, Trusted Devices, and Email OTP Service
 * Reads/writes /security/mfa in Firestore and communicates with Apps Script for Email OTPs.
 */

import { doc, getDoc, getDocFromCache, setDoc, serverTimestamp } from 'firebase/firestore';
import { getDb, getCurrentUser } from '../firebase';
import { isValidAppsScriptUrl } from '../utils/security';
import { sha256Hex, normalizeBackupCode } from '../utils/totp';
import { getLocalBiometricCred } from '../utils/biometric';

const TRUST_TTL_DAYS = 30;
const SS_MFA_PASS_KEY = 'indimart_mfa_tab_verified';
const LS_TRUSTED_PASS_KEY = 'indimart_mfa_trusted_pass';
const LS_SECURITY_PREFS_KEY = 'indimart_security_prefs';
const LS_MFA_LOCKOUT_KEY = 'indimart_mfa_lockout';
const MFA_MAX_FAILS_BEFORE_LOCK = 5;

function readMfaLockState(uid = 'default') {
  const key = `${LS_MFA_LOCKOUT_KEY}_${uid}`;
  for (const store of [() => localStorage.getItem(key), () => sessionStorage.getItem(key)]) {
    try {
      const parsed = JSON.parse(store() || 'null');
      if (parsed && typeof parsed.failures === 'number') return parsed;
    } catch { /* ignore */ }
  }
  return { failures: 0, lockedUntil: 0 };
}

function writeMfaLockState(uid = 'default', state) {
  const key = `${LS_MFA_LOCKOUT_KEY}_${uid}`;
  const raw = JSON.stringify(state);
  try { localStorage.setItem(key, raw); } catch { /* ignore */ }
  try { sessionStorage.setItem(key, raw); } catch { /* ignore */ }
}

export function getMfaLockoutRemainingSeconds(uid = 'default') {
  const { lockedUntil } = readMfaLockState(uid);
  if (!lockedUntil || Date.now() >= lockedUntil) return 0;
  return Math.ceil((lockedUntil - Date.now()) / 1000);
}

export function recordMfaFailure(uid = 'default') {
  const cur = readMfaLockState(uid);
  const baseFailures = (cur.lockedUntil && Date.now() >= cur.lockedUntil) ? 0 : (cur.failures || 0);
  const failures = baseFailures + 1;
  let lockedUntil = 0;
  if (failures >= MFA_MAX_FAILS_BEFORE_LOCK) {
    const exp = Math.min(3, failures - MFA_MAX_FAILS_BEFORE_LOCK); // 60s -> 120s -> 240s -> 480s
    lockedUntil = Date.now() + 60 * 1000 * Math.pow(2, exp);
  }
  const next = { failures, lockedUntil };
  writeMfaLockState(uid, next);
  return next;
}

export function clearMfaFailures(uid = 'default') {
  const key = `${LS_MFA_LOCKOUT_KEY}_${uid}`;
  try { localStorage.removeItem(key); } catch { /* ignore */ }
  try { sessionStorage.removeItem(key); } catch { /* ignore */ }
}

export function clearMfaTabSession() {
  try { sessionStorage.removeItem(SS_MFA_PASS_KEY); } catch { /* ignore */ }
}

export function hasValidMfaTabSession(uid, deviceId) {
  try {
    const raw = JSON.parse(sessionStorage.getItem(SS_MFA_PASS_KEY) || 'null');
    if (!raw || raw.uid !== uid || raw.deviceId !== deviceId) return false;
    return Date.now() - raw.verifiedAt < 8 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

export function saveMfaTabSession(uid, deviceId) {
  try {
    sessionStorage.setItem(SS_MFA_PASS_KEY, JSON.stringify({ uid, deviceId, verifiedAt: Date.now() }));
  } catch { /* ignore */ }
}

export function saveMfaTrustedPass(uid, deviceId, ttlDays = TRUST_TTL_DAYS) {
  try {
    const now = Date.now();
    localStorage.setItem(
      LS_TRUSTED_PASS_KEY,
      JSON.stringify({ uid, deviceId, issuedAt: now, expiresAt: now + ttlDays * 24 * 60 * 60 * 1000 })
    );
  } catch { /* ignore */ }
}

export function hasValidMfaTrustedPass(uid, deviceId) {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_TRUSTED_PASS_KEY) || 'null');
    if (!raw || raw.uid !== uid || raw.deviceId !== deviceId) return false;
    return Boolean(raw.expiresAt && raw.expiresAt > Date.now());
  } catch {
    return false;
  }
}

export function clearMfaTrustedPass() {
  try { localStorage.removeItem(LS_TRUSTED_PASS_KEY); } catch { /* ignore */ }
}

export function getLocalSecurityPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_SECURITY_PREFS_KEY) || 'null');
    return {
      idleLockMinutes: typeof raw?.idleLockMinutes === 'number' ? raw.idleLockMinutes : 30,
      hasQuickUnlock: Boolean(raw?.hasQuickUnlock),
    };
  } catch {
    return { idleLockMinutes: 30, hasQuickUnlock: false };
  }
}

export function syncLocalSecurityPrefs(mfaConfig, uid, deviceId) {
  try {
    const hasBio = Boolean(
      getLocalBiometricCred(uid, deviceId) &&
      isBiometricEnrolledForDevice(mfaConfig, deviceId)
    );
    const hasPin = Boolean(mfaConfig?.quickPinHash);
    const prefs = {
      idleLockMinutes: typeof mfaConfig?.idleLockMinutes === 'number' ? mfaConfig.idleLockMinutes : 30,
      hasQuickUnlock: hasBio || hasPin,
    };
    localStorage.setItem(LS_SECURITY_PREFS_KEY, JSON.stringify(prefs));
    window.dispatchEvent(new CustomEvent('app:security-prefs-updated', { detail: prefs }));
  } catch { /* ignore */ }
}

export const DEFAULT_MFA_CONFIG = {
  totpEnabled: false,
  totpSecret: '',
  totpServerStored: false,
  requireTotpEveryLogin: false,
  emailOtpEnabled: false,
  requireOtpEveryLogin: false,
  securityAlertEmail: '',
  allowedAuthEmails: [],
  trustedDevices: [],
  biometricDevices: [],
  quickPinHash: '',
  requireUnlockOnLaunch: true,
  idleLockMinutes: 30,
  backupCodeHashes: [],
  securityLogs: [],
};

function cleanObj(obj) {
  return JSON.parse(JSON.stringify(obj));
}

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

export async function fsGetMfaConfig() {
  const db = getDb();
  if (!db) return { ...DEFAULT_MFA_CONFIG };
  try {
    const snap = await getDocOfflineSafe(doc(db, 'security', 'mfa'));
    if (!snap.exists()) return { ...DEFAULT_MFA_CONFIG };
    return { ...DEFAULT_MFA_CONFIG, ...snap.data() };
  } catch {
    return { ...DEFAULT_MFA_CONFIG };
  }
}

export async function fsSaveMfaConfig(patch) {
  const db = getDb();
  if (!db) throw new Error('Firebase not configured');
  const writePromise = setDoc(doc(db, 'security', 'mfa'), cleanObj({ ...patch, _updatedAt: serverTimestamp() }), { merge: true });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    writePromise.catch(() => {});
    return;
  }
  await Promise.race([
    writePromise,
    new Promise(resolve => setTimeout(resolve, 3500)),
  ]);
}

export async function fsGetAppMetaForAuth() {
  const db = getDb();
  if (!db) return null;
  try {
    const snap = await getDocOfflineSafe(doc(db, 'meta', 'app'));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export function isDeviceTrusted(mfaConfig, deviceId) {
  if (!mfaConfig || !deviceId) return false;
  const devices = Array.isArray(mfaConfig.trustedDevices) ? mfaConfig.trustedDevices : [];
  const now = Date.now();
  return devices.some(d => d.deviceId === deviceId && (!d.expiresAt || d.expiresAt > now));
}

export async function trustDeviceInMfa(mfaConfig, deviceIdentity, ttlDays = TRUST_TTL_DAYS) {
  const now = Date.now();
  const expiresAt = now + ttlDays * 24 * 60 * 60 * 1000;
  const existing = Array.isArray(mfaConfig?.trustedDevices) ? mfaConfig.trustedDevices : [];
  const filtered = existing.filter(d => d.deviceId !== deviceIdentity.deviceId && (!d.expiresAt || d.expiresAt > now));
  const updated = [
    {
      deviceId: deviceIdentity.deviceId,
      label: deviceIdentity.label,
      browser: deviceIdentity.browser,
      os: deviceIdentity.os,
      trustedAt: now,
      lastUsedAt: now,
      expiresAt,
    },
    ...filtered,
  ].slice(0, 15);
  await fsSaveMfaConfig({ trustedDevices: updated });
  return updated;
}

export async function touchTrustedDevice(mfaConfig, deviceIdentity) {
  const existing = Array.isArray(mfaConfig?.trustedDevices) ? mfaConfig.trustedDevices : [];
  const idx = existing.findIndex(d => d.deviceId === deviceIdentity.deviceId);
  if (idx === -1) return existing;
  const updated = existing.map((d, i) =>
    i === idx ? { ...d, lastUsedAt: Date.now(), label: deviceIdentity.label } : d
  );
  await fsSaveMfaConfig({ trustedDevices: updated });
  return updated;
}

export async function revokeTrustedDevice(mfaConfig, targetDeviceId) {
  const existing = Array.isArray(mfaConfig?.trustedDevices) ? mfaConfig.trustedDevices : [];
  const updated = existing.filter(d => d.deviceId !== targetDeviceId);
  await fsSaveMfaConfig({ trustedDevices: updated });
  return updated;
}

export function isBiometricEnrolledForDevice(mfaConfig, deviceId) {
  if (!mfaConfig || !deviceId) return false;
  const list = Array.isArray(mfaConfig.biometricDevices) ? mfaConfig.biometricDevices : [];
  return list.some(d => d.deviceId === deviceId);
}

export async function registerBiometricDeviceInMfa(mfaConfig, credRecord) {
  const existing = Array.isArray(mfaConfig?.biometricDevices) ? mfaConfig.biometricDevices : [];
  const filtered = existing.filter(d => d.deviceId !== credRecord.deviceId);
  const updated = [
    {
      deviceId: credRecord.deviceId,
      label: credRecord.deviceLabel,
      credId: credRecord.credId,
      registeredAt: credRecord.registeredAt,
      lastUsedAt: credRecord.lastUsedAt,
    },
    ...filtered,
  ].slice(0, 15);
  await fsSaveMfaConfig({ biometricDevices: updated });
  return updated;
}

export async function removeBiometricDeviceInMfa(mfaConfig, targetDeviceId) {
  const existing = Array.isArray(mfaConfig?.biometricDevices) ? mfaConfig.biometricDevices : [];
  const updated = existing.filter(d => d.deviceId !== targetDeviceId);
  await fsSaveMfaConfig({ biometricDevices: updated });
  return updated;
}

export async function revokeAllTrustedDevices() {
  clearMfaTrustedPass();
  await fsSaveMfaConfig({ trustedDevices: [] });
  return [];
}

export async function fsRecordSecurityEvent(mfaConfig, event) {
  try {
    const existing = Array.isArray(mfaConfig?.securityLogs) ? mfaConfig.securityLogs : [];
    const entry = {
      timestamp: Date.now(),
      type: event.type || 'EVENT',
      deviceId: String(event.deviceId || '').slice(0, 12),
      deviceLabel: event.deviceLabel || 'Unknown',
      detail: event.detail || '',
      status: event.status || 'OK',
    };
    const updated = [entry, ...existing].slice(0, 25);
    await fsSaveMfaConfig({ securityLogs: updated });
    return updated;
  } catch {
    return mfaConfig?.securityLogs || [];
  }
}

export async function verifyAndConsumeBackupCode(mfaConfig, rawInput) {
  const normalized = normalizeBackupCode(rawInput);
  if (!normalized) return { ok: false, remainingHashes: mfaConfig?.backupCodeHashes || [] };
  const inputHash = await sha256Hex(normalized);
  const hashes = Array.isArray(mfaConfig?.backupCodeHashes) ? mfaConfig.backupCodeHashes : [];
  const idx = hashes.indexOf(inputHash);
  if (idx === -1) return { ok: false, remainingHashes: hashes };
  const remainingHashes = hashes.filter((_, i) => i !== idx);
  await fsSaveMfaConfig({ backupCodeHashes: remainingHashes });
  return { ok: true, remainingHashes };
}

async function postAppsScriptSecurity(gsUrl, apiSecret, action, payload = {}, timeoutMs = 25000) {
  if (!isValidAppsScriptUrl(gsUrl)) {
    throw new Error('Google Apps Script HTTPS URL is not configured.');
  }
  const user = getCurrentUser();
  const idToken = user ? await user.getIdToken() : '';
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(gsUrl.trim(), {
      method: 'POST',
      body: JSON.stringify({
        action,
        apiSecret: apiSecret || '',
        idToken,
        authEmail: user?.email || '',
        ...payload,
      }),
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Apps Script security check failed');
    return data;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Security request timed out. Please try again.', { cause: err });
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export async function gsRequestLoginOtp(gsUrl, apiSecret, { alertEmail, deviceId, deviceLabel, reason }) {
  return postAppsScriptSecurity(gsUrl, apiSecret, 'requestLoginOtp', {
    alertEmail: alertEmail || '',
    deviceId: deviceId || '',
    deviceLabel: deviceLabel || '',
    reason: reason || 'New Device Verification',
  });
}

export async function gsVerifyLoginOtp(gsUrl, apiSecret, { alertEmail, otp, deviceId, deviceLabel }) {
  return postAppsScriptSecurity(gsUrl, apiSecret, 'verifyLoginOtp', {
    alertEmail: alertEmail || '',
    otp: String(otp || '').trim(),
    deviceId: deviceId || '',
    deviceLabel: deviceLabel || '',
  });
}

export async function gsSendSecurityAlert(gsUrl, apiSecret, { alertEmail, deviceId, deviceLabel, title, method }) {
  return postAppsScriptSecurity(gsUrl, apiSecret, 'sendSecurityAlert', {
    alertEmail: alertEmail || '',
    deviceId: deviceId || '',
    deviceLabel: deviceLabel || '',
    title: title || 'New Device Sign-In Alert',
    method: method || 'Verified',
  });
}

export async function gsSaveServerTotp(gsUrl, apiSecret, payload) {
  return postAppsScriptSecurity(gsUrl, apiSecret, 'saveServerTotp', payload);
}

export async function gsVerifyServerTotp(gsUrl, apiSecret, { code, deviceId }) {
  return postAppsScriptSecurity(gsUrl, apiSecret, 'verifyServerTotp', {
    code: String(code || '').trim(),
    deviceId: deviceId || '',
  });
}

export async function gsSaveSecurityPolicy(gsUrl, apiSecret, payload) {
  return postAppsScriptSecurity(gsUrl, apiSecret, 'saveSecurityPolicy', payload);
}
