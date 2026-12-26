import { useState, useEffect } from 'react';
import {
  Shield, ShieldCheck, Smartphone, Mail, Laptop, Trash2,
  KeyRound, Copy, RefreshCw, CheckCircle, AlertTriangle, Lock, Fingerprint, Key, ShieldAlert
} from 'lucide-react';
import QRCode from 'qrcode';
import { appConfirm } from '../utils/dialogBus';
import { useApp } from '../context/AppContext';
import { getCurrentUser, sendUserEmailVerification } from '../firebase';
import {
  fsGetMfaConfig, fsSaveMfaConfig, revokeTrustedDevice, revokeAllTrustedDevices,
  fsRecordSecurityEvent, gsRequestLoginOtp, gsVerifyLoginOtp, trustDeviceInMfa,
  gsSaveServerTotp, gsSaveSecurityPolicy,
  registerBiometricDeviceInMfa, removeBiometricDeviceInMfa,
  isBiometricEnrolledForDevice, syncLocalSecurityPrefs,
} from '../services/mfaService';
import {
  generateTotpSecret, getOtpAuthUri, verifyTotpCode,
  generateBackupCodes, getOrCreateDeviceIdentity,
} from '../utils/totp';
import {
  isBiometricSupported, getLocalBiometricCred, removeLocalBiometricCred,
  registerBiometricCredential, hashQuickPin,
} from '../utils/biometric';

export default function SecuritySettings() {
  const { gsUrl, gsApiSecret, fbEnabled, showBanner } = useApp();
  const [mfa, setMfa] = useState(null);
  const [loading, setLoading] = useState(() => fbEnabled);
  const [sendingEmailVerify, setSendingEmailVerify] = useState(false);
  const [emailVerified, setEmailVerified] = useState(() => Boolean(getCurrentUser()?.emailVerified));
  const [device] = useState(() => getOrCreateDeviceIdentity());

  // TOTP Setup state
  const [setupSecret, setSetupSecret] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [backupCodes, setBackupCodes] = useState([]);
  const [disableCode, setDisableCode] = useState('');
  const [showDisablePrompt, setShowDisablePrompt] = useState(false);
  const [disableEmailOtpSent, setDisableEmailOtpSent] = useState(false);
  const [disableEmailOtp, setDisableEmailOtp] = useState('');
  const [disableOtpBusy, setDisableOtpBusy] = useState(false);

  // Email OTP state
  const [alertEmail, setAlertEmail] = useState('');
  const [testOtpSent, setTestOtpSent] = useState(false);
  const [testOtpCode, setTestOtpCode] = useState('');
  const [testingEmailOtp, setTestingEmailOtp] = useState(false);
  const [emailChangeVerifyOpen, setEmailChangeVerifyOpen] = useState(false);
  const [emailChangeProofCode, setEmailChangeProofCode] = useState('');
  const [emailChangeBusy, setEmailChangeBusy] = useState(false);

  // Owner email allowlist & server TOTP vault migration
  const [allowedEmailsInput, setAllowedEmailsInput] = useState('');
  const [savingAllowlist, setSavingAllowlist] = useState(false);
  const [migrateCode, setMigrateCode] = useState('');
  const [migratingTotp, setMigratingTotp] = useState(false);

  // Biometric & Quick PIN state
  const [bioSupported, setBioSupported] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [showPinForm, setShowPinForm] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);

  const user = getCurrentUser();
  const uid = user?.uid || '';
  const userEmail = user?.email || '';

  useEffect(() => {
    isBiometricSupported().then(setBioSupported).catch(() => setBioSupported(false));
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!fbEnabled) return;
    fsGetMfaConfig()
      .then(cfg => {
        if (cancelled) return;
        setMfa(cfg);
        setAlertEmail(cfg.securityAlertEmail || userEmail);
        const existingAllowed = Array.isArray(cfg.allowedAuthEmails) && cfg.allowedAuthEmails.length
          ? cfg.allowedAuthEmails
          : (userEmail ? [userEmail] : []);
        setAllowedEmailsInput(existingAllowed.join(', '));
        syncLocalSecurityPrefs(cfg, uid, device.deviceId);
      })
      .catch(err => showBanner('Failed to load security settings: ' + err.message, 'error'))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [fbEnabled, uid, userEmail, device.deviceId, showBanner]);

  const handleEnableBiometric = async () => {
    if (!uid) return;
    setBioBusy(true);
    try {
      const cred = await registerBiometricCredential({
        uid,
        email: userEmail,
        deviceId: device.deviceId,
        deviceLabel: device.label,
      });
      const updatedDevices = await registerBiometricDeviceInMfa(mfa, cred);
      const nextMfa = { ...mfa, biometricDevices: updatedDevices };
      const logs = await fsRecordSecurityEvent(nextMfa, {
        type: 'BIOMETRIC_ENABLED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: `Fingerprint / Face ID enrolled on ${device.label}`,
      });
      const finalMfa = { ...nextMfa, securityLogs: logs };
      setMfa(finalMfa);
      syncLocalSecurityPrefs(finalMfa, uid, device.deviceId);
      showBanner('👆 Fingerprint / Biometric Unlock enabled on this device!', 'success');
    } catch (err) {
      showBanner('❌ ' + (err.message || 'Biometric setup failed.'), 'error');
    } finally {
      setBioBusy(false);
    }
  };

  const handleDisableBiometric = async () => {
    setBioBusy(true);
    try {
      removeLocalBiometricCred(uid, device.deviceId);
      const updatedDevices = await removeBiometricDeviceInMfa(mfa, device.deviceId);
      const nextMfa = { ...mfa, biometricDevices: updatedDevices };
      const logs = await fsRecordSecurityEvent(nextMfa, {
        type: 'BIOMETRIC_DISABLED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: `Fingerprint / Face ID removed from ${device.label}`,
      });
      const finalMfa = { ...nextMfa, securityLogs: logs };
      setMfa(finalMfa);
      syncLocalSecurityPrefs(finalMfa, uid, device.deviceId);
      showBanner('Biometric unlock removed for this device.', 'info');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setBioBusy(false);
    }
  };

  const handleSaveQuickPin = async (e) => {
    e.preventDefault();
    if (!/^\d{4,8}$/.test(pinDraft)) {
      showBanner('❌ Quick PIN must be 4 to 8 digits.', 'error');
      return;
    }
    if (pinDraft !== pinConfirm) {
      showBanner('❌ PINs do not match.', 'error');
      return;
    }
    setPinBusy(true);
    try {
      const quickPinHash = await hashQuickPin(pinDraft);
      await fsSaveMfaConfig({ quickPinHash });
      const nextMfa = { ...mfa, quickPinHash };
      const logs = await fsRecordSecurityEvent(nextMfa, {
        type: 'QUICK_PIN_SET',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: 'Quick App PIN configured',
      });
      const finalMfa = { ...nextMfa, securityLogs: logs };
      setMfa(finalMfa);
      syncLocalSecurityPrefs(finalMfa, uid, device.deviceId);
      setPinDraft('');
      setPinConfirm('');
      setShowPinForm(false);
      showBanner('🔐 Quick App PIN saved!', 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setPinBusy(false);
    }
  };

  const handleRemoveQuickPin = async () => {
    setPinBusy(true);
    try {
      await fsSaveMfaConfig({ quickPinHash: '' });
      const nextMfa = { ...mfa, quickPinHash: '' };
      const logs = await fsRecordSecurityEvent(nextMfa, {
        type: 'QUICK_PIN_REMOVED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: 'Quick App PIN removed',
      });
      const finalMfa = { ...nextMfa, securityLogs: logs };
      setMfa(finalMfa);
      syncLocalSecurityPrefs(finalMfa, uid, device.deviceId);
      showBanner('Quick App PIN removed.', 'info');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setPinBusy(false);
    }
  };

  const handleUpdateLockPolicy = async (patch) => {
    try {
      await fsSaveMfaConfig(patch);
      const finalMfa = { ...mfa, ...patch };
      setMfa(finalMfa);
      syncLocalSecurityPrefs(finalMfa, uid, device.deviceId);
      showBanner('✅ Lock policy updated.', 'success');
    } catch (err) {
      showBanner('❌ Failed to update lock policy: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  const startTotpSetup = async () => {
    const secret = generateTotpSecret();
    const uri = getOtpAuthUri(secret, userEmail || 'admin', 'IndiaMART CRM');
    const dataUrl = await QRCode.toDataURL(uri, { width: 180, margin: 2 });
    setSetupSecret(secret);
    setQrDataUrl(dataUrl);
    setSetupCode('');
  };

  const confirmEnableTotp = async () => {
    const ok = await verifyTotpCode(setupSecret, setupCode);
    if (!ok) {
      showBanner('❌ Invalid 6-digit code from Authenticator app. Check your device clock.', 'error');
      return;
    }
    let storedOnServer = false;
    if (gsUrl) {
      try {
        await gsSaveServerTotp(gsUrl, gsApiSecret, {
          enabled: true,
          secret: setupSecret,
          code: setupCode,
          deviceId: device.deviceId,
        });
        storedOnServer = true;
      } catch (err) {
        showBanner('⚠️ Could not vault secret on Apps Script (' + err.message + '). Update google-apps-script.js first or using Firestore fallback.', 'info');
      }
    }
    const { plainCodes, hashedCodes } = await generateBackupCodes(8);
    const trustedDevices = await trustDeviceInMfa(mfa, device);
    const totpPatch = {
      totpEnabled: true,
      totpSecret: storedOnServer ? '' : setupSecret,
      totpServerStored: storedOnServer,
      requireTotpEveryLogin: false,
      backupCodeHashes: hashedCodes,
    };
    await fsSaveMfaConfig(totpPatch);
    const nextMfa = { ...mfa, ...totpPatch, trustedDevices };
    const logs = await fsRecordSecurityEvent(nextMfa, {
      type: '2FA_ENABLED',
      deviceId: device.deviceId,
      deviceLabel: device.label,
      detail: storedOnServer ? 'Authenticator App 2FA enabled (Apps Script Vault)' : 'Authenticator App 2FA enabled',
    });
    setMfa({ ...nextMfa, securityLogs: logs });
    setBackupCodes(plainCodes);
    setSetupSecret('');
    setQrDataUrl('');
    setSetupCode('');
    showBanner('🛡️ 2FA Authenticator enabled! Save your 8 backup codes safely.', 'success');
  };

  const handleMigrateTotpToServer = async () => {
    if (!gsUrl || !mfa?.totpSecret) return;
    setMigratingTotp(true);
    try {
      await gsSaveServerTotp(gsUrl, gsApiSecret, {
        enabled: true,
        secret: mfa.totpSecret,
        code: migrateCode,
        deviceId: device.deviceId,
      });
      await fsSaveMfaConfig({ totpSecret: '', totpServerStored: true });
      const logs = await fsRecordSecurityEvent(mfa, {
        type: '2FA_VAULT_MIGRATED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: 'Moved TOTP secret off Firestore into Apps Script Server Vault',
      });
      setMfa(prev => ({ ...prev, totpSecret: '', totpServerStored: true, securityLogs: logs }));
      setMigrateCode('');
      showBanner('🔒 TOTP secret moved off Firestore into encrypted Apps Script server storage!', 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setMigratingTotp(false);
    }
  };

  const handleDisableTotp = async () => {
    try {
      if (mfa?.totpServerStored && gsUrl) {
        await gsSaveServerTotp(gsUrl, gsApiSecret, {
          enabled: false,
          code: disableCode,
          deviceId: device.deviceId,
        });
      } else {
        const ok = await verifyTotpCode(mfa?.totpSecret, disableCode);
        if (!ok) {
          showBanner('❌ Enter a valid 6-digit Authenticator code to disable 2FA.', 'error');
          return;
        }
      }
      await fsSaveMfaConfig({ totpEnabled: false, totpSecret: '', totpServerStored: false, requireTotpEveryLogin: false, backupCodeHashes: [] });
      const logs = await fsRecordSecurityEvent(mfa, {
        type: '2FA_DISABLED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: 'Authenticator App 2FA disabled',
      });
      setMfa(prev => ({ ...prev, totpEnabled: false, totpSecret: '', totpServerStored: false, requireTotpEveryLogin: false, backupCodeHashes: [], securityLogs: logs }));
      setDisableCode('');
      setShowDisablePrompt(false);
      setDisableEmailOtpSent(false);
      setDisableEmailOtp('');
      setBackupCodes([]);
      showBanner('2FA Authenticator disabled.', 'info');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    }
  };

  const handleSendDisableEmailOtp = async () => {
    if (!gsUrl) {
      showBanner('❌ Configure your Google Apps Script URL & API Secret above first.', 'error');
      return;
    }
    setDisableOtpBusy(true);
    try {
      const targetEmail = (alertEmail || userEmail || '').trim();
      const res = await gsRequestLoginOtp(gsUrl, gsApiSecret, {
        alertEmail: targetEmail,
        deviceId: device.deviceId,
        deviceLabel: device.label,
        reason: '2FA Authenticator Reset (Lost Phone)',
      });
      setDisableEmailOtpSent(true);
      showBanner(`📧 Recovery OTP sent to ${res.sentTo || targetEmail}!`, 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setDisableOtpBusy(false);
    }
  };

  const handleDisableTotpViaEmailOtp = async () => {
    setDisableOtpBusy(true);
    try {
      const targetEmail = (alertEmail || userEmail || '').trim();
      if (mfa?.totpServerStored && gsUrl) {
        await gsSaveServerTotp(gsUrl, gsApiSecret, {
          enabled: false,
          emailOtp: disableEmailOtp.trim(),
          alertEmail: targetEmail,
          deviceId: device.deviceId,
        });
      } else {
        await gsVerifyLoginOtp(gsUrl, gsApiSecret, {
          alertEmail: targetEmail,
          otp: disableEmailOtp.trim(),
          deviceId: device.deviceId,
          deviceLabel: device.label,
        });
      }
      await fsSaveMfaConfig({ totpEnabled: false, totpSecret: '', totpServerStored: false, requireTotpEveryLogin: false, backupCodeHashes: [] });
      const logs = await fsRecordSecurityEvent(mfa, {
        type: '2FA_RESET_VIA_EMAIL',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: 'Lost Authenticator 2FA disabled via Email OTP',
      });
      setMfa(prev => ({ ...prev, totpEnabled: false, totpSecret: '', totpServerStored: false, requireTotpEveryLogin: false, backupCodeHashes: [], securityLogs: logs }));
      setDisableCode('');
      setDisableEmailOtp('');
      setDisableEmailOtpSent(false);
      setShowDisablePrompt(false);
      setBackupCodes([]);
      showBanner('✅ Old Authenticator removed! Tap "Enable 2FA" to pair your new phone.', 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setDisableOtpBusy(false);
    }
  };

  const handleRegenerateBackupCodes = async () => {
    const ok = await appConfirm({
      title: 'Regenerate Backup Codes',
      message: 'Generate 8 new backup codes? Your previous unused backup codes will stop working.',
      confirmLabel: 'Generate Codes',
      tone: 'danger',
    });
    if (!ok) return;
    const { plainCodes, hashedCodes } = await generateBackupCodes(8);
    await fsSaveMfaConfig({ backupCodeHashes: hashedCodes });
    setMfa(prev => ({ ...prev, backupCodeHashes: hashedCodes }));
    setBackupCodes(plainCodes);
    showBanner('✅ Generated 8 fresh backup recovery codes.', 'success');
  };

  const handleSendTestEmailOtp = async () => {
    if (!gsUrl) {
      showBanner('❌ Configure your Google Apps Script URL & API Secret above first.', 'error');
      return;
    }
    setTestingEmailOtp(true);
    try {
      const targetEmail = (alertEmail || userEmail || '').trim();
      const res = await gsRequestLoginOtp(gsUrl, gsApiSecret, {
        alertEmail: targetEmail,
        deviceId: device.deviceId,
        deviceLabel: device.label,
        reason: 'Email OTP Verification Test',
      });
      setTestOtpSent(true);
      showBanner(`📧 Test OTP sent to ${res.sentTo || targetEmail}!`, 'success');
    } catch (err) {
      showBanner('❌ Failed to send Email OTP: ' + err.message, 'error');
    } finally {
      setTestingEmailOtp(false);
    }
  };

  const handleVerifyTestEmailOtp = async () => {
    setTestingEmailOtp(true);
    try {
      const targetEmail = (alertEmail || userEmail || '').trim();
      await gsVerifyLoginOtp(gsUrl, gsApiSecret, {
        alertEmail: targetEmail,
        otp: testOtpCode,
        deviceId: device.deviceId,
        deviceLabel: device.label,
      });
      const trustedDevices = await trustDeviceInMfa(mfa, device);
      await fsSaveMfaConfig({ emailOtpEnabled: true, securityAlertEmail: targetEmail });
      const logs = await fsRecordSecurityEvent(mfa, {
        type: 'EMAIL_OTP_ENABLED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: `Email OTP & New Device Verification enabled (${targetEmail})`,
      });
      setMfa(prev => ({ ...prev, emailOtpEnabled: true, securityAlertEmail: targetEmail, trustedDevices, securityLogs: logs }));
      setTestOtpSent(false);
      setTestOtpCode('');
      showBanner('✅ Email OTP verified & New Device Protection ENABLED!', 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setTestingEmailOtp(false);
    }
  };

  const toggleEmailOtp = async (enable) => {
    if (enable) {
      if (!gsUrl) {
        showBanner('❌ Save your Google Apps Script URL & API Secret first.', 'error');
        return;
      }
      await handleSendTestEmailOtp();
      return;
    }
    try {
      await fsSaveMfaConfig({ emailOtpEnabled: false, requireOtpEveryLogin: false });
      const logs = await fsRecordSecurityEvent(mfa, {
        type: 'EMAIL_OTP_DISABLED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: 'Email OTP disabled',
      });
      setMfa(prev => ({ ...prev, emailOtpEnabled: false, requireOtpEveryLogin: false, securityLogs: logs }));
      showBanner('Email OTP disabled.', 'info');
    } catch (err) {
      showBanner('❌ Failed to disable Email OTP: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  const toggleRequireEveryLogin = async (val) => {
    try {
      await fsSaveMfaConfig({ requireOtpEveryLogin: val });
      setMfa(prev => ({ ...prev, requireOtpEveryLogin: val }));
      showBanner(val ? '🔒 Email OTP will be required on EVERY login.' : 'Email OTP set to new/unrecognized devices only.', 'success');
    } catch (err) {
      showBanner('❌ Failed to update Email OTP policy: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  const handleSaveAlertEmail = async () => {
    const clean = alertEmail.trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      showBanner('❌ Enter a valid email address.', 'error');
      return;
    }
    const isSelfOrUnchanged = clean === userEmail.toLowerCase() || clean === (mfa?.securityAlertEmail || '').toLowerCase();
    if (!isSelfOrUnchanged) {
      setEmailChangeVerifyOpen(true);
      if (gsUrl && !mfa?.totpEnabled) {
        try {
          const res = await gsRequestLoginOtp(gsUrl, gsApiSecret, {
            alertEmail: mfa?.securityAlertEmail || userEmail,
            deviceId: device.deviceId,
            deviceLabel: device.label,
            reason: 'Authorize Security Alert Email Change',
          });
          showBanner(`📧 Verification code sent to ${res.sentTo}. Enter it below to confirm the new security email.`, 'info');
        } catch (err) {
          showBanner('❌ ' + err.message, 'error');
        }
      }
      return;
    }

    setEmailChangeBusy(true);
    try {
      if (gsUrl) {
        await gsSaveSecurityPolicy(gsUrl, gsApiSecret, {
          securityAlertEmail: clean,
          deviceId: device.deviceId,
        });
      }
      await fsSaveMfaConfig({ securityAlertEmail: clean });
      setMfa(prev => ({ ...prev, securityAlertEmail: clean }));
      showBanner('✅ Security alert email saved & locked on server.', 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setEmailChangeBusy(false);
    }
  };

  const handleConfirmAlertEmailChange = async () => {
    const clean = alertEmail.trim().toLowerCase();
    if (!/^\d{6}$/.test(emailChangeProofCode.trim())) {
      showBanner('❌ Enter the 6-digit verification code.', 'error');
      return;
    }
    setEmailChangeBusy(true);
    try {
      if (gsUrl) {
        await gsSaveSecurityPolicy(gsUrl, gsApiSecret, {
          securityAlertEmail: clean,
          deviceId: device.deviceId,
          ...(mfa?.totpServerStored ? { totpCode: emailChangeProofCode.trim() } : { emailOtp: emailChangeProofCode.trim() }),
        });
      } else if (mfa?.totpEnabled && mfa?.totpSecret) {
        const ok = await verifyTotpCode(mfa.totpSecret, emailChangeProofCode.trim());
        if (!ok) throw new Error('Invalid 6-digit Authenticator code.');
      }
      await fsSaveMfaConfig({ securityAlertEmail: clean });
      const logs = await fsRecordSecurityEvent(mfa, {
        type: 'SECURITY_EMAIL_CHANGED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: `Security alert email updated to ${clean}`,
      });
      setMfa(prev => ({ ...prev, securityAlertEmail: clean, securityLogs: logs }));
      setEmailChangeVerifyOpen(false);
      setEmailChangeProofCode('');
      showBanner('✅ Security alert email verified & locked on server!', 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setEmailChangeBusy(false);
    }
  };

  const handleSaveAllowedEmails = async () => {
    const parsed = allowedEmailsInput
      .split(/[,;\s]+/)
      .map(s => s.trim().toLowerCase())
      .filter(s => s && s.includes('@'));
    if (userEmail && !parsed.includes(userEmail.toLowerCase())) {
      parsed.unshift(userEmail.toLowerCase());
    }
    const unique = [...new Set(parsed)];
    if (unique.length === 0) {
      showBanner('❌ At least one authorized owner email is required.', 'error');
      return;
    }
    setSavingAllowlist(true);
    try {
      if (gsUrl) {
        await gsSaveSecurityPolicy(gsUrl, gsApiSecret, {
          allowedAuthEmails: unique,
          deviceId: device.deviceId,
        });
      }
      await fsSaveMfaConfig({ allowedAuthEmails: unique });
      const logs = await fsRecordSecurityEvent(mfa, {
        type: 'OWNER_ALLOWLIST_UPDATED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: `Authorized owner email(s): ${unique.join(', ')}`,
      });
      setAllowedEmailsInput(unique.join(', '));
      setMfa(prev => ({ ...prev, allowedAuthEmails: unique, securityLogs: logs }));
      showBanner('🔒 Owner email allowlist locked across CRM & Apps Script!', 'success');
    } catch (err) {
      showBanner('❌ ' + err.message, 'error');
    } finally {
      setSavingAllowlist(false);
    }
  };

  const handleRevokeDevice = async (devId) => {
    try {
      const updated = await revokeTrustedDevice(mfa, devId);
      const logs = await fsRecordSecurityEvent({ ...mfa, trustedDevices: updated }, {
        type: 'DEVICE_REVOKED',
        deviceId: devId,
        deviceLabel: 'Revoked Device',
        detail: `Device ${devId.slice(0, 8)}... removed from trusted list`,
      });
      setMfa(prev => ({ ...prev, trustedDevices: updated, securityLogs: logs }));
      showBanner('🗑️ Device trust revoked.', 'info');
    } catch (err) {
      showBanner('❌ Failed to revoke device: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  const handleRevokeAll = async () => {
    const ok = await appConfirm({
      title: 'Revoke All Trusted Devices',
      message: 'Revoke ALL trusted devices? Every device (including this one) will require Email OTP verification on next login.',
      confirmLabel: 'Revoke All',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await revokeAllTrustedDevices();
      const logs = await fsRecordSecurityEvent(mfa, {
        type: 'ALL_DEVICES_REVOKED',
        deviceId: device.deviceId,
        deviceLabel: device.label,
        detail: 'All trusted devices revoked',
      });
      setMfa(prev => ({ ...prev, trustedDevices: [], securityLogs: logs }));
      showBanner('🔒 All trusted devices revoked.', 'success');
    } catch (err) {
      showBanner('❌ Failed to revoke devices: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  if (!fbEnabled) {
    return (
      <div className="glass-card" style={{ gridColumn: '1 / -1' }}>
        <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Shield size={16} style={{ color: '#10b981' }} /> 2FA, Email OTP &amp; New Device Verification
        </h3>
        <p style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: '0.5rem' }}>
          Connect Firebase above to enable multi-device 2FA, Email OTP, and Trusted Device Protection.
        </p>
      </div>
    );
  }

  if (loading || !mfa) {
    return (
      <div className="glass-card" style={{ gridColumn: '1 / -1' }}>
        <div style={{ fontSize: '0.82rem', color: 'var(--text-dim)' }}>Loading Security Center...</div>
      </div>
    );
  }

  const trustedDevices = Array.isArray(mfa.trustedDevices) ? mfa.trustedDevices : [];
  const securityLogs = Array.isArray(mfa.securityLogs) ? mfa.securityLogs : [];
  const bioEnrolledHere = Boolean(
    getLocalBiometricCred(uid, device.deviceId) &&
    isBiometricEnrolledForDevice(mfa, device.deviceId)
  );
  const hasQuickPin = Boolean(mfa.quickPinHash);
  const idleMinutes = typeof mfa.idleLockMinutes === 'number' ? mfa.idleLockMinutes : 30;

  return (
    <div className="glass-card" style={{ gridColumn: '1 / -1', border: (mfa.totpEnabled || mfa.emailOtpEnabled || bioEnrolledHere || hasQuickPin) ? '1px solid rgba(16,185,129,0.35)' : '1px solid rgba(245,158,11,0.4)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
        <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 8 }}>
          <ShieldCheck size={17} style={{ color: '#10b981' }} /> Account Security, Biometric Unlock &amp; 2FA
        </h3>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: emailVerified ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)', color: emailVerified ? '#10b981' : '#f87171', border: `1px solid ${emailVerified ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)'}` }}>
            {emailVerified ? '✓ Email Verified' : '! Email Not Verified'}
          </span>
          <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: bioEnrolledHere ? 'rgba(16,185,129,0.12)' : 'rgba(100,116,139,0.12)', color: bioEnrolledHere ? '#10b981' : '#94a3b8', border: `1px solid ${bioEnrolledHere ? 'rgba(16,185,129,0.3)' : 'rgba(100,116,139,0.3)'}` }}>
            {bioEnrolledHere ? '● Biometric ON' : '○ Biometric OFF'}
          </span>
          <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: mfa.totpEnabled ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.12)', color: mfa.totpEnabled ? '#10b981' : '#f59e0b', border: `1px solid ${mfa.totpEnabled ? 'rgba(16,185,129,0.3)' : 'rgba(245,158,11,0.3)'}` }}>
            {mfa.totpEnabled ? '● 2FA TOTP ON' : '○ 2FA TOTP OFF'}
          </span>
          <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: mfa.emailOtpEnabled ? 'rgba(59,130,246,0.12)' : 'rgba(245,158,11,0.12)', color: mfa.emailOtpEnabled ? '#60a5fa' : '#f59e0b', border: `1px solid ${mfa.emailOtpEnabled ? 'rgba(59,130,246,0.3)' : 'rgba(245,158,11,0.3)'}` }}>
            {mfa.emailOtpEnabled ? '● Email OTP ON' : '○ Email OTP OFF'}
          </span>
        </div>
      </div>

      {!emailVerified && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '0.65rem', padding: '0.7rem 0.9rem', marginBottom: '0.9rem' }}>
          <div style={{ fontSize: '0.78rem', color: '#fca5a5' }}>
            Firebase Auth Email Status: <strong>Not Verified</strong>. Verify your email before enforcing <code>email_verified</code> Firestore rules.
          </div>
          <div style={{ display: 'flex', gap: '0.45rem' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={sendingEmailVerify}
              onClick={async () => {
                setSendingEmailVerify(true);
                try {
                  await sendUserEmailVerification();
                  showBanner('✅ Verification email sent! Check your inbox and click the link.', 'success');
                } catch (err) {
                  showBanner('❌ ' + (err?.message || 'Failed to send verification email.'), 'error');
                } finally {
                  setSendingEmailVerify(false);
                }
              }}
              style={{ fontSize: '0.74rem', padding: '0.35rem 0.75rem', minHeight: 30 }}
            >
              {sendingEmailVerify ? 'Sending...' : 'Send Verification Email'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={async () => {
                const u = getCurrentUser();
                if (u?.reload) await u.reload().catch(() => {});
                setEmailVerified(Boolean(getCurrentUser()?.emailVerified));
              }}
              style={{ fontSize: '0.74rem', padding: '0.35rem 0.65rem', minHeight: 30 }}
            >
              Refresh
            </button>
          </div>
        </div>
      )}

      {/* 0. Fingerprint / Biometric & Quick PIN Unlock */}
      <div style={{ background: 'rgba(0,0,0,0.18)', border: '1px solid var(--glass-border)', borderRadius: '0.65rem', padding: '1rem', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.75rem' }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Fingerprint size={16} style={{ color: '#10b981' }} /> Fingerprint / Biometric &amp; Quick Unlock
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Keep your session signed in when closing &amp; reopening the app on trusted devices, with optional 1-tap Fingerprint / Face ID / Quick PIN lock.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {bioSupported && (
              bioEnrolledHere ? (
                <button type="button" className="btn btn-danger" onClick={handleDisableBiometric} disabled={bioBusy} style={{ fontSize: '0.75rem' }}>
                  {bioBusy ? 'Removing...' : 'Disable Fingerprint'}
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={handleEnableBiometric} disabled={bioBusy} style={{ fontSize: '0.75rem', background: 'linear-gradient(135deg,#10b981,#059669)', border: 'none' }}>
                  <Fingerprint size={14} /> {bioBusy ? 'Registering...' : 'Enable Fingerprint / Face ID'}
                </button>
              )
            )}
            {hasQuickPin ? (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => setShowPinForm(v => !v)} style={{ fontSize: '0.75rem' }}>
                  <Key size={13} /> Change PIN
                </button>
                <button type="button" className="btn btn-danger" onClick={handleRemoveQuickPin} disabled={pinBusy} style={{ fontSize: '0.75rem' }}>
                  Remove PIN
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-secondary" onClick={() => setShowPinForm(v => !v)} style={{ fontSize: '0.75rem' }}>
                <Key size={13} /> Set Quick PIN
              </button>
            )}
          </div>
        </div>

        {!bioSupported && (
          <div style={{ fontSize: '0.73rem', color: '#f59e0b', marginBottom: '0.6rem' }}>
            ℹ️ Platform Biometric (Fingerprint/Face ID) is unavailable in this browser/WebView. Use <strong>Set Quick PIN</strong> for 1-second unlock on this device.
          </div>
        )}

        {showPinForm && (
          <form onSubmit={handleSaveQuickPin} style={{ marginBottom: '0.8rem', padding: '0.8rem', background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '0.5rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={pinDraft}
              onChange={e => setPinDraft(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="New PIN (4-8 digits)"
              style={{ width: 155, fontFamily: 'monospace', textAlign: 'center' }}
              required
            />
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={pinConfirm}
              onChange={e => setPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="Confirm PIN"
              style={{ width: 145, fontFamily: 'monospace', textAlign: 'center' }}
              required
            />
            <button type="submit" className="btn btn-primary" disabled={pinBusy || pinDraft.length < 4} style={{ fontSize: '0.76rem' }}>
              {pinBusy ? 'Saving...' : 'Save PIN'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => { setShowPinForm(false); setPinDraft(''); setPinConfirm(''); }} style={{ fontSize: '0.76rem' }}>
              Cancel
            </button>
          </form>
        )}

        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', paddingTop: '0.35rem', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
          {(bioEnrolledHere || hasQuickPin) && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.76rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={mfa.requireUnlockOnLaunch !== false}
                onChange={e => handleUpdateLockPolicy({ requireUnlockOnLaunch: e.target.checked })}
                style={{ width: 15, height: 15, accentColor: 'var(--primary)' }}
              />
              <span>Ask Fingerprint / PIN when reopening app</span>
            </label>
          )}
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.76rem' }}>
            <span style={{ color: 'var(--text-dim)' }}>Auto-lock after inactivity:</span>
            <select
              value={idleMinutes}
              onChange={e => handleUpdateLockPolicy({ idleLockMinutes: Number(e.target.value) })}
              style={{ width: 'auto', minWidth: 120, padding: '0.3rem 0.6rem', fontSize: '0.76rem' }}
            >
              <option value={0}>Never (Stay unlocked)</option>
              <option value={15}>15 minutes</option>
              <option value={30}>30 minutes</option>
              <option value={60}>1 hour</option>
              <option value={240}>4 hours</option>
            </select>
          </label>
        </div>
      </div>

      {/* 1. Authenticator App 2FA */}
      <div style={{ background: 'rgba(0,0,0,0.18)', border: '1px solid var(--glass-border)', borderRadius: '0.65rem', padding: '1rem', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Smartphone size={15} style={{ color: '#10b981' }} /> Authenticator App 2FA (TOTP)
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Protects all new/untrusted devices with a 6-digit code from Google Authenticator, Authy, or Microsoft Authenticator.
            </div>
          </div>
          {!mfa.totpEnabled && !setupSecret && (
            <button type="button" className="btn btn-primary" onClick={startTotpSetup} style={{ fontSize: '0.78rem' }}>
              Enable 2FA
            </button>
          )}
          {mfa.totpEnabled && (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button type="button" className="btn btn-secondary" onClick={handleRegenerateBackupCodes} style={{ fontSize: '0.74rem' }}>
                <KeyRound size={13} /> New Backup Codes
              </button>
              <button type="button" className="btn btn-danger" onClick={() => setShowDisablePrompt(v => !v)} style={{ fontSize: '0.74rem' }}>
                Disable 2FA
              </button>
            </div>
          )}
        </div>

        {setupSecret && (
          <div style={{ marginTop: '0.85rem', padding: '0.9rem', background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '0.6rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {qrDataUrl && <img src={qrDataUrl} alt="2FA QR Code" style={{ width: 140, height: 140, borderRadius: '0.5rem', background: '#fff', padding: 4 }} />}
            <div style={{ flex: '1 1 200px', minWidth: 0 }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 4 }}>1. Scan QR Code in your Authenticator App</div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginBottom: 8 }}>
                Or enter secret manually: <code style={{ color: '#10b981', userSelect: 'all' }}>{setupSecret}</code>
              </div>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 4 }}>2. Enter the 6-digit code to activate:</div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  value={setupCode}
                  onChange={e => setSetupCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  maxLength={6}
                  style={{ width: 120, fontFamily: 'monospace', textAlign: 'center', fontWeight: 700 }}
                />
                <button type="button" className="btn btn-primary" onClick={confirmEnableTotp} disabled={setupCode.length !== 6}>
                  <CheckCircle size={14} /> Verify &amp; Activate
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => { setSetupSecret(''); setQrDataUrl(''); }}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {showDisablePrompt && (
          <div style={{ marginTop: '0.75rem', padding: '0.85rem', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.76rem', color: '#fca5a5' }}>Confirm with current 6-digit 2FA code:</span>
              <input
                value={disableCode}
                onChange={e => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6-digit code"
                maxLength={6}
                style={{ width: 120, fontFamily: 'monospace', textAlign: 'center' }}
              />
              <button type="button" className="btn btn-danger" onClick={handleDisableTotp} disabled={disableCode.length !== 6}>Confirm Disable</button>
            </div>
            {gsUrl && (
              <div style={{ paddingTop: '0.55rem', borderTop: '1px solid rgba(255,255,255,0.08)', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.74rem', color: '#fcd34d' }}>Lost your Authenticator phone?</span>
                {!disableEmailOtpSent ? (
                  <button type="button" className="btn btn-secondary" onClick={handleSendDisableEmailOtp} disabled={disableOtpBusy} style={{ fontSize: '0.74rem' }}>
                    <Mail size={12} /> {disableOtpBusy ? 'Sending...' : 'Reset via Email OTP'}
                  </button>
                ) : (
                  <>
                    <input
                      value={disableEmailOtp}
                      onChange={e => setDisableEmailOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Email OTP"
                      maxLength={6}
                      style={{ width: 115, fontFamily: 'monospace', textAlign: 'center' }}
                    />
                    <button type="button" className="btn btn-danger" onClick={handleDisableTotpViaEmailOtp} disabled={disableOtpBusy || disableEmailOtp.length !== 6} style={{ fontSize: '0.74rem' }}>
                      {disableOtpBusy ? 'Verifying...' : 'Verify & Reset 2FA'}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {mfa.totpEnabled && (
          <div style={{ marginTop: '0.65rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-dim)', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span>🔑 Backup codes remaining: <strong style={{ color: (mfa.backupCodeHashes?.length || 0) > 0 ? '#10b981' : '#f59e0b' }}>{mfa.backupCodeHashes?.length || 0} / 8</strong></span>
              <span>🛡️ Secret storage: <strong style={{ color: mfa.totpServerStored ? '#10b981' : '#f59e0b' }}>{mfa.totpServerStored ? 'Apps Script Vault (Hidden from Firestore)' : 'Firestore Fallback'}</strong></span>
              <span>📧 Email OTP recovery if phone is lost: <strong style={{ color: gsUrl ? '#10b981' : '#f59e0b' }}>{gsUrl ? 'Ready' : 'Configure Apps Script URL above'}</strong></span>
            </div>
            {mfa.totpSecret && !mfa.totpServerStored && gsUrl && (
              <div style={{ padding: '0.6rem 0.75rem', background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.3)', borderRadius: '0.5rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.73rem', color: '#fcd34d', flex: 1 }}>
                  Move TOTP secret off Firestore into Apps Script Server Vault so Step-1 attackers cannot read it:
                </span>
                <input
                  value={migrateCode}
                  onChange={e => setMigrateCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit 2FA"
                  maxLength={6}
                  style={{ width: 105, fontFamily: 'monospace', textAlign: 'center', fontSize: '0.8rem' }}
                />
                <button type="button" className="btn btn-primary" onClick={handleMigrateTotpToServer} disabled={migratingTotp || migrateCode.length !== 6} style={{ fontSize: '0.73rem' }}>
                  {migratingTotp ? 'Moving...' : 'Vault Secret on Server'}
                </button>
              </div>
            )}
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.78rem', cursor: 'pointer', color: 'var(--text-main)' }}>
              <input
                type="checkbox"
                checked={Boolean(mfa.requireTotpEveryLogin)}
                onChange={e => handleUpdateLockPolicy({ requireTotpEveryLogin: e.target.checked })}
                style={{ width: 15, height: 15, accentColor: 'var(--primary)' }}
              />
              <Lock size={13} style={{ color: '#f59e0b' }} />
              <span>Require 6-digit TOTP code on EVERY app launch (even on trusted devices)</span>
            </label>
          </div>
        )}

        {backupCodes.length > 0 && (
          <div style={{ marginTop: '0.85rem', padding: '0.9rem', background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: '0.6rem' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#fbbf24', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangle size={14} /> Save these 8 single-use Backup Recovery Codes now (shown once):
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: '0.4rem', fontFamily: 'monospace', fontSize: '0.82rem', marginBottom: '0.6rem' }}>
              {backupCodes.map(c => (
                <div key={c} style={{ background: 'rgba(0,0,0,0.3)', padding: '0.35rem 0.5rem', borderRadius: 4, textAlign: 'center', color: '#f8fafc' }}>{c}</div>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ fontSize: '0.74rem' }}
              onClick={() => { navigator.clipboard.writeText(backupCodes.join('\n')); showBanner('📋 Backup codes copied!', 'success'); }}
            >
              <Copy size={12} /> Copy All Codes
            </button>
          </div>
        )}
      </div>

      {/* 2. Email OTP & New Device Verification */}
      <div style={{ background: 'rgba(0,0,0,0.18)', border: '1px solid var(--glass-border)', borderRadius: '0.65rem', padding: '1rem', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.65rem' }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Mail size={15} style={{ color: '#60a5fa' }} /> Email OTP &amp; New Device Verification
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Blocks unknown devices until a 6-digit OTP sent to your email is verified, and emails instant new-device alerts.
            </div>
          </div>
          <button
            type="button"
            className={mfa.emailOtpEnabled ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={() => toggleEmailOtp(!mfa.emailOtpEnabled)}
            disabled={testingEmailOtp}
            style={{ fontSize: '0.78rem' }}
          >
            {testingEmailOtp ? <><RefreshCw size={12} className="spin" /> Sending...</> : mfa.emailOtpEnabled ? 'Disable Email OTP' : 'Verify & Enable Email OTP'}
          </button>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.65rem' }}>
          <input
            type="email"
            value={alertEmail}
            onChange={e => setAlertEmail(e.target.value)}
            placeholder={userEmail || 'Security OTP & Alert Email'}
            style={{ flex: 1, minWidth: 'min(220px, 100%)', fontSize: '0.8rem' }}
          />
          <button type="button" className="btn btn-secondary" onClick={handleSaveAlertEmail} disabled={emailChangeBusy} style={{ fontSize: '0.75rem' }}>
            {emailChangeBusy ? 'Saving...' : 'Save & Lock Email'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={handleSendTestEmailOtp} disabled={testingEmailOtp || !gsUrl} style={{ fontSize: '0.75rem' }}>
            Send Test OTP
          </button>
        </div>

        {emailChangeVerifyOpen && (
          <div style={{ padding: '0.75rem', background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.3)', borderRadius: '0.5rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.65rem' }}>
            <span style={{ fontSize: '0.74rem', color: '#fcd34d' }}>
              {mfa?.totpServerStored ? 'Enter current 6-digit 2FA code' : 'Enter 6-digit OTP sent to your current email'} to authorize changing to <strong>{alertEmail}</strong>:
            </span>
            <input
              value={emailChangeProofCode}
              onChange={e => setEmailChangeProofCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              maxLength={6}
              style={{ width: 110, fontFamily: 'monospace', textAlign: 'center', fontWeight: 700 }}
            />
            <button type="button" className="btn btn-primary" onClick={handleConfirmAlertEmailChange} disabled={emailChangeBusy || emailChangeProofCode.length !== 6} style={{ fontSize: '0.74rem' }}>
              {emailChangeBusy ? 'Saving...' : 'Confirm Change'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => { setEmailChangeVerifyOpen(false); setEmailChangeProofCode(''); }} style={{ fontSize: '0.74rem' }}>
              Cancel
            </button>
          </div>
        )}

        {testOtpSent && (
          <div style={{ padding: '0.75rem', background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.3)', borderRadius: '0.5rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.65rem' }}>
            <span style={{ fontSize: '0.76rem', color: '#93c5fd' }}>Enter the 6-digit OTP from your email to activate:</span>
            <input
              value={testOtpCode}
              onChange={e => setTestOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              maxLength={6}
              style={{ width: 120, fontFamily: 'monospace', textAlign: 'center', fontWeight: 700 }}
            />
            <button type="button" className="btn btn-primary" onClick={handleVerifyTestEmailOtp} disabled={testingEmailOtp || testOtpCode.length !== 6}>
              Confirm &amp; Activate
            </button>
          </div>
        )}

        {mfa.emailOtpEnabled && (
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.78rem', cursor: 'pointer', color: 'var(--text-main)' }}>
            <input
              type="checkbox"
              checked={Boolean(mfa.requireOtpEveryLogin)}
              onChange={e => toggleRequireEveryLogin(e.target.checked)}
              style={{ width: 15, height: 15, accentColor: 'var(--primary)' }}
            />
            <Lock size={13} style={{ color: '#f59e0b' }} />
            <span><strong>Maximum Security:</strong> Require Email OTP on EVERY login (even on trusted devices)</span>
          </label>
        )}
      </div>

      {/* 3. Owner Email Allowlist & Anti-Hack Lockdown */}
      <div style={{ background: 'rgba(0,0,0,0.18)', border: '1px solid var(--glass-border)', borderRadius: '0.65rem', padding: '1rem', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.6rem' }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 6 }}>
              <ShieldAlert size={15} style={{ color: '#f59e0b' }} /> Authorized Owner Allowlist &amp; Firebase Rules Lock
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
              Blocks any other Firebase user from signing into this CRM or calling your Apps Script backend.
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.7rem' }}>
          <input
            type="text"
            value={allowedEmailsInput}
            onChange={e => setAllowedEmailsInput(e.target.value)}
            placeholder={userEmail || 'owner@company.com'}
            style={{ flex: 1, minWidth: 'min(230px, 100%)', fontSize: '0.8rem' }}
          />
          <button type="button" className="btn btn-primary" onClick={handleSaveAllowedEmails} disabled={savingAllowlist} style={{ fontSize: '0.75rem' }}>
            {savingAllowlist ? 'Locking...' : 'Lock Owner Email(s)'}
          </button>
        </div>

        <div style={{ padding: '0.7rem 0.85rem', borderRadius: '0.5rem', background: 'rgba(245,158,11,0.07)', border: '1px solid rgba(245,158,11,0.25)', fontSize: '0.74rem', color: 'var(--text-dim)', lineHeight: 1.5 }}>
          <strong style={{ color: '#fbbf24' }}>Essential Firebase Console Lockdown (prevents public sign-up data leaks):</strong>
          <ol style={{ margin: '0.35rem 0 0.5rem', paddingLeft: '1.15rem' }}>
            <li>In <strong>Firebase Console → Authentication → Settings → User actions</strong>, uncheck <strong>Enable create (sign-up)</strong> so outsiders cannot create accounts.</li>
            <li>In <strong>Firestore Database → Rules</strong>, restrict <code>isAuthorized()</code> strictly to your email(s):</li>
          </ol>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ fontSize: '0.72rem' }}
            onClick={() => {
              const emails = allowedEmailsInput
                .split(/[,;\s]+/)
                .map(s => s.trim().toLowerCase())
                .filter(s => s && s.includes('@'));
              const list = emails.length ? emails : [userEmail || 'owner@company.com'];
              const snippet = `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    function isAuthorized() {\n      return request.auth != null\n        && request.auth.uid != null\n        && request.auth.token.email in [${list.map(e => `'${e}'`).join(', ')}];\n    }\n    match /leads/{leadId} { allow read, delete: if isAuthorized(); allow create, update: if isAuthorized() && leadId.matches('^[A-Za-z0-9_-]{1,64}$') && request.resource.data.keys().hasAll(['id', 'customerName']); }\n    match /customers/{customerId} { allow read, delete: if isAuthorized(); allow create, update: if isAuthorized() && customerId.matches('^[A-Za-z0-9_-]{1,80}$') && request.resource.data.keys().hasAll(['id', 'customerName']); }\n    match /customerNotes/{noteId} { allow read, delete: if isAuthorized(); allow create, update: if isAuthorized() && noteId.matches('^[A-Za-z0-9_-]{1,100}$') && request.resource.data.keys().hasAll(['id', 'customerId']); }\n    match /invoices/{invoiceId} { allow read, delete: if isAuthorized(); allow create, update: if isAuthorized() && invoiceId.matches('^[A-Za-z0-9_.-]{1,80}$') && request.resource.data.keys().hasAll(['invoiceNumber', 'createdAt']); }\n    match /products/{productId} { allow read, delete: if isAuthorized(); allow create, update: if isAuthorized() && productId.matches('^[A-Za-z0-9_-]{1,64}$') && request.resource.data.keys().hasAll(['id', 'name']); }\n    match /templates/{templateId} { allow read, delete: if isAuthorized(); allow create, update: if isAuthorized() && templateId.matches('^[A-Za-z0-9_-]{1,64}$') && request.resource.data.keys().hasAll(['id', 'name']); }\n    match /settings/{docId} { allow read, write: if isAuthorized() && docId == 'company'; }\n    match /meta/{docId} { allow read, write: if isAuthorized() && docId == 'app'; }\n    match /security/{docId} { allow read, write: if isAuthorized() && docId in ['mfa', 'devices']; }\n    match /{document=**} { allow read, write: if false; }\n  }\n}`;
              navigator.clipboard.writeText(snippet);
              showBanner('📋 Email-locked Firestore Rules copied! Paste into Firebase Console → Firestore → Rules → Publish.', 'success');
            }}
          >
            <Copy size={12} /> Copy Email-Locked Firestore Rules
          </button>
        </div>
      </div>

      {/* 4. Trusted Devices */}
      <div style={{ background: 'rgba(0,0,0,0.18)', border: '1px solid var(--glass-border)', borderRadius: '0.65rem', padding: '1rem', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.65rem' }}>
          <div style={{ fontWeight: 700, fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Laptop size={15} style={{ color: '#38bdf8' }} /> Trusted Devices ({trustedDevices.length})
          </div>
          {trustedDevices.length > 0 && (
            <button type="button" className="btn btn-danger" onClick={handleRevokeAll} style={{ fontSize: '0.72rem', padding: '0.3rem 0.65rem' }}>
              Revoke All Devices
            </button>
          )}
        </div>
        {trustedDevices.length === 0 ? (
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>No trusted devices saved yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {trustedDevices.map(d => {
              const isCurrent = d.deviceId === device.deviceId;
              return (
                <div key={d.deviceId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.55rem 0.75rem', background: 'rgba(255,255,255,0.03)', border: `1px solid ${isCurrent ? 'rgba(16,185,129,0.3)' : 'var(--glass-border)'}`, borderRadius: '0.5rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                      {d.label || 'Browser Device'}
                      {isCurrent && <span style={{ fontSize: '0.64rem', background: 'rgba(16,185,129,0.15)', color: '#10b981', padding: '1px 6px', borderRadius: 999 }}>This Device</span>}
                    </div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: 2 }}>
                      Last active: {d.lastUsedAt ? new Date(d.lastUsedAt).toLocaleString() : '—'} · Expires: {d.expiresAt ? new Date(d.expiresAt).toLocaleDateString() : '—'}
                    </div>
                  </div>
                  <button type="button" className="btn-icon" style={{ color: '#ef4444' }} onClick={() => handleRevokeDevice(d.deviceId)} title="Revoke Device">
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Recent Security Activity Log */}
      {securityLogs.length > 0 && (
        <div style={{ background: 'rgba(0,0,0,0.18)', border: '1px solid var(--glass-border)', borderRadius: '0.65rem', padding: '1rem' }}>
          <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: '0.5rem', color: 'var(--text-dim)' }}>
            Recent Security Activity (Last {Math.min(8, securityLogs.length)})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: 180, overflowY: 'auto' }}>
            {securityLogs.slice(0, 8).map((ev, idx) => (
              <div key={`${ev.timestamp}_${idx}`} style={{ fontSize: '0.73rem', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', padding: '0.3rem 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                <span style={{ color: ev.status === 'FAILED' ? '#f87171' : '#cbd5e1' }}>
                  <strong>[{ev.type}]</strong> {ev.detail} · <span style={{ color: 'var(--text-dim)' }}>{ev.deviceLabel}</span>
                </span>
                <span style={{ color: 'var(--text-dim)', whiteSpace: 'nowrap', fontSize: '0.68rem' }}>
                  {ev.timestamp ? new Date(ev.timestamp).toLocaleString() : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
