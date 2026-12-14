/* =========================================================================
   Vintage Cool Ops — Manager "Today" Operations Command Center
   * Strictly operations-only (no weekly/monthly/YTD P&L or revenue trends).
   * Highlights 1-tap Morning Production Nudge + Action Queue + Active Trucks.
   ========================================================================= */

import { icon } from '../icons.js';
import { buildAlerts, buildRejectedSaleSet, computeStockSummary, computeTripMetrics, summarizeSales } from '../state/metrics.js';
import { recordProductionWithOfflineSupport, setTab, state } from '../state/store.js';
import { escapeHtml, fmtDateLabel, fmtNum, showToast, timeAgo } from '../utils.js';

export function renderManagerToday() {
  const day = state.currentDate;
  const rejectedSet = buildRejectedSaleSet(state.credits);
  const todayTrips = state.allTrips.filter((t) => t.date === day);
  const todayStockTx = state.allStockTx.filter((x) => x.date === day);
  const todayPayments = state.payments.filter((p) => {
    if (!p.ts) return false;
    const d = new Date(p.ts);
    const pDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return pDay === day;
  });

  const sToday = summarizeSales(state.daySales, rejectedSet);
  const stockSum = computeStockSummary(state.allStockTx, state.allTrips, state.dayEmployees, day, day);
  const activeTrucks = todayTrips.filter((t) => t.status === 'active');
  const pendingCredits = state.credits.filter((c) => c.status === 'pending');
  const pendingPayments = state.payments.filter((p) => p.status === 'pending');
  const pendingCustomers = state.customers.filter((c) => c.status === 'pending');

  const alerts = buildAlerts({
    todayTrips,
    todaySales: state.daySales,
    todayPayments,
    todayStockTx,
    pendingCredits,
    pendingPayments,
    pendingCustomers,
    rejectedSaleIds: rejectedSet,
    role: 'manager',
  });

  const routeName = (rid) => {
    const r = state.routes.find((x) => x.id === rid);
    return r ? `${r.name}${r.area ? ` · ${r.area}` : ''}` : '';
  };

  // Prominent 10-second production nudge when no production is logged yet
  const prodNudge =
    stockSum.production === 0
      ? `<div class="card" style="border-color:var(--warn-border);background:var(--warn-bg)">
          <div class="card-head">
            <h3 style="color:var(--warn)">🏭 Log Today's Production (10 seconds)</h3>
            <span class="pill warn">Not logged yet</span>
          </div>
          <div class="small" style="margin-bottom:8px">Quick-add today's bags produced so warehouse stock stays accurate:</div>
          <div class="tap-grid" style="margin-bottom:8px">
            <button type="button" class="tap-btn" data-quick-prod="100">+100 bags</button>
            <button type="button" class="tap-btn" data-quick-prod="250">+250 bags</button>
            <button type="button" class="tap-btn" data-quick-prod="500">+500 bags</button>
          </div>
          <div class="form-row">
            <input type="number" id="mgrQuickProdQty" min="1" inputmode="numeric" placeholder="Or type exact bags">
            <button type="button" class="btn btn-primary" id="mgrQuickProdBtn">Save Production</button>
          </div>
        </div>`
      : '';

  const html = `
    <div class="page-head">
      <div>
        <h2>Today's Operations</h2>
        <div class="page-sub">${fmtDateLabel(day)} · Daily depot control</div>
      </div>
      <span class="pill ${activeTrucks.length ? 'good' : ''}">${activeTrucks.length} active truck${activeTrucks.length === 1 ? '' : 's'}</span>
    </div>

    ${prodNudge}

    <div class="grid-4" style="margin-bottom:14px">
      <div class="kpi-card">
        <div class="kpi-label">Produced Today</div>
        <div class="kpi-value brand">${fmtNum(stockSum.production)}</div>
        <div class="kpi-sub">Warehouse: ${fmtNum(stockSum.warehouseClosing)} bags</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Bags Sold Today</div>
        <div class="kpi-value good">${fmtNum(sToday.bags)}</div>
        <div class="kpi-sub">${fmtNum(sToday.free)} free · ${fmtNum(sToday.damaged)} damaged</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Active Trucks</div>
        <div class="kpi-value">${activeTrucks.length}</div>
        <div class="kpi-sub">${fmtNum(stockSum.activeTruckLoaded)} bags out on routes</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Pending Reviews</div>
        <div class="kpi-value ${pendingCredits.length + pendingPayments.length + pendingCustomers.length > 0 ? 'warn' : 'good'}">${pendingCredits.length + pendingPayments.length + pendingCustomers.length}</div>
        <div class="kpi-sub">${pendingCredits.length} credit · ${pendingPayments.length} payment${pendingPayments.length === 1 ? '' : 's'} · ${pendingCustomers.length} customer</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>Action Queue</h3>
        <span class="pill ${alerts.length ? 'warn' : 'good'}">${alerts.length ? `${alerts.length} waiting` : 'All clear'}</span>
      </div>
      <div class="alert-list">
        ${
          alerts.length
            ? alerts
                .map(
                  (a, idx) => `<div class="alert-item ${a.severity}" data-mgr-alert="${idx}">
                    <div class="alert-body">
                      <div class="alert-title">${escapeHtml(a.title)}</div>
                      <div class="alert-desc">${escapeHtml(a.what)} · <strong>${escapeHtml(a.action)}</strong></div>
                    </div>
                    <span class="alert-cta">Handle →</span>
                  </div>`
                )
                .join('')
            : `<div class="alert-item good"><div class="alert-body"><div class="alert-title">✓ Nothing waiting right now</div><div class="alert-desc">All loads, returns, and credit requests are up to date.</div></div></div>`
        }
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Quick Actions</h3></div>
      <div class="grid-4">
        <button type="button" class="btn" data-jump="trips">${icon('truck', 16)} Trips &amp; Sign-Off</button>
        <button type="button" class="btn" data-jump="production">${icon('factory', 16)} Production</button>
        <button type="button" class="btn" data-jump="expenses">${icon('expense', 16)} Log Expense</button>
        <button type="button" class="btn" data-jump="ledger">${icon('ledger', 16)} Backdate Ledger</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>Trucks on the Road Today</h3>
        <span class="pill">${todayTrips.length} total trip${todayTrips.length === 1 ? '' : 's'}</span>
      </div>
      ${
        todayTrips.length
          ? `<div class="list">${todayTrips
              .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
              .map((t) => {
                const m = computeTripMetrics(t, state.daySales, todayPayments, rejectedSet);
                return `<div class="list-row clickable" data-jump="trips">
                  <div class="row-main">
                    <div class="row-title">${escapeHtml(t.employeeName)} ${t.truckLabel ? `· ${escapeHtml(t.truckLabel)}` : ''}</div>
                    <div class="row-meta">${escapeHtml(routeName(t.routeId) || t.area || 'No route')} · Loaded ${fmtNum(m.bagsLoaded)} · Sold ${fmtNum(m.bagsSold)} · Est. left ${fmtNum(Math.max(0, m.expectedUnsold))} · Last sale: ${timeAgo(m.lastSaleTs)}</div>
                  </div>
                  <span class="pill ${t.returnStatus === 'pending' || t.loadStatus === 'pending' ? 'warn' : t.status === 'active' ? 'brand' : 'good'}">
                    ${t.loadStatus === 'pending' ? 'Confirm load' : t.returnStatus === 'pending' ? 'Sign-off return' : t.status === 'active' ? 'Active' : 'Closed'}
                  </span>
                </div>`;
              })
              .join('')}</div>`
          : '<div class="empty-state">No trips dispatched yet today.</div>'
      }
    </div>
  `;

  function wire(el) {
    el.querySelectorAll('[data-mgr-alert]').forEach((row) => {
      row.addEventListener('click', () => {
        const a = alerts[Number(row.dataset.mgrAlert)];
        if (a) setTab(a.nav, a.subtab || null);
      });
    });
    el.querySelectorAll('[data-jump]').forEach((b) => {
      b.addEventListener('click', () => setTab(b.dataset.jump, b.dataset.sub || null));
    });

    async function saveQuickProd(qty) {
      if (!qty || qty <= 0) {
        showToast('Enter bags produced');
        return;
      }
      if (!confirm(`Log ${qty} bags produced for ${fmtDateLabel(day)}?`)) return;
      try {
        const res = await recordProductionWithOfflineSupport({
          type: 'production',
          quantity: qty,
          date: day,
          note: 'Quick morning batch',
          recordedBy: 'manager',
          recordedByName: state.user?.name || 'Manager',
          ts: Date.now(),
        });
        showToast(res.queued ? 'Saved offline — will sync when online' : `Logged +${qty} bags produced`);
      } catch {
        showToast('Could not save production');
      }
    }

    el.querySelectorAll('[data-quick-prod]').forEach((b) => {
      b.addEventListener('click', () => saveQuickProd(Number(b.dataset.quickProd)));
    });
    const saveBtn = el.querySelector('#mgrQuickProdBtn');
    if (saveBtn) {
      saveBtn.addEventListener('click', () => {
        const qty = Number(el.querySelector('#mgrQuickProdQty')?.value);
        saveQuickProd(qty);
      });
    }
  }

  return { html, wire };
}
