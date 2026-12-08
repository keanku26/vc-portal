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
  logAudit,
  recordSaleWithOfflineSupport,
  refreshCoreData,
  state,
} from '../state/store.js';
import { anyNegative, escapeHtml, fmtDateLabel, fmtNum, fmtTime, money, showToast, showUndoToast, slugify } from '../utils.js';

let selectedPrice = null;
let isCustomPrice = false;
let selectedPay = null;
let selectedProduct = 'sachet';

export function renderSalesModule() {
  const role = effectiveRole();
  const mySlug = currentEmployeeSlug();
  const myName = state.user?.name || state.user?.username || 'Employee';
  const day = state.currentDate;
  const rejectedSet = buildRejectedSaleSet(state.credits);

  const visibleSales =
    role === 'employee'
      ? state.daySales.filter((s) => slugify(s.employeeName || '') === mySlug)
      : state.daySales;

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
                  .map(
                    (s) => `<div class="list-row">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(resolveCustName(s))} <span style="color:var(--muted);font-weight:500;opacity:0.78">- ${escapeHtml(s.employeeName || 'Seller')}</span></div>
                        <div class="row-meta">On sale of ${fmtNum(s.bags)} bags @ ${money(s.pricePerBag)} · ${fmtTime(s.ts)}</div>
                      </div>
                      <span class="mtag free">+${fmtNum(s.freeBags)} free</span>
                    </div>`
                  )
                  .join('')
              : '<div class="empty-state">No free promotional bags given on this day.</div>'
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
                  .map(
                    (s) => `<div class="list-row row-damage">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(resolveCustName(s))} <span style="color:var(--muted);font-weight:500;opacity:0.78">- ${escapeHtml(s.employeeName || 'Seller')}</span></div>
                        <div class="row-meta">Replaced / damaged on route (sale of ${fmtNum(s.bags)} bags) · ${fmtTime(s.ts)}</div>
                      </div>
                      <span class="mtag damage">${fmtNum(s.damagedBags)} replaced</span>
                    </div>`
                  )
                  .join('')
              : '<div class="empty-state">No damaged or replaced bags reported on sales routes this day.</div>'
          }
        </div>
      </div>
    </div>
  `;

  const html = `
    <div class="page-head">
      <div>
        <h2>Sales</h2>
        <div class="page-sub">${role === 'employee' ? `Your sales · ${fmtDateLabel(day)}` : `All recorded sales · ${fmtDateLabel(day)}`}</div>
      </div>
      <span class="pill">${visibleSales.length} entr${visibleSales.length === 1 ? 'y' : 'ies'}</span>
    </div>

    ${confirmBanner}
    ${noTripWarn}

    <!-- Redesigned 3-Card Sales Summary: Bags Sold | Sales Value (with Cash/MoMo/Credit inside) | Collected (Cash + MoMo) -->
    <div class="grid-3" style="margin-bottom:20px">
      <div class="kpi-card">
        <div class="kpi-label">${icon('sales', 14)} Bags Sold</div>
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
        <div class="kpi-sub">Money received today (excludes unpaid Credit)</div>
      </div>
    </div>

    ${formCard}

    ${freeAndDamagedSection}

    <div class="card">
      <div class="card-head">
        <h3>Recent Sales (${fmtDateLabel(day)})</h3>
        <span class="pill">${visibleSales.length}</span>
      </div>
      <div class="list">
        ${
          visibleSales.length
            ? visibleSales
                .slice(0, 50)
                .map((s) => {
                  const rejected = s.creditStatus === 'rejected' || rejectedSet.has(s.id);
                  const payLbl = s.paymentType === 'cash' ? 'Cash' : s.paymentType === 'momo' ? 'MoMo' : 'Credit';
                  const payCls = rejected ? 'damage' : s.paymentType === 'cash' ? 'cash' : s.paymentType === 'momo' ? 'momo' : 'credit';
                  return `<div class="list-row">
                    <div class="row-main">
                      <div class="row-title"><span class="c-sold">${fmtNum(s.bags)} bags</span> @ ${money(s.pricePerBag)} · <span class="c-${payCls === 'damage' ? 'damage' : payCls}">${money(s.amount)}</span> ${rejected ? '<span class="mtag damage">Credit Rejected</span>' : ''}</div>
                      <div class="row-meta">${role !== 'employee' && s.employeeName ? `<strong>${escapeHtml(s.employeeName)}</strong> · ` : ''}${s.customerName ? `${escapeHtml(s.customerName)} · ` : ''}${fmtTime(s.ts)}</div>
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
            : '<div class="empty-state">No sales logged yet for this day.</div>'
        }
      </div>
    </div>
  `;

  function wire(el) {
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
