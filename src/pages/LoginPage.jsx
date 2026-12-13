import { useState, useEffect } from 'react';
import { Flame, Eye, EyeOff, LogIn, User, Lock, ShieldCheck } from 'lucide-react';
import { signInWithEmail, resolveFirebaseMfa, completeFirebaseTotpMfa, isFirebaseConfigured } from '../firebase';
import { localSignIn, setupLocalAccount, hasLocalAccount, getLockoutRemainingSeconds } from '../utils/localAuth';

export default function LoginPage({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lockSecs, setLockSecs] = useState(0);
  const [fbMfaResolver, setFbMfaResolver] = useState(null);
  const [fbMfaCode, setFbMfaCode] = useState('');

  const fbAvailable = isFirebaseConfigured();
  const needsLocalSetup = !fbAvailable && !hasLocalAccount();

  useEffect(() => {
    const timer = setInterval(() => {
      setLockSecs(getLockoutRemainingSeconds());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const friendlyFb = (code) => {
    const map = {
      'auth/invalid-credential': 'Invalid email or password.',
      'auth/user-not-found': 'Invalid email or password.',
      'auth/wrong-password': 'Invalid email or password.',
      'auth/invalid-email': 'Invalid email address.',
      'auth/user-disabled': 'This account has been disabled.',
      'auth/too-many-requests': 'Too many attempts. Try again later.',
      'auth/network-request-failed': 'Network error. Check your connection.',
    };
    return map[code] || 'Sign in failed. Try again.';
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (fbAvailable && fbMfaResolver) {
      setLoading(true);
      try {
        const totpHint = fbMfaResolver.hints?.find(h => h.factorId === 'totp') || fbMfaResolver.hints?.[0];
        const user = await completeFirebaseTotpMfa(fbMfaResolver, totpHint?.uid, fbMfaCode);
        setFbMfaResolver(null);
        setFbMfaCode('');
        onLogin(user);
      } catch (err) {
        setError(friendlyFb(err.code));
      } finally {
        setLoading(false);
      }
      return;
    }

    const cleanUser = username.trim();
    if (!cleanUser) {
      setError(fbAvailable ? 'Enter your authorized email.' : 'Enter your username.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }

    if (fbAvailable) {
      if (!cleanUser.includes('@')) {
        setError('Please sign in with your Firebase account email.');
        return;
      }
      setLoading(true);
      try {
        const user = await signInWithEmail(cleanUser, password);
        setPassword('');
        onLogin(user);
      } catch (err) {
        setPassword('');
        if (err.code === 'auth/multi-factor-auth-required') {
          try {
            setFbMfaResolver(resolveFirebaseMfa(err));
            setError('');
          } catch {
            setError('Multi-factor verification required.');
          }
        } else {
          setError(friendlyFb(err.code));
        }
      } finally {
        setLoading(false);
      }
      return;
    }

    // Local session-only auth (only when Firebase is not configured)
    setLoading(true);
    try {
      if (needsLocalSetup) {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
        const res = await setupLocalAccount(cleanUser, password);
        if (res.ok) {
          setPassword('');
          setConfirmPassword('');
          onLogin(res.user);
        } else {
          setError(res.error);
        }
      } else {
        const result = await localSignIn(cleanUser, password);
        setPassword('');
        if (result.ok) {
          onLogin(result.user);
        } else {
          setLockSecs(getLockoutRemainingSeconds());
          setError(result.error);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ height: '100dvh', width: '100%', overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', background: 'var(--bg-main)', padding: 'calc(1rem + env(safe-area-inset-top)) 1rem calc(1.5rem + env(safe-area-inset-bottom))', boxSizing: 'border-box' }}>
      <div style={{ width: '100%', maxWidth: 400, margin: 'auto', background: 'var(--bg-card)', border: '1px solid var(--glass-border)', borderRadius: '1.25rem', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.4)' }}>

        {/* Header */}
        <div style={{ background: 'linear-gradient(135deg,#0f172a 0%,#1e3a5f 100%)', padding: '2rem 2rem 1.5rem', textAlign: 'center', borderBottom: '1px solid rgba(16,185,129,0.15)' }}>
          <div style={{ width: 56, height: 56, borderRadius: '50%', background: 'linear-gradient(135deg,#f59e0b,#ef4444)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem', boxShadow: '0 0 24px rgba(245,158,11,0.35)' }}>
            <Flame size={28} color="#fff" />
          </div>
          <h1 style={{ fontSize: '1.4rem', fontWeight: 800, margin: 0, color: '#f1f5f9' }}>Indimart CRM</h1>
          <p style={{ color: '#94a3b8', fontSize: '0.8rem', marginTop: 4 }}>
            {needsLocalSetup ? 'Create a strong session admin password' : 'Protected Sign In'}
          </p>
        </div>

        <div style={{ padding: '1.5rem 2rem 2rem' }}>
          <form onSubmit={handleSubmit} autoComplete="off" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <User size={12} />
                {fbAvailable ? 'Email' : 'Username'}
                {fbAvailable && (
                  <span style={{ marginLeft: 'auto', fontSize: '0.68rem', background: 'rgba(16,185,129,0.15)', color: '#10b981', padding: '1px 7px', borderRadius: 999, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 3 }}>
                    <ShieldCheck size={10} /> Firebase Auth
                  </span>
                )}
              </label>
              <input
                type={fbAvailable ? 'email' : 'text'}
                value={username}
                onChange={e => { setUsername(e.target.value); setError(''); }}
                placeholder={fbAvailable ? 'you@company.com' : 'admin'}
                required
                autoFocus
                autoComplete={fbAvailable ? 'email' : 'username'}
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Lock size={12} /> Password</label>
              <div style={{ display: 'flex' }}>
                <input
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required={!fbMfaResolver}
                  disabled={Boolean(fbMfaResolver)}
                  autoComplete={needsLocalSetup ? 'new-password' : 'current-password'}
                  style={{ flex: 1, borderRadius: '0.5rem 0 0 0.5rem', borderRight: 'none' }}
                />
                <button
                  type="button"
                  onClick={() => setShowPw(x => !x)}
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                  style={{ padding: '0 0.75rem', background: 'var(--bg-input)', border: '1px solid var(--glass-border)', borderLeft: 'none', borderRadius: '0 0.5rem 0.5rem 0', cursor: 'pointer', color: 'var(--text-dim)' }}
                >
                  {showPw ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>

            {needsLocalSetup && (
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Lock size={12} /> Confirm Password</label>
                <input
                  type={showPw ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  placeholder="Min 10 chars, upper, lower, digit, symbol"
                  required
                  autoComplete="new-password"
                />
              </div>
            )}

            {fbMfaResolver && (
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}><ShieldCheck size={12} /> Firebase MFA Code</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={fbMfaCode}
                  onChange={e => setFbMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit Authenticator Code"
                  required
                  autoFocus
                />
              </div>
            )}

            {error && (
              <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '0.5rem', padding: '0.6rem 0.9rem', fontSize: '0.82rem', color: '#f87171' }}>
                {error}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={loading || lockSecs > 0}
              style={{ padding: '0.75rem', fontSize: '0.9rem', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
            >
              {loading
                ? 'Verifying...'
                : lockSecs > 0
                  ? `Locked (${lockSecs}s)`
                  : <><LogIn size={16} /> {needsLocalSetup ? 'Create Protected Session' : 'Sign In'}</>}
            </button>

            <div style={{ textAlign: 'center', fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: '0.25rem' }}>
              🔒 Zero-cache mode active · Configurable auto-lock &amp; 2FA protection
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
