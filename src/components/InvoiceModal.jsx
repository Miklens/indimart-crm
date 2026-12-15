import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { X, Printer, Save, Edit3, Download, FileDown, MessageCircle, Tag, SlidersHorizontal, UserCheck } from 'lucide-react';
import QRCode from 'qrcode';
import { useApp } from '../context/AppContext';
import { useEscapeClose } from '../hooks/useModalBackHistory';
import { numberToWords, formatDate, getWhatsAppLink } from '../utils/dataConfig';
import { resolveClientProductPrice, findCustomerProfile } from '../utils/customerPricing';
import { getSalesTeamMembers, getSalesPersonColor } from '../utils/salesTeam';
import SalesPersonPromptModal from './SalesPersonPromptModal';
import { sanitizeSpreadsheetCell, safeOpenExternalUrl } from '../utils/security';
import { downloadBlobFile, shareOrDownloadBlobFile } from '../utils/exportReports';

const CE = ({ id, style, children, onBlur }) => (
  <span id={id} contentEditable suppressContentEditableWarning onBlur={onBlur} style={{ outline: 'none', whiteSpace: 'pre-wrap', ...style }}>
    {children}
  </span>
);

export default function InvoiceModal(props) {
  const {
    leadId: leadIdProp,
    lead: leadObjProp,
    editInvoice,
    duplicateFrom,
    isDuplicate: isDupProp,
    initialItems: itemsProp1,
    initialProducts: itemsProp2,
    onClose,
  } = props;

  const { leads, customers, invoiceHistory, products, companySettings: c, saveInvoiceToHistory, getNextInvoiceNumber, showBanner } = useApp();
  useEscapeClose(true, onClose);

  // ── Unified prop resolution (handles all calling patterns across Leads, Invoices, LeadDetails, Customer360) ──
  const isDuplicate = isDupProp || !!duplicateFrom;
  const targetLeadId = leadIdProp || (leadObjProp && !leadObjProp.invoiceNumber ? leadObjProp.id : null) || props.invoice?.leadId || editInvoice?.leadId;
  const lead = (leadObjProp && !leadObjProp.invoiceNumber) 
    ? leadObjProp 
    : (targetLeadId ? leads.find(l => l.id === targetLeadId) : null);

  // Live lookup from invoiceHistory to reactively get latest versions when saved
  const targetInvNo = props.invoice?.invoiceNumber || editInvoice?.invoiceNumber || duplicateFrom?.invoiceNumber || (leadObjProp?.invoiceNumber ? leadObjProp.invoiceNumber : null);
  const liveInv = targetInvNo ? invoiceHistory.find(i => i.invoiceNumber === targetInvNo) : null;
  const inv = isDuplicate ? (duplicateFrom || props.invoice || editInvoice) : (liveInv || props.invoice || editInvoice || (leadObjProp?.invoiceNumber ? leadObjProp : null));

  const allVersions = useMemo(() => {
    if (!inv) return [];
    if (inv.versions && Array.isArray(inv.versions) && inv.versions.length > 0) return inv.versions;
    return [inv];
  }, [inv]);

  const initialVIdx = props.initialVersion !== undefined 
    ? props.initialVersion 
    : (props.editInvoice?.initialVersion !== undefined 
        ? props.editInvoice.initialVersion 
        : (allVersions.length > 0 ? allVersions.length - 1 : 0));
  const [selectedVersionIdx, setSelectedVersionIdx] = useState(initialVIdx);
  const activeVersion = allVersions[selectedVersionIdx] || allVersions[allVersions.length - 1] || inv;
  const latest = allVersions[allVersions.length - 1] || inv;

  const itemsFromProps = itemsProp1 || itemsProp2 || (leadObjProp?.productList?.length ? leadObjProp.productList : null);
  const hasSavedVersion = !!(activeVersion && (allVersions.length > 0 || activeVersion.items?.length));

  // Customer / Lead details fallback (enriched with stored Customer Profile GST, address, city, state)
  const cust = useMemo(() => {
    const rawContact = lead
      ? (lead.contact || lead.mobile || lead.phone || '')
      : (activeVersion?.customerContact || latest?.customerContact || inv?.customerContact || inv?.contact || '');
    const rawName = lead
      ? (lead.customerName || '')
      : (activeVersion?.customerName || latest?.customerName || inv?.customerName || '');
    const storedProfile = findCustomerProfile(customers, { contact: rawContact, customerName: rawName, lead });

    if (lead) {
      return {
        customerName: storedProfile?.customerName || lead.customerName || '',
        contact: rawContact || storedProfile?.contact || '',
        gst: (lead.gst && lead.gst !== '-' ? lead.gst : '') || (lead.customerGst && lead.customerGst !== '-' ? lead.customerGst : '') || storedProfile?.gst || '',
        city: lead.city || storedProfile?.city || '',
        state: lead.state || storedProfile?.state || '',
        address: lead.address || storedProfile?.address || '',
        id: lead.id || '',
      };
    }
    if (inv) {
      return {
        customerName: rawName || storedProfile?.customerName || '',
        contact: rawContact || storedProfile?.contact || '',
        gst: activeVersion?.customerGst || latest?.customerGst || inv.customerGst || inv.gst || storedProfile?.gst || '',
        city: activeVersion?.customerCity || latest?.customerCity || inv.customerCity || inv.city || storedProfile?.city || '',
        state: activeVersion?.customerState || latest?.customerState || inv.customerState || inv.state || storedProfile?.state || '',
        address: activeVersion?.consigneeAddr || latest?.consigneeAddr || inv.consigneeAddr || storedProfile?.address || '',
        id: inv.leadId || '',
      };
    }
    return {};
  }, [lead, inv, activeVersion, latest, customers]);

  // Resolve items for invoice
  const resolvedItems = useMemo(() => {
    // 1. Initial items passed from ProductPicker or props
    if (itemsFromProps?.length) {
      const real = itemsFromProps.filter(it => it && (it.name?.trim() || (parseFloat(it.price) || 0) > 0));
      if (real.length) {
        return real.map(it => {
          let price = parseFloat(it.price) || 0;
          let gst = String(it.gst || '5').replace('%', '');
          let hsn = it.hsn || '';
          let unit = it.unit || 'Ltr';
          if (price <= 0 && it.name?.trim()) {
            const resolved = resolveClientProductPrice({
              productName: it.name,
              linkedProduct: it.linkedProduct || lead?.linkedProduct || '',
              lead: lead || { contact: cust.contact, customerName: cust.customerName },
              customers,
              leads,
              invoiceHistory,
              products,
            });
            if (resolved.price > 0) price = resolved.price;
            if (!hsn && resolved.hsn) hsn = resolved.hsn;
            if (!it.gst && resolved.gst) gst = resolved.gst;
            if (!it.unit && resolved.unit) unit = resolved.unit;
          }
          return {
            name: it.name || '',
            qty: parseFloat(it.qty) || 1,
            price,
            gst,
            hsn,
            unit,
          };
        });
      }
    }

    // 2. Existing saved invoice items
    const versionItems = activeVersion?.items || latest?.items;
    if (versionItems?.length) {
      const real = versionItems.filter(it => it && (it.name?.trim() || (parseFloat(it.price) || 0) > 0));
      if (real.length) {
        return real.map(it => ({
          name: it.name || '',
          qty: parseFloat(it.qty) || 1,
          price: parseFloat(it.price) || 0,
          gst: String(it.gst || '5').replace('%', ''),
          hsn: it.hsn || '',
          unit: it.unit || 'Ltr',
        }));
      }
    }

    // 3. From lead productList or product
    const rawList = (lead?.productList?.length)
      ? lead.productList
      : lead?.product?.trim()
        ? [{ name: lead.product.trim(), price: parseFloat(lead.orderValue) || 0, qty: parseFloat(lead.qty) || 1, hsn: lead.hsn || '', gst: '5', unit: 'Ltr' }]
        : [];

    const mapped = rawList.map(item => {
      const resolved = resolveClientProductPrice({
        productName: item.name,
        linkedProduct: item.linkedProduct || lead?.linkedProduct || '',
        lead: lead || { contact: cust.contact, customerName: cust.customerName },
        customers,
        leads,
        invoiceHistory,
        products,
      });
      const rawPrice = parseFloat(item.price) || 0;
      const finalPrice = rawPrice > 0 ? rawPrice : (resolved.price || 0);
      const gstVal = item.gst || resolved.gst || '5';
      const hsnVal = item.hsn || resolved.hsn || '';
      const unitVal = item.unit || resolved.unit || 'Ltr';
      return {
        name: item.name || '',
        qty: parseFloat(item.qty) || 1,
        price: finalPrice,
        gst: String(gstVal).replace('%', ''),
        hsn: hsnVal,
        unit: unitVal,
      };
    }).filter(it => it.name?.trim() || it.price > 0);

    return mapped.length ? mapped : [{ name: '', qty: 1, price: 0, gst: '5', hsn: '', unit: 'Ltr' }];
  }, [itemsFromProps, activeVersion?.items, latest, lead, cust.contact, cust.customerName, customers, leads, invoiceHistory, products]);

  // Editable items state
  const [rawItems, setRawItems] = useState(resolvedItems);
  const [invNo, setInvNo] = useState(() => (isDuplicate ? '' : (activeVersion?.invoiceNumber || latest?.invoiceNumber || inv?.invoiceNumber || '')));
  const [invDate, setInvDate] = useState(() => activeVersion?.invoiceDate || latest?.invoiceDate || formatDate(new Date()));

  // Fetch new invoice number if empty
  useEffect(() => {
    if (invNo) return;
    let cancelled = false;
    getNextInvoiceNumber().then(num => {
      if (!cancelled && num) setInvNo(num);
    });
    return () => { cancelled = true; };
  }, [invNo, getNextInvoiceNumber]);

  const [isDirty, setIsDirty] = useState(!inv || isDuplicate);
  const markDirty = () => setIsDirty(true);

  const updateItem = (idx, field, val) => {
    setIsDirty(true);
    setRawItems(prev => prev.map((it, i) => {
      if (i !== idx) return it;
      const next = { ...it, [field]: val };
      if (field === 'name' && String(val || '').trim()) {
        const resolved = resolveClientProductPrice({
          productName: val,
          lead: lead || { contact: cust.contact, customerName: cust.customerName },
          customers,
          leads,
          invoiceHistory,
          products,
        });
        if (resolved.source !== 'none') {
          if (!(parseFloat(next.price) > 0) && resolved.price > 0) next.price = resolved.price;
          if (!next.hsn && resolved.hsn) next.hsn = resolved.hsn;
          if ((!next.gst || next.gst === '5') && resolved.gst) next.gst = resolved.gst;
          if ((!next.unit || next.unit === 'Ltr') && resolved.unit) next.unit = resolved.unit;
        }
      }
      return next;
    }));
  };
  const addItem = () => {
    setIsDirty(true);
    setRawItems(prev => [...prev, { name: '', qty: 1, price: 0, gst: '5', hsn: '', unit: 'Ltr' }]);
  };
  const removeItem = (idx) => {
    setIsDirty(true);
    setRawItems(prev => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const [freight, setFreight] = useState(() => activeVersion?.otherCharges ?? latest?.otherCharges ?? 0);
  const [freightGst, setFreightGst] = useState(() => String(activeVersion?.freightGst ?? latest?.freightGst ?? '0'));
  const [upiQrUrl, setUpiQrUrl] = useState('');
  const [roundOffOverride, setRoundOffOverride] = useState(null);
  const hasRealItems = rawItems.some(it => it.name?.trim());
  const [editMode, setEditMode] = useState(!hasRealItems);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [sharingPdf, setSharingPdf] = useState(false);
  const [sharePrompt, setSharePrompt] = useState(false);
  const autoShareTriggeredRef = useRef(false);
  const autoShareRequested = Boolean(props.autoSharePdf || props.editInvoice?.autoSharePdf);

  // Buyer state
  const [buyerName, setBuyerName] = useState(() => activeVersion?.customerName || latest?.customerName || inv?.customerName || cust.customerName || '');
  const [buyerContact, setBuyerContact] = useState(() => activeVersion?.customerContact || latest?.customerContact || inv?.customerContact || cust.contact || '');
  const [buyerGst, setBuyerGst] = useState(() => activeVersion?.customerGst || latest?.customerGst || inv?.customerGst || cust.gst || '-');
  const [buyerCity, setBuyerCity] = useState(() => activeVersion?.customerCity || latest?.customerCity || inv?.customerCity || cust.city || '');
  const [buyerState, setBuyerState] = useState(() => activeVersion?.customerState || latest?.customerState || inv?.customerState || cust.state || '');

  // Consignee state
  const [consigneeName, setConsigneeName] = useState(() => activeVersion?.consigneeName || latest?.consigneeName || inv?.consigneeName || buyerName || cust.customerName || '');
  const [consigneeAddr, setConsigneeAddr] = useState(() => activeVersion?.consigneeAddr || latest?.consigneeAddr || inv?.consigneeAddr || cust.address || (buyerCity ? `${buyerCity}${buyerState ? ', ' + buyerState : ''}` : '') || '');
  const [consigneeState, setConsigneeState] = useState(() => activeVersion?.consigneeState || latest?.consigneeState || inv?.consigneeState || buyerState || cust.state || '');
  const [consigneeMob, setConsigneeMob] = useState(() => activeVersion?.consigneeMob || latest?.consigneeMob || inv?.consigneeMob || buyerContact || cust.contact || '');
  const [consigneeGst, setConsigneeGst] = useState(() => activeVersion?.consigneeGst || latest?.consigneeGst || inv?.consigneeGst || buyerGst || cust.gst || '-');

  // Company details
  const [compName, setCompName] = useState(() => activeVersion?.companyName || latest?.companyName || c.name || '');
  const [compAddress, setCompAddress] = useState(() => activeVersion?.companyAddress || latest?.companyAddress || c.address || '');
  const [compGst, setCompGst] = useState(() => activeVersion?.companyGst || latest?.companyGst || c.companyGst || c.gst || '');
  const [compMobile, setCompMobile] = useState(() => activeVersion?.companyMobile || latest?.companyMobile || c.mobile || '');
  const [compEmail, setCompEmail] = useState(() => activeVersion?.companyEmail || latest?.companyEmail || c.email || '');
  const [compBankName, setCompBankName] = useState(() => activeVersion?.companyBankName || latest?.companyBankName || c.bankName || '');
  const [compAccNo, setCompAccNo] = useState(() => activeVersion?.companyAccNo || latest?.companyAccNo || c.accNo || '');
  const [compBranch, setCompBranch] = useState(() => activeVersion?.companyBranch || latest?.companyBranch || c.branch || '');
  const [compIfsc, setCompIfsc] = useState(() => activeVersion?.companyIfsc || latest?.companyIfsc || c.ifsc || '');
  const [compUpiId, setCompUpiId] = useState(() => activeVersion?.companyUpiId ?? latest?.companyUpiId ?? c.upiId ?? '');
  const [showUpiQr, setShowUpiQr] = useState(() => Boolean(activeVersion?.showUpiQr ?? latest?.showUpiQr ?? true));
  const [prefillQrAmount, setPrefillQrAmount] = useState(true);
  const [showBankDetails, setShowBankDetails] = useState(() => Boolean(activeVersion?.showBankDetails ?? latest?.showBankDetails ?? true));
  const [saveClientPrices, setSaveClientPrices] = useState(true);
  const [showOptions, setShowOptions] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1024));
  const [fitScreenMobile, setFitScreenMobile] = useState(true);
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const isNarrowScreen = viewportWidth < 840;
  const mobileZoom = isNarrowScreen && fitScreenMobile
    ? Math.max(0.36, Math.min(0.98, (viewportWidth - 20) / 800))
    : 1;
  const teamMembers = useMemo(
    () => getSalesTeamMembers(c, invoiceHistory, leads, customers),
    [c, invoiceHistory, leads, customers]
  );
  const resolvedProfile = useMemo(
    () => findCustomerProfile(customers, { contact: buyerContact || cust.contact, customerName: buyerName || cust.customerName, lead }),
    [customers, buyerContact, cust.contact, buyerName, cust.customerName, lead]
  );
  const [salesPerson, setSalesPerson] = useState(() => {
    if (props.initialSalesPerson !== undefined) {
      return String(props.initialSalesPerson || '').trim();
    }
    const raw = activeVersion?.salesPerson ?? latest?.salesPerson ?? inv?.salesPerson ?? lead?.salesPerson ?? resolvedProfile?.salesPerson ?? c?.defaultSalesPerson ?? '';
    return String(raw || '').trim();
  });
  const isViewingExisting = Boolean(!isDuplicate && (props.invoice || props.editInvoice || (leadObjProp && leadObjProp.invoiceNumber)));
  const [salesStepConfirmed, setSalesStepConfirmed] = useState(() => (
    isViewingExisting || props.initialSalesPerson !== undefined
  ));
  const [quickPickName, setQuickPickName] = useState('');
  const [compVat, setCompVat] = useState(() => activeVersion?.companyVat || latest?.companyVat || c.vat || '');
  const [compCst, setCompCst] = useState(() => activeVersion?.companyCst || latest?.companyCst || c.cst || '');
  const [compPan, setCompPan] = useState(() => activeVersion?.companyPan || latest?.companyPan || c.pan || '');

  // Metadata fields
  const [deliveryNote, setDeliveryNote] = useState(() => activeVersion?.deliveryNote ?? latest?.deliveryNote ?? '');
  const [paymentTerms, setPaymentTerms] = useState(() => activeVersion?.paymentTerms ?? latest?.paymentTerms ?? (hasSavedVersion ? '' : 'Advance'));
  const [supplierRef, setSupplierRef] = useState(() => activeVersion?.supplierRef ?? latest?.supplierRef ?? '');
  const [otherRef, setOtherRef] = useState(() => activeVersion?.otherRef ?? latest?.otherRef ?? (hasSavedVersion ? '' : 'Freight Terms- To Pay Basis'));
  const [buyerOrderNo, setBuyerOrderNo] = useState(() => activeVersion?.buyerOrderNo ?? latest?.buyerOrderNo ?? '');
  const [buyerOrderDate, setBuyerOrderDate] = useState(() => activeVersion?.buyerOrderDate ?? latest?.buyerOrderDate ?? '');
  const [despatchedThrough, setDespatchedThrough] = useState(() => activeVersion?.despatchedThrough ?? latest?.despatchedThrough ?? lead?.dispatchMethod ?? '');
  const [destination, setDestination] = useState(() => activeVersion?.destination ?? latest?.destination ?? buyerCity ?? cust.city ?? '');
  const [termsOfDelivery, setTermsOfDelivery] = useState(() => activeVersion?.termsOfDelivery ?? latest?.termsOfDelivery ?? '');

  // Version loader
  const loadVersion = (idx) => {
    const v = allVersions[idx];
    if (!v) return;
    setSelectedVersionIdx(idx);
    if (v.items && v.items.length) {
      setRawItems(v.items.map(it => ({
        name: it.name || '',
        qty: parseFloat(it.qty) || 1,
        price: parseFloat(it.price) || 0,
        gst: String(it.gst || '5').replace('%', ''),
        hsn: it.hsn || '',
        unit: it.unit || 'Ltr',
      })));
    }
    if (v.invoiceDate) setInvDate(v.invoiceDate);
    if (v.otherCharges !== undefined) setFreight(parseFloat(v.otherCharges) || 0);
    if (v.freightGst !== undefined) setFreightGst(String(v.freightGst));
    if (v.companyUpiId !== undefined) setCompUpiId(v.companyUpiId || '');
    if (v.showUpiQr !== undefined) setShowUpiQr(Boolean(v.showUpiQr));
    if (v.showBankDetails !== undefined) setShowBankDetails(Boolean(v.showBankDetails));
    if (v.customerName) setBuyerName(v.customerName);
    if (v.customerContact) setBuyerContact(v.customerContact);
    if (v.customerGst) setBuyerGst(v.customerGst);
    if (v.customerCity) setBuyerCity(v.customerCity);
    if (v.customerState) setBuyerState(v.customerState);
    if (v.consigneeName) setConsigneeName(v.consigneeName);
    if (v.consigneeAddr) setConsigneeAddr(v.consigneeAddr);
    if (v.consigneeState) setConsigneeState(v.consigneeState);
    if (v.consigneeMob) setConsigneeMob(v.consigneeMob);
    if (v.consigneeGst) setConsigneeGst(v.consigneeGst);
    if (v.deliveryNote !== undefined) setDeliveryNote(v.deliveryNote || '');
    if (v.paymentTerms !== undefined) setPaymentTerms(v.paymentTerms || '');
    if (v.supplierRef !== undefined) setSupplierRef(v.supplierRef || '');
    if (v.otherRef !== undefined) setOtherRef(v.otherRef || '');
    if (v.buyerOrderNo !== undefined) setBuyerOrderNo(v.buyerOrderNo || '');
    if (v.buyerOrderDate !== undefined) setBuyerOrderDate(v.buyerOrderDate || '');
    if (v.despatchedThrough !== undefined) setDespatchedThrough(v.despatchedThrough || '');
    if (v.destination !== undefined) setDestination(v.destination || '');
    if (v.termsOfDelivery !== undefined) setTermsOfDelivery(v.termsOfDelivery || '');
    if (v.salesPerson !== undefined) setSalesPerson(v.salesPerson || '');
    setIsDirty(false);
  };

  // ── Calculation of subtotals, tax groups, and grand total ──
  let subtotal = 0;
  let totalQty = 0;
  const taxGroups = {};

  rawItems.forEach(item => {
    const qty = parseFloat(item.qty) || 0;
    const price = parseFloat(item.price) || 0;
    const base = qty * price;
    const parsedRate = parseFloat(item.gst);
    const rate = Number.isFinite(parsedRate) ? parsedRate : 5;
    subtotal += base;
    totalQty += qty;
    taxGroups[rate] = (taxGroups[rate] || 0) + (base * (rate / 100));
  });

  const freightNum = parseFloat(freight) || 0;
  const freightGstRate = parseFloat(freightGst) || 0;
  if (freightNum > 0 && freightGstRate > 0) {
    taxGroups[freightGstRate] = (taxGroups[freightGstRate] || 0) + (freightNum * (freightGstRate / 100));
  }

  const totalTax = Object.values(taxGroups).reduce((s, v) => s + v, 0);
  const rawTotal = subtotal + totalTax + freightNum;
  const autoRoundOff = Math.round(rawTotal) - rawTotal;
  const roundOff = roundOffOverride !== null ? parseFloat(roundOffOverride) || 0 : autoRoundOff;
  const grandTotal = Math.max(0, rawTotal + roundOff);

  const effectiveUpiId = String(compUpiId || c?.upiId || '').trim();
  const upiMode = c?.upiMode || 'personal';
  const upiUri = useMemo(() => {
    if (!effectiveUpiId) return '';
    const cleanPa = effectiveUpiId.replace(/\s+/g, '');
    const cleanPn = String(compName || c?.name || 'Merchant').replace(/[^a-zA-Z0-9\s.&-]/g, '').trim() || 'Merchant';
    if (!prefillQrAmount || grandTotal <= 0) {
      return `upi://pay?pa=${cleanPa}&pn=${encodeURIComponent(cleanPn)}&cu=INR`;
    }
    const cleanTn = String(invNo || 'Invoice').replace(/[^a-zA-Z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim() || 'Invoice';
    return `upi://pay?pa=${cleanPa}&pn=${encodeURIComponent(cleanPn)}&am=${grandTotal.toFixed(2)}&cu=INR&tn=${encodeURIComponent(cleanTn)}`;
  }, [effectiveUpiId, prefillQrAmount, compName, c?.name, grandTotal, invNo]);

  const upiPayPageUrl = useMemo(() => {
    if (!effectiveUpiId) return '';
    const cleanPa = effectiveUpiId.replace(/\s+/g, '');
    const cleanPn = String(compName || c?.name || 'Merchant').replace(/[^a-zA-Z0-9\s.&-]/g, '').trim() || 'Merchant';
    const cleanTn = String(invNo || 'Invoice').replace(/[^a-zA-Z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim() || 'Invoice';
    const params = new URLSearchParams({ pa: cleanPa, pn: cleanPn, cu: 'INR', tn: cleanTn, mode: upiMode });
    if (grandTotal > 0) params.set('am', grandTotal.toFixed(2));
    const origin = (typeof window !== 'undefined' && /^https?:/i.test(window.location.origin) && !/localhost|127\.0\.0\.1/i.test(window.location.origin))
      ? window.location.origin
      : 'https://indimart-crm.vercel.app';
    return `${origin}/pay.html?${params.toString()}`;
  }, [effectiveUpiId, upiMode, compName, c?.name, grandTotal, invNo]);

  useEffect(() => {
    if (!upiUri || !showUpiQr) return;
    let cancelled = false;
    QRCode.toDataURL(upiUri, { width: 320, margin: 2, errorCorrectionLevel: 'M' })
      .then(url => { if (!cancelled) setUpiQrUrl(url); })
      .catch(() => { if (!cancelled) setUpiQrUrl(''); });
    return () => { cancelled = true; };
  }, [upiUri, showUpiQr]);

  const compStateClean = (c?.state || compAddress || '').toLowerCase().trim();
  const buyerStateClean = (buyerState || cust.state || '').toLowerCase().trim();
  const isInterstate = buyerStateClean && compStateClean && !compStateClean.includes(buyerStateClean) && !buyerStateClean.includes(compStateClean);

  // Pagination for printing
  const PAGE1_ROWS = 8;
  const page1Items = rawItems.slice(0, PAGE1_ROWS);
  const page2Items = rawItems.slice(PAGE1_ROWS);
  const showPage2 = page2Items.length > 0;

  const saveVersion = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    const finalNo = invNo || 'IN-TEMP';
    const finalDate = invDate || formatDate(new Date());
    try {
      await new Promise(resolve => {
        saveInvoiceToHistory({
          invoiceNumber: finalNo,
          invoiceDate: finalDate,
          customerName: buyerName || cust.customerName || 'Customer',
          customerContact: buyerContact || cust.contact || '',
          customerGst: buyerGst || '-',
          customerCity: buyerCity || cust.city || '',
          customerState: buyerState || cust.state || '',
          leadId: cust.id || targetLeadId || '',
          items: rawItems,
          totalAmount: grandTotal,
          otherCharges: parseFloat(freight) || 0,
          freightGst: freightGst,
          roundOff,
          receivedAmount: isDuplicate ? 0 : (activeVersion?.receivedAmount || 0),
          paymentStatus: isDuplicate ? 'Pending' : (activeVersion?.paymentStatus || 'Pending'),
          deliveryStatus: activeVersion?.deliveryStatus || 'Pending',
          status: 'Sent',
          salesPerson: String(salesPerson || '').trim(),
          consigneeName,
          consigneeAddr,
          consigneeState,
          consigneeMob,
          consigneeGst,
          companyName: compName,
          companyAddress: compAddress,
          companyGst: compGst,
          companyMobile: compMobile,
          companyEmail: compEmail,
          companyBankName: compBankName,
          companyAccNo: compAccNo,
          companyBranch: compBranch,
          companyIfsc: compIfsc,
          companyUpiId: compUpiId,
          showUpiQr: showUpiQr,
          showBankDetails: showBankDetails,
          companyVat: compVat,
          companyCst: compCst,
          companyPan: compPan,
          deliveryNote,
          paymentTerms,
          supplierRef,
          otherRef,
          buyerOrderNo,
          buyerOrderDate,
          despatchedThrough,
          destination,
          termsOfDelivery,
        }, { saveClientPrices });
        resolve();
      });
      const nextVerNum = allVersions.length > 0 ? allVersions.length + 1 : 1;
      setSelectedVersionIdx(allVersions.length);
      showBanner(
        saveClientPrices
          ? `✅ Invoice ${finalNo} (v${nextVerNum}) saved & latest prices synced to client profile!`
          : `✅ Invoice ${finalNo} saved as version v${nextVerNum}!`,
        'success'
      );
      setSavedToast(true);
      setIsDirty(false);
      setTimeout(() => setSavedToast(false), 3000);
    } catch (e) {
      showBanner(`❌ Save failed: ${e.message}`, 'error');
    } finally {
      setSaving(false);
    }
  }, [saving, invNo, invDate, buyerName, buyerContact, buyerGst, buyerCity, buyerState, cust, targetLeadId, rawItems, grandTotal, freight, freightGst, roundOff, isDuplicate, activeVersion, salesPerson, consigneeName, consigneeAddr, consigneeState, consigneeMob, consigneeGst, compName, compAddress, compGst, compMobile, compEmail, compBankName, compAccNo, compBranch, compIfsc, compUpiId, showUpiQr, showBankDetails, compVat, compCst, compPan, deliveryNote, paymentTerms, supplierRef, otherRef, buyerOrderNo, buyerOrderDate, despatchedThrough, destination, termsOfDelivery, saveClientPrices, saveInvoiceToHistory, showBanner, allVersions.length]);

  const handleQuickAddCatalogProduct = (prodName) => {
    const clean = String(prodName || '').trim();
    if (!clean) return;
    const resolved = resolveClientProductPrice({
      productName: clean,
      lead: lead || { contact: buyerContact || cust.contact, customerName: buyerName || cust.customerName },
      customers,
      leads,
      invoiceHistory,
      products,
    });
    const newItem = {
      name: clean,
      qty: 1,
      price: resolved.price || 0,
      gst: resolved.gst || '5',
      hsn: resolved.hsn || '',
      unit: resolved.unit || 'Ltr',
    };
    setIsDirty(true);
    setRawItems(prev => {
      if (prev.length === 1 && !prev[0].name?.trim() && (parseFloat(prev[0].price) || 0) === 0) {
        return [newItem];
      }
      return [...prev, newItem];
    });
    setQuickPickName('');
    if (resolved.source !== 'catalog' && resolved.source !== 'none') {
      showBanner(`💰 Applied saved client price ₹${resolved.price} for "${clean}"`, 'info');
    }
  };

  const latestPdfDataRef = useRef(null);
  useEffect(() => {
    latestPdfDataRef.current = {
      invNo, invDate, deliveryNote, paymentTerms, supplierRef, otherRef,
      buyerOrderNo, buyerOrderDate, despatchedThrough, destination, termsOfDelivery,
      compName, compAddress, compGst, compMobile, compEmail,
      compBankName: compBankName || c?.bankName || '-',
      compAccNo: compAccNo || c?.accNo || '-',
      compBranch: compBranch || c?.branch || '-',
      compIfsc: compIfsc || c?.ifsc || '-',
      compVat: compVat || c?.vat || '-',
      compCst: compCst || c?.cst || '-',
      compPan: compPan || c?.pan || '-',
      buyerName, buyerCity, buyerState, buyerContact, buyerGst,
      consigneeName, consigneeAddr, consigneeState, consigneeMob, consigneeGst,
      items: rawItems,
      subtotal, totalQty, taxGroups, isInterstate,
      freight: freightNum, freightGst, roundOff, grandTotal,
      showBankDetails, showUpiQr, upiMode, effectiveUpiId, upiUri, upiPayPageUrl,
      logoSrc: c?.logo || '',
      sealSrc: c?.seal || '',
      paymentQrSrc: c?.paymentQr || '',
      contactFallback: buyerContact || cust.contact || '',
    };
  });

  const generateVectorInvoicePdf = useCallback(async () => {
    if (document.activeElement && document.activeElement.isContentEditable) {
      document.activeElement.blur();
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const { generateProformaInvoicePdfBlob } = await import('../utils/invoicePdfGenerator');
    return await generateProformaInvoicePdfBlob(latestPdfDataRef.current);
  }, []);

  const handleDownloadPdf = async () => {
    try {
      const safeFile = String(latestPdfDataRef.current?.invNo || 'Proforma_Invoice').replace(/[/\\?%*:|"<>]/g, '_');
      const blob = await generateVectorInvoicePdf();
      downloadBlobFile(blob, `Proforma_Invoice_${safeFile}.pdf`);
      showBanner(`📄 Proforma_Invoice_${safeFile}.pdf downloaded!`, 'success');
    } catch (e) {
      showBanner('❌ PDF export failed: ' + (e?.message || 'Unknown error'), 'error');
    }
  };

  const handleSharePdf = useCallback(async () => {
    if (sharingPdf) return;
    setSharingPdf(true);
    setSharePrompt(false);
    try {
      const snap = latestPdfDataRef.current || {};
      const safeFile = String(snap.invNo || 'Proforma_Invoice').replace(/[/\\?%*:|"<>]/g, '_');
      const filename = `Proforma_Invoice_${safeFile}.pdf`;
      const amtFormatted = (snap.grandTotal || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const upiPart = snap.effectiveUpiId ? ` | UPI: ${snap.effectiveUpiId} (or scan QR in PDF)` : '';
      const shareText = `Proforma Invoice ${snap.invNo || ''} | Amount: ₹${amtFormatted}${upiPart}`;
      const blob = await generateVectorInvoicePdf();
      const res = await shareOrDownloadBlobFile(blob, filename, `Proforma Invoice ${snap.invNo || ''}`, shareText);
      if (res.shared) {
        showBanner(`📤 ${filename} shared!`, 'success');
      } else if (res.blocked) {
        setSharePrompt(true);
        showBanner('📄 PDF ready! Tap "Send PDF on WhatsApp" above to attach & share.', 'info');
      } else if (!res.cancelled) {
        const contact = snap.contactFallback;
        if (contact) {
          safeOpenExternalUrl(getWhatsAppLink(contact, shareText));
          showBanner(`📄 ${filename} downloaded — attach & send it in the opened WhatsApp chat!`, 'success');
        } else {
          showBanner(`📄 ${filename} downloaded!`, 'success');
        }
      }
    } catch (e) {
      showBanner('❌ Share PDF failed: ' + (e?.message || 'Unknown error'), 'error');
    } finally {
      setSharingPdf(false);
    }
  }, [sharingPdf, generateVectorInvoicePdf, showBanner]);

  useEffect(() => {
    if (!autoShareRequested || autoShareTriggeredRef.current) return;
    if (showUpiQr && upiUri && !upiQrUrl) return;
    autoShareTriggeredRef.current = true;
    let rafId = requestAnimationFrame(() => {
      handleSharePdf();
    });
    return () => cancelAnimationFrame(rafId);
  }, [autoShareRequested, showUpiQr, upiUri, upiQrUrl, handleSharePdf]);

  const handlePrint = () => {
    const alreadySaved = invoiceHistory.some(i => i.invoiceNumber === invNo);
    if (!alreadySaved || isDirty) saveVersion();

    const src = document.getElementById('printRoot');
    if (!src) return;

    const win = window.open('', '_blank', 'width=900,height=700');
    if (!win) {
      // Mobile / WebView popup blocked -> fall back seamlessly to direct PDF download
      handleDownloadPdf();
      return;
    }

    const doc = win.document;
    doc.open();
    doc.write('<!DOCTYPE html><html><head><meta charset="utf-8"/></head><body></body></html>');
    doc.close();
    doc.title = `Proforma Invoice ${String(invNo || '')}`;

    const styleEl = doc.createElement('style');
    styleEl.textContent = `
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0 !important; padding: 0 !important; width: 100% !important;
        background: #fff !important; color: #000 !important;
        font-family: Arial, Helvetica, sans-serif; font-size: 9.5pt;
      }
      .no-print { display: none !important; }
      #printRoot {
        margin: 0 !important; padding: 0 !important; width: 100% !important;
        max-height: none !important; overflow: visible !important;
        background: #fff !important;
      }
      table { border-collapse: collapse; width: 100%; }
      td, th { padding: 3px 5px; word-break: break-word; }
      #invoiceContent, #invoiceContentPage2 {
        width: 100% !important; max-width: 198mm !important;
        min-height: 0 !important; height: auto !important;
        margin: 0 auto !important; padding: 4mm !important;
        background: #fff !important; box-shadow: none !important; color: #000 !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      #invoiceContent *, #invoiceContentPage2 * { color: #000 !important; }
      .grand-total-row { background: #f8fafc !important; font-weight: bold; }
      @page { margin: 6mm; size: A4 portrait; }
      @media print {
        html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; }
        #printRoot { margin: 0 !important; padding: 0 !important; width: 100% !important; }
        #invoiceContent, #invoiceContentPage2 {
          width: 100% !important; max-width: 198mm !important;
          margin: 0 !important; padding: 3mm !important;
        }
        [contenteditable] { cursor: default !important; border: none !important; outline: none !important; }
      }
    `;
    doc.head.appendChild(styleEl);

    const imported = doc.importNode(src, true);
    imported.querySelectorAll('script, iframe, object, embed, .no-print').forEach(el => el.remove());
    imported.querySelectorAll('[data-invoice-zoom]').forEach(el => {
      el.style.zoom = '1';
      el.style.margin = '0 auto';
    });
    imported.style.cssText = 'margin:0;padding:0;width:100%;max-height:none;overflow:visible;background:#fff;';
    const pages = imported.querySelectorAll('#invoiceContent, #invoiceContentPage2');
    pages.forEach((pg, idx) => {
      pg.style.width = '100%';
      pg.style.maxWidth = '198mm';
      pg.style.minHeight = '0';
      pg.style.margin = '0 auto';
      pg.style.padding = '4mm';
      pg.style.boxShadow = 'none';
      pg.style.pageBreakAfter = idx < pages.length - 1 ? 'always' : 'auto';
    });
    doc.body.appendChild(imported);

    win.focus();
    win.onafterprint = () => {
      try { win.close(); } catch { /* ignore */ }
    };
    setTimeout(() => {
      win.print();
    }, 450);
  };

  const handleExcelExport = async () => {
    try {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      wb.creator = compName || 'IndiaMART CRM';
      wb.created = new Date();
      const safeSheetName = ('Invoice ' + String(invNo || 'Export')).replace(/[\\/*?:[\]]/g, '_').slice(0, 31);
      const ws = wb.addWorksheet(safeSheetName);

      ws.columns = [
        { width: 5 },  // A - Sl
        { width: 14 }, // B - HSN
        { width: 34 }, // C - Description
        { width: 10 }, // D - Qty
        { width: 8 },  // E - Unit
        { width: 13 }, // F - Rate
        { width: 7 },  // G - GST%
        { width: 15 }, // H - Amount
      ];

      const thin = { style: 'thin' };
      const bord = { border: { top: thin, bottom: thin, left: thin, right: thin } };
      const boldF = { bold: true };

      const setCell = (r, col, val, font, align, fill, border) => {
        const cl = ws.getCell(r, col);
        cl.value = val;
        if (font) cl.font = font;
        if (align) cl.alignment = align;
        if (fill) cl.fill = fill;
        if (border) cl.border = border;
        return cl;
      };
      const m = (r1, c1, r2, c2) => ws.mergeCells(r1, c1, r2, c2);
      const greenFill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD5F5E3' } };
      const centerM    = { horizontal: 'center', vertical: 'middle', wrapText: true };
      const rightM     = { horizontal: 'right',  vertical: 'middle' };
      const leftM      = { horizontal: 'left',   vertical: 'middle', wrapText: true };

      let row = 1;

      // Title
      m(row, 1, row, 8);
      setCell(row, 1, 'PROFORMA INVOICE', { bold: true, size: 14 }, centerM);
      ws.getRow(row).height = 24;
      row++;

      // Company Header
      m(row, 1, row, 8);
      setCell(row, 1, sanitizeSpreadsheetCell(compName || 'Company Name'), { bold: true, size: 12 }, centerM);
      row++;

      // Items
      rawItems.forEach((it, i) => {
        const q = parseFloat(it.qty) || 0;
        const amt = (parseFloat(it.price) || 0) * q;
        const parsedGst = parseFloat(it.gst);
        const gstRate = Number.isFinite(parsedGst) ? parsedGst : 5;
        setCell(row, 1, i + 1, null, centerM, null, bord.border);
        setCell(row, 2, sanitizeSpreadsheetCell(it.hsn || '-'), null, centerM, null, bord.border);
        setCell(row, 3, sanitizeSpreadsheetCell(it.name), null, leftM, null, bord.border);
        setCell(row, 4, q, null, rightM, null, bord.border);
        setCell(row, 5, sanitizeSpreadsheetCell(it.unit || 'Ltr'), null, centerM, null, bord.border);
        setCell(row, 6, parseFloat(it.price) || 0, null, rightM, null, bord.border);
        setCell(row, 7, `${gstRate}%`, null, centerM, null, bord.border);
        setCell(row, 8, amt, null, rightM, null, bord.border);
        row++;
      });

      // Total
      m(row, 1, row, 7);
      setCell(row, 1, 'GRAND TOTAL', boldF, rightM, greenFill, bord.border);
      setCell(row, 8, grandTotal, boldF, rightM, greenFill, bord.border);

      const buf = await wb.xlsx.writeBuffer();
      const safeFile = String(invNo || 'Proforma_Invoice').replace(/[/\\?%*:|"<>]/g, '_');
      downloadBlobFile(
        new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `Proforma_Invoice_${safeFile}.xlsx`
      );
      showBanner(`📊 Proforma_Invoice_${safeFile}.xlsx exported!`, 'success');
    } catch (e) {
      showBanner('❌ Excel export failed: ' + (e?.message || 'Unknown error'), 'error');
    }
  };

  const thStyle = { border: 'none', borderRight: '1px solid #000', borderBottom: '1px solid #000', padding: '3px 4px', textAlign: 'center', fontWeight: 'bold', background: '#fff', fontSize: '7.5pt', color: '#000' };
  const tdStyle = { border: 'none', borderRight: '1px solid #000', padding: '2px 4px', fontSize: '7.5pt', color: '#000', background: '#fff' };
  const emptyRows = Array.from({ length: Math.max(0, 8 - page1Items.length) });

  const InvoicePage = ({ items: pageItems, pageNum, totalPages }) => (
    <div
      id={pageNum === 1 ? 'invoiceContent' : 'invoiceContentPage2'}
      contentEditable={editMode ? 'true' : undefined}
      suppressContentEditableWarning
      style={{ width: '210mm', minHeight: '297mm', padding: '10mm 12mm', background: 'white', margin: '2rem auto', color: 'black', fontFamily: 'Arial, sans-serif', boxShadow: editMode ? '0 0 0 3px #f59e0b, 0 10px 30px rgba(0,0,0,0.2)' : '0 10px 30px rgba(0,0,0,0.2)', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', fontSize: '8.5pt', pageBreakAfter: pageNum < totalPages ? 'always' : 'auto' }}
    >
      <style>{`
        [contenteditable='true']:focus { background: rgba(255,255,100,0.35) !important; outline: 1px dashed #f59e0b; }
        #invoiceContent *, #invoiceContentPage2 * { color: #000 !important; box-sizing: border-box; }
        #invoiceContent table, #invoiceContentPage2 table { background: #fff !important; }
        @media print { [contenteditable] { cursor: default !important; } }
        @media print { .grand-total-row { background: #f8fafc !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } }
      `}</style>

      {/* Title */}
      <div style={{ position: 'relative', padding: '2px 0 4px 0' }}>
        <div style={{ textAlign: 'center', fontWeight: 'bold', fontSize: '11.5pt', letterSpacing: '0.3px' }}>Proforma Invoice</div>
        <div style={{ position: 'absolute', right: 0, top: 2, fontSize: '8pt', fontWeight: 'bold' }}>Page {pageNum} of {totalPages}</div>
      </div>

      <div style={{ border: '1.5px solid #000', display: 'flex', flexDirection: 'column', width: '100%', flex: 1 }}>
        {/* Header Row */}
        <table style={{ width: '100%', borderCollapse: 'collapse', borderBottom: '1px solid #000' }}>
          <tbody>
            <tr>
              {/* LEFT: Company + Buyer + Consignee */}
              <td style={{ width: '50%', padding: '6px 8px', borderRight: '1px solid #000', verticalAlign: 'top' }}>
                {c?.logo && (
                  <div style={{ marginBottom: 4 }}>
                    <img
                      src={c.logo}
                      alt={compName || 'Company Logo'}
                      style={{ maxWidth: '100%', maxHeight: 42, width: 'auto', height: 'auto', objectFit: 'contain', display: 'block' }}
                    />
                  </div>
                )}
                <div style={{ fontWeight: 'bold', fontSize: '10.5pt', marginBottom: 2 }}>
                  <CE onBlur={e => { markDirty(); setCompName(e.target.innerText.trim()); }} style={{ fontWeight: 'bold', fontSize: '10.5pt' }}>{compName}</CE>
                </div>
                <div style={{ fontSize: '7.5pt', lineHeight: 1.3, marginBottom: 3 }}>
                  <CE onBlur={e => { markDirty(); setCompAddress(e.target.innerText.trim()); }} style={{ whiteSpace: 'pre-line', fontSize: '7.5pt' }}>{compAddress}</CE>
                </div>
                <div style={{ fontSize: '7.5pt', lineHeight: 1.4, marginBottom: 2 }}>
                  <div>GSTIN/UIN: <CE onBlur={e => { markDirty(); setCompGst(e.target.innerText.trim()); }}>{compGst}</CE></div>
                  <div>Mob:- <CE onBlur={e => { markDirty(); setCompMobile(e.target.innerText.trim()); }}>{compMobile}</CE></div>
                  <div>E-Mail: <CE onBlur={e => { markDirty(); setCompEmail(e.target.innerText.trim()); }}>{compEmail}</CE></div>
                </div>
                <div style={{ borderBottom: '1px solid #000', margin: '4px 0' }} />
                
                {/* Billing Address */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2, flexWrap: 'wrap', gap: '4px' }}>
                  <span style={{ fontWeight: 'bold', fontSize: '8.5pt' }}>Billing Address:</span>
                </div>
                <div style={{ fontWeight: 'bold', fontSize: '8.5pt', marginBottom: 1 }}>
                  <CE onBlur={e => { markDirty(); setBuyerName(e.target.innerText.trim()); }}>{buyerName || '-'}</CE>
                </div>
                <div style={{ fontSize: '7.5pt', lineHeight: 1.3 }}>
                  <div><CE onBlur={e => { markDirty(); setBuyerCity(e.target.innerText.trim()); }}>{buyerCity || ''}</CE></div>
                  <div>State: <CE onBlur={e => { markDirty(); setBuyerState(e.target.innerText.trim()); }}>{buyerState || '-'}</CE></div>
                  <div>Mob:- <CE onBlur={e => { markDirty(); setBuyerContact(e.target.innerText.trim()); }}>{buyerContact || '-'}</CE></div>
                  <div>GSTN- <CE onBlur={e => { markDirty(); setBuyerGst(e.target.innerText.trim()); }}>{buyerGst || '-'}</CE></div>
                </div>
                <div style={{ borderBottom: '1px solid #000', margin: '4px 0' }} />

                {/* Delivery Address */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2, flexWrap: 'wrap', gap: '4px' }}>
                  <span style={{ fontWeight: 'bold', fontSize: '8.5pt' }}>Delivery Address:</span>
                </div>
                <div style={{ fontSize: '7.5pt', lineHeight: 1.3 }}>
                  <div style={{ fontWeight: 'bold', fontSize: '8pt' }}>
                    <CE onBlur={e => { markDirty(); setConsigneeName(e.target.innerText.trim()); }}>{consigneeName || 'Same as Billing Address'}</CE>
                  </div>
                  <CE onBlur={e => { markDirty(); setConsigneeAddr(e.target.innerText.trim()); }}>{consigneeAddr}</CE>
                  <div>State: <CE onBlur={e => { markDirty(); setConsigneeState(e.target.innerText.trim()); }}>{consigneeState || '-'}</CE></div>
                  <div>Mob:- <CE onBlur={e => { markDirty(); setConsigneeMob(e.target.innerText.trim()); }}>{consigneeMob || '-'}</CE></div>
                  <div>GSTN- <CE onBlur={e => { markDirty(); setConsigneeGst(e.target.innerText.trim()); }}>{consigneeGst || '-'}</CE></div>
                </div>
              </td>

              {/* RIGHT: Invoice details */}
              <td style={{ width: '50%', padding: '6px 8px', verticalAlign: 'top' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: '1px solid #000', paddingBottom: 3, marginBottom: 3 }}>
                  <div style={{ fontSize: '7.5pt', paddingRight: 6 }}>
                    <strong>Invoice No.</strong><br />
                    <span contentEditable suppressContentEditableWarning onBlur={e => { markDirty(); setInvNo(e.target.innerText.trim()); }} style={{ outline: 'none', fontWeight: 'bold', fontSize: '8pt' }}>{invNo}</span>
                  </div>
                  <div style={{ fontSize: '7.5pt', borderLeft: '1px solid #000', paddingLeft: 8 }}>
                    <strong>Dated</strong><br />
                    <span contentEditable suppressContentEditableWarning onBlur={e => { markDirty(); setInvDate(e.target.innerText.trim()); }} style={{ outline: 'none', fontWeight: 'bold', fontSize: '8pt' }}>{invDate}</span>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: '1px solid #000', padding: '2px 0', marginBottom: 3 }}>
                  <div style={{ fontSize: '7.5pt', paddingRight: 6 }}>Delivery Note<br /><CE onBlur={e => { markDirty(); setDeliveryNote(e.target.innerText.trim()); }}>{deliveryNote}</CE></div>
                  <div style={{ fontSize: '7.5pt', borderLeft: '1px solid #000', paddingLeft: 8 }}>Mode/Terms of Payment<br /><CE onBlur={e => { markDirty(); setPaymentTerms(e.target.innerText.trim()); }} style={{ fontWeight: 'bold' }}>{paymentTerms}</CE></div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: '1px solid #000', padding: '2px 0', marginBottom: 3 }}>
                  <div style={{ fontSize: '7.5pt', paddingRight: 6 }}>Supplier's Ref.<br /><CE onBlur={e => { markDirty(); setSupplierRef(e.target.innerText.trim()); }}>{supplierRef}</CE></div>
                  <div style={{ fontSize: '7.5pt', borderLeft: '1px solid #000', paddingLeft: 8 }}>Other Reference(s)<br /><CE onBlur={e => { markDirty(); setOtherRef(e.target.innerText.trim()); }} style={{ fontWeight: 'bold' }}>{otherRef}</CE></div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: '1px solid #000', padding: '2px 0', marginBottom: 3 }}>
                  <div style={{ fontSize: '7.5pt', paddingRight: 6 }}>Buyer's Order No.<br /><CE onBlur={e => { markDirty(); setBuyerOrderNo(e.target.innerText.trim()); }}>{buyerOrderNo}</CE></div>
                  <div style={{ fontSize: '7.5pt', borderLeft: '1px solid #000', paddingLeft: 8 }}>Dated<br /><CE onBlur={e => { markDirty(); setBuyerOrderDate(e.target.innerText.trim()); }}>{buyerOrderDate}</CE></div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: '1px solid #000', padding: '2px 0', marginBottom: 3 }}>
                  <div style={{ fontSize: '7.5pt' }}>Despatched through<br /><CE onBlur={e => { markDirty(); setDespatchedThrough(e.target.innerText.trim()); }}>{despatchedThrough}</CE></div>
                  <div style={{ fontSize: '7.5pt' }}>Destination<br /><CE onBlur={e => { markDirty(); setDestination(e.target.innerText.trim()); }}>{destination}</CE></div>
                </div>
                <div style={{ fontSize: '7.5pt', padding: '1px 0' }}>Terms of Delivery <CE onBlur={e => { markDirty(); setTermsOfDelivery(e.target.innerText.trim()); }}>{termsOfDelivery}</CE></div>
              </td>
            </tr>
          </tbody>
        </table>

        {/* Items table */}
        <table style={{ width: '100%', borderCollapse: 'collapse', borderBottom: '1px solid #000', fontSize: '7.5pt' }}>
          <thead>
            <tr>
              <th style={{ ...thStyle, width: 28 }}>Sl.<br />No.</th>
              <th style={{ ...thStyle, width: 65 }}>HSN Code</th>
              <th style={{ ...thStyle, textAlign: 'left' }}>Description of Goods</th>
              <th style={{ ...thStyle, width: 55 }}>Quantity</th>
              <th style={{ ...thStyle, width: 55 }}>Rate</th>
              <th style={{ ...thStyle, width: 32 }}>GST</th>
              <th style={{ ...thStyle, width: 32 }}>per</th>
              <th style={{ ...thStyle, width: 70, borderRight: 'none' }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {pageItems.map((item, i) => {
              const globalIdx = pageNum === 1 ? i : PAGE1_ROWS + i;
              const amt = ((parseFloat(item.price) || 0) * (parseFloat(item.qty) || 0));
              const onCE = (field, convert) => (e) => {
                const val = e.currentTarget.innerText.trim();
                updateItem(globalIdx, field, convert ? convert(val) : val);
              };
              const ceStyle = { outline: 'none', display: 'block', width: '100%' };
              return (
                <tr key={i} style={{ height: 18 }}>
                  <td style={{ ...tdStyle, textAlign: 'center' }}>
                    {globalIdx + 1}
                    {editMode && rawItems.length > 1 && (
                      <span onClick={() => removeItem(globalIdx)} style={{ color: '#ef4444', cursor: 'pointer', marginLeft: 3, fontSize: '9pt' }}>✕</span>
                    )}
                  </td>
                  <td contentEditable suppressContentEditableWarning onBlur={onCE('hsn')} style={{ ...tdStyle, textDecoration: 'underline' }}>
                    <span style={ceStyle}>{item.hsn || '-'}</span>
                  </td>
                  <td contentEditable suppressContentEditableWarning onBlur={onCE('name')} style={{ ...tdStyle, textAlign: 'left' }}>
                    <span style={ceStyle}>{item.name || ''}</span>
                  </td>
                  <td contentEditable suppressContentEditableWarning onBlur={onCE('qty', v => parseFloat(v) || 0)} style={{ ...tdStyle, textAlign: 'right' }}>
                    <span style={ceStyle}>{(parseFloat(item.qty) || 0).toFixed(2)}</span>
                  </td>
                  <td contentEditable suppressContentEditableWarning onBlur={onCE('price', v => parseFloat(v) || 0)} style={{ ...tdStyle, textAlign: 'right' }}>
                    <span style={ceStyle}>{(parseFloat(item.price) || 0).toFixed(2)}</span>
                  </td>
                  <td contentEditable suppressContentEditableWarning onBlur={onCE('gst', v => v.replace('%',''))} style={{ ...tdStyle, textAlign: 'center' }}>
                    <span style={ceStyle}>{item.gst || '5'}%</span>
                  </td>
                  <td contentEditable suppressContentEditableWarning onBlur={onCE('unit')} style={{ ...tdStyle, textAlign: 'center' }}>
                    <span style={ceStyle}>{item.unit || 'Ltr'}</span>
                  </td>
                  <td style={{ ...tdStyle, textAlign: 'right', borderRight: 'none', fontWeight: 'bold' }}>
                    {amt.toFixed(2)}
                  </td>
                </tr>
              );
            })}
            {pageNum === 1 && emptyRows.map((_, i) => (
              <tr key={`e${i}`} style={{ height: 16 }}>
                {[...Array(8)].map((_, j) => <td key={j} style={{ ...tdStyle, borderRight: j === 7 ? 'none' : '1px solid #000' }}>&nbsp;</td>)}
              </tr>
            ))}
          </tbody>
          {pageNum === totalPages && (
            <tfoot>
              <tr style={{ borderTop: '1px solid #000' }}>
                <td colSpan={3} style={{ ...tdStyle, fontWeight: 'bold', textAlign: 'right' }}>Total</td>
                <td style={{ ...tdStyle, fontWeight: 'bold', textAlign: 'right' }}>{totalQty.toFixed(2)}</td>
                <td style={{ ...tdStyle }}></td><td style={{ ...tdStyle }}></td><td style={{ ...tdStyle }}></td>
                <td style={{ ...tdStyle, fontWeight: 'bold', textAlign: 'right', borderRight: 'none' }}>{subtotal.toFixed(2)}</td>
              </tr>
            </tfoot>
          )}
        </table>

        {/* Add Row button */}
        {pageNum === totalPages && (
          <div className="no-print" style={{ padding: '4px 6px', borderBottom: '1px solid #000' }}>
            <button onClick={addItem} style={{ fontSize: '7pt', background: '#e0f2fe', border: '1px dashed #0284c7', borderRadius: 3, padding: '2px 8px', cursor: 'pointer', color: '#0284c7', fontWeight: 600 }}>+ Add Row</button>
          </div>
        )}

        {/* Tax + Totals (only on last page) */}
        {pageNum === totalPages && (
          <>
            {/* Tax rows */}
            {Object.entries(taxGroups).sort(([a], [b]) => +a - +b).map(([rate, taxAmt]) =>
              isInterstate ? (
                <div key={rate} style={{ display: 'grid', gridTemplateColumns: '1fr 110px', borderBottom: '1px solid #000', padding: '2px 6px', fontSize: '8.5pt' }}>
                  <div style={{ textAlign: 'right', fontWeight: 'bold' }}>IGST @ {rate}%</div>
                  <div style={{ textAlign: 'right', borderLeft: '1px solid #000', paddingRight: 4, fontWeight: 'bold' }}>{taxAmt.toFixed(2)}</div>
                </div>
              ) : [taxAmt / 2, taxAmt / 2].map((half, j) => (
                <div key={`${rate}-${j}`} style={{ display: 'grid', gridTemplateColumns: '1fr 110px', borderBottom: '1px solid #000', padding: '2px 6px', fontSize: '8.5pt' }}>
                  <div style={{ textAlign: 'right', fontWeight: 'bold' }}>{j === 0 ? 'CGST' : 'SGST'} @ {(+rate / 2)}%</div>
                  <div style={{ textAlign: 'right', borderLeft: '1px solid #000', paddingRight: 4, fontWeight: 'bold' }}>{half.toFixed(2)}</div>
                </div>
              ))
            )}
            {/* Other charges + round off + grand total */}
            <div style={{ borderBottom: '1px solid #000', display: 'grid', gridTemplateColumns: '1fr 110px', padding: '2px 6px', fontSize: '8.5pt', alignItems: 'center' }}>
              <div style={{ textAlign: 'right', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 6 }}>
                <span>Other Charges (Freight/Pkg){Number(freightGst) > 0 ? ` + ${freightGst}% GST` : ''}</span>
                <select
                  className="no-print"
                  value={freightGst}
                  onChange={e => { markDirty(); setFreightGst(e.target.value); }}
                  title="GST% on Freight / Other Charges"
                  style={{ width: 'auto', padding: '1px 4px', fontSize: '7pt', borderRadius: 3, border: '1px solid #94a3b8', background: '#f8fafc', color: '#0f172a' }}
                >
                  <option value="0">0% GST</option>
                  <option value="5">5% GST</option>
                  <option value="12">12% GST</option>
                  <option value="18">18% GST</option>
                </select>
              </div>
              <div
                contentEditable suppressContentEditableWarning
                onBlur={e => { markDirty(); setFreight(parseFloat(e.currentTarget.innerText.trim()) || 0); }}
                style={{ textAlign: 'right', borderLeft: '1px solid #000', paddingRight: 4, outline: 'none' }}
              >{parseFloat(freight || 0).toFixed(2)}</div>
            </div>
            <div style={{ borderBottom: '1px solid #000', display: 'grid', gridTemplateColumns: '1fr 110px', padding: '2px 6px', fontSize: '8.5pt' }}>
              <div style={{ textAlign: 'right' }}>Round off (+/-)</div>
              <div
                contentEditable suppressContentEditableWarning
                onBlur={e => {
                  markDirty();
                  const v = e.currentTarget.innerText.trim();
                  setRoundOffOverride(v === '' ? null : parseFloat(v) || 0);
                }}
                style={{ textAlign: 'right', borderLeft: '1px solid #000', paddingRight: 4, outline: 'none' }}
              >{roundOff.toFixed(2)}</div>
            </div>
            <div className="grand-total-row" style={{ borderBottom: '1.5px solid #000', display: 'grid', gridTemplateColumns: '1fr 110px', padding: '3px 6px', fontSize: '9pt', fontWeight: 'bold' }}>
              <div style={{ textAlign: 'right' }}>GRAND TOTAL</div>
              <div style={{ textAlign: 'right', borderLeft: '1px solid #000', paddingRight: 4 }}>₹{grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            </div>

            {/* Amount in words */}
            <div style={{ borderBottom: '1px solid #000', padding: '3px 6px', fontSize: '7.5pt' }}>
              Amount Chargeable (in words): <strong>{numberToWords(Math.round(grandTotal)) || 'Zero'} Rupees Only</strong>
            </div>

            {/* Bank + Tax details */}
            <table style={{ width: '100%', borderCollapse: 'collapse', borderBottom: '1px solid #000', fontSize: '7.5pt' }}>
              <tbody>
                <tr>
                  {(showBankDetails || showUpiQr) && (
                    <td style={{ width: '50%', padding: '4px 6px', borderRight: '1px solid #000', verticalAlign: 'top' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                        <div>
                          {showBankDetails && (
                            <>
                              <div style={{ fontWeight: 'bold', marginBottom: 2 }}>Company's Bank Details</div>
                              <div style={{ fontSize: '7pt' }}>
                                <div>Bank Name: <CE onBlur={e => { markDirty(); setCompBankName(e.target.innerText.trim()); }}>{compBankName || c.bankName || '-'}</CE></div>
                                <div>A/c No.: <CE onBlur={e => { markDirty(); setCompAccNo(e.target.innerText.trim()); }}>{compAccNo || c.accNo || '-'}</CE></div>
                                <div>Branch: <CE onBlur={e => { markDirty(); setCompBranch(e.target.innerText.trim()); }}>{compBranch || c.branch || '-'}</CE></div>
                                <div>IFS Code: <CE onBlur={e => { markDirty(); setCompIfsc(e.target.innerText.trim()); }}>{compIfsc || c.ifsc || '-'}</CE></div>
                              </div>
                            </>
                          )}
                          {showUpiQr && (effectiveUpiId || !c?.paymentQr) && (
                            <div style={{ fontSize: '7pt', marginTop: showBankDetails ? 1 : 0 }}>
                              UPI ID: <CE onBlur={e => {
                                markDirty();
                                const val = e.currentTarget.innerText.trim();
                                setCompUpiId(val === 'NA' || val === 'Enter UPI ID' || val === '-' ? '' : val);
                              }}>{effectiveUpiId || 'NA'}</CE>
                            </div>
                          )}
                        </div>
                        {Boolean(showUpiQr && ((effectiveUpiId && upiQrUrl) || c?.paymentQr)) && (
                          <div style={{ textAlign: 'center', flexShrink: 0 }}>
                            {upiMode === 'merchant' && upiUri ? (
                              <a href={upiPayPageUrl || upiUri} target="_blank" rel="noreferrer" title="Tap / Scan to Pay" style={{ display: 'inline-block', textDecoration: 'none', color: 'inherit' }}>
                                <div style={{ padding: 4, background: '#fff', border: '1px solid #cbd5e1', display: 'inline-block' }}>
                                  <img src={(effectiveUpiId && upiQrUrl) ? upiQrUrl : c.paymentQr} alt="UPI QR" style={{ width: 86, height: 86, objectFit: 'contain', display: 'block', background: '#fff' }} />
                                </div>
                                <div style={{ fontSize: '5.5pt', fontWeight: 'bold', marginTop: 2, color: '#0369a1', textDecoration: 'underline' }}>Tap / Scan to Pay</div>
                              </a>
                            ) : (
                              <>
                                <div style={{ padding: 4, background: '#fff', border: '1px solid #cbd5e1', display: 'inline-block' }}>
                                  <img src={(effectiveUpiId && upiQrUrl) ? upiQrUrl : c.paymentQr} alt="UPI QR" style={{ width: 86, height: 86, objectFit: 'contain', display: 'block', background: '#fff' }} />
                                </div>
                                <div style={{ fontSize: '5.5pt', fontWeight: 'bold', marginTop: 2 }}>Scan QR to Pay</div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                  )}
                  <td style={{ width: (showBankDetails || showUpiQr) ? '50%' : '100%', padding: '4px 6px', verticalAlign: 'top' }}>
                    <div style={{ fontWeight: 'bold', marginBottom: 2 }}>Company's Tax Registration</div>
                    <div style={{ fontSize: '7pt' }}>
                      <div>VAT TIN: <CE onBlur={e => { markDirty(); setCompVat(e.target.innerText.trim()); }}>{compVat || c.vat || '-'}</CE></div>
                      <div>CST No.: <CE onBlur={e => { markDirty(); setCompCst(e.target.innerText.trim()); }}>{compCst || c.cst || '-'}</CE></div>
                      <div>GST No.: <CE onBlur={e => { markDirty(); setCompGst(e.target.innerText.trim()); }}>{compGst || c.companyGst || c.gst || '-'}</CE></div>
                      <div>PAN: <CE onBlur={e => { markDirty(); setCompPan(e.target.innerText.trim()); }}>{compPan || c.pan || '-'}</CE></div>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>

            {/* Declaration + Signature */}
            <div style={{ borderBottom: '1px solid #000', padding: '3px 6px', fontSize: '7pt' }}>
              <strong>Declaration:</strong> We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.
            </div>
            <div style={{ padding: '6px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '7pt', minHeight: 70 }}>
              <div style={{ textAlign: 'center', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
                Customer's Seal and Signature
              </div>
              <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end' }}>
                {c.seal && <img src={c.seal} alt="seal" style={{ maxWidth: 120, maxHeight: 55, objectFit: 'contain', marginBottom: 4 }} />}
                <div style={{ paddingTop: 4 }}>for <CE style={{ fontWeight: 'bold' }} onBlur={e => { setCompName(e.currentTarget.innerText.trim()); setIsDirty(true); }}>{compName || c.name || 'Company'}</CE><br /><span style={{ fontWeight: 'bold', fontSize: '6pt' }}>Authorised Signatory</span></div>
              </div>
            </div>

            {/* Footer */}
            <div style={{ textAlign: 'center', padding: '3px', fontSize: '6pt', color: '#555' }}>
              This is a Computer Generated Invoice
            </div>
          </>
        )}
      </div>
    </div>
  );

  if (!salesStepConfirmed) {
    return (
      <SalesPersonPromptModal
        lead={lead}
        customerName={buyerName || cust.customerName || ''}
        customerContact={buyerContact || cust.contact || ''}
        initialSalesPerson={salesPerson}
        subtitle={isDuplicate ? `Duplicate from ${duplicateFrom?.invoiceNumber || invNo}` : 'New Invoice'}
        onConfirm={(chosenRep) => {
          setSalesPerson(chosenRep || '');
          setSalesStepConfirmed(true);
        }}
        onClose={onClose}
      />
    );
  }

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-content fullscreen" style={{ background: '#1a2436', padding: 0 }}>
        {/* Toolbar */}
        <div className="no-print" style={{ display: 'flex', gap: '0.4rem', padding: '0.5rem 0.65rem', borderBottom: '1px solid rgba(255,255,255,0.08)', alignItems: 'center', background: '#1a2436', flexShrink: 0, zIndex: 10, flexWrap: 'wrap', maxWidth: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flex: '1 1 200px', minWidth: 0, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 800, fontSize: '0.94rem', color: 'var(--primary)', overflowWrap: 'anywhere' }}>Invoice {invNo}</span>
            {allVersions.length > 1 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', background: 'rgba(0,0,0,0.3)', padding: '2px 8px', borderRadius: '0.45rem', border: '1px solid var(--glass-border)', maxWidth: '100%' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)', fontWeight: 700 }}>Version:</span>
                <select
                  value={selectedVersionIdx}
                  onChange={e => loadVersion(parseInt(e.target.value, 10))}
                  style={{ width: 'auto', maxWidth: '100%', padding: '0.15rem 0.35rem', fontSize: '0.78rem', fontWeight: 800, borderRadius: '0.3rem', background: 'var(--bg-input)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.4)', cursor: 'pointer' }}
                >
                  {allVersions.map((v, idx) => (
                    <option key={v.id || idx} value={idx}>
                      v{v.version || idx + 1} ({v.invoiceDate || '—'}{idx === allVersions.length - 1 ? ' • Latest' : ''})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div
              className="no-print"
              title="Internal Sales Person (commission attribution only — never printed or exported on customer invoice)"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                background: 'rgba(0,0,0,0.3)',
                padding: '2px 8px',
                borderRadius: '0.45rem',
                border: `1px solid ${salesPerson ? `${getSalesPersonColor(salesPerson, teamMembers)}55` : 'var(--glass-border)'}`,
                maxWidth: '100%',
              }}
            >
              <UserCheck size={13} style={{ color: getSalesPersonColor(salesPerson, teamMembers), flexShrink: 0 }} />
              <span style={{ fontSize: '0.68rem', color: 'var(--text-dim)', fontWeight: 700, whiteSpace: 'nowrap' }}>Rep:</span>
              <select
                value={salesPerson}
                onChange={e => { markDirty(); setSalesPerson(e.target.value); }}
                style={{
                  width: 'auto',
                  minWidth: 96,
                  maxWidth: 165,
                  padding: '0.15rem 0.35rem',
                  fontSize: '0.76rem',
                  fontWeight: 800,
                  borderRadius: '0.3rem',
                  background: 'var(--bg-input)',
                  color: getSalesPersonColor(salesPerson, teamMembers),
                  border: '1px solid var(--glass-border)',
                  cursor: 'pointer',
                }}
              >
                <option value="">Unassigned</option>
                {teamMembers.filter(m => m.active !== false || m.name === salesPerson).map(m => (
                  <option key={m.id || m.name} value={m.name}>{m.name}</option>
                ))}
              </select>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary mobile-only"
            onClick={() => setShowOptions(o => !o)}
            style={showOptions ? { borderColor: 'var(--primary)', color: 'var(--primary)' } : undefined}
          >
            <SlidersHorizontal size={14} /> Options
          </button>
          <div className={`invoice-options-panel${showOptions ? ' open' : ''}`}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.78rem', fontWeight: 700, color: showBankDetails ? '#10b981' : 'var(--text-dim)', cursor: 'pointer', padding: '0.35rem 0.6rem', borderRadius: '0.5rem', border: '1px solid var(--glass-border)', background: 'var(--bg-input)' }} title="Show/Hide Bank Details on Invoice">
            <input
              type="checkbox"
              checked={showBankDetails}
              onChange={e => { markDirty(); setShowBankDetails(e.target.checked); }}
            />
            <span>Bank Details</span>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.78rem', fontWeight: 700, color: showUpiQr ? '#10b981' : 'var(--text-dim)', cursor: 'pointer', padding: '0.35rem 0.6rem', borderRadius: '0.5rem', border: '1px solid var(--glass-border)', background: 'var(--bg-input)' }} title="Show/Hide UPI ID & Payment QR Code on Invoice">
            <input
              type="checkbox"
              checked={showUpiQr}
              onChange={e => { markDirty(); setShowUpiQr(e.target.checked); }}
            />
            <span>UPI QR</span>
          </label>
          {showUpiQr && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.78rem', fontWeight: 700, color: prefillQrAmount ? '#10b981' : 'var(--text-dim)', cursor: 'pointer', padding: '0.35rem 0.6rem', borderRadius: '0.5rem', border: '1px solid var(--glass-border)', background: 'var(--bg-input)' }} title="Pre-fill invoice amount inside QR code (uncheck if customer's app blocks P2P amounts)">
              <input
                type="checkbox"
                checked={prefillQrAmount}
                onChange={e => setPrefillQrAmount(e.target.checked)}
              />
              <span>QR Amount</span>
            </label>
          )}
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.78rem', fontWeight: 700, color: saveClientPrices ? '#38bdf8' : 'var(--text-dim)', cursor: 'pointer', padding: '0.35rem 0.6rem', borderRadius: '0.5rem', border: '1px solid var(--glass-border)', background: 'var(--bg-input)' }} title="Save latest item prices with product name to this lead & client profile">
            <input
              type="checkbox"
              checked={saveClientPrices}
              onChange={e => setSaveClientPrices(e.target.checked)}
            />
            <Tag size={12} />
            <span>Save Client Prices</span>
          </label>
          </div>
          <button className="btn btn-secondary" onClick={() => setEditMode(e => !e)}
            title={editMode ? 'Click anywhere on the invoice to edit any text. Click Lock Edits when done.' : 'Makes every field on the invoice directly editable — click any text to change it'}
            style={{ background: editMode ? 'rgba(245,158,11,0.25)' : undefined, borderColor: editMode ? '#f59e0b' : undefined, color: editMode ? '#f59e0b' : undefined, fontWeight: editMode ? 700 : undefined }}>
            <Edit3 size={14} /> {editMode ? '✎ Full Edit ON — click any text' : 'Enable Full Edit'}
          </button>
          <button className="btn btn-secondary" onClick={saveVersion} disabled={saving}
            style={{ background: savedToast ? 'rgba(16,185,129,0.25)' : undefined, borderColor: savedToast ? '#10b981' : undefined, color: savedToast ? '#10b981' : undefined, transition: 'all 0.3s' }}>
            <Save size={14} />{saving ? ' Saving...' : savedToast ? ' ✓ Saved!' : ' Save Version'}
          </button>
          <button className="btn btn-secondary" onClick={handleExcelExport}><Download size={14} /> Excel</button>
          <button className="btn btn-secondary" onClick={handleDownloadPdf}><FileDown size={14} /> PDF</button>
          <button
            className="btn btn-secondary"
            onClick={handleSharePdf}
            disabled={sharingPdf}
            title="Share Proforma Invoice PDF on WhatsApp / Mobile"
            style={{ borderColor: 'rgba(37, 211, 102, 0.35)' }}
          >
            <MessageCircle size={14} style={{ color: '#25d366' }} /> {sharingPdf ? 'Preparing PDF...' : 'Share PDF'}
          </button>
          <button className="btn btn-primary" onClick={handlePrint}><Printer size={14} /> Print / PDF</button>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>

        <div id="printRoot" style={{ padding: isNarrowScreen ? '0.5rem' : '0.75rem', flex: 1, minHeight: 0, overflow: 'auto', WebkitOverflowScrolling: 'touch', WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}>
          {isNarrowScreen && (
            <div className="no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.72rem', color: '#94a3b8', marginBottom: '0.45rem', padding: '0.3rem 0.5rem', background: 'rgba(255,255,255,0.04)', borderRadius: '0.45rem' }}>
              <span>{fitScreenMobile ? 'Full A4 invoice fitted to screen' : '100% zoom — swipe to inspect'}</span>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setFitScreenMobile(f => !f)}
                style={{ fontSize: '0.7rem', padding: '0.2rem 0.55rem', minHeight: 26 }}
              >
                {fitScreenMobile ? '100% Zoom' : 'Fit to Screen'}
              </button>
            </div>
          )}
          {products?.length > 0 && (
            <div className="no-print" style={{ maxWidth: '210mm', margin: '0 auto 0.75rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '0.6rem', padding: '0.5rem 0.75rem' }}>
              <Tag size={14} style={{ color: '#38bdf8', flexShrink: 0 }} />
              <span style={{ fontSize: '0.76rem', color: '#cbd5e1', fontWeight: 700 }}>Quick Add Item:</span>
              <input
                list="invoice-quick-prods"
                value={quickPickName}
                onChange={e => setQuickPickName(e.target.value)}
                placeholder="Pick product (auto-fills client/catalog rate)..."
                style={{ flex: '1 1 160px', minWidth: 0, fontSize: '0.8rem', padding: '0.35rem 0.6rem', minHeight: 32 }}
              />
              <datalist id="invoice-quick-prods">
                {products.map(p => <option key={p.id} value={p.name} />)}
              </datalist>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!quickPickName.trim()}
                onClick={() => handleQuickAddCatalogProduct(quickPickName)}
                style={{ fontSize: '0.76rem', padding: '0.35rem 0.85rem', minHeight: 32 }}
              >
                + Add to Invoice
              </button>
            </div>
          )}
          {sharePrompt && (
            <div className="no-print" style={{ background: 'rgba(37, 211, 102, 0.14)', border: '1px solid rgba(37, 211, 102, 0.4)', color: '#4ade80', padding: '0.55rem 0.85rem', borderRadius: '0.5rem', fontSize: '0.8rem', marginBottom: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span>📄 Proforma Invoice PDF ready to attach in WhatsApp</span>
              <button className="btn btn-primary" style={{ padding: '4px 12px', fontSize: '0.78rem', minHeight: 30, background: '#25d366', borderColor: '#25d366', color: '#052e16', fontWeight: 800 }} onClick={handleSharePdf}>
                <MessageCircle size={14} /> Send PDF on WhatsApp
              </button>
            </div>
          )}
          {selectedVersionIdx < allVersions.length - 1 && (
            <div className="no-print" style={{ background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(245, 158, 11, 0.4)', color: '#f59e0b', padding: '0.5rem 0.85rem', borderRadius: '0.5rem', fontSize: '0.78rem', marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span>⚠️ You are viewing historical version <strong>v{allVersions[selectedVersionIdx]?.version || selectedVersionIdx + 1}</strong>. Editing and saving will create a new version (v{allVersions.length + 1}).</span>
              <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: '0.72rem', minHeight: 26 }} onClick={() => loadVersion(allVersions.length - 1)}>
                Switch to Latest (v{allVersions.length})
              </button>
            </div>
          )}
          <div data-invoice-zoom="true" style={mobileZoom < 1 ? { zoom: mobileZoom, width: '210mm', margin: '0 auto' } : undefined}>
            {InvoicePage({ items: page1Items, pageNum: 1, totalPages: showPage2 ? 2 : 1 })}
            {showPage2 && InvoicePage({ items: page2Items, pageNum: 2, totalPages: 2 })}
          </div>
        </div>
      </div>
    </div>
  );
}
