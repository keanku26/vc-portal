/* =========================================================================
   Vintage Cool Ops — Dedicated Production Stage Tab
   * Owner sees Weekly, Monthly, YTD & Today production totals + period/sort controls.
   * STRICT LOCK RULE: Once submitted by Production Staff or Manager, entries
     CANNOT be edited except by the Owner (with a required audit reason).
   * Depot Damage sits in its own distinct rose/red container.
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { icon } from '../icons.js';
import {
  effectiveRole,
  logAudit,
  notify,
  recordProductionWithOfflineSupport,
  refreshCoreData,
  state,
} from '../state/store.js';
import {
  escapeHtml,
  fmtDateLabel,
  fmtNum,
  fmtShortDate,
  fmtTime,
  getMonthRange,
  getWeekRange,
  getYtdRange,
  showToast,
  todayStr,
} from '../utils.js';

let editingProdId = null;
let prodPeriod = 'today'; // 'today' | 'week' | 'month' | 'ytd'
let prodSort = 'newest';  // 'newest' | 'highest' | 'lowest' | 'prod_only' | 'dmg_only'

function sumProdInRange(tx, from, to) {
  let produced = 0;
  let damaged = 0;
  tx.forEach((x) => {
    const d = x.date || '';
    if (d < from || d > to) return;
    if (x.type === 'production') produced += Number(x.quantity) || 0;
    else if (x.type === 'damage') damaged += Number(x.quantity) || 0;
  });
  return { produced, damaged, usable: Math.max(0, produced - damaged) };
}

export function renderProductionView() {
  const role = effectiveRole();
  const isOwner = role === 'owner';
  const canEdit = PERMS.canEditProduction(role);
  const today = todayStr();
  const day = role === 'production' ? today : state.currentDate;

  // Period summaries for Owner (Today / Weekly Mon-Sun / Monthly / YTD)
  const wk = getWeekRange(today);
  const mo = getMonthRange(today);
  const ytd = getYtdRange(today);

  const sDay = sumProdInRange(state.allStockTx, day, day);
  const sWeek = sumProdInRange(state.allStockTx, wk.from, today);
  const sMonth = sumProdInRange(state.allStockTx, mo.from, today);
  const sYtd = sumProdInRange(state.allStockTx, ytd.from, today);

  // Filter & sort log list
  const effectivePeriod = isOwner ? prodPeriod : 'today';
  const listFrom =
    effectivePeriod === 'week'
      ? wk.from
      : effectivePeriod === 'month'
        ? mo.from
        : effectivePeriod === 'ytd'
          ? ytd.from
          : day;
  const listTo = effectivePeriod === 'today' ? day : today;

  let filteredTx = state.allStockTx.filter((x) => {
    const d = x.date || '';
    if (d < listFrom || d > listTo) return false;
    if (x.type !== 'production' && x.type !== 'damage') return false;
    if (prodSort === 'prod_only' && x.type !== 'production') return false;
    if (prodSort === 'dmg_only' && x.type !== 'damage') return false;
    return true;
  });

  if (prodSort === 'highest') {
    filteredTx.sort((a, b) => (Number(b.quantity) || 0) - (Number(a.quantity) || 0));
  } else if (prodSort === 'lowest') {
    filteredTx.sort((a, b) => (Number(a.quantity) || 0) - (Number(b.quantity) || 0));
  } else {
    filteredTx.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  }

  const periodSummaryStrip = isOwner
    ? `<div class="grid-4" style="margin-bottom:20px">
        <div class="kpi-card profit">
          <div class="kpi-label">${icon('factory', 14)} Selected Day</div>
          <div class="kpi-value good">${fmtNum(sDay.produced)}</div>
          <div class="kpi-sub">${fmtShortDate(day)} · ${fmtNum(sDay.damaged)} damaged</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${icon('factory', 14)} Weekly Production</div>
          <div class="kpi-value brand">${fmtNum(sWeek.produced)}</div>
          <div class="kpi-sub">Mon–Sun · ${fmtNum(sWeek.damaged)} damaged</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${icon('factory', 14)} Monthly Production</div>
          <div class="kpi-value">${fmtNum(sMonth.produced)}</div>
          <div class="kpi-sub">${escapeHtml(mo.label)} · ${fmtNum(sMonth.damaged)} damaged</div>
        </div>
        <div class="kpi-card highlight">
          <div class="kpi-label">${icon('factory', 14)} YTD Production</div>
          <div class="kpi-value brand">${fmtNum(sYtd.produced)}</div>
          <div class="kpi-sub">Jan 1 – ${fmtShortDate(today)} · ${fmtNum(sYtd.damaged)} damaged</div>
        </div>
      </div>`
    : `<div class="grid-3" style="margin-bottom:20px">
        <div class="kpi-card profit">
          <div class="kpi-label">${icon('factory', 14)} Bags Produced</div>
          <div class="kpi-value good">${fmtNum(sDay.produced)}</div>
          <div class="kpi-sub">Factory output on ${fmtDateLabel(day)}</div>
        </div>
        <div class="kpi-card damage">
          <div class="kpi-label">${icon('alert', 14)} Depot Damage</div>
          <div class="kpi-value bad">${fmtNum(sDay.damaged)}</div>
          <div class="kpi-sub">Burst / damaged bags at factory</div>
        </div>
        <div class="kpi-card highlight">
          <div class="kpi-label">${icon('check', 14)} Net Usable Output</div>
          <div class="kpi-value brand">${fmtNum(sDay.usable)}</div>
          <div class="kpi-sub">Ready for store &amp; truck loading</div>
        </div>
      </div>`;

  const ownerFilterControls = isOwner
    ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px">
        <div class="period-bar" style="margin-bottom:0">
          ${[
            ['today', 'Selected Day'],
            ['week', 'Weekly'],
            ['month', 'Monthly'],
            ['ytd', 'YTD'],
          ]
            .map(([k, lbl]) => `<button type="button" class="chip ${prodPeriod === k ? 'active' : ''}" data-prod-period="${k}">${lbl}</button>`)
            .join('')}
        </div>
        <select id="prodSortSel" style="width:auto;height:36px;font-size:12.5px;padding:4px 10px">
          <option value="newest" ${prodSort === 'newest' ? 'selected' : ''}>Sort: Newest first</option>
          <option value="highest" ${prodSort === 'highest' ? 'selected' : ''}>Sort: Highest bags</option>
          <option value="lowest" ${prodSort === 'lowest' ? 'selected' : ''}>Sort: Lowest bags</option>
          <option value="prod_only" ${prodSort === 'prod_only' ? 'selected' : ''}>Filter: Production only</option>
          <option value="dmg_only" ${prodSort === 'dmg_only' ? 'selected' : ''}>Filter: Depot damage only</option>
        </select>
      </div>`
    : '';

  const html = `
    <div class="page-head">
      <div>
        <h2>Production</h2>
        <div class="page-sub">${fmtDateLabel(day)} · Factory bags produced (separate from truck loading)</div>
      </div>
      <span class="pill ${canEdit ? 'brand' : 'good'}">${icon(canEdit ? 'edit' : 'lock', 13)} ${canEdit ? 'Owner Edit Access' : 'Locked After Submit'}</span>
    </div>

    ${periodSummaryStrip}

    <div class="banner info">
      <span class="banner-inner">${icon('lock', 16)} <span><strong>Control Rule:</strong> Once production is submitted, it is locked and cannot be edited by staff or managers. If a mistake is made, contact the Owner to make the correction.</span></span>
    </div>

    <div class="grid-2">
      <div class="card card-production">
        <div class="card-head">
          <h3>${icon('factory', 18)} Key In Production Output</h3>
          <span class="pill good">Factory Output</span>
        </div>
        <div class="small" style="margin-bottom:10px">Tap quick batch sizes or type the total bags produced:</div>
        <div class="tap-grid" style="margin-bottom:10px">
          <button type="button" class="tap-btn" data-prod-add="50">+50</button>
          <button type="button" class="tap-btn" data-prod-add="100">+100</button>
          <button type="button" class="tap-btn" data-prod-add="250">+250</button>
          <button type="button" class="tap-btn" data-prod-add="500">+500</button>
        </div>
        <label for="prodQtyInput">Bags produced</label>
        <input id="prodQtyInput" type="number" min="1" inputmode="numeric" placeholder="e.g. 1000">
        <label for="prodNoteInput">Shift / batch note (optional)</label>
        <input id="prodNoteInput" type="text" placeholder="e.g. 4 AM – 7 AM morning production">
        <div class="btn-row">
          <button type="button" class="btn btn-good btn-full" id="prodSaveBtn">${icon('check', 16)} Submit Production</button>
        </div>
      </div>

      <div class="card card-damage">
        <div class="card-head">
          <h3 style="color:var(--bad)">${icon('alert', 18)} Depot Damage / Burst Bags</h3>
          <span class="pill bad">Factory Loss</span>
        </div>
        <div class="small" style="margin-bottom:10px">Record bags burst or damaged inside the factory (kept visually separate from good production):</div>
        <label for="dmgQtyInput">Damaged bags at depot</label>
        <input id="dmgQtyInput" type="number" min="1" inputmode="numeric" placeholder="e.g. 8">
        <label for="dmgNoteInput">Reason (optional)</label>
        <input id="dmgNoteInput" type="text" placeholder="e.g. Machine 1 sealing leak">
        <div class="btn-row">
          <button type="button" class="btn btn-danger btn-full" id="dmgSaveBtn">${icon('alert', 16)} Record Depot Damage</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>Production &amp; Damage Log</h3>
        <span class="pill">${filteredTx.length} entr${filteredTx.length === 1 ? 'y' : 'ies'}</span>
      </div>
      ${ownerFilterControls}
      <div class="list">
        ${
          filteredTx.length
            ? filteredTx
                .slice(0, 120)
                .map((x) => {
                  const isDmg = x.type === 'damage';
                  const isEditing = canEdit && editingProdId === x.id;
                  return `<div class="list-row stack ${isDmg ? 'row-damage' : 'row-production'}">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
                      <div class="row-main">
                        <div class="row-title">
                          ${icon(isDmg ? 'alert' : 'factory', 16)}
                          ${isDmg ? 'Depot Damage' : 'Factory Production'} · ${fmtNum(x.quantity)} bags
                          ${effectivePeriod !== 'today' ? `<span class="pill">${escapeHtml(x.date || '')}</span>` : ''}
                        </div>
                        <div class="row-meta">
                          Entered by <strong>${escapeHtml(x.recordedByName || x.recordedBy || 'Staff')}</strong>${x.note ? ` · ${escapeHtml(x.note)}` : ''} · ${fmtTime(x.ts)}
                        </div>
                      </div>
                      <div style="display:flex;align-items:center;gap:8px">
                        <span class="pill ${isDmg ? 'bad' : 'good'}">${isDmg ? '−' : '+'}${fmtNum(x.quantity)}</span>
                        ${
                          canEdit
                            ? `<button type="button" class="btn btn-sm" data-owner-edit-prod="${escapeHtml(x.id)}">${icon('edit', 14)} ${isEditing ? 'Cancel' : 'Edit'}</button>`
                            : `<span class="pill">${icon('lock', 12)} Locked</span>`
                        }
                      </div>
                    </div>
                    ${
                      isEditing
                        ? `<div style="padding-top:12px;border-top:1px solid var(--line)">
                            <div class="form-row">
                              <div><label>Corrected bag count</label><input type="number" id="editProdQty-${escapeHtml(x.id)}" value="${x.quantity}" min="0" inputmode="numeric"></div>
                              <div><label>Updated note</label><input type="text" id="editProdNote-${escapeHtml(x.id)}" value="${escapeHtml(x.note || '')}"></div>
                            </div>
                            <label>Owner reason for edit (recorded in Audit Trail)</label>
                            <input type="text" id="editProdReason-${escapeHtml(x.id)}" placeholder="e.g. Production staff mistyped 100 instead of 1000">
                            <div class="btn-row">
                              <button type="button" class="btn btn-primary btn-sm" data-owner-save-prod="${escapeHtml(x.id)}">Save Owner Correction</button>
                            </div>
                          </div>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
            : '<div class="empty-state">No production or depot damage logged in this period.</div>'
        }
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelectorAll('[data-prod-period]').forEach((b) => {
      b.addEventListener('click', () => {
        prodPeriod = b.dataset.prodPeriod;
        notify();
      });
    });
    el.querySelector('#prodSortSel')?.addEventListener('change', (e) => {
      prodSort = e.target.value;
      notify();
    });

    const qtyInput = el.querySelector('#prodQtyInput');
    el.querySelectorAll('[data-prod-add]').forEach((b) => {
      b.addEventListener('click', () => {
        qtyInput.value = (Number(qtyInput.value) || 0) + Number(b.dataset.prodAdd);
        qtyInput.focus();
      });
    });

    async function submitProd() {
      const qty = Number(qtyInput?.value);
      const note = (el.querySelector('#prodNoteInput')?.value || '').trim();
      if (!qty || qty <= 0) return showToast('Enter number of bags produced');
      if (!confirm(`Submit ${qty} bags produced for ${fmtDateLabel(day)}?\n\nOnce submitted, only the Owner can edit this entry.`))
        return;
      try {
        const res = await recordProductionWithOfflineSupport({
          type: 'production',
          quantity: qty,
          date: day,
          note: note || 'Factory shift batch',
          recordedBy: role,
          recordedByName: state.user?.name || 'Production Staff',
          ts: Date.now(),
        });
        if (qtyInput) qtyInput.value = '';
        const noteEl = el.querySelector('#prodNoteInput');
        if (noteEl) noteEl.value = '';
        showToast(res.queued ? 'Saved offline — will sync automatically' : `Submitted +${qty} bags produced`);
      } catch (err) {
        showToast(describeDbError(err));
      }
    }

    el.querySelector('#prodSaveBtn')?.addEventListener('click', submitProd);
    qtyInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitProd();
    });

    el.querySelector('#dmgSaveBtn')?.addEventListener('click', async () => {
      const qty = Number(el.querySelector('#dmgQtyInput')?.value);
      const note = (el.querySelector('#dmgNoteInput')?.value || '').trim();
      if (!qty || qty <= 0) return showToast('Enter damaged bag count');
      if (!confirm(`Record ${qty} depot damaged bags for ${fmtDateLabel(day)}?\n\nOnce submitted, only the Owner can edit this entry.`))
        return;
      try {
        const res = await recordProductionWithOfflineSupport({
          type: 'damage',
          quantity: qty,
          date: day,
          note: note || 'Factory depot burst/damaged',
          recordedBy: role,
          recordedByName: state.user?.name || 'Production Staff',
          ts: Date.now(),
        });
        el.querySelector('#dmgQtyInput').value = '';
        el.querySelector('#dmgNoteInput').value = '';
        showToast(res.queued ? 'Saved offline — will sync automatically' : `Recorded ${qty} depot damaged bags`);
      } catch (err) {
        showToast(describeDbError(err));
      }
    });

    el.querySelectorAll('[data-owner-edit-prod]').forEach((b) => {
      b.addEventListener('click', () => {
        if (!canEdit) return;
        editingProdId = editingProdId === b.dataset.ownerEditProd ? null : b.dataset.ownerEditProd;
        notify();
      });
    });

    el.querySelectorAll('[data-owner-save-prod]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!canEdit) return;
        const id = b.dataset.ownerSaveProd;
        const orig = filteredTx.find((x) => x.id === id);
        const nextQty = Number(el.querySelector(`#editProdQty-${CSS.escape(id)}`)?.value);
        const nextNote = (el.querySelector(`#editProdNote-${CSS.escape(id)}`)?.value || '').trim();
        const reason = (el.querySelector(`#editProdReason-${CSS.escape(id)}`)?.value || '').trim();
        if (Number.isNaN(nextQty) || nextQty < 0) return showToast('Enter a valid bag count');
        if (!reason) return showToast('Enter a brief reason for the Owner correction');
        try {
          await state.db.update(TABLES.stockTransactions, id, {
            quantity: nextQty,
            note: `${nextNote ? `${nextNote} · ` : ''}[Owner edit: ${reason}]`,
          });
          await logAudit('owner_edit_production', 'stock_transactions', id, {
            oldQty: orig?.quantity,
            newQty: nextQty,
            reason,
          });
          editingProdId = null;
          state.ownerRangeData = null;
          showToast('Production entry corrected by Owner');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
  }

  return { html, wire };
}
