/* =========================================================================
   Vintage Cool Ops — Section A–H Owner Executive Dashboard + Simple P&L
   ========================================================================= */

import { icon } from '../icons.js';
import {
  buildAlerts,
  buildChartBuckets,
  buildDriverPerformance,
  buildRejectedSaleSet,
  computeComparison,
  computeCreditAging,
  computePL,
  computePriceBreakdown,
  computeProductBreakdown,
  computeStockSummary,
  computeTargetProgress,
  computeTripMetrics,
  summarizeExpenses,
  summarizeSales,
} from '../state/metrics.js';
import { loadOwnerAnalytics, notify, setTab, state } from '../state/store.js';

let glanceCustomOpen = false;
let glanceCustomFrom = '';
let glanceCustomTo = '';
let driverSortKey = 'revenue'; // 'revenue' | 'bags' | 'cash' | 'trips' | 'name'
import {
  addDays,
  downloadCsv,
  escapeHtml,
  fmtDateLabel,
  fmtNum,
  fmtShortDate,
  getMonthRange,
  getPeriodRange,
  getPreviousPeriodRange,
  getWeekRange,
  getYtdRange,
  money,
  moneyPlain,
  shareOrCopyText,
  showToast,
  timeAgo,
  todayStr,
} from '../utils.js';

function getRequiredFetchWindow(today, periodKey, range, prevRange) {
  const ytdStart = `${today.slice(0, 4)}-01-01`;
  const prevMonthStart = getPreviousPeriodRange('month', getMonthRange(today)).from;
  const prevWeekStart = getPreviousPeriodRange('week', getWeekRange(today)).from;
  const candidates = [ytdStart, prevMonthStart, prevWeekStart, range.from, prevRange.from, glanceCustomFrom].filter(Boolean);
  const minFrom = candidates.sort()[0];
  const maxTo = [today, range.queryTo || range.to, glanceCustomTo].filter(Boolean).sort().pop();
  return { from: minFrom, to: maxTo };
}

function filterByDay(rows, col, from, to) {
  return (rows || []).filter((r) => {
    const d = r[col] || '';
    return d >= from && d <= to;
  });
}

function filterPaymentsByDay(rows, from, to) {
  const f = new Date(`${from}T00:00:00`).getTime();
  const t = new Date(`${to}T23:59:59.999`).getTime();
  return (rows || []).filter((p) => (p.ts || 0) >= f && (p.ts || 0) <= t);
}

export function renderOwnerOverview() {
  const actualToday = todayStr();
  const today = state.currentDate || actualToday;
  const isPastView = today !== actualToday;
  const dayRowLbl = isPastView ? fmtShortDate(today) : 'Today';
  const range = getPeriodRange(state.periodKey, state.customFrom, state.customTo, today);
  const prevRange = getPreviousPeriodRange(state.periodKey, range);
  const need = getRequiredFetchWindow(today, state.periodKey, range, prevRange);

  const missingTables = state.db ? state.db.getMissingTables() : [];
  const migrationBanner = missingTables.length
    ? `<div class="banner warn">
        <span>⚠️ New table(s) <strong>${escapeHtml(missingTables.join(', '))}</strong> not created in Supabase yet. Run <code>supabase/001_additive_upgrade.sql</code> in Supabase SQL Editor to enable Expense tracking &amp; Audit Log.</span>
      </div>`
    : '';

  const periodChips = [
    ['week', 'This Week'],
    ['month', 'This Month'],
    ['oct', 'Since Oct'],
    ['ytd', 'This Year (YTD)'],
    ['custom', 'Custom Range'],
  ]
    .map(
      ([k, lbl]) =>
        `<button type="button" class="chip ${state.periodKey === k ? 'active' : ''}" data-period="${k}">${lbl}</button>`
    )
    .join('');

  const headHtml = `
    <div class="page-head">
      <div>
        <h2>Owner Dashboard</h2>
        <div class="page-sub">${escapeHtml(state.settings.companyName)} · ${isPastView ? `Historical snapshot for ${fmtDateLabel(today)}` : `Live business overview as of ${fmtDateLabel(today)}`}</div>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm btn-primary" id="ovQuickExpense">${icon('plus', 14)} Log Expense</button>
        <button type="button" class="btn btn-sm" id="ovQuickLedger">${icon('ledger', 14)} Backdate Ledger</button>
        <button type="button" class="btn btn-sm" id="ovShareWa">${icon('share', 14)} Share Brief</button>
        <button type="button" class="btn btn-sm" id="ovExportCsv">${icon('download', 14)} CSV</button>
        <button type="button" class="btn btn-sm" id="ovRefresh">${icon('refresh', 14)} Refresh</button>
      </div>
    </div>
    ${migrationBanner}
  `;

  const periodFilterBarHtml = `
    <div class="card" style="padding:14px 18px;margin-bottom:18px;border-color:color-mix(in srgb, var(--brand) 30%, var(--line))">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div>
          <div style="font-size:13px;font-weight:800;color:var(--ink)">Period Filter · <span class="c-sold">${escapeHtml(range.label)}</span></div>
          <div class="small">Applies to all charts, targets, pricing, cash flow, stock &amp; driver sections below</div>
        </div>
        <div class="period-bar" style="margin-bottom:0">${periodChips}</div>
      </div>
      <div class="custom-range" style="display:${state.periodKey === 'custom' ? 'flex' : 'none'};margin-top:12px;margin-bottom:0">
        <label style="margin:0">From</label>
        <input type="date" id="ovCustomFrom" value="${escapeHtml(state.customFrom || range.from)}">
        <label style="margin:0">To</label>
        <input type="date" id="ovCustomTo" value="${escapeHtml(state.customTo || (range.queryTo || range.to))}">
        <button type="button" class="btn btn-sm btn-primary" id="ovApplyCustom">Apply</button>
      </div>
    </div>
  `;

  // Trigger fetch if range not cached yet
  const cached = state.ownerRangeData;
  if (!cached || cached.from > need.from || cached.to < need.to) {
    if (!state.ownerLoading) {
      setTimeout(() => loadOwnerAnalytics(need.from, need.to), 0);
    }
    return {
      html: `${headHtml}<div class="card"><div class="empty-state">Loading business performance &amp; Profit &amp; Loss data…</div></div>`,
      wire: wireHeadOnly,
    };
  }

  const rejectedSet = buildRejectedSaleSet(state.credits);
  const allSales = cached.sales || [];
  const allExpenses = cached.expenses || [];
  const allPayments = cached.payments || [];
  const allTrips = cached.trips || [];

  // ----- Section A: 4 Clean Containers in a Row (Revenue | Expenses | Profit & Credit | Custom Date Toggle) -----
  const weekR = getWeekRange(today);
  const monthR = getMonthRange(today);
  const ytdR = getYtdRange(today);

  const sToday = summarizeSales(filterByDay(allSales, 'day', today, today), rejectedSet);
  const sWeek = summarizeSales(filterByDay(allSales, 'day', weekR.from, today), rejectedSet);
  const sMonth = summarizeSales(filterByDay(allSales, 'day', monthR.from, today), rejectedSet);
  const sYtd = summarizeSales(filterByDay(allSales, 'day', ytdR.from, today), rejectedSet);

  const eToday = summarizeExpenses(filterByDay(allExpenses, 'date', today, today));
  const eWeek = summarizeExpenses(filterByDay(allExpenses, 'date', weekR.from, today));
  const eMonth = summarizeExpenses(filterByDay(allExpenses, 'date', monthR.from, today));
  const eYtd = summarizeExpenses(filterByDay(allExpenses, 'date', ytdR.from, today));

  const pToday = Math.round((sToday.netSales - eToday.total) * 100) / 100;
  const pWeek = Math.round((sWeek.netSales - eWeek.total) * 100) / 100;
  const pMonth = Math.round((sMonth.netSales - eMonth.total) * 100) / 100;
  const pYtd = Math.round((sYtd.netSales - eYtd.total) * 100) / 100;
  const ytdMarginPct = sYtd.netSales > 0 ? (pYtd / sYtd.netSales) * 100 : null;

  // Selected period calculations
  const qEnd = range.queryTo || range.to;
  const pSales = filterByDay(allSales, 'day', range.from, qEnd);
  const pExpenses = filterByDay(allExpenses, 'date', range.from, qEnd);
  const pPayments = filterPaymentsByDay(allPayments, range.from, qEnd);
  const pTrips = filterByDay(allTrips, 'date', range.from, qEnd);
  const prevSales = filterByDay(allSales, 'day', prevRange.from, prevRange.to);
  const prevExpenses = filterByDay(allExpenses, 'date', prevRange.from, prevRange.to);

  const pl = computePL(pSales, pExpenses, pPayments, rejectedSet);
  const prevPl = computePL(prevSales, prevExpenses, [], rejectedSet);
  const cmpPeriodRev = computeComparison(pl.revenue, prevPl.revenue, prevRange.label);

  // Custom date lookup card data (when toggled ON)
  const gcFrom = glanceCustomFrom || monthR.from;
  const gcTo = glanceCustomTo || today;
  const gcF = gcFrom <= gcTo ? gcFrom : gcTo;
  const gcT = gcFrom <= gcTo ? gcTo : gcFrom;
  const gcPl = glanceCustomOpen
    ? computePL(
        filterByDay(allSales, 'day', gcF, gcT),
        filterByDay(allExpenses, 'date', gcF, gcT),
        filterPaymentsByDay(allPayments, gcF, gcT),
        rejectedSet
      )
    : null;

  // Credit aging (always live snapshot across all customers as of actual today)
  const creditAging = computeCreditAging(state.customers, state.credits, state.payments, actualToday);

  // Target progress for active period
  const targets = state.settings.targets || {};
  const activeTarget =
    state.periodKey === 'week'
      ? targets.weeklyRevenue
      : state.periodKey === 'ytd'
        ? targets.annualRevenue
        : state.periodKey === 'month'
          ? targets.monthlyRevenue
          : 0;
  const targetProg = computeTargetProgress(pl.revenue, activeTarget, range, today);
  const bagTargetProg =
    state.periodKey === 'month' && targets.monthlyBags
      ? computeTargetProgress(pl.sales.bags, targets.monthlyBags, range, today)
      : null;

  // Alerts (Section H)
  const todayTrips = state.allTrips.filter((t) => t.date === today);
  const todayStockTx = state.allStockTx.filter((x) => x.date === today);
  const todayPayments = filterPaymentsByDay(state.payments, today, today);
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
    creditAging,
    targetProgress: targetProg,
    rejectedSaleIds: rejectedSet,
    role: 'owner',
  });

  // Section A HTML — 4 Containers in a Row + Expandable Custom Date Panel
  const sectionA = `
    <div class="grid-4" style="margin-bottom:16px">
      <!-- 1. Revenue Container -->
      <div class="kpi-card highlight">
        <div class="kpi-top" style="margin-bottom:8px">
          <span class="kpi-label">${icon('sales', 14)} Revenue</span>
          <span class="pill brand">${fmtNum(sYtd.bags)} bags YTD</span>
        </div>
        <div class="glance-row"><span class="g-lbl">${escapeHtml(dayRowLbl)}</span><span class="g-val">${money(sToday.netSales)}<span class="g-sub">${fmtNum(sToday.bags)} bags</span></span></div>
        <div class="glance-row"><span class="g-lbl">This Week</span><span class="g-val">${money(sWeek.netSales)}<span class="g-sub">${fmtNum(sWeek.bags)} bags</span></span></div>
        <div class="glance-row"><span class="g-lbl">This Month</span><span class="g-val">${money(sMonth.netSales)}<span class="g-sub">${fmtNum(sMonth.bags)} bags</span></span></div>
        <div class="glance-row"><span class="g-lbl">YTD (${today.slice(0, 4)})</span><span class="g-val" style="color:var(--brand-dark)">${money(sYtd.netSales)}</span></div>
      </div>

      <!-- 2. Expense Container -->
      <div class="kpi-card">
        <div class="kpi-top" style="margin-bottom:8px">
          <span class="kpi-label">${icon('expense', 14)} Expenses</span>
          <span class="pill">Prod + Sales</span>
        </div>
        <div class="glance-row"><span class="g-lbl">${escapeHtml(dayRowLbl)}</span><span class="g-val">${money(eToday.total)}</span></div>
        <div class="glance-row"><span class="g-lbl">This Week</span><span class="g-val">${money(eWeek.total)}</span></div>
        <div class="glance-row"><span class="g-lbl">This Month</span><span class="g-val">${money(eMonth.total)}</span></div>
        <div class="glance-row"><span class="g-lbl">YTD (${today.slice(0, 4)})</span><span class="g-val" style="color:var(--expense)">${money(eYtd.total)}</span></div>
      </div>

      <!-- 3. Net Profit Container (Exact same Today / Week / Month / YTD pattern) -->
      <div class="kpi-card ${pYtd >= 0 ? 'profit' : 'loss'}">
        <div class="kpi-top" style="margin-bottom:8px">
          <span class="kpi-label">${icon('chart', 14)} Net Profit</span>
          <span class="pill ${pYtd >= 0 ? 'good' : 'bad'}">${ytdMarginPct != null ? `${ytdMarginPct.toFixed(1)}% YTD` : '—'}</span>
        </div>
        <div class="glance-row"><span class="g-lbl">${escapeHtml(dayRowLbl)}</span><span class="g-val" style="color:${pToday >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(pToday)}</span></div>
        <div class="glance-row"><span class="g-lbl">This Week</span><span class="g-val" style="color:${pWeek >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(pWeek)}</span></div>
        <div class="glance-row"><span class="g-lbl">This Month</span><span class="g-val" style="color:${pMonth >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(pMonth)}</span></div>
        <div class="glance-row"><span class="g-lbl">YTD (${today.slice(0, 4)})</span><span class="g-val" style="color:${pYtd >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(pYtd)}</span></div>
      </div>

      <!-- 4. Custom Date Toggle Container -->
      <div class="kpi-card" style="border-color:${glanceCustomOpen ? 'var(--brand)' : 'var(--line)'}">
        <div class="kpi-top" style="margin-bottom:8px">
          <span class="kpi-label">${icon('today', 14)} Custom Date</span>
          <div class="toggle-switch" id="ovGlanceCustomToggle" role="switch" aria-checked="${glanceCustomOpen ? 'true' : 'false'}">
            <span class="toggle-track ${glanceCustomOpen ? 'on' : ''}"></span>
          </div>
        </div>
        <div class="kpi-sub" style="margin-top:2px;font-size:12.5px">
          ${
            glanceCustomOpen
              ? `Showing custom window:<br><strong>${fmtShortDate(gcF)} – ${fmtShortDate(gcT)}</strong>`
              : 'Toggle on to expand and check Revenue, Expenses &amp; Profit for any custom date range.'
          }
        </div>
        <div class="mt-12">
          <button type="button" class="btn btn-sm ${glanceCustomOpen ? 'btn-primary' : ''} btn-full" id="ovGlanceCustomBtn">
            ${glanceCustomOpen ? 'Hide Custom Panel' : 'Open Custom Date'}
          </button>
        </div>
      </div>

      ${
        glanceCustomOpen && gcPl
          ? `<div class="custom-expand-panel">
              <div class="card-head" style="margin-bottom:14px">
                <h3>${icon('today', 17)} Custom Period Snapshot (${fmtShortDate(gcF)} – ${fmtShortDate(gcT)})</h3>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <input type="date" id="gcFromInput" value="${escapeHtml(gcF)}" style="width:auto;height:36px;font-size:13px">
                  <span class="small">to</span>
                  <input type="date" id="gcToInput" value="${escapeHtml(gcT)}" style="width:auto;height:36px;font-size:13px">
                  <button type="button" class="btn btn-sm btn-primary" id="gcApplyBtn">Update</button>
                </div>
              </div>
              <div class="grid-4">
                <div class="kpi-card highlight">
                  <div class="kpi-label">Custom Revenue</div>
                  <div class="kpi-value brand">${money(gcPl.revenue)}</div>
                  <div class="kpi-sub">${fmtNum(gcPl.sales.bags)} bags sold</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-label">Custom Expenses</div>
                  <div class="kpi-value" style="color:var(--expense)">${money(gcPl.expenses.total)}</div>
                  <div class="kpi-sub">Prod ${money(gcPl.expenses.productionTotal)} · Sales ${money(gcPl.expenses.salesTotal)}</div>
                </div>
                <div class="kpi-card ${gcPl.netProfit >= 0 ? 'profit' : 'loss'}">
                  <div class="kpi-label">Custom Profit / Loss</div>
                  <div class="kpi-value ${gcPl.netProfit >= 0 ? 'good' : 'bad'}">${money(gcPl.netProfit)}</div>
                  <div class="kpi-sub">${gcPl.marginPct != null ? `${gcPl.marginPct.toFixed(1)}% net margin` : '—'}</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-label">Cash + MoMo Collected</div>
                  <div class="kpi-value good">${money(gcPl.totalCollected)}</div>
                  <div class="kpi-sub">Cash ${money(gcPl.cashCollected)} · MoMo ${money(gcPl.momoCollected)}</div>
                </div>
              </div>
            </div>`
          : ''
      }
    </div>
  `;

  // Top compact red-flag strip if urgent issues exist
  const urgentCount = alerts.length;
  const topAlertStrip = urgentCount
    ? `<div class="banner ${alerts.some((a) => a.severity === 'bad') ? 'bad' : 'warn'}" style="cursor:pointer" id="ovJumpAlerts">
        <span class="banner-inner">${icon('alert', 16)} <span><strong>${urgentCount} item${urgentCount > 1 ? 's' : ''} need attention</strong> — ${escapeHtml(alerts[0].title)}${urgentCount > 1 ? ` (+${urgentCount - 1} more)` : ''}</span></span>
        <span style="text-decoration:underline;white-space:nowrap">View below ↓</span>
      </div>`
    : `<div class="banner good"><span class="banner-inner">${icon('check', 16)} Operations healthy today — no shortfalls or pending approvals.</span></div>`;

  // ----- Live Field Pulse (Active Today, or All Trips for a Selected Past Day) -----
  const activeTrucks = isPastView ? todayTrips : todayTrips.filter((t) => t.status === 'active');
  const cleanRouteLabel = (rid, fallbackArea) => {
    const r = state.routes.find((x) => x.id === rid);
    if (!r) return fallbackArea || 'Route unassigned';
    if (!r.area || r.name.toLowerCase().includes(r.area.toLowerCase())) return r.name;
    return `${r.name} · ${r.area}`;
  };
  const fieldPulseHtml = `
    <div class="card">
      <div class="card-head">
        <h3>${icon('truck', 18)} ${isPastView ? `Trucks &amp; Trips on ${fmtDateLabel(today)}` : 'Active Trucks on the Road Today'}</h3>
        <span class="pill ${activeTrucks.length ? 'good' : ''}">${activeTrucks.length} ${isPastView ? `trip${activeTrucks.length === 1 ? '' : 's'}` : `truck${activeTrucks.length === 1 ? '' : 's'} active`}</span>
      </div>
      ${
        activeTrucks.length
          ? `<div class="truck-grid">${activeTrucks
              .map((t) => {
                const m = computeTripMetrics(t, state.daySales, todayPayments, rejectedSet);
                const soldPct = m.bagsLoaded > 0 ? Math.min(100, Math.round((m.bagsSold / m.bagsLoaded) * 100)) : 0;
                const rLbl = cleanRouteLabel(t.routeId, t.area);
                const badgeCls = t.status === 'ended' ? 'brand' : t.loadStatus === 'confirmed' ? 'good' : 'warn';
                const badgeLbl = t.status === 'ended' ? 'Trip Ended' : t.loadStatus === 'confirmed' ? 'Load Confirmed' : 'Load Pending';
                return `<div class="truck-card">
                  <div class="truck-card-top">
                    <div>
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <strong style="font-size:15px">${escapeHtml(t.employeeName)}</strong>
                        ${t.truckLabel ? `<span class="pill brand">${escapeHtml(t.truckLabel)}</span>` : ''}
                      </div>
                      <div class="row-meta" style="margin-top:3px">${icon('route', 13)} ${escapeHtml(rLbl)} · Last sale: ${timeAgo(m.lastSaleTs)}</div>
                    </div>
                    <span class="pill ${badgeCls}">${badgeLbl}</span>
                  </div>

                  <div>
                    <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--sub);margin-bottom:5px;font-weight:600">
                      <span>Route Sales Progress</span>
                      <span>${soldPct}% sold</span>
                    </div>
                    <div class="truck-bar"><div class="truck-bar-fill" style="width:${soldPct}%"></div></div>
                  </div>

                  <div class="truck-metrics">
                    <div class="truck-metric"><div class="tm-lbl">Loaded</div><div class="tm-val">${fmtNum(m.bagsLoaded)}</div></div>
                    <div class="truck-metric"><div class="tm-lbl">Sold</div><div class="tm-val" style="color:var(--good)">${fmtNum(m.bagsSold)}</div></div>
                    <div class="truck-metric"><div class="tm-lbl">Unsold</div><div class="tm-val" style="color:var(--brand-dark)">${fmtNum(Math.max(0, m.expectedUnsold))}</div></div>
                    <div class="truck-metric">
                      <div class="tm-lbl"><span style="color:var(--cash)">Cash</span> / <span style="color:var(--momo)">MoMo</span></div>
                      <div class="tm-val" style="font-size:13.5px;white-space:nowrap">
                        <span style="color:var(--cash)">${money(m.cashExpected)}</span>
                        <span style="color:var(--muted);margin:0 3px">/</span>
                        <span style="color:var(--momo)">${money(m.momoLogged)}</span>
                      </div>
                    </div>
                  </div>
                </div>`;
              })
              .join('')}</div>`
          : `<div class="empty-state">No trucks currently active on routes today.</div>`
      }
    </div>
  `;

  // ----- Section B: Revenue, Expenses & Volume Trend Chart -----
  const buckets = buildChartBuckets(state.periodKey, range, pSales, pExpenses, rejectedSet);
  const maxVal =
    state.chartMode === 'pl'
      ? Math.max(1, ...buckets.map((b) => Math.max(b.rev, b.exp)))
      : Math.max(1, ...buckets.map((b) => b.rev));
  const maxBags = Math.max(1, ...buckets.map((b) => b.bags));

  const barsHtml = buckets.length
    ? buckets
        .map((b) => {
          const revH = Math.max(2, (b.rev / maxVal) * 100);
          if (state.chartMode === 'pl') {
            const expH = Math.max(2, (b.exp / maxVal) * 100);
            return `<div class="bar-col" title="${escapeHtml(b.label)}: Revenue ${money(b.rev)} | Expenses ${money(b.exp)} | Profit ${money(b.profit)}">
              <div class="bar-val">${b.rev ? fmtNum(Math.round(b.rev)) : '—'}</div>
              <div class="bar-pair">
                <div class="bar" style="height:${revH}%"></div>
                <div class="bar expense" style="height:${expH}%"></div>
              </div>
              <div class="bar-lbl">${escapeHtml(b.label)}</div>
            </div>`;
          }
          const bagH = Math.max(2, (b.bags / maxBags) * 100);
          return `<div class="bar-col" title="${escapeHtml(b.label)}: Revenue ${money(b.rev)} | Volume ${fmtNum(b.bags)} bags">
            <div class="bar-val">${b.bags ? `${fmtNum(b.bags)}b` : '—'}</div>
            <div class="bar-pair">
              <div class="bar" style="height:${revH}%"></div>
              <div class="bar volume" style="height:${bagH}%"></div>
            </div>
            <div class="bar-lbl">${escapeHtml(b.label)}</div>
          </div>`;
        })
        .join('')
    : '<div class="empty-state">No sales recorded in this period.</div>';

  const sectionB = `
    <div class="grid-2-wide">
      <div class="card">
        <div class="card-head">
          <h3>Sales, Profit &amp; Volume Trend</h3>
          <div style="display:flex;gap:6px">
            <button type="button" class="chip ${state.chartMode === 'pl' ? 'active' : ''}" data-chart-mode="pl" style="padding:4px 10px;font-size:11.5px">Rev vs Exp</button>
            <button type="button" class="chip ${state.chartMode === 'volume' ? 'active' : ''}" data-chart-mode="volume" style="padding:4px 10px;font-size:11.5px">Rev vs Bags</button>
          </div>
        </div>
        <div class="chart-legend">
          <span><span class="legend-dot" style="background:var(--brand)"></span>Revenue (GH₵)</span>
          ${
            state.chartMode === 'pl'
              ? '<span><span class="legend-dot" style="background:var(--expense)"></span>Expenses (GH₵)</span>'
              : '<span><span class="legend-dot" style="background:var(--good)"></span>Volume (Bags)</span>'
          }
        </div>
        <div class="chart-box">${barsHtml}</div>
        <div class="card-note">Grouped by day for weekly/monthly views and by month for YTD. Reflects actual recorded transactions only.</div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Period P&amp;L Comparison</h3>
          <span class="pill ${cmpPeriodRev.direction === 'up' ? 'good' : cmpPeriodRev.direction === 'down' ? 'bad' : ''}">${escapeHtml(cmpPeriodRev.text)}</span>
        </div>
        <div class="money-line"><span>Selected Revenue</span><strong>${money(pl.revenue)}</strong></div>
        <div class="money-line"><span>Prior Period (${escapeHtml(prevRange.label)})</span><strong>${prevPl.revenue > 0 ? money(prevPl.revenue) : 'No prior data'}</strong></div>
        <div class="money-line"><span>Business Expenses</span><strong style="color:var(--expense)">${money(pl.expenses.total)}</strong></div>
        <div class="money-line total"><span>Net Profit / Loss</span><strong style="color:${pl.netProfit >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(pl.netProfit)}</strong></div>
        <div class="divider"></div>
        <div class="money-line"><span>Total Volume Sold</span><strong>${fmtNum(pl.sales.bags)} bags</strong></div>
        <div class="money-line"><span>Average Selling Price</span><strong>${pl.sales.bags > 0 ? money(pl.revenue / pl.sales.bags) : '—'} / bag</strong></div>
        <div class="money-line"><span>Free / Damaged Bags</span><strong>${fmtNum(pl.sales.free)} / ${fmtNum(pl.sales.damaged)}</strong></div>
      </div>
    </div>
  `;

  // ----- Section C: Sales Targets & Pro-Rated Pace -----
  const sectionC = `
    <div class="card">
      <div class="card-head">
        <h3>Sales Target Progress (${escapeHtml(range.label)})</h3>
        <button type="button" class="btn btn-sm" id="ovEditTargets">Configure Targets</button>
      </div>
      ${
        targetProg.configured
          ? `<div class="grid-4">
              <div><div class="small">Target</div><div class="amount">${money(targetProg.goal)}</div></div>
              <div><div class="small">Achieved</div><div class="amount good">${money(targetProg.actual)}</div></div>
              <div><div class="small">Remaining</div><div class="amount">${money(targetProg.remaining)}</div></div>
              <div><div class="small">Status (Pro-Rated)</div><span class="pill ${targetProg.status === 'achieved' || targetProg.status === 'on_track' ? 'good' : 'warn'}">${targetProg.statusLabel} · ${targetProg.pct.toFixed(1)}%</span></div>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${targetProg.status === 'needs_attention' ? 'warn' : 'good'}" style="width:${Math.min(100, targetProg.pct)}%"></div>
              ${range.isOngoing && targetProg.pacePct < 100 ? `<div class="progress-pace-mark" style="left:${Math.min(100, targetProg.pacePct)}%" title="Expected pace by today: ${money(targetProg.expectedByNow)}"></div>` : ''}
            </div>
            <div class="card-note">Day ${targetProg.elapsedDays} of ${targetProg.totalDays} (${targetProg.pacePct.toFixed(0)}% elapsed) · Expected pace to date: <strong>${money(targetProg.expectedByNow)}</strong>.${bagTargetProg && bagTargetProg.configured ? ` · Volume target: <strong>${fmtNum(bagTargetProg.actual)} / ${fmtNum(bagTargetProg.goal)} bags</strong> (${bagTargetProg.pct.toFixed(1)}%).` : ''}</div>`
          : `<div class="empty-state">No target configured for ${escapeHtml(range.label)}. Click <strong>Configure Targets</strong> to set daily, weekly, monthly, or annual goals.</div>`
      }
    </div>
  `;

  // ----- Section D: Product & Selling-Price Analysis -----
  const priceBr = computePriceBreakdown(pSales, state.settings.prices, rejectedSet);
  const prodBr = computeProductBreakdown(pSales, state.settings.products, rejectedSet);

  const sectionD = `
    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h3>Sales by Selling Price</h3>
          ${priceBr.unapprovedCount > 0 ? `<span class="pill warn">${priceBr.unapprovedCount} custom override(s)</span>` : '<span class="pill good">100% approved tiers</span>'}
        </div>
        ${
          priceBr.rows.length
            ? `<div class="table-wrap"><table class="data-table">
                <thead><tr><th>Price / Bag</th><th class="num">Bags</th><th class="num">Revenue</th><th class="num">Share</th></tr></thead>
                <tbody>
                  ${priceBr.rows
                    .map(
                      (r) => `<tr>
                      <td>${money(r.price)} ${r.approved ? '' : '<span class="pill warn">Custom</span>'}</td>
                      <td class="num">${fmtNum(r.bags)}</td>
                      <td class="num">${money(r.revenue)}</td>
                      <td class="num">${r.sharePct.toFixed(1)}%</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : '<div class="empty-state">No sales recorded in this period.</div>'
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Sales by Product</h3>
          <span class="pill">Expansion-ready</span>
        </div>
        ${
          prodBr.rows.length
            ? `<div class="table-wrap"><table class="data-table">
                <thead><tr><th>Product</th><th class="num">Qty Sold</th><th class="num">Revenue</th><th class="num">Share</th></tr></thead>
                <tbody>
                  ${prodBr.rows
                    .map(
                      (r) => `<tr>
                      <td>${escapeHtml(r.name)}</td>
                      <td class="num">${fmtNum(r.qty)} ${escapeHtml(r.unit)}</td>
                      <td class="num">${money(r.revenue)}</td>
                      <td class="num">${r.sharePct.toFixed(1)}%</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : '<div class="empty-state">No product sales recorded in this period.</div>'
        }
        <div class="card-note">Tracks Sachet Water today and automatically segments Bottled Water &amp; Dispenser Jars when enabled in Admin → Settings.</div>
      </div>
    </div>
  `;

  // ----- Section E: Cash Flow, Expenses, Collections & Credit Aging -----
  const mixTot = pl.sales.cash + pl.sales.momo + pl.sales.credit || 1;
  const periodNewCredit = state.credits
    .filter((c) => c.status === 'approved' && (c.date || '') >= range.from && (c.date || '') <= qEnd)
    .reduce((a, c) => a + (Number(c.amount) || 0), 0);

  const sectionE = `
    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h3>Cash Flow &amp; Expenses (${escapeHtml(range.label)})</h3>
          <button type="button" class="btn btn-sm" id="ovGoFinance">Open Finance →</button>
        </div>
        <div class="mixbar">
          <span style="width:${((pl.sales.cash / mixTot) * 100).toFixed(1)}%;background:var(--cash)"></span>
          <span style="width:${((pl.sales.momo / mixTot) * 100).toFixed(1)}%;background:var(--momo)"></span>
          <span style="width:${((pl.sales.credit / mixTot) * 100).toFixed(1)}%;background:var(--credit)"></span>
        </div>
        <div class="money-line"><span><span class="legend-dot" style="background:var(--cash)"></span>Cash Sales + Cash Collections</span><strong>${money(pl.cashCollected)}</strong></div>
        <div class="money-line"><span><span class="legend-dot" style="background:var(--momo)"></span>MoMo to Company Line (Sales + Collections)</span><strong>${money(pl.momoCollected)}</strong></div>
        <div class="money-line"><span><span class="legend-dot" style="background:var(--credit)"></span>Credit Sales Issued</span><strong>${money(pl.sales.credit)}</strong></div>
        ${pl.sales.rejectedCredit > 0 ? `<div class="money-line"><span>Rejected Credit (excluded from Net Sales)</span><strong style="color:var(--bad)">−${money(pl.sales.rejectedCredit)}</strong></div>` : ''}
        <div class="money-line"><span>Total Business Expenses (${pl.expenses.count} entries)</span><strong style="color:var(--expense)">−${money(pl.expenses.total)}</strong></div>
        <div class="money-line total"><span>Net Cash in Hand (Cash In − Cash Expenses)</span><strong style="color:${pl.netCashInHand >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(pl.netCashInHand)}</strong></div>

        ${
          pl.expenses.categories.length
            ? `<h4>Expense Breakdown</h4>
               <div class="list">${pl.expenses.categories
                 .slice(0, 5)
                 .map(
                   (c) => `<div class="money-line"><span>${escapeHtml(c.category)}</span><strong>${money(c.amount)} (${c.sharePct.toFixed(0)}%)</strong></div>`
                 )
                 .join('')}</div>`
            : `<div class="card-note">No business expenses entered for this period yet.</div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Credit Control &amp; Aging</h3>
          <button type="button" class="btn btn-sm" id="ovGoCredit">Open Credit →</button>
        </div>
        <div class="money-line"><span>Total Outstanding (Live)</span><strong style="color:${creditAging.totalOutstanding > 0 ? 'var(--bad)' : 'var(--good)'}">${money(creditAging.totalOutstanding)}</strong></div>
        <div class="money-line"><span>New Approved Credit (${escapeHtml(range.label)})</span><strong>${money(periodNewCredit)}</strong></div>
        <div class="money-line"><span>Debt Payments Collected</span><strong style="color:var(--good)">${money(pl.collections.total)}</strong></div>
        <div class="money-line"><span>Overdue (&gt;7 days or past due date)</span><strong style="color:${creditAging.overdueAmount > 0 ? 'var(--bad)' : 'var(--good)'}">${money(creditAging.overdueAmount)}</strong></div>
        <div class="money-line"><span>Aging (<span class="c-age-fresh">0–7d</span> / <span class="c-age-mid">8–30d</span> / <span class="c-age-late">30d+</span>)</span><strong><span class="c-age-fresh">${money(creditAging.buckets.d0_7)}</span> <span style="color:var(--muted)">/</span> <span class="c-age-mid">${money(creditAging.buckets.d8_30)}</span> <span style="color:var(--muted)">/</span> <span class="c-age-late">${money(creditAging.buckets.d30p)}</span></strong></div>

        <h4>Top Debtors (click to inspect)</h4>
        <div class="list">
          ${
            creditAging.owingList.length
              ? creditAging.owingList
                  .slice(0, 5)
                  .map(
                    (x) => `<div class="list-row clickable" data-open-customer="${escapeHtml(x.customer.id)}">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(x.customer.name)}</div>
                        <div class="row-meta">${escapeHtml(x.customer.area || x.customer.phone || '')} · Oldest: ${x.oldestDays}d</div>
                      </div>
                      <span class="amount bad">${money(x.balance)}</span>
                    </div>`
                  )
                  .join('')
              : '<div class="empty-state">No customers currently owe a balance.</div>'
          }
        </div>
      </div>
    </div>
  `;

  // ----- Section F: Warehouse Stock vs Truck Stock Reconciliation -----
  const stockSum = computeStockSummary(state.allStockTx, state.allTrips, cached.dayEmps, range.from, qEnd);
  const volTotal = pl.sales.bags + pl.sales.free + pl.sales.damaged || 1;
  const shrinkPct = ((pl.sales.free + pl.sales.damaged) / volTotal) * 100;

  const sectionF = `
    <div class="card">
      <div class="card-head">
        <h3>Stock &amp; Distribution Reconciliation (${escapeHtml(range.label)})</h3>
        <button type="button" class="btn btn-sm" id="ovGoStock">Open Stock →</button>
      </div>
      <div class="grid-4" style="margin-bottom:12px">
        <div class="kpi-card">
          <div class="kpi-label">Warehouse On Hand</div>
          <div class="kpi-value brand">${fmtNum(stockSum.warehouseClosing)}</div>
          <div class="kpi-sub">At factory depot</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Out On Active Trucks</div>
          <div class="kpi-value warn">${fmtNum(stockSum.activeTruckLoaded)}</div>
          <div class="kpi-sub">${stockSum.activeTruckCount} active truck(s)</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span class="c-prod">Produced</span> vs. <span class="c-sold">Sold</span></div>
          <div class="kpi-value">
            <span class="c-prod">${fmtNum(stockSum.production)}</span>
            <span style="color:var(--muted);margin:0 4px">/</span>
            <span class="c-sold">${fmtNum(pl.sales.bags)}</span>
          </div>
          <div class="kpi-sub">${stockSum.production === 0 ? 'No production logged yet' : 'Factory output vs. street sales'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Sales Shrinkage (<span class="c-free">Free</span> &amp; <span class="c-damage">Damaged</span>)</div>
          <div class="kpi-value ${shrinkPct > 3 ? 'bad' : 'good'}">${shrinkPct.toFixed(1)}%</div>
          <div class="tag-row" style="margin-top:6px">
            <span class="mtag free">Free: ${fmtNum(pl.sales.free)}</span>
            <span class="mtag damage">Route Dmg: ${fmtNum(pl.sales.damaged)}</span>
            <span class="mtag damage">Depot Dmg: ${fmtNum(stockSum.depotDamage)}</span>
          </div>
        </div>
      </div>
      <div class="grid-2">
        <div>
          <div class="money-line"><span>Opening Stock ${stockSum.carryOverUsed ? '(auto carry-over)' : ''}</span><strong>${fmtNum(stockSum.openingStock)} bags</strong></div>
          <div class="money-line"><span>+ Production Logged</span><strong>${fmtNum(stockSum.production)} bags</strong></div>
          <div class="money-line"><span>− Dispatched to Trucks</span><strong>${fmtNum(stockSum.dispatched)} bags</strong></div>
        </div>
        <div>
          <div class="money-line"><span>+ Unsold Returned from Trucks</span><strong>${fmtNum(stockSum.returned)} bags</strong></div>
          <div class="money-line"><span>− Depot Damage / Adjustments</span><strong>${fmtNum(stockSum.depotDamage)} / ${fmtNum(stockSum.adjustment)} bags</strong></div>
          <div class="money-line total"><span>Expected Warehouse Closing Stock</span><strong>${fmtNum(stockSum.warehouseClosing)} bags</strong></div>
        </div>
      </div>
    </div>
  `;

  // ----- Section G: Driver, Employee & Trip Performance -----
  const drivers = buildDriverPerformance(pTrips, pSales, pPayments, rejectedSet);
  const filteredDrivers = (
    state.driverFilter === 'all' ? [...drivers] : drivers.filter((d) => d.id === state.driverFilter)
  ).sort((a, b) => {
    if (driverSortKey === 'bags') return b.bagsSold - a.bagsSold || b.revenue - a.revenue;
    if (driverSortKey === 'cash') return b.cashExpected - a.cashExpected || b.revenue - a.revenue;
    if (driverSortKey === 'trips') return b.trips - a.trips || b.revenue - a.revenue;
    if (driverSortKey === 'name') return a.name.localeCompare(b.name);
    return b.revenue - a.revenue || b.bagsSold - a.bagsSold;
  });

  const sectionG = `
    <div class="card">
      <div class="card-head">
        <h3>Driver, Employee &amp; Trip Performance</h3>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <select id="ovDriverSort" style="width:auto;height:34px;font-size:12.5px;padding:4px 10px" aria-label="Sort drivers">
            <option value="revenue" ${driverSortKey === 'revenue' ? 'selected' : ''}>Sort: Highest Revenue</option>
            <option value="bags" ${driverSortKey === 'bags' ? 'selected' : ''}>Sort: Most Bags Sold</option>
            <option value="cash" ${driverSortKey === 'cash' ? 'selected' : ''}>Sort: Most Cash</option>
            <option value="trips" ${driverSortKey === 'trips' ? 'selected' : ''}>Sort: Most Trips</option>
            <option value="name" ${driverSortKey === 'name' ? 'selected' : ''}>Sort: Name (A–Z)</option>
          </select>
          <select id="ovDriverFilter" style="width:auto;height:34px;font-size:12.5px;padding:4px 10px" aria-label="Filter driver">
            <option value="all">All drivers (${drivers.length})</option>
            ${drivers
              .map(
                (d) =>
                  `<option value="${escapeHtml(d.id)}" ${state.driverFilter === d.id ? 'selected' : ''}>${escapeHtml(d.name)}</option>`
              )
              .join('')}
          </select>
        </div>
      </div>
      ${
        filteredDrivers.length
          ? `<div class="table-wrap"><table class="data-table">
              <thead>
                <tr>
                  <th>Driver / Seller</th>
                  <th class="num">Trips</th>
                  <th class="num">Loaded</th>
                  <th class="num">Sold</th>
                  <th class="num">Revenue</th>
                  <th class="num">Cash Exp / Ret</th>
                  <th class="num">Credit</th>
                  <th class="num">Issues</th>
                </tr>
              </thead>
              <tbody>
                ${filteredDrivers
                  .map(
                    (d) => `<tr>
                    <td><strong>${escapeHtml(d.name)}</strong></td>
                    <td class="num">${d.trips}${d.unsettledTrips ? ` <span class="pill warn">${d.unsettledTrips} open</span>` : ''}</td>
                    <td class="num">${fmtNum(d.bagsLoaded)}</td>
                    <td class="num">${fmtNum(d.bagsSold)}</td>
                    <td class="num">${money(d.revenue)}</td>
                    <td class="num">${money(d.cashExpected)} / ${money(d.cashReturned)}</td>
                    <td class="num">${money(d.creditIssued)}</td>
                    <td class="num">${
                      d.stockDiscrepancies || Math.abs(d.cashVariance) > 0.01
                        ? `<span class="pill bad">${d.stockDiscrepancies ? `${d.stockDiscrepancies} bag` : ''}${d.stockDiscrepancies && Math.abs(d.cashVariance) > 0.01 ? ' · ' : ''}${Math.abs(d.cashVariance) > 0.01 ? money(d.cashVariance) : ''}</span>`
                        : '<span class="pill good">Clean</span>'
                    }</td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table></div>`
          : '<div class="empty-state">No driver or trip activity in this period.</div>'
      }
    </div>
  `;

  // ----- Section H: Needs Attention Panel -----
  const sectionH = `
    <div class="card" id="ovAlertsPanel">
      <div class="card-head">
        <h3>Needs Attention</h3>
        <span class="pill ${alerts.length ? 'warn' : 'good'}">${alerts.length} item${alerts.length === 1 ? '' : 's'}</span>
      </div>
      <div class="alert-list">
        ${
          alerts.length
            ? alerts
                .map(
                  (a, idx) => `<div class="alert-item ${a.severity}" data-alert-idx="${idx}">
                    <div class="alert-body">
                      <div class="alert-title">${escapeHtml(a.title)}</div>
                      <div class="alert-desc">${escapeHtml(a.what)} · <strong>Action:</strong> ${escapeHtml(a.action)}</div>
                      <div class="alert-owner">Responsible: ${escapeHtml(a.owner)}</div>
                    </div>
                    <span class="alert-cta">Open →</span>
                  </div>`
                )
                .join('')
            : `<div class="alert-item good"><div class="alert-body"><div class="alert-title">All clear</div><div class="alert-desc">No pending confirmations, shortfalls, or overdue alerts right now.</div></div></div>`
        }
      </div>
    </div>
  `;

  function wire(el) {
    wireHeadOnly(el);

    const toggleCustom = () => {
      glanceCustomOpen = !glanceCustomOpen;
      if (glanceCustomOpen && !glanceCustomFrom) {
        glanceCustomFrom = monthR.from;
        glanceCustomTo = today;
      }
      notify();
    };
    el.querySelector('#ovGlanceCustomToggle')?.addEventListener('click', toggleCustom);
    el.querySelector('#ovGlanceCustomBtn')?.addEventListener('click', toggleCustom);
    el.querySelector('#gcApplyBtn')?.addEventListener('click', () => {
      const f = el.querySelector('#gcFromInput')?.value;
      const t = el.querySelector('#gcToInput')?.value;
      if (!f || !t) return showToast('Select both start and end dates');
      glanceCustomFrom = f;
      glanceCustomTo = t;
      state.ownerRangeData = null;
      notify();
    });

    el.querySelectorAll('[data-chart-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        state.chartMode = b.dataset.chartMode;
        notify();
      });
    });
    const drvSel = el.querySelector('#ovDriverFilter');
    if (drvSel) {
      drvSel.addEventListener('change', () => {
        state.driverFilter = drvSel.value;
        notify();
      });
    }
    const drvSort = el.querySelector('#ovDriverSort');
    if (drvSort) {
      drvSort.addEventListener('change', () => {
        driverSortKey = drvSort.value;
        notify();
      });
    }
    const jump = el.querySelector('#ovJumpAlerts');
    if (jump) {
      jump.addEventListener('click', () => {
        const panel = document.getElementById('ovAlertsPanel');
        if (panel) panel.scrollIntoView({ behavior: 'smooth' });
      });
    }
    el.querySelectorAll('[data-alert-idx]').forEach((row) => {
      row.addEventListener('click', () => {
        const a = alerts[Number(row.dataset.alertIdx)];
        if (a) setTab(a.nav, a.subtab || null);
      });
    });
    el.querySelectorAll('[data-open-customer]').forEach((row) => {
      row.addEventListener('click', () => {
        state.selectedCustomerId = row.dataset.openCustomer;
        setTab('customers');
      });
    });

    const quickExp = el.querySelector('#ovQuickExpense');
    if (quickExp) quickExp.addEventListener('click', () => setTab('expenses'));
    const quickLdg = el.querySelector('#ovQuickLedger');
    if (quickLdg) quickLdg.addEventListener('click', () => setTab('ledger'));
    const goFin = el.querySelector('#ovGoFinance');
    if (goFin) goFin.addEventListener('click', () => setTab('money'));
    const goCred = el.querySelector('#ovGoCredit');
    if (goCred) goCred.addEventListener('click', () => setTab('credit'));
    const goStock = el.querySelector('#ovGoStock');
    if (goStock) goStock.addEventListener('click', () => setTab('stock'));
    const editTgt = el.querySelector('#ovEditTargets');
    if (editTgt) editTgt.addEventListener('click', () => setTab('admin', 'settings'));

    const waBtn = el.querySelector('#ovShareWa');
    if (waBtn) {
      waBtn.addEventListener('click', async () => {
        const brief = [
          `*${state.settings.companyName} — Owner Brief*`,
          `Period: ${range.label} (${range.from} to ${qEnd})`,
          ``,
          `• Revenue: ${money(pl.revenue)} (${fmtNum(pl.sales.bags)} bags)`,
          `• Expenses: ${money(pl.expenses.total)}`,
          `• Net Profit/Loss: ${money(pl.netProfit)}${pl.marginPct != null ? ` (${pl.marginPct.toFixed(1)}%)` : ''}`,
          `• Cash Collected: ${money(pl.cashCollected)} | Net Cash in Hand: ${money(pl.netCashInHand)}`,
          `• MoMo to Company: ${money(pl.momoCollected)}`,
          `• Outstanding Credit: ${money(creditAging.totalOutstanding)} (Overdue: ${money(creditAging.overdueAmount)})`,
          `• Warehouse Stock: ${fmtNum(stockSum.warehouseClosing)} bags | Produced: ${fmtNum(stockSum.production)} bags`,
          alerts.length ? `\n⚠️ Attention (${alerts.length}): ${alerts.map((a) => a.title).join('; ')}` : `\n✓ No discrepancies or pending alerts.`,
        ].join('\n');
        const mode = await shareOrCopyText('Vintage Cool Owner Brief', brief);
        showToast(mode === 'shared' ? 'Brief shared' : 'WhatsApp summary copied to clipboard');
      });
    }

    const csvBtn = el.querySelector('#ovExportCsv');
    if (csvBtn) {
      csvBtn.addEventListener('click', () => {
        const rows = [
          ['VINTAGE COOL — OWNER P&L & PERFORMANCE EXPORT'],
          ['Period', `${range.from} to ${qEnd}`, range.label],
          [],
          ['PROFIT & LOSS SUMMARY'],
          ['Metric', 'Amount (GHS)'],
          ['Net Sales Revenue', pl.revenue.toFixed(2)],
          ['Total Expenses', pl.expenses.total.toFixed(2)],
          ['Net Profit / Loss', pl.netProfit.toFixed(2)],
          ['Cash Collected (Sales + Debt)', pl.cashCollected.toFixed(2)],
          ['MoMo Collected (Sales + Debt)', pl.momoCollected.toFixed(2)],
          ['Net Cash in Hand', pl.netCashInHand.toFixed(2)],
          ['Outstanding Credit (Live)', creditAging.totalOutstanding.toFixed(2)],
          ['Bags Sold', pl.sales.bags],
          ['Bags Produced', stockSum.production],
          [],
          ['EXPENSES BY CATEGORY'],
          ['Category', 'Amount (GHS)', 'Share %'],
          ...pl.expenses.categories.map((c) => [c.category, c.amount.toFixed(2), `${c.sharePct.toFixed(1)}%`]),
          [],
          ['DRIVER PERFORMANCE'],
          ['Driver', 'Trips', 'Loaded', 'Sold', 'Revenue', 'Cash Expected', 'Cash Returned', 'Credit'],
          ...drivers.map((d) => [
            d.name,
            d.trips,
            d.bagsLoaded,
            d.bagsSold,
            d.revenue.toFixed(2),
            d.cashExpected.toFixed(2),
            d.cashReturned.toFixed(2),
            d.creditIssued.toFixed(2),
          ]),
        ];
        downloadCsv(`vintage-cool-owner-${range.from}_${qEnd}.csv`, rows);
        showToast('Exported period CSV');
      });
    }
  }

  return {
    html:
      headHtml +
      `<div class="section-heading">At a Glance</div>` +
      sectionA +
      topAlertStrip +
      `<div class="section-heading">Live Field Operations</div>` +
      fieldPulseHtml +
      `<div class="section-heading">Period Performance &amp; Analytics</div>` +
      periodFilterBarHtml +
      sectionB +
      sectionC +
      `<div class="section-heading">Pricing &amp; Product Mix</div>` +
      sectionD +
      `<div class="section-heading">Cash Flow, Expenses &amp; Credit Control</div>` +
      sectionE +
      `<div class="section-heading">Warehouse Stock &amp; Driver Performance</div>` +
      sectionF +
      sectionG +
      `<div class="section-heading">Actionable Alerts</div>` +
      sectionH,
    wire,
  };
}

function wireHeadOnly(el) {
  el.querySelectorAll('[data-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.periodKey = btn.dataset.period;
      notify();
    });
  });
  const ap = el.querySelector('#ovApplyCustom');
  if (ap) {
    ap.addEventListener('click', () => {
      const f = el.querySelector('#ovCustomFrom').value;
      const t = el.querySelector('#ovCustomTo').value;
      if (!f || !t) return;
      state.customFrom = f;
      state.customTo = t;
      state.ownerRangeData = null;
      notify();
    });
  }
  const rf = el.querySelector('#ovRefresh');
  if (rf) {
    rf.addEventListener('click', () => {
      state.ownerRangeData = null;
      showToast('Refreshing dashboard…');
      notify();
    });
  }
}
