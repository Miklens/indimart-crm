import { describe, it, expect } from 'vitest';
import { isPwaStandalone, isIosSafariBrowser, vibrateTap, setThemeColorMeta } from '../pwaInstall';

describe('pwaInstall helpers', () => {
  it('safely handles non-browser Node environments without throwing', () => {
    expect(typeof isPwaStandalone()).toBe('boolean');
    expect(isIosSafariBrowser()).toBe(false);
    expect(() => vibrateTap(10)).not.toThrow();
    expect(() => setThemeColorMeta('dark')).not.toThrow();
  });
});
