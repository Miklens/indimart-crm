import { normalizeContact } from './dataConfig';

export const DEFAULT_SALES_TEAM = [
  { id: 'rep_1', name: 'Sales Person 1', commissionPct: 0, color: '#10b981', active: true },
  { id: 'rep_2', name: 'Sales Person 2', commissionPct: 0, color: '#38bdf8', active: true },
];

export const DEFAULT_SETTINGS = {
  name: '', gst: '', companyGst: '', vat: '', cst: '', pan: '',
  state: '', address: '', email: '', mobile: '',
  bankName: '', accNo: '', branch: '', ifsc: '', upiId: '', upiMode: 'personal', paymentQr: '', logo: '',
  invoicePrefix: '', invoiceFormat: 'standard', seal: '',
  invoiceFinYear: 'auto', invoiceStartNumber: '',
  salesTeam: DEFAULT_SALES_TEAM,
  commissionEnabled: true,
  commissionBasis: 'collected',
  defaultSalesPerson: '',
};

/**
 * Normalize invoice history records from Firestore / Google Sheets into a consistent versioned structure.
 */
export function sanitizeInvoiceNumbers(history) {
  const fix = str => {
    if (!str) return str;
    const customMatches = [...str.matchAll(/([A-Z]+\/\d{2}-\d{2}\/I?N?\d+)/gi)];
    if (customMatches.length > 1) {
      const prefix = customMatches[0][1].match(/^([A-Z]+\/\d{2}-\d{2}\/)/i)?.[1] || '';
      const lastSeg = customMatches[customMatches.length - 1][1];
      const lastNum = lastSeg.match(/(\d+)$/)?.[1] || '';
      return prefix + 'IN' + lastNum;
    }
    const stdMatches = [...str.matchAll(/IN(\d+)/gi)];
    if (stdMatches.length > 1) return 'IN' + stdMatches[stdMatches.length - 1][1];
    return str;
  };

  const parseItems = (raw) => {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try { return JSON.parse(raw); } catch { return []; }
  };

  const parseVersions = (raw) => {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  return history.map(inv => {
    const fixedNum = fix(inv.invoiceNumber);
    const rawVersions = parseVersions(inv.versions);

    if (!Array.isArray(rawVersions) || rawVersions.length === 0) {
      const versionEntry = {
        invoiceNumber: fixedNum,
        invoiceDate: inv.invoiceDate || inv.date || '',
        items: parseItems(inv.items),
        totalAmount: parseFloat(inv.totalAmount) || 0,
        otherCharges: parseFloat(inv.otherCharges) || 0,
        roundOff: parseFloat(inv.roundOff) || 0,
        receivedAmount: parseFloat(inv.receivedAmount) || 0,
        paymentStatus: inv.paymentStatus || 'Pending',
        status: inv.status || 'Pending',
        version: 1,
        createdAt: inv.createdAt || new Date().toISOString(),
        id: inv.id || inv.invoiceNumber,
        consigneeName: inv.consigneeName || inv.customerName || '',
        consigneeAddr: inv.consigneeAddr || (inv.customerCity ? `${inv.customerCity}${inv.customerState ? ', ' + inv.customerState : ''}` : ''),
        consigneeState: inv.consigneeState || inv.customerState || '',
        consigneeMob: inv.consigneeMob || inv.customerContact || '',
        consigneeGst: inv.consigneeGst || inv.customerGst || '-',
      };
      return {
        ...inv,
        invoiceNumber: fixedNum,
        customerName: inv.customerName || '',
        customerContact: normalizeContact(inv.customerContact || inv.contact || ''),
        customerGst: inv.customerGst || inv.gst || '',
        customerCity: inv.customerCity || inv.city || '',
        customerState: inv.customerState || inv.state || '',
        leadId: inv.leadId || '',
        latestVersion: 1,
        consigneeName: inv.consigneeName || inv.customerName || '',
        consigneeAddr: inv.consigneeAddr || (inv.customerCity ? `${inv.customerCity}${inv.customerState ? ', ' + inv.customerState : ''}` : ''),
        consigneeState: inv.consigneeState || inv.customerState || '',
        consigneeMob: inv.consigneeMob || inv.customerContact || '',
        consigneeGst: inv.consigneeGst || inv.customerGst || '-',
        items: versionEntry.items,
        totalAmount: versionEntry.totalAmount,
        otherCharges: versionEntry.otherCharges,
        roundOff: versionEntry.roundOff,
        receivedAmount: versionEntry.receivedAmount,
        paymentStatus: versionEntry.paymentStatus,
        status: versionEntry.status,
        deliveryStatus: inv.deliveryStatus || 'Converted',
        createdAt: inv.createdAt || versionEntry.createdAt || new Date().toISOString(),
        updatedAt: inv.updatedAt || new Date().toISOString(),
        versions: [versionEntry],
      };
    }

    const fixedVersions = rawVersions.map((v, idx) => {
      const isLast = idx === rawVersions.length - 1;
      const resolvedVerLeadId = (isLast && inv.leadId !== undefined) ? inv.leadId : v.leadId;
      return {
        ...v,
        ...(resolvedVerLeadId !== undefined ? { leadId: resolvedVerLeadId } : {}),
        invoiceNumber: fixedNum,
        version: v.version || idx + 1,
        items: parseItems(v.items),
      };
    });
    const latest = fixedVersions[fixedVersions.length - 1];
    return {
      ...inv,
      invoiceNumber: fixedNum,
      customerName: latest.customerName ?? inv.customerName ?? '',
      customerContact: normalizeContact(latest.customerContact ?? inv.customerContact ?? inv.contact ?? ''),
      customerGst: latest.customerGst ?? inv.customerGst ?? '',
      customerCity: latest.customerCity ?? inv.customerCity ?? '',
      customerState: latest.customerState ?? inv.customerState ?? '',
      leadId: (inv.leadId !== undefined ? inv.leadId : latest.leadId) ?? '',
      consigneeName: latest.consigneeName ?? inv.consigneeName ?? '',
      consigneeAddr: latest.consigneeAddr ?? inv.consigneeAddr ?? '',
      consigneeState: latest.consigneeState ?? inv.consigneeState ?? '',
      consigneeMob: latest.consigneeMob ?? inv.consigneeMob ?? '',
      consigneeGst: latest.consigneeGst ?? inv.consigneeGst ?? '',
      companyName: latest.companyName ?? inv.companyName ?? '',
      companyAddress: latest.companyAddress ?? inv.companyAddress ?? '',
      companyGst: latest.companyGst ?? inv.companyGst ?? '',
      companyMobile: latest.companyMobile ?? inv.companyMobile ?? '',
      companyEmail: latest.companyEmail ?? inv.companyEmail ?? '',
      companyBankName: latest.companyBankName ?? inv.companyBankName ?? '',
      companyAccNo: latest.companyAccNo ?? inv.companyAccNo ?? '',
      companyBranch: latest.companyBranch ?? inv.companyBranch ?? '',
      companyIfsc: latest.companyIfsc ?? inv.companyIfsc ?? '',
      companyVat: latest.companyVat ?? inv.companyVat ?? '',
      companyCst: latest.companyCst ?? inv.companyCst ?? '',
      companyPan: latest.companyPan ?? inv.companyPan ?? '',
      deliveryNote: latest.deliveryNote ?? inv.deliveryNote ?? '',
      paymentTerms: latest.paymentTerms ?? inv.paymentTerms ?? '',
      supplierRef: latest.supplierRef ?? inv.supplierRef ?? '',
      otherRef: latest.otherRef ?? inv.otherRef ?? '',
      buyerOrderNo: latest.buyerOrderNo ?? inv.buyerOrderNo ?? '',
      buyerOrderDate: latest.buyerOrderDate ?? inv.buyerOrderDate ?? '',
      despatchedThrough: latest.despatchedThrough ?? inv.despatchedThrough ?? '',
      destination: latest.destination ?? inv.destination ?? '',
      termsOfDelivery: latest.termsOfDelivery ?? inv.termsOfDelivery ?? '',
      invoiceDate: latest.invoiceDate ?? inv.invoiceDate ?? '',
      items: latest.items || [],
      totalAmount: parseFloat(latest.totalAmount) || 0,
      otherCharges: parseFloat(latest.otherCharges) || 0,
      roundOff: parseFloat(latest.roundOff) || 0,
      receivedAmount: parseFloat(latest.receivedAmount) || 0,
      paymentStatus: latest.paymentStatus || 'Pending',
      status: latest.status || 'Pending',
      salesPerson: latest.salesPerson ?? inv.salesPerson ?? '',
      deliveryStatus: latest.deliveryStatus ?? inv.deliveryStatus ?? 'Converted',
      cashflowEntries: Array.isArray(inv.cashflowEntries) ? inv.cashflowEntries : [],
      versions: fixedVersions,
      latestVersion: fixedVersions.length,
      createdAt: inv.createdAt ?? latest.createdAt ?? '',
      updatedAt: inv.updatedAt ?? latest.createdAt ?? '',
    };
  });
}
