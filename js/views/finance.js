/* =========================================================================
   Vintage Cool Ops — Dedicated Money & Daily Cash Handover Tab
   * Focused strictly on Daily Cash Position, Driver Handover Check, MoMo
     verification, and Customer Debt Collections trail (Expenses & Backdate
     Ledger now have their own top-level tabs!).
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { icon } from '../icons.js';
import { buildRejectedSaleSet, computePL, computeTripMetrics, isPaymentConfirmed } from '../state/metrics.js';
import { effectiveRole, refreshCoreData, setTab, state } from '../state/store.js';
import { downloadCsv, escapeHtml, fmtDateLabel, fmtTime, money, showToast, slugify } from '../utils.js';

export function renderFinanceModule() {
  const role = effectiveRole();
  const day = state.currentDate;
  const rejectedSet = buildRejectedSaleSet(state.credits);

  const allDayPayments = state.payments
    .filter((p) => {
      if (p.status === 'rejected' || !p.ts) return false;
      const d = new Date(p.ts);
      const pDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return pDay === day;
    })
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const dayPayments = allDayPayments.filter((p) => isPaymentConfirmed(p));
  const pendingDayPayments = allDayPayments.filter((p) => p.status === 'pending');

  const pl = computePL(state.daySales, state.dayExpenses, dayPayments, rejectedSet);
  const dayTrips = state.allTrips.filter((t) => t.date === day);
  const custName = (cid) => state.customers.find((c) => c.id === cid)?.name || 'Unknown customer';
  const driverRows = dayTrips.map((t) => ({ trip: t, m: computeTripMetrics(t, state.daySales, dayPayments, rejectedSet) }));

  const html = `
    <div class="page-head">
      <div>
        <h2>Money &amp; Cash Handover</h2>
        <div class="page-sub">${fmtDateLabel(day)} · Compare expected cash vs physical handover &amp; verify MoMo line</div>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm" id="monGoExp">${icon('expense', 14)} Log Expense</button>
        <button type="button" class="btn btn-sm" id="monExportDay">${icon('download', 14)} Export Day CSV</button>
      </div>
    </div>

    <div class="grid-4" style="margin-bottom:20px">
      <div class="kpi-card">
        <div class="kpi-label">${icon('money', 14)} Expected Cash In</div>
        <div class="kpi-value good">${money(pl.cashCollected)}</div>
        <div class="tag-row" style="margin-top:8px">
          <span class="mtag sold">Sales ${money(pl.sales.cash)}</span>
          <span class="mtag owes">Debt ${money(pl.collections.cash)}</span>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">MoMo to Company Line</div>
        <div class="kpi-value warn">${money(pl.momoCollected)}</div>
        <div class="tag-row" style="margin-top:8px">
          <span class="mtag sold">Sales ${money(pl.sales.momo)}</span>
          <span class="mtag owes">Debt ${money(pl.collections.momo)}</span>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Cash Expenses Today</div>
        <div class="kpi-value" style="color:var(--expense)">${money(pl.expenses.cash)}</div>
        <div class="kpi-sub">Total expenses: ${money(pl.expenses.total)}</div>
      </div>
      <div class="kpi-card ${pl.netCashInHand >= 0 ? 'profit' : 'loss'}">
        <div class="kpi-label">Net Cash in Hand</div>
        <div class="kpi-value ${pl.netCashInHand >= 0 ? 'good' : 'bad'}">${money(pl.netCashInHand)}</div>
        <div class="kpi-sub">Expected cash minus cash expenses</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h3>${icon('truck', 18)} Driver Cash Handover Check</h3>
          <span class="pill">${driverRows.length} trip${driverRows.length === 1 ? '' : 's'}</span>
        </div>
        ${
          driverRows.length
            ? `<div class="table-wrap"><table class="data-table">
                <thead><tr><th>Driver / Trip</th><th class="num">Expected Cash</th><th class="num">Returned</th><th class="num">MoMo</th><th class="num">Status</th></tr></thead>
                <tbody>
                  ${driverRows
                    .map(
                      ({ trip, m }) => `<tr>
                      <td><strong>${escapeHtml(trip.employeeName)}</strong><div class="small">${escapeHtml(trip.truckLabel || trip.area || '')}</div></td>
                      <td class="num">${money(m.cashExpected)}</td>
                      <td class="num">${m.cashReturned != null ? money(m.cashReturned) : '—'}</td>
                      <td class="num">${money(m.momoLogged)}</td>
                      <td class="num">${
                        trip.returnStatus === 'confirmed'
                          ? m.isResolved
                            ? '<span class="pill brand">Resolved</span>'
                            : Math.abs(m.cashDiff) > 0.01
                              ? `<span class="pill bad">${money(m.cashDiff)}</span>`
                              : '<span class="pill good">Matched</span>'
                          : '<span class="pill warn">Open</span>'
                      }</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : '<div class="empty-state">No truck trips logged for this day.</div>'
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3>${icon('credit', 18)} Customer Debt Collections Trail</h3>
          <span class="pill good">${money(pl.collections.total)}</span>
        </div>
        ${
          pendingDayPayments.length
            ? `<div class="banner warn" style="margin-bottom:12px">
                <span>⏳ <strong>${pendingDayPayments.length} reported field collection${pendingDayPayments.length === 1 ? '' : 's'}</strong> (${money(pendingDayPayments.reduce((a, p) => a + (Number(p.amount) || 0), 0))}) awaiting Manager/Owner acknowledgement in <strong>Trips</strong> or <strong>Credit</strong>.</span>
              </div>`
            : ''
        }
        <div class="list">
          ${
            dayPayments.length
              ? dayPayments
                  .map(
                    (p) => `<div class="list-row">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(custName(p.customerId))}</div>
                        <div class="row-meta">${p.method === 'momo' ? 'MoMo' : 'Cash'} · Collected by <strong>${escapeHtml(p.receivedByName || p.receivedBy || '—')}</strong>${p.note ? ` · ${escapeHtml(p.note)}` : ''} · ${fmtTime(p.ts)}</div>
                      </div>
                      <span class="amount good">${money(p.amount)}</span>
                    </div>`
                  )
                  .join('')
              : '<div class="empty-state">No debt collections recorded for this day.</div>'
          }
        </div>
        <div class="card-note">Debt collections reduce customer balances and stay separate from new sales (zero double-counting).</div>
      </div>
    </div>

    ${
      role === 'manager'
        ? `<div class="card">
            <div class="card-head"><h3>${icon('customers', 18)} Team Roster</h3><span class="pill">${state.roster.filter((e) => e.active !== false).length} active</span></div>
            <div class="form-row">
              <div><label for="mgrRosName">Add staff full name</label><input id="mgrRosName" type="text" placeholder="e.g. Yaw Adjei"></div>
              <div><label for="mgrRosRole">Role</label><select id="mgrRosRole"><option value="employee">Field Seller</option><option value="production">Production Staff</option><option value="manager">Manager</option></select></div>
            </div>
            <div class="btn-row"><button type="button" class="btn btn-primary btn-sm" id="mgrRosAddBtn">Add to Roster</button></div>
            <div class="divider"></div>
            <div class="list">
              ${state.roster
                .map(
                  (e) => `<div class="list-row">
                    <div class="row-main"><div class="row-title">${escapeHtml(e.name)}</div><div class="row-meta">${escapeHtml(e.role || 'employee')} · ${e.active === false ? 'Inactive' : 'Active'}</div></div>
                    <button type="button" class="btn btn-sm" data-ros-toggle="${escapeHtml(e.id)}">${e.active === false ? 'Activate' : 'Deactivate'}</button>
                  </div>`
                )
                .join('')}
            </div>
          </div>`
        : ''
    }
  `;

  function wire(el) {
    el.querySelector('#monGoExp')?.addEventListener('click', () => setTab('expenses'));

    el.querySelector('#monExportDay')?.addEventListener('click', () => {
      const rows = [
        ['VINTAGE COOL — DAILY MONEY & OPERATIONS SUMMARY', day],
        [],
        ['Sales Bags', pl.sales.bags],
        ['Net Sales Revenue', pl.revenue.toFixed(2)],
        ['Cash Collected (Sales + Debt)', pl.cashCollected.toFixed(2)],
        ['MoMo to Company Line', pl.momoCollected.toFixed(2)],
        ['Total Expenses', pl.expenses.total.toFixed(2)],
        ['Net Cash in Hand', pl.netCashInHand.toFixed(2)],
        [],
        ['SALES LOG'],
        ['Employee', 'Bags', 'Price', 'Amount', 'Payment', 'Customer'],
        ...state.daySales.map((s) => [s.employeeName || '', s.bags || 0, s.pricePerBag || 0, (s.amount || 0).toFixed(2), s.paymentType || '', s.customerName || '']),
        [],
        ['EXPENSES'],
        ['Category', 'Amount', 'Method', 'Recorded By', 'Note'],
        ...state.dayExpenses.map((e) => [e.category, (e.amount || 0).toFixed(2), e.paymentMethod || 'cash', e.recordedByName || '', e.note || '']),
      ];
      downloadCsv(`vintage-cool-day-${day}.csv`, rows);
      showToast('Exported daily CSV');
    });

    el.querySelector('#mgrRosAddBtn')?.addEventListener('click', async () => {
      const name = (el.querySelector('#mgrRosName')?.value || '').trim();
      const r = el.querySelector('#mgrRosRole')?.value || 'employee';
      if (!name) return showToast('Enter full name');
      const id = slugify(name);
      if (state.roster.some((e) => e.id === id)) return showToast('Already on roster');
      try {
        await state.db.upsert(TABLES.roster, id, { name, role: r, active: true, createdAt: Date.now() });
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
  }

  return { html, wire };
}
