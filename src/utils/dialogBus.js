// Lightweight promise-based in-app dialog bus replacing native window.confirm / window.prompt / window.alert
let activeHandler = null;

export function registerDialogHandler(fn) {
  activeHandler = fn;
  return () => {
    if (activeHandler === fn) activeHandler = null;
  };
}

/**
 * Show an in-app confirmation modal. Resolves to `true` (confirmed) or `false` (cancelled).
 */
export function appConfirm(options) {
  const opts = typeof options === 'string' ? { message: options } : (options || {});
  if (activeHandler) {
    return activeHandler({ mode: 'confirm', ...opts });
  }
  // Fallback for non-DOM test environments
  return Promise.resolve(false);
}

/**
 * Show an in-app input prompt modal. Resolves to trimmed string or `null` if cancelled.
 */
export function appPrompt(options) {
  const opts = typeof options === 'string' ? { message: options } : (options || {});
  if (activeHandler) {
    return activeHandler({ mode: 'prompt', ...opts });
  }
  return Promise.resolve(null);
}
