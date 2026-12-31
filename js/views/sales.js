/* =========================================================================
   Vintage Cool Ops — Familiar Enam-Tested Sales Entry View
   * Preserves the fast tap-first workflow field staff already mastered.
   * Dynamically reads approved prices from Owner Settings (+ optional Custom).
   * Locked to logged-in employee identity; offline-safe write queue.
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { icon } from '../icons.js';
import { buildRejectedSaleSet, summarizeSales } from '../state/metrics.js';
import {
  currentEmployeeSlug,
  effectiveRole,
  loadOwnerAnalytics,
  logAudit,
  notify,
  recordSaleWithOfflineSupport,
  refreshCoreData,
  state,
} from '../state/store.js';
import {
  anyNegative,
  downloadCsv,
  escapeHtml,
  fmtDateLabel,
  fmtNum,
  fmtShortDate,
  fmtTime,
  getMonthRange,
  getWeekRange,
  getYtdRange,
  money,
  showToast,
  showUndoToast,
  slugify,
} from '../utils.js';

let selectedPrice = null;
let isCustomPrice = false;
let selectedPay = null;
let selectedProduct = 'sachet';
let selectedSellerFilter = 'all'; // 'all' | seller slug (Owner & Manager only)
let sellerSummarySort = 'revenue'; // 'revenue' | 'bags' | 'cash' | 'name'
let salesListSort = 'newest'; // 'newest' | 'amount' | 'bags' | 'seller'
let salesPeriod = 'day'; // 'day' | 'week' | 'month' | 'ytd' | 'custom' (Owner only)
let salesCustomFrom = '';
let salesCustomTo = '';

export function renderSalesModule() {
  const role = effectiveRole();
  const isOwner = role === 'owner';
  const isSupervisor = role !== 'employee';
  const mySlug = currentEmployeeSlug();
  const myName = state.user?.name || state.user?.username || 'Employee';
  const day = state.currentDate;
  const rejectedSet = buildRejectedSaleSet(state.credits);

  // Resolve Owner period window (anchored cleanly to selected operational day)
  const activePeriod = isOwner ? salesPeriod : 'day';
  const isMultiDay = activePeriod !== 'day';
  let pFrom = day;
  let pTo = day;
  let periodLabel = fmtDateLabel(day);

  if (activePeriod === 'week') {
    const wk = getWeekRange(day);
    pFrom = wk.from;
    pTo = day < wk.to ? day : wk.to;
    periodLabel = `Week (${fmtShortDate(pFrom)} – ${fmtShortDate(pTo)})`;
  } else if (activePeriod === 'month') {
    const mo = getMonthRange(day);
    pFrom = mo.from;
    pTo = day < mo.to ? day : mo.to;
    periodLabel = `${mo.label} (${fmtShortDate(pFrom)} – ${fmtShortDate(pTo)})`;
  } else if (activePeriod === 'ytd') {
    const ytd = getYtdRange(day);
    pFrom = ytd.from;
    pTo = ytd.to;
    periodLabel = `YTD ${day.slice(0, 4)} (Jan 1 – ${fmtShortDate(pTo)})`;
  } else if (activePeriod === 'custom') {
    const mo = getMonthRange(day);
    const rawF = salesCustomFrom || mo.from;
    const rawT = salesCustomTo || day;
    pFrom = rawF <= rawT ? rawF : rawT;
    pTo = rawF <= rawT ? rawT : rawF;
    periodLabel = `${fmtShortDate(pFrom)} – ${fmtShortDate(pTo)}`;
  }

  const ownerPeriodBar = isOwner
    ? `<div class="card" style="padding:14px 18px;margin-bottom:18px;border-color:color-mix(in srgb, var(--brand) 30%, var(--line))">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <div>
            <div style="font-size:13px;font-weight:800;color:var(--ink)">Sales Period · <span class="c-sold">${escapeHtml(periodLabel)}</span></div>
            <div class="small">${isMultiDay ? 'Viewing multi-day sales totals &amp; field seller rankings across this period' : 'Viewing single operational day — switch to Week, Month, YTD, or Custom Range anytime'}</div>
          </div>
          <div class="period-bar" style="margin-bottom:0">
            ${[
              ['day', 'Selected Day'],
              ['week', 'This Week'],
              ['month', 'This Month'],
              ['ytd', `YTD (${day.slice(0, 4)})`],
              ['custom', 'Custom Range'],
            ]
              .map(([k, lbl]) => `<button type="button" class="chip ${activePeriod === k ? 'active' : ''}" data-sales-period="${k}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        <div class="custom-range" style="display:${activePeriod === 'custom' ? 'flex' : 'none'};margin-top:12px;margin-bottom:0">
          <label style="margin:0">From</label>
          <input type="date" id="salesCustFrom" value="${escapeHtml(pFrom)}">
          <label style="margin:0">To</label>
          <input type="date" id="salesCustTo" value="${escapeHtml(pTo)}">
          <button type="button" class="btn btn-sm btn-primary" id="salesApplyCust">Apply</button>
        </div>
      </div>`
    : '';

  // Ensure multi-day sales are loaded cleanly for Owner when viewing Week / Month / YTD / Custom
  const cached = state.ownerRangeData;
  if (isMultiDay && (!cached || cached.from > pFrom || cached.to < pTo)) {
    if (!state.ownerLoading) {
      setTimeout(() => loadOwnerAnalytics(pFrom, pTo), 0);
    }
    return {
      html: `
        <div class="page-head">
          <div>
            <h2>Sales</h2>
            <div class="page-sub">${escapeHtml(periodLabel)}</div>
          </div>
        </div>
        ${ownerPeriodBar}
        <div class="card"><div class="empty-state">Loading sales records for ${escapeHtml(periodLabel)}…</div></div>
      `,
      wire: (el) => wirePeriodBar(el, day),
    };
  }

  const periodSalesPool = isMultiDay
    ? (cached?.sales || []).filter((s) => {
        const d = s.day || '';
        return d >= pFrom && d <= pTo;
      })
    : state.daySales;

  // Build per-seller summaries for Owner & Manager filtering & comparison
  const sellerMap = new Map();
  if (isSupervisor) {
    (state.roster || [])
      .filter((r) => r.active !== false && r.role !== 'production' && r.role !== 'owner')
      .forEach((r) => {
        const sl = slugify(r.name || r.id);
        if (!sellerMap.has(sl)) sellerMap.set(sl, { slug: sl, name: r.name, sales: [] });
      });
    periodSalesPool.forEach((s) => {
      const nm = (s.employeeName || 'Unassigned').trim();
      const sl = slugify(nm);
      if (!sellerMap.has(sl)) sellerMap.set(sl, { slug: sl, name: nm, sales: [] });
      sellerMap.get(sl).sales.push(s);
    });
  }

  const sellerSummaries = Array.from(sellerMap.values())
    .map((entry) => {
      const sum = summarizeSales(entry.sales, rejectedSet);
      return {
        slug: entry.slug,
        name: entry.name,
        entries: entry.sales.length,
        ...sum,
      };
    })
    .filter((x) => x.entries > 0 || x.slug === selectedSellerFilter);

  sellerSummaries.sort((a, b) => {
    if (sellerSummarySort === 'bags') return b.bags - a.bags || b.netSales - a.netSales;
    if (sellerSummarySort === 'cash') return b.cash - a.cash || b.netSales - a.netSales;
    if (sellerSummarySort === 'name') return a.name.localeCompare(b.name);
    return b.netSales - a.netSales || b.bags - a.bags;
  });

  const activeSellerObj =
    isSupervisor && selectedSellerFilter !== 'all'
      ? sellerMap.get(selectedSellerFilter) || sellerSummaries.find((x) => x.slug === selectedSellerFilter) || null
      : null;

  const baseSales =
    role === 'employee'
      ? state.daySales.filter((s) => slugify(s.employeeName || '') === mySlug)
      : selectedSellerFilter === 'all'
        ? periodSalesPool
        : periodSalesPool.filter((s) => slugify((s.employeeName || 'Unassigned').trim()) === selectedSellerFilter);

  const visibleSales = [...baseSales].sort((a, b) => {
    if (salesListSort === 'amount') return (Number(b.amount) || 0) - (Number(a.amount) || 0) || (b.ts || 0) - (a.ts || 0);
    if (salesListSort === 'bags') return (Number(b.bags) || 0) - (Number(a.bags) || 0) || (b.ts || 0) - (a.ts || 0);
    if (salesListSort === 'seller') {
      const cmp = String(a.employeeName || '').localeCompare(String(b.employeeName || ''));
      return cmp !== 0 ? cmp : (b.ts || 0) - (a.ts || 0);
    }
    return (b.ts || 0) - (a.ts || 0);
  });

  const totals = summarizeSales(visibleSales, rejectedSet);
  const prices = state.settings.prices || [7, 7.5, 8];
  const activeProducts = (state.settings.products || []).filter((p) => p.active !== false);
  const myActiveTrip =
    role === 'employee'
      ? state.allTrips.find((t) => t.date === day && t.status === 'active' && slugify(t.employeeName || t.employeeId || '') === mySlug)
      : null;

  const confirmBanner = state.lastSaleConfirm
    ? `<div class="banner good">
        <span>✅ Saved: <strong>${fmtNum(state.lastSaleConfirm.bags)} bags</strong> · ${money(state.lastSaleConfirm.amount)} (${state.lastSaleConfirm.paymentType})${state.lastSaleConfirm.queued ? ' · Queued offline' : ''}</span>
      </div>`
    : '';

  const noTripWarn =
    role === 'employee' && !myActiveTrip
      ? `<div class="banner warn"><span>⚠️ No active trip started yet. Start your trip in <strong>My Trip</strong> first so bags link to your load.</span></div>`
      : '';

  const productSelect =
    activeProducts.length > 1
      ? `<label for="saleProduct">Product</label>
         <select id="saleProduct">
           ${activeProducts.map((p) => `<option value="${escapeHtml(p.id)}" ${selectedProduct === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
         </select>`
      : '';

  const formCard =
    role === 'employee'
      ? `<div class="card">
          <div class="card-head">
            <h3>Log a Sale</h3>
            <span class="pill brand">${escapeHtml(myName)}${myActiveTrip ? ' · Active Trip' : ''}</span>
          </div>
          ${productSelect}
          <label for="saleBags">Bags sold</label>
          <input id="saleBags" type="number" min="1" inputmode="numeric" placeholder="e.g. 20">

          <label>Price per bag (from Company Settings)</label>
          <div class="tap-grid" id="salePriceBtns">
            ${prices
              .map(
                (p) =>
                  `<button type="button" class="tap-btn ${!isCustomPrice && selectedPrice === Number(p) ? 'sel' : ''}" data-price="${Number(p)}">GH₵ ${Number(p).toFixed(2).replace(/\.00$/, '.0')}</button>`
              )
              .join('')}
            <button type="button" class="tap-btn ${isCustomPrice ? 'sel' : ''}" data-price="custom">Custom</button>
          </div>
          <div id="customPriceWrap" style="display:${isCustomPrice ? 'block' : 'none'};margin-top:8px">
            <input id="saleCustomPrice" type="number" min="0.5" step="0.5" inputmode="decimal" placeholder="Enter approved bulk price (GH₵)" value="${isCustomPrice && selectedPrice ? selectedPrice : ''}">
          </div>

          <label>Payment method</label>
          <div class="tap-grid" id="salePayBtns">
            <button type="button" class="tap-btn ${selectedPay === 'cash' ? 'sel-dark' : ''}" data-pay="cash">💵 Cash</button>
            <button type="button" class="tap-btn ${selectedPay === 'momo' ? 'sel-dark' : ''}" data-pay="momo">📱 MoMo</button>
            <button type="button" class="tap-btn ${selectedPay === 'credit' ? 'sel-dark' : ''}" data-pay="credit">💳 Credit</button>
          </div>

          <label for="saleCustomer">Customer (required for Credit · recommended for Free / Damaged)</label>
          <input id="saleCustomer" type="text" list="saleCustList" placeholder="Type or pick customer name">
          <datalist id="saleCustList">
            ${state.customers.filter((c) => c.status !== 'rejected').map((c) => `<option value="${escapeHtml(c.name)}">`).join('')}
          </datalist>

          <div id="creditNoteWrap" style="display:${selectedPay === 'credit' ? 'block' : 'none'}">
            <label for="saleCreditNote">Credit note / repayment promise</label>
            <input id="saleCreditNote" type="text" placeholder="e.g. Shop pays Friday morning">
          </div>

          <div class="form-row">
            <div>
              <label for="saleFree">Free bags given (promo)</label>
              <input id="saleFree" type="number" min="0" inputmode="numeric" placeholder="0">
            </div>
            <div>
              <label for="saleDamaged">Damaged / replaced bags</label>
              <input id="saleDamaged" type="number" min="0" inputmode="numeric" placeholder="0">
            </div>
          </div>

          <div class="banner info mt-12" id="saleTotalBox" style="display:none">
            <span>Sale Total</span>
            <strong id="saleTotalVal" style="font-size:16px">GH₵ 0</strong>
          </div>

          <div class="btn-row">
            <button type="button" class="btn btn-cta btn-full" id="saleSubmitBtn">Log Sale</button>
          </div>
        </div>`
      : '';

  const cashAndMomo = totals.cash + totals.momo;
  const mixTot = totals.cash + totals.momo + totals.credit || 1;

  const avgPrice = totals.bags > 0 ? totals.netSales / totals.bags : (prices[1] || 7.5);
  const custNameById = new Map(state.customers.map((c) => [c.id, c.name]));
  const resolveCustName = (s) => (s.customerName || (s.customerId && custNameById.get(s.customerId)) || '').trim() || 'Walk-in Customer';
  const freeEntries = visibleSales.filter((s) => (Number(s.freeBags) || 0) > 0);
  const damagedEntries = visibleSales.filter((s) => (Number(s.damagedBags) || 0) > 0);

  const freeAndDamagedSection = `
    <div class="grid-2">
      <!-- Dedicated Sales Free Bags Given Container -->
      <div class="card card-free">
        <div class="card-head">
          <h3 class="c-free">${icon('gift', 18)} Free Bags Given (Sales Promo)</h3>
          <span class="mtag free">${fmtNum(totals.free)} bags · Est. ${money(totals.free * avgPrice)}</span>
        </div>
        <div class="list">
          ${
            freeEntries.length
              ? freeEntries
                  .slice(0, 100)
                  .map(
                    (s) => `<div class="list-row">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(resolveCustName(s))} <span style="color:var(--muted);font-weight:500;opacity:0.78">- ${escapeHtml(s.employeeName || 'Seller')}</span></div>
                        <div class="row-meta">On sale of ${fmtNum(s.bags)} bags @ ${money(s.pricePerBag)} · ${isMultiDay && s.day ? `${fmtShortDate(s.day)} ` : ''}${fmtTime(s.ts)}</div>
                      </div>
                      <span class="mtag free">+${fmtNum(s.freeBags)} free</span>
                    </div>`
                  )
                  .join('')
              : `<div class="empty-state">No free promotional bags given in this ${isMultiDay ? 'period' : 'day'}.</div>`
          }
        </div>
      </div>

      <!-- Dedicated Sales Damaged / Replaced Bags Container -->
      <div class="card card-damage">
        <div class="card-head">
          <h3 class="c-damage">${icon('alert', 18)} Damaged / Replaced Bags (Sales Routes)</h3>
          <span class="mtag damage">${fmtNum(totals.damaged)} bags · Est. ${money(totals.damaged * avgPrice)}</span>
        </div>
        <div class="list">
          ${
            damagedEntries.length
              ? damagedEntries
                  .slice(0, 100)
                  .map(
                    (s) => `<div class="list-row row-damage">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(resolveCustName(s))} <span style="color:var(--muted);font-weight:500;opacity:0.78">- ${escapeHtml(s.employeeName || 'Seller')}</span></div>
                        <div class="row-meta">Replaced / damaged on route (sale of ${fmtNum(s.bags)} bags) · ${isMultiDay && s.day ? `${fmtShortDate(s.day)} ` : ''}${fmtTime(s.ts)}</div>
                      </div>
                      <span class="mtag damage">${fmtNum(s.damagedBags)} replaced</span>
                    </div>`
                  )
                  .join('')
              : `<div class="empty-state">No damaged or replaced bags reported on sales routes in this ${isMultiDay ? 'period' : 'day'}.</div>`
          }
        </div>
      </div>
    </div>
  `;

  const sellerFilterBar =
    isSupervisor
      ? `<div class="card" style="padding:14px 18px;margin-bottom:18px;border-color:color-mix(in srgb, var(--brand) 28%, var(--line))">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px">
            <div style="font-size:13px;font-weight:800;color:var(--ink)">Filter by Field Seller</div>
            ${selectedSellerFilter !== 'all' ? '<button type="button" class="btn btn-sm" id="salesResetSeller">Show All Sellers</button>' : `<span class="small">${sellerSummaries.length} seller${sellerSummaries.length === 1 ? '' : 's'} with sales in this ${isMultiDay ? 'period' : 'day'}</span>`}
          </div>
          <div class="period-bar" style="margin-bottom:0">
            <button type="button" class="chip ${selectedSellerFilter === 'all' ? 'active' : ''}" data-sale-seller="all">All Sellers (${periodSalesPool.length})</button>
            ${sellerSummaries
              .map(
                (x) =>
                  `<button type="button" class="chip ${selectedSellerFilter === x.slug ? 'active' : ''}" data-sale-seller="${escapeHtml(x.slug)}">${escapeHtml(x.name)} · ${fmtNum(x.bags)}b</button>`
              )
              .join('')}
          </div>
        </div>`
      : '';

  const sellerBreakdownCard =
    isSupervisor && selectedSellerFilter === 'all' && sellerSummaries.length > 0
      ? `<div class="card">
          <div class="card-head">
            <h3>${icon('customers', 18)} Sales by Field Seller (${escapeHtml(periodLabel)})</h3>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="small" style="font-weight:600">Sort by:</span>
              <select id="salesSellerSort" style="width:auto;height:34px;font-size:12.5px;padding:4px 10px">
                <option value="revenue" ${sellerSummarySort === 'revenue' ? 'selected' : ''}>Highest Revenue</option>
                <option value="bags" ${sellerSummarySort === 'bags' ? 'selected' : ''}>Most Bags</option>
                <option value="cash" ${sellerSummarySort === 'cash' ? 'selected' : ''}>Most Cash</option>
                <option value="name" ${sellerSummarySort === 'name' ? 'selected' : ''}>Name (A–Z)</option>
              </select>
            </div>
          </div>
          <div class="table-wrap"><table class="data-table">
            <thead>
              <tr>
                <th>Field Seller</th>
                <th class="num">Sales</th>
                <th class="num">Bags</th>
                <th class="num">Cash</th>
                <th class="num">MoMo</th>
                <th class="num">Credit</th>
                <th class="num">Free / Dmg</th>
                <th class="num">Total Value</th>
                <th class="num"></th>
              </tr>
            </thead>
            <tbody>
              ${sellerSummaries
                .map(
                  (x) => `<tr style="cursor:pointer" data-sale-seller-row="${escapeHtml(x.slug)}">
                    <td><strong>${escapeHtml(x.name)}</strong></td>
                    <td class="num">${x.entries}</td>
                    <td class="num"><strong class="c-sold">${fmtNum(x.bags)}</strong></td>
                    <td class="num"><span class="c-cash">${money(x.cash)}</span></td>
                    <td class="num"><span class="c-momo">${money(x.momo)}</span></td>
                    <td class="num"><span class="c-credit">${money(x.credit)}</span></td>
                    <td class="num"><span class="c-free">${fmtNum(x.free)}</span> / <span class="c-damage">${fmtNum(x.damaged)}</span></td>
                    <td class="num"><strong>${money(x.netSales)}</strong></td>
                    <td class="num"><button type="button" class="btn btn-sm" data-sale-seller="${escapeHtml(x.slug)}">Inspect →</button></td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table></div>
        </div>`
      : '';

  const html = `
    <div class="page-head">
      <div>
        <h2>Sales</h2>
        <div class="page-sub">${
          role === 'employee'
            ? `Your sales · ${fmtDateLabel(day)}`
            : activeSellerObj
              ? `Filtered to ${escapeHtml(activeSellerObj.name)} · ${escapeHtml(periodLabel)}`
              : `All recorded sales · ${escapeHtml(periodLabel)}`
        }</div>
      </div>
      <div class="head-actions">
        ${isOwner && visibleSales.length ? `<button type="button" class="btn btn-sm" id="salesExportCsv">${icon('download', 14)} Export CSV</button>` : ''}
        <span class="pill">${visibleSales.length} entr${visibleSales.length === 1 ? 'y' : 'ies'}</span>
      </div>
    </div>

    ${confirmBanner}
    ${noTripWarn}
    ${ownerPeriodBar}
    ${sellerFilterBar}

    <!-- Redesigned 3-Card Sales Summary: Bags Sold | Sales Value (with Cash/MoMo/Credit inside) | Collected (Cash + MoMo) -->
    <div class="grid-3" style="margin-bottom:20px">
      <div class="kpi-card">
        <div class="kpi-label">${icon('sales', 14)} Bags Sold${activeSellerObj ? ` · ${escapeHtml(activeSellerObj.name)}` : ''}</div>
        <div class="kpi-value brand">${fmtNum(totals.bags)}</div>
        <div class="tag-row" style="margin-top:10px">
          <span class="mtag free">Free: ${fmtNum(totals.free)}</span>
          <span class="mtag damage">Damaged / Replaced: ${fmtNum(totals.damaged)}</span>
        </div>
      </div>

      <div class="kpi-card highlight">
        <div class="kpi-label">${icon('chart', 14)} Total Sales Value</div>
        <div class="kpi-value">${money(totals.netSales)}</div>
        <div class="mixbar" style="height:7px;margin:10px 0 8px">
          <span style="width:${((totals.cash / mixTot) * 100).toFixed(1)}%;background:var(--cash)"></span>
          <span style="width:${((totals.momo / mixTot) * 100).toFixed(1)}%;background:var(--momo)"></span>
          <span style="width:${((totals.credit / mixTot) * 100).toFixed(1)}%;background:var(--credit)"></span>
        </div>
        <div class="tag-row">
          <span class="mtag cash">Cash ${money(totals.cash)}</span>
          <span class="mtag momo">MoMo ${money(totals.momo)}</span>
          <span class="mtag credit">Credit ${money(totals.credit)}</span>
        </div>
      </div>

      <div class="kpi-card profit">
        <div class="kpi-label">${icon('money', 14)} Collected (<span class="c-cash">Cash</span> + <span class="c-momo">MoMo</span>)</div>
        <div class="kpi-value good">${money(cashAndMomo)}</div>
        <div class="kpi-sub">Money received in this ${isMultiDay ? 'period' : 'day'} (excludes unpaid Credit)</div>
      </div>
    </div>

    ${formCard}
    ${sellerBreakdownCard}

    ${freeAndDamagedSection}

    <div class="card">
      <div class="card-head">
        <h3>${isMultiDay ? 'Sales Records' : 'Recent Sales'}${activeSellerObj ? ` · ${escapeHtml(activeSellerObj.name)}` : ''} (${escapeHtml(periodLabel)})</h3>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <select id="salesListSort" style="width:auto;height:34px;font-size:12.5px;padding:4px 10px" aria-label="Sort sales list">
            <option value="newest" ${salesListSort === 'newest' ? 'selected' : ''}>Newest first</option>
            <option value="amount" ${salesListSort === 'amount' ? 'selected' : ''}>Highest amount</option>
            <option value="bags" ${salesListSort === 'bags' ? 'selected' : ''}>Most bags</option>
            ${isSupervisor ? `<option value="seller" ${salesListSort === 'seller' ? 'selected' : ''}>By field seller (A–Z)</option>` : ''}
          </select>
          <span class="pill">${visibleSales.length}</span>
        </div>
      </div>
      <div class="list">
        ${
          visibleSales.length
            ? visibleSales
                .slice(0, 200)
                .map((s) => {
                  const rejected = s.creditStatus === 'rejected' || rejectedSet.has(s.id);
                  const payLbl = s.paymentType === 'cash' ? 'Cash' : s.paymentType === 'momo' ? 'MoMo' : 'Credit';
                  const payCls = rejected ? 'damage' : s.paymentType === 'cash' ? 'cash' : s.paymentType === 'momo' ? 'momo' : 'credit';
                  return `<div class="list-row">
                    <div class="row-main">
                      <div class="row-title"><span class="c-sold">${fmtNum(s.bags)} bags</span> @ ${money(s.pricePerBag)} · <span class="c-${payCls === 'damage' ? 'damage' : payCls}">${money(s.amount)}</span> ${rejected ? '<span class="mtag damage">Credit Rejected</span>' : ''}</div>
                      <div class="row-meta">${role !== 'employee' && s.employeeName ? `<strong>${escapeHtml(s.employeeName)}</strong> · ` : ''}${s.customerName ? `${escapeHtml(s.customerName)} · ` : ''}${isMultiDay && s.day ? `${fmtShortDate(s.day)} · ` : ''}${fmtTime(s.ts)}</div>
                      ${
                        s.freeBags || s.damagedBags
                          ? `<div class="tag-row">
                              ${s.freeBags ? `<span class="mtag free">+${fmtNum(s.freeBags)} free</span>` : ''}
                              ${s.damagedBags ? `<span class="mtag damage">${fmtNum(s.damagedBags)} damaged / replaced</span>` : ''}
                            </div>`
                          : ''
                      }
                    </div>
                    <span class="mtag ${payCls}">${rejected ? 'Rejected' : payLbl}</span>
                  </div>`;
                })
                .join('')
            : `<div class="empty-state">No sales logged in this ${isMultiDay ? 'period' : 'day'}.</div>`
        }
      </div>
    </div>
  `;

  function wire(el) {
    wirePeriodBar(el, day);

    el.querySelector('#salesExportCsv')?.addEventListener('click', () => {
      const rows = [
        ['Date', 'Field Seller', 'Customer', 'Bags', 'Price', 'Amount (GHS)', 'Payment', 'Free Bags', 'Damaged Bags', 'Status'],
        ...visibleSales.map((s) => [
          s.day || day,
          s.employeeName || '',
          s.customerName || '',
          Number(s.bags) || 0,
          Number(s.pricePerBag) || 0,
          (Number(s.amount) || 0).toFixed(2),
          s.paymentType || '',
          Number(s.freeBags) || 0,
          Number(s.damagedBags) || 0,
          s.creditStatus || 'ok',
        ]),
      ];
      const sellerSuffix = activeSellerObj ? `-${slugify(activeSellerObj.name)}` : '';
      downloadCsv(`vintage-cool-sales-${pFrom}_${pTo}${sellerSuffix}.csv`, rows);
      showToast('Exported sales CSV');
    });
    el.querySelectorAll('[data-sale-seller]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedSellerFilter = b.dataset.saleSeller || 'all';
        notify();
      });
    });
    el.querySelectorAll('[data-sale-seller-row]').forEach((row) => {
      row.addEventListener('click', () => {
        selectedSellerFilter = row.dataset.saleSellerRow || 'all';
        notify();
      });
    });
    el.querySelector('#salesResetSeller')?.addEventListener('click', () => {
      selectedSellerFilter = 'all';
      notify();
    });
    el.querySelector('#salesSellerSort')?.addEventListener('change', (e) => {
      sellerSummarySort = e.target.value;
      notify();
    });
    el.querySelector('#salesListSort')?.addEventListener('change', (e) => {
      salesListSort = e.target.value;
      notify();
    });

    const bagsEl = el.querySelector('#saleBags');
    const customWrap = el.querySelector('#customPriceWrap');
    const customInput = el.querySelector('#saleCustomPrice');
    const noteWrap = el.querySelector('#creditNoteWrap');
    const totalBox = el.querySelector('#saleTotalBox');
    const totalVal = el.querySelector('#saleTotalVal');

    function updatePreview() {
      const bags = Number(bagsEl?.value) || 0;
      const price = isCustomPrice ? Number(customInput?.value) || 0 : selectedPrice || 0;
      if (bags > 0 && price > 0 && totalBox && totalVal) {
        totalBox.style.display = 'flex';
        totalVal.textContent = money(bags * price);
      } else if (totalBox) {
        totalBox.style.display = 'none';
      }
    }

    el.querySelector('#saleProduct')?.addEventListener('change', (e) => {
      selectedProduct = e.target.value;
    });

    el.querySelectorAll('#salePriceBtns button').forEach((b) => {
      b.addEventListener('click', () => {
        el.querySelectorAll('#salePriceBtns button').forEach((x) => x.classList.remove('sel'));
        b.classList.add('sel');
        if (b.dataset.price === 'custom') {
          isCustomPrice = true;
          selectedPrice = Number(customInput?.value) || null;
          if (customWrap) customWrap.style.display = 'block';
          customInput?.focus();
        } else {
          isCustomPrice = false;
          selectedPrice = Number(b.dataset.price);
          if (customWrap) customWrap.style.display = 'none';
        }
        updatePreview();
      });
    });

    el.querySelectorAll('#salePayBtns button').forEach((b) => {
      b.addEventListener('click', () => {
        el.querySelectorAll('#salePayBtns button').forEach((x) => x.classList.remove('sel-dark'));
        b.classList.add('sel-dark');
        selectedPay = b.dataset.pay;
        if (noteWrap) noteWrap.style.display = selectedPay === 'credit' ? 'block' : 'none';
      });
    });

    bagsEl?.addEventListener('input', updatePreview);
    customInput?.addEventListener('input', () => {
      selectedPrice = Number(customInput.value) || null;
      updatePreview();
    });
    updatePreview();

    el.querySelector('#saleSubmitBtn')?.addEventListener('click', async () => {
      const bags = Number(bagsEl?.value);
      const price = isCustomPrice ? Number(customInput?.value) : selectedPrice;
      const free = Number(el.querySelector('#saleFree')?.value) || 0;
      const damaged = Number(el.querySelector('#saleDamaged')?.value) || 0;
      const custName = (el.querySelector('#saleCustomer')?.value || '').trim();
      const creditNote = (el.querySelector('#saleCreditNote')?.value || '').trim();

      if (!bags || bags <= 0) {
        showToast('Enter number of bags sold');
        return;
      }
      if (!price || price <= 0) {
        showToast('Select or enter a price per bag');
        return;
      }
      if (!selectedPay) {
        showToast('Select payment method (Cash, MoMo, or Credit)');
        return;
      }
      if (anyNegative(free, damaged)) {
        showToast('Free and damaged bags cannot be negative');
        return;
      }

      const customer = custName
        ? state.customers.find((c) => (c.name || '').trim().toLowerCase() === custName.toLowerCase())
        : null;
      if (selectedPay === 'credit' && !customer) {
        showToast('Select an existing customer (or add them in Customers first) for credit sales');
        return;
      }

      const amount = Math.round(bags * price * 100) / 100;
      const payLabel = selectedPay === 'cash' ? 'Cash' : selectedPay === 'momo' ? 'MoMo' : 'Credit';
      if (
        !confirm(
          `Log this sale?\n\n${bags} bags × ${money(price)} = ${money(amount)}\nPayment: ${payLabel}${custName ? `\nCustomer: ${custName}` : ''}${free ? `\nFree bags: +${free}` : ''}${damaged ? `\nDamaged bags: ${damaged}` : ''}`
        )
      ) {
        return;
      }

      const saleObj = {
        day,
        product: selectedProduct || 'sachet',
        bags,
        pricePerBag: price,
        priceOverride: isCustomPrice,
        amount,
        paymentType: selectedPay,
        creditStatus: selectedPay === 'credit' ? 'pending' : null,
        customerId: customer?.id || null,
        customerName: customer?.name || custName || null,
        freeBags: free,
        damagedBags: damaged,
        employeeName: myName,
        tripId: myActiveTrip?.id || null,
        routeId: myActiveTrip?.routeId || null,
        area: myActiveTrip?.area || null,
        ts: Date.now(),
      };

      const creditObj =
        selectedPay === 'credit'
          ? {
              customerId: customer.id,
              employeeName: myName,
              tripId: myActiveTrip?.id || null,
              date: day,
              bags,
              pricePerBag: price,
              amount,
              status: 'pending',
              explanation: creditNote,
              ts: Date.now(),
            }
          : null;

      try {
        const wasCredit = saleObj.paymentType === 'credit';
        selectedPrice = null;
        isCustomPrice = false;
        selectedPay = null;
        if (bagsEl) bagsEl.value = '';
        const custEl = el.querySelector('#saleCustomer');
        if (custEl) custEl.value = '';
        const freeEl = el.querySelector('#saleFree');
        if (freeEl) freeEl.value = '';
        const dmgEl = el.querySelector('#saleDamaged');
        if (dmgEl) dmgEl.value = '';

        state.lastSaleConfirm = { bags, amount, paymentType: payLabel, queued: false };
        const res = await recordSaleWithOfflineSupport(saleObj, creditObj);
        if (res.queued) state.lastSaleConfirm.queued = true;

        const toastMsg = res.queued
          ? 'Saved offline — will sync automatically'
          : wasCredit
            ? 'Sale logged — credit waiting Manager review'
            : 'Sale saved';

        showUndoToast(
          toastMsg,
          async () => {
            try {
              await state.db.remove(TABLES.daySales, res.sale.id, `day=eq.${encodeURIComponent(day)}`);
              if (res.credit) await state.db.remove(TABLES.creditTransactions, res.credit.id);
              await logAudit('undo_sale', 'day_sales', res.sale.id, { amount });
              showToast('Sale undone');
              await refreshCoreData({ silent: true });
            } catch (err) {
              showToast(describeDbError(err));
            }
          },
          PERMS.canUndo(role) && !res.queued
        );
      } catch (err) {
        showToast(describeDbError(err));
      }
    });
  }

  return { html, wire };
}

function wirePeriodBar(el, day) {
  el.querySelectorAll('[data-sales-period]').forEach((b) => {
    b.addEventListener('click', () => {
      salesPeriod = b.dataset.salesPeriod || 'day';
      if (salesPeriod === 'custom' && !salesCustomFrom) {
        const mo = getMonthRange(day);
        salesCustomFrom = mo.from;
        salesCustomTo = day;
      }
      notify();
    });
  });

  el.querySelector('#salesApplyCust')?.addEventListener('click', () => {
    const f = el.querySelector('#salesCustFrom')?.value;
    const t = el.querySelector('#salesCustTo')?.value;
    if (!f || !t) return showToast('Select both start and end dates');
    salesCustomFrom = f;
    salesCustomTo = t;
    state.ownerRangeData = null;
    notify();
  });
}
