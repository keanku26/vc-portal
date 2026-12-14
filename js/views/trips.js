/* =========================================================================
   Vintage Cool Ops — Multi-Trip Lifecycle, Load/Return Sign-Off & Routes
   * Field Seller (My Trip): Compact "Bags Left Unsold" card sitting cleanly
     beside dedicated "Free Bags Given" and "Damaged Bags" containers!
   * Manager & Owner: Dispatch trips, confirm pending loads, reconcile
     pending returns with instant bag & cash variance + Routes sub-tab.
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { icon } from '../icons.js';
import { buildRejectedSaleSet, computeTripMetrics } from '../state/metrics.js';
import {
  currentEmployeeSlug,
  effectiveRole,
  logAudit,
  notify,
  refreshCoreData,
  setSubTab,
  setTab,
  state,
} from '../state/store.js';
import { anyNegative, escapeHtml, fmtDateLabel, fmtNum, fmtTime, money, showToast, slugify } from '../utils.js';

let resolvingTripId = null;

function routeLabel(routeId, fallbackArea = '') {
  const r = state.routes.find((x) => x.id === routeId);
  if (r) return `${r.name}${r.area ? ` · ${r.area}` : ''}`;
  return fallbackArea || 'Unassigned route';
}

export function renderTripsModule({ showSubTabs = true, parentTab = 'trips' } = {}) {
  const role = effectiveRole();
  const activeSub = state.subTabs[parentTab] || 'trips';
  const day = state.currentDate;
  const rejectedSet = buildRejectedSaleSet(state.credits);

  const subBar =
    showSubTabs && role !== 'employee'
      ? `<div class="subtabs">
          <button type="button" class="chip ${activeSub === 'trips' ? 'active' : ''}" data-sub="trips">${icon('truck', 15)} Trips &amp; Sign-Off</button>
          <button type="button" class="chip ${activeSub === 'routes' ? 'active' : ''}" data-sub="routes">${icon('route', 15)} Routes</button>
        </div>`
      : '';

  if (showSubTabs && role !== 'employee' && activeSub === 'routes') {
    const routesRes = renderRoutesSubView();
    return {
      html: subBar + routesRes.html,
      wire: (el) => {
        wireSubTabs(el, parentTab);
        routesRes.wire(el);
      },
    };
  }

  const dayTrips = state.allTrips.filter((t) => t.date === day).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const dayPayments = state.payments.filter((p) => {
    if (!p.ts) return false;
    const d = new Date(p.ts);
    const pDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return pDay === day;
  });

  // ----- FIELD SELLER VIEW (Compact Unsold + Free Bags + Damaged Bags containers!) -----
  if (role === 'employee') {
    const mySlug = currentEmployeeSlug();
    const myName = state.user?.name || state.user?.username || 'Field Seller';
    const myTrips = dayTrips.filter((t) => slugify(t.employeeName || t.employeeId || '') === mySlug);
    const activeTrip = myTrips.find((t) => t.status === 'active') || null;
    const activeRoutes = state.routes.filter((r) => r.active !== false);

    let topSummaryHtml = '';
    let activeCardHtml = '';

    if (activeTrip) {
      const m = computeTripMetrics(activeTrip, state.daySales, dayPayments, rejectedSet);
      const rem = Math.max(0, m.expectedUnsold);
      const pctLeft = m.bagsLoaded > 0 ? Math.max(0, Math.min(100, (rem / m.bagsLoaded) * 100)) : 0;

      // Compact 3-container row: Bags Left Unsold | Free Bags Given | Damaged Bags
      topSummaryHtml = `
        <div class="grid-3" style="margin-bottom:16px">
          <div class="kpi-card unsold">
            <div class="kpi-label">${icon('stock', 14)} Bags Left Unsold</div>
            <div class="kpi-value brand">${fmtNum(rem)}</div>
            <div class="progress-track" style="height:6px;margin:8px 0 4px">
              <div class="progress-fill ${rem <= 0 ? 'warn' : ''}" style="width:${pctLeft}%"></div>
            </div>
            <div class="kpi-sub">of ${fmtNum(m.bagsLoaded)} loaded (${fmtNum(m.bagsSold)} sold)</div>
          </div>

          <div class="kpi-card free">
            <div class="kpi-label">${icon('gift', 14)} Free Bags Given</div>
            <div class="kpi-value free">${fmtNum(m.freeBags)}</div>
            <div class="kpi-sub">Promo / complimentary on this trip</div>
          </div>

          <div class="kpi-card damage">
            <div class="kpi-label">${icon('alert', 14)} Damaged Bags</div>
            <div class="kpi-value bad">${fmtNum(m.damagedBags)}</div>
            <div class="kpi-sub">Burst / returned damaged on route</div>
          </div>
        </div>

        ${
          activeTrip.loadStatus === 'pending'
            ? `<div class="banner warn"><span class="banner-inner">${icon('alert', 16)} Load of <strong>${fmtNum(m.bagsLoaded)} bags</strong> is waiting for Manager confirmation.</span></div>`
            : `<div class="banner good"><span class="banner-inner">${icon('check', 16)} Load confirmed (${fmtNum(m.bagsLoaded)} bags) by ${escapeHtml(activeTrip.loadConfirmedByName || activeTrip.loadConfirmedBy || 'Manager')}.</span></div>`
        }
      `;

      activeCardHtml = `
        <div class="card">
          <div class="card-head">
            <h3>${icon('truck', 18)} Active Trip · ${escapeHtml(routeLabel(activeTrip.routeId, activeTrip.area))}</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm btn-cta" id="empGoSell">${icon('plus', 15)} Log Sale</button>
              <button type="button" class="btn btn-sm" id="empGoCredit">${icon('credit', 15)} Collect Credit</button>
            </div>
          </div>
          <div class="grid-3" style="margin-bottom:16px">
            <div class="kpi-card"><div class="kpi-label">Bags Sold</div><div class="kpi-value good">${fmtNum(m.bagsSold)}</div></div>
            <div class="kpi-card"><div class="kpi-label">Cash Expected</div><div class="kpi-value brand">${money(m.cashExpectedWithPending)}</div><div class="kpi-sub">${m.pendingRouteCash ? `Incl. ${money(m.pendingRouteCash)} credit pending ack` : m.routeCashCollections ? `Incl. ${money(m.routeCashCollections)} credit collected` : 'From cash sales'}</div></div>
            <div class="kpi-card"><div class="kpi-label">MoMo Logged</div><div class="kpi-value warn">${money(m.momoLogged + m.pendingRouteMomo)}</div><div class="kpi-sub">${m.pendingRouteMomo ? `Incl. ${money(m.pendingRouteMomo)} credit pending ack` : 'Paid to company line'}</div></div>
          </div>

          <div class="divider"></div>
          <h4>End Trip &amp; Hand Over</h4>
          <div class="form-row">
            <div>
              <label for="empRetBags">Good unsold bags returning</label>
              <input id="empRetBags" type="number" min="0" inputmode="numeric" placeholder="Expected: ${rem}">
            </div>
            <div>
              <label for="empRetCash">Physical cash handing over (GH₵)</label>
              <input id="empRetCash" type="number" min="0" step="0.5" inputmode="decimal" placeholder="Expected: ${m.cashExpectedWithPending}">
            </div>
          </div>
          <div class="card-note">Once you end this trip, you can immediately start another trip if reloading at the factory.</div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-full" id="empEndTripBtn">End Trip &amp; Submit Return</button>
          </div>
        </div>
      `;
    } else {
      activeCardHtml = `
        <div class="card">
          <div class="card-head">
            <h3>${icon('truck', 18)} ${myTrips.length ? `Start Trip #${myTrips.length + 1} (Reload)` : 'Start Today\'s Trip'}</h3>
            <span class="pill brand">${escapeHtml(myName)}</span>
          </div>
          <label for="empTripRoute">Delivery Route</label>
          <select id="empTripRoute">
            <option value="">Select route…</option>
            ${activeRoutes.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}${r.area ? ` · ${escapeHtml(r.area)}` : ''}</option>`).join('')}
          </select>
          <div class="form-row">
            <div>
              <label for="empTripBags">Bags loaded onto truck</label>
              <input id="empTripBags" type="number" min="1" inputmode="numeric" placeholder="e.g. 250">
            </div>
            <div>
              <label for="empTripTruck">Truck (optional)</label>
              <input id="empTripTruck" type="text" placeholder="e.g. Truck 1">
            </div>
          </div>
          <label for="empTripArea">Destination / area note (optional)</label>
          <input id="empTripArea" type="text" placeholder="e.g. Ho Market, Kpando">
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-full" id="empStartTripBtn">Start Trip</button>
          </div>
        </div>
      `;
    }

    const myTripsHtml = `
      <div class="card">
        <div class="card-head"><h3>My Trips Today</h3><span class="pill">${myTrips.length}</span></div>
        <div class="list">
          ${
            myTrips.length
              ? myTrips
                  .map((t, idx) => {
                    const m = computeTripMetrics(t, state.daySales, dayPayments, rejectedSet);
                    const statusLbl =
                      t.status === 'active' ? 'Active' : t.returnStatus === 'confirmed' ? 'Confirmed' : 'Return pending';
                    const cls = t.status === 'active' ? 'brand' : t.returnStatus === 'confirmed' ? 'good' : 'warn';
                    return `<div class="list-row">
                      <div class="row-main">
                        <div class="row-title">Trip #${myTrips.length - idx} · ${escapeHtml(routeLabel(t.routeId, t.area))}</div>
                        <div class="row-meta">Loaded ${fmtNum(m.bagsLoaded)} · Sold ${fmtNum(m.bagsSold)} · Free ${fmtNum(m.freeBags)} · Damaged ${fmtNum(m.damagedBags)}${t.bagsReturned != null ? ` · Returned ${fmtNum(t.bagsReturned)}` : ''} · ${fmtTime(t.startedAt)}</div>
                      </div>
                      <span class="pill ${cls}">${statusLbl}</span>
                    </div>`;
                  })
                  .join('')
              : '<div class="empty-state">No trips started yet today.</div>'
          }
        </div>
      </div>
    `;

    const html = `
      <div class="page-head">
        <div>
          <h2>My Trip</h2>
          <div class="page-sub">${escapeHtml(myName)} · ${fmtDateLabel(day)}</div>
        </div>
        <span class="pill ${activeTrip ? 'good' : ''}">${activeTrip ? 'On Route' : 'At Depot'}</span>
      </div>
      ${topSummaryHtml}${activeCardHtml}${myTripsHtml}
    `;

    function wire(el) {
      el.querySelector('#empGoSell')?.addEventListener('click', () => setTab('sell'));
      el.querySelector('#empGoCredit')?.addEventListener('click', () => setTab('credit'));

      el.querySelector('#empStartTripBtn')?.addEventListener('click', async () => {
        const routeId = el.querySelector('#empTripRoute')?.value;
        const bags = Number(el.querySelector('#empTripBags')?.value);
        const truckLabel = (el.querySelector('#empTripTruck')?.value || '').trim();
        const area = (el.querySelector('#empTripArea')?.value || '').trim();
        if (!routeId || !bags || bags <= 0) return showToast('Select a route and enter starting bags');
        if (!confirm(`Start trip with ${bags} bags? (Manager will confirm the load.)`)) return;
        try {
          const trip = await state.db.insert(TABLES.trips, {
            date: day,
            employeeId: mySlug,
            employeeName: myName,
            routeId,
            area,
            truckLabel: truckLabel || null,
            bagsLoaded: bags,
            loadStatus: 'pending',
            status: 'active',
            startedAt: Date.now(),
            startedBy: myName,
          });
          await logAudit('start_trip', 'trips', trip.id, { bagsLoaded: bags, routeId });
          showToast('Trip started — load waiting for Manager confirmation');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });

      el.querySelector('#empEndTripBtn')?.addEventListener('click', async () => {
        if (!activeTrip) return;
        const bagsRet = Number(el.querySelector('#empRetBags')?.value);
        const cashRet = Number(el.querySelector('#empRetCash')?.value || 0);
        if (Number.isNaN(bagsRet) || anyNegative(bagsRet, cashRet)) {
          return showToast('Enter valid returning bags and cash (0 or more)');
        }
        const m = computeTripMetrics(activeTrip, state.daySales, dayPayments, rejectedSet);
        if (
          !confirm(
            `End this trip?\n\nReturning: ${bagsRet} bags\nCash handing over: ${money(cashRet)}\n(Expected: ${Math.max(0, m.expectedUnsold)} bags, ${money(m.cashExpected)} cash)`
          )
        )
          return;
        try {
          await state.db.update(TABLES.trips, activeTrip.id, {
            status: 'ended',
            endedAt: Date.now(),
            bagsReturned: bagsRet,
            cashReturned: cashRet,
            momoReturned: m.momoLogged,
            returnStatus: 'pending',
            returnReportedAt: Date.now(),
          });
          await logAudit('end_trip', 'trips', activeTrip.id, { bagsReturned: bagsRet, cashReturned: cashRet });
          showToast('Trip ended — waiting for Manager sign-off');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    }

    return { html, wire };
  }

  // ----- MANAGER & OWNER VIEW -----
  const activeRoster = state.roster.filter((e) => e.active !== false && e.role !== 'production');
  const activeRoutes = state.routes.filter((r) => r.active !== false);
  const isManager = PERMS.canConfirmLoad(role);

  const dispatchCard = isManager
    ? `<div class="card">
        <div class="card-head">
          <h3>${icon('truck', 18)} Dispatch a Truck / Start Trip</h3>
          <span class="pill good">Manager confirmed load</span>
        </div>
        <div class="form-row">
          <div>
            <label for="mgrTripEmp">Driver / Field Seller</label>
            <select id="mgrTripEmp">
              <option value="">Select staff…</option>
              ${activeRoster.map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.name)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label for="mgrTripRoute">Route</label>
            <select id="mgrTripRoute">
              <option value="">Select route…</option>
              ${activeRoutes.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}${r.area ? ` · ${escapeHtml(r.area)}` : ''}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-row">
          <div>
            <label for="mgrTripBags">Bags loaded onto truck</label>
            <input id="mgrTripBags" type="number" min="1" inputmode="numeric" placeholder="e.g. 300">
          </div>
          <div>
            <label for="mgrTripTruck">Truck / Vehicle label (optional)</label>
            <input id="mgrTripTruck" type="text" placeholder="e.g. Truck 1 (VR-4120)">
          </div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="mgrDispatchBtn">${icon('plus', 15)} Dispatch &amp; Confirm Load</button>
        </div>
      </div>`
    : `<div class="banner info"><span class="banner-inner">${icon('truck', 16)} <span><strong>Oversight View:</strong> Physical truck loads are confirmed by the Manager at the depot gate.</span></span></div>`;

  const tripsListHtml = dayTrips.length
    ? dayTrips
        .map((t) => {
          const m = computeTripMetrics(t, state.daySales, dayPayments, rejectedSet);
          const loadPending = t.loadStatus === 'pending';
          const retPending = t.returnStatus === 'pending';
          const retConfirmed = t.returnStatus === 'confirmed';
          const unsoldVal = Math.max(0, m.expectedUnsold);

          const summaryLine = `
            <div class="tag-row">
              <span class="mtag neutral">Loaded ${fmtNum(m.bagsLoaded)}</span>
              <span class="mtag sold">Sold ${fmtNum(m.bagsSold)}</span>
              <span class="mtag free">Free ${fmtNum(m.freeBags)}</span>
              <span class="mtag damage">Damaged ${fmtNum(m.damagedBags)}</span>
              <span class="mtag sold">Unsold ${fmtNum(unsoldVal)}</span>
              <span class="mtag cash">Cash ${money(m.cashExpected)}</span>
              <span class="mtag momo">MoMo ${money(m.momoLogged)}</span>
            </div>
          `;

          let loadBlock = `<div class="money-line"><span>Load status</span><span class="pill good">Confirmed by ${escapeHtml(t.loadConfirmedByName || t.loadConfirmedBy || 'Manager')}</span></div>`;
          if (loadPending) {
            if (isManager) {
              loadBlock = `
                <div class="banner warn" style="margin:10px 0">
                  <span class="banner-inner">${icon('alert', 16)} Load of <strong>${fmtNum(m.bagsLoaded)} bags</strong> reported by ${escapeHtml(t.employeeName)} — confirm physical count:</span>
                </div>
                <div class="form-row">
                  <input type="number" id="cfmLoad-${escapeHtml(t.id)}" value="${m.bagsLoaded}" min="0" inputmode="numeric">
                  <button type="button" class="btn btn-good" data-confirm-load="${escapeHtml(t.id)}">Confirm Load</button>
                </div>
              `;
            } else {
              loadBlock = `
                <div class="banner warn" style="margin:10px 0">
                  <span class="banner-inner">${icon('lock', 16)} Load of <strong>${fmtNum(m.bagsLoaded)} bags</strong> is waiting for <strong>Manager confirmation</strong> (only the Manager confirms loaded bags).</span>
                </div>
              `;
            }
          }

          const custNameById = (cid) => state.customers.find((c) => c.id === cid)?.name || 'Unknown customer';
          const pendingPayBlock = m.pendingRoutePayments.length
            ? `<div style="margin:12px 0;padding:12px 14px;border-radius:10px;background:var(--warn-bg);border:1.5px solid var(--warn-border)">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                  <strong style="color:var(--warn);font-size:13px">${icon('money', 15)} Credit Payments Reported by ${escapeHtml(t.employeeName)} (Acknowledge on Reconciliation)</strong>
                  <span class="pill warn">${m.pendingRoutePayments.length} pending</span>
                </div>
                <div class="list">
                  ${m.pendingRoutePayments
                    .map(
                      (p) => `<div class="list-row" style="background:var(--surface);border-radius:8px;padding:8px 10px">
                        <div class="row-main">
                          <div class="row-title">${escapeHtml(custNameById(p.customerId))} · <span class="${p.method === 'momo' ? 'c-momo' : 'c-cash'}">${money(p.amount)}</span> <span class="mtag ${p.method === 'momo' ? 'momo' : 'cash'}">${p.method === 'momo' ? 'MoMo' : 'Cash'}</span></div>
                          <div class="row-meta">${fmtTime(p.ts)}${p.note ? ` · ${escapeHtml(p.note)}` : ''}</div>
                        </div>
                        ${
                          PERMS.canApproveCredit(role)
                            ? `<div style="display:flex;gap:6px;flex-wrap:wrap">
                                <button type="button" class="btn btn-sm btn-good" data-trip-pay-ack="${escapeHtml(p.id)}">${icon('check', 13)} Acknowledge</button>
                                <button type="button" class="btn btn-sm btn-danger" data-trip-pay-rej="${escapeHtml(p.id)}">Reject</button>
                              </div>`
                            : ''
                        }
                      </div>`
                    )
                    .join('')}
                </div>
              </div>`
            : '';

          let returnBlock = '';
          if (t.status === 'active') {
            returnBlock = `
              <div class="row-meta mt-8" style="font-size:13px;color:var(--ink)">${summaryLine}</div>
              ${pendingPayBlock}
              ${
                isManager
                  ? `<div class="btn-row">
                      <button type="button" class="btn btn-sm" data-open-close="${escapeHtml(t.id)}">Close &amp; Reconcile Trip Now</button>
                    </div>
                    <div id="closeBox-${escapeHtml(t.id)}" style="display:none;margin-top:12px;padding-top:12px;border-top:1px solid var(--line)">
                      <div class="form-row">
                        <div><label>Counted good unsold bags</label><input type="number" id="retBags-${escapeHtml(t.id)}" value="${unsoldVal}" min="0" inputmode="numeric"></div>
                        <div><label>Physical cash counted (GH₵)</label><input type="number" id="retCash-${escapeHtml(t.id)}" value="${m.cashExpectedWithPending}" min="0" step="0.5" inputmode="decimal"></div>
                      </div>
                      <label>Explanation / discrepancy note (optional)</label>
                      <input type="text" id="retNote-${escapeHtml(t.id)}" placeholder="e.g. 2 burst bags verified at gate">
                      <div class="btn-row"><button type="button" class="btn btn-good btn-sm" data-confirm-return="${escapeHtml(t.id)}">Confirm Return &amp; Close Trip</button></div>
                    </div>`
                  : ''
              }
            `;
          } else if (retPending && PERMS.canConfirmTrips(role)) {
            const discBanner = m.hasDiscrepancy
              ? `<div class="banner bad" style="margin:10px 0"><span class="banner-inner">${icon('alert', 16)} Variance to review: ${m.bagDiff ? `${m.bagDiff > 0 ? '+' : ''}${m.bagDiff} bags` : ''}${m.bagDiff && Math.abs(m.cashDiff) > 0.01 ? ' · ' : ''}${Math.abs(m.cashDiff) > 0.01 ? `${m.cashDiff > 0 ? '+' : ''}${money(m.cashDiff)} cash` : ''}</span></div>`
              : `<div class="banner good" style="margin:10px 0"><span class="banner-inner">${icon('check', 16)} Reported return matches sales log &amp; route collections.</span></div>`;
            returnBlock = `
              <div class="row-meta mt-8" style="font-size:13px;color:var(--ink)">${summaryLine}</div>
              ${pendingPayBlock}
              ${discBanner}
              <div class="form-row">
                <div><label>Confirmed good unsold bags</label><input type="number" id="retBags-${escapeHtml(t.id)}" value="${t.bagsReturned ?? 0}" min="0" inputmode="numeric"></div>
                <div><label>Confirmed cash counted (GH₵)</label><input type="number" id="retCash-${escapeHtml(t.id)}" value="${t.cashReturned ?? 0}" min="0" step="0.5" inputmode="decimal"></div>
              </div>
              <label>Manager explanation (required if variance)</label>
              <input type="text" id="retNote-${escapeHtml(t.id)}" value="${escapeHtml(t.discrepancyNote || '')}" placeholder="Note any burst bags, short cash, or follow-up">
              <div class="btn-row">
                <button type="button" class="btn btn-good" data-confirm-return="${escapeHtml(t.id)}">${icon('check', 15)} Sign Off Return</button>
              </div>
            `;
          } else if (retConfirmed) {
            const isOwner = role === 'owner';
            const isResolving = isOwner && resolvingTripId === t.id;
            const statusPill = m.isResolved
              ? '<span class="pill brand">Resolved by Owner</span>'
              : m.hasDiscrepancy
                ? `<span class="pill bad">Var: ${m.bagDiff}b / ${money(m.cashDiff)}</span>`
                : '<span class="pill good">Matched</span>';

            returnBlock = `
              <div class="row-meta mt-8" style="font-size:13px;color:var(--ink)">${summaryLine}</div>
              ${pendingPayBlock}
              <div class="money-line">
                <span>Return Reconciliation</span>
                <span style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <strong>Returned ${fmtNum(t.bagsReturned)} bags · ${money(t.cashReturned)} cash</strong>
                  ${statusPill}
                </span>
              </div>
              <div class="row-meta">Signed off by <strong>${escapeHtml(t.returnConfirmedByName || t.returnConfirmedBy || 'Manager')}</strong>${t.discrepancyNote ? ` · Note: ${escapeHtml(t.discrepancyNote)}` : ''}</div>
              ${
                isOwner
                  ? `<div class="btn-row">
                      <button type="button" class="btn btn-sm ${m.hasDiscrepancy ? 'btn-primary' : ''}" data-owner-resolve="${escapeHtml(t.id)}">
                        ${icon('edit', 14)} ${isResolving ? 'Cancel' : m.hasDiscrepancy ? 'Resolve / Correct Discrepancy' : 'Owner Correction'}
                      </button>
                    </div>
                    ${
                      isResolving
                        ? `<div style="margin-top:12px;padding:14px;border-radius:10px;background:var(--surface-subtle);border:1.5px solid var(--brand)">
                            <div class="small" style="margin-bottom:10px"><strong>Owner Reconciliation Correction:</strong> Expected <strong>${fmtNum(unsoldVal)} unsold bags</strong> and <strong>${money(m.cashExpected)} cash</strong>. Correct a counting mistake or mark the variance resolved with an explanation.</div>
                            <div class="form-row">
                              <div><label>Corrected returned bags</label><input type="number" id="resBags-${escapeHtml(t.id)}" value="${unsoldVal}" min="0" inputmode="numeric"></div>
                              <div><label>Corrected cash returned (GH₵)</label><input type="number" id="resCash-${escapeHtml(t.id)}" value="${m.cashExpected}" min="0" step="0.5" inputmode="decimal"></div>
                            </div>
                            <label>Resolution type</label>
                            <select id="resType-${escapeHtml(t.id)}">
                              <option value="Mistake corrected">Counting / entry mistake corrected</option>
                              <option value="Burst/damaged verified">Burst / damaged bags verified &amp; written off</option>
                              <option value="Shortfall accepted/charged">Shortfall accepted / charged to driver</option>
                            </select>
                            <label>Owner explanation (required — logged in Audit Trail)</label>
                            <input type="text" id="resNote-${escapeHtml(t.id)}" placeholder="e.g. Manager miscounted 5 bags; recounted and verified">
                            <div class="btn-row">
                              <button type="button" class="btn btn-good btn-sm" data-owner-save-resolve="${escapeHtml(t.id)}">${icon('check', 14)} Save Owner Resolution</button>
                            </div>
                          </div>`
                        : ''
                    }`
                  : ''
              }
            `;
          }

          return `<div class="card">
            <div class="card-head">
              <div>
                <strong>${escapeHtml(t.employeeName)}</strong>${t.truckLabel ? ` · <span class="pill">${escapeHtml(t.truckLabel)}</span>` : ''}
                <div class="row-meta">${escapeHtml(routeLabel(t.routeId, t.area))} · Started ${fmtTime(t.startedAt)}</div>
              </div>
              <span class="pill ${loadPending || retPending ? 'warn' : t.status === 'active' ? 'brand' : 'good'}">
                ${loadPending ? 'Load Pending' : retPending ? 'Return Pending' : t.status === 'active' ? 'On Road' : 'Settled'}
              </span>
            </div>
            ${loadBlock}
            ${returnBlock}
          </div>`;
        })
        .join('')
    : '<div class="card"><div class="empty-state">No trips recorded for this day.</div></div>';

  const html = `
    ${subBar}
    <div class="page-head">
      <div>
        <h2>Trips &amp; Reconciliation</h2>
        <div class="page-sub">${fmtDateLabel(day)} · Two-eyes load confirmation &amp; return sign-off</div>
      </div>
      <span class="pill">${dayTrips.length} trip${dayTrips.length === 1 ? '' : 's'}</span>
    </div>
    ${dispatchCard}
    ${tripsListHtml}
  `;

  function wire(el) {
    wireSubTabs(el, parentTab);

    el.querySelector('#mgrDispatchBtn')?.addEventListener('click', async () => {
      const empId = el.querySelector('#mgrTripEmp')?.value;
      const routeId = el.querySelector('#mgrTripRoute')?.value;
      const bags = Number(el.querySelector('#mgrTripBags')?.value);
      const truckLabel = (el.querySelector('#mgrTripTruck')?.value || '').trim();
      const emp = state.roster.find((e) => e.id === empId);
      if (!emp || !routeId || !bags || bags <= 0) return showToast('Select employee, route, and starting bags');
      if (!confirm(`Dispatch ${emp.name} with ${bags} bags?`)) return;
      try {
        const trip = await state.db.insert(TABLES.trips, {
          date: day,
          employeeId: emp.id,
          employeeName: emp.name,
          routeId,
          truckLabel: truckLabel || null,
          bagsLoaded: bags,
          loadStatus: 'confirmed',
          loadConfirmedBy: role,
          loadConfirmedByName: state.user?.name || role,
          loadConfirmedAt: Date.now(),
          status: 'active',
          startedAt: Date.now(),
          startedBy: state.user?.name || role,
        });
        await logAudit('dispatch_trip', 'trips', trip.id, { employee: emp.name, bagsLoaded: bags, routeId });
        showToast(`Dispatched ${emp.name} (${bags} bags)`);
        await refreshCoreData({ silent: true });
      } catch (err) {
        showToast(describeDbError(err));
      }
    });

    el.querySelectorAll('[data-open-close]').forEach((b) => {
      b.addEventListener('click', () => {
        const box = el.querySelector(`#closeBox-${CSS.escape(b.dataset.openClose)}`);
        if (box) box.style.display = box.style.display === 'none' ? 'block' : 'none';
      });
    });

    el.querySelectorAll('[data-confirm-load]').forEach((b) => {
      b.addEventListener('click', async () => {
        const tid = b.dataset.confirmLoad;
        const bags = Number(el.querySelector(`#cfmLoad-${CSS.escape(tid)}`)?.value);
        if (Number.isNaN(bags) || bags < 0) return showToast('Enter a valid bag count');
        try {
          await state.db.update(TABLES.trips, tid, {
            bagsLoaded: bags,
            loadStatus: 'confirmed',
            loadConfirmedBy: role,
            loadConfirmedByName: state.user?.name || role,
            loadConfirmedAt: Date.now(),
          });
          await logAudit('confirm_load', 'trips', tid, { bagsLoaded: bags });
          showToast('Truck load confirmed');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });

    // Inline acknowledgement / rejection of driver-reported credit payments during trip reconciliation
    el.querySelectorAll('[data-trip-pay-ack]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        const pid = b.dataset.tripPayAck;
        const pay = state.payments.find((x) => x.id === pid);
        if (!pay) return;
        const cName = state.customers.find((c) => c.id === pay.customerId)?.name || 'customer';
        if (!confirm(`Acknowledge receiving ${money(pay.amount)} (${pay.method === 'momo' ? 'MoMo' : 'Cash'}) collected from ${cName}?`)) return;
        b.disabled = true;
        try {
          const ackTag = `[Acknowledged by ${state.user?.name || role} at reconciliation]`;
          await state.db.update(TABLES.customerPayments, pid, {
            status: 'approved',
            note: pay.note ? `${pay.note} ${ackTag}` : ackTag,
          });
          await logAudit('acknowledge_credit_payment', 'customer_payments', pid, {
            customerId: pay.customerId,
            amount: pay.amount,
            method: pay.method,
            context: 'trip_reconciliation',
          });
          state.ownerRangeData = null;
          showToast('Credit payment receipt acknowledged');
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-trip-pay-rej]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        const pid = b.dataset.tripPayRej;
        const pay = state.payments.find((x) => x.id === pid);
        if (!pay) return;
        const reason = prompt('Reason for rejecting this reported credit payment:');
        if (reason === null) return;
        b.disabled = true;
        try {
          const rejTag = `[Rejected by ${state.user?.name || role}: ${reason.trim() || 'Not received'}]`;
          await state.db.update(TABLES.customerPayments, pid, {
            status: 'rejected',
            note: pay.note ? `${pay.note} ${rejTag}` : rejTag,
          });
          await logAudit('reject_credit_payment', 'customer_payments', pid, {
            customerId: pay.customerId,
            amount: pay.amount,
            reason: reason.trim() || 'Not received',
          });
          state.ownerRangeData = null;
          showToast('Reported payment rejected');
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-confirm-return]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canConfirmTrips(role) || b.disabled) return;
        const tid = b.dataset.confirmReturn;
        const trip = dayTrips.find((x) => x.id === tid);
        const bagsRet = Number(el.querySelector(`#retBags-${CSS.escape(tid)}`)?.value);
        const cashRet = Number(el.querySelector(`#retCash-${CSS.escape(tid)}`)?.value);
        const note = (el.querySelector(`#retNote-${CSS.escape(tid)}`)?.value || '').trim();
        if (Number.isNaN(bagsRet) || Number.isNaN(cashRet) || anyNegative(bagsRet, cashRet)) {
          return showToast('Bags and cash cannot be negative');
        }
        const m = trip ? computeTripMetrics(trip, state.daySales, dayPayments, rejectedSet) : null;
        let ackPendingNow = false;
        if (m && m.pendingRoutePayments.length > 0) {
          const pendTot = m.pendingRouteCash + m.pendingRouteMomo;
          if (
            !confirm(
              `${trip.employeeName} reported ${m.pendingRoutePayments.length} credit payment(s) totaling ${money(pendTot)} still awaiting acknowledgement.\n\nClick OK to acknowledge receiving them now as part of this sign-off, or Cancel to review/reject them individually first.`
            )
          ) {
            return;
          }
          ackPendingNow = true;
        }
        const effectiveCashExpected = m ? (ackPendingNow ? m.cashExpectedWithPending : m.cashExpected) : 0;
        const effectiveMomo = m ? (ackPendingNow ? m.momoLogged + m.pendingRouteMomo : m.momoLogged) : 0;
        const bagDiff = m ? bagsRet - m.expectedUnsold : 0;
        const cashDiff = m ? Math.round((cashRet - effectiveCashExpected) * 100) / 100 : 0;
        if ((Math.abs(bagDiff) > 0 || Math.abs(cashDiff) > 0.01) && !note) {
          if (!confirm(`There is a discrepancy (${bagDiff} bags, ${money(cashDiff)} cash) with no note. Confirm anyway?`)) return;
        }
        b.disabled = true;
        try {
          if (ackPendingNow && m) {
            const ackTag = `[Acknowledged by ${state.user?.name || role} on trip sign-off]`;
            for (const p of m.pendingRoutePayments) {
              await state.db.update(TABLES.customerPayments, p.id, {
                status: 'approved',
                note: p.note ? `${p.note} ${ackTag}` : ackTag,
              });
              await logAudit('acknowledge_credit_payment', 'customer_payments', p.id, {
                customerId: p.customerId,
                amount: p.amount,
                method: p.method,
                tripId: tid,
              });
            }
          }
          await state.db.update(TABLES.trips, tid, {
            status: 'ended',
            endedAt: trip?.endedAt || Date.now(),
            bagsReturned: bagsRet,
            cashReturned: cashRet,
            momoReturned: effectiveMomo,
            returnStatus: 'confirmed',
            returnConfirmedBy: role,
            returnConfirmedByName: state.user?.name || role,
            returnConfirmedAt: Date.now(),
            discrepancyNote: note || null,
          });
          await logAudit('confirm_return', 'trips', tid, {
            bagsReturned: bagsRet,
            cashReturned: cashRet,
            bagDiff,
            cashDiff,
            acknowledgedPayments: ackPendingNow ? m.pendingRoutePayments.length : 0,
            note,
          });
          showToast(ackPendingNow ? 'Trip signed off & credit collections acknowledged' : 'Trip return signed off');
          state.ownerRangeData = null;
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    // Owner-only discrepancy resolution / correction handlers
    el.querySelectorAll('[data-owner-resolve]').forEach((b) => {
      b.addEventListener('click', () => {
        if (role !== 'owner') return;
        resolvingTripId = resolvingTripId === b.dataset.ownerResolve ? null : b.dataset.ownerResolve;
        notify();
      });
    });

    el.querySelectorAll('[data-owner-save-resolve]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (role !== 'owner') return;
        const tid = b.dataset.ownerSaveResolve;
        const trip = dayTrips.find((x) => x.id === tid);
        const newBags = Number(el.querySelector(`#resBags-${CSS.escape(tid)}`)?.value);
        const newCash = Number(el.querySelector(`#resCash-${CSS.escape(tid)}`)?.value);
        const resType = el.querySelector(`#resType-${CSS.escape(tid)}`)?.value || 'Mistake corrected';
        const reason = (el.querySelector(`#resNote-${CSS.escape(tid)}`)?.value || '').trim();
        if (Number.isNaN(newBags) || Number.isNaN(newCash) || anyNegative(newBags, newCash)) {
          return showToast('Corrected bags and cash cannot be negative');
        }
        if (!reason) return showToast('Enter an explanation for resolving this discrepancy');
        try {
          await state.db.update(TABLES.trips, tid, {
            bagsReturned: newBags,
            cashReturned: newCash,
            returnStatus: 'confirmed',
            discrepancyNote: `[Owner Resolved: ${resType} — ${reason}]`,
          });
          await logAudit('owner_resolve_discrepancy', 'trips', tid, {
            oldBags: trip?.bagsReturned,
            newBags,
            oldCash: trip?.cashReturned,
            newCash,
            resType,
            reason,
          });
          resolvingTripId = null;
          state.ownerRangeData = null;
          showToast('Discrepancy resolved & logged by Owner');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
  }

  return { html, wire };
}

function renderRoutesSubView() {
  const role = effectiveRole();
  const activeRoutes = state.routes.filter((r) => r.active !== false);

  const statsFor = (routeId) => {
    const rTrips = state.allTrips.filter((t) => t.routeId === routeId);
    const ids = new Set(rTrips.map((t) => t.id));
    const rSales = state.daySales.filter((s) => s.routeId === routeId || ids.has(s.tripId));
    return {
      trips: rTrips.length,
      bagsToday: rSales.reduce((a, s) => a + (Number(s.bags) || 0), 0),
      revToday: rSales.reduce((a, s) => a + (Number(s.amount) || 0), 0),
    };
  };

  const html = `
    <div class="page-head">
      <div>
        <h2>Delivery Routes</h2>
        <div class="page-sub">Distribution corridors built from trip history — no GPS needed</div>
      </div>
      <span class="pill">${activeRoutes.length} active</span>
    </div>

    <div class="card">
      <div class="card-head"><h3>${icon('route', 18)} Create Route</h3></div>
      <div class="form-row">
        <div><label for="rtName">Route name</label><input id="rtName" type="text" placeholder="e.g. Ho–Kpando Express"></div>
        <div><label for="rtArea">Area / corridor</label><input id="rtArea" type="text" placeholder="e.g. Kpando / North Ho"></div>
      </div>
      <label for="rtNotes">Target stops / notes</label>
      <input id="rtNotes" type="text" placeholder="Markets, cold stores, schools…">
      <div class="btn-row"><button type="button" class="btn btn-primary" id="rtAddBtn">Create Route</button></div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Active Routes</h3></div>
      <div class="list">
        ${
          activeRoutes.length
            ? activeRoutes
                .map((r) => {
                  const st = statsFor(r.id);
                  return `<div class="list-row stack">
                    <div class="row-main">
                      <div class="row-title">${escapeHtml(r.name)} <span class="pill brand">${escapeHtml(r.area || 'Area not set')}</span></div>
                      <div class="tag-row">
                        <span class="mtag neutral">${fmtNum(st.trips)} total trips</span>
                        <span class="mtag sold">${fmtNum(st.bagsToday)} bags today</span>
                        ${PERMS.canViewPL(role) ? `<span class="mtag cash">${money(st.revToday)}</span>` : ''}
                      </div>
                      ${r.notes ? `<div class="row-meta">${escapeHtml(r.notes)}</div>` : ''}
                    </div>
                    <div class="btn-row" style="margin-top:4px">
                      <button type="button" class="btn btn-sm" data-rt-deact="${escapeHtml(r.id)}">Deactivate</button>
                      ${PERMS.canHardDelete(role) ? `<button type="button" class="btn btn-sm btn-danger" data-rt-del="${escapeHtml(r.id)}">Delete</button>` : ''}
                    </div>
                  </div>`;
                })
                .join('')
            : '<div class="empty-state">No active routes yet.</div>'
        }
      </div>
    </div>
  `;

  function wire(el) {
    el.querySelector('#rtAddBtn')?.addEventListener('click', async () => {
      const name = (el.querySelector('#rtName')?.value || '').trim();
      const area = (el.querySelector('#rtArea')?.value || '').trim();
      const notes = (el.querySelector('#rtNotes')?.value || '').trim();
      if (!name) return showToast('Enter route name');
      try {
        const added = await state.db.insert(TABLES.routes, {
          name,
          area,
          notes,
          active: true,
          createdBy: state.user?.name || role,
          createdAt: Date.now(),
        });
        await logAudit('create_route', 'routes', added.id, { name, area });
        showToast(`Route "${name}" created`);
        await refreshCoreData({ silent: true });
      } catch (err) {
        showToast(describeDbError(err));
      }
    });

    el.querySelectorAll('[data-rt-deact]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await state.db.update(TABLES.routes, b.dataset.rtDeact, { active: false });
          await logAudit('deactivate_route', 'routes', b.dataset.rtDeact, {});
          showToast('Route deactivated');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-rt-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canHardDelete(role)) return;
        const r = state.routes.find((x) => x.id === b.dataset.rtDel);
        if (!confirm(`Permanently delete route "${r?.name || ''}"? Past trips keep their records.`)) return;
        try {
          await state.db.remove(TABLES.routes, b.dataset.rtDel);
          await logAudit('delete_route', 'routes', b.dataset.rtDel, { name: r?.name });
          showToast('Route deleted');
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    });
  }

  return { html, wire };
}

function wireSubTabs(el, parentTab) {
  el.querySelectorAll('[data-sub]').forEach((b) => {
    b.addEventListener('click', () => setSubTab(parentTab, b.dataset.sub));
  });
}
