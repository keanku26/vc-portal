/* =========================================================================
   Vintage Cool Ops — Supabase REST Adapter (Additive & Backward-Compatible)
   * Keeps 100% compatibility with existing live pilot tables.
   * Gracefully degrades if optional new tables (expenses, audit_log) or
     additive columns have not been migrated yet.
   ========================================================================= */

import { uid } from '../utils.js';

const SUPA_URL = 'https://enqmncwfubzoxlsbpjrl.supabase.co';
const SUPA_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVucW1uY3dmdWJ6b3hsc2JwanJsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTEwNzcwNjQsImV4cCI6MjEwNjY1MzA2NH0.BTR5pz_Vkb4rPWR1F6DSbBSNFcfrOulIdmOeVNIEsYo';

export const TABLES = {
  users: 'users',
  roster: 'roster',
  settings: 'settings',
  routes: 'routes',
  trips: 'trips',
  dayEmployees: 'day_employees',
  daySales: 'day_sales',
  customers: 'customers',
  creditTransactions: 'credit_transactions',
  customerPayments: 'customer_payments',
  stockTransactions: 'stock_transactions',
  expenses: 'expenses',
  auditLog: 'audit_log',
};

const OPTIONAL_TABLES = new Set(['expenses', 'audit_log']);

export function createSupabaseClient() {
  const missingTables = new Set();

  function headers(prefer) {
    const h = {
      apikey: SUPA_KEY,
      Authorization: `Bearer ${SUPA_KEY}`,
      'Content-Type': 'application/json',
    };
    if (prefer) h.Prefer = prefer;
    return h;
  }

  async function req(path, opts = {}) {
    const tableName = path.split('?')[0];
    const res = await fetch(`${SUPA_URL}/rest/v1/${path}`, {
      method: opts.method || 'GET',
      headers: headers(opts.prefer),
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });

    if (!res.ok) {
      let errBody = '';
      try {
        errBody = await res.text();
      } catch {
        // ignore
      }
      const isMissingTable =
        res.status === 404 ||
        errBody.includes('PGRST205') ||
        errBody.includes('does not exist') ||
        errBody.includes('Could not find the table');

      if (isMissingTable && OPTIONAL_TABLES.has(tableName)) {
        missingTables.add(tableName);
        if ((opts.method || 'GET') === 'GET') return [];
        const err = new Error(`Table "${tableName}" not migrated yet. Run 001_additive_upgrade.sql in Supabase.`);
        err.code = 'missing_table';
        err.table = tableName;
        throw err;
      }

      const isMissingColumn = res.status === 400 && (errBody.includes('PGRST204') || errBody.includes('Could not find the'));
      const err = new Error(errBody || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = isMissingColumn
        ? 'missing_column'
        : res.status === 409
          ? 'conflict'
          : res.status >= 500 || res.status === 0
            ? 'unavailable'
            : 'invalid_argument';
      err.raw = errBody;
      throw err;
    }

    const txt = await res.text();
    return txt ? JSON.parse(txt) : null;
  }

  // Safely retry writes without unknown additive columns if SQL migration hasn't run yet
  async function writeWithColumnFallback(table, path, method, prefer, payload) {
    try {
      return await req(path, { method, prefer, body: payload });
    } catch (err) {
      if (err.code !== 'missing_column' || !err.raw) throw err;
      const match = err.raw.match(/'([^']+)' column/);
      if (match && match[1] && Object.prototype.hasOwnProperty.call(payload, match[1])) {
        const cleaned = { ...payload };
        delete cleaned[match[1]];
        return writeWithColumnFallback(table, path, method, prefer, cleaned);
      }
      throw err;
    }
  }

  return {
    getMissingTables() {
      return Array.from(missingTables);
    },

    async list(table, query = 'select=*&limit=2000') {
      const rows = await req(`${table}?${query}`);
      return Array.isArray(rows) ? rows : [];
    },

    // Paginate cleanly past Supabase PostgREST's 1,000-row per-request cap
    async listAll(table, filterQuery = 'select=*', maxPages = 30) {
      const pageSize = 1000;
      const base = filterQuery.includes('select=') ? filterQuery : `select=*&${filterQuery}`;
      const orderClause = base.includes('order=') ? '' : '&order=id.asc';
      const all = [];
      for (let page = 0; page < maxPages; page++) {
        const offset = page * pageSize;
        const rows = await req(`${table}?${base}${orderClause}&limit=${pageSize}&offset=${offset}`);
        if (!Array.isArray(rows) || !rows.length) break;
        all.push(...rows);
        if (rows.length < pageSize) break;
      }
      return all;
    },

    async getDoc(table, id) {
      const rows = await req(`${table}?id=eq.${encodeURIComponent(id)}&select=*`);
      return rows && rows[0] ? rows[0] : null;
    },

    async range(table, fromDay, toDay) {
      if (table === TABLES.daySales || table === TABLES.dayEmployees) {
        return this.listAll(table, `day=gte.${fromDay}&day=lte.${toDay}&select=*`);
      }
      if (table === TABLES.customerPayments) {
        const fromMs = new Date(`${fromDay}T00:00:00`).getTime();
        const toMs = new Date(`${toDay}T23:59:59.999`).getTime();
        return this.listAll(table, `ts=gte.${fromMs}&ts=lte.${toMs}&select=*`);
      }
      return this.listAll(table, `date=gte.${fromDay}&date=lte.${toDay}&select=*`);
    },

    async insert(table, obj) {
      const body = { ...obj, id: obj.id || uid() };
      await writeWithColumnFallback(table, table, 'POST', 'return=minimal', body);
      return body;
    },

    async upsert(table, id, obj) {
      const body = { ...obj, id };
      await writeWithColumnFallback(table, `${table}?on_conflict=id`, 'POST', 'resolution=merge-duplicates', body);
      return body;
    },

    async update(table, id, patch, extraFilter = '') {
      const filt = `id=eq.${encodeURIComponent(id)}${extraFilter ? `&${extraFilter}` : ''}`;
      await writeWithColumnFallback(table, `${table}?${filt}`, 'PATCH', 'return=minimal', patch);
      return { id, ...patch };
    },

    async remove(table, id, extraFilter = '') {
      const filt = `id=eq.${encodeURIComponent(id)}${extraFilter ? `&${extraFilter}` : ''}`;
      await req(`${table}?${filt}`, { method: 'DELETE', prefer: 'return=minimal' });
    },
  };
}

export function describeDbError(err) {
  if (!err) return 'Something went wrong — please try again.';
  if (err.code === 'missing_table') {
    return `Database table "${err.table}" is not created yet — run 001_additive_upgrade.sql in Supabase.`;
  }
  if (err.code === 'unavailable' || err instanceof TypeError) {
    return 'Connection problem — check mobile data or internet and try again.';
  }
  if (err.code === 'conflict') return 'This record already exists.';
  return 'Could not save right now — please try again.';
}
