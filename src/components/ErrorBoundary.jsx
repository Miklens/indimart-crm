import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { purgeAllSensitiveBrowserCaches } from '../utils/security';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error.',
    };
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', error, info);
  }

  handleReload = () => {
    window.location.reload();
  };

  handleResetAndReload = async () => {
    try {
      await purgeAllSensitiveBrowserCaches({ preserveSessionAuth: true });
    } catch { /* ignore */ }
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg-main, #070d18)',
        color: 'var(--text-main, #f8fafc)',
        padding: '1.5rem',
      }}>
        <div className="glass-card" style={{ maxWidth: 420, width: '100%', textAlign: 'center', padding: '2rem 1.5rem' }}>
          <div style={{
            width: 52, height: 52, borderRadius: '50%',
            background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.35)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            margin: '0 auto 1rem', color: '#f87171',
          }}>
            <AlertTriangle size={24} />
          </div>
          <h2 style={{ margin: '0 0 0.5rem', fontSize: '1.15rem', fontWeight: 800 }}>Something Went Wrong</h2>
          <p style={{ margin: '0 0 1.25rem', fontSize: '0.82rem', color: 'var(--text-dim, #94a3b8)', lineHeight: 1.5 }}>
            {this.state.errorMessage}
          </p>
          <div style={{ display: 'flex', gap: '0.65rem', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={this.handleReload}>
              <RefreshCw size={14} /> Reload App
            </button>
            <button type="button" className="btn btn-secondary" onClick={this.handleResetAndReload}>
              Reset Session &amp; Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
