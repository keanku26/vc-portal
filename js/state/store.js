/* =========================================================================
   Vintage Cool Ops — Central Store, Smart Sync & Safe Write Helpers
   ========================================================================= */

import { createSupabaseClient, describeDbError, TABLES } from '../api/supabase.js';
import { enqueueOfflineOp, flushOfflineQueue, getOfflineQueue } from '../api/offlineQueue.js';
import { canAccessTab, defaultTabFor, normalizeRole, PERMS } from '../auth/session.js';
import { DEFAULT_EXPENSE_CATEGORIES, DEFAULT_PRODUCTS, DEFAULT_TARGETS, EXPENSE_SEGMENTS, getExpenseSegments } from './metrics.js';
import { showToast, slugify, todayStr, uid } from '../utils.js';

const LOCAL_SETTINGS_KEY = 'vc_ops_settings_ext_v2';

export function saveLocalSettingsFallback(ext) {
  try {
    localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(ext));
  } catch {
    // ignore
  }
}

function loadLocalSettingsFallback() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_SETTINGS_KEY) || 'null') || {};
  } catch {
    return {};
  }
}

export const state = {
  db: null,
  user: null,          // { username, name, role: 'owner'|'manager'|'employee'|'production', rawRole }
  ownerPreview: null,  // null or 'owner'|'manager'|'employee'|'production'
  activeTab: 'overview',
  subTabs: {
    field: 'trips',
    credit: 'credit',
    finance: 'expenses',
    admin: 'accounts',
    trips: 'trips',
    money: 'expenses',
  },
  currentDate: todayStr(),

  // Owner Dashboard period state
  periodKey: 'month',
  customFrom: '',
  customTo: '',
  chartMode: 'pl', // 'pl' (Revenue vs Expenses) | 'volume' (Revenue vs Bags)

  // Live operational caches
  settings: {
    companyName: 'Vintage Cool Natural Mineral Water',
    prices: [7, 7.5, 8],
    expenseCategories: [...DEFAULT_EXPENSE_CATEGORIES],
    expenseSegments: {
      production: [...EXPENSE_SEGMENTS.production],
      sales: [...EXPENSE_SEGMENTS.sales],
    },
    targets: { ...DEFAULT_TARGETS },
    products: [...DEFAULT_PRODUCTS],
  },
  users: [],
  roster: [],
  routes: [],
  customers: [],
  credits: [],
  payments: [],
  allStockTx: [],
  allTrips: [],
  dayEmployees: [],
  daySales: [],
  dayExpenses: [],
  auditLog: [],

  // Owner analytics cache (multi-period)
  ownerRangeData: null,
  ownerLoading: false,

  // UI transient state
  customerSearch: '',
  selectedCustomerId: null,
  driverFilter: 'all',
  lastSaleConfirm: null,
  offlineCount: 0,
  lastSyncedAt: null,
};

let listeners = [];
let pollHandle = null;

export function subscribe(fn) {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((x) => x !== fn);
  };
}

export function notify() {
  listeners.forEach((fn) => fn());
}

export function effectiveRole() {
  if (state.user && state.user.role === 'owner' && state.ownerPreview) {
    return normalizeRole(state.ownerPreview);
  }
  return state.user ? normalizeRole(state.user.role) : 'employee';
}

export function currentEmployeeSlug() {
  if (!state.user) return '';
  return slugify(state.user.name || state.user.username);
}

export async function initStore() {
  state.db = createSupabaseClient();
  state.offlineCount = getOfflineQueue().length;

  window.addEventListener('online', async () => {
    const res = await flushOfflineQueue(state.db);
    state.offlineCount = res.remaining;
    if (res.flushed > 0) {
      showToast(`Synced ${res.flushed} offline entr${res.flushed === 1 ? 'y' : 'ies'}`);
      await refreshCoreData();
    } else {
      notify();
    }
  });
  window.addEventListener('offline', () => notify());
}

export async function loadUsers() {
  if (!state.db) return [];
  const rows = await state.db.list(TABLES.users, 'select=*&limit=500');
  state.users = rows;
  return rows;
}

export async function refreshCoreData({ silent = false } = {}) {
  if (!state.db) return;
  try {
    // Try flushing any queued offline field records first
    if (getOfflineQueue().length > 0) {
      const res = await flushOfflineQueue(state.db);
      state.offlineCount = res.remaining;
      if (res.flushed > 0 && !silent) {
        showToast(`Synced ${res.flushed} offline record${res.flushed === 1 ? '' : 's'}`);
      }
    }

    const day = state.currentDate;
    const role = effectiveRole();

    // Production role only needs settings + stock transactions for fast loading
    if (role === 'production') {
      const [settingsDoc, stockRows] = await Promise.all([
        state.db.getDoc(TABLES.settings, 'general'),
        state.db.listAll(TABLES.stockTransactions, 'select=*'),
      ]);
      applySettings(settingsDoc);
      state.allStockTx = stockRows;
      state.lastSyncedAt = Date.now();
      notify();
      return;
    }

    const [
      settingsDoc,
      roster,
      routes,
      customers,
      credits,
      payments,
      daySales,
      dayEmployees,
      trips,
      stockTx,
      dayExpenses,
      users,
      auditLog,
    ] = await Promise.all([
      state.db.getDoc(TABLES.settings, 'general'),
      state.db.list(TABLES.roster, 'select=*&limit=500'),
      state.db.list(TABLES.routes, 'select=*&limit=500'),
      state.db.listAll(TABLES.customers, 'select=*'),
      state.db.listAll(TABLES.creditTransactions, 'select=*'),
      state.db.listAll(TABLES.customerPayments, 'select=*'),
      state.db.listAll(TABLES.daySales, `day=eq.${encodeURIComponent(day)}&select=*`),
      state.db.list(TABLES.dayEmployees, `day=eq.${encodeURIComponent(day)}&select=*&limit=500`),
      state.db.listAll(TABLES.trips, 'select=*'),
      state.db.listAll(TABLES.stockTransactions, 'select=*'),
      PERMS.canLogExpense(role) ? state.db.range(TABLES.expenses, day, day) : Promise.resolve([]),
      PERMS.canManageAccounts(role) ? state.db.list(TABLES.users, 'select=*&limit=500') : Promise.resolve(state.users),
      PERMS.canManageAccounts(role) ? state.db.list(TABLES.auditLog, 'select=*&order=ts.desc&limit=150') : Promise.resolve([]),
    ]);

    applySettings(settingsDoc);
    state.roster = roster;
    state.routes = routes;
    state.customers = customers;
    state.credits = credits;
    state.payments = payments;
    state.daySales = daySales.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    state.dayEmployees = dayEmployees;
    state.allTrips = trips;
    state.allStockTx = stockTx;
    state.dayExpenses = dayExpenses.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    if (PERMS.canManageAccounts(role)) {
      state.users = users;
      state.auditLog = auditLog.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    }
    state.lastSyncedAt = Date.now();
    notify();
  } catch (err) {
    if (!silent) showToast(describeDbError(err));
  }
}

function applySettings(doc) {
  const localExt = loadLocalSettingsFallback();
  const merged = { ...localExt, ...(doc || {}) };
  const segs = getExpenseSegments({
    expenseSegments: doc?.expenseSegments || localExt.expenseSegments,
    expenseCategories: doc?.expenseCategories || localExt.expenseCategories,
  });
  state.settings = {
    companyName: merged.companyName || 'Vintage Cool Natural Mineral Water',
    prices: Array.isArray(merged.prices) && merged.prices.length ? merged.prices.map(Number) : [7, 7.5, 8],
    expenseSegments: segs,
    expenseCategories: [
      ...segs.production.map((c) => `Production: ${c}`),
      ...segs.sales.map((c) => `Sales: ${c}`),
    ],
    targets: { ...DEFAULT_TARGETS, ...(localExt.targets || {}), ...(doc?.targets || {}) },
    products:
      Array.isArray(doc?.products) && doc.products.length
        ? doc.products
        : Array.isArray(localExt.products) && localExt.products.length
          ? localExt.products
          : [...DEFAULT_PRODUCTS],
  };
}

export async function loadOwnerAnalytics(fromDay, toDay) {
  if (!state.db || !PERMS.canViewPL(effectiveRole())) return null;
  state.ownerLoading = true;
  notify();
  try {
    const [sales, expenses, payments, trips, stockTx, dayEmps] = await Promise.all([
      state.db.range(TABLES.daySales, fromDay, toDay),
      state.db.range(TABLES.expenses, fromDay, toDay),
      state.db.range(TABLES.customerPayments, fromDay, toDay),
      state.db.range(TABLES.trips, fromDay, toDay),
      state.db.range(TABLES.stockTransactions, fromDay, toDay),
      state.db.range(TABLES.dayEmployees, fromDay, toDay),
    ]);
    state.ownerRangeData = { from: fromDay, to: toDay, sales, expenses, payments, trips, stockTx, dayEmps };
    state.ownerLoading = false;
    notify();
    return state.ownerRangeData;
  } catch (err) {
    state.ownerLoading = false;
    notify();
    showToast(describeDbError(err));
    return null;
  }
}

export function startBackgroundSync() {
  stopBackgroundSync();
  // Gentle 20-second refresh (replaces the old 10x 4-second full-table polling storm)
  pollHandle = setInterval(() => {
    if (document.hidden || !state.user) return;
    // Skip poll if a user is actively typing inside a form input
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    refreshCoreData({ silent: true });
  }, 20000);
}

export function stopBackgroundSync() {
  if (pollHandle) clearInterval(pollHandle);
  pollHandle = null;
}

export function setTab(tabKey, subtab = null) {
  const role = effectiveRole();
  const target = canAccessTab(role, tabKey) ? tabKey : defaultTabFor(role);
  state.activeTab = target;
  if (subtab) state.subTabs[target] = subtab;
  notify();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export function setSubTab(tabKey, subtab) {
  state.subTabs[tabKey] = subtab;
  notify();
}

export async function logAudit(action, entity, entityId, details = {}) {
  if (!state.db || !state.user) return;
  try {
    await state.db.insert(TABLES.auditLog, {
      id: uid(),
      date: state.currentDate,
      actor: state.user.name || state.user.username,
      role: effectiveRole(),
      action,
      entity,
      entityId: entityId || '',
      details,
      ts: Date.now(),
    });
  } catch {
    // Non-blocking if audit_log table hasn't been migrated yet
  }
}

/* ---------- Offline-Safe Field Sale & Payment Writers ---------- */
export async function recordSaleWithOfflineSupport(saleObj, creditObj = null) {
  const sale = { ...saleObj, id: saleObj.id || uid() };
  const credit = creditObj ? { ...creditObj, id: creditObj.id || uid(), sourceSaleId: sale.id } : null;

  try {
    await state.db.insert(TABLES.daySales, sale);
    if (credit) await state.db.insert(TABLES.creditTransactions, credit);
    state.daySales = [sale, ...state.daySales];
    if (credit) state.credits = [credit, ...state.credits];
    state.ownerRangeData = null;
    notify();
    return { queued: false, sale, credit };
  } catch (err) {
    if (err.code === 'unavailable' || err instanceof TypeError || !navigator.onLine) {
      state.offlineCount = enqueueOfflineOp({ kind: 'sale', sale, credit });
      state.daySales = [sale, ...state.daySales];
      if (credit) state.credits = [credit, ...state.credits];
      notify();
      return { queued: true, sale, credit };
    }
    throw err;
  }
}

export async function recordPaymentWithOfflineSupport(paymentObj) {
  const payment = { ...paymentObj, id: paymentObj.id || uid() };
  try {
    await state.db.insert(TABLES.customerPayments, payment);
    state.payments = [payment, ...state.payments];
    state.ownerRangeData = null;
    await logAudit('record_payment', 'customer_payments', payment.id, {
      customerId: payment.customerId,
      amount: payment.amount,
      method: payment.method,
    });
    notify();
    return { queued: false, payment };
  } catch (err) {
    if (err.code === 'unavailable' || err instanceof TypeError || !navigator.onLine) {
      state.offlineCount = enqueueOfflineOp({ kind: 'payment', payment });
      state.payments = [payment, ...state.payments];
      notify();
      return { queued: true, payment };
    }
    throw err;
  }
}

export async function recordProductionWithOfflineSupport(stockObj) {
  const stock = { ...stockObj, id: stockObj.id || uid() };
  try {
    await state.db.insert(TABLES.stockTransactions, stock);
    state.allStockTx = [stock, ...state.allStockTx];
    state.ownerRangeData = null;
    await logAudit(`stock_${stock.type}`, 'stock_transactions', stock.id, {
      quantity: stock.quantity,
      note: stock.note,
    });
    notify();
    return { queued: false, stock };
  } catch (err) {
    if (err.code === 'unavailable' || err instanceof TypeError || !navigator.onLine) {
      state.offlineCount = enqueueOfflineOp({ kind: 'stock', stock });
      state.allStockTx = [stock, ...state.allStockTx];
      notify();
      return { queued: true, stock };
    }
    throw err;
  }
}

/* ---------- Input-Preserving DOM Render ---------- */
export function preserveInputsAndRender(container, html, wireFn) {
  const values = {};
  let focusedId = null;
  let selStart = null;
  let selEnd = null;

  container.querySelectorAll('input[id], select[id], textarea[id]').forEach((el) => {
    values[el.id] = el.type === 'checkbox' ? el.checked : el.value;
    if (document.activeElement === el) {
      focusedId = el.id;
      try {
        selStart = el.selectionStart;
        selEnd = el.selectionEnd;
      } catch {
        // ignore
      }
    }
  });

  container.innerHTML = html;
  if (wireFn) wireFn(container);

  Object.keys(values).forEach((id) => {
    const el = container.querySelector(`#${CSS.escape(id)}`);
    if (!el || el.dataset.noPreserve === '1') return;
    if (el.type === 'checkbox') el.checked = values[id];
    else if (el.value === '' && values[id] !== '') el.value = values[id];
  });

  if (focusedId) {
    const el = container.querySelector(`#${CSS.escape(focusedId)}`);
    if (el) {
      el.focus();
      if (selStart != null) {
        try {
          el.setSelectionRange(selStart, selEnd);
        } catch {
          // ignore
        }
      }
    }
  }
}
