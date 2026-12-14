/* =========================================================================
   Vintage Cool Ops — Accounting & Operational Metrics Engine
   Enforces the 3 Non-Negotiable Rules:
     1. Never double-count revenue (credit sales counted once; repayments = collections).
     2. Never invent financial data (empty prior periods report "No prior period data").
     3. Every dashboard metric reconciles deterministically from underlying rows.
   ========================================================================= */

import { daysBetween, fmtDay, parseDay, slugify, todayStr } from '../utils.js';

export const DEFAULT_PRODUCTS = [
  { id: 'sachet', name: 'Sachet Water (Bag)', unit: 'bags', active: true },
  { id: 'bottled', name: 'Bottled Water (Pack)', unit: 'packs', active: false },
  { id: 'dispenser', name: 'Dispenser Jar (19L)', unit: 'jars', active: false },
];

export const EXPENSE_SEGMENTS = {
  production: [
    'Salary',
    'Power',
    'Rolls',
    'Packing Bags',
    'Membrane',
    'Filter',
    'Anti-Scalant',
    'Repair Factory',
    'Miscellaneous',
  ],
  sales: [
    'Fuel',
    'Car Maintenance',
    'Insurance',
    'Roadworthy',
    'Miscellaneous',
  ],
};

export const DEFAULT_EXPENSE_CATEGORIES = [
  ...EXPENSE_SEGMENTS.production.map((c) => `Production: ${c}`),
  ...EXPENSE_SEGMENTS.sales.map((c) => `Sales: ${c}`),
];

export function resolveExpenseDepartment(exp) {
  if (!exp) return 'sales';
  if (exp.department === 'production' || exp.department === 'sales') return exp.department;
  const cat = String(exp.category || '').toLowerCase();
  if (cat.startsWith('production:') || cat.startsWith('production ·')) return 'production';
  if (cat.startsWith('sales:') || cat.startsWith('sales ·')) return 'sales';
  if (/(water|power|electric|roll|pack|membrane|filter|scalant|salar|factory|prod)/.test(cat)) return 'production';
  return 'sales';
}

export function cleanExpenseCategory(exp) {
  return String(exp?.category || 'Miscellaneous')
    .replace(/^(production|sales)\s*[:·-]\s*/i, '')
    .trim() || 'Miscellaneous';
}

export function getExpenseSegments(settings = {}) {
  if (
    settings.expenseSegments &&
    Array.isArray(settings.expenseSegments.production) &&
    Array.isArray(settings.expenseSegments.sales)
  ) {
    return {
      production: settings.expenseSegments.production.length
        ? settings.expenseSegments.production
        : [...EXPENSE_SEGMENTS.production],
      sales: settings.expenseSegments.sales.length
        ? settings.expenseSegments.sales
        : [...EXPENSE_SEGMENTS.sales],
    };
  }
  if (Array.isArray(settings.expenseCategories) && settings.expenseCategories.length) {
    const prod = [];
    const sales = [];
    settings.expenseCategories.forEach((raw) => {
      const s = String(raw || '').trim();
      if (!s) return;
      const dept = resolveExpenseDepartment({ category: s });
      const clean = cleanExpenseCategory({ category: s });
      if (dept === 'production') {
        if (!prod.includes(clean)) prod.push(clean);
      } else if (!sales.includes(clean)) {
        sales.push(clean);
      }
    });
    return {
      production: prod.length ? prod : [...EXPENSE_SEGMENTS.production],
      sales: sales.length ? sales : [...EXPENSE_SEGMENTS.sales],
    };
  }
  return {
    production: [...EXPENSE_SEGMENTS.production],
    sales: [...EXPENSE_SEGMENTS.sales],
  };
}

export const DEFAULT_TARGETS = {
  dailyRevenue: 0,
  weeklyRevenue: 0,
  monthlyRevenue: 0,
  annualRevenue: 0,
  monthlyBags: 0,
};

/* ---------- Rule 1: Clean Sales & P&L Calculation ---------- */
export function buildRejectedSaleSet(creditTransactions = []) {
  const set = new Set();
  creditTransactions.forEach((c) => {
    if (c.status === 'rejected' && c.sourceSaleId) set.add(c.sourceSaleId);
  });
  return set;
}

export function isSaleRejected(sale, rejectedSaleIds) {
  if (!sale) return false;
  if (sale.creditStatus === 'rejected') return true;
  if (rejectedSaleIds && sale.id && rejectedSaleIds.has(sale.id)) return true;
  return false;
}

export function summarizeSales(sales = [], rejectedSaleIds = null) {
  const t = {
    count: 0,
    bags: 0,
    free: 0,
    damaged: 0,
    grossSales: 0,
    rejectedCredit: 0,
    netSales: 0,
    cash: 0,
    momo: 0,
    credit: 0,
  };

  sales.forEach((s) => {
    const amt = Number(s.amount) || 0;
    const bags = Number(s.bags) || 0;
    const free = Number(s.freeBags) || 0;
    const damaged = Number(s.damagedBags) || 0;

    t.grossSales += amt;
    if (isSaleRejected(s, rejectedSaleIds)) {
      t.rejectedCredit += amt;
      return;
    }

    t.count += 1;
    t.bags += bags;
    t.free += free;
    t.damaged += damaged;
    t.netSales += amt;

    if (s.paymentType === 'cash') t.cash += amt;
    else if (s.paymentType === 'momo') t.momo += amt;
    else if (s.paymentType === 'credit') t.credit += amt;
  });

  return t;
}

export function summarizeExpenses(expenses = []) {
  let total = 0;
  let cash = 0;
  let momo = 0;
  let bank = 0;
  let productionTotal = 0;
  let salesTotal = 0;
  const byCategory = {};
  const byProdCat = {};
  const bySalesCat = {};

  expenses.forEach((e) => {
    const amt = Number(e.amount) || 0;
    total += amt;
    const m = e.paymentMethod || 'cash';
    if (m === 'momo') momo += amt;
    else if (m === 'bank') bank += amt;
    else cash += amt;

    const dept = resolveExpenseDepartment(e);
    const cleanCat = cleanExpenseCategory(e);
    const fullKey = `${dept === 'production' ? 'Production' : 'Sales'} · ${cleanCat}`;

    byCategory[fullKey] = (byCategory[fullKey] || 0) + amt;
    if (dept === 'production') {
      productionTotal += amt;
      byProdCat[cleanCat] = (byProdCat[cleanCat] || 0) + amt;
    } else {
      salesTotal += amt;
      bySalesCat[cleanCat] = (bySalesCat[cleanCat] || 0) + amt;
    }
  });

  const toList = (obj, denom) =>
    Object.entries(obj)
      .map(([category, amount]) => ({
        category,
        amount,
        sharePct: denom > 0 ? (amount / denom) * 100 : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

  return {
    total,
    cash,
    momo,
    bank,
    count: expenses.length,
    productionTotal,
    salesTotal,
    categories: toList(byCategory, total),
    productionCategories: toList(byProdCat, productionTotal),
    salesCategories: toList(bySalesCat, salesTotal),
  };
}

/* ---------- Damaged & Free Water Loss Accounting (Non-Cash Memo — Zero Double-Counting) ---------- */
export function computeLossSummary(sales = [], stockTx = [], expenses = [], rejectedSaleIds = null) {
  const s = summarizeSales(sales, rejectedSaleIds);
  const e = summarizeExpenses(expenses);

  const producedBags = (stockTx || [])
    .filter((x) => x.type === 'production')
    .reduce((a, x) => a + (Number(x.quantity) || 0), 0);
  const depotDamagedBags = (stockTx || [])
    .filter((x) => x.type === 'damage')
    .reduce((a, x) => a + (Number(x.quantity) || 0), 0);

  const routeDamagedBags = s.damaged;
  const freeBags = s.free;
  const totalDamagedBags = depotDamagedBags + routeDamagedBags;
  const totalShrinkageBags = totalDamagedBags + freeBags;

  const avgSellingPrice = s.bags > 0 ? s.netSales / s.bags : 7.5;
  const prodCostPerBag = producedBags > 0 && e.productionTotal > 0 ? e.productionTotal / producedBags : null;

  const depotDamageRetailVal = Math.round(depotDamagedBags * avgSellingPrice * 100) / 100;
  const routeDamageRetailVal = Math.round(routeDamagedBags * avgSellingPrice * 100) / 100;
  const totalDamageRetailVal = Math.round(totalDamagedBags * avgSellingPrice * 100) / 100;
  const freePromoRetailVal = Math.round(freeBags * avgSellingPrice * 100) / 100;

  const totalDamageCostVal = prodCostPerBag != null ? Math.round(totalDamagedBags * prodCostPerBag * 100) / 100 : null;
  const denom = producedBags > 0 ? producedBags : s.bags + totalShrinkageBags || 1;
  const damageRatePct = (totalDamagedBags / denom) * 100;
  const freeRatePct = (freeBags / denom) * 100;

  return {
    producedBags,
    depotDamagedBags,
    routeDamagedBags,
    totalDamagedBags,
    freeBags,
    totalShrinkageBags,
    avgSellingPrice,
    prodCostPerBag,
    depotDamageRetailVal,
    routeDamageRetailVal,
    totalDamageRetailVal,
    totalDamageCostVal,
    freePromoRetailVal,
    damageRatePct,
    freeRatePct,
  };
}

/* ---------- Customer Lifetime / Period Purchase Leaderboard (For Christmas & Loyalty Rewards) ---------- */
export function buildCustomerPurchaseRanking(customers = [], sales = [], credits = [], payments = [], rejectedSaleIds = null) {
  const byId = new Map();
  const byNameLower = new Map();

  customers
    .filter((c) => c.status !== 'rejected')
    .forEach((c) => {
      const entry = {
        customer: c,
        totalSpent: 0,
        totalBags: 0,
        orderCount: 0,
        cashSpent: 0,
        momoSpent: 0,
        creditSpent: 0,
        lastOrderDay: null,
        balance: computeCustomerBalance(c.id, credits, payments),
      };
      byId.set(c.id, entry);
      if (c.name) byNameLower.set(c.name.trim().toLowerCase(), entry);
    });

  sales.forEach((s) => {
    if (isSaleRejected(s, rejectedSaleIds)) return;
    let entry = s.customerId ? byId.get(s.customerId) : null;
    if (!entry && s.customerName) {
      entry = byNameLower.get(String(s.customerName).trim().toLowerCase()) || null;
    }
    if (!entry) return;
    const amt = Number(s.amount) || 0;
    const bags = Number(s.bags) || 0;
    entry.totalSpent += amt;
    entry.totalBags += bags;
    entry.orderCount += 1;
    if (s.paymentType === 'cash') entry.cashSpent += amt;
    else if (s.paymentType === 'momo') entry.momoSpent += amt;
    else if (s.paymentType === 'credit') entry.creditSpent += amt;
    if (s.day && (!entry.lastOrderDay || s.day > entry.lastOrderDay)) {
      entry.lastOrderDay = s.day;
    }
  });

  return Array.from(byId.values()).sort((a, b) => b.totalSpent - a.totalSpent || b.totalBags - a.totalBags);
}

export function isPaymentConfirmed(p) {
  return !!p && p.status !== 'rejected' && p.status !== 'pending';
}

export function summarizePayments(payments = []) {
  let total = 0;
  let cash = 0;
  let momo = 0;
  payments.forEach((p) => {
    if (!isPaymentConfirmed(p)) return;
    const amt = Number(p.amount) || 0;
    total += amt;
    if (p.method === 'momo') momo += amt;
    else cash += amt;
  });
  return { total, cash, momo };
}

export function computePL(sales = [], expenses = [], payments = [], rejectedSaleIds = null) {
  const s = summarizeSales(sales, rejectedSaleIds);
  const e = summarizeExpenses(expenses);
  const p = summarizePayments(payments);

  const netProfit = s.netSales - e.total;
  const marginPct = s.netSales > 0 ? (netProfit / s.netSales) * 100 : null;
  const cashCollected = s.cash + p.cash;
  const momoCollected = s.momo + p.momo;
  const totalCollected = cashCollected + momoCollected;
  const netCashInHand = cashCollected - e.cash;

  return {
    sales: s,
    expenses: e,
    collections: p,
    revenue: s.netSales,
    netProfit,
    marginPct,
    cashCollected,
    momoCollected,
    totalCollected,
    netCashInHand,
  };
}

/* ---------- Rule 2: Honest Period Comparison ---------- */
export function computeComparison(current, previous, prevLabel = 'previous period') {
  if (!previous || previous <= 0) {
    return {
      hasBaseline: false,
      diff: current,
      pct: null,
      direction: 'flat',
      text: `No ${prevLabel} data`,
    };
  }
  const diff = current - previous;
  const pct = (diff / previous) * 100;
  const up = diff >= 0;
  return {
    hasBaseline: true,
    diff,
    pct,
    direction: up ? 'up' : 'down',
    text: `${up ? '↑' : '↓'} ${Math.abs(pct).toFixed(1)}% vs ${prevLabel}`,
  };
}

/* ---------- Section C: Pro-Rated Target Pace ---------- */
export function computeTargetProgress(actual, target, range, refDay = todayStr()) {
  const goal = Number(target) || 0;
  if (goal <= 0) {
    return { configured: false, goal: 0, actual, remaining: 0, pct: 0, pacePct: 0, status: 'unset', statusLabel: 'No target set' };
  }
  const remaining = Math.max(0, goal - actual);
  const pct = Math.min(999, (actual / goal) * 100);

  const totalDays = daysBetween(range.from, range.to);
  let elapsedDays = totalDays;
  if (refDay < range.from) elapsedDays = 0;
  else if (refDay <= range.to) elapsedDays = daysBetween(range.from, refDay);

  const expectedByNow = (goal * elapsedDays) / totalDays;
  const pacePct = (elapsedDays / totalDays) * 100;

  let status = 'on_track';
  let statusLabel = 'On track';
  if (actual >= goal) {
    status = 'achieved';
    statusLabel = 'Target achieved';
  } else if (expectedByNow > 0 && actual < expectedByNow * 0.88) {
    status = 'needs_attention';
    statusLabel = 'Needs attention';
  }

  return {
    configured: true,
    goal,
    actual,
    remaining,
    pct,
    pacePct,
    expectedByNow,
    elapsedDays,
    totalDays,
    status,
    statusLabel,
  };
}

/* ---------- Section D: Selling Price & Product Analysis ---------- */
export function computePriceBreakdown(sales = [], approvedPrices = [7, 7.5, 8], rejectedSaleIds = null) {
  const approvedSet = new Set(approvedPrices.map((p) => Number(p).toFixed(2)));
  const map = new Map();
  let totalRev = 0;
  let totalBags = 0;

  sales.forEach((s) => {
    if (isSaleRejected(s, rejectedSaleIds)) return;
    const price = Number(s.pricePerBag) || 0;
    const key = price.toFixed(2);
    const cur = map.get(key) || {
      price,
      approved: approvedSet.has(key),
      bags: 0,
      revenue: 0,
      count: 0,
    };
    cur.bags += Number(s.bags) || 0;
    cur.revenue += Number(s.amount) || 0;
    cur.count += 1;
    totalBags += Number(s.bags) || 0;
    totalRev += Number(s.amount) || 0;
    map.set(key, cur);
  });

  const rows = Array.from(map.values())
    .map((r) => ({ ...r, sharePct: totalRev > 0 ? (r.revenue / totalRev) * 100 : 0 }))
    .sort((a, b) => a.price - b.price);

  const unapprovedCount = rows.filter((r) => !r.approved).reduce((a, r) => a + r.count, 0);
  return { rows, totalBags, totalRev, unapprovedCount };
}

export function computeProductBreakdown(sales = [], products = DEFAULT_PRODUCTS, rejectedSaleIds = null) {
  const labels = {};
  (products || DEFAULT_PRODUCTS).forEach((p) => {
    labels[p.id] = p;
  });
  const map = new Map();
  let totalRev = 0;

  sales.forEach((s) => {
    if (isSaleRejected(s, rejectedSaleIds)) return;
    const pid = s.product || 'sachet';
    const meta = labels[pid] || { id: pid, name: pid === 'sachet' ? 'Sachet Water (Bag)' : pid, unit: 'units' };
    const cur = map.get(pid) || { id: pid, name: meta.name, unit: meta.unit, qty: 0, revenue: 0 };
    cur.qty += Number(s.bags) || 0;
    cur.revenue += Number(s.amount) || 0;
    totalRev += Number(s.amount) || 0;
    map.set(pid, cur);
  });

  const rows = Array.from(map.values())
    .map((r) => ({ ...r, sharePct: totalRev > 0 ? (r.revenue / totalRev) * 100 : 0 }))
    .sort((a, b) => b.revenue - a.revenue);

  return { rows, totalRev };
}

/* ---------- Section E: Customer Balances & Credit Aging ---------- */
export function computeCustomerBalance(customerId, creditTransactions = [], customerPayments = []) {
  const approvedCredits = creditTransactions
    .filter((c) => c.customerId === customerId && c.status === 'approved')
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
  const validPayments = customerPayments
    .filter((p) => p.customerId === customerId && isPaymentConfirmed(p))
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  return Math.round((approvedCredits - validPayments) * 100) / 100;
}

export function computeCreditAging(customers = [], credits = [], payments = [], refDay = todayStr()) {
  const refMs = parseDay(refDay).getTime();
  const buckets = { d0_7: 0, d8_30: 0, d30p: 0 };
  let totalOutstanding = 0;
  let overdueAmount = 0;
  let oldestDays = 0;
  const owingList = [];

  customers.forEach((c) => {
    if (c.status === 'rejected') return;
    const bal = computeCustomerBalance(c.id, credits, payments);
    if (bal <= 0) return;

    // FIFO aging: allocate total payments against oldest approved credits first
    const approved = credits
      .filter((x) => x.customerId === c.id && x.status === 'approved')
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
    let paidLeft = payments
      .filter((p) => p.customerId === c.id && isPaymentConfirmed(p))
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    let custOldest = 0;
    let custOverdue = 0;

    approved.forEach((cr) => {
      const amt = Number(cr.amount) || 0;
      const unpaid = Math.max(0, amt - paidLeft);
      paidLeft = Math.max(0, paidLeft - amt);
      if (unpaid <= 0) return;

      const crDay = cr.date || (cr.ts ? fmtDay(new Date(cr.ts)) : refDay);
      const ageDays = Math.max(0, Math.round((refMs - parseDay(crDay).getTime()) / 86400000));
      if (ageDays > custOldest) custOldest = ageDays;
      if (ageDays > oldestDays) oldestDays = ageDays;

      const duePassed = cr.dueDate ? refDay > cr.dueDate : ageDays > 7;
      if (duePassed) custOverdue += unpaid;

      if (ageDays <= 7) buckets.d0_7 += unpaid;
      else if (ageDays <= 30) buckets.d8_30 += unpaid;
      else buckets.d30p += unpaid;
    });

    totalOutstanding += bal;
    overdueAmount += custOverdue;
    owingList.push({ customer: c, balance: bal, oldestDays: custOldest, overdue: custOverdue });
  });

  owingList.sort((a, b) => b.balance - a.balance);

  return {
    totalOutstanding: Math.round(totalOutstanding * 100) / 100,
    overdueAmount: Math.round(overdueAmount * 100) / 100,
    oldestDays,
    buckets,
    owingList,
  };
}

/* ---------- Section F: Warehouse Stock vs. Truck Stock & Carry-Over ---------- */
export function computeTripMetrics(trip, sales = [], payments = [], rejectedSaleIds = null) {
  const tripSales = sales.filter((s) => s.tripId === trip.id);
  const tSales = summarizeSales(tripSales, rejectedSaleIds);
  const empSlug = slugify(trip.employeeName || trip.employeeId || '');
  const matchingRoutePay = payments.filter(
    (p) => p.tripId === trip.id || (!p.tripId && p.collectedById && p.collectedById === empSlug)
  );
  const routePayments = matchingRoutePay.filter((p) => isPaymentConfirmed(p));
  const pendingRoutePayments = matchingRoutePay.filter((p) => p.status === 'pending');
  const routePay = summarizePayments(routePayments);
  const pendingRouteCash = pendingRoutePayments
    .filter((p) => p.method !== 'momo')
    .reduce((a, p) => a + (Number(p.amount) || 0), 0);
  const pendingRouteMomo = pendingRoutePayments
    .filter((p) => p.method === 'momo')
    .reduce((a, p) => a + (Number(p.amount) || 0), 0);

  const bagsLoaded = Number(trip.bagsLoaded) || 0;
  // Good sellable bags expected back on the truck = Loaded - Sold - Free - Damaged/Replaced
  const expectedUnsold = bagsLoaded - tSales.bags - tSales.free - tSales.damaged;
  const cashExpected = Math.round((tSales.cash + routePay.cash) * 100) / 100;
  const cashExpectedWithPending = Math.round((cashExpected + pendingRouteCash) * 100) / 100;
  const momoLogged = Math.round((tSales.momo + routePay.momo) * 100) / 100;

  const hasReturn = trip.bagsReturned != null;
  const bagsReturned = hasReturn ? Number(trip.bagsReturned) : null;
  const cashReturned = trip.cashReturned != null ? Number(trip.cashReturned) : null;

  const bagDiff = hasReturn ? bagsReturned - expectedUnsold : 0;
  const cashDiff = cashReturned != null ? Math.round((cashReturned - cashExpected) * 100) / 100 : 0;
  const rawDiscrepancy = hasReturn && (Math.abs(bagDiff) > 0 || Math.abs(cashDiff) > 0.01);
  const isResolved = !!(trip.discrepancyNote && String(trip.discrepancyNote).includes('[Owner Resolved:'));
  const hasDiscrepancy = rawDiscrepancy && !isResolved;

  const lastSaleTs = tripSales.reduce((mx, s) => Math.max(mx, s.ts || 0), 0);

  return {
    tripSales,
    bagsLoaded,
    bagsSold: tSales.bags,
    freeBags: tSales.free,
    damagedBags: tSales.damaged,
    revenue: tSales.netSales,
    cashSales: tSales.cash,
    momoSales: tSales.momo,
    creditSales: tSales.credit,
    routeCashCollections: routePay.cash,
    routeMomoCollections: routePay.momo,
    pendingRoutePayments,
    pendingRouteCash: Math.round(pendingRouteCash * 100) / 100,
    pendingRouteMomo: Math.round(pendingRouteMomo * 100) / 100,
    expectedUnsold,
    cashExpected,
    cashExpectedWithPending,
    momoLogged,
    bagsReturned,
    cashReturned,
    bagDiff,
    cashDiff,
    rawDiscrepancy,
    isResolved,
    hasDiscrepancy,
    lastSaleTs,
  };
}

function stockDeltaForRange(stockTx, trips, dayEmps, fromDay, toDay) {
  let openingExplicit = 0;
  let production = 0;
  let adjustment = 0;
  let depotDamage = 0;

  stockTx.forEach((x) => {
    const d = x.date || '';
    if ((fromDay && d < fromDay) || (toDay && d > toDay)) return;
    const q = Number(x.quantity) || 0;
    if (x.type === 'opening') openingExplicit += q;
    else if (x.type === 'production') production += q;
    else if (x.type === 'adjustment') adjustment += q;
    else if (x.type === 'damage') depotDamage += q;
  });

  // Prefer per-trip loads/returns; fall back to legacy day_employees for days with no trip rows
  const tripDays = new Set();
  let dispatched = 0;
  let returned = 0;
  let outOnActiveTrucks = 0;

  trips.forEach((t) => {
    const d = t.date || '';
    if ((fromDay && d < fromDay) || (toDay && d > toDay)) return;
    tripDays.add(`${d}|${slugify(t.employeeName || t.employeeId || '')}`);
    const loaded = Number(t.bagsLoaded) || 0;
    const ret = t.bagsReturned != null ? Number(t.bagsReturned) : 0;
    dispatched += loaded;
    returned += ret;
    if (t.status === 'active') outOnActiveTrucks += loaded;
  });

  (dayEmps || []).forEach((e) => {
    const d = e.day || '';
    if ((fromDay && d < fromDay) || (toDay && d > toDay)) return;
    if (tripDays.has(`${d}|${slugify(e.employeeName || e.id || '')}`)) return;
    const loaded = Number(e.bagsLoaded) || 0;
    const ret = e.bagsReturned != null ? Number(e.bagsReturned) : 0;
    dispatched += loaded;
    returned += ret;
    if (e.bagsLoaded != null && e.bagsReturned == null) outOnActiveTrucks += loaded;
  });

  return { openingExplicit, production, adjustment, depotDamage, dispatched, returned, outOnActiveTrucks };
}

export function computeStockSummary(allStockTx = [], allTrips = [], allDayEmps = [], fromDay, toDay) {
  // Carry-over opening stock = cumulative net stock strictly before fromDay
  const prior = stockDeltaForRange(allStockTx, allTrips, allDayEmps, null, null);
  const beforeFrom = fromDay
    ? stockDeltaForRange(
        allStockTx.filter((x) => (x.date || '') < fromDay),
        allTrips.filter((t) => (t.date || '') < fromDay),
        (allDayEmps || []).filter((e) => (e.day || '') < fromDay),
        null,
        null
      )
    : { openingExplicit: 0, production: 0, adjustment: 0, depotDamage: 0, dispatched: 0, returned: 0 };

  const carryOverOpening =
    beforeFrom.openingExplicit +
    beforeFrom.production +
    beforeFrom.adjustment -
    beforeFrom.depotDamage -
    beforeFrom.dispatched +
    beforeFrom.returned;

  const cur = stockDeltaForRange(allStockTx, allTrips, allDayEmps, fromDay, toDay);
  const openingStock = cur.openingExplicit > 0 ? cur.openingExplicit : Math.max(0, carryOverOpening);
  const warehouseClosing =
    openingStock + cur.production + cur.adjustment - cur.depotDamage - cur.dispatched + cur.returned;

  // Bags currently out on active trucks in the selected window
  const activeTruckTrips = allTrips.filter(
    (t) => t.status === 'active' && (!fromDay || t.date >= fromDay) && (!toDay || t.date <= toDay)
  );
  const activeTruckLoaded = activeTruckTrips.reduce((s, t) => s + (Number(t.bagsLoaded) || 0), 0);

  return {
    openingStock,
    carryOverUsed: cur.openingExplicit === 0 && carryOverOpening > 0,
    production: cur.production,
    adjustment: cur.adjustment,
    depotDamage: cur.depotDamage,
    dispatched: cur.dispatched,
    returned: cur.returned,
    warehouseClosing,
    activeTruckLoaded,
    activeTruckCount: activeTruckTrips.length,
    totalHistoricalClosing:
      prior.openingExplicit + prior.production + prior.adjustment - prior.depotDamage - prior.dispatched + prior.returned,
  };
}

/* ---------- Section B: Synchronized Revenue, Expense & Volume Buckets ---------- */
export function buildChartBuckets(periodKey, range, sales = [], expenses = [], rejectedSaleIds = null) {
  const byDayRev = {};
  const byDayBags = {};
  const byDayExp = {};

  sales.forEach((s) => {
    if (isSaleRejected(s, rejectedSaleIds)) return;
    const d = s.day || '';
    if (!d) return;
    byDayRev[d] = (byDayRev[d] || 0) + (Number(s.amount) || 0);
    byDayBags[d] = (byDayBags[d] || 0) + (Number(s.bags) || 0);
  });

  expenses.forEach((e) => {
    const d = e.date || '';
    if (!d) return;
    byDayExp[d] = (byDayExp[d] || 0) + (Number(e.amount) || 0);
  });

  const endDay = range.queryTo || range.to;
  const spanDays = daysBetween(range.from, endDay);

  // Yearly / YTD / >90 days: group by Month
  if (periodKey === 'ytd' || spanDays > 90) {
    const start = parseDay(range.from);
    const end = parseDay(endDay);
    const buckets = [];
    const cur = new Date(start.getFullYear(), start.getMonth(), 1);
    while (cur <= end) {
      const ym = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`;
      const rev = Object.keys(byDayRev)
        .filter((k) => k.startsWith(ym))
        .reduce((a, k) => a + byDayRev[k], 0);
      const bags = Object.keys(byDayBags)
        .filter((k) => k.startsWith(ym))
        .reduce((a, k) => a + byDayBags[k], 0);
      const exp = Object.keys(byDayExp)
        .filter((k) => k.startsWith(ym))
        .reduce((a, k) => a + byDayExp[k], 0);
      buckets.push({
        key: ym,
        label: cur.toLocaleDateString(undefined, { month: 'short' }),
        rev,
        exp,
        profit: rev - exp,
        bags,
      });
      cur.setMonth(cur.getMonth() + 1);
    }
    return buckets;
  }

  // Weekly (Mon-Sun): show all 7 weekdays
  const chartEnd = periodKey === 'week' ? range.to : endDay;
  const totalDays = daysBetween(range.from, chartEnd);
  const step = totalDays > 31 ? Math.ceil(totalDays / 14) : 1;
  const start = parseDay(range.from);
  const buckets = [];

  for (let i = 0; i < totalDays; i += step) {
    let rev = 0;
    let bags = 0;
    let exp = 0;
    for (let j = i; j < Math.min(totalDays, i + step); j++) {
      const dt = new Date(start);
      dt.setDate(start.getDate() + j);
      const k = fmtDay(dt);
      rev += byDayRev[k] || 0;
      bags += byDayBags[k] || 0;
      exp += byDayExp[k] || 0;
    }
    const dt = new Date(start);
    dt.setDate(start.getDate() + i);
    const label =
      periodKey === 'week'
        ? dt.toLocaleDateString(undefined, { weekday: 'short' })
        : totalDays > 31
          ? dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
          : String(dt.getDate());
    buckets.push({ key: fmtDay(dt), label, rev, exp, profit: rev - exp, bags });
  }
  return buckets;
}

/* ---------- Section G: Driver & Trip Performance Summary ---------- */
export function buildDriverPerformance(trips = [], sales = [], payments = [], rejectedSaleIds = null) {
  const byDriver = new Map();

  function ensure(name) {
    const key = slugify(name || 'Unknown');
    if (!byDriver.has(key)) {
      byDriver.set(key, {
        id: key,
        name: name || 'Unknown',
        trips: 0,
        unsettledTrips: 0,
        bagsLoaded: 0,
        bagsSold: 0,
        revenue: 0,
        cashExpected: 0,
        cashReturned: 0,
        creditIssued: 0,
        stockDiscrepancies: 0,
        cashVariance: 0,
      });
    }
    return byDriver.get(key);
  }

  const tripIdsCovered = new Set();

  trips.forEach((t) => {
    tripIdsCovered.add(t.id);
    const d = ensure(t.employeeName);
    const m = computeTripMetrics(t, sales, payments, rejectedSaleIds);
    d.trips += 1;
    if (t.status === 'active' || t.returnStatus === 'pending' || t.loadStatus === 'pending') {
      d.unsettledTrips += 1;
    }
    d.bagsLoaded += m.bagsLoaded;
    d.bagsSold += m.bagsSold;
    d.revenue += m.revenue;
    d.cashExpected += m.cashExpected;
    if (m.cashReturned != null) {
      d.cashReturned += m.cashReturned;
      d.cashVariance += m.cashDiff;
    }
    d.creditIssued += m.creditSales;
    if (m.hasDiscrepancy && Math.abs(m.bagDiff) > 0) d.stockDiscrepancies += 1;
  });

  // Include legacy sales not attached to a tripId
  sales.forEach((s) => {
    if (isSaleRejected(s, rejectedSaleIds)) return;
    if (s.tripId && tripIdsCovered.has(s.tripId)) return;
    const d = ensure(s.employeeName);
    d.bagsSold += Number(s.bags) || 0;
    d.revenue += Number(s.amount) || 0;
    if (s.paymentType === 'cash') d.cashExpected += Number(s.amount) || 0;
    if (s.paymentType === 'credit') d.creditIssued += Number(s.amount) || 0;
  });

  return Array.from(byDriver.values()).sort((a, b) => b.revenue - a.revenue);
}

/* ---------- Section H: Actionable Needs-Attention Alerts ---------- */
export function buildAlerts({
  todayTrips = [],
  todaySales = [],
  todayPayments = [],
  todayStockTx = [],
  pendingCredits = [],
  pendingPayments = [],
  pendingCustomers = [],
  creditAging = null,
  targetProgress = null,
  rejectedSaleIds = null,
  role = 'owner',
}) {
  const alerts = [];
  const prodToday = todayStockTx
    .filter((x) => x.type === 'production')
    .reduce((a, x) => a + (Number(x.quantity) || 0), 0);

  if (prodToday === 0) {
    alerts.push({
      severity: 'warn',
      title: 'No production logged yet today',
      what: 'Morning factory output has not been entered, so warehouse stock may appear low.',
      action: 'Key in today\'s bags produced',
      owner: 'Production Staff / Manager',
      nav: 'production',
    });
  }

  const pendingLoads = todayTrips.filter((t) => t.loadStatus === 'pending');
  if (pendingLoads.length > 0) {
    alerts.push({
      severity: 'warn',
      title: `${pendingLoads.length} truck load${pendingLoads.length > 1 ? 's' : ''} awaiting confirmation`,
      what: pendingLoads.map((t) => `${t.employeeName} (${t.bagsLoaded} bags)`).join(', '),
      action: 'Verify physical bag count & confirm',
      owner: 'Manager',
      nav: 'trips',
    });
  }

  const pendingReturns = todayTrips.filter((t) => t.returnStatus === 'pending');
  if (pendingReturns.length > 0) {
    alerts.push({
      severity: 'warn',
      title: `${pendingReturns.length} trip return${pendingReturns.length > 1 ? 's' : ''} awaiting sign-off`,
      what: pendingReturns.map((t) => `${t.employeeName} (${t.bagsReturned ?? 0} bags returned)`).join(', '),
      action: 'Count returned bags & cash and confirm',
      owner: 'Manager',
      nav: 'trips',
    });
  }

  let cashDiscTotal = 0;
  let bagDiscTrips = 0;
  todayTrips.forEach((t) => {
    const m = computeTripMetrics(t, todaySales, todayPayments, rejectedSaleIds);
    if (m.hasDiscrepancy) {
      if (Math.abs(m.cashDiff) > 0.01) cashDiscTotal += m.cashDiff;
      if (Math.abs(m.bagDiff) > 0) bagDiscTrips += 1;
    }
  });
  if (Math.abs(cashDiscTotal) > 0.01 || bagDiscTrips > 0) {
    alerts.push({
      severity: 'bad',
      title: 'Trip reconciliation discrepancy detected',
      what: `${bagDiscTrips ? `${bagDiscTrips} trip(s) with bag variance` : ''}${bagDiscTrips && Math.abs(cashDiscTotal) > 0.01 ? ' · ' : ''}${Math.abs(cashDiscTotal) > 0.01 ? `Cash variance: GH₵ ${Math.round(cashDiscTotal * 100) / 100}` : ''}`,
      action: 'Investigate trip & record explanation',
      owner: 'Manager / Owner',
      nav: 'trips',
    });
  }

  if (pendingCredits.length > 0) {
    const pendAmt = pendingCredits.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    alerts.push({
      severity: 'warn',
      title: `${pendingCredits.length} credit sale${pendingCredits.length > 1 ? 's' : ''} waiting review`,
      what: `GH₵ ${Math.round(pendAmt).toLocaleString()} in unapproved field credit does not count in Outstanding until reviewed.`,
      action: 'Approve or reject in Credit',
      owner: 'Manager / Owner',
      nav: 'credit',
    });
  }

  if (pendingPayments.length > 0) {
    const payAmt = pendingPayments.reduce((a, p) => a + (Number(p.amount) || 0), 0);
    alerts.push({
      severity: 'warn',
      title: `${pendingPayments.length} credit payment${pendingPayments.length > 1 ? 's' : ''} awaiting acknowledgement`,
      what: `GH₵ ${Math.round(payAmt).toLocaleString()} reported collected by field staff — customer balances stay unchanged until acknowledged.`,
      action: 'Acknowledge during trip reconciliation or in Credit',
      owner: 'Manager / Owner',
      nav: 'credit',
    });
  }

  if (pendingCustomers.length > 0) {
    alerts.push({
      severity: 'warn',
      title: `${pendingCustomers.length} new customer${pendingCustomers.length > 1 ? 's' : ''} waiting approval`,
      what: pendingCustomers.map((c) => c.name).slice(0, 3).join(', '),
      action: 'Review & approve in Customers',
      owner: 'Manager',
      nav: 'customers',
    });
  }

  if (role === 'owner' && creditAging && creditAging.overdueAmount > 0) {
    alerts.push({
      severity: 'bad',
      title: `Overdue customer credit: GH₵ ${Math.round(creditAging.overdueAmount).toLocaleString()}`,
      what: `Oldest unpaid balance is ${creditAging.oldestDays} days old across ${creditAging.owingList.filter((x) => x.overdue > 0).length} account(s).`,
      action: 'Follow up on collections',
      owner: 'Manager / Field Sellers',
      nav: 'credit',
    });
  }

  if (role === 'owner' && targetProgress && targetProgress.configured && targetProgress.status === 'needs_attention') {
    alerts.push({
      severity: 'warn',
      title: 'Revenue pace behind target',
      what: `At ${targetProgress.pct.toFixed(1)}% of target vs ${targetProgress.pacePct.toFixed(0)}% of period elapsed.`,
      action: 'Review top routes & active trucks',
      owner: 'Owner',
      nav: 'trips',
    });
  }

  return alerts;
}
