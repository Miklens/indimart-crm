const round2 = v => Math.round(((Number(v) || 0) + Number.EPSILON) * 100) / 100;

/**
 * Compute paise-accurate invoice subtotals, per-rate GST buckets (including taxable freight), round-off, and grand total.
 */
export function calculateInvoiceTotals(rawItems = [], freight = 0, freightGst = 0, roundOffOverride = null) {
  let subtotal = 0;
  let totalQty = 0;
  const taxGroups = {};

  (Array.isArray(rawItems) ? rawItems : []).forEach(item => {
    const qty = parseFloat(item?.qty) || 0;
    const price = parseFloat(item?.price) || 0;
    const base = round2(qty * price);
    const parsedRate = parseFloat(item?.gst);
    const rate = Number.isFinite(parsedRate) ? parsedRate : 5;
    const lineTax = round2(base * (rate / 100));

    subtotal = round2(subtotal + base);
    totalQty = round2(totalQty + qty);
    taxGroups[rate] = round2((taxGroups[rate] || 0) + lineTax);
  });

  const freightNum = round2(parseFloat(freight) || 0);
  const freightGstRate = parseFloat(freightGst) || 0;
  if (freightNum > 0 && freightGstRate > 0) {
    const freightTax = round2(freightNum * (freightGstRate / 100));
    taxGroups[freightGstRate] = round2((taxGroups[freightGstRate] || 0) + freightTax);
  }

  const totalTax = round2(Object.values(taxGroups).reduce((s, v) => s + v, 0));
  const rawTotal = round2(subtotal + totalTax + freightNum);
  const autoRoundOff = round2(Math.round(rawTotal) - rawTotal);
  const roundOff = roundOffOverride !== null ? round2(parseFloat(roundOffOverride) || 0) : autoRoundOff;
  const grandTotal = Math.max(0, round2(rawTotal + roundOff));

  return {
    subtotal,
    totalQty,
    taxGroups,
    freightNum,
    freightGstRate,
    totalTax,
    rawTotal,
    autoRoundOff,
    roundOff,
    grandTotal,
  };
}
