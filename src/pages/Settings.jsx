import { useState, useRef, useEffect } from 'react';
import { Save, Upload, X, Wifi, Download, RefreshCw, Trash2, Flame, CheckCircle, AlertCircle, Settings2, Eye, EyeOff, Bookmark, Mail, ChevronDown, ChevronUp, Award } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { clearFirebaseConfig, reinitFirebase, isFirebaseConfigured, getFirebaseConfig, getCurrentUser } from '../firebase';
import MigrationWizard from '../components/MigrationWizard';
import { generateBookmarkletCode } from '../utils/bookmarklet';
import { gsSyncFirebaseConfig, gsGetBookmarkletToken } from '../services/gsBackupService';
import { isValidAppsScriptUrl } from '../utils/security';
import { downloadBlobFile, exportExecutiveExcel } from '../utils/exportReports';
import { getLocalYmd } from '../utils/dataConfig';
import { getSalesTeamMembers } from '../utils/salesTeam';
import { appConfirm } from '../utils/dialogBus';

export default function Settings() {
  const { companySettings, saveSettings, setCurrentSection, gsUrl, saveGsUrl, gsApiSecret, saveGsApiSecret, autoSyncEnabled, lastGsBackup, toggleAutoSync, testConnection, pushToSheets, clearLocalCache, isSyncing, showBanner, leads, customers, customerNotes, invoiceHistory, products, importCompleteData, messageTemplates, gmailSyncing, lastGmailSync, syncGmailLeadsNow } = useApp();
  const [formDraft, setFormDraft] = useState(null);
  const form = { ...companySettings, ...(formDraft || {}) };
  const setForm = (updater) => {
    setFormDraft(prevDraft => {
      const base = { ...companySettings, ...(prevDraft || {}) };
      return typeof updater === 'function' ? updater(base) : updater;
    });
  };
  const [testingConn, setTestingConn] = useState(false);
  const [localGsUrlDraft, setLocalGsUrlDraft] = useState(null);
  const [localGsSecretDraft, setLocalGsSecretDraft] = useState(null);
  const localGsUrl = localGsUrlDraft ?? (gsUrl || '');
  const localGsSecret = localGsSecretDraft ?? (gsApiSecret || '');
  const setLocalGsUrl = (val) => setLocalGsUrlDraft(val);
  const setLocalGsSecret = (val) => setLocalGsSecretDraft(val);
  const [showGsSecret, setShowGsSecret] = useState(false);
  const sealRef = useRef(null);
  const logoRef = useRef(null);
  const paymentQrRef = useRef(null);
  const importBackupRef = useRef(null);
  const [showMigration, setShowMigration] = useState(false);

  // Firebase config state
  const [fbConfigured, setFbConfigured] = useState(isFirebaseConfigured);
  const [showFbForm, setShowFbForm] = useState(false);
  const [showFbRules, setShowFbRules] = useState(false);
  const [fbRulesText, setFbRulesText] = useState('');
  const [fbForm, setFbForm] = useState(() => getFirebaseConfig() || { apiKey: '', authDomain: '', projectId: '', storageBucket: '', messagingSenderId: '', appId: '' });
  const [fbSecrets, setFbSecrets] = useState({});
  const [fbSaving, setFbSaving] = useState(false);
  const [gmailSyncStatus, setGmailSyncStatus] = useState(null);
  const [showGmailSetup, setShowGmailSetup] = useState(false);

  const loadFbRulesText = async () => {
    if (fbRulesText) return fbRulesText;
    const mod = await import('../../firestore.rules?raw');
    const txt = mod.default || '';
    setFbRulesText(txt);
    return txt;
  };
  const [bmAuth, setBmAuth] = useState({ token: '', idToken: '' });

  const activeConfig = fbConfigured ? getFirebaseConfig() : null;

  useEffect(() => {
    let cancelled = false;
    if (!fbConfigured) return;
    const loadBookmarkletAuth = async () => {
      let idToken = '';
      let token = '';
      try {
        const user = getCurrentUser();
        if (user && typeof user.getIdToken === 'function') {
          idToken = await user.getIdToken();
        }
      } catch { /* ignore */ }
      if (gsUrl) {
        try {
          token = (await gsGetBookmarkletToken(gsUrl, gsApiSecret || '', false)) || '';
        } catch { /* fallback to idToken when old Apps Script hasn't been redeployed */ }
      }
      if (!cancelled) {
        setBmAuth({ token, idToken });
      }
    };
    loadBookmarkletAuth();
    return () => { cancelled = true; };
  }, [fbConfigured, gsUrl, gsApiSecret]);

  const bookmarkletUrl = activeConfig
    ? generateBookmarkletCode(activeConfig, products, leads, companySettings.mobile, {
        gsUrl: gsUrl || '',
        bookmarkletToken: bmAuth.token,
        idToken: bmAuth.idToken,
      })
    : '';
  const bookmarkletLinkRef = useRef(null);

  useEffect(() => {
    if (bookmarkletLinkRef.current && bookmarkletUrl) {
      bookmarkletLinkRef.current.setAttribute('href', bookmarkletUrl);
    }
  }, [bookmarkletUrl]);

  const handleSaveFirebase = async () => {
    if (!fbForm.apiKey || !fbForm.projectId || !fbForm.appId) {
      showBanner('❌ apiKey, projectId and appId are required', 'error'); return;
    }
    setFbSaving(true);
    try {
      await reinitFirebase(fbForm);
      setFbConfigured(true);
      setShowFbForm(false);
      const targetGs = (localGsUrl || gsUrl || '').trim();
      const targetSecret = (localGsSecret || gsApiSecret || '').trim();
      if (targetGs) {
        gsSyncFirebaseConfig(targetGs, fbForm, companySettings.mobile || '', targetSecret).catch(() => {});
      }
      showBanner('🔥 Firebase connected successfully!', 'success');
    } catch (e) {
      showBanner('❌ Firebase error: ' + e.message, 'error');
    } finally { setFbSaving(false); }
  };

  const handleDisconnectFirebase = () => {
    clearFirebaseConfig();
    setFbConfigured(false);
    setShowFbForm(false);
    setFbForm({ apiKey: '', authDomain: '', projectId: '', storageBucket: '', messagingSenderId: '', appId: '' });
    showBanner('Firebase disconnected. Using local storage only.', 'info');
  };

  const handleSettingsSubmit = (e) => {
    e.preventDefault();
    saveSettings(form);
    setFormDraft(null);
    showBanner('✅ Settings saved!', 'success');
  };

  const handleImageUpload = (field, label) => (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const allowedTypes = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      showBanner(`❌ Invalid file type. Only PNG, JPG, or WEBP images are allowed for ${label}.`, 'error');
      e.target.value = '';
      return;
    }
    if (file.size > 512 * 1024) {
      showBanner(`❌ ${label} image is too large (max 512 KB).`, 'error');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const result = String(ev.target?.result || '');
      if (!/^data:image\/(png|jpeg|webp);base64,/i.test(result)) {
        showBanner('❌ Unsupported image data.', 'error');
        return;
      }
      setForm(f => ({ ...f, [field]: result }));
    };
    reader.readAsDataURL(file);
  };
  const handleSealUpload = handleImageUpload('seal', 'company seal');
  const handleLogoUpload = handleImageUpload('logo', 'company logo');
  const handlePaymentQrUpload = handleImageUpload('paymentQr', 'payment QR');

  const handleTestConn = async () => {
    const cleaned = (localGsUrl || '').trim();
    const cleanedSecret = (localGsSecret || '').trim();
    if (!isValidAppsScriptUrl(cleaned)) {
      showBanner('❌ Apps Script URL must start with https://script.google.com/', 'error');
      return;
    }
    setLocalGsUrl(cleaned);
    setLocalGsSecret(cleanedSecret);
    setTestingConn(true);
    saveGsUrl(cleaned);
    saveGsApiSecret(cleanedSecret);
    await testConnection(cleaned, cleanedSecret);
    setTestingConn(false);
  };

  const handleGmailSyncNow = async () => {
    const targetUrl = (localGsUrl || gsUrl || '').trim();
    const targetSecret = (localGsSecret || gsApiSecret || '').trim();
    if (!targetUrl || !isValidAppsScriptUrl(targetUrl)) {
      showBanner('❌ Paste and save a valid https://script.google.com/ URL above first.', 'error');
      return;
    }
    if (targetUrl !== gsUrl) saveGsUrl(targetUrl);
    if (targetSecret !== gsApiSecret) saveGsApiSecret(targetSecret);
    setGmailSyncStatus(null);
    const res = await syncGmailLeadsNow({ silent: false, force: true, customUrl: targetUrl, customSecret: targetSecret });
    if (res?.error) {
      setGmailSyncStatus({ type: 'error', message: res.error, ...res });
    } else if (res) {
      setGmailSyncStatus({ type: res.errors > 0 ? 'warning' : 'success', ...res });
    }
  };

  const exportData = async () => {
    try {
      await exportExecutiveExcel({
        leads,
        invoiceHistory,
        products,
        companySettings,
        reportTitle: 'IndiaMART CRM — Dashboard Report',
        filename: `indiamart_CRM_REPORT_${getLocalYmd()}.xlsx`,
      });
      showBanner('✅ Data exported to Excel!', 'success');
    } catch (err) {
      showBanner('❌ Export failed: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  const exportBackup = () => {
    try {
      const dataStr = JSON.stringify({
        leads,
        customers,
        customerNotes,
        products,
        invoiceHistory,
        companySettings,
        messageTemplates,
        gsUrl
      }, null, 2);
      const blob = new Blob([dataStr], { type: 'application/json' });
      downloadBlobFile(blob, `indiamart_CRM_FULL_BACKUP_${getLocalYmd()}.json`);
      showBanner('✅ Complete app backup downloaded!', 'success');
    } catch (err) {
      showBanner('❌ Backup failed: ' + (err?.message || 'Unknown error'), 'error');
    }
  };

  const handleImportBackup = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      showBanner('❌ Backup file too large (max 10 MB).', 'error');
      e.target.value = '';
      return;
    }
    const confirmed = await appConfirm({
      title: 'Restore Complete Backup',
      message: 'WARNING: Restoring a complete backup will overwrite all current leads, catalog products, invoices, and settings. Are you sure you want to proceed?',
      confirmLabel: 'Restore Backup',
      tone: 'danger',
    });
    if (!confirmed) {
      e.target.value = '';
      return;
    }
    const inputEl = e.target;
    const reader = new FileReader();
    reader.onerror = () => {
      showBanner('❌ Failed to read backup file.', 'error');
      inputEl.value = '';
    };
    reader.onload = async (ev) => {
      try {
        const data = JSON.parse(ev.target.result);
        await importCompleteData(data);
      } catch (err) {
        showBanner('❌ Failed to parse backup file: ' + err.message, 'error');
      } finally {
        inputEl.value = '';
      }
    };
    reader.readAsText(file);
  };

  // Data source summary
  const dataSource = fbConfigured
    ? (gsUrl ? 'Firebase (primary) + Google Sheets (backup)' : 'Firebase only')
    : (gsUrl ? 'Google Sheets only (no Firebase)' : 'Local device only (no cloud)');
  const dataSourceColor = fbConfigured ? '#10b981' : gsUrl ? '#f59e0b' : '#ef4444';

  return (
    <div className="page-section">
      <div className="section-header"><h2 className="section-title">Settings</h2></div>

      {/* ── Data Source Status Banner ── */}
      <div style={{ marginBottom: '1.5rem', background: 'rgba(0,0,0,0.25)', border: `1.5px solid ${dataSourceColor}`, borderRadius: '0.75rem', padding: '0.9rem 1.25rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 3 }}>📡 Current Data Source</div>
          <div style={{ fontWeight: 700, fontSize: '0.95rem', color: dataSourceColor }}>{dataSource}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: fbConfigured ? '#10b981' : '#64748b', display: 'inline-block' }} />
            <span style={{ color: fbConfigured ? '#10b981' : '#64748b' }}>Firebase {fbConfigured ? `● ON — reads & writes go to Firestore (${activeConfig?.projectId || 'configured'})` : '○ OFF — not connected'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: gsUrl ? '#3b82f6' : '#64748b', display: 'inline-block' }} />
            <span style={{ color: gsUrl ? '#3b82f6' : '#64748b' }}>Google Sheets {gsUrl ? `● ${autoSyncEnabled ? 'ON — auto-backup active' : 'ON — manual sync only (auto off)'}` : '○ OFF — no URL saved'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10b981', display: 'inline-block' }} />
            <span style={{ color: '#10b981' }}>Zero-Cache Mode ● RAM only (auto-wiped on sign-out/idle)</span>
          </div>
        </div>
      </div>

      <div className="settings-grid">
        {/* Company details */}
        <form onSubmit={handleSettingsSubmit} style={{ display: 'contents' }}>
          <div className="glass-card" style={{ gridColumn: '1 / -1' }}>
            <h3 style={{ marginBottom: '1.25rem', fontSize: '1rem', color: 'var(--primary)' }}>Company Details</h3>
            <div className="form-row three">
              <div className="form-group"><label>Company Name</label><input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></div>
              <div className="form-group"><label>GSTIN / UIN (Full)</label><input value={form.gst || ''} onChange={e => setForm(f => ({ ...f, gst: e.target.value }))} placeholder="e.g. 29AAKCM6046P1ZN" /></div>
              <div className="form-group"><label>GST (Invoice Display)</label><input value={form.companyGst || ''} onChange={e => setForm(f => ({ ...f, companyGst: e.target.value }))} placeholder="e.g. 29AAKCM6046P1ZN" /></div>
            </div>
            <div className="form-row">
              <div className="form-group"><label>Mobile</label><input value={form.mobile} onChange={e => setForm(f => ({ ...f, mobile: e.target.value }))} /></div>
              <div className="form-group"><label>Email</label><input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} /></div>
            </div>
            <div className="form-group"><label>Address</label><textarea value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} rows={2} style={{ resize: 'none' }} /></div>
            <div className="form-row">
              <div className="form-group"><label>State</label><input value={form.state} onChange={e => setForm(f => ({ ...f, state: e.target.value }))} /></div>
              <div className="form-group"><label>VAT TIN</label><input value={form.vat || ''} onChange={e => setForm(f => ({ ...f, vat: e.target.value }))} placeholder="e.g. 29491370401" /></div>
              <div className="form-group"><label>CST No.</label><input value={form.cst || ''} onChange={e => setForm(f => ({ ...f, cst: e.target.value }))} placeholder="e.g. 29491370401" /></div>
              <div className="form-group"><label>PAN</label><input value={form.pan || ''} onChange={e => setForm(f => ({ ...f, pan: e.target.value }))} placeholder="e.g. AAKCM6046P" /></div>
            </div>

            <h4 style={{ margin: '1rem 0 0.75rem', fontSize: '0.85rem', color: 'var(--text-dim)' }}>Bank Details</h4>
            <div className="form-row">
              <div className="form-group"><label>Bank Name</label><input value={form.bankName} onChange={e => setForm(f => ({ ...f, bankName: e.target.value }))} /></div>
              <div className="form-group"><label>Account No.</label><input value={form.accNo} onChange={e => setForm(f => ({ ...f, accNo: e.target.value }))} /></div>
              <div className="form-group"><label>IFSC Code</label><input value={form.ifsc} onChange={e => setForm(f => ({ ...f, ifsc: e.target.value }))} /></div>
              <div className="form-group"><label>Branch</label><input value={form.branch} onChange={e => setForm(f => ({ ...f, branch: e.target.value }))} /></div>
            </div>

            <h4 style={{ margin: '1rem 0 0.75rem', fontSize: '0.85rem', color: 'var(--text-dim)' }}>Invoice Settings</h4>
            <div className="form-row">
              <div className="form-group">
                <label>UPI ID <span style={{ color: '#10b981', fontSize: '0.72rem' }}>(Recommended — works with Google Lens, GPay, PhonePe &amp; Paytm)</span></label>
                <input value={form.upiId || ''} onChange={e => setForm(f => ({ ...f, upiId: e.target.value.trim() }))} placeholder="e.g. Q12345678@ybl or business@hdfcbank" />
              </div>
              <div className="form-group">
                <label>UPI Account Type</label>
                <select value={form.upiMode || 'personal'} onChange={e => setForm(f => ({ ...f, upiMode: e.target.value }))}>
                  <option value="personal">Personal UPI (Recommended for personal VPA)</option>
                  <option value="merchant">Merchant / Business UPI</option>
                </select>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 4 }}>
                  Personal UPI mode omits pre-filled amounts from UPI links/high-value QRs so GPay/PhonePe don&apos;t block B2B payments above ₹2,000.
                </div>
              </div>
              <div className="form-group">
                <label>Invoice Format</label>
                <select value={form.invoiceFormat || 'standard'} onChange={e => setForm(f => ({ ...f, invoiceFormat: e.target.value }))}>
                  <option value="standard">Standard (e.g. IN101)</option>
                  <option value="custom">Custom Prefix (e.g. PI/25-26/IN101)</option>
                </select>
              </div>
              <div className="form-group">
                <label>Invoice Prefix</label>
                <input value={form.invoicePrefix || ''} onChange={e => setForm(f => ({ ...f, invoicePrefix: e.target.value }))} placeholder="e.g. PI" disabled={form.invoiceFormat !== 'custom'} style={{ opacity: form.invoiceFormat !== 'custom' ? 0.4 : 1 }} />
              </div>
            </div>
            {form.invoiceFormat === 'custom' && (
              <div className="form-row">
                <div className="form-group">
                  <label>Financial Year <span style={{ color: 'var(--text-dim)', fontSize: '0.75rem' }}>(for invoice number format)</span></label>
                  <select
                    value={form.invoiceFinYear || 'auto'}
                    onChange={e => setForm(f => ({ ...f, invoiceFinYear: e.target.value }))}
                  >
                    <option value="auto">Auto (based on today's date)</option>
                    {(() => {
                      const now = new Date();
                      const yr = now.getFullYear();
                      return [yr - 1, yr, yr + 1].map(y => {
                        const fy = `${String(y).slice(-2)}-${String(y + 1).slice(-2)}`;
                        return <option key={fy} value={fy}>{fy} (April {y} – March {y + 1})</option>;
                      });
                    })()}
                  </select>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 4 }}>
                    Active year: <strong style={{ color: 'var(--primary)' }}>
                      {(() => {
                        if (form.invoiceFinYear && form.invoiceFinYear !== 'auto') return form.invoiceFinYear;
                        const now = new Date();
                        const y = now.getFullYear();
                        const m = now.getMonth();
                        return m >= 3
                          ? `${String(y).slice(-2)}-${String(y+1).slice(-2)}`
                          : `${String(y-1).slice(-2)}-${String(y).slice(-2)}`;
                      })()}
                    </strong>
                  </div>
                </div>
                <div className="form-group">
                  <label>Invoice Start Number <span style={{ color: 'var(--text-dim)', fontSize: '0.75rem' }}>(for new financial year reset)</span></label>
                  <input
                    type="number" min="1"
                    value={form.invoiceStartNumber || ''}
                    onChange={e => setForm(f => ({ ...f, invoiceStartNumber: e.target.value }))}
                    placeholder="e.g. 101 (leave blank = continue from last)"
                  />
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 4 }}>Set this when starting a new financial year to reset counter</div>
                </div>
              </div>
            )}
            {/* Live preview */}
            <div style={{ padding: '0.6rem 0.9rem', background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '0.5rem', fontSize: '0.8rem', marginBottom: '0.5rem' }}>
              <span style={{ color: 'var(--text-dim)' }}>Next invoice preview: </span>
              <strong style={{ color: '#10b981', fontFamily: 'monospace' }}>
                {(() => {
                  const fmt = form.invoiceFormat || 'standard';
                  const prefix = (form.invoicePrefix || '').trim();
                  const startOverride = parseInt(form.invoiceStartNumber) || null;
                  const maxExisting = invoiceHistory.reduce((max, inv) => {
                    const m = String(inv.invoiceNumber || '').match(/IN(\d+)$/i) || String(inv.invoiceNumber || '').match(/(\d+)$/);
                    const n = m ? parseInt(m[1], 10) : 0;
                    return n > max ? n : max;
                  }, 100);
                  const startNum = startOverride ? Math.max(startOverride, maxExisting + 1) : (maxExisting + 1);
                  if (fmt === 'custom' && prefix) {
                    let fy = form.invoiceFinYear && form.invoiceFinYear !== 'auto' ? form.invoiceFinYear : null;
                    if (!fy) {
                      const now = new Date(); const y = now.getFullYear(); const m = now.getMonth();
                      fy = m >= 3 ? `${String(y).slice(-2)}-${String(y+1).slice(-2)}` : `${String(y-1).slice(-2)}-${String(y).slice(-2)}`;
                    }
                    return `${prefix}/${fy}/IN${startNum}`;
                  }
                  return `IN${startNum}`;
                })()}
              </strong>
            </div>

            <div className="form-row three">
              <div>
                <h4 style={{ margin: '1rem 0 0.75rem', fontSize: '0.85rem', color: 'var(--text-dim)' }}>Company Logo <span style={{ fontWeight: 400, fontSize: '0.73rem' }}>(shown above company name on invoices)</span></h4>
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  {form.logo && <img src={form.logo} alt="logo" style={{ width: 80, height: 80, objectFit: 'contain', borderRadius: '0.5rem', border: '1px solid var(--glass-border)', background: '#fff', padding: 4 }} />}
                  <input ref={logoRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: 'none' }} onChange={handleLogoUpload} />
                  <button type="button" className="btn btn-secondary" onClick={() => logoRef.current?.click()}><Upload size={14} /> Upload Logo</button>
                  {form.logo && <button type="button" className="btn btn-danger" onClick={() => setForm(f => ({ ...f, logo: '' }))}><X size={14} /> Remove</button>}
                </div>
              </div>
              <div>
                <h4 style={{ margin: '1rem 0 0.75rem', fontSize: '0.85rem', color: 'var(--text-dim)' }}>Company Seal</h4>
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  {form.seal && <img src={form.seal} alt="seal" style={{ width: 80, height: 80, objectFit: 'contain', borderRadius: '0.5rem', border: '1px solid var(--glass-border)' }} />}
                  <input ref={sealRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: 'none' }} onChange={handleSealUpload} />
                  <button type="button" className="btn btn-secondary" onClick={() => sealRef.current?.click()}><Upload size={14} /> Upload Seal</button>
                  {form.seal && <button type="button" className="btn btn-danger" onClick={() => setForm(f => ({ ...f, seal: '' }))}><X size={14} /> Remove</button>}
                </div>
              </div>
              <div>
                <h4 style={{ margin: '1rem 0 0.75rem', fontSize: '0.85rem', color: 'var(--text-dim)' }}>Payment QR Code <span style={{ fontWeight: 400, fontSize: '0.73rem' }}>(static fallback — use UPI ID above for universal Google Lens redirect)</span></h4>
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  {form.paymentQr && <img src={form.paymentQr} alt="payment qr" style={{ width: 80, height: 80, objectFit: 'contain', borderRadius: '0.5rem', border: '1px solid var(--glass-border)', background: '#fff' }} />}
                  <input ref={paymentQrRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: 'none' }} onChange={handlePaymentQrUpload} />
                  <button type="button" className="btn btn-secondary" onClick={() => paymentQrRef.current?.click()}><Upload size={14} /> Upload Payment QR</button>
                  {form.paymentQr && <button type="button" className="btn btn-danger" onClick={() => setForm(f => ({ ...f, paymentQr: '' }))}><X size={14} /> Remove</button>}
                </div>
              </div>
            </div>

            <div style={{ marginTop: '1.25rem', display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="btn btn-primary"><Save size={14} /> Save Settings</button>
            </div>
          </div>
        </form>

        {/* Firebase */}
        <div className="glass-card" style={{ gridColumn: '1 / -1', border: fbConfigured ? '1px solid rgba(16,185,129,0.3)' : '1px solid var(--glass-border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Flame size={16} style={{ color: '#f59e0b' }} /> Firebase Database
              <span style={{ fontSize: '0.68rem', fontWeight: 400, color: 'var(--text-dim)', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--glass-border)', borderRadius: 4, padding: '1px 6px' }}>PRIMARY — all data reads &amp; writes</span>
            </h3>
            {fbConfigured ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.75rem', color: '#10b981', background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 999, padding: '3px 10px', fontWeight: 700 }}>
                <CheckCircle size={12} /> Active · {activeConfig?.projectId}
              </span>
            ) : (
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.75rem', color: '#64748b', background: 'rgba(100,116,139,0.1)', border: '1px solid rgba(100,116,139,0.3)', borderRadius: 999, padding: '3px 10px', fontWeight: 700 }}>
                <AlertCircle size={12} /> Disabled — using local cache only
              </span>
            )}
          </div>
          <p style={{ margin: '0 0 1rem', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
            {fbConfigured
              ? '✅ Data is fetched from and saved to Firestore in real-time. Works across all devices and browsers.'
              : '⚠️ Firebase is off. Data only exists on this device in local storage.'}
          </p>
          {fbConfigured && activeConfig?.projectId && !showFbForm && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', padding: '0.6rem 0.85rem', marginBottom: '1rem', borderRadius: '0.5rem', background: 'rgba(0,0,0,0.18)', border: '1px solid var(--glass-border)', fontSize: '0.78rem' }}>
              <div>
                <span style={{ color: 'var(--text-dim)' }}>Project ID: </span>
                <code style={{ color: '#10b981', fontWeight: 700 }}>{activeConfig.projectId}</code>
                {gsUrl && (
                  <span style={{ marginLeft: '0.75rem', color: 'var(--text-dim)', fontSize: '0.72rem' }}>
                    (Auto-synced to Google Sheets Script)
                  </span>
                )}
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: '0.72rem', padding: '0.25rem 0.6rem', minHeight: 28 }}
                onClick={() => {
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard.writeText(activeConfig.projectId)
                      .then(() => showBanner('📋 Firebase Project ID copied!', 'success'))
                      .catch(() => showBanner('⚠️ Copy failed — please copy manually.', 'warning'));
                  }
                }}
              >
                Copy Project ID
              </button>
            </div>
          )}

          {!showFbForm && (
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
              <button className="btn btn-secondary" onClick={() => { setFbForm(getFirebaseConfig() || { apiKey: '', authDomain: '', projectId: '', storageBucket: '', messagingSenderId: '', appId: '' }); setShowFbForm(true); }}>
                <Settings2 size={14} /> {fbConfigured ? 'Edit Config' : 'Connect Firebase'}
              </button>
              {fbConfigured && (
                <>
                  <button className="btn btn-primary" style={{ background: 'linear-gradient(135deg,#f59e0b,#ef4444)', border: 'none' }} onClick={() => setShowMigration(true)}>
                    <Flame size={14} /> Migrate Local Data → Firebase
                  </button>
                  <button className="btn btn-secondary" onClick={() => {
                    const next = !showFbRules;
                    setShowFbRules(next);
                    if (next && !fbRulesText) {
                      loadFbRulesText().catch(() => {});
                    }
                  }}>
                    {showFbRules ? 'Hide Firestore Rules' : 'Firestore Rules'}
                  </button>
                  <button className="btn btn-danger" onClick={handleDisconnectFirebase} title="Removes Firebase config. Data stays in local cache only.">
                    <X size={14} /> Disconnect Firebase
                  </button>
                </>
              )}
            </div>
          )}

          {fbConfigured && showFbRules && (
            <div style={{ marginTop: '0.9rem', padding: '0.85rem', borderRadius: '0.65rem', background: 'rgba(0,0,0,0.22)', border: '1px solid var(--glass-border)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-main)' }}>
                  Firestore Security Rules (includes <code>customerNotes</code>)
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: '0.74rem', padding: '0.3rem 0.7rem', minHeight: 30 }}
                    onClick={async () => {
                      try {
                        const txt = await loadFbRulesText();
                        await navigator.clipboard?.writeText(txt);
                        showBanner('📋 Updated Firestore rules copied — paste & Publish in Firebase Console.', 'success');
                      } catch {
                        showBanner('⚠️ Copy failed — please copy from box below.', 'warning');
                      }
                    }}
                  >
                    Copy Updated Rules
                  </button>
                  {activeConfig?.projectId && (
                    <a
                      href={`https://console.firebase.google.com/project/${encodeURIComponent(activeConfig.projectId)}/firestore/rules`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-secondary"
                      style={{ fontSize: '0.74rem', padding: '0.3rem 0.7rem', minHeight: 30, textDecoration: 'none' }}
                    >
                      Open Firebase Rules Console
                    </a>
                  )}
                </div>
              </div>
              <pre style={{ margin: 0, maxHeight: 200, overflow: 'auto', fontSize: '0.7rem', lineHeight: 1.4, color: '#cbd5e1', background: 'rgba(0,0,0,0.35)', padding: '0.65rem', borderRadius: '0.45rem', whiteSpace: 'pre-wrap' }}>
                {fbRulesText || 'Loading Firestore rules...'}
              </pre>
            </div>
          )}

          {showFbForm && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {[{k:'apiKey',l:'API Key',s:true},{k:'authDomain',l:'Auth Domain',s:false},{k:'projectId',l:'Project ID',s:false},{k:'storageBucket',l:'Storage Bucket',s:false},{k:'messagingSenderId',l:'Messaging Sender ID',s:false},{k:'appId',l:'App ID',s:true}].map(({k,l,s}) => (
                <div key={k} className="form-group" style={{ marginBottom: 0 }}>
                  <label style={{ fontSize: '0.72rem' }}>{l}{['apiKey','projectId','appId'].includes(k) && <span style={{ color: '#ef4444', marginLeft: 4 }}>*</span>}</label>
                  <div style={{ display: 'flex' }}>
                    <input
                      type={s && !fbSecrets[k] ? 'password' : 'text'}
                      value={fbForm[k] || ''}
                      onChange={e => setFbForm(f => ({ ...f, [k]: e.target.value.trim() }))}
                      style={{ flex: 1, fontFamily: 'monospace', fontSize: '0.78rem', borderRadius: s ? '0.4rem 0 0 0.4rem' : '0.4rem', borderRight: s ? 'none' : undefined }}
                    />
                    {s && <button type="button" onClick={() => setFbSecrets(x => ({ ...x, [k]: !x[k] }))} style={{ padding: '0 0.6rem', background: 'var(--bg-input)', border: '1px solid var(--glass-border)', borderLeft: 'none', borderRadius: '0 0.4rem 0.4rem 0', cursor: 'pointer', color: 'var(--text-dim)' }}>{fbSecrets[k] ? <EyeOff size={13}/> : <Eye size={13}/>}</button>}
                  </div>
                </div>
              ))}
              <div style={{ display: 'flex', gap: '0.75rem', marginTop: 4 }}>
                <button className="btn btn-secondary" onClick={() => setShowFbForm(false)}>Cancel</button>
                <button className="btn btn-primary" style={{ background: 'linear-gradient(135deg,#f59e0b,#ef4444)', border: 'none' }} onClick={handleSaveFirebase} disabled={fbSaving}>
                  <Flame size={14} /> {fbSaving ? 'Connecting...' : 'Save & Connect'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Google Sheets Sync */}
        <div className="glass-card" style={{ gridColumn: '1 / -1', border: gsUrl ? '1px solid rgba(59,130,246,0.3)' : '1px solid var(--glass-border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Wifi size={16} /> Google Sheets
              <span style={{ fontSize: '0.68rem', fontWeight: 400, color: 'var(--text-dim)', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--glass-border)', borderRadius: 4, padding: '1px 6px' }}>AUTO-BACKUP MIRROR · Firebase is always source of truth</span>
            </h3>
            {gsUrl ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.75rem', color: lastGsBackup?.status === 'error' ? '#ef4444' : '#3b82f6', background: 'rgba(59,130,246,0.1)', border: '1px solid rgba(59,130,246,0.3)', borderRadius: 999, padding: '3px 10px', fontWeight: 700 }}>
                <CheckCircle size={12} /> {autoSyncEnabled
                  ? (lastGsBackup?.status === 'syncing'
                    ? 'Backing up to Sheets...'
                    : lastGsBackup?.status === 'pending'
                      ? 'Backup queued...'
                      : lastGsBackup?.timestamp
                        ? `Auto-push ON · Last ${new Date(lastGsBackup.timestamp).toLocaleTimeString()}`
                        : 'Auto-push ON')
                  : 'Paused (manual only)'}
              </span>
            ) : (
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.75rem', color: '#64748b', background: 'rgba(100,116,139,0.1)', border: '1px solid rgba(100,116,139,0.3)', borderRadius: 999, padding: '3px 10px', fontWeight: 700 }}>
                <AlertCircle size={12} /> Disabled — no URL
              </span>
            )}
          </div>
          <p style={{ margin: '0 0 1rem', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
            {gsUrl
              ? (autoSyncEnabled
                ? '🔄 Firebase is your single source of truth. Any change to leads, invoices, products, templates, or settings is automatically backed up to Google Sheets (for Gmail sync, backups & alerts).'
                : '📋 Auto-backup is currently paused. Turn on the toggle below so changes mirror to Google Sheets automatically.')
              : '📋 Paste your Google Apps Script URL below to enable automatic Google Sheets backup & Gmail automation. Firebase remains your sole primary database.'}
          </p>
          <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
            <input value={localGsUrl} onChange={e => setLocalGsUrl(e.target.value)} placeholder="Paste Google Apps Script Web App URL (https://script.google.com/...)" style={{ flex: 2, minWidth: 'min(220px, 100%)' }} />
            <div style={{ display: 'flex', flex: 1, minWidth: 'min(180px, 100%)' }}>
              <input
                type={showGsSecret ? 'text' : 'password'}
                value={localGsSecret}
                onChange={e => setLocalGsSecret(e.target.value)}
                placeholder="Apps Script API Secret"
                style={{ flex: 1, fontFamily: 'monospace', fontSize: '0.8rem', borderRadius: '0.4rem 0 0 0.4rem', borderRight: 'none' }}
              />
              <button
                type="button"
                onClick={() => setShowGsSecret(s => !s)}
                style={{ padding: '0 0.6rem', background: 'var(--bg-input)', border: '1px solid var(--glass-border)', borderLeft: 'none', borderRadius: '0 0.4rem 0.4rem 0', cursor: 'pointer', color: 'var(--text-dim)' }}
                title="Show/Hide API Secret"
              >
                {showGsSecret ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
            <button className="btn btn-secondary" onClick={handleTestConn} disabled={testingConn || !localGsUrl}><Wifi size={14} />{testingConn ? ' Testing...' : ' Test & Save'}</button>
            {gsUrl && <button className="btn btn-danger" onClick={() => { saveGsUrl(''); saveGsApiSecret(''); setLocalGsUrl(''); setLocalGsSecret(''); showBanner('Google Sheets disconnected.', 'info'); }} title="Clear URL to stop all GS syncing"><X size={14} /> Disable GS</button>}
          </div>
          {gsUrl && (
            <>
              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.85rem' }}>
                <button className="btn btn-primary" onClick={pushToSheets} disabled={isSyncing}>
                  <RefreshCw size={14} className={isSyncing ? 'spin' : ''} /> {isSyncing ? 'Backing up...' : 'Backup Snapshot Now'}
                </button>
                <span style={{ fontSize: '0.74rem', color: 'var(--text-dim)' }}>
                  No manual push/pull needed — edits mirror from Firebase automatically.
                </span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer', fontSize: '0.85rem' }}>
                <div onClick={() => toggleAutoSync(!autoSyncEnabled)} style={{ width: 36, height: 20, background: autoSyncEnabled ? 'var(--primary)' : '#334155', borderRadius: 999, position: 'relative', cursor: 'pointer', transition: 'background 0.2s', flexShrink: 0 }}>
                  <div style={{ position: 'absolute', top: 2, left: autoSyncEnabled ? 18 : 2, width: 16, height: 16, background: '#fff', borderRadius: '50%', transition: 'left 0.2s' }} />
                </div>
                <span><strong>Auto-push to Google Sheets on every change</strong> — {autoSyncEnabled ? 'ON (recommended)' : 'OFF (paused)'}</span>
              </label>
            </>
          )}
        </div>

        {/* IndiaMART Bookmarklet Sync */}
        <div className="glass-card" style={{ gridColumn: '1 / -1', border: fbConfigured ? '1px solid rgba(16,185,129,0.3)' : '1px solid var(--glass-border)' }}>
          <h3 style={{ marginBottom: '0.75rem', fontSize: '1rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Bookmark size={16} /> IndiaMART Bookmarklet Sync
          </h3>
          <p style={{ margin: '0 0 1rem', fontSize: '0.78rem', color: 'var(--text-dim)', lineHeight: 1.4 }}>
            Directly sync leads from your IndiaMART Seller Panel without needing API access or manual copy-pasting. Drag the green button below to your bookmarks bar, log into IndiaMART, and click it to scan.
          </p>

          {fbConfigured ? (
            <div style={{ background: 'rgba(0,0,0,0.15)', padding: '1rem', borderRadius: '0.5rem', border: '1px solid var(--glass-border)' }}>
              <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '0.8rem', color: '#10b981' }}>How to setup:</h4>
              <ol style={{ fontSize: '0.75rem', color: 'var(--text-dim)', paddingLeft: '1.25rem', margin: '0 0 1rem 0', lineHeight: 1.5 }}>
                <li>Drag the <strong>"Sync to CRM"</strong> button below to your Bookmarks Bar (Ctrl+Shift+B / Cmd+Shift+B to show bookmarks bar).</li>
                <li>Open and log into your <a href="https://seller.indiamart.com/" target="_blank" rel="noreferrer" style={{ color: 'var(--primary)', textDecoration: 'underline' }}>IndiaMART Seller Panel</a>.</li>
                <li>On the Seller Panel, click the saved <strong>"Sync to CRM"</strong> bookmark.</li>
                <li>Select your date range and click <strong>"Scan &amp; Sync Leads"</strong>.</li>
              </ol>

              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <a
                  ref={bookmarkletLinkRef}
                  className="btn btn-primary"
                  onClick={e => {
                    // Prevent navigation if clicked directly
                    e.preventDefault();
                    showBanner("Drag this button to your Browser's Bookmarks bar instead of clicking it, or use the Copy Code button.", 'info');
                  }}
                  style={{
                    cursor: 'grab',
                    background: 'linear-gradient(135deg,#10b981,#059669)',
                    border: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.6rem 1.25rem',
                    borderRadius: '0.5rem',
                    color: '#fff',
                    textDecoration: 'none',
                    fontWeight: 600,
                    fontSize: '0.85rem'
                  }}
                >
                  <Bookmark size={14} /> Sync to CRM (Drag Me)
                </a>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    if (bookmarkletUrl && navigator.clipboard?.writeText) {
                      navigator.clipboard.writeText(bookmarkletUrl)
                        .then(() => showBanner('📋 Bookmarklet code copied to clipboard!', 'success'))
                        .catch(() => showBanner('⚠️ Copy failed — drag the button to your bookmarks bar instead.', 'warning'));
                    }
                  }}
                  style={{ fontSize: '0.82rem', padding: '0.5rem 1rem' }}
                >
                  Copy Code
                </button>
                {gsUrl && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={async () => {
                      try {
                        const token = (await gsGetBookmarkletToken(gsUrl, gsApiSecret || '', true)) || '';
                        const idToken = await (getCurrentUser()?.getIdToken?.() || Promise.resolve(''));
                        setBmAuth({ token, idToken });
                        showBanner('🔄 Bookmarklet token rotated! Re-drag "Sync to CRM" to your Bookmarks Bar.', 'success');
                      } catch (err) {
                        showBanner('❌ Rotate failed (redeploy google-apps-script.js first): ' + err.message, 'error');
                      }
                    }}
                    style={{ fontSize: '0.78rem', padding: '0.5rem 0.85rem' }}
                    title="Invalidate old bookmarklet copies and issue a new scoped key"
                  >
                    <RefreshCw size={13} /> Rotate Key
                  </button>
                )}
                <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                  {bmAuth.token
                    ? '🔐 Authenticated via scoped Apps Script key (no database public write).'
                    : bmAuth.idToken
                      ? '🔑 Authenticated via current session token (valid 1h — redeploy Apps Script for permanent scoped key).'
                      : '← Drag updated button to bookmarks bar!'}
                </span>
              </div>
            </div>
          ) : (
            <div style={{ padding: '1rem', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', borderRadius: '0.5rem', fontSize: '0.8rem', color: '#fca5a5' }}>
              ⚠️ Please configure and connect your **Firebase Database** above first to enable the IndiaMART Bookmarklet generator.
            </div>
          )}
        </div>

        {/* Mobile Auto-Sync (Gmail) */}
        <div className="glass-card" style={{ gridColumn: '1 / -1', border: gsUrl ? '1px solid rgba(16,185,129,0.3)' : '1px solid var(--glass-border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Mail size={16} /> Mobile Auto-Sync (Gmail)
              <span style={{ fontSize: '0.68rem', fontWeight: 400, color: '#10b981', background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 4, padding: '1px 6px' }}>HANDS-FREE · 5 MIN TRIGGER</span>
            </h3>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowGmailSetup(v => !v)}
              style={{ fontSize: '0.75rem', padding: '0.35rem 0.7rem' }}
            >
              {showGmailSetup ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {showGmailSetup ? ' Hide Setup Guide' : ' Setup Instructions'}
            </button>
          </div>
          <p style={{ margin: '0 0 1rem', fontSize: '0.78rem', color: 'var(--text-dim)', lineHeight: 1.45 }}>
            Automatically syncs IndiaMART Gmail alerts on app open (cooldown-gated), every 10 minutes in foreground, via the quick <strong>Gmail Sync</strong> button near Theme Mode, and every 5 minutes in Google Apps Script background (zero Firestore reads when no new emails arrive).
          </p>

          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleGmailSyncNow}
              disabled={gmailSyncing || !(localGsUrl || gsUrl)}
              style={{ background: 'linear-gradient(135deg,#10b981,#059669)', border: 'none' }}
            >
              <RefreshCw size={14} className={gmailSyncing ? 'spin' : ''} />
              {gmailSyncing ? ' Syncing Gmail...' : ' Sync Gmail Leads Now'}
            </button>
            {!(localGsUrl || gsUrl) && (
              <span style={{ fontSize: '0.75rem', color: '#f59e0b' }}>
                ⚠️ Save your Google Apps Script Web App URL in the Google Sheets card above to enable manual sync.
              </span>
            )}
          </div>

          {(() => {
            const status = gmailSyncStatus || (lastGmailSync ? { type: lastGmailSync.error ? 'error' : (lastGmailSync.errors > 0 ? 'warning' : 'success'), message: lastGmailSync.error, ...lastGmailSync } : null);
            if (!status) return null;
            const isOk = status.type === 'success';
            const isWarn = status.type === 'warning';
            return (
              <div style={{
                marginTop: '0.85rem',
                padding: '0.65rem 0.9rem',
                borderRadius: '0.5rem',
                fontSize: '0.78rem',
                background: isOk ? 'rgba(16,185,129,0.1)' : isWarn ? 'rgba(245,158,11,0.1)' : 'rgba(239,68,68,0.1)',
                border: `1px solid ${isOk ? 'rgba(16,185,129,0.3)' : isWarn ? 'rgba(245,158,11,0.35)' : 'rgba(239,68,68,0.3)'}`,
                color: isOk ? '#34d399' : isWarn ? '#fbbf24' : '#fca5a5'
              }}>
                {isOk || isWarn
                  ? `${isWarn ? '⚠️' : '✅'} Scanned: ${status.scanned || 0} · Synced: ${status.synced || 0} · Skipped: ${status.skipped || 0} · Errors: ${status.errors || 0}${status.lastError ? ' · ' + status.lastError : ''}${status.timestamp ? ' · ' + new Date(status.timestamp).toLocaleTimeString() : ''}`
                  : `❌ ${status.message}`}
              </div>
            );
          })()}

          {showGmailSetup && (
            <div style={{ marginTop: '1rem', background: 'rgba(0,0,0,0.18)', padding: '1rem', borderRadius: '0.5rem', border: '1px solid var(--glass-border)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.6rem' }}>
                <h4 style={{ margin: 0, fontSize: '0.82rem', color: '#10b981' }}>One-time Apps Script Setup (Low-Read Optimized):</h4>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ fontSize: '0.73rem', padding: '0.28rem 0.7rem', minHeight: 28 }}
                  onClick={async () => {
                    try {
                      const mod = await import('../../google-apps-script.js?raw');
                      await navigator.clipboard?.writeText(mod.default || '');
                      showBanner('📋 Latest google-apps-script.js copied — paste & Deploy new version in Apps Script!', 'success');
                    } catch {
                      showBanner('⚠️ Copy failed — please copy google-apps-script.js from repo.', 'warning');
                    }
                  }}
                >
                  Copy Updated Apps Script
                </button>
              </div>
              <ol style={{ fontSize: '0.76rem', color: 'var(--text-dim)', paddingLeft: '1.25rem', margin: 0, lineHeight: 1.65 }}>
                <li>Open your Google Sheet → <strong>Extensions → Apps Script</strong>, paste the latest <code>google-apps-script.js</code>, and click <strong>Deploy → Manage deployments → Edit → New version → Deploy</strong>.</li>
                <li>Run <code>setupSheets</code> once in Apps Script and copy <code>CRM_API_SECRET</code> from the Execution Log into the <strong>Apps Script API Secret</strong> field in the Google Sheets card above, then click <strong>Test &amp; Save</strong>.</li>
                <li>For unattended 5-minute background sync with Firestore Security Rules, run <code>configureFirestoreAuthUser('your-email', 'your-password')</code> once in Apps Script (use a Firebase Auth user without 2FA/TOTP if TOTP MFA is enabled on your main account).</li>
                <li>Your Firebase Project ID (<code>{activeConfig?.projectId || 'auto-detected'}</code>) and Seller Mobile sync <strong>automatically</strong> from this app into Apps Script whenever you test the Google Sheets URL, push data, or click <em>Sync Gmail Leads Now</em>.</li>
                <li>In Apps Script, select <code>testGmailParser</code> from the dropdown and click <strong>Run</strong> once to authorize <strong>Gmail</strong> + <strong>External Requests</strong> permissions, then select <code>installGmailSyncTrigger</code> and click <strong>Run</strong> once.</li>
              </ol>
            </div>
          )}
        </div>

        {/* Sales Team & Commissions Quick Card */}
        <div className="glass-card" style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', borderLeft: '4px solid #10b981' }}>
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <h3 style={{ marginBottom: '0.35rem', fontSize: '1rem', color: '#34d399', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Award size={18} /> Sales Team &amp; Commission Setup (Internal Only)
            </h3>
            <p style={{ margin: '0 0 0.6rem', fontSize: '0.78rem', color: 'var(--text-dim)', lineHeight: 1.5 }}>
              Add unlimited salespeople, optionally set commission %, pick a default rep, and track sales year-by-year. Never printed on customer invoices or PDFs.
            </p>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
              {getSalesTeamMembers(companySettings, invoiceHistory, leads, customers).filter(m => !m.isLegacy).map(m => (
                <span key={m.id || m.name} style={{ fontSize: '0.74rem', padding: '0.2rem 0.6rem', borderRadius: 999, background: `${m.color}1e`, color: m.color, border: `1px solid ${m.color}44`, fontWeight: 700, opacity: m.active === false ? 0.6 : 1 }}>
                  {m.name}{companySettings?.commissionEnabled !== false && (m.commissionPct || 0) > 0 ? ` · ${m.commissionPct}%` : ''}{m.active === false ? ' (Paused)' : ''}
                </span>
              ))}
              <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)', paddingLeft: 4 }}>
                Commission: <strong style={{ color: 'var(--text-main)' }}>{companySettings?.commissionEnabled === false ? 'Optional (Off)' : (companySettings?.commissionBasis === 'billed' ? 'Billed Total' : 'Collected Payment')}</strong>
              </span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setCurrentSection('commissions')}
            style={{ background: 'linear-gradient(135deg,#10b981,#0284c7)', border: 'none' }}
          >
            <Award size={15} /> Open Sales Team &amp; Commissions
          </button>
        </div>

        {/* Data Management */}
        <div className="glass-card" style={{ gridColumn: '1 / -1' }}>
          <h3 style={{ marginBottom: '1rem', fontSize: '1rem', color: 'var(--primary)' }}>Data Management</h3>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button className="btn btn-secondary" onClick={exportData}><Download size={14} /> Export Excel Report</button>
            
            <span className="desktop-only" style={{ borderLeft: '1px solid var(--glass-border)', height: '24px', margin: '0 0.25rem' }} />
            
            <button className="btn btn-primary" onClick={exportBackup} style={{ background: 'linear-gradient(135deg,#10b981,#059669)', border: 'none' }}>
              📥 Export Complete Backup (JSON)
            </button>
            
            <input 
              ref={importBackupRef} 
              type="file" 
              accept=".json" 
              style={{ display: 'none' }} 
              onChange={handleImportBackup} 
            />
            <button className="btn btn-secondary" onClick={() => importBackupRef.current?.click()}>
              📤 Import Complete Backup (JSON)
            </button>
            
            <span className="desktop-only" style={{ borderLeft: '1px solid var(--glass-border)', height: '24px', margin: '0 0.25rem' }} />
            
            <button className="btn btn-danger" onClick={clearLocalCache}><Trash2 size={14} /> Clear All Local Data</button>
          </div>
        </div>
      </div>

      {showMigration && <MigrationWizard onClose={() => setShowMigration(false)} />}
    </div>
  );
}
