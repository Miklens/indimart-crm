import { useState } from 'react';
import { Download, X, Share } from 'lucide-react';
import { usePwaInstall } from '../utils/pwaInstall';

const DISMISS_KEY = 'indimart_pwa_dismissed_at';
const DISMISS_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;

function wasRecentlyDismissed() {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && (Date.now() - ts) < DISMISS_COOLDOWN_MS;
  } catch {
    return false;
  }
}

export default function PwaInstallPrompt() {
  const { canPromptInstall, isInstalled, isIosSafari, promptInstall } = usePwaInstall();
  const [dismissed, setDismissed] = useState(() => wasRecentlyDismissed());

  const handleDismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* ignore */ }
  };

  if (isInstalled || dismissed || (!canPromptInstall && !isIosSafari)) {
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
          {canPromptInstall ? (
            'Add to home screen for full-screen mobile experience'
          ) : (
            <>
              Tap <Share size={12} style={{ color: 'var(--primary)' }} /> <strong>Share</strong> then <strong>Add to Home Screen</strong>
            </>
          )}
        </div>
      </div>
      {canPromptInstall && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={promptInstall}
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
