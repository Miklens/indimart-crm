import { useState, useEffect } from 'react';

let _deferredPrompt = null;
const _listeners = new Set();

function notifyAll() {
  _listeners.forEach((fn) => fn(_deferredPrompt));
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    _deferredPrompt = e;
    notifyAll();
  });
  window.addEventListener('appinstalled', () => {
    _deferredPrompt = null;
    notifyAll();
  });
}

export function isPwaStandalone() {
  if (typeof window === 'undefined') return true;
  if (window.Capacitor?.isNativePlatform?.()) return true;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator?.standalone === true
  );
}

export function isIosSafariBrowser() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

/**
 * Subtle native haptic tap on supported mobile devices.
 */
export function vibrateTap(ms = 8) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch { /* ignore */ }
}

/**
 * Sync <meta name="theme-color"> with active dark/light theme for mobile PWA status bar.
 */
export function setThemeColorMeta(theme) {
  if (typeof document === 'undefined') return;
  const color = theme === 'light' ? '#f4f7fa' : '#070d18';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', color);
}

/**
 * Request persistent storage so mobile OS never evicts offline Firestore IndexedDB cache.
 */
export async function ensurePersistentStorage() {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    const already = await navigator.storage.persisted?.();
    if (already) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/**
 * Activate a waiting Service Worker update cleanly.
 */
export function activatePendingSwUpdate(registration) {
  if (typeof window === 'undefined') return;
  const waiting = registration?.waiting;
  if (waiting) {
    let reloaded = false;
    navigator.serviceWorker?.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    });
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return;
  }
  window.location.reload();
}

/**
 * Gather live PWA offline readiness & storage diagnostics.
 */
export async function getPwaDiagnostics() {
  const isStandalone = isPwaStandalone();
  let swReady = false;
  let swVersion = '';
  let cachedAssetCount = 0;

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker.controller) {
      swReady = true;
      const status = await new Promise((resolve) => {
        const ch = new MessageChannel();
        const timer = setTimeout(() => resolve(null), 800);
        ch.port1.onmessage = (e) => {
          clearTimeout(timer);
          resolve(e.data || null);
        };
        navigator.serviceWorker.controller.postMessage({ type: 'GET_SW_STATUS' }, [ch.port2]);
      });
      if (status) {
        swVersion = status.version || '';
        cachedAssetCount = Number(status.cachedCount) || 0;
      }
    }
  } catch { /* ignore */ }

  let storageUsedMb = 0;
  let storageQuotaMb = 0;
  let isPersisted = false;
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      storageUsedMb = Math.round(((est.usage || 0) / (1024 * 1024)) * 10) / 10;
      storageQuotaMb = Math.round(((est.quota || 0) / (1024 * 1024)) * 10) / 10;
    }
    if (navigator.storage?.persisted) {
      isPersisted = Boolean(await navigator.storage.persisted());
    }
  } catch { /* ignore */ }

  return { isStandalone, swReady, swVersion, cachedAssetCount, storageUsedMb, storageQuotaMb, isPersisted };
}

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState(() => _deferredPrompt);
  const [installed, setInstalled] = useState(() => isPwaStandalone());

  useEffect(() => {
    const onPromptChange = (p) => setDeferredPrompt(p);
    const onInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
    };
    _listeners.add(onPromptChange);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      _listeners.delete(onPromptChange);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const promptInstall = async () => {
    if (!_deferredPrompt) return false;
    _deferredPrompt.prompt();
    const { outcome } = await _deferredPrompt.userChoice;
    _deferredPrompt = null;
    notifyAll();
    if (outcome === 'accepted') {
      setInstalled(true);
      return true;
    }
    return false;
  };

  return {
    canPromptInstall: Boolean(deferredPrompt) && !installed,
    isInstalled: installed,
    isIosSafari: isIosSafariBrowser(),
    promptInstall,
  };
}
