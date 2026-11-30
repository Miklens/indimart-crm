import { useState, useEffect, useCallback, useRef } from 'react';
import { ShieldAlert, ShieldCheck, Smartphone, Mail, KeyRound, RefreshCw, LogOut, Lock } from 'lucide-react';
import {
  fsGetMfaConfig, fsGetAppMetaForAuth, isDeviceTrusted,
  trustDeviceInMfa, touchTrustedDevice, fsRecordSecurityEvent,
  verifyAndConsumeBackupCode, gsRequestLoginOtp, gsVerifyLoginOtp, gsSendSecurityAlert,
  hasValidMfaTabSession, saveMfaTabSession,
} from '../services/mfaService';
import { getOrCreateDeviceIdentity, verifyTotpCode } from '../utils/totp';

export default function TwoFactorGate({ authUser, onVerified, onSignOut }) {
  const [phase, setPhase] = useState('checking'); // checking | challenge | locked
  const [mfaConfig, setMfaConfig] = useState(null);
  const [appMeta, setAppMeta] = useState(null);
  const [device] = useState(() => getOrCreateDeviceIdentity());
  const [isNewDevice, setIsNewDevice] = useState(false);

  const [needEmailOtp, setNeedEmailOtp] = useState(false);
  const [needTotp, setNeedTotp] = useState(false);
  const [emailOtpDone, setEmailOtpDone] = useState(false);
  const [totpDone, setTotpDone] = useState(false);

  const [otpInput, setOtpInput] = useState('');
  const [otpSentTo, setOtpSentTo] = useState('');
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [sendingOtp, setSendingOtp] = useState(false);

  const [totpInput, setTotpInput] = useState('');
  const [useBackupMode, setUseBackupMode] = useState(false);
  const [trustDevice, setTrustDevice] = useState(true);

  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [failCount, setFailCount] = useState(0);
  const [lockSecs, setLockSecs] = useState(0);
  const otpAutoRequestedRef = useRef(false);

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
          setPhase('challenge');
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [lockSecs]);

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

  useEffect(() => {
    let cancelled = false;

    async function evaluateSecurity() {
      // Local non-Firebase mode has no Firestore MFA store
      if (!authUser?.uid) {
        onVerified();
        return;
      }

      if (hasValidMfaTabSession(uid, device.deviceId)) {
        onVerified();
        return;
      }

      try {
        const [cfg, meta] = await Promise.all([fsGetMfaConfig(), fsGetAppMetaForAuth()]);
        if (cancelled) return;

        const trusted = isDeviceTrusted(cfg, device.deviceId);
        const newDev = !trusted;
        const reqEmail = Boolean(cfg.emailOtpEnabled && meta?.gsUrl && (newDev || cfg.requireOtpEveryLogin));
        const reqTotp = Boolean(cfg.totpEnabled && cfg.totpSecret);

        setMfaConfig(cfg);
        setAppMeta(meta);
        setIsNewDevice(newDev);
        setNeedEmailOtp(reqEmail);
        setNeedTotp(reqTotp);
        setTrustDevice(!cfg.requireOtpEveryLogin);

        if (!reqEmail && !reqTotp) {
          // Even before 2FA is enabled, log & alert if this is a brand-new device when other devices exist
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
                method: 'Password Only (Enable 2FA / Email OTP in Settings)',
              }).catch(() => {});
            }
          } else {
            await touchTrustedDevice(cfg, device);
          }
          saveMfaTabSession(uid, device.deviceId);
          onVerified();
          return;
        }

        setPhase('challenge');
        if (reqEmail && !otpAutoRequestedRef.current) {
          otpAutoRequestedRef.current = true;
          sendEmailOtp(cfg, meta, newDev);
        }
      } catch (err) {
        if (!cancelled) {
          setError('Security check failed: ' + (err.message || 'Please retry.'));
          setPhase('challenge');
        }
      }
    }

    evaluateSecurity();
    return () => { cancelled = true; };
  }, [authUser, uid, userEmail, device, onVerified, sendEmailOtp]);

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
    onVerified();
  };

  const handleVerifySubmit = async (e) => {
    e.preventDefault();
    if (phase === 'locked') return;
    setError('');
    setVerifying(true);

    try {
      const methodsUsed = [];

      // Step 1: Verify Email OTP if required and not yet completed
      if (needEmailOtp && !emailOtpDone) {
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

      // Step 2: Verify TOTP / Backup Code if required and not yet completed
      if (needTotp && !totpDone) {
        if (useBackupMode) {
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
          Checking device trust &amp; 2FA policy...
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
              : `Confirm your identity to unlock CRM data`}
          </p>
        </div>

        <form onSubmit={handleVerifySubmit} style={{ padding: '1.5rem 1.75rem 1.75rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Email OTP Section */}
          {needEmailOtp && (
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
            <div style={{ background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '0.75rem', padding: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#34d399', display: 'flex', alignItems: 'center', gap: 6 }}>
                  {useBackupMode ? <KeyRound size={14} /> : <Smartphone size={14} />}
                  {useBackupMode ? 'Backup Recovery Code' : 'Authenticator App (2FA)'}
                </span>
                <button
                  type="button"
                  onClick={() => { setUseBackupMode(b => !b); setTotpInput(''); setError(''); }}
                  style={{ background: 'none', border: 'none', color: '#38bdf8', fontSize: '0.72rem', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}
                >
                  {useBackupMode ? 'Use 6-digit app code' : 'Use backup code'}
                </button>
              </div>
              <input
                type="text"
                inputMode={useBackupMode ? 'text' : 'numeric'}
                maxLength={useBackupMode ? 9 : 6}
                value={totpInput}
                onChange={e => setTotpInput(useBackupMode ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder={useBackupMode ? 'XXXX-XXXX' : '6-digit Authenticator Code'}
                style={{ width: '100%', fontFamily: 'monospace', fontSize: '1.05rem', letterSpacing: '0.2em', textAlign: 'center', fontWeight: 700 }}
                autoFocus={!needEmailOtp}
              />
            </div>
          )}

          {/* Trust Device option */}
          {isNewDevice && !mfaConfig?.requireOtpEveryLogin && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontSize: '0.78rem', color: 'var(--text-dim)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={trustDevice}
                onChange={e => setTrustDevice(e.target.checked)}
                style={{ width: 15, height: 15, accentColor: 'var(--primary)' }}
              />
              <span>Trust this device for 30 days (skip Email OTP on future logins here)</span>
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
