import { X } from 'lucide-react';
import { useApp } from '../context/AppContext';

export default function SyncBanner() {
  const { syncBanner, clearBanner } = useApp();
  if (!syncBanner) return null;
  return (
    <div className={`sync-banner ${syncBanner.type}`} role="status">
      <span style={{ flex: 1, minWidth: 0 }}>{syncBanner.msg}</span>
      <button
        type="button"
        onClick={clearBanner}
        aria-label="Dismiss notification"
        style={{
          background: 'transparent', border: 'none', color: 'inherit',
          opacity: 0.75, cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', flexShrink: 0,
        }}
      >
        <X size={15} />
      </button>
    </div>
  );
}
