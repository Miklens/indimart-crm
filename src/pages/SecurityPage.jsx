import SecuritySettings from '../components/SecuritySettings';

export default function SecurityPage() {
  return (
    <div className="page-section">
      <div className="section-header">
        <h2 className="section-title">Security &amp; 2FA</h2>
      </div>
      <div className="settings-grid">
        <SecuritySettings />
      </div>
    </div>
  );
}
