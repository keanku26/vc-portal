/* =========================================================================
   Vintage Cool Ops — Authentication, 4-Role Stage Navigation & Permissions
   * Every operational stage has its own dedicated menu tab!
   * Production entries are Owner-edit-only once submitted.
   * Field Sellers now have their own Credit tab to collect route debt.
   ========================================================================= */

const AUTH_KEY = 'vc_session_v1';

export function normalizeRole(role) {
  if (role === 'cousin' || role === 'owner') return 'owner';
  if (role === 'manager') return 'manager';
  if (role === 'production') return 'production';
  return 'employee';
}

export function roleLabel(role) {
  const r = normalizeRole(role);
  if (r === 'owner') return 'Owner';
  if (r === 'manager') return 'Manager';
  if (r === 'production') return 'Production';
  return 'Field Seller';
}

export async function pinHash(username, pin) {
  const text = `vintagecool:${String(username || '').trim().toLowerCase()}:${String(pin || '').trim()}`;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function getSavedSession() {
  try {
    const s = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null');
    if (s && s.username && s.role) {
      return { ...s, role: normalizeRole(s.role), rawRole: s.rawRole || s.role };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSession(user) {
  try {
    if (user) localStorage.setItem(AUTH_KEY, JSON.stringify(user));
    else localStorage.removeItem(AUTH_KEY);
  } catch {
    // ignore
  }
}

/* ---------- Stage-by-Stage Navigation Per Role (With Crisp SVG Icon Keys) ---------- */
export const ROLE_TABS = {
  owner: [
    { section: 'Overview', key: 'overview', icon: 'dashboard', label: 'Dashboard' },
    { section: 'Production & Stock', key: 'production', icon: 'factory', label: 'Production' },
    { key: 'stock', icon: 'stock', label: 'Stock' },
    { section: 'Field & Sales', key: 'trips', icon: 'truck', label: 'Trips & Routes' },
    { key: 'sales', icon: 'sales', label: 'Sales' },
    { key: 'credit', icon: 'credit', label: 'Credit' },
    { key: 'customers', icon: 'customers', label: 'Customers' },
    { section: 'Finance & Ledger', key: 'pl', icon: 'chart', label: 'Profit & Loss' },
    { key: 'expenses', icon: 'expense', label: 'Expenses' },
    { key: 'money', icon: 'money', label: 'Money' },
    { key: 'ledger', icon: 'ledger', label: 'Backdate Ledger' },
    { section: 'Administration', key: 'admin', icon: 'admin', label: 'Admin' },
  ],
  manager: [
    { section: 'Daily Ops', key: 'today', icon: 'today', label: 'Today' },
    { section: 'Production & Stock', key: 'production', icon: 'factory', label: 'Production' },
    { key: 'stock', icon: 'stock', label: 'Stock' },
    { section: 'Field & Sales', key: 'trips', icon: 'truck', label: 'Trips & Routes' },
    { key: 'sales', icon: 'sales', label: 'Sales' },
    { key: 'credit', icon: 'credit', label: 'Credit' },
    { key: 'customers', icon: 'customers', label: 'Customers' },
    { section: 'Finance & Ledger', key: 'expenses', icon: 'expense', label: 'Expenses' },
    { key: 'money', icon: 'money', label: 'Money' },
    { key: 'ledger', icon: 'ledger', label: 'Backdate Ledger' },
  ],
  employee: [
    { section: 'My Route', key: 'my-trip', icon: 'truck', label: 'My Trip' },
    { key: 'sell', icon: 'sales', label: 'Sell' },
    { key: 'credit', icon: 'credit', label: 'Credit' },
    { key: 'customers', icon: 'customers', label: 'Customers' },
  ],
  production: [
    { section: 'Factory', key: 'production', icon: 'factory', label: 'Production' },
  ],
};

export function defaultTabFor(role) {
  const tabs = ROLE_TABS[normalizeRole(role)] || ROLE_TABS.employee;
  return tabs[0].key;
}

export function canAccessTab(role, tabKey) {
  const tabs = ROLE_TABS[normalizeRole(role)] || [];
  return tabs.some((t) => t.key === tabKey);
}

/* ---------- Centralized Capability Matrix ---------- */
export const PERMS = {
  canViewPL: (r) => normalizeRole(r) === 'owner',
  canChangeDate: (r) => ['owner', 'manager'].includes(normalizeRole(r)),
  canLogExpense: (r) => ['owner', 'manager'].includes(normalizeRole(r)),
  canApproveCredit: (r) => ['owner', 'manager'].includes(normalizeRole(r)),
  canConfirmLoad: (r) => normalizeRole(r) === 'manager', // STRICT: Manager confirms loaded bags, not Owner
  canConfirmTrips: (r) => ['owner', 'manager'].includes(normalizeRole(r)),
  canLogProduction: (r) => ['owner', 'manager', 'production'].includes(normalizeRole(r)),
  canEditProduction: (r) => normalizeRole(r) === 'owner', // STRICT: Owner-only edit!
  canManageRoutes: (r) => ['owner', 'manager'].includes(normalizeRole(r)),
  canManageRoster: (r) => ['owner', 'manager'].includes(normalizeRole(r)),
  canManageAccounts: (r) => normalizeRole(r) === 'owner',
  canEditSettings: (r) => normalizeRole(r) === 'owner',
  canHardDelete: (r) => normalizeRole(r) === 'owner',
  canUndo: (r) => ['owner', 'manager'].includes(normalizeRole(r)),
};
