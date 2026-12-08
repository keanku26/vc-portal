/* =========================================================================
   Vintage Cool Ops — Paper Ledger / Backdate Historical Entry
   * Owner & Manager ONLY (e.g., Owner or Enam transcribing pre-pilot
     notebooks/ledgers so the Owner can see the full year's performance).
   * Field sellers & Production staff CANNOT access this screen and remain
     strictly locked to today's date.
   * Supports backdating:
       1. Sales (individual receipts or daily ledger totals)
       2. Truck Shipments / Loads & Returns
       3. Factory Production & Depot Damage
       4. Business Expenses
   ========================================================================= */

import { describeDbError, TABLES } from '../api/supabase.js';
import { PERMS } from '../auth/session.js';
import { downloadXlsxTemplate, normalizeExcelDate, parseCsvText, parseXlsxWorkbook } from '../excel.js';
import { icon } from '../icons.js';
import { getExpenseSegments } from '../state/metrics.js';
import { effectiveRole, logAudit, notify, refreshCoreData, state } from '../state/store.js';
import { addDays, escapeHtml, fmtDateLabel, fmtNum, money, showToast, slugify, todayStr } from '../utils.js';

let ledgerDate = addDays(todayStr(), -30);
let ledgerSection = 'sale'; // 'sale' | 'shipment' | 'production' | 'expense' | 'import'
let ledgerPrice = null;
let ledgerCustomPrice = false;
let ledgerPay = 'cash';
let ledgerExpDept = 'production';
let ledgerExpCat = null;
let ledgerExpMiscName = '';
let ledgerExpMethod = 'cash';
let recentEntries = [];

// Bulk Excel / CSV Import state
let importFileName = '';
let importCsvTarget = 'auto'; // 'auto' | 'sales' | 'production' | 'expenses' | 'shipments'
let importPreview = null; // { sales, production, expenses, shipments, errors, skippedExamples, overlapDates }
let importRunning = false;
let importProgressText = '';

function isMiscCat(cat) {
  return /^(misc|miscellaneous|other)$/i.test(String(cat || '').trim());
}

function normHeader(h) {
  return String(h || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function mapRowByHeaders(headers, row) {
  const obj = {};
  headers.forEach((h, i) => {
    const key = normHeader(h);
    if (key) obj[key] = row[i] != null ? String(row[i]).trim() : '';
  });
  return obj;
}

function pickField(obj, candidates) {
  for (const c of candidates) {
    if (obj[c] !== undefined && obj[c] !== '') return obj[c];
  }
  return '';
}

function toPosNum(v) {
  const cleaned = String(v ?? '').replace(/[,\s₵GHSghs]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function isExampleRow(obj, rawRow) {
  const noteVal = pickField(obj, ['notes', 'note', 'remarks', 'memo']);
  if (/\bexample\b/i.test(noteVal)) return true;
  if ((rawRow || []).some((cell) => /^\s*example\b/i.test(String(cell || '')))) return true;
  return false;
}

function detectSheetKind(sheetName, headers) {
  const nm = normHeader(sheetName);
  if (nm.includes('instruct') || nm.includes('readme') || nm.includes('guide')) return 'ignore';
  if (nm.includes('sale')) return 'sales';
  if (nm.includes('prod')) return 'production';
  if (nm.includes('expens')) return 'expenses';
  if (nm.includes('truck') || nm.includes('ship') || nm.includes('trip')) return 'shipments';

  const hs = headers.map(normHeader);
  if (hs.some((h) => h.includes('bags sold') || h.includes('price per bag'))) return 'sales';
  if (hs.some((h) => h.includes('bags produced'))) return 'production';
  if (hs.some((h) => h.includes('department') || h.includes('amount ghs') || h.includes('category'))) return 'expenses';
  if (hs.some((h) => h.includes('bags loaded'))) return 'shipments';
  return 'unknown';
}

function parseImportSheets(sheets, csvOverride = 'auto') {
  const out = {
    sales: [],
    production: [],
    expenses: [],
    shipments: [],
    errors: [],
    skippedExamples: 0,
    overlapDates: [],
  };
  const today = todayStr();
  const approvedPrices = (state.settings.prices || [7, 7.5, 8]).map(Number);

  sheets.forEach((sh) => {
    const rows = sh.rows || [];
    if (rows.length < 2) return;
    const headers = rows[0];
    const kind = csvOverride !== 'auto' && sheets.length === 1 ? csvOverride : detectSheetKind(sh.name, headers);
    if (kind === 'ignore' || kind === 'unknown') return;

    for (let i = 1; i < rows.length; i++) {
      const raw = rows[i];
      const excelRowNum = i + 1;
      if (!raw || !raw.some((c) => String(c || '').trim() !== '')) continue;
      const obj = mapRowByHeaders(headers, raw);
      if (isExampleRow(obj, raw)) {
        out.skippedExamples += 1;
        continue;
      }

      const rawDate = pickField(obj, ['date', 'day']);
      const day = normalizeExcelDate(rawDate);
      if (!day) {
        out.errors.push(`${sh.name} Row ${excelRowNum}: Invalid or missing Date ("${rawDate || 'blank'}"). Use YYYY-MM-DD.`);
        continue;
      }
      if (day > today) {
        out.errors.push(`${sh.name} Row ${excelRowNum}: Future date "${day}" is not allowed for backdating.`);
        continue;
      }

      if (kind === 'sales') {
        const bags = toPosNum(pickField(obj, ['bags sold', 'bags', 'qty', 'quantity']));
        const price = toPosNum(pickField(obj, ['price per bag', 'price', 'unit price']));
        const payRaw = pickField(obj, ['payment type', 'payment', 'method', 'pay']).toLowerCase();
        const pay = payRaw.includes('momo') || payRaw.includes('mobile')
          ? 'momo'
          : payRaw.includes('credit')
            ? 'credit'
            : payRaw.includes('cash')
              ? 'cash'
              : '';
        const custName = pickField(obj, ['customer name', 'customer', 'client']);
        const seller = pickField(obj, ['seller driver', 'seller', 'driver', 'employee']) || 'Paper Ledger (Historical)';
        const free = toPosNum(pickField(obj, ['free bags', 'free']) || 0);
        const dmg = toPosNum(pickField(obj, ['damaged bags', 'damaged', 'replaced bags']) || 0);
        const area = pickField(obj, ['route area', 'route', 'area']) || '';
        const note = pickField(obj, ['notes', 'note']) || '';

        if (!Number.isFinite(bags) || bags <= 0) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Bags Sold must be greater than 0.`);
          continue;
        }
        if (!Number.isFinite(price) || price <= 0) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Price Per Bag must be greater than 0.`);
          continue;
        }
        if (!pay) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Payment Type must be cash, momo, or credit (got "${payRaw || 'blank'}").`);
          continue;
        }
        if (pay === 'credit' && !custName) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Credit sales require a Customer Name.`);
          continue;
        }
        if (free < 0 || dmg < 0 || Number.isNaN(free) || Number.isNaN(dmg)) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Free / Damaged bags must be 0 or higher.`);
          continue;
        }

        const amount = Math.round(bags * price * 100) / 100;
        out.sales.push({
          day,
          bags,
          pricePerBag: price,
          priceOverride: !approvedPrices.includes(price),
          amount,
          paymentType: pay,
          customerName: custName || null,
          employeeName: seller,
          freeBags: free || 0,
          damagedBags: dmg || 0,
          area: area || note || null,
          note,
        });
      } else if (kind === 'production') {
        const produced = toPosNum(pickField(obj, ['bags produced', 'produced', 'quantity', 'qty', 'bags']));
        const depotDmg = toPosNum(pickField(obj, ['depot damaged bags', 'depot damaged', 'damaged bags', 'damaged']) || 0);
        const note = pickField(obj, ['notes', 'note']) || 'Imported from Excel ledger';

        if ((!Number.isFinite(produced) || produced <= 0) && (!Number.isFinite(depotDmg) || depotDmg <= 0)) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Enter Bags Produced (or Depot Damaged Bags) > 0.`);
          continue;
        }
        if (produced < 0 || depotDmg < 0 || Number.isNaN(produced) || Number.isNaN(depotDmg)) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Production / Damaged counts cannot be negative.`);
          continue;
        }
        out.production.push({
          date: day,
          produced: produced || 0,
          depotDamaged: depotDmg || 0,
          note,
        });
      } else if (kind === 'expenses') {
        const deptRaw = pickField(obj, ['department', 'segment', 'dept']).toLowerCase();
        const dept = deptRaw.startsWith('prod') ? 'production' : deptRaw.startsWith('sale') ? 'sales' : '';
        const cat = pickField(obj, ['category', 'expense', 'item', 'name']);
        const amount = toPosNum(pickField(obj, ['amount ghs', 'amount', 'cost', 'total']));
        const payRaw = (pickField(obj, ['paid from', 'payment method', 'method', 'paid']) || 'cash').toLowerCase();
        const method = payRaw.includes('momo') ? 'momo' : payRaw.includes('bank') ? 'bank' : 'cash';
        const note = pickField(obj, ['notes', 'note']) || 'Imported from Excel ledger';

        if (!dept) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Department must be Production or Sales (got "${deptRaw || 'blank'}").`);
          continue;
        }
        if (!cat) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Missing Expense Category.`);
          continue;
        }
        if (!Number.isFinite(amount) || amount <= 0) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Amount (GHS) must be greater than 0.`);
          continue;
        }
        out.expenses.push({
          date: day,
          department: dept,
          category: cat,
          amount: Math.round(amount * 100) / 100,
          paymentMethod: method,
          note,
        });
      } else if (kind === 'shipments') {
        const driver = pickField(obj, ['driver name', 'driver', 'seller', 'employee']);
        const truck = pickField(obj, ['truck plate', 'truck', 'plate', 'vehicle']) || '';
        const area = pickField(obj, ['route area', 'route', 'area']) || '';
        const loaded = toPosNum(pickField(obj, ['bags loaded', 'loaded', 'bags']));
        const returned = toPosNum(pickField(obj, ['good bags returned', 'bags returned', 'returned']) || 0);
        const cashRet = toPosNum(pickField(obj, ['cash handed over ghs', 'cash returned', 'cash']) || 0);
        const note = pickField(obj, ['notes', 'note']) || 'Imported from Excel ledger';

        if (!driver) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Missing Driver Name.`);
          continue;
        }
        if (!Number.isFinite(loaded) || loaded <= 0) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Bags Loaded must be greater than 0.`);
          continue;
        }
        if (returned < 0 || cashRet < 0 || Number.isNaN(returned) || Number.isNaN(cashRet)) {
          out.errors.push(`${sh.name} Row ${excelRowNum}: Returned bags and cash cannot be negative.`);
          continue;
        }
        out.shipments.push({
          date: day,
          employeeName: driver,
          truckLabel: truck || null,
          area: area || null,
          bagsLoaded: loaded,
          bagsReturned: returned || 0,
          cashReturned: Math.round((cashRet || 0) * 100) / 100,
          note,
        });
      }
    }
  });

  // Check if any dates already exist in current Supabase trips or stock records
  const existingDates = new Set([
    ...(state.allTrips || []).map((t) => t.date).filter(Boolean),
    ...(state.allStockTx || []).map((x) => x.date).filter(Boolean),
  ]);
  const importDates = new Set([
    ...out.sales.map((x) => x.day),
    ...out.production.map((x) => x.date),
    ...out.expenses.map((x) => x.date),
    ...out.shipments.map((x) => x.date),
  ]);
  out.overlapDates = Array.from(importDates)
    .filter((d) => existingDates.has(d))
    .sort();

  return out;
}

export function renderLedgerEntryModule() {
  const role = effectiveRole();
  if (!PERMS.canChangeDate(role)) {
    return {
      html: '<div class="card"><div class="empty-state">Only the Owner and Manager can enter backdated paper ledger records.</div></div>',
      wire: () => {},
    };
  }

  const prices = state.settings.prices || [7, 7.5, 8];
  const categories = state.settings.expenseCategories || ['Fuel', 'Other'];
  const activeDrivers = state.roster.filter((e) => e.active !== false && e.role !== 'production');
  const activeRoutes = state.routes.filter((r) => r.active !== false);

  const dateBar = `
    <div class="card" style="border-color:color-mix(in srgb, var(--brand) 38%, var(--line))">
      <div class="card-head">
        <div>
          <h3>${icon('ledger', 18)} Paper Ledger Date</h3>
          <div class="small">Choose any past date from your paper book — use Prev / Next Day to key in page by page</div>
        </div>
        <span class="pill brand">${fmtDateLabel(ledgerDate)}</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn btn-sm" id="ldgPrevDay">← Prev Day</button>
        <input type="date" id="ldgDateInput" value="${escapeHtml(ledgerDate)}" max="${todayStr()}" style="width:auto;height:36px">
        <button type="button" class="btn btn-sm" id="ldgNextDay">Next Day →</button>
        <button type="button" class="btn btn-sm" id="ldgViewDayInApp">Inspect This Day's Records</button>
      </div>
    </div>
  `;

  const modeTabs = `
    <div class="subtabs">
      <button type="button" class="chip ${ledgerSection === 'import' ? 'active' : ''}" data-ldg-sec="import">${icon('download', 15)} Bulk Excel / CSV Import</button>
      <button type="button" class="chip ${ledgerSection === 'sale' ? 'active' : ''}" data-ldg-sec="sale">${icon('sales', 15)} Past Sale / Daily Total</button>
      <button type="button" class="chip ${ledgerSection === 'shipment' ? 'active' : ''}" data-ldg-sec="shipment">${icon('truck', 15)} Past Truck Shipment</button>
      <button type="button" class="chip ${ledgerSection === 'production' ? 'active' : ''}" data-ldg-sec="production">${icon('factory', 15)} Past Production</button>
      <button type="button" class="chip ${ledgerSection === 'expense' ? 'active' : ''}" data-ldg-sec="expense">${icon('expense', 15)} Past Expense</button>
    </div>
  `;

  let formHtml = '';
  if (ledgerSection === 'sale') {
    formHtml = `
      <div class="card">
        <div class="card-head">
          <h3>Backdate Sale / Daily Ledger Summary (${fmtDateLabel(ledgerDate)})</h3>
          <span class="pill">Updates YTD &amp; Monthly P&amp;L</span>
        </div>
        <div class="small" style="margin-bottom:10px">You can enter individual paper receipts OR a single daily total per payment method from your paper book.</div>

        <div class="form-row">
          <div>
            <label for="ldgSeller">Seller / Driver (optional)</label>
            <select id="ldgSeller">
              <option value="Paper Ledger (Historical)">Paper Ledger (Historical)</option>
              ${activeDrivers.map((e) => `<option value="${escapeHtml(e.name)}">${escapeHtml(e.name)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label for="ldgSaleRoute">Route / Area (optional)</label>
            <select id="ldgSaleRoute">
              <option value="">General / Not specified</option>
              ${activeRoutes.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}${r.area ? ` · ${escapeHtml(r.area)}` : ''}</option>`).join('')}
            </select>
          </div>
        </div>

        <label for="ldgBags">Bags sold</label>
        <input id="ldgBags" type="number" min="1" inputmode="numeric" placeholder="e.g. 420">

        <label>Price per bag</label>
        <div class="tap-grid" id="ldgPriceBtns">
          ${prices
            .map(
              (p) =>
                `<button type="button" class="tap-btn ${!ledgerCustomPrice && ledgerPrice === Number(p) ? 'sel' : ''}" data-ldg-price="${Number(p)}">GH₵ ${Number(p).toFixed(2).replace(/\.00$/, '.0')}</button>`
            )
            .join('')}
          <button type="button" class="tap-btn ${ledgerCustomPrice ? 'sel' : ''}" data-ldg-price="custom">Custom</button>
        </div>
        <div id="ldgCustomPriceWrap" style="display:${ledgerCustomPrice ? 'block' : 'none'};margin-top:8px">
          <input id="ldgCustomPrice" type="number" min="0.5" step="0.25" inputmode="decimal" placeholder="Enter historical price per bag (GH₵)" value="${ledgerCustomPrice && ledgerPrice ? ledgerPrice : ''}">
        </div>

        <label>Payment method</label>
        <div class="tap-grid" id="ldgPayBtns">
          <button type="button" class="tap-btn ${ledgerPay === 'cash' ? 'sel-dark' : ''}" data-ldg-pay="cash">💵 Cash</button>
          <button type="button" class="tap-btn ${ledgerPay === 'momo' ? 'sel-dark' : ''}" data-ldg-pay="momo">📱 MoMo</button>
          <button type="button" class="tap-btn ${ledgerPay === 'credit' ? 'sel-dark' : ''}" data-ldg-pay="credit">💳 Credit</button>
        </div>

        <div class="form-row">
          <div>
            <label for="ldgCust">Customer (required if Credit)</label>
            <input id="ldgCust" type="text" list="ldgCustList" placeholder="Optional for Cash/MoMo">
            <datalist id="ldgCustList">
              ${state.customers.filter((c) => c.status !== 'rejected').map((c) => `<option value="${escapeHtml(c.name)}">`).join('')}
            </datalist>
          </div>
          <div>
            <label for="ldgSaleNote">Ledger note (optional)</label>
            <input id="ldgSaleNote" type="text" placeholder="e.g. Page 14 daily cash total">
          </div>
        </div>

        <div class="form-row">
          <div><label for="ldgFree">Free bags</label><input id="ldgFree" type="number" min="0" inputmode="numeric" placeholder="0"></div>
          <div><label for="ldgDmg">Damaged bags</label><input id="ldgDmg" type="number" min="0" inputmode="numeric" placeholder="0"></div>
        </div>

        <div class="banner info mt-12" id="ldgTotalBox" style="display:none">
          <span>Backdated Sale Total</span>
          <strong id="ldgTotalVal" style="font-size:16px">GH₵ 0</strong>
        </div>

        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-full" id="ldgSaveSaleBtn">Save Backdated Sale</button>
        </div>
      </div>
    `;
  } else if (ledgerSection === 'shipment') {
    formHtml = `
      <div class="card">
        <div class="card-head">
          <h3>Backdate Truck Shipment / Load (${fmtDateLabel(ledgerDate)})</h3>
          <span class="pill">Confirmed Historical Trip</span>
        </div>
        <div class="small" style="margin-bottom:10px">Record a past truck load &amp; return from your paper dispatch book (separate from factory production).</div>
        <div class="form-row">
          <div>
            <label for="ldgShipEmp">Driver / Seller</label>
            <select id="ldgShipEmp">
              <option value="">Select driver…</option>
              ${activeDrivers.map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.name)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label for="ldgShipRoute">Route</label>
            <select id="ldgShipRoute">
              <option value="">Select route…</option>
              ${activeRoutes.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}${r.area ? ` · ${escapeHtml(r.area)}` : ''}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-row-3">
          <div><label for="ldgShipLoaded">Bags loaded onto truck</label><input id="ldgShipLoaded" type="number" min="1" inputmode="numeric" placeholder="e.g. 400"></div>
          <div><label for="ldgShipReturned">Unsold bags returned</label><input id="ldgShipReturned" type="number" min="0" inputmode="numeric" placeholder="e.g. 25"></div>
          <div><label for="ldgShipCash">Cash handed over (GH₵)</label><input id="ldgShipCash" type="number" min="0" step="0.5" inputmode="decimal" placeholder="e.g. 2800"></div>
        </div>
        <div class="form-row">
          <div><label for="ldgShipTruck">Truck label (optional)</label><input id="ldgShipTruck" type="text" placeholder="e.g. Truck 1"></div>
          <div><label for="ldgShipNote">Note (optional)</label><input id="ldgShipNote" type="text" placeholder="e.g. From March dispatch book"></div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-full" id="ldgSaveShipBtn">Save Backdated Shipment</button>
        </div>
      </div>
    `;
  } else if (ledgerSection === 'production') {
    formHtml = `
      <div class="card">
        <div class="card-head">
          <h3>Backdate Factory Production (${fmtDateLabel(ledgerDate)})</h3>
          <span class="pill good">Factory Output (Separate from Loading)</span>
        </div>
        <div class="small" style="margin-bottom:10px">Enter total bags produced in the factory on this date (e.g., 1,000 bags made even if only 400 were loaded onto trucks).</div>
        <div class="form-row">
          <div><label for="ldgProdQty">Total bags produced</label><input id="ldgProdQty" type="number" min="1" inputmode="numeric" placeholder="e.g. 1000"></div>
          <div><label for="ldgProdDmg">Depot damaged / burst bags (optional)</label><input id="ldgProdDmg" type="number" min="0" inputmode="numeric" placeholder="0"></div>
        </div>
        <label for="ldgProdNote">Ledger note (optional)</label>
        <input id="ldgProdNote" type="text" placeholder="e.g. From factory production book">
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-full" id="ldgSaveProdBtn">Save Backdated Production</button>
        </div>
      </div>
    `;
  } else if (ledgerSection === 'expense') {
    const segs = getExpenseSegments(state.settings);
    const segCats = segs[ledgerExpDept] || segs.sales;
    formHtml = `
      <div class="card">
        <div class="card-head">
          <h3>Backdate Business Expense (${fmtDateLabel(ledgerDate)})</h3>
          <span class="pill">Updates YTD &amp; Monthly P&amp;L</span>
        </div>
        <label>1. Department segment</label>
        <div class="tap-grid" id="ldgExpDeptBtns">
          <button type="button" class="tap-btn ${ledgerExpDept === 'production' ? 'sel' : ''}" data-ldg-dept="production">${icon('factory', 15)} Production</button>
          <button type="button" class="tap-btn ${ledgerExpDept === 'sales' ? 'sel' : ''}" data-ldg-dept="sales">${icon('truck', 15)} Sales</button>
        </div>
        <label>2. ${ledgerExpDept === 'production' ? 'Production' : 'Sales'} category</label>
        <div class="cat-grid" id="ldgExpCatBtns">
          ${segCats
            .map(
              (cat) =>
                `<button type="button" class="tap-btn ${ledgerExpCat === cat ? 'sel' : ''}" data-ldg-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`
            )
            .join('')}
        </div>
        <div id="ldgExpMiscWrap" style="display:${isMiscCat(ledgerExpCat) ? 'block' : 'none'};margin-top:10px">
          <label for="ldgExpMiscName">Specify expense name</label>
          <input id="ldgExpMiscName" type="text" value="${escapeHtml(ledgerExpMiscName)}" placeholder="${ledgerExpDept === 'production' ? 'e.g. Generator oil, Borehole chemical' : 'e.g. Toll fees, Truck wash'}">
        </div>
        <div class="form-row">
          <div><label for="ldgExpAmt">Amount (GH₵)</label><input id="ldgExpAmt" type="number" min="0.5" step="0.5" inputmode="decimal" placeholder="e.g. 450"></div>
          <div>
            <label>Paid from</label>
            <div class="tap-grid" id="ldgExpMethodBtns">
              <button type="button" class="tap-btn ${ledgerExpMethod === 'cash' ? 'sel-dark' : ''}" data-ldg-em="cash">Cash</button>
              <button type="button" class="tap-btn ${ledgerExpMethod === 'momo' ? 'sel-dark' : ''}" data-ldg-em="momo">MoMo</button>
              <button type="button" class="tap-btn ${ledgerExpMethod === 'bank' ? 'sel-dark' : ''}" data-ldg-em="bank">Bank</button>
            </div>
          </div>
        </div>
        <label for="ldgExpNote">Note / receipt reference</label>
        <input id="ldgExpNote" type="text" placeholder="e.g. March fuel receipt book">
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-full" id="ldgSaveExpBtn">Save Backdated Expense</button>
        </div>
      </div>
    `;
  }

  if (ledgerSection === 'import') {
    const p = importPreview;
    const totalValid = p ? p.sales.length + p.production.length + p.expenses.length + p.shipments.length : 0;
    const salesRev = p ? p.sales.reduce((a, x) => a + x.amount, 0) : 0;
    const salesBags = p ? p.sales.reduce((a, x) => a + x.bags, 0) : 0;
    const prodBags = p ? p.production.reduce((a, x) => a + x.produced, 0) : 0;
    const expTotal = p ? p.expenses.reduce((a, x) => a + x.amount, 0) : 0;

    const previewRows = p
      ? [
          ...p.sales.slice(0, 6).map((s) => ({
            type: 'Sales',
            cls: 'sold',
            date: s.day,
            detail: `${fmtNum(s.bags)} bags @ ${money(s.pricePerBag)} (${s.paymentType.toUpperCase()})${s.customerName ? ` · ${s.customerName}` : ''}`,
            value: money(s.amount),
          })),
          ...p.production.slice(0, 4).map((x) => ({
            type: 'Production',
            cls: 'prod',
            date: x.date,
            detail: `${fmtNum(x.produced)} produced${x.depotDamaged ? ` · ${fmtNum(x.depotDamaged)} depot dmg` : ''}`,
            value: `${fmtNum(x.produced)} bags`,
          })),
          ...p.expenses.slice(0, 4).map((e) => ({
            type: 'Expense',
            cls: 'owes',
            date: e.date,
            detail: `${e.department === 'production' ? 'Production' : 'Sales'}: ${e.category} (${e.paymentMethod.toUpperCase()})`,
            value: money(e.amount),
          })),
          ...p.shipments.slice(0, 4).map((t) => ({
            type: 'Shipment',
            cls: 'momo',
            date: t.date,
            detail: `${t.employeeName} · Loaded ${fmtNum(t.bagsLoaded)}, Returned ${fmtNum(t.bagsReturned)}`,
            value: money(t.cashReturned),
          })),
        ]
      : [];

    formHtml = `
      <div class="grid-2">
        <!-- Step 1: Download Excel Template -->
        <div class="card card-production">
          <div class="card-head">
            <h3>${icon('download', 18)} 1. Download Excel Template (.xlsx)</h3>
            <span class="pill good">Ready for Owner</span>
          </div>
          <div class="small" style="line-height:1.6;margin-bottom:12px">
            Send this official 5-tab Excel workbook to the Owner or Manager to fill out historical records from paper books:
          </div>
          <div class="list" style="margin-bottom:14px">
            <div class="list-row"><div class="row-main"><div class="row-title"><span class="mtag sold">Sales</span></div><div class="row-meta">Date · Bags Sold · Price Per Bag · Payment Type (cash/momo/credit) · Customer · Seller · Free · Damaged</div></div></div>
            <div class="list-row"><div class="row-main"><div class="row-title"><span class="mtag prod">Production</span></div><div class="row-meta">Date · Bags Produced · Depot Damaged Bags · Notes</div></div></div>
            <div class="list-row"><div class="row-main"><div class="row-title"><span class="mtag owes">Expenses</span></div><div class="row-meta">Date · Department (Production / Sales) · Category · Amount (GHS) · Paid From (cash/momo/bank)</div></div></div>
            <div class="list-row"><div class="row-main"><div class="row-title"><span class="mtag momo">Truck Shipments</span></div><div class="row-meta">Date · Driver Name · Truck/Plate · Route · Bags Loaded · Good Bags Returned · Cash Handed Over</div></div></div>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-full" id="ldgDlTemplateBtn">${icon('download', 15)} Download Vintage_Cool_Backdate_Template.xlsx</button>
          </div>
          <div class="card-note">Row 2 of every tab has a clearly marked <strong>EXAMPLE</strong> row — any row with EXAMPLE in Notes is automatically skipped during import.</div>
        </div>

        <!-- Step 2: Upload Filled Workbook -->
        <div class="card">
          <div class="card-head">
            <h3>${icon('ledger', 18)} 2. Upload Filled Excel (.xlsx) or CSV</h3>
            <span class="pill brand">Preview before saving</span>
          </div>
          <label for="ldgImportFile">Choose Excel (.xlsx) or CSV (.csv) file</label>
          <input id="ldgImportFile" type="file" accept=".xlsx,.csv" style="padding:10px;height:auto">

          <label for="ldgCsvTarget">If uploading a single-sheet .csv file</label>
          <select id="ldgCsvTarget">
            <option value="auto" ${importCsvTarget === 'auto' ? 'selected' : ''}>Auto-detect from column headers (Recommended)</option>
            <option value="sales" ${importCsvTarget === 'sales' ? 'selected' : ''}>Sales</option>
            <option value="production" ${importCsvTarget === 'production' ? 'selected' : ''}>Production</option>
            <option value="expenses" ${importCsvTarget === 'expenses' ? 'selected' : ''}>Expenses</option>
            <option value="shipments" ${importCsvTarget === 'shipments' ? 'selected' : ''}>Truck Shipments</option>
          </select>

          <div class="card-note">
            <strong>100% Safe Preview:</strong> Uploading a file only reads &amp; checks it in your browser. Nothing touches your live Supabase database until you inspect the summary below and click <strong>Import into Database</strong>.
          </div>
          ${importFileName ? `<div class="banner info mt-12"><span>Loaded file: <strong>${escapeHtml(importFileName)}</strong></span><button type="button" class="btn btn-sm" id="ldgClearImport">Clear</button></div>` : ''}
        </div>
      </div>

      ${
        p
          ? `<div class="card" style="border-color:color-mix(in srgb, var(--brand) 38%, var(--line))">
              <div class="card-head">
                <h3>${icon('check', 18)} 3. Import Preview &amp; Validation</h3>
                <span class="pill ${totalValid > 0 ? 'good' : 'warn'}">${totalValid} valid record${totalValid === 1 ? '' : 's'} ready</span>
              </div>

              <div class="grid-4" style="margin-bottom:16px">
                <div class="kpi-card">
                  <div class="kpi-label">Sales Rows</div>
                  <div class="kpi-value brand">${fmtNum(p.sales.length)}</div>
                  <div class="kpi-sub">${fmtNum(salesBags)} bags · ${money(salesRev)}</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-label">Production Rows</div>
                  <div class="kpi-value good">${fmtNum(p.production.length)}</div>
                  <div class="kpi-sub">${fmtNum(prodBags)} bags produced</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-label">Expense Rows</div>
                  <div class="kpi-value" style="color:var(--expense)">${fmtNum(p.expenses.length)}</div>
                  <div class="kpi-sub">${money(expTotal)} total</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-label">Truck Shipments</div>
                  <div class="kpi-value warn">${fmtNum(p.shipments.length)}</div>
                  <div class="kpi-sub">${p.skippedExamples ? `${p.skippedExamples} EXAMPLE row(s) skipped` : 'Historical truck logs'}</div>
                </div>
              </div>

              ${
                p.overlapDates.length
                  ? `<div class="banner warn">
                      <span>⚠️ Notice: <strong>${p.overlapDates.length} date(s)</strong> in this file already have trips or stock entries in Supabase (${escapeHtml(p.overlapDates.slice(0, 6).join(', '))}${p.overlapDates.length > 6 ? '…' : ''}). Double-check you are not importing the same dates twice.</span>
                    </div>`
                  : ''
              }

              ${
                p.errors.length
                  ? `<div class="banner bad" style="flex-direction:column;align-items:flex-start;gap:6px">
                      <strong>⚠️ ${p.errors.length} row issue${p.errors.length === 1 ? '' : 's'} found (skipped unless fixed in Excel):</strong>
                      <div style="font-size:12px;font-weight:500">${p.errors.slice(0, 12).map((e) => `• ${escapeHtml(e)}`).join('<br>')}${p.errors.length > 12 ? `<br>…and ${p.errors.length - 12} more` : ''}</div>
                    </div>`
                  : '<div class="banner good"><span>✅ All data rows passed validation with zero errors.</span></div>'
              }

              ${
                previewRows.length
                  ? `<div class="table-wrap" style="margin-bottom:16px"><table class="data-table">
                      <thead><tr><th>Type</th><th>Date</th><th>Summary</th><th class="num">Value</th></tr></thead>
                      <tbody>
                        ${previewRows
                          .map(
                            (r) => `<tr>
                            <td><span class="mtag ${r.cls}">${escapeHtml(r.type)}</span></td>
                            <td>${escapeHtml(r.date)}</td>
                            <td>${escapeHtml(r.detail)}</td>
                            <td class="num"><strong>${escapeHtml(r.value)}</strong></td>
                          </tr>`
                          )
                          .join('')}
                      </tbody>
                    </table></div>`
                  : ''
              }

              ${importProgressText ? `<div class="banner info"><span>${escapeHtml(importProgressText)}</span></div>` : ''}

              <div class="btn-row">
                <button type="button" class="btn btn-good btn-full" id="ldgRunImportBtn" ${totalValid === 0 || importRunning ? 'disabled' : ''}>
                  ${icon('check', 16)} ${importRunning ? 'Importing into Supabase…' : `Import ${totalValid} Valid Record${totalValid === 1 ? '' : 's'} into Database`}
                </button>
              </div>
            </div>`
          : ''
      }
    `;
  }

  const sessionLogHtml = `
    <div class="card">
      <div class="card-head">
        <h3>Entered in This Session (${recentEntries.length})</h3>
        ${recentEntries.length ? '<button type="button" class="btn btn-sm" id="ldgClearRecent">Clear list</button>' : ''}
      </div>
      <div class="list">
        ${
          recentEntries.length
            ? recentEntries
                .map(
                  (r) => `<div class="list-row">
                    <div class="row-main">
                      <div class="row-title">${escapeHtml(r.title)}</div>
                      <div class="row-meta">${escapeHtml(r.date)} · ${escapeHtml(r.meta)}</div>
                    </div>
                    <span class="pill good">Saved ✓</span>
                  </div>`
                )
                .join('')
            : '<div class="empty-state">Records you backdate from your paper ledger will appear here for easy double-checking.</div>'
        }
      </div>
    </div>
  `;

  const html = `
    <div class="page-head">
      <div>
        <h2>Paper Ledger &amp; Historical Entry</h2>
        <div class="page-sub">Key in pre-pilot sales, shipments, production &amp; expenses so the Owner's full-year view is complete</div>
      </div>
      <span class="pill brand">Owner / Manager Only</span>
    </div>
    ${ledgerSection === 'import' ? '' : dateBar}
    ${modeTabs}
    ${formHtml}
    ${sessionLogHtml}
  `;

  function wire(el) {
    el.querySelector('#ldgPrevDay')?.addEventListener('click', () => {
      ledgerDate = addDays(ledgerDate, -1);
      notify();
    });
    el.querySelector('#ldgNextDay')?.addEventListener('click', () => {
      const next = addDays(ledgerDate, 1);
      ledgerDate = next > todayStr() ? todayStr() : next;
      notify();
    });
    el.querySelector('#ldgDateInput')?.addEventListener('change', (e) => {
      if (e.target.value) {
        ledgerDate = e.target.value;
        notify();
      }
    });
    el.querySelector('#ldgViewDayInApp')?.addEventListener('click', async () => {
      state.currentDate = ledgerDate;
      await refreshCoreData();
      showToast(`Viewing operational day: ${fmtDateLabel(ledgerDate)}`);
    });

    el.querySelectorAll('[data-ldg-sec]').forEach((b) => {
      b.addEventListener('click', () => {
        ledgerSection = b.dataset.ldgSec;
        notify();
      });
    });

    el.querySelector('#ldgClearRecent')?.addEventListener('click', () => {
      recentEntries = [];
      notify();
    });

    // ----- Sale section wiring -----
    if (ledgerSection === 'sale') {
      const bagsEl = el.querySelector('#ldgBags');
      const customWrap = el.querySelector('#ldgCustomPriceWrap');
      const customInput = el.querySelector('#ldgCustomPrice');
      const totalBox = el.querySelector('#ldgTotalBox');
      const totalVal = el.querySelector('#ldgTotalVal');

      function updateTotal() {
        const b = Number(bagsEl?.value) || 0;
        const p = ledgerCustomPrice ? Number(customInput?.value) || 0 : ledgerPrice || 0;
        if (b > 0 && p > 0 && totalBox && totalVal) {
          totalBox.style.display = 'flex';
          totalVal.textContent = money(b * p);
        } else if (totalBox) {
          totalBox.style.display = 'none';
        }
      }

      el.querySelectorAll('#ldgPriceBtns button').forEach((b) => {
        b.addEventListener('click', () => {
          el.querySelectorAll('#ldgPriceBtns button').forEach((x) => x.classList.remove('sel'));
          b.classList.add('sel');
          if (b.dataset.ldgPrice === 'custom') {
            ledgerCustomPrice = true;
            ledgerPrice = Number(customInput?.value) || null;
            if (customWrap) customWrap.style.display = 'block';
            customInput?.focus();
          } else {
            ledgerCustomPrice = false;
            ledgerPrice = Number(b.dataset.ldgPrice);
            if (customWrap) customWrap.style.display = 'none';
          }
          updateTotal();
        });
      });

      el.querySelectorAll('#ldgPayBtns button').forEach((b) => {
        b.addEventListener('click', () => {
          el.querySelectorAll('#ldgPayBtns button').forEach((x) => x.classList.remove('sel-dark'));
          b.classList.add('sel-dark');
          ledgerPay = b.dataset.ldgPay;
        });
      });

      bagsEl?.addEventListener('input', updateTotal);
      customInput?.addEventListener('input', () => {
        ledgerPrice = Number(customInput.value) || null;
        updateTotal();
      });
      updateTotal();

      el.querySelector('#ldgSaveSaleBtn')?.addEventListener('click', async () => {
        const seller = el.querySelector('#ldgSeller')?.value || 'Paper Ledger (Historical)';
        const routeId = el.querySelector('#ldgSaleRoute')?.value || null;
        const routeObj = routeId ? state.routes.find((r) => r.id === routeId) : null;
        const bags = Number(bagsEl?.value);
        const price = ledgerCustomPrice ? Number(customInput?.value) : ledgerPrice;
        const custName = (el.querySelector('#ldgCust')?.value || '').trim();
        const note = (el.querySelector('#ldgSaleNote')?.value || '').trim();
        const free = Number(el.querySelector('#ldgFree')?.value) || 0;
        const dmg = Number(el.querySelector('#ldgDmg')?.value) || 0;

        if (!bags || bags <= 0) return showToast('Enter bags sold');
        if (!price || price <= 0) return showToast('Select or enter price per bag');

        const customer = custName
          ? state.customers.find((c) => (c.name || '').trim().toLowerCase() === custName.toLowerCase())
          : null;
        if (ledgerPay === 'credit' && !customer) {
          return showToast('For Credit, pick an existing customer (or add them in Customers first)');
        }

        const amount = Math.round(bags * price * 100) / 100;
        const ts = new Date(`${ledgerDate}T12:00:00`).getTime();
        if (!confirm(`Save backdated sale for ${fmtDateLabel(ledgerDate)}?\n\n${bags} bags × ${money(price)} = ${money(amount)} (${ledgerPay.toUpperCase()})`)) return;

        try {
          const sale = await state.db.insert(TABLES.daySales, {
            day: ledgerDate,
            product: 'sachet',
            bags,
            pricePerBag: price,
            priceOverride: ledgerCustomPrice,
            amount,
            paymentType: ledgerPay,
            creditStatus: ledgerPay === 'credit' ? 'approved' : null,
            customerId: customer?.id || null,
            customerName: customer?.name || custName || null,
            freeBags: free,
            damagedBags: dmg,
            employeeName: seller,
            routeId,
            area: routeObj?.area || note || null,
            ts,
          });
          if (ledgerPay === 'credit' && customer) {
            await state.db.insert(TABLES.creditTransactions, {
              customerId: customer.id,
              employeeName: seller,
              date: ledgerDate,
              bags,
              pricePerBag: price,
              amount,
              status: 'approved',
              reviewedBy: role,
              reviewedByName: state.user?.name || role,
              reviewedAt: Date.now(),
              explanation: note || 'Backdated from paper ledger',
              sourceSaleId: sale.id,
              ts,
            });
          }
          await logAudit('backdate_sale', 'day_sales', sale.id, { date: ledgerDate, bags, amount, paymentType: ledgerPay, note });
          recentEntries.unshift({
            date: ledgerDate,
            title: `Sale: ${fmtNum(bags)} bags · ${money(amount)} (${ledgerPay.toUpperCase()})`,
            meta: `${seller}${custName ? ` · ${custName}` : ''}${note ? ` · ${note}` : ''}`,
          });
          state.ownerRangeData = null;
          bagsEl.value = '';
          showToast(`Saved backdated sale for ${ledgerDate}`);
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    }

    // ----- Shipment section wiring -----
    if (ledgerSection === 'shipment') {
      el.querySelector('#ldgSaveShipBtn')?.addEventListener('click', async () => {
        const empId = el.querySelector('#ldgShipEmp')?.value;
        const routeId = el.querySelector('#ldgShipRoute')?.value;
        const loaded = Number(el.querySelector('#ldgShipLoaded')?.value);
        const returned = Number(el.querySelector('#ldgShipReturned')?.value || 0);
        const cashRet = Number(el.querySelector('#ldgShipCash')?.value || 0);
        const truckLabel = (el.querySelector('#ldgShipTruck')?.value || '').trim();
        const note = (el.querySelector('#ldgShipNote')?.value || '').trim();
        const emp = state.roster.find((e) => e.id === empId);
        if (!emp || !loaded || loaded <= 0) return showToast('Select driver and enter bags loaded');
        const ts = new Date(`${ledgerDate}T08:00:00`).getTime();
        if (!confirm(`Save backdated shipment for ${fmtDateLabel(ledgerDate)}?\n\n${emp.name}: Loaded ${loaded} bags, Returned ${returned} bags, Cash ${money(cashRet)}`)) return;
        try {
          const trip = await state.db.insert(TABLES.trips, {
            date: ledgerDate,
            employeeId: emp.id,
            employeeName: emp.name,
            routeId: routeId || null,
            truckLabel: truckLabel || null,
            bagsLoaded: loaded,
            loadStatus: 'confirmed',
            loadConfirmedBy: role,
            loadConfirmedByName: state.user?.name || role,
            loadConfirmedAt: Date.now(),
            bagsReturned: returned,
            cashReturned: cashRet,
            returnStatus: 'confirmed',
            returnConfirmedBy: role,
            returnConfirmedByName: state.user?.name || role,
            returnConfirmedAt: Date.now(),
            discrepancyNote: note || 'Backdated from paper ledger',
            status: 'ended',
            startedAt: ts,
            endedAt: ts + 8 * 3600000,
            startedBy: state.user?.name || role,
          });
          await logAudit('backdate_shipment', 'trips', trip.id, { date: ledgerDate, employee: emp.name, loaded, returned, cashRet });
          recentEntries.unshift({
            date: ledgerDate,
            title: `Shipment: ${emp.name} · Loaded ${fmtNum(loaded)} / Ret ${fmtNum(returned)}`,
            meta: `Cash ${money(cashRet)}${truckLabel ? ` · ${truckLabel}` : ''}`,
          });
          state.ownerRangeData = null;
          showToast(`Saved backdated shipment for ${ledgerDate}`);
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    }

    // ----- Production section wiring -----
    if (ledgerSection === 'production') {
      el.querySelector('#ldgSaveProdBtn')?.addEventListener('click', async () => {
        const qty = Number(el.querySelector('#ldgProdQty')?.value);
        const dmg = Number(el.querySelector('#ldgProdDmg')?.value || 0);
        const note = (el.querySelector('#ldgProdNote')?.value || '').trim();
        if (!qty || qty <= 0) return showToast('Enter bags produced');
        const ts = new Date(`${ledgerDate}T07:00:00`).getTime();
        if (!confirm(`Save backdated factory production for ${fmtDateLabel(ledgerDate)}: ${qty} bags${dmg ? ` (${dmg} damaged)` : ''}?`)) return;
        try {
          const stk = await state.db.insert(TABLES.stockTransactions, {
            type: 'production',
            quantity: qty,
            date: ledgerDate,
            note: note || 'Backdated from factory production ledger',
            recordedBy: role,
            recordedByName: state.user?.name || role,
            ts,
          });
          if (dmg > 0) {
            await state.db.insert(TABLES.stockTransactions, {
              type: 'damage',
              quantity: dmg,
              date: ledgerDate,
              note: note || 'Backdated depot damaged bags',
              recordedBy: role,
              recordedByName: state.user?.name || role,
              ts: ts + 60000,
            });
          }
          await logAudit('backdate_production', 'stock_transactions', stk.id, { date: ledgerDate, quantity: qty, damaged: dmg });
          recentEntries.unshift({
            date: ledgerDate,
            title: `Factory Production: ${fmtNum(qty)} bags`,
            meta: `${dmg ? `${dmg} damaged · ` : ''}${note || 'Paper ledger'}`,
          });
          state.ownerRangeData = null;
          showToast(`Saved backdated production for ${ledgerDate}`);
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    }

    // ----- Expense section wiring -----
    if (ledgerSection === 'expense') {
      el.querySelectorAll('[data-ldg-dept]').forEach((b) => {
        b.addEventListener('click', () => {
          ledgerExpDept = b.dataset.ldgDept;
          ledgerExpCat = null;
          ledgerExpMiscName = '';
          notify();
        });
      });
      const ldgMiscWrap = el.querySelector('#ldgExpMiscWrap');
      const ldgMiscInput = el.querySelector('#ldgExpMiscName');
      ldgMiscInput?.addEventListener('input', (e) => {
        ledgerExpMiscName = e.target.value;
      });
      el.querySelectorAll('#ldgExpCatBtns button').forEach((b) => {
        b.addEventListener('click', () => {
          el.querySelectorAll('#ldgExpCatBtns button').forEach((x) => x.classList.remove('sel'));
          b.classList.add('sel');
          ledgerExpCat = b.dataset.ldgCat;
          if (ldgMiscWrap) {
            const showMisc = isMiscCat(ledgerExpCat);
            ldgMiscWrap.style.display = showMisc ? 'block' : 'none';
            if (showMisc) ldgMiscInput?.focus();
          }
        });
      });
      el.querySelectorAll('#ldgExpMethodBtns button').forEach((b) => {
        b.addEventListener('click', () => {
          el.querySelectorAll('#ldgExpMethodBtns button').forEach((x) => x.classList.remove('sel-dark'));
          b.classList.add('sel-dark');
          ledgerExpMethod = b.dataset.ldgEm;
        });
      });
      el.querySelector('#ldgSaveExpBtn')?.addEventListener('click', async () => {
        const amt = Number(el.querySelector('#ldgExpAmt')?.value);
        const note = (el.querySelector('#ldgExpNote')?.value || '').trim();
        if (!ledgerExpCat) return showToast('Select an expense category');
        const finalCat = isMiscCat(ledgerExpCat) ? (ldgMiscInput?.value || '').trim() : ledgerExpCat;
        if (isMiscCat(ledgerExpCat) && !finalCat) {
          ldgMiscInput?.focus();
          return showToast('Please type what this Miscellaneous expense is for');
        }
        if (!amt || amt <= 0) return showToast('Enter expense amount');
        const ts = new Date(`${ledgerDate}T12:00:00`).getTime();
        const deptLbl = ledgerExpDept === 'production' ? 'Production' : 'Sales';
        if (!confirm(`Save backdated ${deptLbl} expense for ${fmtDateLabel(ledgerDate)}?\n\n${finalCat}: ${money(amt)} (${ledgerExpMethod.toUpperCase()})`)) return;
        try {
          const exp = await state.db.insert(TABLES.expenses, {
            date: ledgerDate,
            department: ledgerExpDept,
            category: `${deptLbl}: ${finalCat}`,
            amount: amt,
            paymentMethod: ledgerExpMethod,
            note: note || 'Backdated from paper ledger',
            recordedBy: role,
            recordedByName: state.user?.name || role,
            ts,
          });
          await logAudit('backdate_expense', 'expenses', exp.id, { date: ledgerDate, department: ledgerExpDept, category: finalCat, amount: amt });
          recentEntries.unshift({
            date: ledgerDate,
            title: `${deptLbl} Expense: ${finalCat} · ${money(amt)}`,
            meta: `${ledgerExpMethod.toUpperCase()}${note ? ` · ${note}` : ''}`,
          });
          if (ldgMiscInput) ldgMiscInput.value = '';
          ledgerExpMiscName = '';
          ledgerExpCat = null;
          state.ownerRangeData = null;
          showToast(`Saved backdated expense for ${ledgerDate}`);
          await refreshCoreData({ silent: true });
        } catch (err) {
          showToast(describeDbError(err));
        }
      });
    }

    // ----- Bulk Excel / CSV Import wiring -----
    if (ledgerSection === 'import') {
      el.querySelector('#ldgDlTemplateBtn')?.addEventListener('click', () => {
        downloadXlsxTemplate(state.settings);
        showToast('Downloaded Vintage_Cool_Backdate_Template.xlsx');
      });

      el.querySelector('#ldgCsvTarget')?.addEventListener('change', (e) => {
        importCsvTarget = e.target.value;
      });

      el.querySelector('#ldgClearImport')?.addEventListener('click', () => {
        importFileName = '';
        importPreview = null;
        importProgressText = '';
        notify();
      });

      el.querySelector('#ldgImportFile')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        importFileName = file.name;
        importProgressText = '';
        try {
          const lower = file.name.toLowerCase();
          let sheets = [];
          if (lower.endsWith('.xlsx')) {
            const buf = await file.arrayBuffer();
            sheets = await parseXlsxWorkbook(buf);
          } else if (lower.endsWith('.csv')) {
            const txt = await file.text();
            sheets = [{ name: file.name.replace(/\.csv$/i, ''), rows: parseCsvText(txt) }];
          } else {
            showToast('Please upload an .xlsx (Excel) or .csv file');
            return;
          }
          if (!sheets.length) {
            showToast('No readable data sheets found in file');
            return;
          }
          importPreview = parseImportSheets(sheets, importCsvTarget);
          const count =
            importPreview.sales.length +
            importPreview.production.length +
            importPreview.expenses.length +
            importPreview.shipments.length;
          showToast(count ? `Ready to import ${count} record(s)` : 'No valid data rows found — check errors below');
          notify();
        } catch (err) {
          importPreview = null;
          showToast(err?.message || 'Could not read Excel file — verify it is a valid .xlsx or .csv');
          notify();
        }
      });

      el.querySelector('#ldgRunImportBtn')?.addEventListener('click', async () => {
        if (!importPreview || importRunning) return;
        const p = importPreview;
        const total = p.sales.length + p.production.length + p.expenses.length + p.shipments.length;
        if (!total) return;

        if (
          !confirm(
            `Import ${total} historical records into live Supabase?\n\n` +
              `• Sales: ${p.sales.length}\n` +
              `• Production: ${p.production.length}\n` +
              `• Expenses: ${p.expenses.length}\n` +
              `• Truck Shipments: ${p.shipments.length}\n\n` +
              `Existing pilot records will NOT be overwritten.`
          )
        ) {
          return;
        }

        importRunning = true;
        let done = 0;
        let createdCustomers = 0;
        const custMap = new Map(
          (state.customers || [])
            .filter((c) => c.status !== 'rejected' && c.name)
            .map((c) => [c.name.trim().toLowerCase(), c])
        );

        const updateProgress = () => {
          importProgressText = `Importing ${done} of ${total} records into Supabase…`;
          const box = document.querySelector('#ldgRunImportBtn');
          if (box) box.textContent = importProgressText;
        };

        try {
          // 1. Sales (+ auto-create approved credit customer & credit_transaction if credit)
          for (const s of p.sales) {
            const ts = new Date(`${s.day}T12:00:00`).getTime();
            let customer = s.customerName ? custMap.get(s.customerName.trim().toLowerCase()) || null : null;
            if (!customer && s.paymentType === 'credit' && s.customerName) {
              const newCust = await state.db.insert(TABLES.customers, {
                name: s.customerName.trim(),
                phone: '',
                area: s.area || '',
                address: '',
                notes: 'Created via Excel historical import',
                status: 'approved',
                createdBy: state.user?.name || role,
                createdAt: Date.now(),
              });
              custMap.set(s.customerName.trim().toLowerCase(), newCust);
              customer = newCust;
              createdCustomers += 1;
            }
            const saleRow = await state.db.insert(TABLES.daySales, {
              day: s.day,
              product: 'sachet',
              bags: s.bags,
              pricePerBag: s.pricePerBag,
              priceOverride: s.priceOverride,
              amount: s.amount,
              paymentType: s.paymentType,
              creditStatus: s.paymentType === 'credit' ? 'approved' : null,
              customerId: customer?.id || null,
              customerName: customer?.name || s.customerName || null,
              freeBags: s.freeBags,
              damagedBags: s.damagedBags,
              employeeName: s.employeeName,
              routeId: null,
              area: s.area,
              ts,
            });
            if (s.paymentType === 'credit' && customer) {
              await state.db.insert(TABLES.creditTransactions, {
                customerId: customer.id,
                employeeName: s.employeeName,
                date: s.day,
                bags: s.bags,
                pricePerBag: s.pricePerBag,
                amount: s.amount,
                status: 'approved',
                sourceSaleId: saleRow.id,
                reviewedBy: role,
                reviewedByName: state.user?.name || role,
                explanation: s.note || 'Backdated via Excel import',
                ts,
              });
            }
            done += 1;
            if (done % 5 === 0 || done === total) updateProgress();
          }

          // 2. Production (+ optional depot damage)
          for (const x of p.production) {
            const ts = new Date(`${x.date}T12:00:00`).getTime();
            if (x.produced > 0) {
              await state.db.insert(TABLES.stockTransactions, {
                date: x.date,
                type: 'production',
                quantity: x.produced,
                recordedBy: state.user?.name || role,
                note: x.note,
                ts,
              });
            }
            if (x.depotDamaged > 0) {
              await state.db.insert(TABLES.stockTransactions, {
                date: x.date,
                type: 'damage',
                quantity: x.depotDamaged,
                recordedBy: state.user?.name || role,
                note: `Depot damage (${x.note})`,
                ts,
              });
            }
            done += 1;
            if (done % 5 === 0 || done === total) updateProgress();
          }

          // 3. Expenses
          for (const e of p.expenses) {
            const ts = new Date(`${e.date}T12:00:00`).getTime();
            const deptLbl = e.department === 'production' ? 'Production' : 'Sales';
            await state.db.insert(TABLES.expenses, {
              date: e.date,
              department: e.department,
              category: `${deptLbl}: ${e.category}`,
              amount: e.amount,
              paymentMethod: e.paymentMethod,
              note: e.note,
              recordedBy: role,
              recordedByName: state.user?.name || role,
              ts,
            });
            done += 1;
            if (done % 5 === 0 || done === total) updateProgress();
          }

          // 4. Truck Shipments
          for (const t of p.shipments) {
            const ts = new Date(`${t.date}T12:00:00`).getTime();
            await state.db.insert(TABLES.trips, {
              date: t.date,
              employeeId: slugify(t.employeeName),
              employeeName: t.employeeName,
              truckLabel: t.truckLabel,
              routeId: null,
              area: t.area,
              bagsLoaded: t.bagsLoaded,
              loadStatus: 'confirmed',
              loadConfirmedBy: role,
              loadConfirmedByName: state.user?.name || role,
              bagsReturned: t.bagsReturned,
              cashReturned: t.cashReturned,
              returnStatus: 'confirmed',
              returnConfirmedBy: role,
              returnConfirmedByName: state.user?.name || role,
              discrepancyNote: t.note,
              status: 'ended',
              startedAt: ts,
              endedAt: ts + 3600000,
            });
            done += 1;
            if (done % 5 === 0 || done === total) updateProgress();
          }

          await logAudit('bulk_excel_import', 'ledger', importFileName || 'excel', {
            file: importFileName,
            sales: p.sales.length,
            production: p.production.length,
            expenses: p.expenses.length,
            shipments: p.shipments.length,
            createdCustomers,
          });

          recentEntries.unshift({
            date: todayStr(),
            title: `Excel Import (${importFileName}): ${total} records`,
            meta: `Sales ${p.sales.length} · Production ${p.production.length} · Expenses ${p.expenses.length} · Shipments ${p.shipments.length}`,
          });

          importRunning = false;
          importProgressText = '';
          importPreview = null;
          importFileName = '';
          state.ownerRangeData = null;
          showToast(`Successfully imported ${total} records into Supabase!`);
          await refreshCoreData({ silent: true });
        } catch (err) {
          importRunning = false;
          importProgressText = `Stopped after ${done} of ${total} records: ${describeDbError(err)}`;
          showToast(describeDbError(err));
          notify();
        }
      });
    }
  }

  return { html, wire };
}
