/* =========================================================================
   Vintage Cool Ops — Customer Book & VIP Best Buyers Ranking
   * Ranks every customer by Total Spend (GH₵) — highest first!
   * Ideal for Christmas hampers, loyalty rewards & wholesale appreciation.
   * Note: Credit balance lookup ("Find a Customer") now lives in the Credit tab.
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { icon } from '../icons.js';
import { buildCustomerPurchaseRanking, buildRejectedSaleSet, computeCustomerBalance } from '../state/metrics.js';
import {
  effectiveRole,
  loadOwnerAnalytics,
  logAudit,
  notify,
  refreshCoreData,
  setTab,
  state,
} from '../state/store.js';
import {
  downloadCsv,
  escapeHtml,
  fmtNum,
  fmtShortDate,
  getMonthRange,
  getYtdRange,
  money,
  showToast,
  todayStr,
} from '../utils.js';

let vipPeriod = 'ytd'; // 'ytd' | 'month' | 'today'

export function renderCustomersModule() {
  const role = effectiveRole();
  const isOwner = role === 'owner';
  const today = todayStr();
  const ytd = getYtdRange(today);
  const mo = getMonthRange(today);

  // Ensure YTD sales are loaded for Owner so annual / Christmas VIP ranking is accurate
  if (isOwner && (!state.ownerRangeData || state.ownerRangeData.from > ytd.from || state.ownerRangeData.to < today)) {
    if (!state.ownerLoading) setTimeout(() => loadOwnerAnalytics(ytd.from, today), 0);
  }

  const allActive = state.customers.filter((c) => c.status !== 'rejected');
  const pendingCusts = allActive.filter((c) => c.status === 'pending');
  const rejectedSet = buildRejectedSaleSet(state.credits);

  // Select sales pool for purchase ranking
  let salesPool = state.daySales;
  let periodLbl = 'Today';
  if (isOwner && state.ownerRangeData) {
    if (vipPeriod === 'ytd') {
      salesPool = (state.ownerRangeData.sales || []).filter((s) => (s.day || '') >= ytd.from && (s.day || '') <= today);
      periodLbl = `Year to Date (${today.slice(0, 4)})`;
    } else if (vipPeriod === 'month') {
      salesPool = (state.ownerRangeData.sales || []).filter((s) => (s.day || '') >= mo.from && (s.day || '') <= today);
      periodLbl = mo.label;
    } else {
      salesPool = (state.ownerRangeData.sales || []).filter((s) => s.day === today);
      periodLbl = 'Today';
    }
  }

  const ranked = buildCustomerPurchaseRanking(state.customers, salesPool, state.credits, state.payments, rejectedSet);
  const q = (state.customerSearch || '').trim().toLowerCase();
  const filtered = ranked.filter(
    (x) => !q || [x.customer.name, x.customer.phone, x.customer.area, x.customer.address].some((v) => (v || '').toLowerCase().includes(q))
  );

  const topBuyer = ranked[0] && ranked[0].totalSpent > 0 ? ranked[0] : null;
  const totalVipSpend = ranked.reduce((a, x) => a + x.totalSpent, 0);
  const activeBuyers = ranked.filter((x) => x.totalSpent > 0).length;

  const pendingCard =
    PERMS.canApproveCredit(role) && pendingCusts.length
      ? `<div class="card" style="border-color:var(--warn-border)">
          <div class="card-head">
            <h3>${icon('alert', 17)} New Customer Requests Awaiting Review</h3>
            <span class="pill warn">${pendingCusts.length} pending</span>
          </div>
          <div class="list">
            ${pendingCusts
              .map(
                (c) => `<div class="list-row stack">
                  <div class="row-main">
                    <div class="row-title">${escapeHtml(c.name)} <span class="pill warn">Pending</span></div>
                    <div class="row-meta">${escapeHtml(c.phone || 'No phone')} · ${escapeHtml(c.area || c.address || 'No area')} · Added by ${escapeHtml(c.createdBy || 'Field Staff')}${c.notes ? ` · ${escapeHtml(c.notes)}` : ''}</div>
                  </div>
                  <div class="btn-row" style="margin-top:4px">
                    <button type="button" class="btn btn-sm btn-good" data-cust-approve="${escapeHtml(c.id)}">Approve</button>
                    <button type="button" class="btn btn-sm btn-danger" data-cust-reject="${escapeHtml(c.id)}">Reject</button>
                  </div>
                </div>`
              )
              .join('')}
          </div>
        </div>`
      : '';

  const html = `
    <div class="page-head">
      <div>
        <h2>Customers &amp; Top Buyers</h2>
        <div class="page-sub">Ranked by highest purchase value (${escapeHtml(periodLbl)}) — built for VIP rewards &amp; Christmas bonuses</div>
      </div>
      <div class="head-actions">
        ${isOwner ? `<button type="button" class="btn btn-sm" id="custExportVip">${icon('download', 14)} Export VIP CSV</button>` : ''}
        <button type="button" class="btn btn-sm" id="custGoCredit">${icon('credit', 14)} Credit Lookup →</button>
      </div>
    </div>

    ${
      isOwner
        ? `<div class="period-bar">
            <button type="button" class="chip ${vipPeriod === 'ytd' ? 'active' : ''}" data-vip-period="ytd">This Year (YTD)</button>
            <button type="button" class="chip ${vipPeriod === 'month' ? 'active' : ''}" data-vip-period="month">This Month</button>
            <button type="button" class="chip ${vipPeriod === 'today' ? 'active' : ''}" data-vip-period="today">Today</button>
          </div>`
        : ''
    }

    <div class="grid-3" style="margin-bottom:20px">
      <div class="kpi-card highlight">
        <div class="kpi-label">${icon('award', 14)} #1 Best Customer</div>
        <div class="kpi-value brand" style="font-size:19px">${topBuyer ? escapeHtml(topBuyer.customer.name) : '—'}</div>
        <div class="kpi-sub">${topBuyer ? `${money(topBuyer.totalSpent)} · ${fmtNum(topBuyer.totalBags)} bags (${topBuyer.orderCount} orders)` : 'No named customer sales in this period'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('customers', 14)} Active Named Buyers</div>
        <div class="kpi-value">${activeBuyers} / ${allActive.length}</div>
        <div class="kpi-sub">Customers with recorded purchases</div>
      </div>
      <div class="kpi-card profit">
        <div class="kpi-label">${icon('sales', 14)} Total Client Volume</div>
        <div class="kpi-value good">${money(totalVipSpend)}</div>
        <div class="kpi-sub">${fmtNum(ranked.reduce((a, x) => a + x.totalBags, 0))} bags purchased by named clients</div>
      </div>
    </div>

    ${pendingCard}

    <div class="card">
      <div class="card-head">
        <h3>${icon('award', 18)} Top Buyers Leaderboard (Highest Spend First)</h3>
        <span class="pill brand">${filtered.length} shown</span>
      </div>
      <div class="form-row" style="grid-template-columns:1fr auto;margin-bottom:14px">
        <input id="custSearchInput" type="text" value="${escapeHtml(state.customerSearch)}" placeholder="Search client by name, phone, or area…">
        <button type="button" class="btn" id="custClearSearch">Clear</button>
      </div>

      <div class="list">
        ${
          filtered.length
            ? filtered
                .slice(0, 80)
                .map((x, idx) => {
                  const rank = idx + 1;
                  const c = x.customer;
                  const rankBadge =
                    rank === 1 && x.totalSpent > 0
                      ? '<span class="pill warn">#1 VIP</span>'
                      : rank <= 3 && x.totalSpent > 0
                        ? `<span class="pill brand">#${rank} Top</span>`
                        : `<span class="pill">#${rank}</span>`;
                  return `<div class="list-row stack">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
                      <div class="row-main">
                        <div class="row-title">${rankBadge} ${escapeHtml(c.name)} ${c.status === 'pending' ? '<span class="pill warn">Pending</span>' : ''}</div>
                        <div class="row-meta">
                          ${escapeHtml(c.area || c.address || 'No area')} · ${escapeHtml(c.phone || 'No phone')} ·
                          <strong class="c-sold">${fmtNum(x.totalBags)} bags</strong> across ${x.orderCount} order${x.orderCount === 1 ? '' : 's'}
                          ${x.lastOrderDay ? ` · Last bought ${fmtShortDate(x.lastOrderDay)}` : ''}
                        </div>
                        <div class="tag-row">
                          <span class="mtag cash">Cash ${money(x.cashSpent)}</span>
                          <span class="mtag momo">MoMo ${money(x.momoSpent)}</span>
                          <span class="mtag credit">Credit ${money(x.creditSpent)}</span>
                          ${x.balance > 0 ? `<span class="mtag owes">Owes ${money(x.balance)}</span>` : '<span class="mtag cash">Clean payer · GH₵ 0 owed</span>'}
                        </div>
                      </div>
                      <div class="row-right">
                        <div class="amount good" style="font-size:16px">${money(x.totalSpent)}</div>
                        <div class="small">total bought</div>
                      </div>
                    </div>
                    ${
                      PERMS.canHardDelete(role)
                        ? `<div class="btn-row" style="margin-top:4px">
                            <button type="button" class="btn btn-sm btn-delete" data-cust-del="${escapeHtml(c.id)}">Delete Customer</button>
                          </div>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
            : '<div class="empty-state">No customers match your search.</div>'
        }
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>${icon('plus', 18)} Add New Customer</h3>
        <span class="pill ${role === 'employee' ? 'warn' : 'good'}">${role === 'employee' ? 'Sent for Manager review' : 'Active immediately'}</span>
      </div>
      <div class="form-row">
        <div><label for="custName">Full / shop name</label><input id="custName" type="text" placeholder="e.g. Madam Akosua Store"></div>
        <div><label for="custPhone">Phone number</label><input id="custPhone" type="tel" inputmode="tel" placeholder="e.g. 0244 000 000"></div>
      </div>
      <div class="form-row">
        <div><label for="custArea">Area / town</label><input id="custArea" type="text" placeholder="e.g. Ho Central Market"></div>
        <div><label for="custAddress">Landmark / address</label><input id="custAddress" type="text" placeholder="e.g. Stall B14"></div>
      </div>
      <label for="custNotes">Notes (optional)</label>
      <input id="custNotes" type="text" placeholder="e.g. Wholesale buyer, pays Fridays">
      <div class="btn-row">
        <button type="button" class="btn btn-primary" id="custAddBtn">${role === 'employee' ? 'Submit Customer for Review' : 'Add Customer'}</button>
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelectorAll('[data-vip-period]').forEach((b) => {
      b.addEventListener('click', () => {
        vipPeriod = b.dataset.vipPeriod;
        notify();
      });
    });

    el.querySelector('#custGoCredit')?.addEventListener('click', () => setTab('credit'));

    el.querySelector('#custExportVip')?.addEventListener('click', () => {
      const rows = [
        ['VINTAGE COOL — TOP CUSTOMERS / VIP LOYALTY LIST', periodLbl],
        [],
        ['Rank', 'Customer Name', 'Phone', 'Area', 'Total Spent (GHS)', 'Bags Bought', 'Orders', 'Last Order', 'Current Credit Balance'],
        ...ranked.map((x, i) => [
          i + 1,
          x.customer.name,
          x.customer.phone || '',
          x.customer.area || '',
          x.totalSpent.toFixed(2),
          x.totalBags,
          x.orderCount,
          x.lastOrderDay || '',
          x.balance.toFixed(2),
        ]),
      ];
      downloadCsv(`vintage-cool-vip-customers-${vipPeriod}.csv`, rows);
      showToast('Exported VIP Customer Ranking CSV');
    });

    const searchEl = el.querySelector('#custSearchInput');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        state.customerSearch = e.target.value;
        notify();
      });
    }
    el.querySelector('#custClearSearch')?.addEventListener('click', () => {
      state.customerSearch = '';
      notify();
    });

    el.querySelector('#custAddBtn')?.addEventListener('click', async () => {
      const name = (el.querySelector('#custName')?.value || '').trim();
      const phone = (el.querySelector('#custPhone')?.value || '').trim();
      const area = (el.querySelector('#custArea')?.value || '').trim();
      const address = (el.querySelector('#custAddress')?.value || '').trim();
      const notes = (el.querySelector('#custNotes')?.value || '').trim();
      if (!name) return showToast('Enter customer name');
      const dup = state.customers.find((c) => c.status !== 'rejected' && (c.name || '').trim().toLowerCase() === name.toLowerCase());
      if (dup) return showToast('A customer with that name already exists');
      try {
        const added = await state.db.insert(TABLES.customers, {
          name,
          phone,
          area,
          address,
          notes,
          status: role === 'employee' ? 'pending' : 'active',
          createdBy: state.user?.name || role,
          createdAt: Date.now(),
        });
        await logAudit('add_customer', 'customers', added.id, { name, status: added.status });
        showToast(role === 'employee' ? 'Customer submitted for Manager review' : `Customer "${name}" added`);
        await refreshCoreData({ silent: true });
      } catch (err) {
        showToast(describeDbError(err));
      }
    });

    el.querySelectorAll('[data-cust-approve]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        b.disabled = true;
        try {
          await state.db.update(TABLES.customers, b.dataset.custApprove, {
            status: 'active',
            approvedBy: state.user?.name || role,
            approvedAt: Date.now(),
          });
          await logAudit('approve_customer', 'customers', b.dataset.custApprove, {});
          showToast('Customer approved');
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-cust-reject]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        b.disabled = true;
        try {
          await state.db.update(TABLES.customers, b.dataset.custReject, {
            status: 'rejected',
            rejectedBy: state.user?.name || role,
            rejectedAt: Date.now(),
          });
          await logAudit('reject_customer', 'customers', b.dataset.custReject, {});
          showToast('Customer request rejected');
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-cust-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canHardDelete(role)) return;
        const c = state.customers.find((x) => x.id === b.dataset.custDel);
        if (!c) return;
        const bal = computeCustomerBalance(c.id, state.credits, state.payments);
        const warn = bal > 0 ? `\n\nWARNING: ${c.name} still owes ${money(bal)}.` : '';
        if (!confirm(`Permanently delete customer "${c.name}"?${warn}`)) return;
        try {
          await state.db.remove(TABLES.customers, c.id);
          await logAudit('delete_customer', 'customers', c.id, { name: c.name, balanceAtDelete: bal });
          showToast(`Deleted customer "${c.name}"`);
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
  }

  return { html, wire };
}
