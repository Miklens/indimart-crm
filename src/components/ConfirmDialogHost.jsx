import { useEffect, useState } from 'react';
import { AlertTriangle, HelpCircle, X } from 'lucide-react';
import { registerDialogHandler } from '../utils/dialogBus';
import { useEscapeClose } from '../hooks/useModalBackHistory';

export default function ConfirmDialogHost() {
  const [req, setReq] = useState(null);
  const [inputVal, setInputVal] = useState('');

  useEffect(() => {
    return registerDialogHandler((opts) => new Promise((resolve) => {
      setInputVal(opts.defaultValue || '');
      setReq({ ...opts, resolve });
    }));
  }, []);

  const closeWith = (val) => {
    if (!req) return;
    const { resolve } = req;
    setReq(null);
    resolve(val);
  };

  useEscapeClose(Boolean(req), () => closeWith(req?.mode === 'prompt' ? null : false));

  if (!req) return null;

  const isDanger = req.tone === 'danger' || /delete|clear|remove|reset|wipe/i.test(req.message || req.title || '');
  const title = req.title || (req.mode === 'prompt' ? 'Enter Value' : (isDanger ? 'Confirm Action' : 'Please Confirm'));

  return (
    <div
      className="modal-overlay"
      style={{ zIndex: 9999 }}
      onClick={e => e.target === e.currentTarget && closeWith(req.mode === 'prompt' ? null : false)}
    >
      <div className="modal-content" style={{ maxWidth: 420, padding: '1.25rem' }}>
        <div className="modal-header" style={{ marginBottom: '0.75rem' }}>
          <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 8, color: isDanger ? '#f87171' : 'var(--text-main)' }}>
            {isDanger ? <AlertTriangle size={18} style={{ color: '#ef4444' }} /> : <HelpCircle size={18} style={{ color: 'var(--primary)' }} />}
            <span>{title}</span>
          </h3>
          <button type="button" className="btn-icon" onClick={() => closeWith(req.mode === 'prompt' ? null : false)}>
            <X size={16} />
          </button>
        </div>

        <div style={{ fontSize: '0.86rem', color: 'var(--text-main)', lineHeight: 1.5, whiteSpace: 'pre-line', marginBottom: '1rem' }}>
          {req.message}
        </div>

        {req.mode === 'prompt' && (
          <input
            autoFocus
            value={inputVal}
            onChange={e => setInputVal(e.target.value)}
            placeholder={req.placeholder || ''}
            style={{ marginBottom: '1rem', width: '100%' }}
            onKeyDown={e => {
              if (e.key === 'Enter') closeWith(inputVal);
            }}
          />
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => closeWith(req.mode === 'prompt' ? null : false)}
          >
            {req.cancelLabel || 'Cancel'}
          </button>
          <button
            type="button"
            className={`btn ${isDanger ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => closeWith(req.mode === 'prompt' ? inputVal : true)}
          >
            {req.confirmLabel || (isDanger ? 'Confirm' : 'Yes, Continue')}
          </button>
        </div>
      </div>
    </div>
  );
}
