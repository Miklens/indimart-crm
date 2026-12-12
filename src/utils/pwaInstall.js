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
