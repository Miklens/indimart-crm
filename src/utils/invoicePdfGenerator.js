import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import { numberToWords } from './dataConfig';

/**
 * Loads an image src (data URL or URL) into a PNG data URL with its natural aspect ratio.
 * Returns null safely if image loading fails or times out.
 */
async function loadRasterImage(src) {
  if (!src || typeof Image === 'undefined') return null;
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => done(null), 2500);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      clearTimeout(timer);
      try {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!w || !h) return done(null);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        done({ dataUrl: canvas.toDataURL('image/png'), width: w, height: h });
      } catch {
        done(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      done(null);
    };
    img.src = src;
  });
}

function fitDimensions(srcW, srcH, maxW, maxH) {
  if (!srcW || !srcH) return { w: maxW, h: maxH };
  const ratio = Math.min(maxW / srcW, maxH / srcH);
  return { w: srcW * ratio, h: srcH * ratio };
}

function fmtInr(num) {
  return (parseFloat(num) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function cleanText(val, fallback = '') {
  const s = val === undefined || val === null ? '' : String(val);
  // Replace Unicode rupee symbol or unsupported control characters so Helvetica never renders broken glyphs
  return (s.replace(/₹/g, 'Rs. ').replace(/\r\n/g, '\n').trim()) || fallback;
}

/**
 * Generates a 100% vector Proforma Invoice PDF (with crisp text, hairline borders,
 * embedded aspect-preserved logo/seal/QR images, and clickable UPI payment link).
 */
export async function generateProformaInvoicePdfBlob(data) {
  const {
    invNo = '',
    invDate = '',
    deliveryNote = '',
    paymentTerms = '',
    supplierRef = '',
    otherRef = '',
    buyerOrderNo = '',
    buyerOrderDate = '',
    despatchedThrough = '',
    destination = '',
    termsOfDelivery = '',
    compName = '',
    compAddress = '',
    compGst = '',
    compMobile = '',
    compEmail = '',
    compBankName = '',
    compAccNo = '',
    compBranch = '',
    compIfsc = '',
    compVat = '',
    compCst = '',
    compPan = '',
    buyerName = '',
    buyerCity = '',
    buyerState = '',
    buyerContact = '',
    buyerGst = '-',
    consigneeName = '',
    consigneeAddr = '',
    consigneeState = '',
    consigneeMob = '',
    consigneeGst = '-',
    items = [],
    subtotal = 0,
    totalQty = 0,
    taxGroups = {},
    isInterstate = false,
    freight = 0,
    freightGst = '0',
    roundOff = 0,
    grandTotal = 0,
    showBankDetails = true,
    showUpiQr = true,
    effectiveUpiId = '',
    upiUri = '',
    upiPayPageUrl = '',
    logoSrc = '',
    sealSrc = '',
    paymentQrSrc = '',
  } = data || {};

  // Generate high-res crisp QR if UPI URI is available, otherwise load uploaded payment QR
  let qrSrcToLoad = paymentQrSrc;
  if (showUpiQr && upiUri) {
    try {
      qrSrcToLoad = await QRCode.toDataURL(upiUri, {
        width: 360,
        margin: 1,
        errorCorrectionLevel: 'M',
      });
    } catch {
      qrSrcToLoad = paymentQrSrc;
    }
  }

  const [logoImg, sealImg, qrImg] = await Promise.all([
    logoSrc ? loadRasterImage(logoSrc) : null,
    sealSrc ? loadRasterImage(sealSrc) : null,
    showUpiQr && qrSrcToLoad ? loadRasterImage(qrSrcToLoad) : null,
  ]);

  const doc = new jsPDF({
    unit: 'mm',
    format: 'a4',
    orientation: 'portrait',
    compress: true,
  });

  const LEFT = 10;
  const RIGHT = 200;
  const WIDTH = RIGHT - LEFT; // 190mm
  const MID_X = LEFT + WIDTH / 2; // 105mm
  const RIGHT_MID_X = MID_X + WIDTH / 4; // 152.5mm
  const PAGE_BOTTOM_LIMIT = 282;

  const PAGE1_ROWS = 8;
  const page1Items = items.slice(0, PAGE1_ROWS);
  const page2Items = items.slice(PAGE1_ROWS);
  const pages = page2Items.length > 0 ? [page1Items, page2Items] : [page1Items];
  const totalPages = pages.length;

  const drawLabelValue = (x, y, maxW, label, value, boldVal = false, fontSize = 7.5) => {
    doc.setFontSize(fontSize);
    doc.setFont('helvetica', 'normal');
    doc.text(cleanText(label), x, y);
    const valY = y + 3.4;
    doc.setFont('helvetica', boldVal ? 'bold' : 'normal');
    const lines = doc.splitTextToSize(cleanText(value, ''), maxW);
    lines.forEach((ln, i) => {
      doc.text(ln, x, valY + i * 3.3);
    });
    return valY + Math.max(1, lines.length) * 3.3 + 0.8;
  };

  pages.forEach((pageItems, pIdx) => {
    if (pIdx > 0) doc.addPage();
    const pageNum = pIdx + 1;
    const isLastPage = pageNum === totalPages;

    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(0, 0, 0);

    // Page title & Page X of Y
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.text('Proforma Invoice', LEFT + WIDTH / 2, 12, { align: 'center' });
    doc.setFontSize(8);
    doc.text(`Page ${pageNum} of ${totalPages}`, RIGHT, 12, { align: 'right' });

    const boxTop = 14.5;
    let curY = boxTop;

    // ── HEADER SECTION (Left: Company + Billing + Delivery | Right: Invoice Metadata) ──
    const leftInnerX = LEFT + 2.5;
    const leftMaxW = MID_X - LEFT - 5;
    let ly = curY + 2.5;

    if (logoImg) {
      const { w, h } = fitDimensions(logoImg.width, logoImg.height, 44, 11);
      doc.addImage(logoImg.dataUrl, 'PNG', leftInnerX, ly, w, h, undefined, 'FAST');
      ly += h + 5.2;
    } else {
      ly += 3.5;
    }

    // Company Name
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    const compNameLines = doc.splitTextToSize(cleanText(compName || 'Company Name'), leftMaxW);
    compNameLines.forEach((ln, i) => {
      doc.text(ln, leftInnerX, ly + i * 4.2);
    });
    ly += compNameLines.length * 4.2 + 0.5;

    // Company Address + Contacts
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    if (cleanText(compAddress)) {
      const addrLines = doc.splitTextToSize(cleanText(compAddress), leftMaxW);
      addrLines.forEach((ln, i) => {
        doc.text(ln, leftInnerX, ly + i * 3.3);
      });
      ly += addrLines.length * 3.3 + 0.8;
    }
    doc.text(`GSTIN/UIN: ${cleanText(compGst, '-')}`, leftInnerX, ly); ly += 3.4;
    doc.text(`Mob:- ${cleanText(compMobile, '-')}`, leftInnerX, ly); ly += 3.4;
    doc.text(`E-Mail: ${cleanText(compEmail, '-')}`, leftInnerX, ly); ly += 2.2;

    // Divider before Billing Address
    doc.setLineWidth(0.25);
    doc.line(LEFT, ly, MID_X, ly);
    ly += 3.5;

    // Billing Address
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Billing Address:', leftInnerX, ly); ly += 3.6;
    const bNameLines = doc.splitTextToSize(cleanText(buyerName, '-'), leftMaxW);
    bNameLines.forEach((ln, i) => {
      doc.text(ln, leftInnerX, ly + i * 3.5);
    });
    ly += bNameLines.length * 3.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    if (cleanText(buyerCity)) {
      const bCityLines = doc.splitTextToSize(cleanText(buyerCity), leftMaxW);
      bCityLines.forEach((ln, i) => {
        doc.text(ln, leftInnerX, ly + i * 3.3);
      });
      ly += bCityLines.length * 3.3;
    }
    doc.text(`State: ${cleanText(buyerState, '-')}`, leftInnerX, ly); ly += 3.4;
    doc.text(`Mob:- ${cleanText(buyerContact, '-')}`, leftInnerX, ly); ly += 3.4;
    doc.text(`GSTN- ${cleanText(buyerGst, '-')}`, leftInnerX, ly); ly += 2.2;

    // Divider before Delivery Address
    doc.line(LEFT, ly, MID_X, ly);
    ly += 3.5;

    // Delivery Address
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Delivery Address:', leftInnerX, ly); ly += 3.6;
    const cNameLines = doc.splitTextToSize(cleanText(consigneeName || buyerName, '-'), leftMaxW);
    cNameLines.forEach((ln, i) => {
      doc.text(ln, leftInnerX, ly + i * 3.5);
    });
    ly += cNameLines.length * 3.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    if (cleanText(consigneeAddr || buyerCity)) {
      const cAddrLines = doc.splitTextToSize(cleanText(consigneeAddr || buyerCity), leftMaxW);
      cAddrLines.forEach((ln, i) => {
        doc.text(ln, leftInnerX, ly + i * 3.3);
      });
      ly += cAddrLines.length * 3.3;
    }
    doc.text(`State: ${cleanText(consigneeState || buyerState, '-')}`, leftInnerX, ly); ly += 3.4;
    doc.text(`Mob:- ${cleanText(consigneeMob || buyerContact, '-')}`, leftInnerX, ly); ly += 3.4;
    doc.text(`GSTN- ${cleanText(consigneeGst || buyerGst, '-')}`, leftInnerX, ly); ly += 2.5;

    // Right Column Metadata Grid
    let ry = curY + 3.5;
    const rColW = WIDTH / 4 - 4;
    const rPadL = MID_X + 2;
    const rPadR = RIGHT_MID_X + 2;

    const metaPairs = [
      ['Invoice No.', invNo, true, 'Dated', invDate, true],
      ['Delivery Note', deliveryNote, false, 'Mode/Terms of Payment', paymentTerms, true],
      ["Supplier's Ref.", supplierRef, false, 'Other Reference(s)', otherRef, true],
      ["Buyer's Order No.", buyerOrderNo, false, 'Dated', buyerOrderDate, false],
      ['Despatched through', despatchedThrough, false, 'Destination', destination, false],
    ];

    metaPairs.forEach(([l1, v1, b1, l2, v2, b2]) => {
      const endY1 = drawLabelValue(rPadL, ry, rColW, l1, v1, b1, 7.5);
      const endY2 = drawLabelValue(rPadR, ry, rColW, l2, v2, b2, 7.5);
      const nextY = Math.max(endY1, endY2);
      doc.setLineWidth(0.25);
      doc.line(RIGHT_MID_X, ry - 3.5, RIGHT_MID_X, nextY);
      doc.line(MID_X, nextY, RIGHT, nextY);
      ry = nextY + 3.5;
    });

    // Terms of Delivery row
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    const todLines = doc.splitTextToSize(`Terms of Delivery ${cleanText(termsOfDelivery)}`, WIDTH / 2 - 4);
    todLines.forEach((ln, i) => {
      doc.text(ln, rPadL, ry + i * 3.3);
    });
    ry += Math.max(1, todLines.length) * 3.3 + 2;

    const headerBottom = Math.max(ly, ry);
    doc.setLineWidth(0.25);
    doc.line(MID_X, boxTop, MID_X, headerBottom);
    doc.line(LEFT, headerBottom, RIGHT, headerBottom);
    curY = headerBottom;

    // ── ITEMS TABLE ──
    const cols = [
      { label: 'Sl.\nNo.', w: 10, align: 'center' },
      { label: 'HSN Code', w: 22, align: 'center' },
      { label: 'Description of Goods', w: 76, align: 'left' },
      { label: 'Quantity', w: 18, align: 'right' },
      { label: 'Rate', w: 20, align: 'right' },
      { label: 'GST', w: 11, align: 'center' },
      { label: 'per', w: 11, align: 'center' },
      { label: 'Amount', w: 22, align: 'right' },
    ];
    const colXs = [LEFT];
    cols.forEach((c, idx) => colXs.push(colXs[idx] + c.w));

    const thH = 8.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    cols.forEach((c, i) => {
      const cx = colXs[i];
      const lines = c.label.split('\n');
      const tx = c.align === 'left' ? cx + 1.5 : cx + c.w / 2;
      const startTextY = lines.length > 1 ? curY + 3.4 : curY + 5.2;
      lines.forEach((ln, li) => {
        doc.text(ln, tx, startTextY + li * 3.1, { align: c.align === 'left' ? 'left' : 'center' });
      });
      if (i > 0) doc.line(cx, curY, cx, curY + thH);
    });
    doc.line(LEFT, curY + thH, RIGHT, curY + thH);
    curY += thH;

    // Rows
    doc.setFontSize(7.5);
    const drawVerticalCols = (y1, y2) => {
      for (let i = 1; i < cols.length; i++) {
        doc.line(colXs[i], y1, colXs[i], y2);
      }
    };

    pageItems.forEach((item, idx) => {
      const globalIdx = pIdx === 0 ? idx : PAGE1_ROWS + idx;
      const qtyVal = parseFloat(item.qty) || 0;
      const rateVal = parseFloat(item.price) || 0;
      const amtVal = qtyVal * rateVal;
      const descText = cleanText(item.name || '');
      const descLines = doc.splitTextToSize(descText, cols[2].w - 3);
      const rowH = Math.max(5.5, descLines.length * 3.3 + 2.2);

      // Guard page break on very large multi-line item descriptions
      if (curY + rowH > PAGE_BOTTOM_LIMIT) {
        doc.setLineWidth(0.45);
        doc.rect(LEFT, boxTop, WIDTH, curY - boxTop);
        doc.addPage();
        curY = 14.5;
      }

      const rowTextY = curY + 3.8;
      doc.setFont('helvetica', 'normal');
      doc.text(String(globalIdx + 1), colXs[0] + cols[0].w / 2, rowTextY, { align: 'center' });

      // Underlined HSN Code
      const hsnStr = cleanText(item.hsn, '-');
      const hsnX = colXs[1] + cols[1].w / 2;
      doc.text(hsnStr, hsnX, rowTextY, { align: 'center' });
      const hsnW = doc.getTextWidth(hsnStr);
      doc.setLineWidth(0.2);
      doc.line(hsnX - hsnW / 2, rowTextY + 0.6, hsnX + hsnW / 2, rowTextY + 0.6);

      // Description
      descLines.forEach((ln, li) => {
        doc.text(ln, colXs[2] + 1.5, rowTextY + li * 3.3);
      });

      doc.text(qtyVal.toFixed(2), colXs[4] - 1.5, rowTextY, { align: 'right' });
      doc.text(rateVal.toFixed(2), colXs[5] - 1.5, rowTextY, { align: 'right' });
      doc.text(`${cleanText(item.gst, '5')}%`, colXs[5] + cols[5].w / 2, rowTextY, { align: 'center' });
      doc.text(cleanText(item.unit, 'Ltr'), colXs[6] + cols[6].w / 2, rowTextY, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.text(amtVal.toFixed(2), colXs[8] - 1.5, rowTextY, { align: 'right' });

      doc.setLineWidth(0.25);
      drawVerticalCols(curY, curY + rowH);
      curY += rowH;
    });

    // Empty filler rows on first page if fewer than 8 items
    if (pIdx === 0 && pageItems.length < PAGE1_ROWS) {
      const emptyCount = PAGE1_ROWS - pageItems.length;
      const emptyH = 4.6;
      for (let e = 0; e < emptyCount; e++) {
        drawVerticalCols(curY, curY + emptyH);
        curY += emptyH;
      }
    }

    if (isLastPage) {
      // Total Row
      const totH = 5.8;
      doc.setLineWidth(0.25);
      doc.line(LEFT, curY, RIGHT, curY);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text('Total', colXs[3] - 1.5, curY + 4, { align: 'right' });
      doc.text((parseFloat(totalQty) || 0).toFixed(2), colXs[4] - 1.5, curY + 4, { align: 'right' });
      doc.text((parseFloat(subtotal) || 0).toFixed(2), colXs[8] - 1.5, curY + 4, { align: 'right' });
      drawVerticalCols(curY, curY + totH);
      curY += totH;
      doc.line(LEFT, curY, RIGHT, curY);

      // Summary rows (Taxes, Other Charges, Round Off, Grand Total)
      const amtColX = RIGHT - 30;
      const drawSummaryRow = (label, valueStr, bold = false, fontSize = 8.5, thickBottom = false) => {
        const rowH = bold && fontSize >= 9 ? 6.5 : 5.5;
        doc.setFont('helvetica', bold ? 'bold' : 'normal');
        doc.setFontSize(fontSize);
        doc.text(cleanText(label), amtColX - 2, curY + 4, { align: 'right' });
        doc.text(cleanText(valueStr), RIGHT - 1.5, curY + 4, { align: 'right' });
        doc.setLineWidth(0.25);
        doc.line(amtColX, curY, amtColX, curY + rowH);
        curY += rowH;
        doc.setLineWidth(thickBottom ? 0.45 : 0.25);
        doc.line(LEFT, curY, RIGHT, curY);
      };

      Object.entries(taxGroups)
        .sort(([a], [b]) => +a - +b)
        .forEach(([rate, taxAmt]) => {
          if (isInterstate) {
            drawSummaryRow(`IGST @ ${rate}%`, Number(taxAmt).toFixed(2), true, 8.5);
          } else {
            const half = (Number(taxAmt) / 2).toFixed(2);
            const halfRate = Number(rate) / 2;
            drawSummaryRow(`CGST @ ${halfRate}%`, half, true, 8.5);
            drawSummaryRow(`SGST @ ${halfRate}%`, half, true, 8.5);
          }
        });

      const fgst = Number(freightGst) || 0;
      const freightLabel = fgst > 0
        ? `Other Charges (Freight/Pkg) + ${fgst}% GST`
        : 'Other Charges (Freight/Pkg)';
      drawSummaryRow(freightLabel, (parseFloat(freight) || 0).toFixed(2), false, 8.5);
      drawSummaryRow('Round off (+/-)', (parseFloat(roundOff) || 0).toFixed(2), false, 8.5);
      drawSummaryRow('GRAND TOTAL', `Rs. ${fmtInr(grandTotal)}`, true, 9, true);

      // Amount Chargeable in words
      const wordsStr = `${numberToWords(Math.round(grandTotal)) || 'Zero'} Rupees Only`;
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'normal');
      const prefixW = doc.getTextWidth('Amount Chargeable (in words): ');
      doc.text('Amount Chargeable (in words): ', LEFT + 2, curY + 4);
      doc.setFont('helvetica', 'bold');
      const wordLines = doc.splitTextToSize(wordsStr, WIDTH - 4 - prefixW);
      doc.text(wordLines[0] || '', LEFT + 2 + prefixW, curY + 4);
      let wordsH = 5.8;
      if (wordLines.length > 1) {
        wordLines.slice(1).forEach((ln, wi) => {
          doc.text(ln, LEFT + 2, curY + 4 + (wi + 1) * 3.4);
        });
        wordsH += (wordLines.length - 1) * 3.4;
      }
      curY += wordsH;
      doc.setLineWidth(0.25);
      doc.line(LEFT, curY, RIGHT, curY);

      // Bank Details + UPI QR + Tax Registration
      const showLeftBankCol = Boolean(showBankDetails || showUpiQr);
      let bankEndY = curY + 3.5;

      if (showLeftBankCol) {
        let by = curY + 3.5;
        const bankTextMaxW = qrImg ? 56 : leftMaxW;

        if (showBankDetails) {
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.5);
          doc.text("Company's Bank Details", leftInnerX, by); by += 3.5;
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7);
          const bankLines = [
            `Bank Name: ${cleanText(compBankName, '-')}`,
            `A/c No.: ${cleanText(compAccNo, '-')}`,
            `Branch: ${cleanText(compBranch, '-')}`,
            `IFS Code: ${cleanText(compIfsc, '-')}`,
          ];
          bankLines.forEach((line) => {
            const wrapped = doc.splitTextToSize(line, bankTextMaxW);
            wrapped.forEach((wl) => {
              doc.text(wl, leftInnerX, by);
              by += 3.1;
            });
          });
        }

        if (showUpiQr && (effectiveUpiId || !paymentQrSrc)) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7);
          doc.text(`UPI ID: ${cleanText(effectiveUpiId, 'NA')}`, leftInnerX, by);
          by += 3.3;
        }

        let qrBottomY = curY + 3;
        if (showUpiQr && qrImg) {
          const qrSize = 20;
          const qrX = MID_X - qrSize - 2.5;
          const qrY = curY + 2;
          doc.setDrawColor(203, 213, 225);
          doc.setLineWidth(0.25);
          doc.rect(qrX - 0.5, qrY - 0.5, qrSize + 1, qrSize + 1);
          doc.addImage(qrImg.dataUrl, 'PNG', qrX, qrY, qrSize, qrSize, undefined, 'FAST');
          doc.setDrawColor(0, 0, 0);

          const labelY = qrY + qrSize + 2.8;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(5.2);
          const tapUrl = upiPayPageUrl || upiUri;
          if (tapUrl) {
            const l1 = 'Scan QR or Tap';
            const l2 = 'for UPI Details';
            const l2Y = labelY + 2.3;
            doc.setTextColor(3, 105, 161);
            doc.text(l1, qrX + qrSize / 2, labelY, { align: 'center' });
            doc.text(l2, qrX + qrSize / 2, l2Y, { align: 'center' });
            const capW = Math.max(doc.getTextWidth(l1), doc.getTextWidth(l2));
            doc.setDrawColor(3, 105, 161);
            doc.setLineWidth(0.18);
            doc.line(qrX + qrSize / 2 - capW / 2, l2Y + 0.5, qrX + qrSize / 2 + capW / 2, l2Y + 0.5);
            doc.setDrawColor(0, 0, 0);
            doc.setTextColor(0, 0, 0);
            // Use standard https:// payment link so ALL PDF viewers (WhatsApp, Drive, Adobe, iOS) allow tapping
            doc.link(qrX - 1, qrY - 1, qrSize + 2, qrSize + 8, { url: tapUrl });
            qrBottomY = l2Y + 1.5;
          } else {
            doc.text('Scan to Pay', qrX + qrSize / 2, labelY, { align: 'center' });
            qrBottomY = labelY + 1.5;
          }
        }

        bankEndY = Math.max(by, qrBottomY);
      }

      // Tax Registration
      const taxX = showLeftBankCol ? MID_X + 2.5 : leftInnerX;
      let ty = curY + 3.5;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text("Company's Tax Registration", taxX, ty); ty += 3.5;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.text(`VAT TIN: ${cleanText(compVat, '-')}`, taxX, ty); ty += 3.1;
      doc.text(`CST No.: ${cleanText(compCst, '-')}`, taxX, ty); ty += 3.1;
      doc.text(`GST No.: ${cleanText(compGst, '-')}`, taxX, ty); ty += 3.1;
      doc.text(`PAN: ${cleanText(compPan, '-')}`, taxX, ty); ty += 3.1;
      const taxEndY = ty + 1;

      const bankTaxBottom = Math.max(bankEndY, taxEndY);
      doc.setLineWidth(0.25);
      if (showLeftBankCol) doc.line(MID_X, curY, MID_X, bankTaxBottom);
      doc.line(LEFT, bankTaxBottom, RIGHT, bankTaxBottom);
      curY = bankTaxBottom;

      // Declaration
      doc.setFontSize(7);
      doc.setFont('helvetica', 'bold');
      const decLabel = 'Declaration: ';
      const decLabelW = doc.getTextWidth(decLabel);
      doc.text(decLabel, LEFT + 2, curY + 3.6);
      doc.setFont('helvetica', 'normal');
      const decBody = 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.';
      const decLines = doc.splitTextToSize(decBody, WIDTH - 4 - decLabelW);
      doc.text(decLines[0] || '', LEFT + 2 + decLabelW, curY + 3.6);
      if (decLines.length > 1) {
        decLines.slice(1).forEach((ln, di) => doc.text(ln, LEFT + 2, curY + 3.6 + (di + 1) * 3));
      }
      const decH = 4.6 + Math.max(0, decLines.length - 1) * 3;
      curY += decH;
      doc.line(LEFT, curY, RIGHT, curY);

      // Signatures block
      const sigBlockH = sealImg ? 22 : 18;
      const sigBottom = curY + sigBlockH;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.text("Customer's Seal and Signature", LEFT + WIDTH * 0.25, sigBottom - 2, { align: 'center' });

      if (sealImg) {
        const { w, h } = fitDimensions(sealImg.width, sealImg.height, 30, 12.5);
        doc.addImage(sealImg.dataUrl, 'PNG', RIGHT - WIDTH * 0.25 - w / 2, curY + 1.5, w, h, undefined, 'FAST');
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.text(`for ${cleanText(compName, 'Company')}`, RIGHT - WIDTH * 0.25, sigBottom - 4.8, { align: 'center' });
      doc.setFontSize(6.2);
      doc.text('Authorised Signatory', RIGHT - WIDTH * 0.25, sigBottom - 1.6, { align: 'center' });

      curY = sigBottom;

      // Footer note inside box
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6);
      doc.setTextColor(85, 85, 85);
      doc.text('This is a Computer Generated Invoice', LEFT + WIDTH / 2, curY + 3.2, { align: 'center' });
      doc.setTextColor(0, 0, 0);
      curY += 4.5;
    } else {
      // Page 1 of multi-page: bottom margin line
      curY += 2;
    }

    // Outer border around page box
    doc.setLineWidth(0.45);
    doc.rect(LEFT, boxTop, WIDTH, curY - boxTop);
  });

  return doc.output('blob');
}
