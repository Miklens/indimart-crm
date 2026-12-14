import { describe, it, expect } from 'vitest';
import { normalizeDeliveryStatus, getEffectiveLeadDeliveryStatus } from '../dataConfig';

describe('deliveryStatus helpers', () => {
  it('normalizes legacy and UI delivery status values consistently', () => {
    expect(normalizeDeliveryStatus('Material Reached')).toBe('Material Reached');
    expect(normalizeDeliveryStatus('Delivered')).toBe('Material Reached');
    expect(normalizeDeliveryStatus('Reached')).toBe('Material Reached');
    expect(normalizeDeliveryStatus('Material Dispatched')).toBe('Material Dispatched');
    expect(normalizeDeliveryStatus('In Transit')).toBe('Material Dispatched');
    expect(normalizeDeliveryStatus('Dispatched')).toBe('Material Dispatched');
    expect(normalizeDeliveryStatus('Converted')).toBe('Pending');
    expect(normalizeDeliveryStatus('')).toBe('Pending');
    expect(normalizeDeliveryStatus(undefined)).toBe('Pending');
  });

  it('resolves effective delivery status from lead fields or latest linked invoice', () => {
    expect(getEffectiveLeadDeliveryStatus({ id: 'IM025', status: 'Material Reached' }, [])).toBe('Material Reached');
    expect(getEffectiveLeadDeliveryStatus({ id: 'IM026', deliveryStatus: 'Material Dispatched', status: 'Won' }, [])).toBe('Material Dispatched');

    // Invoice reached while lead status remained 'Won'
    const lead = { id: 'IM496', status: 'Won' };
    const invoices = [
      { invoiceNumber: 'PI/26-27/IN142', createdAt: '2026-10-27T00:00:00Z', versions: [{ deliveryStatus: 'Pending' }] },
      { invoiceNumber: 'PI/26-27/IN149', createdAt: '2026-11-28T00:00:00Z', versions: [{ deliveryStatus: 'Material Reached' }] },
    ];
    expect(getEffectiveLeadDeliveryStatus(lead, invoices)).toBe('Material Reached');

    // Explicit Pending on lead overrides if invoice is also Pending
    expect(getEffectiveLeadDeliveryStatus({ id: 'IM500', deliveryStatus: 'Pending', status: 'Won' }, [
      { invoiceNumber: 'IN150', versions: [{ deliveryStatus: 'Pending' }] },
    ])).toBe('Pending');

    // Repeat customer with delivered invoice + newer Pending quote still retains Delivered status
    expect(getEffectiveLeadDeliveryStatus({ id: 'IM035', deliveryStatus: 'Pending', status: 'Won' }, [
      { invoiceNumber: 'PI/26-27/IN147', createdAt: '2026-11-12T00:00:00Z', versions: [{ deliveryStatus: 'Material Reached' }] },
      { invoiceNumber: 'PI/26-27/IN155', createdAt: '2026-12-14T00:00:00Z', versions: [{ deliveryStatus: 'Pending' }] },
    ])).toBe('Material Reached');

    // Repeat customer with a new active shipment prioritizes In Transit over older Delivered invoice
    expect(getEffectiveLeadDeliveryStatus({ id: 'IM035', deliveryStatus: 'Pending', status: 'Won' }, [
      { invoiceNumber: 'PI/26-27/IN147', createdAt: '2026-11-12T00:00:00Z', versions: [{ deliveryStatus: 'Material Reached' }] },
      { invoiceNumber: 'PI/26-27/IN148', createdAt: '2026-11-28T00:00:00Z', versions: [{ deliveryStatus: 'Material Dispatched' }] },
    ])).toBe('Material Dispatched');
  });
});
