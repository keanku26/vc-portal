/* =========================================================================
   Vintage Cool Ops — Production Application Entry Point
   * Clean Android + iOS / iPadOS PWA installation support.
   * Zero demo/dummy code — connects directly to live Supabase.
   ========================================================================= */

import { TABLES } from './api/supabase.js';
import { flushOfflineQueue, getOfflineQueue } from './api/offlineQueue.js';
import {
  canAccessTab,
  defaultTabFor,
  getSavedSession,
  normalizeRole,
  PERMS,
  pinHash,
  ROLE_TABS,
  roleLabel,
  saveSession,
} from './auth/session.js';
import { icon } from './icons.js';
import {
  effectiveRole,
  initStore,
  loadUsers,
  preserveInputsAndRender,
  refreshCoreData,
  setTab,
  startBackgroundSync,
  state,
  stopBackgroundSync,
  subscribe,
} from './state/store.js';
import { addDays, escapeHtml, fmtDateLabel, showToast, slugify, todayStr } from './utils.js';

import { renderOwnerOverview } from './views/ownerOverview.js';
import { renderManagerToday } from './views/managerToday.js';
import { renderProductionView } from './views/production.js';
import { renderStockModule } from './views/stock.js';
import { renderTripsModule } from './views/trips.js';
import { renderSalesModule } from './views/sales.js';
import { renderCreditModule } from './views/credit.js';
import { renderCustomersModule } from './views/customers.js';
import { renderExpensesModule } from './views/expenses.js';
import { renderProfitLossView } from './views/profitLoss.js';
import { renderFinanceModule } from './views/finance.js';
import { renderLedgerEntryModule } from './views/ledgerEntry.js';
import { renderAdminModule } from './views/admin.js';

/* ---------- Theme Toggle ---------- */
const THEME_KEY = 'vc_theme_v1';
function applySavedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
    else document.documentElement.removeAttribute('data-theme');
  } catch {
    // ignore
  }
}
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // ignore
  }
  showToast(next === 'dark' ? 'Dark theme' : 'Light theme');
}

/* ---------- 60-Second Idle Auto-Lock (Pocket-Tap Protection) ---------- */
function setupIdleLock() {
  const LOCK_MS = 60000;
  let timer = null;
  const ov = document.getElementById('idleLockOverlay');
  if (!ov) return;

  function reset() {
    clearTimeout(timer);
    if (!state.user) return;
    timer = setTimeout(() => {
      if (state.user) ov.style.display = 'flex';
    }, LOCK_MS);
  }

  ov.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    ov.style.display = 'none';
    reset();
  });

  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((ev) =>
    window.addEventListener(ev, reset, { passive: true })
  );
  reset();
}

/* ---------- Badge Counters ---------- */
function getTabBadge(tabKey, role) {
  const day = state.currentDate;
  if (tabKey === 'credit' && role !== 'employee') {
    const pendCr = state.credits.filter((c) => c.status === 'pending').length;
    const pendPay = state.payments.filter((p) => p.status === 'pending').length;
    return pendCr + pendPay;
  }
  if (tabKey === 'customers' && role !== 'employee') {
    return state.customers.filter((c) => c.status === 'pending').length;
  }
  if (tabKey === 'trips') {
    return state.allTrips.filter(
      (t) => t.date === day && (t.loadStatus === 'pending' || t.returnStatus === 'pending')
    ).length;
  }
  return 0;
}

/* ---------- Render Navigation & Role Chrome ---------- */
function renderChrome() {
  const role = effectiveRole();
  const tabs = ROLE_TABS[role] || ROLE_TABS.employee;
  if (!canAccessTab(role, state.activeTab)) {
    state.activeTab = defaultTabFor(role);
  }

  const userChip = document.getElementById('userChip');
  if (userChip) {
    userChip.textContent = state.user ? `${state.user.name} · ${roleLabel(state.user.role)}` : '—';
  }

  const syncPill = document.getElementById('syncPill');
  if (syncPill) {
    const qLen = getOfflineQueue().length;
    const isOffline = navigator.onLine === false;
    if (qLen > 0) {
      syncPill.style.display = 'inline-flex';
      syncPill.className = 'header-pill offline';
      syncPill.textContent = `${qLen} waiting to sync`;
    } else if (isOffline) {
      syncPill.style.display = 'inline-flex';
      syncPill.className = 'header-pill offline';
      syncPill.textContent = 'Offline mode';
    } else {
      syncPill.style.display = 'none';
    }
  }

  const switcher = document.getElementById('roleSwitcher');
  if (switcher) {
    const isActualOwner = state.user && state.user.role === 'owner';
    switcher.style.display = isActualOwner ? 'inline-flex' : 'none';
    switcher.querySelectorAll('[data-preview]').forEach((b) => {
      b.classList.toggle('active', b.dataset.preview === role);
    });
  }

  const dayStrip = document.getElementById('dayStrip');
  const dayInput = document.getElementById('dateInput');
  const dayBadge = document.getElementById('dayBadge');
  const nextDayBtn = document.getElementById('nextDayBtn');
  const todayResetBtn = document.getElementById('todayResetBtn');
  const today = todayStr();
  const isViewingToday = state.currentDate === today;

  if (dayStrip) {
    const showDateStrip =
      PERMS.canChangeDate(role) && !['overview', 'pl', 'customers', 'credit', 'ledger', 'admin'].includes(state.activeTab);
    dayStrip.style.display = showDateStrip ? 'flex' : 'none';
  }
  if (dayInput && document.activeElement !== dayInput && dayInput.value !== state.currentDate) {
    dayInput.value = state.currentDate;
  }
  if (dayInput) dayInput.max = today;
  if (dayBadge) {
    dayBadge.textContent = isViewingToday ? 'Today' : 'Past Day';
    dayBadge.className = `pill ${isViewingToday ? 'good' : 'warn'}`;
  }
  if (nextDayBtn) nextDayBtn.disabled = state.currentDate >= today;
  if (todayResetBtn) todayResetBtn.disabled = isViewingToday;

  let desktopMarkup = '';
  let mobileMarkup = '';
  tabs.forEach((t) => {
    const badge = getTabBadge(t.key, role);
    if (t.section) {
      desktopMarkup += `<div class="nav-section-lbl">${escapeHtml(t.section)}</div>`;
    }
    const btnHtml = `<button type="button" class="nav-item ${state.activeTab === t.key ? 'active' : ''}" data-nav="${t.key}">
      <span class="nav-icon">${icon(t.icon, 18)}</span>
      <span>${escapeHtml(t.label)}</span>
      ${badge ? `<span class="nav-badge">${badge}</span>` : ''}
    </button>`;
    desktopMarkup += btnHtml;
    mobileMarkup += btnHtml;
  });

  const desktopNav = document.getElementById('desktopNav');
  const mobileNav = document.getElementById('mobileNav');
  if (desktopNav) desktopNav.innerHTML = desktopMarkup;
  if (mobileNav) mobileNav.innerHTML = mobileMarkup;

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => setTab(btn.dataset.nav));
  });
}

/* ---------- Main View Router ---------- */
function renderActiveView() {
  if (!state.user) return;
  renderChrome();

  const container = document.getElementById('viewContainer');
  if (!container) return;

  const role = effectiveRole();
  const tab = state.activeTab;
  let result = { html: '', wire: () => {} };

  if (tab === 'overview' && role === 'owner') {
    result = renderOwnerOverview();
  } else if (tab === 'today' && role === 'manager') {
    result = renderManagerToday();
  } else if (tab === 'production') {
    result = renderProductionView();
  } else if (tab === 'stock') {
    result = renderStockModule();
  } else if (tab === 'trips') {
    result = renderTripsModule({ showSubTabs: true, parentTab: 'trips' });
  } else if (tab === 'my-trip') {
    result = renderTripsModule({ showSubTabs: false, parentTab: 'my-trip' });
  } else if (tab === 'sales' || tab === 'sell') {
    result = renderSalesModule();
  } else if (tab === 'credit') {
    result = renderCreditModule();
  } else if (tab === 'customers') {
    result = renderCustomersModule();
  } else if (tab === 'pl' && role === 'owner') {
    result = renderProfitLossView();
  } else if (tab === 'expenses') {
    result = renderExpensesModule();
  } else if (tab === 'money') {
    result = renderFinanceModule();
  } else if (tab === 'ledger') {
    result = renderLedgerEntryModule();
  } else if (tab === 'admin') {
    result = renderAdminModule();
  }

  preserveInputsAndRender(container, result.html, result.wire);
}

/* ---------- Auth Flow ---------- */
async function ensureEmployeeInRoster(user) {
  if (!user || !state.db || (user.role !== 'employee' && user.role !== 'production')) return;
  const slug = slugify(user.name || user.username);
  if (state.roster.some((e) => e.id === slug)) return;
  try {
    await state.db.upsert(TABLES.roster, slug, {
      name: user.name || user.username,
      role: user.role,
      active: true,
      createdAt: Date.now(),
    });
  } catch {
    // non-fatal
  }
}

async function enterApp(user) {
  state.user = { ...user, role: normalizeRole(user.role) };
  state.ownerPreview = null;
  state.currentDate = todayStr();
  state.activeTab = defaultTabFor(state.user.role);
  state.ownerRangeData = null;

  document.getElementById('loginScreen')?.classList.add('hidden');
  renderActiveView();
  await refreshCoreData({ silent: true });
  await ensureEmployeeInRoster(state.user);
  startBackgroundSync();
  setupIdleLock();
}

function showLogin() {
  stopBackgroundSync();
  document.getElementById('loginScreen')?.classList.remove('hidden');
  setTimeout(() => document.getElementById('loginUser')?.focus(), 120);
}

async function handleLogin() {
  const errEl = document.getElementById('loginError');
  const btn = document.getElementById('loginBtn');
  const uname = (document.getElementById('loginUser')?.value ?? '').trim().toLowerCase();
  const pin = (document.getElementById('loginPin')?.value ?? '').trim();

  if (errEl) errEl.textContent = '';
  if (!uname || !pin) {
    if (errEl) errEl.textContent = 'Enter your username and PIN.';
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Signing in…';
  }
  try {
    const users = await loadUsers();
    const found = users.find((u) => String(u.username || '').toLowerCase() === uname);
    const hash = await pinHash(uname, pin);
    if (!found || found.pinHash !== hash) {
      if (errEl) errEl.textContent = 'Wrong username or PIN.';
      return;
    }
    if (found.active === false) {
      if (errEl) errEl.textContent = 'This account is deactivated. Contact the Owner.';
      return;
    }
    const sessionUser = {
      username: found.username,
      name: found.name || found.username,
      role: normalizeRole(found.role),
      rawRole: found.role || 'employee',
    };
    saveSession(sessionUser);
    await enterApp(sessionUser);
    showToast(`Welcome, ${sessionUser.name}`);
  } catch {
    if (errEl) errEl.textContent = 'Connection problem — check internet and try again.';
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  }
}

function handleLogout() {
  saveSession(null);
  state.user = null;
  state.ownerPreview = null;
  stopBackgroundSync();
  window.location.reload();
}

/* ---------- Android + iOS / iPadOS PWA Install Support ---------- */
function setupPwa() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  const ua = navigator.userAgent || '';
  const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMacSafari = /macintosh/i.test(ua) && /safari/i.test(ua) && !/chrome|crios|edg|fxios/i.test(ua) && !isIOS;
  const isIOSSafari = isIOS && /safari/i.test(ua) && !/crios|fxios|edgios|opios|whatsapp|fbav|instagram/i.test(ua);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  let deferredPrompt = null;

  const syncBtns = () => {
    const show = !isStandalone && (!!deferredPrompt || isIOS || isMacSafari);
    ['installBtn', 'installBtnLogin'].forEach((id) => {
      const b = document.getElementById(id);
      if (b) b.style.display = show ? '' : 'none';
    });
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    syncBtns();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    syncBtns();
    showToast('VC Ops installed');
  });

  const modal = document.getElementById('iosInstallModal');
  const titleEl = document.getElementById('iosInstallTitle');
  const hintEl = document.getElementById('iosInstallHint');
  const stepsEl = document.getElementById('iosInstallSteps');

  function openAppleInstallGuide() {
    if (!modal || !stepsEl) return;
    if (isMacSafari) {
      if (titleEl) titleEl.textContent = 'Install VC Ops on Mac (Safari)';
      if (hintEl) hintEl.textContent = 'Add VC Ops directly to your Mac Dock:';
      stepsEl.innerHTML = [
        'In Safari, click <strong>File</strong> in the top menu bar (or click the <strong>Share</strong> icon in the toolbar).',
        'Select <strong>Add to Dock…</strong>',
        'Click <strong>Add</strong> — VC Ops will open as its own standalone Mac app.',
      ]
        .map((txt, i) => `<li><span class="step-num">${i + 1}</span><span>${txt}</span></li>`)
        .join('');
    } else if (!isIOSSafari) {
      if (titleEl) titleEl.textContent = 'Open in Safari to Install on iPhone / iPad';
      if (hintEl) hintEl.textContent = 'Apple only allows installing web apps from Safari (not inside WhatsApp or Chrome):';
      stepsEl.innerHTML = [
        'Copy this page link or tap the compass / <strong>Open in Safari</strong> button.',
        'In <strong>Safari</strong>, tap the <strong>Share</strong> button (square with upward arrow at the bottom/top bar).',
        'Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.',
      ]
        .map((txt, i) => `<li><span class="step-num">${i + 1}</span><span>${txt}</span></li>`)
        .join('');
    } else {
      if (titleEl) titleEl.textContent = 'Install VC Ops on iPhone / iPad';
      if (hintEl) hintEl.textContent = 'Add VC Ops to your Home Screen in 3 quick taps:';
      stepsEl.innerHTML = [
        'Tap the <strong>Share</strong> button (square with upward arrow) at the bottom of Safari.',
        'Scroll down the menu and tap <strong>Add to Home Screen</strong>.',
        'Tap <strong>Add</strong> in the top-right corner — VC Ops will launch fullscreen like a native app.',
      ]
        .map((txt, i) => `<li><span class="step-num">${i + 1}</span><span>${txt}</span></li>`)
        .join('');
    }
    modal.classList.add('open');
  }

  document.getElementById('iosInstallClose')?.addEventListener('click', () => modal?.classList.remove('open'));
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.remove('open');
  });

  ['installBtn', 'installBtnLogin'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        await deferredPrompt.userChoice;
        deferredPrompt = null;
        syncBtns();
      } else {
        openAppleInstallGuide();
      }
    });
  });

  syncBtns();
}

/* ---------- Boot ---------- */
async function boot() {
  applySavedTheme();
  await initStore();
  setupPwa();
  subscribe(renderActiveView);

  document.getElementById('loginBtn')?.addEventListener('click', handleLogin);
  ['loginUser', 'loginPin'].forEach((id) => {
    document.getElementById(id)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleLogin();
    });
  });
  document.getElementById('logoutBtn')?.addEventListener('click', handleLogout);
  document.getElementById('themeBtn')?.addEventListener('click', toggleTheme);

  document.getElementById('syncPill')?.addEventListener('click', async () => {
    const res = await flushOfflineQueue(state.db);
    state.offlineCount = res.remaining;
    showToast(res.flushed ? `Synced ${res.flushed} queued item(s)` : 'Still offline — entries remain safely queued');
    await refreshCoreData({ silent: true });
  });

  document.querySelectorAll('#roleSwitcher [data-preview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.user || state.user.role !== 'owner') return;
      state.ownerPreview = btn.dataset.preview;
      state.activeTab = defaultTabFor(state.ownerPreview);
      renderActiveView();
    });
  });

  async function changeOperationalDate(nextDate) {
    const role = effectiveRole();
    const today = todayStr();
    if (!PERMS.canChangeDate(role)) {
      state.currentDate = today;
      const inp = document.getElementById('dateInput');
      if (inp) inp.value = today;
      showToast("Field & Production staff log today's date only.");
      return;
    }
    const clamped = !nextDate || nextDate > today ? today : nextDate;
    state.currentDate = clamped;
    const inp = document.getElementById('dateInput');
    if (inp) inp.value = clamped;
    await refreshCoreData();
    showToast(`Viewing ${fmtDateLabel(clamped)}`);
  }

  const dateInputEl = document.getElementById('dateInput');
  dateInputEl?.addEventListener('click', () => {
    try {
      dateInputEl.showPicker?.();
    } catch {
      // Browser does not support programmatic showPicker — fall back to native input
    }
  });
  dateInputEl?.addEventListener('change', async (e) => {
    await changeOperationalDate(e.target.value);
  });

  document.getElementById('prevDayBtn')?.addEventListener('click', async () => {
    await changeOperationalDate(addDays(state.currentDate, -1));
  });

  document.getElementById('nextDayBtn')?.addEventListener('click', async () => {
    await changeOperationalDate(addDays(state.currentDate, 1));
  });

  document.getElementById('todayResetBtn')?.addEventListener('click', async () => {
    await changeOperationalDate(todayStr());
  });

  const saved = getSavedSession();
  if (saved) {
    await enterApp(saved);
    loadUsers()
      .then((users) => {
        if (!users || !users.length) return;
        const still = users.find((u) => String(u.username || '').toLowerCase() === String(saved.username).toLowerCase());
        if (!still || still.active === false) {
          showToast(still ? 'This account was deactivated.' : 'This account no longer exists.');
          setTimeout(handleLogout, 1200);
          return;
        }
        const nextRole = normalizeRole(still.role);
        if (still.name !== saved.name || nextRole !== saved.role) {
          const updated = { username: still.username, name: still.name || still.username, role: nextRole, rawRole: still.role };
          state.user = updated;
          saveSession(updated);
          renderActiveView();
        }
      })
      .catch(() => {});
  } else {
    showLogin();
  }
}

boot();
