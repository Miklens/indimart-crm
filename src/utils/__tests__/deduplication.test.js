import { describe, it, expect } from 'vitest';
import {
  normalizeDedupPhone,
  normalizeDateYmd,
  findDuplicateLeadInList,
  mergeLeadEnrichment,
} from '../deduplication';

describe('deduplication helpers', () => {
  it('normalizes Indian, prefixed, and international numbers while ignoring dummies', () => {
    expect(normalizeDedupPhone('+91 95912-16411')).toBe('9591216411');
    expect(normalizeDedupPhone('919591216411')).toBe('9591216411');
    expect(normalizeDedupPhone('0000000000')).toBe('');
    expect(normalizeDedupPhone('+971501234567')).toBe('971501234567');
  });

  it('normalizes DD-MM-YYYY and YYYY-MM-DD dates identically', () => {
    expect(normalizeDateYmd('11-12-2026')).toBe('2026-12-11');
    expect(normalizeDateYmd('2026-12-11')).toBe('2026-12-11');
    expect(normalizeDateYmd('2026-12-11T09:15:00.000Z')).toBe('2026-12-11');
  });

  it('catches IM568 + IM569 style duplicate across DD-MM-YYYY and Unknown Buyer', () => {
    const existing = [
      {
        id: 'IM568',
        date: '11-12-2026',
        customerName: 'R',
        contact: '9591216411',
        city: 'Bengaluru',
        product: 'IndiaMART Enquiry',
        status: 'New Enquiry',
        timestamp: new Date('2026-12-11T10:00:00').getTime(),
      },
    ];
    const incoming = {
      date: '12-12-2026',
      customerName: 'Unknown Buyer',
      contact: '9591216411',
      product: 'IndiaMART Enquiry',
      status: 'New Enquiry',
      timestamp: new Date('2026-12-12T10:00:00').getTime(),
    };
    const match = findDuplicateLeadInList(existing, incoming);
    expect(match?.id).toBe('IM568');

    const enriched = mergeLeadEnrichment(match, incoming);
    expect(enriched.customerName).toBe('R');
    expect(enriched.city).toBe('Bengaluru');
  });

  it('enriches Unknown Buyer when a duplicate arrives with a real name and product', () => {
    const existing = {
      id: 'IM600',
      date: '2026-12-12',
      customerName: 'Unknown Buyer',
      contact: '9876543210',
      product: 'IndiaMART Enquiry',
      city: '',
      status: 'New Enquiry',
    };
    const incoming = {
      customerName: 'GreenTech Agro',
      contact: '+91 9876543210',
      product: 'Humic Acid 98%',
      city: 'Pune',
      state: 'Maharashtra',
      orderValue: 12000,
    };
    const merged = mergeLeadEnrichment(existing, incoming);
    expect(merged.customerName).toBe('GreenTech Agro');
    expect(merged.product).toBe('Humic Acid 98%');
    expect(merged.city).toBe('Pune');
    expect(merged.orderValue).toBe(12000);
  });

  it('deduplicates open generic enquiries within 14 days but allows explicit Reorders', () => {
    const existing = [
      {
        id: 'IM400',
        date: '2026-12-01',
        customerName: 'Ravi',
        contact: '9876500000',
        product: 'IndiaMART Enquiry',
        status: 'New Enquiry',
        timestamp: new Date('2026-12-01T10:00:00').getTime(),
      },
    ];
    const followUpEnquiry = {
      date: '2026-12-10',
      customerName: 'Ravi',
      contact: '9876500000',
      product: 'IndiaMART Enquiry',
      timestamp: new Date('2026-12-10T10:00:00').getTime(),
    };
    expect(findDuplicateLeadInList(existing, followUpEnquiry)?.id).toBe('IM400');

    const explicitReorder = {
      ...followUpEnquiry,
      remarks: 'Reorder from IM400',
    };
    expect(findDuplicateLeadInList(existing, explicitReorder)).toBeNull();
  });

  it('deduplicates email-only leads without phone numbers within 72h', () => {
    const existing = [
      {
        id: 'IM501',
        date: '2026-12-11',
        contact: '0000000000',
        remarks: 'Email: buyer@example.com | Subject: Enquiry',
        timestamp: new Date('2026-12-11T10:00:00').getTime(),
      },
    ];
    const incoming = {
      date: '2026-12-12',
      contact: '0000000000',
      remarks: 'Email: buyer@example.com | Subject: Follow-up',
      timestamp: new Date('2026-12-12T10:00:00').getTime(),
    };
    expect(findDuplicateLeadInList(existing, incoming)?.id).toBe('IM501');
  });
});
