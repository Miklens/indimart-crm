/**
 * Compute invoice subtotals, per-rate GST buckets (including taxable freight), round-off, and grand total.
 */
export function calculateInvoiceTotals(rawItems = [], freight = 0, freightGst = 0, roundOffOverride = null) {
  let subtotal = 0;
  let totalQty = 0;
  const taxGroups = {};

  (Array.isArray(rawItems) ? rawItems : []).forEach(item => {
    const qty = parseFloat(item?.qty) || 0;
    const price = parseFloat(item?.price) || 0;
    const base = qty * price;
    const parsedRate = parseFloat(item?.gst);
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
  const roundOff = roundOffOverride !== null ? (parseFloat(roundOffOverride) || 0) : autoRoundOff;
  const grandTotal = Math.max(0, rawTotal + roundOff);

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
