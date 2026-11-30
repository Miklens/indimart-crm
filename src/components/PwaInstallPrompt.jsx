import { useState, useEffect } from 'react';
import { Download, X, Share } from 'lucide-react';

const SS_DISMISSED_KEY = 'indimart_pwa_prompt_dismissed';

function isStandaloneMode() {
  if (typeof window === 'undefined') return true;
  if (window.Capacitor?.isNativePlatform?.()) return true;
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator?.standalone === true
  );
}

function isIosSafari() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

export default function PwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [showIosGuide, setShowIosGuide] = useState(() => !isStandaloneMode() && isIosSafari());
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem(SS_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [installed, setInstalled] = useState(() => isStandaloneMode());

  useEffect(() => {
    if (installed) return;

    const onBeforeInstall = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    const onAppInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      setShowIosGuide(false);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, [installed]);

  const handleDismiss = () => {
    setDismissed(true);
    try { sessionStorage.setItem(SS_DISMISSED_KEY, '1'); } catch { /* ignore */ }
  };

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setInstalled(true);
    }
    setDeferredPrompt(null);
  };

  if (installed || dismissed || (!deferredPrompt && !showIosGuide)) {
    return null;
  }

  return (
    <div className="pwa-install-banner fade-in" role="region" aria-label="Install App">
      <div className="pwa-install-icon">IM</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 800, fontSize: '0.84rem', color: 'var(--text-main)' }}>
          Install IndiaMART CRM App
        </div>
        <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: 1, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {deferredPrompt ? (
            'Add to home screen for full-screen native experience'
          ) : (
            <>
              Tap <Share size={12} style={{ color: 'var(--primary)' }} /> <strong>Share</strong> then <strong>Add to Home Screen</strong>
            </>
          )}
        </div>
      </div>
      {deferredPrompt && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleInstallClick}
          style={{ padding: '0.45rem 0.85rem', minHeight: 34, fontSize: '0.76rem', borderRadius: '0.6rem' }}
        >
          <Download size={13} /> Install
        </button>
      )}
      <button
        type="button"
        className="btn-icon"
        onClick={handleDismiss}
        aria-label="Dismiss install banner"
        style={{ minWidth: 30, minHeight: 30 }}
      >
        <X size={15} />
      </button>
    </div>
  );
}
