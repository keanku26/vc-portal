/* =========================================================================
   Vintage Cool Ops — Segmented Business Expenses (Production vs. Sales)
   * Segments:
       - Production: Water, Electricity, Sachet Rolls & Packaging, Salaries,
                     Maintenance, Miscellaneous
       - Sales:      Fuel, Maintenance, Repairs, Miscellaneous
   * Owner sees Daily, Weekly, Monthly, and YTD expense totals + segment breakdown.
   * Managers log today's expenses without seeing historical multi-period totals.
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { icon } from '../icons.js';
import {
  cleanExpenseCategory,
  getExpenseSegments,
  resolveExpenseDepartment,
  summarizeExpenses,
} from '../state/metrics.js';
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
  escapeHtml,
  fmtDateLabel,
  fmtShortDate,
  fmtTime,
  getMonthRange,
  getWeekRange,
  getYtdRange,
  money,
  showToast,
  todayStr,
} from '../utils.js';

let selectedDept = 'production'; // 'production' | 'sales'
let selectedExpCat = null;
let customMiscName = '';
let selectedExpMethod = 'cash';
let expPeriod = 'today'; // 'today' | 'week' | 'month' | 'ytd'
let expDeptFilter = 'all'; // 'all' | 'production' | 'sales'

function isMiscCategory(cat) {
  return /^(misc|miscellaneous|other)$/i.test(String(cat || '').trim());
}

function filterExpRange(rows, from, to) {
  return (rows || []).filter((e) => {
    const d = e.date || '';
    return d >= from && d <= to;
  });
}

export function renderExpensesModule() {
  const role = effectiveRole();
  if (!PERMS.canLogExpense(role)) {
    return { html: '<div class="card"><div class="empty-state">Expenses are restricted to the Owner and Manager.</div></div>', wire: () => {} };
  }

  const isOwner = role === 'owner';
  const today = todayStr();
  const day = state.currentDate;
  const wk = getWeekRange(today);
  const mo = getMonthRange(today);
  const ytd = getYtdRange(today);

  // Load YTD expenses for Owner so Daily / Weekly / Monthly / YTD cards are instant & accurate
  if (isOwner && (!state.ownerRangeData || state.ownerRangeData.from > ytd.from || state.ownerRangeData.to < today)) {
    if (!state.ownerLoading) setTimeout(() => loadOwnerAnalytics(ytd.from, today), 0);
  }

  const allYtdExpenses = isOwner && state.ownerRangeData ? state.ownerRangeData.expenses || [] : state.dayExpenses;
  const dayPool = isOwner && state.ownerRangeData ? filterExpRange(allYtdExpenses, day, day) : state.dayExpenses;
  const weekPool = filterExpRange(allYtdExpenses, wk.from, today);
  const monthPool = filterExpRange(allYtdExpenses, mo.from, today);
  const ytdPool = filterExpRange(allYtdExpenses, ytd.from, today);

  const sDay = summarizeExpenses(dayPool);
  const sWeek = summarizeExpenses(weekPool);
  const sMonth = summarizeExpenses(monthPool);
  const sYtd = summarizeExpenses(ytdPool);

  // Active ledger list based on period + department filter
  const activePeriod = isOwner ? expPeriod : 'today';
  const periodList =
    activePeriod === 'week'
      ? weekPool
      : activePeriod === 'month'
        ? monthPool
        : activePeriod === 'ytd'
          ? ytdPool
          : dayPool;

  const visibleLedger = periodList
    .filter((e) => expDeptFilter === 'all' || resolveExpenseDepartment(e) === expDeptFilter)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const activeSum = summarizeExpenses(periodList);
  const segs = getExpenseSegments(state.settings);
  const segmentCats = segs[selectedDept] || segs.sales;

  const topKpis = isOwner
    ? `<div class="grid-4" style="margin-bottom:20px">
        <div class="kpi-card">
          <div class="kpi-label">${icon('expense', 14)} Selected Day</div>
          <div class="kpi-value" style="color:var(--expense)">${money(sDay.total)}</div>
          <div class="kpi-sub">Prod ${money(sDay.productionTotal)} · Sales ${money(sDay.salesTotal)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Weekly Expenses</div>
          <div class="kpi-value">${money(sWeek.total)}</div>
          <div class="kpi-sub">Prod ${money(sWeek.productionTotal)} · Sales ${money(sWeek.salesTotal)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Monthly Expenses</div>
          <div class="kpi-value">${money(sMonth.total)}</div>
          <div class="kpi-sub">Prod ${money(sMonth.productionTotal)} · Sales ${money(sMonth.salesTotal)}</div>
        </div>
        <div class="kpi-card highlight">
          <div class="kpi-label">YTD Expenses</div>
          <div class="kpi-value brand">${money(sYtd.total)}</div>
          <div class="kpi-sub">Jan 1 – ${fmtShortDate(today)} · Prod ${money(sYtd.productionTotal)} · Sales ${money(sYtd.salesTotal)}</div>
        </div>
      </div>`
    : `<div class="grid-3" style="margin-bottom:20px">
        <div class="kpi-card">
          <div class="kpi-label">${icon('expense', 14)} Total Today</div>
          <div class="kpi-value" style="color:var(--expense)">${money(sDay.total)}</div>
          <div class="kpi-sub">${sDay.count} entr${sDay.count === 1 ? 'y' : 'ies'}</div>
        </div>
        <div class="kpi-card profit">
          <div class="kpi-label">${icon('factory', 14)} Production Costs</div>
          <div class="kpi-value good">${money(sDay.productionTotal)}</div>
          <div class="kpi-sub">Water, power, rolls, salaries…</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${icon('truck', 14)} Sales &amp; Truck Costs</div>
          <div class="kpi-value warn">${money(sDay.salesTotal)}</div>
          <div class="kpi-sub">Fuel, maintenance, repairs…</div>
        </div>
      </div>`;

  const segmentBreakdownCard = isOwner
    ? `<div class="grid-2">
        <div class="card card-production">
          <div class="card-head">
            <h3>${icon('factory', 17)} Production Expenses (${activePeriod.toUpperCase()})</h3>
            <span class="pill good">${money(activeSum.productionTotal)}</span>
          </div>
          ${
            activeSum.productionCategories.length
              ? activeSum.productionCategories
                  .map((c) => `<div class="money-line"><span>${escapeHtml(c.category)}</span><strong>${money(c.amount)} (${c.sharePct.toFixed(0)}%)</strong></div>`)
                  .join('')
              : '<div class="empty-state">No production expenses in this period.</div>'
          }
        </div>
        <div class="card">
          <div class="card-head">
            <h3>${icon('truck', 17)} Sales &amp; Distribution Expenses (${activePeriod.toUpperCase()})</h3>
            <span class="pill warn">${money(activeSum.salesTotal)}</span>
          </div>
          ${
            activeSum.salesCategories.length
              ? activeSum.salesCategories
                  .map((c) => `<div class="money-line"><span>${escapeHtml(c.category)}</span><strong>${money(c.amount)} (${c.sharePct.toFixed(0)}%)</strong></div>`)
                  .join('')
              : '<div class="empty-state">No sales expenses in this period.</div>'
          }
        </div>
      </div>`
    : '';

  const html = `
    <div class="page-head">
      <div>
        <h2>Expenses</h2>
        <div class="page-sub">${fmtDateLabel(day)} · Segmented cleanly into Production vs. Sales expenses</div>
      </div>
      ${isOwner ? `<button type="button" class="btn btn-sm btn-primary" id="expGoPL">${icon('chart', 14)} View Profit &amp; Loss →</button>` : ''}
    </div>

    ${topKpis}

    ${
      isOwner
        ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:16px">
            <div class="period-bar" style="margin-bottom:0">
              ${[
                ['today', 'Selected Day'],
                ['week', 'Weekly'],
                ['month', 'Monthly'],
                ['ytd', 'YTD'],
              ]
                .map(([k, lbl]) => `<button type="button" class="chip ${expPeriod === k ? 'active' : ''}" data-exp-period="${k}">${lbl}</button>`)
                .join('')}
            </div>
            <div class="period-bar" style="margin-bottom:0">
              ${[
                ['all', 'All Segments'],
                ['production', 'Production'],
                ['sales', 'Sales'],
              ]
                .map(([k, lbl]) => `<button type="button" class="chip ${expDeptFilter === k ? 'active' : ''}" data-exp-dept-filter="${k}">${lbl}</button>`)
                .join('')}
            </div>
          </div>`
        : ''
    }

    ${segmentBreakdownCard}

    <div class="grid-2">
      <!-- Segmented Tap-First Expense Entry -->
      <div class="card">
        <div class="card-head">
          <h3>${icon('plus', 18)} Log Business Expense</h3>
          <span class="pill brand">Owner &amp; Manager</span>
        </div>

        <label>1. Department segment</label>
        <div class="tap-grid" id="expDeptBtns">
          <button type="button" class="tap-btn ${selectedDept === 'production' ? 'sel' : ''}" data-exp-dept="production">${icon('factory', 15)} Production</button>
          <button type="button" class="tap-btn ${selectedDept === 'sales' ? 'sel' : ''}" data-exp-dept="sales">${icon('truck', 15)} Sales</button>
        </div>

        <label>2. ${selectedDept === 'production' ? 'Production' : 'Sales'} category</label>
        <div class="cat-grid" id="expCatBtns">
          ${segmentCats
            .map(
              (cat) =>
                `<button type="button" class="tap-btn ${selectedExpCat === cat ? 'sel' : ''}" data-exp-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`
            )
            .join('')}
        </div>

        <div id="expMiscWrap" style="display:${isMiscCategory(selectedExpCat) ? 'block' : 'none'};margin-top:10px">
          <label for="expMiscName">Specify expense name</label>
          <input id="expMiscName" type="text" value="${escapeHtml(customMiscName)}" placeholder="${selectedDept === 'production' ? 'e.g. Generator oil, Borehole chemical, Cleaning supplies' : 'e.g. Toll fees, Truck wash, Parking'}">
        </div>

        <div class="form-row">
          <div>
            <label for="expAmount">3. Amount (GH₵)</label>
            <input id="expAmount" type="number" min="0.5" step="0.5" inputmode="decimal" placeholder="e.g. 350">
          </div>
          <div>
            <label for="expDate">Date</label>
            <input id="expDate" type="date" value="${escapeHtml(day)}">
          </div>
        </div>

        <label>4. Paid from</label>
        <div class="tap-grid" id="expMethodBtns">
          <button type="button" class="tap-btn ${selectedExpMethod === 'cash' ? 'sel-dark' : ''}" data-exp-pay="cash">Cash</button>
          <button type="button" class="tap-btn ${selectedExpMethod === 'momo' ? 'sel-dark' : ''}" data-exp-pay="momo">MoMo</button>
          <button type="button" class="tap-btn ${selectedExpMethod === 'bank' ? 'sel-dark' : ''}" data-exp-pay="bank">Bank</button>
        </div>

        <label for="expNote">Note / receipt detail</label>
        <input id="expNote" type="text" placeholder="${selectedDept === 'production' ? 'e.g. ECG factory prepaid credit' : 'e.g. Diesel refill for Truck 1 & 2'}">

        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-full" id="expSaveBtn">${icon('check', 16)} Save ${selectedDept === 'production' ? 'Production' : 'Sales'} Expense</button>
        </div>
      </div>

      <!-- Expense Ledger -->
      <div class="card">
        <div class="card-head">
          <h3>${icon('expense', 18)} Expense Ledger</h3>
          <span class="pill">${visibleLedger.length} entr${visibleLedger.length === 1 ? 'y' : 'ies'}</span>
        </div>
        <div class="list">
          ${
            visibleLedger.length
              ? visibleLedger
                  .slice(0, 80)
                  .map((e) => {
                    const dept = resolveExpenseDepartment(e);
                    const cleanCat = cleanExpenseCategory(e);
                    return `<div class="list-row">
                      <div class="row-main">
                        <div class="row-title">
                          <span class="pill ${dept === 'production' ? 'good' : 'warn'}">${dept === 'production' ? 'Production' : 'Sales'}</span>
                          ${escapeHtml(cleanCat)} · ${money(e.amount)}
                        </div>
                        <div class="row-meta">${escapeHtml(e.date || '')} · ${escapeHtml((e.paymentMethod || 'cash').toUpperCase())} · By <strong>${escapeHtml(e.recordedByName || e.recordedBy || '—')}</strong>${e.note ? ` · ${escapeHtml(e.note)}` : ''} · ${fmtTime(e.ts)}</div>
                      </div>
                      <button type="button" class="btn btn-sm btn-delete" data-exp-del="${escapeHtml(e.id)}">Remove</button>
                    </div>`;
                  })
                  .join('')
              : '<div class="empty-state">No expenses recorded in this view.</div>'
          }
        </div>
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelector('#expGoPL')?.addEventListener('click', () => setTab('pl'));

    el.querySelectorAll('[data-exp-period]').forEach((b) => {
      b.addEventListener('click', () => {
        expPeriod = b.dataset.expPeriod;
        notify();
      });
    });

    el.querySelectorAll('[data-exp-dept-filter]').forEach((b) => {
      b.addEventListener('click', () => {
        expDeptFilter = b.dataset.expDeptFilter;
        notify();
      });
    });

    el.querySelectorAll('[data-exp-dept]').forEach((b) => {
      b.addEventListener('click', () => {
        selectedDept = b.dataset.expDept;
        selectedExpCat = null;
        customMiscName = '';
        notify();
      });
    });

    const miscWrap = el.querySelector('#expMiscWrap');
    const miscInput = el.querySelector('#expMiscName');
    miscInput?.addEventListener('input', (e) => {
      customMiscName = e.target.value;
    });

    el.querySelectorAll('#expCatBtns button').forEach((b) => {
      b.addEventListener('click', () => {
        el.querySelectorAll('#expCatBtns button').forEach((x) => x.classList.remove('sel'));
        b.classList.add('sel');
        selectedExpCat = b.dataset.expCat;
        if (miscWrap) {
          const showMisc = isMiscCategory(selectedExpCat);
          miscWrap.style.display = showMisc ? 'block' : 'none';
          if (showMisc) miscInput?.focus();
        }
      });
    });

    el.querySelectorAll('#expMethodBtns button').forEach((b) => {
      b.addEventListener('click', () => {
        el.querySelectorAll('#expMethodBtns button').forEach((x) => x.classList.remove('sel-dark'));
        b.classList.add('sel-dark');
        selectedExpMethod = b.dataset.expPay;
      });
    });

    el.querySelector('#expSaveBtn')?.addEventListener('click', async () => {
      const amount = Number(el.querySelector('#expAmount')?.value);
      const expDate = el.querySelector('#expDate')?.value || day;
      const note = (el.querySelector('#expNote')?.value || '').trim();
      if (!selectedExpCat) return showToast('Select an expense category');
      const finalCat = isMiscCategory(selectedExpCat) ? (miscInput?.value || '').trim() : selectedExpCat;
      if (isMiscCategory(selectedExpCat) && !finalCat) {
        miscInput?.focus();
        return showToast('Please type what this Miscellaneous expense is for');
      }
      if (!amount || amount <= 0) return showToast('Enter expense amount');
      const deptLbl = selectedDept === 'production' ? 'Production' : 'Sales';
      if (!confirm(`Save ${deptLbl} expense?\n\n${finalCat}: ${money(amount)} (${selectedExpMethod.toUpperCase()})${note ? `\nNote: ${note}` : ''}`))
        return;
      try {
        const added = await state.db.insert(TABLES.expenses, {
          date: expDate,
          department: selectedDept,
          category: `${deptLbl}: ${finalCat}`,
          amount,
          paymentMethod: selectedExpMethod,
          note,
          recordedBy: role,
          recordedByName: state.user?.name || role,
          ts: Date.now(),
        });
        await logAudit('log_expense', 'expenses', added.id, {
          department: selectedDept,
          category: finalCat,
          amount,
          paymentMethod: selectedExpMethod,
        });
        el.querySelector('#expAmount').value = '';
        el.querySelector('#expNote').value = '';
        if (miscInput) miscInput.value = '';
        customMiscName = '';
        selectedExpCat = null;
        state.ownerRangeData = null;
        showToast(`${deptLbl} expense saved`);
        await refreshCoreData({ silent: true });
      } catch (err) {
        showToast(describeDbError(err));
      }
    });

    el.querySelectorAll('[data-exp-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        const eid = b.dataset.expDel;
        const exp = visibleLedger.find((x) => x.id === eid);
        if (!confirm(`Delete expense "${cleanExpenseCategory(exp)}" (${money(exp?.amount || 0)})?`)) return;
        try {
          await state.db.remove(TABLES.expenses, eid);
          await logAudit('delete_expense', 'expenses', eid, { category: exp?.category, amount: exp?.amount });
          state.ownerRangeData = null;
          showToast('Expense removed');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
  }

  return { html, wire };
}
