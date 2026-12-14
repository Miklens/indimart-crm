import { useEffect, useRef } from 'react';

let nextToken = 1;
let ignorePopCount = 0;

/**
 * Consume synthetic back pops triggered when a modal closes from the UI
 * instead of hardware Back, preventing double-back navigation.
 */
export function consumeIgnoredPop() {
  if (ignorePopCount > 0) {
    ignorePopCount -= 1;
    return true;
  }
  return false;
}

/**
 * Push a browser history entry while a modal/overlay is open so Android
 * Back pops the modal instead of changing tabs or exiting the PWA.
 */
export function useModalBackHistory(isOpen, onBackClose) {
  const tokenRef = useRef(null);
  const onBackCloseRef = useRef(onBackClose);
  useEffect(() => {
    onBackCloseRef.current = onBackClose;
  }, [onBackClose]);

  useEffect(() => {
    if (!isOpen) return undefined;

    const token = `modal-${nextToken++}`;
    tokenRef.current = token;
    try {
      const curState =
        window.history.state && typeof window.history.state === 'object'
          ? window.history.state
          : { section: 'dashboard' };
      window.history.pushState({ ...curState, overlayModal: token }, '');
    } catch { /* ignore in restricted history contexts */ }

    const handleSystemBack = (e) => {
      if (typeof onBackCloseRef.current === 'function') {
        e.preventDefault();
        tokenRef.current = null;
        onBackCloseRef.current();
      }
    };
    window.addEventListener('app:system-back', handleSystemBack);

    return () => {
      window.removeEventListener('app:system-back', handleSystemBack);
      const pushedToken = tokenRef.current;
      tokenRef.current = null;
      try {
        if (pushedToken && window.history.state?.overlayModal === pushedToken) {
          ignorePopCount += 1;
          window.history.back();
        }
      } catch { /* ignore */ }
    };
  }, [isOpen]);

  const restoreOverlayHistory = () => {
    const token = tokenRef.current;
    if (!token) return;
    try {
      const curState =
        window.history.state && typeof window.history.state === 'object'
          ? window.history.state
          : { section: 'dashboard' };
      if (curState.overlayModal !== token) {
        window.history.pushState({ ...curState, overlayModal: token }, '');
      }
    } catch { /* ignore */ }
  };

  return restoreOverlayHistory;
}

const escapeStack = [];
let escapeListenerAttached = false;

function handleGlobalEscape(e) {
  if (e.key !== 'Escape' || escapeStack.length === 0) return;
  const top = escapeStack[escapeStack.length - 1];
  if (top && typeof top.onClose === 'function') {
    e.preventDefault();
    e.stopPropagation();
    top.onClose();
  }
}

/**
 * Register a modal on a LIFO stack so pressing Escape closes only the topmost open modal.
 */
export function useEscapeClose(isOpen, onClose) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const entry = { onClose: () => onCloseRef.current?.() };
    escapeStack.push(entry);
    if (!escapeListenerAttached && typeof document !== 'undefined') {
      document.addEventListener('keydown', handleGlobalEscape);
      escapeListenerAttached = true;
    }
    return () => {
      const idx = escapeStack.indexOf(entry);
      if (idx !== -1) escapeStack.splice(idx, 1);
      if (escapeStack.length === 0 && escapeListenerAttached && typeof document !== 'undefined') {
        document.removeEventListener('keydown', handleGlobalEscape);
        escapeListenerAttached = false;
      }
    };
  }, [isOpen]);
}
