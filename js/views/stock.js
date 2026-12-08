/* =========================================================================
   Vintage Cool Ops — Dedicated Warehouse Stock Stage Tab
   * Clearly separates Factory Production (green) vs Depot Damage (distinct
     rose/red container) vs Truck Dispatches & Returns.
   * Auto-carries over yesterday's closing stock into today's opening stock.
   ========================================================================= */

import { describeDbError } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { icon } from '../icons.js';
import { computeStockSummary } from '../state/metrics.js';
import { effectiveRole, recordProductionWithOfflineSupport, setTab, state } from '../state/store.js';
import { escapeHtml, fmtDateLabel, fmtNum, fmtTime, showToast } from '../utils.js';

export function renderStockModule() {
  const role = effectiveRole();
  const day = state.currentDate;
  const sum = computeStockSummary(state.allStockTx, state.allTrips, state.dayEmployees, day, day);
  const todayTx = state.allStockTx
    .filter((x) => x.date === day)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const html = `
    <div class="page-head">
      <div>
        <h2>Warehouse Stock</h2>
        <div class="page-sub">${fmtDateLabel(day)} · Factory store balance separated from truck loads and depot damage</div>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm btn-good" id="stkGoProd">${icon('factory', 15)} Go to Production</button>
      </div>
    </div>

    <div class="grid-4" style="margin-bottom:20px">
      <div class="kpi-card highlight">
        <div class="kpi-label">${icon('stock', 14)} In Factory Store</div>
        <div class="kpi-value brand">${fmtNum(sum.warehouseClosing)}</div>
        <div class="kpi-sub">Opening: ${fmtNum(sum.openingStock)}${sum.carryOverUsed ? ' (carry-over)' : ''}</div>
      </div>
      <div class="kpi-card profit">
        <div class="kpi-label">${icon('factory', 14)} Produced Today</div>
        <div class="kpi-value good">${fmtNum(sum.production)}</div>
        <div class="kpi-sub">Surplus after loading: ${fmtNum(sum.production - sum.dispatched)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('truck', 14)} Loaded / Returned</div>
        <div class="kpi-value">${fmtNum(sum.dispatched)} / ${fmtNum(sum.returned)}</div>
        <div class="kpi-sub">${sum.activeTruckCount} active truck(s) on route</div>
      </div>
      <div class="kpi-card damage">
        <div class="kpi-label">${icon('alert', 14)} Depot Damage</div>
        <div class="kpi-value bad">${fmtNum(sum.depotDamage)}</div>
        <div class="kpi-sub">Factory burst / damaged bags</div>
      </div>
    </div>

    ${
      PERMS.canLogProduction(role)
        ? `<div class="grid-2">
            <!-- Distinct Rose/Red Depot Damage Container -->
            <div class="card card-damage">
              <div class="card-head">
                <h3 style="color:var(--bad)">${icon('alert', 18)} Log Depot Damage / Loss</h3>
                <span class="pill bad">Stock Out</span>
              </div>
              <div class="small" style="margin-bottom:8px">Clearly separated from production so burst or damaged store bags stand out immediately.</div>
              <label for="stkDmgQty">Damaged bags in store</label>
              <input id="stkDmgQty" type="number" min="1" inputmode="numeric" placeholder="e.g. 12">
              <label for="stkDmgNote">Reason</label>
              <input id="stkDmgNote" type="text" placeholder="e.g. Burst pallet in warehouse">
              <div class="btn-row"><button type="button" class="btn btn-danger btn-full" id="stkDmgBtn">${icon('alert', 16)} Record Depot Damage</button></div>
            </div>

            <!-- Store Recount / Adjustment Container -->
            <div class="card">
              <div class="card-head">
                <h3>${icon('stock', 18)} Store Adjustment / Opening Count</h3>
                <span class="pill">Reconciliation</span>
              </div>
              <label for="stkAdjType">Movement type</label>
              <select id="stkAdjType">
                <option value="adjustment">Physical recount adjustment (+ / −)</option>
                <option value="opening">Set explicit opening stock count</option>
              </select>
              <label for="stkAdjQty">Bags</label>
              <input id="stkAdjQty" type="number" inputmode="numeric" placeholder="e.g. 50">
              <label for="stkAdjNote">Explanation</label>
              <input id="stkAdjNote" type="text" placeholder="e.g. Evening physical store count">
              <div class="btn-row"><button type="button" class="btn btn-primary btn-full" id="stkAdjBtn">Save Stock Adjustment</button></div>
            </div>
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-head">
        <h3>Stock Movement Ledger (${fmtDateLabel(day)})</h3>
        <span class="pill">${fmtNum(sum.warehouseClosing)} bags closing</span>
      </div>
      <div class="list">
        <div class="list-row">
          <div class="row-main">
            <div class="row-title">Opening Stock ${sum.carryOverUsed ? '<span class="pill brand">Auto Carry-Over</span>' : ''}</div>
            <div class="row-meta">${sum.carryOverUsed ? 'Automatically carried forward from previous days\' net stock' : 'Recorded opening count'}</div>
          </div>
          <span class="amount">${fmtNum(sum.openingStock)} bags</span>
        </div>

        ${todayTx
          .map((x) => {
            const isDmg = x.type === 'damage';
            const isProd = x.type === 'production';
            const rowCls = isDmg ? 'row-damage' : isProd ? 'row-production' : '';
            const lbl = isProd
              ? 'Factory Production'
              : isDmg
                ? 'Depot Damage / Loss'
                : x.type === 'opening'
                  ? 'Opening Count Override'
                  : 'Store Adjustment';
            return `<div class="list-row ${rowCls}">
              <div class="row-main">
                <div class="row-title">
                  ${icon(isDmg ? 'alert' : isProd ? 'factory' : 'stock', 15)}
                  ${lbl} · ${fmtNum(x.quantity)} bags
                  ${isProd ? `<span class="pill">${icon('lock', 11)} ${role === 'owner' ? 'Edit in Production' : 'Locked'}</span>` : ''}
                </div>
                <div class="row-meta">${escapeHtml(x.recordedByName || x.recordedBy || 'Staff')}${x.note ? ` · ${escapeHtml(x.note)}` : ''} · ${fmtTime(x.ts)}</div>
              </div>
              <span class="pill ${isDmg ? 'bad' : 'good'}">${isDmg ? '−' : '+'}${fmtNum(x.quantity)}</span>
            </div>`;
          })
          .join('')}

        ${
          sum.dispatched
            ? `<div class="list-row">
                <div class="row-main">
                  <div class="row-title">${icon('truck', 15)} Dispatched to Trucks · ${fmtNum(sum.dispatched)} bags</div>
                  <div class="row-meta">Automatic total from today's Trips</div>
                </div>
                <span class="pill warn">−${fmtNum(sum.dispatched)}</span>
              </div>`
            : ''
        }
        ${
          sum.returned
            ? `<div class="list-row">
                <div class="row-main">
                  <div class="row-title">${icon('truck', 15)} Unsold Returned from Trucks · ${fmtNum(sum.returned)} bags</div>
                  <div class="row-meta">Automatic total from closed Trips</div>
                </div>
                <span class="pill good">+${fmtNum(sum.returned)}</span>
              </div>`
            : ''
        }
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelector('#stkGoProd')?.addEventListener('click', () => setTab('production'));

    el.querySelector('#stkDmgBtn')?.addEventListener('click', async () => {
      const qty = Number(el.querySelector('#stkDmgQty')?.value);
      const note = (el.querySelector('#stkDmgNote')?.value || '').trim();
      if (!qty || qty <= 0) return showToast('Enter damaged bag count');
      if (!confirm(`Record ${qty} depot damaged bags for ${fmtDateLabel(day)}?`)) return;
      try {
        await recordProductionWithOfflineSupport({
          type: 'damage',
          quantity: qty,
          date: day,
          note: note || 'Warehouse depot damage',
          recordedBy: role,
          recordedByName: state.user?.name || role,
          ts: Date.now(),
        });
        showToast(`Recorded ${qty} depot damaged bags`);
      } catch (err) {
        showToast(describeDbError(err));
      }
    });

    el.querySelector('#stkAdjBtn')?.addEventListener('click', async () => {
      const type = el.querySelector('#stkAdjType')?.value;
      const qty = Number(el.querySelector('#stkAdjQty')?.value);
      const note = (el.querySelector('#stkAdjNote')?.value || '').trim();
      if (!qty || (type === 'opening' && qty < 0)) return showToast('Enter a valid bag count');
      try {
        await recordProductionWithOfflineSupport({
          type,
          quantity: qty,
          date: day,
          note,
          recordedBy: role,
          recordedByName: state.user?.name || role,
          ts: Date.now(),
        });
        showToast('Stock adjustment saved');
      } catch (err) {
        showToast(describeDbError(err));
      }
    });
  }

  return { html, wire };
}
