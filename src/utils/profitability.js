import { isConfirmedOrderInvoice, normalizeContact, isValidContactPhone, stripHtmlTags } from './dataConfig';
import { parseInvoiceYmd } from './salesTeam';
import { createProductResolver } from './productIntelligence';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatYmLabel(ym) {
  if (!ym || ym === 'Unknown') return 'Undated';
  const [y, m] = ym.split('-');
  const idx = parseInt(m, 10) - 1;
  return idx >= 0 && idx < 12 && y ? `${SHORT_MONTHS[idx]} ${y}` : ym;
}

const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

/**
 * Compute product, customer, and monthly Gross Profit & Margin analytics
 * from confirmed order invoices and catalog `costPrice` values.
 *
 * Only items with a known `costPrice > 0` contribute to `costedRevenue` and `grossProfit`
 * so missing costs never artificially inflate margin percentages.
 */
export function computeProfitabilityAnalytics({
  invoiceHistory = [],
  products = [],
  dateFrom = '',
  dateTo = '',
} = {}) {
  const resolver = createProductResolver({ products, leads: [], invoiceHistory });
  const catalogById = new Map();
  const catalogByKey = new Map();
  (Array.isArray(products) ? products : []).forEach(p => {
    if (!p) return;
    if (p.id) catalogById.set(p.id, p);
    const resolved = resolver.resolve(p.name);
    if (resolved?.canonicalKey) catalogByKey.set(resolved.canonicalKey, p);
  });

  const productMap = new Map();
  const customerMap = new Map();
  const monthMap = new Map();
  const missingCostMap = new Map();

  let totalRevenue = 0;
  let costedRevenue = 0;
  let uncostedRevenue = 0;
  let totalCost = 0;
  let orderCount = 0;
  let costedItemCount = 0;
  let uncostedItemCount = 0;

  (Array.isArray(invoiceHistory) ? invoiceHistory : []).forEach(inv => {
    if (!inv || !isConfirmedOrderInvoice(inv)) return;
    const latest = inv.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    const ymd = parseInvoiceYmd(latest?.invoiceDate || inv.invoiceDate, inv.createdAt);
    if ((dateFrom || dateTo) && !inv.createdAt && !ymd) return;
    if (dateFrom && ymd && ymd < dateFrom) return;
    if (dateTo && ymd && ymd > dateTo) return;

    orderCount++;
    const ym = ymd && /^\d{4}-\d{2}/.test(ymd) ? ymd.slice(0, 7) : 'Unknown';
    if (!monthMap.has(ym)) {
      monthMap.set(ym, {
        ym,
        label: formatYmLabel(ym),
        revenue: 0,
        costedRevenue: 0,
        cost: 0,
        profit: 0,
        orders: 0,
      });
    }
    const mBucket = monthMap.get(ym);
    mBucket.orders++;

    const rawContact = inv.customerContact || inv.contact || '';
    const phone = isValidContactPhone(rawContact) ? normalizeContact(rawContact) : '';
    const custName = stripHtmlTags(latest?.customerName || inv.customerName || 'Unknown').trim() || 'Unknown';
    const custKey = phone || custName.toLowerCase() || inv.invoiceNumber;
    if (!customerMap.has(custKey)) {
      customerMap.set(custKey, {
        key: custKey,
        name: custName,
        contact: phone,
        revenue: 0,
        costedRevenue: 0,
        cost: 0,
        profit: 0,
        orders: 0,
      });
    }
    const cBucket = customerMap.get(custKey);
    cBucket.orders++;

    const seenProductOrders = new Set();

    (Array.isArray(latest?.items) ? latest.items : []).forEach(item => {
      if (!item) return;
      const qty = parseFloat(item.qty) || 0;
      const unitSell = parseFloat(item.price) || 0;
      if (qty <= 0 && unitSell <= 0) return;

      const lineRevenue = qty * unitSell;
      const resolved = resolver.resolve(item.name, item.linkedProduct);
      const catProd = (resolved?.catalogProduct)
        || (resolved?.canonicalKey ? catalogByKey.get(resolved.canonicalKey) : null)
        || null;

      const itemCostVal = parseFloat(item.costPrice);
      const catCostVal = parseFloat(catProd?.costPrice);
      const unitCost = (Number.isFinite(itemCostVal) && itemCostVal > 0)
        ? itemCostVal
        : ((Number.isFinite(catCostVal) && catCostVal > 0) ? catCostVal : 0);
      const hasCost = unitCost > 0;

      const lineCost = hasCost ? qty * unitCost : 0;
      const lineProfit = hasCost ? (lineRevenue - lineCost) : 0;

      totalRevenue += lineRevenue;
      mBucket.revenue += lineRevenue;
      cBucket.revenue += lineRevenue;

      if (hasCost) {
        costedItemCount++;
        costedRevenue += lineRevenue;
        totalCost += lineCost;
        mBucket.costedRevenue += lineRevenue;
        mBucket.cost += lineCost;
        mBucket.profit += lineProfit;
        cBucket.costedRevenue += lineRevenue;
        cBucket.cost += lineCost;
        cBucket.profit += lineProfit;
      } else {
        uncostedItemCount++;
        uncostedRevenue += lineRevenue;
        const missKey = resolved?.canonicalKey || String(item.name || '').trim().toLowerCase();
        if (missKey) {
          if (!missingCostMap.has(missKey)) {
            missingCostMap.set(missKey, {
              key: missKey,
              name: resolved?.displayName || item.name || 'Unnamed Product',
              revenue: 0,
              qty: 0,
            });
          }
          const miss = missingCostMap.get(missKey);
          miss.revenue += lineRevenue;
          miss.qty += qty;
        }
      }

      const pKey = resolved?.canonicalKey || String(item.name || 'other').trim().toLowerCase();
      if (!productMap.has(pKey)) {
        productMap.set(pKey, {
          key: pKey,
          name: catProd?.name || resolved?.displayName || item.name || 'Unnamed Product',
          category: resolved?.category || catProd?.category || 'Uncategorized',
          unit: catProd?.unit || item.unit || 'Unit',
          catalogProductId: catProd?.id || null,
          unitCost,
          qty: 0,
          revenue: 0,
          costedRevenue: 0,
          cost: 0,
          profit: 0,
          hasCost,
          orders: 0,
        });
      }
      const pBucket = productMap.get(pKey);
      pBucket.qty += qty;
      pBucket.revenue += lineRevenue;
      if (hasCost) {
        pBucket.hasCost = true;
        if (!pBucket.unitCost) pBucket.unitCost = unitCost;
        pBucket.costedRevenue += lineRevenue;
        pBucket.cost += lineCost;
        pBucket.profit += lineProfit;
      }
      if (!seenProductOrders.has(pKey)) {
        pBucket.orders++;
        seenProductOrders.add(pKey);
      }
    });
  });

  const grossProfit = costedRevenue - totalCost;
  const marginPct = costedRevenue > 0 ? round2((grossProfit / costedRevenue) * 100) : 0;
  const costCoveragePct = totalRevenue > 0 ? round2((costedRevenue / totalRevenue) * 100) : 0;

  const byProduct = Array.from(productMap.values())
    .map(p => ({
      ...p,
      qty: round2(p.qty),
      revenue: round2(p.revenue),
      costedRevenue: round2(p.costedRevenue),
      cost: round2(p.cost),
      profit: round2(p.profit),
      marginPct: p.costedRevenue > 0 ? round2((p.profit / p.costedRevenue) * 100) : null,
    }))
    .sort((a, b) => (b.profit - a.profit) || (b.revenue - a.revenue));

  const byCustomer = Array.from(customerMap.values())
    .map(c => ({
      ...c,
      revenue: round2(c.revenue),
      costedRevenue: round2(c.costedRevenue),
      cost: round2(c.cost),
      profit: round2(c.profit),
      marginPct: c.costedRevenue > 0 ? round2((c.profit / c.costedRevenue) * 100) : null,
    }))
    .sort((a, b) => (b.profit - a.profit) || (b.revenue - a.revenue));

  const byMonth = Array.from(monthMap.values())
    .map(m => ({
      ...m,
      revenue: round2(m.revenue),
      costedRevenue: round2(m.costedRevenue),
      cost: round2(m.cost),
      profit: round2(m.profit),
      marginPct: m.costedRevenue > 0 ? round2((m.profit / m.costedRevenue) * 100) : null,
    }))
    .sort((a, b) => {
      if (a.ym === 'Unknown') return 1;
      if (b.ym === 'Unknown') return -1;
      return b.ym.localeCompare(a.ym);
    });

  const missingCostProducts = Array.from(missingCostMap.values())
    .map(x => ({ ...x, revenue: round2(x.revenue), qty: round2(x.qty) }))
    .sort((a, b) => b.revenue - a.revenue);

  return {
    summary: {
      totalRevenue: round2(totalRevenue),
      costedRevenue: round2(costedRevenue),
      uncostedRevenue: round2(uncostedRevenue),
      totalCost: round2(totalCost),
      grossProfit: round2(grossProfit),
      marginPct,
      costCoveragePct,
      orderCount,
      costedItemCount,
      uncostedItemCount,
    },
    byProduct,
    byCustomer,
    byMonth,
    missingCostProducts,
  };
}
