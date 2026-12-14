/* =========================================================================
   Vintage Cool Ops — Credit Stage Tab (Supports BOTH Field Staff & Management)
   * Field Sellers: See customers who owe on their route, collect Cash/MoMo
     debt payments directly (cash adds to trip handover, MoMo to company),
     and track their pending credit sales.
   * Managers & Owners: Approve/reject field credit (named trail + rejected
     sale sync), monitor credit aging, and record office settlements.
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { icon } from '../icons.js';
import { computeCreditAging, computeCustomerBalance } from '../state/metrics.js';
import {
  currentEmployeeSlug,
  effectiveRole,
  logAudit,
  notify,
  recordPaymentWithOfflineSupport,
  refreshCoreData,
  setTab,
  state,
} from '../state/store.js';
import { escapeHtml, fmtTime, money, showToast, slugify, todayStr } from '../utils.js';

let creditCustSearch = '';
let expandedCreditCustId = null;

function renderFindCustomerCreditCard() {
  const active = state.customers.filter((c) => c.status !== 'rejected');
  const q = (creditCustSearch || '').trim().toLowerCase();
  const matches = active
    .filter((c) => !q || [c.name, c.phone, c.area, c.address].some((v) => (v || '').toLowerCase().includes(q)))
    .sort((a, b) => computeCustomerBalance(b.id, state.credits, state.payments) - computeCustomerBalance(a.id, state.credits, state.payments));

  return `
    <div class="card">
      <div class="card-head">
        <h3>${icon('customers', 18)} Find a Customer (Credit &amp; Payment History)</h3>
        <span class="pill">${matches.length} account${matches.length === 1 ? '' : 's'}</span>
      </div>
      <div class="form-row" style="grid-template-columns:1fr auto;margin-bottom:12px">
        <input id="crFindInput" type="text" value="${escapeHtml(creditCustSearch)}" placeholder="Search customer by name, phone, or area…">
        <button type="button" class="btn" id="crFindClear">Clear</button>
      </div>
      <div class="list">
        ${
          matches.length
            ? matches
                .slice(0, 40)
                .map((c) => {
                  const bal = computeCustomerBalance(c.id, state.credits, state.payments);
                  const open = expandedCreditCustId === c.id;
                  const tx = state.credits.filter((x) => x.customerId === c.id);
                  const pays = state.payments.filter((x) => x.customerId === c.id && x.status !== 'rejected');
                  const ledger = [...tx.map((x) => ({ ...x, _k: 'cr' })), ...pays.map((x) => ({ ...x, _k: 'pay' }))].sort(
                    (a, b) => (b.ts || 0) - (a.ts || 0)
                  );
                  return `<div class="list-row stack">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(c.name)}</div>
                        <div class="row-meta">${escapeHtml(c.phone || 'No phone')} · ${escapeHtml(c.area || c.address || 'No area')}</div>
                      </div>
                      <div style="display:flex;align-items:center;gap:10px">
                        ${bal > 0 ? `<span class="mtag owes">Owes ${money(bal)}</span>` : `<span class="mtag cash">${money(bal)}</span>`}
                        <button type="button" class="btn btn-sm" data-cr-expand="${escapeHtml(c.id)}">${open ? 'Hide' : 'Ledger'}</button>
                      </div>
                    </div>
                    ${
                      open
                        ? `<div style="padding-top:10px;border-top:1px solid var(--line)">
                            <div class="list">
                              ${
                                ledger.length
                                  ? ledger
                                      .slice(0, 15)
                                      .map((h) =>
                                        h._k === 'pay'
                                          ? `<div class="list-row"><div class="row-main"><div class="row-title">Payment (${h.method === 'momo' ? 'MoMo' : 'Cash'}) ${h.status === 'pending' ? '<span class="pill warn">Pending Acknowledgement</span>' : ''}</div><div class="row-meta">By <strong>${escapeHtml(h.receivedByName || (h.collectedById ? h.collectedById.replace(/-/g, ' ') : h.receivedBy) || '—')}</strong>${h.note ? ` · ${escapeHtml(h.note)}` : ''} · ${new Date(h.ts || Date.now()).toLocaleDateString()}</div></div><span class="amount ${h.status === 'pending' ? '' : 'good'}">${h.status === 'pending' ? '' : '−'}${money(h.amount)}</span></div>`
                                          : `<div class="list-row"><div class="row-main"><div class="row-title">Credit (${h.bags || 0} bags) <span class="pill ${h.status === 'approved' ? 'good' : h.status === 'rejected' ? 'bad' : 'warn'}">${escapeHtml(h.status || 'pending')}</span></div><div class="row-meta">Sold by ${escapeHtml(h.employeeName || '—')}${h.reviewedByName ? ` · Reviewed by ${escapeHtml(h.reviewedByName)}` : ''} · ${h.date || ''}</div></div><span class="amount ${h.status === 'approved' ? 'bad' : ''}">+${money(h.amount)}</span></div>`
                                      )
                                      .join('')
                                  : '<div class="empty-state">No credit or payment transactions yet.</div>'
                              }
                            </div>
                          </div>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
            : '<div class="empty-state">No matching customers found.</div>'
        }
      </div>
    </div>
  `;
}

function wireFindCustomerCredit(el) {
  el.querySelector('#crFindInput')?.addEventListener('input', (e) => {
    creditCustSearch = e.target.value;
    notify();
  });
  el.querySelector('#crFindClear')?.addEventListener('click', () => {
    creditCustSearch = '';
    notify();
  });
  el.querySelectorAll('[data-cr-expand]').forEach((b) => {
    b.addEventListener('click', () => {
      expandedCreditCustId = expandedCreditCustId === b.dataset.crExpand ? null : b.dataset.crExpand;
      notify();
    });
  });
}

export function renderCreditModule() {
  const role = effectiveRole();
  const isField = role === 'employee';
  const mySlug = currentEmployeeSlug();
  const today = todayStr();

  const aging = computeCreditAging(state.customers, state.credits, state.payments, today);
  const custNameById = (cid) => state.customers.find((c) => c.id === cid)?.name || 'Unknown customer';
  const collectorLabel = (p) => {
    if (p.receivedByName) return p.receivedByName;
    if (p.collectedById) {
      const m = (state.roster || []).find((r) => slugify(r.name || r.id) === p.collectedById);
      if (m) return m.name;
      return p.collectedById
        .split('-')
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
        .join(' ');
    }
    return p.receivedBy || 'Field Staff';
  };

  // ----- FIELD SELLER CREDIT VIEW (Report Debt Collection + Track Credit Sales) -----
  if (isField) {
    const myCredits = state.credits
      .filter((c) => slugify(c.employeeName || '') === mySlug)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, 20);

    const myTodayCollections = state.payments
      .filter((p) => {
        if (!p.ts) return false;
        const d = new Date(p.ts);
        const pDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        return pDay === today && (p.collectedById === mySlug || slugify(p.receivedByName || '') === mySlug);
      })
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));

    const myPendingPays = myTodayCollections.filter((p) => p.status === 'pending');
    const myConfirmedPays = myTodayCollections.filter((p) => p.status !== 'pending' && p.status !== 'rejected');
    const reportedTotal = myTodayCollections
      .filter((p) => p.status !== 'rejected')
      .reduce((a, p) => a + (Number(p.amount) || 0), 0);

    const html = `
      <div class="page-head">
        <div>
          <h2>Credit &amp; Route Collections</h2>
          <div class="page-sub">Indicate credit payments collected on your route — Manager acknowledges receipt during reconciliation</div>
        </div>
        <button type="button" class="btn btn-sm btn-cta" id="fldLogCreditSale">${icon('plus', 15)} Log Credit Sale</button>
      </div>

      <div class="grid-3" style="margin-bottom:20px">
        <div class="kpi-card">
          <div class="kpi-label">${icon('customers', 14)} Customers Owing</div>
          <div class="kpi-value warn">${aging.owingList.length}</div>
          <div class="kpi-sub">Total due: ${money(aging.totalOutstanding)}</div>
        </div>
        <div class="kpi-card profit">
          <div class="kpi-label">${icon('money', 14)} Reported Collected Today</div>
          <div class="kpi-value good">${money(reportedTotal)}</div>
          <div class="kpi-sub">${myConfirmedPays.length} acknowledged · ${myPendingPays.length} pending</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${icon('credit', 14)} My Pending Credit</div>
          <div class="kpi-value">${myCredits.filter((c) => c.status === 'pending').length}</div>
          <div class="kpi-sub">Awaiting Manager/Owner review</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>${icon('money', 18)} Report Credit Payment Collected on Route</h3>
          <span class="pill warn">Awaits Manager acknowledgement on handover</span>
        </div>
        <div class="form-row">
          <div>
            <label for="crPayCust">Customer who paid</label>
            <select id="crPayCust">
              <option value="">Select owing customer…</option>
              ${aging.owingList
                .map((x) => `<option value="${escapeHtml(x.customer.id)}">${escapeHtml(x.customer.name)} — owes ${money(x.balance)}</option>`)
                .join('')}
            </select>
          </div>
          <div>
            <label for="crPayAmt">Amount collected (GH₵)</label>
            <input id="crPayAmt" type="number" min="0.5" step="0.5" inputmode="decimal" placeholder="0.00">
          </div>
        </div>
        <div class="form-row">
          <div>
            <label for="crPayMethod">Payment method</label>
            <select id="crPayMethod">
              <option value="cash">Cash (to hand over to Manager)</option>
              <option value="momo">MoMo (paid to company line)</option>
            </select>
          </div>
          <div>
            <label for="crPayNote">Note (optional)</label>
            <input id="crPayNote" type="text" placeholder="e.g. Collected at Ho Market">
          </div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-good btn-full" id="crPayBtn">${icon('check', 16)} Report Collection for Acknowledgement</button>
        </div>
      </div>

      ${
        myTodayCollections.length
          ? `<div class="card">
              <div class="card-head">
                <h3>My Reported Collections Today</h3>
                <span class="pill ${myPendingPays.length ? 'warn' : 'good'}">${myPendingPays.length ? `${myPendingPays.length} awaiting acknowledgement` : 'All acknowledged'}</span>
              </div>
              <div class="list">
                ${myTodayCollections
                  .map((p) => {
                    const st = p.status === 'pending' ? 'Pending Acknowledgement' : p.status === 'rejected' ? 'Rejected' : 'Acknowledged';
                    const cls = p.status === 'pending' ? 'warn' : p.status === 'rejected' ? 'bad' : 'good';
                    return `<div class="list-row">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(custNameById(p.customerId))} · ${money(p.amount)} <span class="mtag ${p.method === 'momo' ? 'momo' : 'cash'}">${p.method === 'momo' ? 'MoMo' : 'Cash'}</span></div>
                        <div class="row-meta">${fmtTime(p.ts)}${p.note ? ` · ${escapeHtml(p.note)}` : ''}</div>
                      </div>
                      <span class="pill ${cls}">${st}</span>
                    </div>`;
                  })
                  .join('')}
              </div>
            </div>`
          : ''
      }

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h3>Customers Owing</h3>
            <span class="pill">${aging.owingList.length}</span>
          </div>
          <div class="list">
            ${
              aging.owingList.length
                ? aging.owingList
                    .slice(0, 30)
                    .map(
                      (x) => `<div class="list-row">
                        <div class="row-main">
                          <div class="row-title">${escapeHtml(x.customer.name)} ${x.oldestDays > 7 ? `<span class="pill bad">${x.oldestDays}d overdue</span>` : ''}</div>
                          <div class="row-meta">${escapeHtml(x.customer.area || x.customer.phone || '')}</div>
                        </div>
                        <div class="row-right">
                          <div class="amount bad">${money(x.balance)}</div>
                          <button type="button" class="btn btn-sm mt-8" data-pick-debtor="${escapeHtml(x.customer.id)}" data-pick-amt="${x.balance}">Collect</button>
                        </div>
                      </div>`
                    )
                    .join('')
                : '<div class="empty-state">No customers currently owe a balance.</div>'
            }
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h3>My Recent Credit Sales</h3>
            <span class="pill">${myCredits.length}</span>
          </div>
          <div class="list">
            ${
              myCredits.length
                ? myCredits
                    .map((c) => {
                      const cls = c.status === 'approved' ? 'good' : c.status === 'rejected' ? 'bad' : 'warn';
                      return `<div class="list-row">
                        <div class="row-main">
                          <div class="row-title">${escapeHtml(custNameById(c.customerId))} · ${money(c.amount)}</div>
                          <div class="row-meta">${c.bags || 0} bags · ${c.date || ''}${c.explanation ? ` · ${escapeHtml(c.explanation)}` : ''}</div>
                        </div>
                        <span class="pill ${cls}">${escapeHtml(c.status || 'pending')}</span>
                      </div>`;
                    })
                    .join('')
                : '<div class="empty-state">No credit sales logged by you yet.</div>'
            }
          </div>
        </div>
      </div>
    `;

    function wire(el) {
      el.querySelector('#fldLogCreditSale')?.addEventListener('click', () => setTab('sell'));
      el.querySelectorAll('[data-pick-debtor]').forEach((b) => {
        b.addEventListener('click', () => {
          const sel = el.querySelector('#crPayCust');
          const amt = el.querySelector('#crPayAmt');
          if (sel) sel.value = b.dataset.pickDebtor;
          if (amt) amt.value = b.dataset.pickAmt;
          sel?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          amt?.focus();
        });
      });
      wirePaymentForm(el, role, mySlug);
    }

    return { html, wire };
  }

  // ----- MANAGER & OWNER CREDIT CONTROL ROOM -----
  const pending = state.credits.filter((c) => c.status === 'pending').sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const pendingPayments = state.payments.filter((p) => p.status === 'pending').sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const pendingPayTotal = pendingPayments.reduce((a, p) => a + (Number(p.amount) || 0), 0);

  const html = `
    <div class="page-head">
      <div>
        <h2>Credit Control</h2>
        <div class="page-sub">Approve field credit sales &amp; acknowledge field credit payment collections before balances update</div>
      </div>
      <span class="pill ${pending.length + pendingPayments.length ? 'warn' : 'good'}">${pending.length + pendingPayments.length} pending action${pending.length + pendingPayments.length === 1 ? '' : 's'}</span>
    </div>

    <div class="grid-4" style="margin-bottom:20px">
      <div class="kpi-card">
        <div class="kpi-label">Pending Review</div>
        <div class="kpi-value ${pending.length + pendingPayments.length ? 'warn' : 'good'}">${pending.length + pendingPayments.length}</div>
        <div class="kpi-sub">${pending.length} credit · ${pendingPayments.length} payment${pendingPayments.length === 1 ? '' : 's'} (${money(pendingPayTotal)})</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Outstanding</div>
        <div class="kpi-value ${aging.totalOutstanding > 0 ? 'bad' : 'good'}">${money(aging.totalOutstanding)}</div>
        <div class="kpi-sub">${aging.owingList.length} customer(s) owing</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Overdue (&gt;7 days)</div>
        <div class="kpi-value ${aging.overdueAmount > 0 ? 'bad' : 'good'}">${money(aging.overdueAmount)}</div>
        <div class="kpi-sub">Oldest: ${aging.oldestDays} day${aging.oldestDays === 1 ? '' : 's'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Aging (<span class="c-age-fresh">0–7d</span> / <span class="c-age-mid">8–30d</span> / <span class="c-age-late">30d+</span>)</div>
        <div class="tag-row" style="flex-direction:column;align-items:flex-start;gap:6px;margin-top:8px">
          <span class="mtag cash">${money(aging.buckets.d0_7)} (0–7d)</span>
          <span class="mtag momo">${money(aging.buckets.d8_30)} (8–30d)</span>
          <span class="mtag damage">${money(aging.buckets.d30p)} (30d+)</span>
        </div>
      </div>
    </div>

    ${
      pendingPayments.length
        ? `<div class="card" style="border-color:var(--warn-border);background:linear-gradient(180deg, var(--surface) 0%, var(--warn-bg) 220%)">
            <div class="card-head">
              <h3 style="color:var(--warn)">${icon('money', 18)} Reported Field Credit Payments — Awaiting Acknowledgement</h3>
              <span class="pill warn">${pendingPayments.length} · ${money(pendingPayTotal)}</span>
            </div>
            <div class="small" style="margin-bottom:12px">Field staff reported collecting these credit repayments. Confirm receipt here (or during end-of-day trip reconciliation in <strong>Trips</strong>) to update customer balances and Cash/MoMo totals.</div>
            <div class="list">
              ${pendingPayments
                .map(
                  (p) => `<div class="list-row stack">
                    <div class="row-main">
                      <div class="row-title">${escapeHtml(custNameById(p.customerId))} · <span class="${p.method === 'momo' ? 'c-momo' : 'c-cash'}">${money(p.amount)}</span> <span class="mtag ${p.method === 'momo' ? 'momo' : 'cash'}">${p.method === 'momo' ? 'MoMo' : 'Cash'}</span></div>
                      <div class="row-meta">Reported by <strong>${escapeHtml(collectorLabel(p))}</strong> · ${new Date(p.ts || Date.now()).toLocaleDateString()} ${fmtTime(p.ts)}${p.note ? ` · ${escapeHtml(p.note)}` : ''}</div>
                    </div>
                    <div class="btn-row" style="margin-top:4px">
                      <button type="button" class="btn btn-sm btn-good" data-pay-ack="${escapeHtml(p.id)}">${icon('check', 14)} Acknowledge Received</button>
                      <button type="button" class="btn btn-sm btn-danger" data-pay-rej="${escapeHtml(p.id)}">Reject</button>
                    </div>
                  </div>`
                )
                .join('')}
            </div>
          </div>`
        : ''
    }

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h3>${icon('alert', 17)} Pending Credit Review</h3>
          <span class="pill ${pending.length ? 'warn' : 'good'}">${pending.length}</span>
        </div>
        <div class="list">
          ${
            pending.length
              ? pending
                  .map(
                    (c) => `<div class="list-row stack">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(custNameById(c.customerId))} · ${money(c.amount)}</div>
                        <div class="row-meta">${c.bags || 0} bags @ ${money(c.pricePerBag || 0)} · Sold by <strong>${escapeHtml(c.employeeName || '—')}</strong> · ${c.date || ''} ${fmtTime(c.ts)}</div>
                        ${c.explanation ? `<div class="row-meta">Note: ${escapeHtml(c.explanation)}</div>` : ''}
                      </div>
                      <div class="btn-row" style="margin-top:4px">
                        <button type="button" class="btn btn-sm btn-good" data-cr-approve="${escapeHtml(c.id)}">${icon('check', 14)} Approve</button>
                        <button type="button" class="btn btn-sm btn-danger" data-cr-reject="${escapeHtml(c.id)}">Reject</button>
                      </div>
                    </div>`
                  )
                  .join('')
              : '<div class="empty-state">No credit sales awaiting review.</div>'
          }
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>${icon('credit', 17)} Customers Owing</h3>
          <span class="pill">${aging.owingList.length}</span>
        </div>
        <div class="list">
          ${
            aging.owingList.length
              ? aging.owingList
                  .slice(0, 35)
                  .map(
                    (x) => `<div class="list-row">
                      <div class="row-main">
                        <div class="row-title">${escapeHtml(x.customer.name)} ${x.oldestDays > 7 ? `<span class="pill bad">${x.oldestDays}d old</span>` : `<span class="pill">${x.oldestDays}d</span>`}</div>
                        <div class="row-meta">${escapeHtml(x.customer.phone || 'No phone')} · ${escapeHtml(x.customer.area || '')}</div>
                      </div>
                      <div class="row-right">
                        <div class="amount bad">${money(x.balance)}</div>
                        <button type="button" class="btn btn-sm mt-8" data-cr-settle="${escapeHtml(x.customer.id)}">Paid in full</button>
                      </div>
                    </div>`
                  )
                  .join('')
              : '<div class="empty-state">No outstanding customer balances.</div>'
          }
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>${icon('money', 18)} Record Customer Payment</h3></div>
      <div class="form-row">
        <div>
          <label for="crPayCust">Customer</label>
          <select id="crPayCust">
            <option value="">Select owing customer…</option>
            ${aging.owingList.map((x) => `<option value="${escapeHtml(x.customer.id)}">${escapeHtml(x.customer.name)} — ${money(x.balance)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label for="crPayAmt">Amount received (GH₵)</label>
          <input id="crPayAmt" type="number" min="0.5" step="0.5" inputmode="decimal" placeholder="0.00">
        </div>
      </div>
      <div class="form-row">
        <div>
          <label for="crPayMethod">Payment method</label>
          <select id="crPayMethod">
            <option value="cash">Cash</option>
            <option value="momo">MoMo (company line)</option>
          </select>
        </div>
        <div>
          <label for="crPayNote">Note (optional)</label>
          <input id="crPayNote" type="text" placeholder="e.g. Partial settlement">
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-primary" id="crPayBtn">Record Payment</button>
      </div>
    </div>

    ${renderFindCustomerCreditCard()}
  `;

  function wire(el) {
    // Acknowledge or reject field-reported credit payment collections (Manager / Owner only)
    el.querySelectorAll('[data-pay-ack]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        const pid = b.dataset.payAck;
        const pay = state.payments.find((x) => x.id === pid);
        if (!pay) return;
        if (
          !confirm(
            `Acknowledge receiving ${money(pay.amount)} (${pay.method === 'momo' ? 'MoMo' : 'Cash'}) collected from ${custNameById(pay.customerId)} by ${collectorLabel(pay)}?\n\nThis will reduce the customer's owed balance.`
          )
        ) {
          return;
        }
        b.disabled = true;
        try {
          const ackTag = `[Acknowledged by ${state.user?.name || role}]`;
          const nextNote = pay.note ? `${pay.note} ${ackTag}` : ackTag;
          await state.db.update(TABLES.customerPayments, pid, {
            status: 'approved',
            note: nextNote,
          });
          await logAudit('acknowledge_credit_payment', 'customer_payments', pid, {
            customerId: pay.customerId,
            amount: pay.amount,
            method: pay.method,
            collector: collectorLabel(pay),
          });
          state.ownerRangeData = null;
          showToast('Credit payment acknowledged — customer balance updated');
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-pay-rej]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        const pid = b.dataset.payRej;
        const pay = state.payments.find((x) => x.id === pid);
        if (!pay) return;
        const reason = prompt('Reason for rejecting this reported payment (logged for audit):');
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

    el.querySelectorAll('[data-cr-approve]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        const cid = b.dataset.crApprove;
        const credit = state.credits.find((x) => x.id === cid);
        if (!credit) return;
        b.disabled = true;
        try {
          await state.db.update(TABLES.creditTransactions, cid, {
            status: 'approved',
            reviewedBy: role,
            reviewedByName: state.user?.name || role,
            reviewedAt: Date.now(),
          });
          if (credit.sourceSaleId) {
            await state.db.update(
              TABLES.daySales,
              credit.sourceSaleId,
              { creditStatus: 'approved' },
              credit.date ? `day=eq.${encodeURIComponent(credit.date)}` : ''
            );
          }
          if (credit.customerId) {
            const cust = state.customers.find((c) => c.id === credit.customerId);
            if (cust && cust.status === 'pending') {
              await state.db.update(TABLES.customers, credit.customerId, {
                status: 'active',
                approvedBy: state.user?.name || role,
                approvedAt: Date.now(),
              });
            }
          }
          await logAudit('approve_credit', 'credit_transactions', cid, { customerId: credit.customerId, amount: credit.amount });
          state.ownerRangeData = null;
          showToast('Credit approved — added to customer balance');
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-cr-reject]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        const cid = b.dataset.crReject;
        const credit = state.credits.find((x) => x.id === cid);
        if (!credit) return;
        const reason = prompt('Reason for rejecting this credit sale (logged for audit):') || 'Rejected by supervisor';
        b.disabled = true;
        try {
          await state.db.update(TABLES.creditTransactions, cid, {
            status: 'rejected',
            reviewedBy: role,
            reviewedByName: state.user?.name || role,
            reviewedAt: Date.now(),
            explanation: reason,
          });
          if (credit.sourceSaleId) {
            await state.db.update(
              TABLES.daySales,
              credit.sourceSaleId,
              { creditStatus: 'rejected' },
              credit.date ? `day=eq.${encodeURIComponent(credit.date)}` : ''
            );
          }
          await logAudit('reject_credit', 'credit_transactions', cid, { customerId: credit.customerId, amount: credit.amount, reason });
          state.ownerRangeData = null;
          showToast('Credit rejected & flagged on linked sale');
          await refreshCoreData({ silent: true });
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    el.querySelectorAll('[data-cr-settle]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!PERMS.canApproveCredit(role) || b.disabled) return;
        const cust = state.customers.find((c) => c.id === b.dataset.crSettle);
        if (!cust) return;
        const bal = computeCustomerBalance(cust.id, state.credits, state.payments);
        if (bal <= 0) return;
        if (!confirm(`Record FULL CASH settlement of ${money(bal)} from ${cust.name}?`)) return;
        b.disabled = true;
        try {
          await recordPaymentWithOfflineSupport({
            type: 'payment',
            customerId: cust.id,
            amount: bal,
            method: 'cash',
            note: 'Full settlement',
            receivedBy: role,
            receivedByName: state.user?.name || role,
            status: 'approved',
            ts: Date.now(),
          });
          showToast(`Balance settled: ${cust.name}`);
        } catch (err) {
          b.disabled = false;
          showToast(describeDbError(err));
        }
      });
    });

    wirePaymentForm(el, role, mySlug);
    wireFindCustomerCredit(el);
  }

  return { html, wire };
}

function wirePaymentForm(el, role, mySlug) {
  const payBtn = el.querySelector('#crPayBtn');
  payBtn?.addEventListener('click', async () => {
    if (payBtn.disabled) return;
    const cid = el.querySelector('#crPayCust')?.value;
    const amt = Number(el.querySelector('#crPayAmt')?.value);
    const method = el.querySelector('#crPayMethod')?.value || 'cash';
    const note = (el.querySelector('#crPayNote')?.value || '').trim();
    if (!cid || !amt || amt <= 0) return showToast('Select a customer and enter payment amount');
    const cust = state.customers.find((c) => c.id === cid);
    const isEmployee = role === 'employee';
    const confirmMsg = isEmployee
      ? `Report collecting ${money(amt)} (${method === 'momo' ? 'MoMo' : 'Cash'}) from ${cust?.name || 'customer'}?\n\nThis will show as Pending until the Manager/Owner acknowledges receiving it.`
      : `Record ${money(amt)} (${method === 'momo' ? 'MoMo' : 'Cash'}) from ${cust?.name || 'customer'}?`;
    if (!confirm(confirmMsg)) return;

    const myTrip = isEmployee
      ? state.allTrips.find(
          (t) => t.date === state.currentDate && t.status === 'active' && slugify(t.employeeName || t.employeeId || '') === mySlug
        )
      : null;

    payBtn.disabled = true;
    try {
      const res = await recordPaymentWithOfflineSupport({
        type: 'payment',
        customerId: cid,
        amount: amt,
        method,
        note: note || (isEmployee ? 'Collected on route (pending acknowledgement)' : 'Debt repayment'),
        receivedBy: role,
        receivedByName: state.user?.name || role,
        collectedById: mySlug || null,
        tripId: myTrip?.id || null,
        status: isEmployee ? 'pending' : 'approved',
        ts: Date.now(),
      });
      showToast(
        res.queued
          ? 'Saved offline — will sync automatically'
          : isEmployee
            ? 'Collection reported — awaits Manager/Owner acknowledgement'
            : 'Customer payment recorded'
      );
    } catch (err) {
      payBtn.disabled = false;
      showToast(describeDbError(err));
    }
  });
}
