import { useApp } from '../context/AppContext';

export default function SyncBanner() {
  const { syncBanner } = useApp();
  if (!syncBanner) return null;
  return (
    <div className={`sync-banner ${syncBanner.type}`} role="status">
      {syncBanner.msg}
    </div>
  );
}
