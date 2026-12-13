/**
 * Biometric Quick Unlock (WebAuthn Platform Authenticator: Fingerprint, Face ID, Windows Hello)
 * and PBKDF2-SHA256 Quick App PIN fallback.
 */

const BIOMETRIC_STORAGE_KEY = 'indimart_biometric_creds';
const PIN_PBKDF2_ITERATIONS = 120000;

function toBase64Url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = String(str).replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function readAllStoredCreds() {
  try {
    const raw = JSON.parse(localStorage.getItem(BIOMETRIC_STORAGE_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeAllStoredCreds(list) {
  try {
    localStorage.setItem(BIOMETRIC_STORAGE_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

/**
 * Checks whether the current browser/device supports a platform biometric authenticator
 * (Android Fingerprint/Face, iOS Face ID/Touch ID, Windows Hello, macOS Touch ID).
 */
export async function isBiometricSupported() {
  try {
    if (typeof window === 'undefined' || !window.PublicKeyCredential) return false;
    if (typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') {
      return false;
    }
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/**
 * Returns the enrolled local WebAuthn credential for the given uid & deviceId, if present.
 */
export function getLocalBiometricCred(uid, deviceId) {
  if (!uid) return null;
  const list = readAllStoredCreds();
  return list.find(c => c.uid === uid && (!deviceId || c.deviceId === deviceId)) || null;
}

export function removeLocalBiometricCred(uid, deviceId) {
  const list = readAllStoredCreds().filter(
    c => !(c.uid === uid && (!deviceId || c.deviceId === deviceId))
  );
  writeAllStoredCreds(list);
}

/**
 * Registers a platform biometric passkey bound to this device & user.
 */
export async function registerBiometricCredential({ uid, email, deviceId, deviceLabel }) {
  const supported = await isBiometricSupported();
  if (!supported) {
    throw new Error('Fingerprint / Face ID is not supported in this browser or WebView. Use Quick PIN instead.');
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userIdBytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(uid)))
  );

  const rpId = window.location.hostname || 'localhost';
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'IndiaMART CRM', id: rpId },
      user: {
        id: userIdBytes,
        name: email || uid,
        displayName: email || 'CRM User',
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },  // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60000,
      attestation: 'none',
    },
  });

  if (!credential || !credential.rawId) {
    throw new Error('Biometric registration was cancelled.');
  }

  const record = {
    credId: toBase64Url(credential.rawId),
    uid,
    email: email || '',
    deviceId,
    deviceLabel: deviceLabel || 'This Device',
    registeredAt: Date.now(),
    lastUsedAt: Date.now(),
  };

  const filtered = readAllStoredCreds().filter(
    c => !(c.uid === uid && c.deviceId === deviceId)
  );
  writeAllStoredCreds([record, ...filtered].slice(0, 10));
  return record;
}

/**
 * Prompts the OS biometric sensor (Fingerprint / Face ID / Windows Hello)
 * and verifies the returned WebAuthn assertion (challenge + User Verified flag).
 */
export async function verifyBiometricCredential({ uid, deviceId, fallbackCredIds = [], allowCrossDevice = false }) {
  if (!allowCrossDevice) {
    const supported = await isBiometricSupported();
    if (!supported) {
      return { ok: false, error: 'Biometric authentication is not available on this device.' };
    }
  } else if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    return { ok: false, error: 'Passkeys / WebAuthn are not supported in this browser.' };
  }

  const localCred = getLocalBiometricCred(uid, deviceId);
  const credIds = [];
  if (localCred?.credId) credIds.push(localCred.credId);
  for (const id of fallbackCredIds) {
    if (id && !credIds.includes(id)) credIds.push(id);
  }
  if (credIds.length === 0) {
    return { ok: false, error: 'No biometric credential enrolled on this account.' };
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const expectedChallenge = toBase64Url(challenge);

  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: window.location.hostname || 'localhost',
        allowCredentials: credIds.map(id => ({
          id: fromBase64Url(id),
          type: 'public-key',
          ...(allowCrossDevice ? {} : { transports: ['internal'] }),
        })),
        userVerification: 'required',
        timeout: 60000,
      },
    });

    if (!assertion || !assertion.response) {
      return { ok: false, error: 'Biometric verification was cancelled.' };
    }

    const clientData = JSON.parse(
      new TextDecoder().decode(assertion.response.clientDataJSON)
    );
    if (clientData.type !== 'webauthn.get' || clientData.challenge !== expectedChallenge) {
      return { ok: false, error: 'Biometric challenge verification failed.' };
    }

    const authData = new Uint8Array(assertion.response.authenticatorData);
    const flags = authData.length >= 33 ? authData[32] : 0;
    const userPresent = Boolean(flags & 0x01);
    const userVerified = Boolean(flags & 0x04);
    if (!userPresent || !userVerified) {
      return { ok: false, error: 'Device did not confirm user biometric verification.' };
    }

    const returnedId = assertion.rawId ? toBase64Url(assertion.rawId) : assertion.id;
    if (!credIds.includes(returnedId) && !credIds.includes(assertion.id)) {
      return { ok: false, error: 'Saved passkey / fingerprint does not match this account.' };
    }

    if (localCred) {
      const updated = readAllStoredCreds().map(c =>
        c.credId === localCred.credId ? { ...c, lastUsedAt: Date.now() } : c
      );
      writeAllStoredCreds(updated);
    }

    return { ok: true, credId: assertion.id };
  } catch (err) {
    if (err?.name === 'NotAllowedError') {
      return { ok: false, cancelled: true, error: 'Biometric prompt cancelled or timed out.' };
    }
    return { ok: false, error: err?.message || 'Biometric verification failed.' };
  }
}

// ─── Quick App PIN (PBKDF2-SHA256) ───────────────────────────────────────────

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function derivePinBits(pin, saltBytes) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(pin)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PIN_PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

export async function hashQuickPin(pin) {
  const clean = String(pin || '').trim();
  if (!/^\d{4,8}$/.test(clean)) {
    throw new Error('Quick PIN must be 4 to 8 digits.');
  }
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hash = await derivePinBits(clean, salt);
  return `${toBase64Url(salt)}:${toBase64Url(hash)}`;
}

export async function verifyQuickPin(pin, storedHash) {
  try {
    const clean = String(pin || '').trim();
    if (!/^\d{4,8}$/.test(clean) || !storedHash || !storedHash.includes(':')) return false;
    const [saltB64, hashB64] = storedHash.split(':');
    const salt = fromBase64Url(saltB64);
    const expected = fromBase64Url(hashB64);
    const actual = await derivePinBits(clean, salt);
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}
