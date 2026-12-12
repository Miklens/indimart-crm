import { describe, it, expect } from 'vitest';
import {
  sanitizeJsonObject,
  isValidAppsScriptUrl,
  isValidFirebaseConfig,
  sanitizeSpreadsheetCell,
  escapeHtml,
} from '../security';

describe('security utilities', () => {
  it('strips prototype-pollution keys and enforces nesting bound', () => {
    const payload = JSON.parse('{"name":"Test","__proto__":{"polluted":true},"nested":{"constructor":"bad","ok":1}}');
    const cleaned = sanitizeJsonObject(payload);
    expect(cleaned.name).toBe('Test');
    expect(cleaned.nested.ok).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(cleaned.nested, 'constructor')).toBe(false);
    expect(({}).polluted).toBeUndefined();
  });

  it('validates official Apps Script HTTPS URLs only', () => {
    expect(isValidAppsScriptUrl('https://script.google.com/macros/s/abc/exec')).toBe(true);
    expect(isValidAppsScriptUrl('https://script.googleusercontent.com/macros/echo')).toBe(true);
    expect(isValidAppsScriptUrl('http://script.google.com/macros/s/abc/exec')).toBe(false);
    expect(isValidAppsScriptUrl('https://evil.example.com/exec')).toBe(false);
    expect(isValidAppsScriptUrl('javascript:alert(1)')).toBe(false);
  });

  it('validates Firebase web config structure strictly', () => {
    expect(
      isValidFirebaseConfig({
        apiKey: 'AIzaSyTestKey1234567890abcd',
        projectId: 'miklens-indiamart-tracker',
        appId: '1:1234567890:web:abcdef123456',
      })
    ).toBe(true);
    expect(isValidFirebaseConfig({ apiKey: 'short', projectId: 'Bad_ID!', appId: 'invalid' })).toBe(false);
  });

  it('neutralizes spreadsheet formula injection while keeping numbers numeric', () => {
    expect(sanitizeSpreadsheetCell('=CMD("calc")')).toBe('\'=CMD("calc")');
    expect(sanitizeSpreadsheetCell('+1234')).toBe("'+1234");
    expect(sanitizeSpreadsheetCell('-100')).toBe("'-100");
    expect(sanitizeSpreadsheetCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeSpreadsheetCell(420.5)).toBe(420.5);
    expect(sanitizeSpreadsheetCell('Normal Text')).toBe('Normal Text');
  });

  it('escapes HTML special characters safely', () => {
    expect(escapeHtml('<script>"alert(\'x\')&</script>')).toBe(
      '&lt;script&gt;&quot;alert(&#39;x&#39;)&amp;&lt;/script&gt;'
    );
  });
});
