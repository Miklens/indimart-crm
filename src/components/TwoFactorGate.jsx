import { useState, useEffect, useCallback, useRef } from 'react';
import {
  ShieldAlert, ShieldCheck, Smartphone, Mail, KeyRound,
  RefreshCw, LogOut, Lock, Fingerprint, Key, Ban
} from 'lucide-react';
import {
  fsGetMfaConfig, fsSaveMfaConfig, fsGetAppMetaForAuth, isDeviceTrusted,
  trustDeviceInMfa, touchTrustedDevice, fsRecordSecurityEvent,
  verifyAndConsumeBackupCode, gsRequestLoginOtp, gsVerifyLoginOtp, gsSendSecurityAlert,
  gsVerifyServerTotp, gsSaveServerTotp,
  hasValidMfaTabSession, clearMfaTabSession, saveMfaTabSession,
  saveMfaTrustedPass, clearMfaTrustedPass,
  isBiometricEnrolledForDevice, syncLocalSecurityPrefs,
  getMfaLockoutRemainingSeconds, recordMfaFailure, clearMfaFailures,
} from '../services/mfaService';
import { getOrCreateDeviceIdentity, verifyTotpCode } from '../utils/totp';
import {
  isBiometricSupported, getLocalBiometricCred,
  verifyBiometricCredential, verifyQuickPin,
} from '../utils/biometric';

function generateHumanChallenge() {
  const buf = new Uint8Array(2);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    buf[0] = Math.floor(Math.random() * 256);
    buf[1] = Math.floor(Math.random() * 256);
  }
  const a = 10 + (buf[0] % 19); // 10..28
  const b = 2 + (buf[1] % 8);   // 2..9
  return { a, b, answer: String(a + b) };
}

export default function TwoFactorGate({ authUser, lockReason = 'boot', onVerified, onSignOut }) {
  const uid = authUser?.uid || authUser?.username || 'local';
  const userEmail = String(authUser?.email || '').trim().toLowerCase();

  const [phase, setPhase] = useState(() => (
    getMfaLockoutRemainingSeconds(uid) > 0 ? 'locked' : 'checking'
  )); // checking | unlock | challenge | locked | denied
  const [mfaConfig, setMfaConfig] = useState(null);
  const [appMeta, setAppMeta] = useState(null);
  const [device] = useState(() => getOrCreateDeviceIdentity());
  const [isNewDevice, setIsNewDevice] = useState(false);

  // Biometric / Quick PIN unlock state
  const [bioAvailable, setBioAvailable] = useState(false);
  const [passkeyAvailable, setPasskeyAvailable] = useState(false);
  const [bioPrompting, setBioPrompting] = useState(false);
  const [hasQuickPin, setHasQuickPin] = useState(false);
  const [pinInput, setPinInput] = useState('');

  // Full 2FA / Email OTP challenge state
  const [needEmailOtp, setNeedEmailOtp] = useState(false);
  const [needTotp, setNeedTotp] = useState(false);
  const [emailOtpDone, setEmailOtpDone] = useState(false);
  const [totpDone, setTotpDone] = useState(false);

  // Anti-abuse Email OTP gate (no auto-send on new device or on tab switch)
  const [emailConfirmInput, setEmailConfirmInput] = useState('');
  const [humanChallenge, setHumanChallenge] = useState(() => generateHumanChallenge());
  const [humanAnswer, setHumanAnswer] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpSentTo, setOtpSentTo] = useState('');
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [sendingOtp, setSendingOtp] = useState(false);

  const [totpInput, setTotpInput] = useState('');
  const [totpMode, setTotpMode] = useState('totp'); // 'totp' | 'backup' | 'recovery'
  const [recoveryOtpInput, setRecoveryOtpInput] = useState('');
  const [disableLostTotp, setDisableLostTotp] = useState(true);
  const [trustDevice, setTrustDevice] = useState(true);

  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [lockSecs, setLockSecs] = useState(() => getMfaLockoutRemainingSeconds(uid));
  const bioAutoTriggeredRef = useRef(false);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = setInterval(() => setOtpCooldown(c => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [otpCooldown]);

  useEffect(() => {
    if (lockSecs <= 0) return;
    const t = setInterval(() => {
      setLockSecs(s => {
        if (s <= 1) {
          setPhase(bioAvailable || hasQuickPin ? 'unlock' : 'challenge');
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [lockSecs, bioAvailable, hasQuickPin]);

  const expectedSecurityEmail = String(mfaConfig?.securityAlertEmail || userEmail || '').trim().toLowerCase();

  const requestEmailOtp = useCallback(async (cfg, meta, newDev, reasonLabel) => {
    if (!meta?.gsUrl) {
      setError('Google Apps Script URL not found for Email OTP.');
      return;
    }

    const expectedEmail = String(cfg?.securityAlertEmail || userEmail || '').trim().toLowerCase();
    const requireEmailConfirm = Boolean(newDev || reasonLabel === 'recovery');

    if (requireEmailConfirm) {
      if (!emailConfirmInput.trim()) {
        setError('Enter your registered security email to continue.');
        return;
      }
      if (expectedEmail && emailConfirmInput.trim().toLowerCase() !== expectedEmail) {
        setError('The email address entered does not match our records.');
        return;
      }
    }

    if (humanAnswer.trim() !== humanChallenge.answer) {
      setError(`Please solve the verification check (${humanChallenge.a} + ${humanChallenge.b}).`);
      setHumanChallenge(generateHumanChallenge());
      setHumanAnswer('');
      return;
    }

    setSendingOtp(true);
    setError('');
    try {
      const res = await gsRequestLoginOtp(meta.gsUrl, meta.gsApiSecret || '', {
        alertEmail: expectedEmail,
        deviceId: device.deviceId,
        deviceLabel: device.label,
        reason: reasonLabel === 'recovery'
          ? 'Lost Authenticator Recovery Verification'
          : (newDev ? 'New Device Sign-In Verification' : 'Email 2FA Login Verification'),
      });
      setOtpSentTo('your registered email');
      setOtpCooldown(res.cooldownSecs || 60);
      setHumanChallenge(generateHumanChallenge());
      setHumanAnswer('');
    } catch (err) {
      setError(err.message || 'Failed to send Email OTP.');
      setHumanChallenge(generateHumanChallenge());
      setHumanAnswer('');
    } finally {
      setSendingOtp(false);
    }
  }, [device.deviceId, device.label, userEmail, emailConfirmInput, humanAnswer, humanChallenge]);

  const completeQuickUnlock = useCallback(async (cfg, methodLabel) => {
    clearMfaFailures(uid);
    if (cfg) {
      touchTrustedDevice(cfg, device).catch(() => {});
      fsRecordSecurityEvent(cfg, {
        type: 'QUICK_UNLOCK',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: `${methodLabel} (${userEmail})`,
      }).catch(() => {});
    }
    saveMfaTabSession(uid, device.deviceId);
    saveMfaTrustedPass(uid, device.deviceId);
    onVerified();
  }, [device, uid, userEmail, onVerified]);

  const handleBiometricUnlock = useCallback(async (cfgOverride = null) => {
    const activeCfg = cfgOverride || mfaConfig;
    if (bioPrompting || phase === 'locked' || phase === 'denied') return;
    setError('');
    setBioPrompting(true);
    try {
      const enrolledIds = (activeCfg?.biometricDevices || [])
        .filter(d => d.deviceId === device.deviceId)
        .map(d => d.credId);
      const res = await verifyBiometricCredential({
        uid,
        deviceId: device.deviceId,
        fallbackCredIds: enrolledIds,
      });
      if (res.ok) {
        await completeQuickUnlock(activeCfg, 'Biometric Fingerprint/Face ID');
        return;
      }
      if (!res.cancelled) {
        setError(res.error || 'Fingerprint verification failed.');
      }
    } finally {
      setBioPrompting(false);
    }
  }, [mfaConfig, bioPrompting, phase, device.deviceId, uid, completeQuickUnlock]);

  useEffect(() => {
    let cancelled = false;

    async function evaluateSecurity() {
      // Local non-Firebase mode has no Firestore MFA store
      if (!authUser?.uid) {
        onVerified();
        return;
      }

      const persistedLock = getMfaLockoutRemainingSeconds(uid);
      if (persistedLock > 0) {
        setLockSecs(persistedLock);
        setPhase('locked');
      }

      try {
        // Always check live Firestore policy & trusted device status (so Revoke All kicks active tabs out too)
        const [cfg, meta] = await Promise.all([fsGetMfaConfig(), fsGetAppMetaForAuth()]);
        if (cancelled) return;

        // Owner Email Allowlist Enforcement
        const allowedList = Array.isArray(cfg.allowedAuthEmails)
          ? cfg.allowedAuthEmails.map(e => String(e || '').trim().toLowerCase()).filter(Boolean)
          : [];
        if (allowedList.length > 0 && !allowedList.includes(userEmail)) {
          await fsRecordSecurityEvent(cfg, {
            type: 'UNAUTHORIZED_LOGIN_BLOCKED',
            deviceId: device.deviceId,
            deviceLabel: device.label,
            detail: `Blocked non-owner email ${userEmail}`,
            status: 'FAILED',
          });
          if (meta?.gsUrl) {
            gsSendSecurityAlert(meta.gsUrl, meta.gsApiSecret || '', {
              alertEmail: cfg.securityAlertEmail || allowedList[0],
              deviceId: device.deviceId,
              deviceLabel: device.label,
              title: 'Unauthorized Account Login Blocked',
              method: `Blocked ${userEmail}`,
            }).catch(() => {});
          }
          setMfaConfig(cfg);
          setPhase('denied');
          setError(`Access denied: ${userEmail} is not authorized to access this CRM.`);
          return;
        }

        syncLocalSecurityPrefs(cfg, uid, device.deviceId);

        const trusted = isDeviceTrusted(cfg, device.deviceId);
        const newDev = !trusted;

        const hasTotpConfigured = Boolean(cfg.totpEnabled && (cfg.totpSecret || cfg.totpServerStored));
        const reqEmail = Boolean(cfg.emailOtpEnabled && meta?.gsUrl && (newDev || cfg.requireOtpEveryLogin));
        const reqTotp = Boolean(hasTotpConfigured && (newDev || cfg.requireTotpEveryLogin));

        const bioEnrolledHere = Boolean(
          getLocalBiometricCred(uid, device.deviceId) &&
          isBiometricEnrolledForDevice(cfg, device.deviceId)
        );
        const hasAnyEnrolledBio = Array.isArray(cfg?.biometricDevices) && cfg.biometricDevices.length > 0;
        const bioSupportedNow = bioEnrolledHere ? await isBiometricSupported() : false;
        const webAuthnCapable = typeof window !== 'undefined' && Boolean(window.PublicKeyCredential);
        if (cancelled) return;

        const hasPin = Boolean(cfg.quickPinHash);
        const canQuickUnlock = bioSupportedNow || hasPin;

        // Only skip quick-unlock via tab session on an explicit in-tab page reload;
        // fresh app/PWA launches always prompt Fingerprint / PIN when requireUnlockOnLaunch is active.
        const navType = typeof performance !== 'undefined'
          ? performance.getEntriesByType?.('navigation')?.[0]?.type
          : '';
        const allowTabPass = navType === 'reload' && (!canQuickUnlock || cfg.requireUnlockOnLaunch === false);

        if (lockReason === 'boot' && allowTabPass && !newDev && !reqEmail && !reqTotp && hasValidMfaTabSession(uid, device.deviceId)) {
          onVerified();
          return;
        }
        if (newDev) {
          clearMfaTabSession();
          clearMfaTrustedPass();
        }

        setMfaConfig(cfg);
        setAppMeta(meta);
        setIsNewDevice(newDev);
        setBioAvailable(bioSupportedNow);
        setPasskeyAvailable(Boolean(webAuthnCapable && hasAnyEnrolledBio));
        setHasQuickPin(hasPin);
        setNeedEmailOtp(reqEmail);
        setNeedTotp(reqTotp);
        setTrustDevice(!cfg.requireOtpEveryLogin);

        if (getMfaLockoutRemainingSeconds(uid) > 0) {
          setPhase('locked');
          return;
        }

        // 1. Untrusted/new device OR explicit per-login 2FA/OTP policy -> challenge (NEVER auto-send emails!)
        if (reqEmail || reqTotp) {
          setPhase('challenge');
          return;
        }

        // 2. Trusted device with Biometric / Quick PIN lock enabled
        const shouldPromptQuickUnlock =
          canQuickUnlock && (lockReason !== 'boot' || cfg.requireUnlockOnLaunch !== false);
        if (shouldPromptQuickUnlock) {
          setPhase('unlock');
          if (bioSupportedNow && !bioAutoTriggeredRef.current) {
            bioAutoTriggeredRef.current = true;
            setTimeout(() => {
              if (!cancelled) handleBiometricUnlock(cfg);
            }, 150);
          }
          return;
        }

        // 3. Trusted device without launch-lock (or brand-new device when 2FA/OTP not enabled yet) -> trust & alert
        if (newDev) {
          const hadPriorDevices = Array.isArray(cfg.trustedDevices) && cfg.trustedDevices.length > 0;
          trustDeviceInMfa(cfg, device).catch(() => {});
          fsRecordSecurityEvent(cfg, {
            type: hadPriorDevices ? 'NEW_DEVICE_LOGIN' : 'DEVICE_REGISTERED',
            deviceId: device.deviceId,
            deviceLabel: device.label,
            detail: hadPriorDevices ? `New device signed in (${userEmail})` : `Initial device registered (${userEmail})`,
          }).catch(() => {});
          if (hadPriorDevices && meta?.gsUrl && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
            gsSendSecurityAlert(meta.gsUrl, meta.gsApiSecret || '', {
              alertEmail: cfg.securityAlertEmail || userEmail,
              deviceId: device.deviceId,
              deviceLabel: device.label,
              title: 'New Device Signed Into Your CRM',
              method: 'Password Only (Enable Biometric / 2FA / Email OTP in Settings)',
            }).catch(() => {});
          }
        } else {
          touchTrustedDevice(cfg, device).catch(() => {});
        }

        clearMfaFailures(uid);
        saveMfaTabSession(uid, device.deviceId);
        saveMfaTrustedPass(uid, device.deviceId);
        onVerified();
      } catch (err) {
        if (!cancelled) {
          const hasLocalBio = Boolean(getLocalBiometricCred(uid, device.deviceId)) && await isBiometricSupported().catch(() => false);
          if (hasLocalBio) {
            setBioAvailable(true);
            setPhase('unlock');
            setError('Offline mode: verify with Fingerprint to unlock.');
            if (!bioAutoTriggeredRef.current) {
              bioAutoTriggeredRef.current = true;
              setTimeout(() => {
                if (!cancelled) handleBiometricUnlock(null);
              }, 150);
            }
          } else {
            setError('Security check failed: ' + (err.message || 'Please reconnect and retry.'));
            setPhase('challenge');
          }
        }
      }
    }

    evaluateSecurity();
    return () => { cancelled = true; };
  }, [authUser, uid, userEmail, device, lockReason, onVerified, handleBiometricUnlock]);

  const registerFailure = async (reason) => {
    recordMfaFailure(uid);
    if (mfaConfig) {
      fsRecordSecurityEvent(mfaConfig, {
        type: 'MFA_FAILED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: reason,
        status: 'FAILED',
      }).catch(() => {});
    }
    const secs = getMfaLockoutRemainingSeconds(uid);
    if (secs > 0) {
      setLockSecs(secs);
      setPhase('locked');
      if (appMeta?.gsUrl && mfaConfig) {
        gsSendSecurityAlert(appMeta.gsUrl, appMeta.gsApiSecret || '', {
          alertEmail: mfaConfig.securityAlertEmail || userEmail,
          deviceId: device.deviceId,
          deviceLabel: device.label,
          title: 'Multiple Failed 2FA Verification Attempts',
          method: `Blocked for ${secs}s`,
        }).catch(() => {});
      }
    }
  };

  const handlePinUnlockSubmit = async (e) => {
    e.preventDefault();
    if (phase === 'locked' || verifying) return;
    setError('');
    setVerifying(true);
    try {
      const ok = await verifyQuickPin(pinInput, mfaConfig?.quickPinHash);
      if (!ok) {
        await registerFailure('Invalid Quick PIN');
        setError('Incorrect Quick PIN. Try again.');
        setPinInput('');
        return;
      }
      await completeQuickUnlock(mfaConfig, 'Quick PIN');
    } finally {
      setVerifying(false);
    }
  };

  const finishVerification = async (methodsUsed) => {
    clearMfaFailures(uid);
    let latestCfg = mfaConfig;
    if (trustDevice && !mfaConfig?.requireOtpEveryLogin) {
      trustDeviceInMfa(mfaConfig, device).catch(() => {});
    } else if (!isNewDevice) {
      touchTrustedDevice(mfaConfig, device).catch(() => {});
    }

    fsRecordSecurityEvent(latestCfg, {
      type: isNewDevice ? 'NEW_DEVICE_VERIFIED' : 'LOGIN_VERIFIED',
      deviceId: device.deviceId,
      deviceLabel: device.label,
      detail: `${methodsUsed.join(' + ')} (${userEmail})`,
    }).catch(() => {});

    if (isNewDevice && appMeta?.gsUrl) {
      gsSendSecurityAlert(appMeta.gsUrl, appMeta.gsApiSecret || '', {
        alertEmail: mfaConfig?.securityAlertEmail || userEmail,
        deviceId: device.deviceId,
        deviceLabel: device.label,
        title: 'New Device Verified & Signed In',
        method: methodsUsed.join(' + '),
      }).catch(() => {});
    }

    saveMfaTabSession(uid, device.deviceId);
    if (trustDevice || !isNewDevice) {
      saveMfaTrustedPass(uid, device.deviceId);
    }
    onVerified();
  };

  const handlePasskeyChallengeUnlock = async () => {
    if (bioPrompting || verifying || phase === 'locked' || phase === 'denied') return;
    const allCredIds = (mfaConfig?.biometricDevices || []).map(d => d.credId).filter(Boolean);
    if (allCredIds.length === 0) {
      setError('No saved passkey or fingerprint found for this account.');
      return;
    }
    setError('');
    setBioPrompting(true);
    try {
      const res = await verifyBiometricCredential({
        uid,
        deviceId: device.deviceId,
        fallbackCredIds: allCredIds,
        allowCrossDevice: true,
      });
      if (res.ok) {
        await finishVerification(['Passkey / Fingerprint']);
        return;
      }
      if (!res.cancelled) {
        setError(res.error || 'Passkey / fingerprint did not match.');
      }
    } catch (err) {
      setError(err?.message || 'Passkey verification failed.');
    } finally {
      setBioPrompting(false);
    }
  };

  const handleVerifySubmit = async (e) => {
    e.preventDefault();
    if (phase === 'locked' || phase === 'denied') return;
    setError('');
    setVerifying(true);

    try {
      const methodsUsed = [];
      const isRecoveryMode = needTotp && !totpDone && totpMode === 'recovery';
      const hasTotpInput = Boolean(needTotp && !totpDone && !isRecoveryMode && totpInput.trim().length > 0);
      const hasEmailOtpInput = Boolean(otpInput.trim().length > 0);
      const bypassEmailWithTotp = Boolean(hasTotpInput && !hasEmailOtpInput);
      let emailJustVerified = false;

      // Step 1: Verify Email OTP if required (bypassed when user confirms directly with Authenticator 2FA)
      if (needEmailOtp && !emailOtpDone && !isRecoveryMode && !bypassEmailWithTotp) {
        if (!otpSentTo) {
          setError('Verify your security email and click "Send Code" first, or enter your Authenticator code.');
          setVerifying(false);
          return;
        }
        if (!/^\d{6}$/.test(otpInput.trim())) {
          setError('Enter the 6-digit Email OTP code.');
          setVerifying(false);
          return;
        }
        await gsVerifyLoginOtp(appMeta.gsUrl, appMeta.gsApiSecret || '', {
          alertEmail: expectedSecurityEmail,
          otp: otpInput.trim(),
          deviceId: device.deviceId,
          deviceLabel: device.label,
        });
        setEmailOtpDone(true);
        emailJustVerified = true;
        methodsUsed.push('Email OTP');
      } else if (emailOtpDone) {
        methodsUsed.push('Email OTP');
      }

      // Step 2: Verify TOTP / Backup Code / Email Recovery
      if (needTotp && !totpDone) {
        if (totpMode === 'recovery') {
          if (!appMeta?.gsUrl) {
            setError('Email OTP Recovery requires a configured Google Apps Script URL. Recover via Firebase Console → Firestore → /security/mfa.');
            setVerifying(false);
            return;
          }
          if (!otpSentTo) {
            setError('Verify your security email and click "Send Code" to receive a recovery code.');
            setVerifying(false);
            return;
          }
          const recOtp = (recoveryOtpInput || otpInput).trim();
          if (!/^\d{6}$/.test(recOtp)) {
            setError('Enter the 6-digit Email Recovery OTP sent to your email.');
            setVerifying(false);
            return;
          }

          if (disableLostTotp && mfaConfig?.totpServerStored) {
            await gsSaveServerTotp(appMeta.gsUrl, appMeta.gsApiSecret || '', {
              enabled: false,
              emailOtp: recOtp,
              alertEmail: expectedSecurityEmail,
              deviceId: device.deviceId,
            });
          } else {
            await gsVerifyLoginOtp(appMeta.gsUrl, appMeta.gsApiSecret || '', {
              alertEmail: expectedSecurityEmail,
              otp: recOtp,
              deviceId: device.deviceId,
              deviceLabel: device.label,
            });
          }

          setEmailOtpDone(true);

          if (disableLostTotp) {
            await fsSaveMfaConfig({
              totpEnabled: false,
              totpSecret: '',
              totpServerStored: false,
              requireTotpEveryLogin: false,
              backupCodeHashes: [],
            });
            setMfaConfig(prev => ({
              ...prev,
              totpEnabled: false,
              totpSecret: '',
              totpServerStored: false,
              requireTotpEveryLogin: false,
              backupCodeHashes: [],
            }));
          }

          gsSendSecurityAlert(appMeta.gsUrl, appMeta.gsApiSecret || '', {
            alertEmail: expectedSecurityEmail,
            deviceId: device.deviceId,
            deviceLabel: device.label,
            title: disableLostTotp ? '2FA Authenticator Disabled via Email Recovery' : '2FA Recovered via Email OTP',
            method: disableLostTotp ? 'Email OTP Recovery (TOTP Reset)' : 'Email OTP Recovery',
          }).catch(() => {});

          setTotpDone(true);
          methodsUsed.push(disableLostTotp ? 'Email OTP Recovery (2FA Reset)' : 'Email OTP Recovery');
        } else if (totpMode === 'backup') {
          if (!totpInput.trim()) {
            setError(emailJustVerified
              ? 'Email verified! Now enter your backup code or Authenticator code to unlock.'
              : 'Enter your backup recovery code.');
            setVerifying(false);
            return;
          }
          const res = await verifyAndConsumeBackupCode(mfaConfig, totpInput);
          if (!res.ok) {
            await registerFailure('Invalid 2FA backup code');
            setError('Invalid or already-used backup recovery code.');
            setVerifying(false);
            return;
          }
          setMfaConfig(prev => ({ ...prev, backupCodeHashes: res.remainingHashes }));
          setTotpDone(true);
          methodsUsed.push('2FA Backup Code');
        } else {
          if (!/^\d{6}$/.test(totpInput.trim())) {
            setError(emailJustVerified
              ? 'Email verified! Now enter your 6-digit Authenticator code to unlock.'
              : 'Enter the 6-digit Authenticator code.');
            setVerifying(false);
            return;
          }
          let totpOk = false;
          if (mfaConfig?.totpServerStored && appMeta?.gsUrl) {
            await gsVerifyServerTotp(appMeta.gsUrl, appMeta.gsApiSecret || '', {
              code: totpInput,
              deviceId: device.deviceId,
            });
            totpOk = true;
          } else {
            totpOk = await verifyTotpCode(mfaConfig.totpSecret, totpInput);
          }
          if (!totpOk) {
            await registerFailure('Invalid Authenticator TOTP code');
            setError('Invalid 6-digit Authenticator code. Check device time sync and try again.');
            setVerifying(false);
            return;
          }
          setTotpDone(true);
          methodsUsed.push('Authenticator 2FA');
        }
      } else if (totpDone) {
        methodsUsed.push('Authenticator 2FA');
      }

      await finishVerification(methodsUsed);
    } catch (err) {
      await registerFailure(err.message || 'OTP / 2FA verification failed');
      setError(err.message || 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  if (phase === 'checking') {
    return (
      <div style={{ height: '100dvh', width: '100%', overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', background: 'var(--bg-main)', padding: '1rem', boxSizing: 'border-box' }}>
        <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.85rem' }}>
          <div style={{ width: 36, height: 36, border: '3px solid var(--glass-border)', borderTop: '3px solid #10b981', borderRadius: '50%', animation: 'spin 0.8s linear infinite', margin: '0 auto 1rem' }} />
          Checking device trust &amp; security...
        </div>
      </div>
    );
  }

  if (phase === 'denied') {
    return (
      <div style={{ height: '100dvh', width: '100%', overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', background: 'var(--bg-main)', padding: 'calc(1rem + env(safe-area-inset-top)) 1rem calc(1.5rem + env(safe-area-inset-bottom))', boxSizing: 'border-box' }}>
        <div style={{ width: '100%', maxWidth: 420, margin: 'auto', background: 'var(--bg-card)', border: '1px solid rgba(239,68,68,0.45)', borderRadius: '1.25rem', overflow: 'hidden', boxShadow: '0 24px 64px rgba(0,0,0,0.45)' }}>
          <div style={{ background: 'linear-gradient(135deg,#450a0a 0%,#7f1d1d 100%)', padding: '1.75rem', textAlign: 'center' }}>
            <div style={{ width: 56, height: 56, borderRadius: '50%', background: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
              <Ban size={28} color="#fff" />
            </div>
            <h2 style={{ margin: 0, color: '#fef2f2', fontSize: '1.2rem', fontWeight: 800 }}>Unauthorized Account</h2>
            <p style={{ color: '#fecaca', fontSize: '0.8rem', marginTop: 8, lineHeight: 1.45 }}>
              {error || `${userEmail} is not authorized to access this CRM.`}
            </p>
          </div>
          <div style={{ padding: '1.25rem', textAlign: 'center' }}>
            <button type="button" className="btn btn-danger" onClick={onSignOut} style={{ width: '100%', justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 6 }}>
              <LogOut size={15} /> Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Quick Biometric / PIN Unlock Screen (Trusted Device) ──
  if (phase === 'unlock') {
    return (
      <div style={{ height: '100dvh', width: '100%', overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', background: 'var(--bg-main)', padding: 'calc(1rem + env(safe-area-inset-top)) 1rem calc(1.5rem + env(safe-area-inset-bottom))', boxSizing: 'border-box' }}>
        <div style={{ width: '100%', maxWidth: 420, margin: 'auto', background: 'var(--bg-card)', border: '1px solid var(--glass-border)', borderRadius: '1.25rem', overflow: 'hidden', boxShadow: '0 24px 64px rgba(0,0,0,0.45)' }}>
          <div style={{ background: 'linear-gradient(135deg,#0f172a 0%,#064e3b 100%)', padding: '1.75rem 1.5rem 1.35rem', textAlign: 'center', borderBottom: '1px solid rgba(16,185,129,0.25)' }}>
            <div style={{ width: 58, height: 58, borderRadius: '50%', background: 'linear-gradient(135deg,#10b981,#059669)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem', boxShadow: '0 0 28px rgba(16,185,129,0.4)' }}>
              {bioAvailable ? <Fingerprint size={30} color="#fff" /> : <Key size={26} color="#fff" />}
            </div>
            <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#f8fafc' }}>
              CRM Locked
            </h2>
            <p style={{ color: '#cbd5e1', fontSize: '0.78rem', marginTop: 6, lineHeight: 1.4 }}>
              Signed in as <strong>{userEmail || 'Admin'}</strong>
              <br />
              <span style={{ color: '#94a3b8', fontSize: '0.72rem' }}>
                {lockReason === 'idle' ? 'Locked after inactivity' : 'Quick unlock required on open'}
              </span>
            </p>
          </div>

          <div style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {bioAvailable && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleBiometricUnlock()}
                disabled={bioPrompting}
                style={{
                  padding: '0.9rem 1rem',
                  fontWeight: 700,
                  fontSize: '0.95rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.6rem',
                  background: 'linear-gradient(135deg,#10b981,#059669)',
                  border: 'none',
                }}
              >
                <Fingerprint size={20} />
                {bioPrompting ? 'Waiting for Biometric...' : 'Unlock with Fingerprint / Face ID'}
              </button>
            )}

            {hasQuickPin && (
              <form onSubmit={handlePinUnlockSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', textAlign: 'center' }}>
                  {bioAvailable ? 'Or enter your Quick App PIN:' : 'Enter your Quick App PIN:'}
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={pinInput}
                    onChange={e => { setPinInput(e.target.value.replace(/\D/g, '').slice(0, 8)); setError(''); }}
                    placeholder="••••"
                    autoFocus={!bioAvailable}
                    style={{ flex: 1, fontFamily: 'monospace', fontSize: '1.15rem', letterSpacing: '0.35em', textAlign: 'center', fontWeight: 700 }}
                  />
                  <button
                    type="submit"
                    className="btn btn-secondary"
                    disabled={verifying || pinInput.length < 4}
                    style={{ fontWeight: 700, padding: '0 1.1rem' }}
                  >
                    {verifying ? '...' : 'Unlock'}
                  </button>
                </div>
              </form>
            )}

            {error && (
              <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '0.5rem', padding: '0.6rem 0.85rem', fontSize: '0.8rem', color: '#f87171', textAlign: 'center' }}>
                {error}
              </div>
            )}

            <button
              type="button"
              className="btn btn-secondary"
              onClick={onSignOut}
              style={{ padding: '0.55rem', fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, color: '#f87171' }}
            >
              <LogOut size={13} /> Sign Out &amp; Use Password
            </button>
          </div>
        </div>
      </div>
    );
  }

  const renderEmailDispatchGuard = (reasonLabel) => {
    const requireConfirm = Boolean(isNewDevice || reasonLabel === 'recovery');
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', marginBottom: '0.65rem' }}>
        {requireConfirm && (
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 4 }}>
              Registered Security Email
            </label>
            <input
              type="email"
              value={emailConfirmInput}
              onChange={e => { setEmailConfirmInput(e.target.value); setError(''); }}
              placeholder="Enter registered security email"
              autoComplete="off"
              style={{ width: '100%', fontSize: '0.84rem', boxSizing: 'border-box' }}
            />
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#93c5fd', background: 'rgba(15,23,42,0.55)', padding: '0.45rem 0.65rem', borderRadius: '0.4rem', border: '1px solid var(--glass-border)' }}>
            Verify: {humanChallenge.a} + {humanChallenge.b} = ?
          </div>
          <input
            type="text"
            inputMode="numeric"
            maxLength={3}
            value={humanAnswer}
            onChange={e => { setHumanAnswer(e.target.value.replace(/\D/g, '').slice(0, 3)); setError(''); }}
            placeholder="Answer"
            style={{ width: 80, textAlign: 'center', fontFamily: 'monospace', fontWeight: 700, fontSize: '0.85rem' }}
          />
          <button
            type="button"
            className="btn btn-secondary"
            disabled={sendingOtp || otpCooldown > 0 || phase === 'locked'}
            onClick={() => requestEmailOtp(mfaConfig, appMeta, isNewDevice, reasonLabel)}
            style={{ fontSize: '0.75rem', marginLeft: 'auto', whiteSpace: 'nowrap' }}
          >
            <RefreshCw size={12} className={sendingOtp ? 'spin' : ''} />
            {sendingOtp
              ? ' Sending...'
              : otpCooldown > 0
                ? ` Wait ${otpCooldown}s`
                : otpSentTo
                  ? ' Resend Code'
                  : ' Send Code'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div style={{ height: '100dvh', width: '100%', overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', background: 'var(--bg-main)', padding: 'calc(1rem + env(safe-area-inset-top)) 1rem calc(1.5rem + env(safe-area-inset-bottom))', boxSizing: 'border-box' }}>
      <div style={{ width: '100%', maxWidth: 450, margin: 'auto', background: 'var(--bg-card)', border: '1px solid var(--glass-border)', borderRadius: '1.25rem', overflow: 'hidden', boxShadow: '0 24px 64px rgba(0,0,0,0.45)' }}>

        <div style={{ background: 'linear-gradient(135deg,#0f172a 0%,#1e293b 100%)', padding: '1.75rem 1.75rem 1.35rem', textAlign: 'center', borderBottom: '1px solid rgba(16,185,129,0.2)' }}>
          <div style={{ width: 54, height: 54, borderRadius: '50%', background: isNewDevice ? 'linear-gradient(135deg,#f59e0b,#ef4444)' : 'linear-gradient(135deg,#10b981,#059669)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem', boxShadow: '0 0 24px rgba(16,185,129,0.3)' }}>
            {isNewDevice ? <ShieldAlert size={26} color="#fff" /> : <ShieldCheck size={26} color="#fff" />}
          </div>
          <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#f8fafc' }}>
            {isNewDevice ? 'New Device Verification' : 'Two-Factor Authentication'}
          </h2>
          <p style={{ color: '#94a3b8', fontSize: '0.78rem', marginTop: 6, lineHeight: 1.4 }}>
            {isNewDevice
              ? `Unrecognized device: ${device.label}`
              : 'Verify your identity to access CRM'}
          </p>
        </div>

        <form onSubmit={handleVerifySubmit} style={{ padding: '1.5rem 1.75rem 1.75rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Passkey / Fingerprint Login Option (works on new devices if saved passkey matches) */}
          {passkeyAvailable && (
            <div style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: '0.75rem', padding: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#34d399', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Fingerprint size={15} /> Passkey / Fingerprint
                </span>
                <span style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Instant Verify</span>
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', lineHeight: 1.4 }}>
                Use your saved passkey or fingerprint to verify this {isNewDevice ? 'new device' : 'login'} without OTP.
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={bioPrompting || verifying || phase === 'locked'}
                onClick={handlePasskeyChallengeUnlock}
                style={{ width: '100%', padding: '0.65rem', fontWeight: 700, fontSize: '0.84rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, borderColor: 'rgba(16,185,129,0.45)', color: '#34d399' }}
              >
                <Fingerprint size={16} />
                {bioPrompting ? 'Waiting for Passkey / Fingerprint...' : 'Login with Passkey / Fingerprint'}
              </button>
            </div>
          )}

          {/* Email OTP Section */}
          {needEmailOtp && !(needTotp && totpMode === 'recovery') && (
            <div style={{ background: 'rgba(59,130,246,0.06)', border: '1px solid rgba(59,130,246,0.25)', borderRadius: '0.75rem', padding: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#60a5fa', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Mail size={14} /> Email Verification
                </span>
                {emailOtpDone && <span style={{ fontSize: '0.7rem', color: '#10b981', fontWeight: 700 }}>✓ Verified</span>}
              </div>
              {!emailOtpDone && (
                <>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-dim)', marginBottom: '0.55rem', lineHeight: 1.45 }}>
                    {otpSentTo
                      ? 'A 6-digit verification code has been sent to your registered email.'
                      : 'Confirm your security email to receive a 6-digit verification code.'}
                  </div>
                  {(!otpSentTo || otpCooldown === 0) && renderEmailDispatchGuard('login')}
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otpInput}
                    onChange={e => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="6-digit Email OTP"
                    style={{ width: '100%', boxSizing: 'border-box', fontFamily: otpInput ? 'monospace' : 'inherit', fontSize: otpInput ? '1.05rem' : '0.88rem', letterSpacing: otpInput ? '0.25em' : 'normal', textAlign: 'center', fontWeight: otpInput ? 700 : 500 }}
                  />
                </>
              )}
            </div>
          )}

          {/* TOTP Authenticator Section */}
          {needTotp && (
            <div style={{ background: totpMode === 'recovery' ? 'rgba(245,158,11,0.06)' : 'rgba(16,185,129,0.06)', border: `1px solid ${totpMode === 'recovery' ? 'rgba(245,158,11,0.3)' : 'rgba(16,185,129,0.25)'}`, borderRadius: '0.75rem', padding: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem', gap: '0.4rem', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: totpMode === 'recovery' ? '#fbbf24' : '#34d399', display: 'flex', alignItems: 'center', gap: 6 }}>
                  {totpMode === 'backup' ? <KeyRound size={14} /> : totpMode === 'recovery' ? <Mail size={14} /> : <Smartphone size={14} />}
                  {totpMode === 'backup'
                    ? 'Backup Recovery Code'
                    : totpMode === 'recovery'
                      ? 'Account Recovery'
                      : 'Authenticator App (2FA)'}
                </span>
                <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                  {totpMode !== 'totp' && (
                    <button
                      type="button"
                      onClick={() => { setTotpMode('totp'); setTotpInput(''); setError(''); }}
                      style={{ background: 'none', border: 'none', color: '#38bdf8', fontSize: '0.72rem', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}
                    >
                      Use app code
                    </button>
                  )}
                  {totpMode !== 'backup' && (
                    <button
                      type="button"
                      onClick={() => { setTotpMode('backup'); setTotpInput(''); setError(''); }}
                      style={{ background: 'none', border: 'none', color: '#38bdf8', fontSize: '0.72rem', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}
                    >
                      Use backup code
                    </button>
                  )}
                  {totpMode !== 'recovery' && (
                    <button
                      type="button"
                      onClick={() => { setTotpMode('recovery'); setError(''); }}
                      style={{ background: 'none', border: 'none', color: '#fbbf24', fontSize: '0.72rem', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}
                    >
                      Lost Authenticator?
                    </button>
                  )}
                </div>
              </div>

              {totpMode === 'recovery' ? (
                appMeta?.gsUrl ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-dim)', lineHeight: 1.45 }}>
                      {otpSentTo
                        ? 'A 6-digit recovery code has been sent to your registered email.'
                        : 'Verify your registered email to receive a 6-digit recovery code.'}
                    </div>
                    {(!otpSentTo || otpCooldown === 0) && renderEmailDispatchGuard('recovery')}
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={recoveryOtpInput}
                      onChange={e => setRecoveryOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="6-digit Recovery OTP"
                      style={{ width: '100%', boxSizing: 'border-box', fontFamily: recoveryOtpInput ? 'monospace' : 'inherit', fontSize: recoveryOtpInput ? '1.05rem' : '0.88rem', letterSpacing: recoveryOtpInput ? '0.25em' : 'normal', textAlign: 'center', fontWeight: recoveryOtpInput ? 700 : 500 }}
                    />
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.74rem', color: '#fcd34d', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={disableLostTotp}
                        onChange={e => setDisableLostTotp(e.target.checked)}
                        style={{ width: 14, height: 14, accentColor: '#f59e0b' }}
                      />
                      <span>Reset lost Authenticator app after verification</span>
                    </label>
                  </div>
                ) : (
                  <div style={{ fontSize: '0.74rem', color: '#fca5a5', lineHeight: 1.5 }}>
                    Email recovery is unavailable because Google Apps Script is not configured.
                  </div>
                )
              ) : (
                <input
                  type="text"
                  inputMode={totpMode === 'backup' ? 'text' : 'numeric'}
                  maxLength={totpMode === 'backup' ? 9 : 6}
                  value={totpInput}
                  onChange={e => setTotpInput(totpMode === 'backup' ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder={totpMode === 'backup' ? 'XXXX-XXXX' : '6-digit Authenticator Code'}
                  style={{ width: '100%', boxSizing: 'border-box', fontFamily: totpInput ? 'monospace' : 'inherit', fontSize: totpInput ? '1.05rem' : '0.88rem', letterSpacing: totpInput ? '0.2em' : 'normal', textAlign: 'center', fontWeight: totpInput ? 700 : 500 }}
                  autoFocus={!needEmailOtp}
                />
              )}
            </div>
          )}

          {/* Trust Device option */}
          {!mfaConfig?.requireOtpEveryLogin && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontSize: '0.78rem', color: 'var(--text-dim)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={trustDevice}
                onChange={e => setTrustDevice(e.target.checked)}
                style={{ width: 15, height: 15, accentColor: 'var(--primary)' }}
              />
              <span>Trust this device for 30 days (skip 2FA / Email OTP on this device)</span>
            </label>
          )}

          {error && (
            <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '0.5rem', padding: '0.6rem 0.85rem', fontSize: '0.8rem', color: '#f87171' }}>
              {error}
            </div>
          )}

          {phase === 'locked' && (
            <div style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: '0.5rem', padding: '0.6rem 0.85rem', fontSize: '0.8rem', color: '#fbbf24', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Lock size={14} /> Too many failed attempts. Try again in {lockSecs}s.
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={verifying || phase === 'locked'}
            style={{ padding: '0.75rem', fontWeight: 700, fontSize: '0.9rem' }}
          >
            {verifying ? 'Verifying...' : 'Verify & Unlock CRM'}
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={onSignOut}
            style={{ padding: '0.55rem', fontSize: '0.78rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, color: '#f87171' }}
          >
            <LogOut size={13} /> Cancel &amp; Sign Out
          </button>
        </form>
      </div>
    </div>
  );
}
