/* =========================================================================
   Vintage Cool Ops — Owner Administration (Accounts, Roster, Settings, Audit)
   * Supports all 4 roles: Owner, Manager, Field Seller, Production Staff.
   * Dynamic Prices, Editable Expense Categories, Sales Targets, Products.
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS, pinHash, roleLabel } from '../auth/session.js';
import { icon } from '../icons.js';
import { getExpenseSegments } from '../state/metrics.js';
import { effectiveRole, logAudit, notify, refreshCoreData, saveLocalSettingsFallback, setSubTab, state } from '../state/store.js';
import { escapeHtml, fmtTime, showToast, slugify } from '../utils.js';

export function renderAdminModule() {
  const role = effectiveRole();
  if (!PERMS.canManageAccounts(role)) {
    return { html: '<div class="card"><div class="empty-state">Owner access only.</div></div>', wire: () => {} };
  }

  const activeSub = state.subTabs.admin || 'accounts';
  const subBar = `
    <div class="subtabs">
      <button type="button" class="chip ${activeSub === 'accounts' ? 'active' : ''}" data-sub="accounts">${icon('lock', 15)} Accounts</button>
      <button type="button" class="chip ${activeSub === 'roster' ? 'active' : ''}" data-sub="roster">${icon('customers', 15)} Roster</button>
      <button type="button" class="chip ${activeSub === 'settings' ? 'active' : ''}" data-sub="settings">${icon('admin', 15)} Settings &amp; Targets</button>
      <button type="button" class="chip ${activeSub === 'audit' ? 'active' : ''}" data-sub="audit">${icon('ledger', 15)} Audit Log</button>
    </div>
  `;

  let body;
  if (activeSub === 'roster') body = renderRosterTab();
  else if (activeSub === 'settings') body = renderSettingsTab();
  else if (activeSub === 'audit') body = renderAuditTab();
  else body = renderAccountsTab();

  return {
    html: subBar + body.html,
    wire: (el) => {
      el.querySelectorAll('[data-sub]').forEach((b) => {
        b.addEventListener('click', () => setSubTab('admin', b.dataset.sub));
      });
      body.wire(el);
    },
  };
}

function renderAccountsTab() {
  const users = [...state.users].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const html = `
    <div class="page-head">
      <div>
        <h2>Staff Login Accounts</h2>
        <div class="page-sub">Create, deactivate, or delete portal logins (Owner only)</div>
      </div>
      <span class="pill">${users.filter((u) => u.active !== false).length} active</span>
    </div>

    <div class="card">
      <div class="card-head"><h3>Create Account</h3></div>
      <div class="form-row">
        <div><label for="accName">Full name</label><input id="accName" type="text" placeholder="e.g. Ama Tetteh"></div>
        <div><label for="accUser">Username</label><input id="accUser" type="text" placeholder="e.g. ama" autocomplete="off"></div>
      </div>
      <div class="form-row">
        <div><label for="accPin">PIN (4+ digits)</label><input id="accPin" type="password" inputmode="numeric" placeholder="e.g. 2468" autocomplete="off"></div>
        <div>
          <label for="accRole">Role</label>
          <select id="accRole">
            <option value="employee">Field Seller (Truck / Sales)</option>
            <option value="production">Production Staff (Factory 10-sec log only)</option>
            <option value="manager">Manager (Daily Depot Operations)</option>
            <option value="cousin">Owner (Full P&amp;L &amp; Admin)</option>
          </select>
        </div>
      </div>
      <div class="btn-row"><button type="button" class="btn btn-primary" id="accCreateBtn">Create Account</button></div>
    </div>

    <div class="card">
      <div class="card-head"><h3>All Accounts</h3></div>
      <div class="list">
        ${users
          .map((u) => {
            const isSelf = state.user && u.username === state.user.username;
            return `<div class="list-row stack">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                <div class="row-main">
                  <div class="row-title">${escapeHtml(u.name || u.username)} <span class="pill brand">${roleLabel(u.role)}</span>${isSelf ? ' <span class="pill good">You</span>' : ''}</div>
                  <div class="row-meta">@${escapeHtml(u.username || '')} · ${u.active === false ? 'Inactive' : 'Active'}</div>
                </div>
              </div>
              ${
                isSelf
                  ? ''
                  : `<div class="btn-row" style="margin-top:4px">
                      <button type="button" class="btn btn-sm" data-acc-toggle="${escapeHtml(u.id)}" data-active="${u.active === false ? '0' : '1'}">${u.active === false ? 'Activate' : 'Deactivate'}</button>
                      <button type="button" class="btn btn-sm btn-danger" data-acc-del="${escapeHtml(u.id)}">Delete</button>
                    </div>`
              }
            </div>`;
          })
          .join('')}
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelector('#accCreateBtn')?.addEventListener('click', async () => {
      const name = (el.querySelector('#accName')?.value || '').trim();
      const uname = (el.querySelector('#accUser')?.value || '').trim().toLowerCase();
      const pin = (el.querySelector('#accPin')?.value || '').trim();
      const r = el.querySelector('#accRole')?.value || 'employee';
      if (!name) return showToast('Enter full name');
      if (!/^[a-z0-9_.-]{3,}$/.test(uname)) return showToast('Username: at least 3 letters/numbers, no spaces');
      if (pin.length < 4) return showToast('PIN must be at least 4 digits');
      if (state.users.some((u) => String(u.username || '').toLowerCase() === uname)) return showToast('Username already exists');
      try {
        const hash = await pinHash(uname, pin);
        await state.db.upsert(TABLES.users, uname, {
          username: uname,
          name,
          pinHash: hash,
          role: r,
          active: true,
          createdAt: Date.now(),
          createdBy: state.user?.name || 'Owner',
        });
        if (r === 'employee' || r === 'production') {
          await state.db.upsert(TABLES.roster, slugify(name), { name, role: r, active: true, createdAt: Date.now() });
        }
        await logAudit('create_account', 'users', uname, { name, role: r });
        showToast(`Account created for ${name}`);
        await refreshCoreData({ silent: true });
      } catch (err) {
        showToast(describeDbError(err));
      }
    });

    el.querySelectorAll('[data-acc-toggle]').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.dataset.accToggle;
        const next = b.dataset.active !== '1';
        try {
          await state.db.update(TABLES.users, id, { active: next });
          await logAudit(next ? 'activate_account' : 'deactivate_account', 'users', id, {});
          showToast(next ? 'Account activated' : 'Account deactivated');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-acc-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.dataset.accDel;
        const u = state.users.find((x) => x.id === id);
        if (!confirm(`Permanently delete login "${u?.name || id}" (@${u?.username || id})?`)) return;
        try {
          await state.db.remove(TABLES.users, id);
          await logAudit('delete_account', 'users', id, { name: u?.name });
          showToast('Account deleted');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
  }

  return { html, wire };
}

function renderRosterTab() {
  const html = `
    <div class="page-head">
      <div><h2>Employee Roster</h2><div class="page-sub">Staff available for truck dispatch &amp; production</div></div>
      <span class="pill">${state.roster.filter((e) => e.active !== false).length} active</span>
    </div>
    <div class="card">
      <div class="card-head"><h3>Add Staff Name</h3></div>
      <div class="form-row">
        <div><label for="rosName">Full name</label><input id="rosName" type="text" placeholder="Full name"></div>
        <div><label for="rosRole">Role</label><select id="rosRole"><option value="employee">Field Seller</option><option value="production">Production Staff</option><option value="manager">Manager</option></select></div>
      </div>
      <div class="btn-row"><button type="button" class="btn btn-primary" id="rosAddBtn">Add to Roster</button></div>
    </div>
    <div class="card">
      <div class="card-head"><h3>All Staff</h3></div>
      <div class="list">
        ${state.roster
          .map(
            (e) => `<div class="list-row">
              <div class="row-main">
                <div class="row-title">${escapeHtml(e.name)}</div>
                <div class="row-meta">${roleLabel(e.role)} · ${e.active === false ? 'Inactive' : 'Active'}</div>
              </div>
              <div style="display:flex;gap:6px">
                <button type="button" class="btn btn-sm" data-ros-toggle="${escapeHtml(e.id)}">${e.active === false ? 'Activate' : 'Deactivate'}</button>
                <button type="button" class="btn btn-sm btn-danger" data-ros-del="${escapeHtml(e.id)}">Delete</button>
              </div>
            </div>`
          )
          .join('')}
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelector('#rosAddBtn')?.addEventListener('click', async () => {
      const name = (el.querySelector('#rosName')?.value || '').trim();
      const r = el.querySelector('#rosRole')?.value || 'employee';
      if (!name) return showToast('Enter staff name');
      const id = slugify(name);
      if (state.roster.some((e) => e.id === id)) return showToast('Staff member already exists');
      try {
        await state.db.upsert(TABLES.roster, id, { name, role: r, active: true, createdAt: Date.now() });
        await logAudit('add_roster', 'roster', id, { name, role: r });
        showToast(`Added ${name}`);
        await refreshCoreData({ silent: true });
      } catch (err) {
        showToast(describeDbError(err));
      }
    });
    el.querySelectorAll('[data-ros-toggle]').forEach((b) => {
      b.addEventListener('click', async () => {
        const e = state.roster.find((x) => x.id === b.dataset.rosToggle);
        if (!e) return;
        try {
          await state.db.update(TABLES.roster, e.id, { active: e.active === false });
          showToast(e.active === false ? 'Activated' : 'Deactivated');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
    el.querySelectorAll('[data-ros-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        const e = state.roster.find((x) => x.id === b.dataset.rosDel);
        if (!e || !confirm(`Permanently delete "${e.name}" from roster? Past sales keep their records.`)) return;
        try {
          await state.db.remove(TABLES.roster, e.id);
          await logAudit('delete_roster', 'roster', e.id, { name: e.name });
          showToast(`Deleted ${e.name}`);
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
  }
  return { html, wire };
}

function renderSettingsTab() {
  const s = state.settings;
  const prices = s.prices || [7, 7.5, 8];
  const targets = s.targets || {};
  const segs = getExpenseSegments(s);
  const products = s.products || [];

  const html = `
    <div class="page-head">
      <div><h2>Company Settings, Pricing &amp; Targets</h2><div class="page-sub">Updates apply immediately across every staff phone and desktop</div></div>
      <span class="pill brand">Owner Only</span>
    </div>

    <div class="card">
      <div class="card-head"><h3>Business &amp; Approved Selling Prices</h3></div>
      <label for="setBizName">Business name</label>
      <input id="setBizName" type="text" value="${escapeHtml(s.companyName)}">
      <label>Approved Selling Price Buttons (GH₵ / bag — updates Sales buttons live)</label>
      <div class="form-row-3">
        <input id="setP1" type="number" step="0.5" value="${prices[0] ?? 7}">
        <input id="setP2" type="number" step="0.5" value="${prices[1] ?? 7.5}">
        <input id="setP3" type="number" step="0.5" value="${prices[2] ?? 8}">
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Business Expense Categories (One per line)</h3></div>
      <div class="small" style="margin-bottom:10px">Changes reflect immediately in both <strong>Expenses</strong> and <strong>Backdate Ledger</strong>.</div>
      <div class="form-row">
        <div>
          <label for="setProdCats">Production Expense Categories</label>
          <textarea id="setProdCats" rows="6">${escapeHtml(segs.production.join('\n'))}</textarea>
        </div>
        <div>
          <label for="setSalesCats">Sales &amp; Distribution Expense Categories</label>
          <textarea id="setSalesCats" rows="6">${escapeHtml(segs.sales.join('\n'))}</textarea>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Sales Targets (Section C Pro-Rated Progress)</h3></div>
      <div class="form-row">
        <div><label for="setTgtDay">Daily Revenue Target (GH₵)</label><input id="setTgtDay" type="number" min="0" value="${targets.dailyRevenue || 0}"></div>
        <div><label for="setTgtWeek">Weekly Revenue Target (GH₵)</label><input id="setTgtWeek" type="number" min="0" value="${targets.weeklyRevenue || 0}"></div>
      </div>
      <div class="form-row">
        <div><label for="setTgtMonth">Monthly Revenue Target (GH₵)</label><input id="setTgtMonth" type="number" min="0" value="${targets.monthlyRevenue || 0}"></div>
        <div><label for="setTgtYear">Annual Revenue Target (GH₵)</label><input id="setTgtYear" type="number" min="0" value="${targets.annualRevenue || 0}"></div>
      </div>
      <label for="setTgtBags">Monthly Volume Target (Bags, optional)</label>
      <input id="setTgtBags" type="number" min="0" value="${targets.monthlyBags || 0}">
    </div>

    <div class="card">
      <div class="card-head"><h3>Active Products (Ready for Expansion)</h3></div>
      <div class="list">
        ${products
          .map(
            (p) => `<label style="display:flex;align-items:center;gap:10px;margin:4px 0;cursor:pointer;color:var(--ink)">
              <input type="checkbox" style="width:18px;height:18px" data-prod-chk="${escapeHtml(p.id)}" ${p.active !== false ? 'checked' : ''} ${p.id === 'sachet' ? 'disabled' : ''}>
              <span><strong>${escapeHtml(p.name)}</strong> (${escapeHtml(p.unit)})</span>
            </label>`
          )
          .join('')}
      </div>
      <div class="btn-row"><button type="button" class="btn btn-primary" id="setSaveAllBtn">Save All Settings</button></div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Role Permissions Charter</h3></div>
      <div class="grid-4">
        <div class="truck-card"><strong>Production</strong><div class="row-meta mt-8">✓ Log bags produced<br>✓ Log depot damage<br>✕ No sales or money</div></div>
        <div class="truck-card"><strong>Field Seller</strong><div class="row-meta mt-8">✓ Own trips &amp; sales<br>✓ Route debt collection<br>✓ Offline queue<br>✕ No stock/expenses/P&amp;L</div></div>
        <div class="truck-card"><strong>Manager</strong><div class="row-meta mt-8">✓ Confirm loads/returns<br>✓ Approve credit/customers<br>✓ Log stock &amp; expenses<br>✕ No multi-day P&amp;L</div></div>
        <div class="truck-card"><strong>Owner</strong><div class="row-meta mt-8">✓ Full P&amp;L &amp; targets<br>✓ All periods &amp; exports<br>✓ Accounts &amp; settings<br>✓ Audit log &amp; deletes</div></div>
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelector('#setSaveAllBtn')?.addEventListener('click', async () => {
      const companyName = (el.querySelector('#setBizName')?.value || '').trim() || 'Vintage Cool Natural Mineral Water';
      const pricesArr = [
        Number(el.querySelector('#setP1')?.value) || 7,
        Number(el.querySelector('#setP2')?.value) || 7.5,
        Number(el.querySelector('#setP3')?.value) || 8,
      ];
      const parseLines = (raw) =>
        (raw || '')
          .split(/\r?\n|,/)
          .map((x) => x.trim())
          .filter(Boolean);
      const prodCats = parseLines(el.querySelector('#setProdCats')?.value);
      const salesCats = parseLines(el.querySelector('#setSalesCats')?.value);
      const expenseSegments = {
        production: prodCats.length ? prodCats : ['Miscellaneous'],
        sales: salesCats.length ? salesCats : ['Miscellaneous'],
      };
      const expenseCategories = [
        ...expenseSegments.production.map((c) => `Production: ${c}`),
        ...expenseSegments.sales.map((c) => `Sales: ${c}`),
      ];
      const targetsObj = {
        dailyRevenue: Number(el.querySelector('#setTgtDay')?.value) || 0,
        weeklyRevenue: Number(el.querySelector('#setTgtWeek')?.value) || 0,
        monthlyRevenue: Number(el.querySelector('#setTgtMonth')?.value) || 0,
        annualRevenue: Number(el.querySelector('#setTgtYear')?.value) || 0,
        monthlyBags: Number(el.querySelector('#setTgtBags')?.value) || 0,
      };
      const updatedProducts = products.map((p) => {
        const chk = el.querySelector(`[data-prod-chk="${CSS.escape(p.id)}"]`);
        return { ...p, active: p.id === 'sachet' ? true : !!(chk && chk.checked) };
      });

      const payload = {
        companyName,
        prices: pricesArr,
        expenseSegments,
        expenseCategories,
        targets: targetsObj,
        products: updatedProducts,
        updatedAt: Date.now(),
        updatedBy: state.user?.name || 'Owner',
      };
      try {
        // Persist extended settings locally too so they reflect immediately even before SQL migration
        saveLocalSettingsFallback({
          expenseSegments,
          expenseCategories,
          targets: targetsObj,
          products: updatedProducts,
        });
        state.settings = { ...state.settings, ...payload };
        await state.db.upsert(TABLES.settings, 'general', payload);
        await logAudit('update_settings', 'settings', 'general', { prices: pricesArr, expenseSegments, targets: targetsObj });
        state.ownerRangeData = null;
        showToast('Settings saved — expense categories, prices & targets updated live');
        notify();
        await refreshCoreData({ silent: true });
      } catch (err) {
        showToast(describeDbError(err));
      }
    });
  }

  return { html, wire };
}

function renderAuditTab() {
  const html = `
    <div class="page-head">
      <div><h2>Audit Trail</h2><div class="page-sub">Traceable history of approvals, rejections, expenses, reconciliations &amp; deletions</div></div>
      <span class="pill">${state.auditLog.length} recent</span>
    </div>
    <div class="card">
      <div class="list">
        ${
          state.auditLog.length
            ? state.auditLog
                .slice(0, 100)
                .map(
                  (a) => `<div class="list-row">
                    <div class="row-main">
                      <div class="row-title">${escapeHtml(a.action)} <span class="pill">${escapeHtml(a.entity)}</span></div>
                      <div class="row-meta"><strong>${escapeHtml(a.actor || '—')}</strong> (${roleLabel(a.role)}) · ${a.date || ''} ${fmtTime(a.ts)}${a.details ? ` · ${escapeHtml(JSON.stringify(a.details))}` : ''}</div>
                    </div>
                  </div>`
                )
                .join('')
            : '<div class="empty-state">No audit log entries recorded yet.</div>'
        }
      </div>
    </div>
  `;
  return { html, wire: () => {} };
}
