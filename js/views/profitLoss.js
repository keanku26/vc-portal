/* =========================================================================
   Vintage Cool Ops — Dedicated Profit & Loss (P&L) Statement (Owner Only)
   * Structured executive Income Statement:
       1. Net Sales Revenue (Gross Sales − Rejected Credit)
       2. Less: Production Expenses (COGS) -> Gross Profit & Margin %
       3. Less: Sales & Distribution Expenses -> Net Operating Profit / Loss
       4. Per-Bag Unit Economics (Selling Price vs Prod Cost vs Sales Cost)
       5. Non-Cash Shrinkage & Damaged/Free Water Loss Memo (zero double-count!)
       6. Monthly P&L Breakdown Table + CSV & WhatsApp Export
   ========================================================================= */

import { icon } from '../icons.js';
import {
  buildChartBuckets,
  buildRejectedSaleSet,
  computeComparison,
  computeLossSummary,
  computePL,
} from '../state/metrics.js';
import { effectiveRole, loadOwnerAnalytics, notify, setTab, state } from '../state/store.js';
import {
  downloadCsv,
  escapeHtml,
  fmtDateLabel,
  fmtNum,
  getMonthRange,
  getPeriodRange,
  getPreviousPeriodRange,
  getWeekRange,
  money,
  shareOrCopyText,
  showToast,
  todayStr,
} from '../utils.js';

let plPeriod = 'month'; // 'today' | 'week' | 'month' | 'oct' | 'ytd' | 'custom'
let plFrom = '';
let plTo = '';

function filterByDay(rows, col, from, to) {
  return (rows || []).filter((r) => {
    const d = r[col] || '';
    return d >= from && d <= to;
  });
}

function filterPayments(rows, from, to) {
  const f = new Date(`${from}T00:00:00`).getTime();
  const t = new Date(`${to}T23:59:59.999`).getTime();
  return (rows || []).filter((p) => (p.ts || 0) >= f && (p.ts || 0) <= t);
}

export function renderProfitLossView() {
  if (effectiveRole() !== 'owner') {
    return { html: '<div class="card"><div class="empty-state">Profit &amp; Loss is restricted to the Owner.</div></div>', wire: () => {} };
  }

  const today = todayStr();
  const range = getPeriodRange(plPeriod, plFrom, plTo, today);
  const prevRange = getPreviousPeriodRange(plPeriod, range);
  const qEnd = range.queryTo || range.to;

  const ytdStart = `${today.slice(0, 4)}-01-01`;
  const minFrom = [ytdStart, range.from, prevRange.from, getPreviousPeriodRange('month', getMonthRange(today)).from, getPreviousPeriodRange('week', getWeekRange(today)).from]
    .filter(Boolean)
    .sort()[0];
  const maxTo = [today, qEnd].sort().pop();

  const chips = [
    ['today', 'Today'],
    ['week', 'This Week'],
    ['month', 'This Month'],
    ['oct', 'Since Oct'],
    ['ytd', 'This Year (YTD)'],
    ['custom', 'Custom'],
  ]
    .map(([k, lbl]) => `<button type="button" class="chip ${plPeriod === k ? 'active' : ''}" data-pl-period="${k}">${lbl}</button>`)
    .join('');

  const headHtml = `
    <div class="page-head">
      <div>
        <h2>Profit &amp; Loss Statement</h2>
        <div class="page-sub">${escapeHtml(state.settings.companyName)} · ${escapeHtml(range.label)} (${range.from} to ${qEnd})</div>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm btn-primary" id="plGoExp">${icon('plus', 14)} Log Expense</button>
        <button type="button" class="btn btn-sm" id="plShareBtn">${icon('share', 14)} Share P&amp;L</button>
        <button type="button" class="btn btn-sm" id="plCsvBtn">${icon('download', 14)} Export CSV</button>
      </div>
    </div>
    <div class="period-bar">${chips}</div>
    <div class="custom-range" style="display:${plPeriod === 'custom' ? 'flex' : 'none'}">
      <label style="margin:0">From</label>
      <input type="date" id="plCustomFrom" value="${escapeHtml(plFrom || range.from)}">
      <label style="margin:0">To</label>
      <input type="date" id="plCustomTo" value="${escapeHtml(plTo || qEnd)}">
      <button type="button" class="btn btn-sm btn-primary" id="plApplyCustom">Apply</button>
    </div>
  `;

  const cached = state.ownerRangeData;
  if (!cached || cached.from > minFrom || cached.to < maxTo) {
    if (!state.ownerLoading) setTimeout(() => loadOwnerAnalytics(minFrom, maxTo), 0);
    return {
      html: `${headHtml}<div class="card"><div class="empty-state">Loading Profit &amp; Loss statement…</div></div>`,
      wire: wireHead,
    };
  }

  const rejSet = buildRejectedSaleSet(state.credits);
  const pSales = filterByDay(cached.sales, 'day', range.from, qEnd);
  const pExp = filterByDay(cached.expenses, 'date', range.from, qEnd);
  const pPay = filterPayments(cached.payments, range.from, qEnd);
  const pStock = filterByDay(cached.stockTx, 'date', range.from, qEnd);

  const prevSales = filterByDay(cached.sales, 'day', prevRange.from, prevRange.to);
  const prevExp = filterByDay(cached.expenses, 'date', prevRange.from, prevRange.to);

  const pl = computePL(pSales, pExp, pPay, rejSet);
  const prevPl = computePL(prevSales, prevExp, [], rejSet);
  const losses = computeLossSummary(pSales, pStock, pExp, rejSet);

  const grossProfit = pl.revenue - pl.expenses.productionTotal;
  const grossMargin = pl.revenue > 0 ? (grossProfit / pl.revenue) * 100 : null;
  const cmpProfit = computeComparison(pl.netProfit, prevPl.netProfit, prevRange.label);

  // Per-bag economics
  const bagsSold = pl.sales.bags;
  const revPerBag = bagsSold > 0 ? pl.revenue / bagsSold : 0;
  const prodCostPerBag = bagsSold > 0 ? pl.expenses.productionTotal / bagsSold : 0;
  const salesCostPerBag = bagsSold > 0 ? pl.expenses.salesTotal / bagsSold : 0;
  const netProfitPerBag = bagsSold > 0 ? pl.netProfit / bagsSold : 0;

  // Monthly breakdown table for YTD / Since Oct
  const showMonthlyTable = plPeriod === 'ytd' || plPeriod === 'oct';
  const monthlyRows = showMonthlyTable ? buildChartBuckets('ytd', range, pSales, pExp, rejSet) : [];

  const html = `
    ${headHtml}

    <div class="grid-4" style="margin-bottom:20px">
      <div class="kpi-card">
        <div class="kpi-label">${icon('sales', 14)} Net Revenue</div>
        <div class="kpi-value brand">${money(pl.revenue)}</div>
        <div class="kpi-sub">${fmtNum(bagsSold)} bags sold</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('factory', 14)} Production Costs</div>
        <div class="kpi-value">${money(pl.expenses.productionTotal)}</div>
        <div class="kpi-sub">Gross Profit: <strong>${money(grossProfit)}</strong>${grossMargin != null ? ` (${grossMargin.toFixed(1)}%)` : ''}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('truck', 14)} Sales &amp; Truck Costs</div>
        <div class="kpi-value warn">${money(pl.expenses.salesTotal)}</div>
        <div class="kpi-sub">Fuel, repairs &amp; distribution</div>
      </div>
      <div class="kpi-card ${pl.netProfit >= 0 ? 'profit' : 'loss'}">
        <div class="kpi-label">${icon('chart', 14)} Net Operating Profit</div>
        <div class="kpi-value ${pl.netProfit >= 0 ? 'good' : 'bad'}">${money(pl.netProfit)}</div>
        <div class="kpi-sub">${pl.marginPct != null ? `${pl.marginPct.toFixed(1)}% net margin` : '—'} · ${escapeHtml(cmpProfit.text)}</div>
      </div>
    </div>

    <div class="grid-2-wide">
      <!-- Structured Income Statement -->
      <div class="card">
        <div class="card-head">
          <h3>${icon('chart', 18)} Income Statement (${escapeHtml(range.label)})</h3>
          <span class="pill ${pl.netProfit >= 0 ? 'good' : 'bad'}">${pl.netProfit >= 0 ? 'Profitable' : 'Loss'}</span>
        </div>

        <h4 style="margin-top:4px;color:var(--brand-dark)">1. Revenue</h4>
        <div class="money-line"><span>Cash Sales</span><strong>${money(pl.sales.cash)}</strong></div>
        <div class="money-line"><span>MoMo Sales</span><strong>${money(pl.sales.momo)}</strong></div>
        <div class="money-line"><span>Credit Sales</span><strong>${money(pl.sales.credit)}</strong></div>
        ${pl.sales.rejectedCredit > 0 ? `<div class="money-line"><span>Less: Rejected Credit Sales</span><strong style="color:var(--bad)">−${money(pl.sales.rejectedCredit)}</strong></div>` : ''}
        <div class="money-line total"><span>Net Sales Revenue</span><strong>${money(pl.revenue)}</strong></div>

        <h4 style="color:var(--good)">2. Production Expenses (Direct Factory Costs)</h4>
        ${
          pl.expenses.productionCategories.length
            ? pl.expenses.productionCategories
                .map((c) => `<div class="money-line"><span>${escapeHtml(c.category)}</span><strong>−${money(c.amount)}</strong></div>`)
                .join('')
            : '<div class="money-line"><span>No production expenses recorded</span><strong>GH₵ 0</strong></div>'
        }
        <div class="money-line total"><span>Gross Profit (Revenue − Production)</span><strong style="color:${grossProfit >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(grossProfit)}${grossMargin != null ? ` (${grossMargin.toFixed(1)}%)` : ''}</strong></div>

        <h4 style="color:var(--warn)">3. Sales &amp; Distribution Expenses</h4>
        ${
          pl.expenses.salesCategories.length
            ? pl.expenses.salesCategories
                .map((c) => `<div class="money-line"><span>${escapeHtml(c.category)}</span><strong>−${money(c.amount)}</strong></div>`)
                .join('')
            : '<div class="money-line"><span>No sales expenses recorded</span><strong>GH₵ 0</strong></div>'
        }
        <div class="money-line total">
          <span>NET OPERATING PROFIT / LOSS</span>
          <strong style="font-size:17px;color:${pl.netProfit >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(pl.netProfit)}</strong>
        </div>
      </div>

      <!-- Right Column: Per-Bag Economics + Damaged & Free Water Losses -->
      <div>
        <div class="card">
          <div class="card-head">
            <h3>${icon('droplet', 17)} Per-Bag Unit Economics</h3>
            <span class="pill">${fmtNum(bagsSold)} bags sold</span>
          </div>
          <div class="money-line"><span>Avg Selling Price / bag</span><strong>${money(revPerBag)}</strong></div>
          <div class="money-line"><span>Less: Production Cost / bag sold</span><strong>−${money(prodCostPerBag)}</strong></div>
          <div class="money-line"><span>Less: Sales &amp; Truck Cost / bag sold</span><strong>−${money(salesCostPerBag)}</strong></div>
          <div class="money-line total">
            <span>Net Profit / bag</span>
            <strong style="color:${netProfitPerBag >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(netProfitPerBag)}</strong>
          </div>
        </div>

        <!-- Distinct Damaged & Free Water Loss Accounting Card -->
        <div class="card card-damage">
          <div class="card-head">
            <h3 style="color:var(--bad)">${icon('alert', 18)} Damaged &amp; Free Water Losses</h3>
            <span class="pill ${losses.damageRatePct > 2 ? 'bad' : 'warn'}">${losses.damageRatePct.toFixed(1)}% damage rate</span>
          </div>
          <div class="money-line"><span>Depot Damaged Bags (Factory)</span><strong style="color:var(--bad)">${fmtNum(losses.depotDamagedBags)} bags · ${money(losses.depotDamageRetailVal)}</strong></div>
          <div class="money-line"><span>Route Damaged Bags (Trucks)</span><strong style="color:var(--bad)">${fmtNum(losses.routeDamagedBags)} bags · ${money(losses.routeDamageRetailVal)}</strong></div>
          <div class="money-line total">
            <span>Total Damaged Water Loss (Lost Sales Value)</span>
            <strong style="color:var(--bad)">${fmtNum(losses.totalDamagedBags)} bags · ${money(losses.totalDamageRetailVal)}</strong>
          </div>
          ${losses.totalDamageCostVal != null ? `<div class="money-line"><span>Est. Direct Production Cost Wasted</span><strong>${money(losses.totalDamageCostVal)}</strong></div>` : ''}
          <div class="divider"></div>
          <div class="money-line"><span>Free / Promo Bags Given (Marketing)</span><strong style="color:var(--free-accent)">${fmtNum(losses.freeBags)} bags · ${money(losses.freePromoRetailVal)}</strong></div>
          <div class="card-note">
            <strong>Accounting note:</strong> Damaged &amp; free bags are tracked here as non-cash shrinkage losses (valued at avg selling price ${money(losses.avgSellingPrice)}/bag) rather than subtracted again from Cash Profit—because the water, electricity, and sachet rolls used to make them are already counted in Production Expenses above (zero double-counting).
          </div>
        </div>
      </div>
    </div>

    ${
      showMonthlyTable
        ? `<div class="card">
            <div class="card-head"><h3>Monthly Profit &amp; Loss Breakdown</h3><span class="pill">${escapeHtml(range.label)}</span></div>
            <div class="table-wrap"><table class="data-table">
              <thead><tr><th>Month</th><th class="num">Bags Sold</th><th class="num">Revenue</th><th class="num">Expenses</th><th class="num">Net Profit / Loss</th></tr></thead>
              <tbody>
                ${monthlyRows
                  .map(
                    (m) => `<tr>
                    <td><strong>${escapeHtml(m.label)}</strong></td>
                    <td class="num">${fmtNum(m.bags)}</td>
                    <td class="num">${money(m.rev)}</td>
                    <td class="num">${money(m.exp)}</td>
                    <td class="num" style="color:${m.profit >= 0 ? 'var(--good)' : 'var(--bad)'}">${money(m.profit)}</td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table></div>
          </div>`
        : ''
    }
  `;

  function wire(el) {
    wireHead(el);
    el.querySelector('#plGoExp')?.addEventListener('click', () => setTab('expenses'));

    el.querySelector('#plShareBtn')?.addEventListener('click', async () => {
      const txt = [
        `*${state.settings.companyName} — Profit & Loss*`,
        `Period: ${range.label} (${range.from} to ${qEnd})`,
        ``,
        `• Net Revenue: ${money(pl.revenue)} (${fmtNum(bagsSold)} bags)`,
        `• Production Costs: ${money(pl.expenses.productionTotal)} (Gross Profit: ${money(grossProfit)})`,
        `• Sales & Truck Costs: ${money(pl.expenses.salesTotal)}`,
        `• Net Operating Profit: ${money(pl.netProfit)}${pl.marginPct != null ? ` (${pl.marginPct.toFixed(1)}%)` : ''}`,
        `• Net Profit / Bag: ${money(netProfitPerBag)}`,
        ``,
        `Shrinkage Memo:`,
        `• Damaged Bags: ${fmtNum(losses.totalDamagedBags)} (${money(losses.totalDamageRetailVal)} lost sales value)`,
        `• Free / Promo Bags: ${fmtNum(losses.freeBags)} (${money(losses.freePromoRetailVal)})`,
      ].join('\n');
      const mode = await shareOrCopyText('Vintage Cool Profit & Loss', txt);
      showToast(mode === 'shared' ? 'P&L shared' : 'P&L summary copied for WhatsApp');
    });

    el.querySelector('#plCsvBtn')?.addEventListener('click', () => {
      const rows = [
        ['VINTAGE COOL — PROFIT & LOSS STATEMENT'],
        ['Period', `${range.from} to ${qEnd}`, range.label],
        [],
        ['REVENUE'],
        ['Cash Sales', pl.sales.cash.toFixed(2)],
        ['MoMo Sales', pl.sales.momo.toFixed(2)],
        ['Credit Sales', pl.sales.credit.toFixed(2)],
        ['Rejected Credit', (-pl.sales.rejectedCredit).toFixed(2)],
        ['Net Sales Revenue', pl.revenue.toFixed(2)],
        [],
        ['PRODUCTION EXPENSES'],
        ...pl.expenses.productionCategories.map((c) => [c.category, c.amount.toFixed(2)]),
        ['Total Production Expenses', pl.expenses.productionTotal.toFixed(2)],
        ['Gross Profit', grossProfit.toFixed(2)],
        [],
        ['SALES & DISTRIBUTION EXPENSES'],
        ...pl.expenses.salesCategories.map((c) => [c.category, c.amount.toFixed(2)]),
        ['Total Sales Expenses', pl.expenses.salesTotal.toFixed(2)],
        [],
        ['NET OPERATING PROFIT / LOSS', pl.netProfit.toFixed(2)],
        [],
        ['SHRINKAGE & LOSS MEMO (NON-CASH)'],
        ['Depot Damaged Bags', losses.depotDamagedBags, losses.depotDamageRetailVal.toFixed(2)],
        ['Route Damaged Bags', losses.routeDamagedBags, losses.routeDamageRetailVal.toFixed(2)],
        ['Free / Promo Bags', losses.freeBags, losses.freePromoRetailVal.toFixed(2)],
      ];
      downloadCsv(`vintage-cool-pnl-${range.from}_${qEnd}.csv`, rows);
      showToast('Exported Profit & Loss CSV');
    });
  }

  return { html, wire };
}

function wireHead(el) {
  el.querySelectorAll('[data-pl-period]').forEach((b) => {
    b.addEventListener('click', () => {
      plPeriod = b.dataset.plPeriod;
      notify();
    });
  });
  el.querySelector('#plApplyCustom')?.addEventListener('click', () => {
    const f = el.querySelector('#plCustomFrom')?.value;
    const t = el.querySelector('#plCustomTo')?.value;
    if (f && t) {
      plFrom = f;
      plTo = t;
      state.ownerRangeData = null;
      notify();
    }
  });
}
