import { useState, useEffect, useCallback, useRef } from 'react';
import {
  ShieldAlert, ShieldCheck, Smartphone, Mail, KeyRound,
  RefreshCw, LogOut, Lock, Fingerprint, Key
} from 'lucide-react';
import {
  fsGetMfaConfig, fsSaveMfaConfig, fsGetAppMetaForAuth, isDeviceTrusted,
  trustDeviceInMfa, touchTrustedDevice, fsRecordSecurityEvent,
  verifyAndConsumeBackupCode, gsRequestLoginOtp, gsVerifyLoginOtp, gsSendSecurityAlert,
  hasValidMfaTabSession, saveMfaTabSession,
  hasValidMfaTrustedPass, saveMfaTrustedPass,
  isBiometricEnrolledForDevice, syncLocalSecurityPrefs,
} from '../services/mfaService';
import { getOrCreateDeviceIdentity, verifyTotpCode } from '../utils/totp';
import {
  isBiometricSupported, getLocalBiometricCred,
  verifyBiometricCredential, verifyQuickPin,
} from '../utils/biometric';

export default function TwoFactorGate({ authUser, lockReason = 'boot', onVerified, onSignOut }) {
  const [phase, setPhase] = useState('checking'); // checking | unlock | challenge | locked
  const [mfaConfig, setMfaConfig] = useState(null);
  const [appMeta, setAppMeta] = useState(null);
  const [device] = useState(() => getOrCreateDeviceIdentity());
  const [isNewDevice, setIsNewDevice] = useState(false);

  // Biometric / Quick PIN unlock state
  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioPrompting, setBioPrompting] = useState(false);
  const [hasQuickPin, setHasQuickPin] = useState(false);
  const [pinInput, setPinInput] = useState('');

  // Full 2FA / Email OTP challenge state
  const [needEmailOtp, setNeedEmailOtp] = useState(false);
  const [needTotp, setNeedTotp] = useState(false);
  const [emailOtpDone, setEmailOtpDone] = useState(false);
  const [totpDone, setTotpDone] = useState(false);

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
  const [failCount, setFailCount] = useState(0);
  const [lockSecs, setLockSecs] = useState(0);
  const otpAutoRequestedRef = useRef(false);
  const bioAutoTriggeredRef = useRef(false);

  const uid = authUser?.uid || authUser?.username || 'local';
  const userEmail = authUser?.email || '';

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

  const sendEmailOtp = useCallback(async (cfg, meta, newDev) => {
    if (!meta?.gsUrl) {
      setError('Google Apps Script URL not found for Email OTP.');
      return;
    }
    setSendingOtp(true);
    setError('');
    try {
      const res = await gsRequestLoginOtp(meta.gsUrl, meta.gsApiSecret || '', {
        alertEmail: cfg.securityAlertEmail || userEmail,
        deviceId: device.deviceId,
        deviceLabel: device.label,
        reason: newDev ? 'New Device Sign-In Verification' : 'Email 2FA Login Verification',
      });
      setOtpSentTo(res.sentTo || 'your email');
      setOtpCooldown(45);
    } catch (err) {
      setError(err.message || 'Failed to send Email OTP.');
    } finally {
      setSendingOtp(false);
    }
  }, [device.deviceId, device.label, userEmail]);

  const completeQuickUnlock = useCallback(async (cfg, methodLabel) => {
    if (cfg) {
      await touchTrustedDevice(cfg, device).catch(() => {});
      await fsRecordSecurityEvent(cfg, {
        type: 'QUICK_UNLOCK',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: `${methodLabel} (${userEmail})`,
      });
    }
    saveMfaTabSession(uid, device.deviceId);
    saveMfaTrustedPass(uid, device.deviceId);
    onVerified();
  }, [device, uid, userEmail, onVerified]);

  const handleBiometricUnlock = useCallback(async (cfgOverride = null) => {
    const activeCfg = cfgOverride || mfaConfig;
    if (bioPrompting || phase === 'locked') return;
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

      if (lockReason === 'boot' && hasValidMfaTabSession(uid, device.deviceId)) {
        onVerified();
        return;
      }

      try {
        const [cfg, meta] = await Promise.all([fsGetMfaConfig(), fsGetAppMetaForAuth()]);
        if (cancelled) return;

        syncLocalSecurityPrefs(cfg, uid, device.deviceId);

        const trusted = isDeviceTrusted(cfg, device.deviceId);
        const hasTrustedPass = hasValidMfaTrustedPass(uid, device.deviceId);
        const newDev = !trusted;

        const bioEnrolledHere = Boolean(
          getLocalBiometricCred(uid, device.deviceId) &&
          isBiometricEnrolledForDevice(cfg, device.deviceId)
        );
        const bioSupportedNow = bioEnrolledHere ? await isBiometricSupported() : false;
        if (cancelled) return;

        const hasPin = Boolean(cfg.quickPinHash);
        const canQuickUnlock = bioSupportedNow || hasPin;

        const reqEmail = Boolean(cfg.emailOtpEnabled && meta?.gsUrl && (newDev || cfg.requireOtpEveryLogin));
        const reqTotp = Boolean(cfg.totpEnabled && cfg.totpSecret && (newDev || !hasTrustedPass || cfg.requireTotpEveryLogin));

        setMfaConfig(cfg);
        setAppMeta(meta);
        setIsNewDevice(newDev);
        setBioAvailable(bioSupportedNow);
        setHasQuickPin(hasPin);
        setNeedEmailOtp(reqEmail);
        setNeedTotp(reqTotp);
        setTrustDevice(!cfg.requireOtpEveryLogin);

        // 1. Untrusted/new device OR explicit per-login 2FA/OTP policy -> full verification challenge
        if (reqEmail || reqTotp) {
          setPhase('challenge');
          if (reqEmail && !otpAutoRequestedRef.current) {
            otpAutoRequestedRef.current = true;
            sendEmailOtp(cfg, meta, newDev);
          }
          return;
        }

        // 2. Trusted device with Biometric / Quick PIN lock enabled -> fast 1-tap Fingerprint / PIN screen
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

        // 3. Trusted device without launch-lock (or brand-new device with 2FA off) -> auto-trust & enter
        if (newDev) {
          const hadPriorDevices = Array.isArray(cfg.trustedDevices) && cfg.trustedDevices.length > 0;
          await trustDeviceInMfa(cfg, device);
          await fsRecordSecurityEvent(cfg, {
            type: hadPriorDevices ? 'NEW_DEVICE_LOGIN' : 'DEVICE_REGISTERED',
            deviceId: device.deviceId,
            deviceLabel: device.label,
            detail: hadPriorDevices ? `New device signed in (${userEmail})` : `Initial device registered (${userEmail})`,
          });
          if (hadPriorDevices && meta?.gsUrl) {
            gsSendSecurityAlert(meta.gsUrl, meta.gsApiSecret || '', {
              alertEmail: cfg.securityAlertEmail || userEmail,
              deviceId: device.deviceId,
              deviceLabel: device.label,
              title: 'New Device Signed Into Your CRM',
              method: 'Password Only (Enable Biometric / 2FA / Email OTP in Settings)',
            }).catch(() => {});
          }
        } else {
          await touchTrustedDevice(cfg, device);
        }

        saveMfaTabSession(uid, device.deviceId);
        saveMfaTrustedPass(uid, device.deviceId);
        onVerified();
      } catch (err) {
        if (!cancelled) {
          setError('Security check failed: ' + (err.message || 'Please retry.'));
          setPhase('challenge');
        }
      }
    }

    evaluateSecurity();
    return () => { cancelled = true; };
  }, [authUser, uid, userEmail, device, lockReason, onVerified, sendEmailOtp, handleBiometricUnlock]);

  const registerFailure = async (reason) => {
    const nextFail = failCount + 1;
    setFailCount(nextFail);
    if (mfaConfig) {
      await fsRecordSecurityEvent(mfaConfig, {
        type: 'MFA_FAILED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: reason,
        status: 'FAILED',
      });
    }
    if (nextFail >= 5) {
      setLockSecs(60);
      setPhase('locked');
      if (appMeta?.gsUrl && mfaConfig) {
        gsSendSecurityAlert(appMeta.gsUrl, appMeta.gsApiSecret || '', {
          alertEmail: mfaConfig.securityAlertEmail || userEmail,
          deviceId: device.deviceId,
          deviceLabel: device.label,
          title: 'Multiple Failed 2FA Verification Attempts',
          method: 'Blocked for 60s',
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
    let latestCfg = mfaConfig;
    if (isNewDevice && trustDevice && !mfaConfig?.requireOtpEveryLogin) {
      const trustedDevices = await trustDeviceInMfa(mfaConfig, device);
      latestCfg = { ...mfaConfig, trustedDevices };
    } else if (!isNewDevice) {
      const trustedDevices = await touchTrustedDevice(mfaConfig, device);
      latestCfg = { ...mfaConfig, trustedDevices };
    }

    await fsRecordSecurityEvent(latestCfg, {
      type: isNewDevice ? 'NEW_DEVICE_VERIFIED' : 'LOGIN_VERIFIED',
      deviceId: device.deviceId,
      deviceLabel: device.label,
      detail: `${methodsUsed.join(' + ')} (${userEmail})`,
    });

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

  const handleVerifySubmit = async (e) => {
    e.preventDefault();
    if (phase === 'locked') return;
    setError('');
    setVerifying(true);

    try {
      const methodsUsed = [];

      // Step 1: Verify Email OTP if required and not yet completed (skip separate check when recovery panel handles OTP)
      const isRecoveryMode = needTotp && !totpDone && totpMode === 'recovery';
      if (needEmailOtp && !emailOtpDone && !isRecoveryMode) {
        if (!/^\d{6}$/.test(otpInput.trim())) {
          setError('Enter the 6-digit Email OTP code.');
          setVerifying(false);
          return;
        }
        await gsVerifyLoginOtp(appMeta.gsUrl, appMeta.gsApiSecret || '', {
          alertEmail: mfaConfig.securityAlertEmail || userEmail,
          otp: otpInput.trim(),
          deviceId: device.deviceId,
          deviceLabel: device.label,
        });
        setEmailOtpDone(true);
        methodsUsed.push('Email OTP');
      } else if (emailOtpDone) {
        methodsUsed.push('Email OTP');
      }

      // Step 2: Verify TOTP / Backup Code / Email Recovery if required and not yet completed
      if (needTotp && !totpDone) {
        if (totpMode === 'recovery') {
          if (!appMeta?.gsUrl) {
            setError('Email OTP Recovery requires a configured Google Apps Script URL. Recover via Firebase Console → Firestore → /security/mfa.');
            setVerifying(false);
            return;
          }
          const recOtp = (recoveryOtpInput || otpInput).trim();
          if (!/^\d{6}$/.test(recOtp)) {
            setError('Enter the 6-digit Email Recovery OTP sent to your email.');
            setVerifying(false);
            return;
          }
          await gsVerifyLoginOtp(appMeta.gsUrl, appMeta.gsApiSecret || '', {
            alertEmail: mfaConfig.securityAlertEmail || userEmail,
            otp: recOtp,
            deviceId: device.deviceId,
            deviceLabel: device.label,
          });
          setEmailOtpDone(true);

          if (disableLostTotp) {
            await fsSaveMfaConfig({
              totpEnabled: false,
              totpSecret: '',
              requireTotpEveryLogin: false,
              backupCodeHashes: [],
            });
            setMfaConfig(prev => ({
              ...prev,
              totpEnabled: false,
              totpSecret: '',
              requireTotpEveryLogin: false,
              backupCodeHashes: [],
            }));
          }

          gsSendSecurityAlert(appMeta.gsUrl, appMeta.gsApiSecret || '', {
            alertEmail: mfaConfig.securityAlertEmail || userEmail,
            deviceId: device.deviceId,
            deviceLabel: device.label,
            title: disableLostTotp ? '2FA Authenticator Disabled via Email Recovery' : '2FA Recovered via Email OTP',
            method: disableLostTotp ? 'Email OTP Recovery (TOTP Reset)' : 'Email OTP Recovery',
          }).catch(() => {});

          setTotpDone(true);
          methodsUsed.push(disableLostTotp ? 'Email OTP Recovery (2FA Reset)' : 'Email OTP Recovery');
        } else if (totpMode === 'backup') {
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
          const ok = await verifyTotpCode(mfaConfig.totpSecret, totpInput);
          if (!ok) {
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
      await registerFailure(err.message || 'OTP verification failed');
      setError(err.message || 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  if (phase === 'checking') {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)' }}>
        <div style={{ textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.85rem' }}>
          <div style={{ width: 36, height: 36, border: '3px solid var(--glass-border)', borderTop: '3px solid #10b981', borderRadius: '50%', animation: 'spin 0.8s linear infinite', margin: '0 auto 1rem' }} />
          Checking device trust &amp; security...
        </div>
      </div>
    );
  }

  // ── Quick Biometric / PIN Unlock Screen (Trusted Device) ──
  if (phase === 'unlock') {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)', padding: '1rem' }}>
        <div style={{ width: '100%', maxWidth: 420, background: 'var(--bg-card)', border: '1px solid var(--glass-border)', borderRadius: '1.25rem', overflow: 'hidden', boxShadow: '0 24px 64px rgba(0,0,0,0.45)' }}>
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

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)', padding: '1rem' }}>
      <div style={{ width: '100%', maxWidth: 440, background: 'var(--bg-card)', border: '1px solid var(--glass-border)', borderRadius: '1.25rem', overflow: 'hidden', boxShadow: '0 24px 64px rgba(0,0,0,0.45)' }}>

        <div style={{ background: 'linear-gradient(135deg,#0f172a 0%,#1e293b 100%)', padding: '1.75rem 1.75rem 1.35rem', textAlign: 'center', borderBottom: '1px solid rgba(16,185,129,0.2)' }}>
          <div style={{ width: 54, height: 54, borderRadius: '50%', background: isNewDevice ? 'linear-gradient(135deg,#f59e0b,#ef4444)' : 'linear-gradient(135deg,#10b981,#059669)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem', boxShadow: '0 0 24px rgba(16,185,129,0.3)' }}>
            {isNewDevice ? <ShieldAlert size={26} color="#fff" /> : <ShieldCheck size={26} color="#fff" />}
          </div>
          <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#f8fafc' }}>
            {isNewDevice ? 'New Device Verification' : 'Two-Factor Authentication'}
          </h2>
          <p style={{ color: '#94a3b8', fontSize: '0.78rem', marginTop: 6, lineHeight: 1.4 }}>
            {isNewDevice
              ? `Unrecognized device detected: ${device.label}`
              : 'Confirm your identity to unlock CRM data'}
          </p>
        </div>

        <form onSubmit={handleVerifySubmit} style={{ padding: '1.5rem 1.75rem 1.75rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Email OTP Section */}
          {needEmailOtp && !(needTotp && totpMode === 'recovery') && (
            <div style={{ background: 'rgba(59,130,246,0.06)', border: '1px solid rgba(59,130,246,0.25)', borderRadius: '0.75rem', padding: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#60a5fa', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Mail size={14} /> Email OTP Verification
                </span>
                {emailOtpDone && <span style={{ fontSize: '0.7rem', color: '#10b981', fontWeight: 700 }}>✓ Verified</span>}
              </div>
              {!emailOtpDone && (
                <>
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginBottom: '0.5rem' }}>
                    {sendingOtp
                      ? 'Sending 6-digit security code...'
                      : otpSentTo
                        ? `Code sent to ${otpSentTo}`
                        : 'Request a 6-digit code to verify this device.'}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={otpInput}
                      onChange={e => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="6-digit Email OTP"
                      style={{ flex: 1, fontFamily: 'monospace', fontSize: '1.05rem', letterSpacing: '0.25em', textAlign: 'center', fontWeight: 700 }}
                      autoFocus
                    />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={sendingOtp || otpCooldown > 0}
                      onClick={() => sendEmailOtp(mfaConfig, appMeta, isNewDevice)}
                      style={{ fontSize: '0.74rem', whiteSpace: 'nowrap' }}
                    >
                      <RefreshCw size={12} className={sendingOtp ? 'spin' : ''} />
                      {otpCooldown > 0 ? ` ${otpCooldown}s` : ' Resend'}
                    </button>
                  </div>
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
                      ? 'Lost Authenticator Recovery'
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
                      onClick={() => {
                        setTotpMode('recovery');
                        setError('');
                        if (appMeta?.gsUrl && !otpSentTo && !sendingOtp && otpCooldown === 0) {
                          sendEmailOtp(mfaConfig, appMeta, true);
                        }
                      }}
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
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', lineHeight: 1.45 }}>
                      {sendingOtp
                        ? 'Sending 6-digit recovery code to your verified email...'
                        : otpSentTo
                          ? <>Recovery code sent to <strong>{otpSentTo}</strong>. Enter it below to unlock CRM.</>
                          : 'Send a 6-digit recovery OTP to your verified security email to regain access.'}
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={recoveryOtpInput}
                        onChange={e => setRecoveryOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="6-digit Email OTP"
                        style={{ flex: 1, fontFamily: 'monospace', fontSize: '1.05rem', letterSpacing: '0.25em', textAlign: 'center', fontWeight: 700 }}
                        autoFocus
                      />
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={sendingOtp || otpCooldown > 0}
                        onClick={() => sendEmailOtp(mfaConfig, appMeta, true)}
                        style={{ fontSize: '0.74rem', whiteSpace: 'nowrap' }}
                      >
                        <RefreshCw size={12} className={sendingOtp ? 'spin' : ''} />
                        {otpCooldown > 0 ? ` ${otpCooldown}s` : (otpSentTo ? ' Resend' : ' Send OTP')}
                      </button>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.74rem', color: '#fcd34d', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={disableLostTotp}
                        onChange={e => setDisableLostTotp(e.target.checked)}
                        style={{ width: 14, height: 14, accentColor: '#f59e0b' }}
                      />
                      <span>Disable lost Authenticator 2FA so I can re-pair a new phone in Settings</span>
                    </label>
                  </div>
                ) : (
                  <div style={{ fontSize: '0.74rem', color: '#fca5a5', lineHeight: 1.5 }}>
                    Google Apps Script URL is not configured, so Email Recovery OTP cannot be sent automatically.
                    <br />
                    To recover manually: open <strong>Firebase Console → Firestore Database → security → mfa</strong> and set <code>totpEnabled: false</code>.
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
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: '1.05rem', letterSpacing: '0.2em', textAlign: 'center', fontWeight: 700 }}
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
              <span>Trust this device for 30 days (keep signed in across app restarts)</span>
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
