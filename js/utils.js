/* =========================================================================
   Vintage Cool Ops — Shared Utilities, Date Math & Formatting
   ========================================================================= */

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function fmtDay(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function todayStr() {
  return fmtDay(new Date());
}

export function parseDay(str) {
  return new Date(`${str}T00:00:00`);
}

export function addDays(str, delta) {
  const d = parseDay(str);
  d.setDate(d.getDate() + delta);
  return fmtDay(d);
}

export function daysBetween(fromStr, toStr) {
  return Math.max(1, Math.round((parseDay(toStr) - parseDay(fromStr)) / 86400000) + 1);
}

export function fmtDateLabel(str) {
  if (!str) return '—';
  const d = parseDay(str);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtShortDate(str) {
  if (!str) return '—';
  const d = parseDay(str);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function timeAgo(ts) {
  if (!ts) return 'no sales yet';
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function money(n) {
  const val = Number(n) || 0;
  const sign = val < 0 ? '-' : '';
  const abs = Math.round(Math.abs(val) * 100) / 100;
  return `${sign}GH₵ ${abs.toLocaleString(undefined, { minimumFractionDigits: abs % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export function moneyPlain(n) {
  const val = Math.round((Number(n) || 0) * 100) / 100;
  return `GHS ${val.toFixed(2)}`;
}

export function fmtNum(n) {
  return (Math.round((Number(n) || 0) * 100) / 100).toLocaleString();
}

export function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str == null ? '' : String(str);
  return d.innerHTML;
}

export function slugify(name) {
  return (name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-+|-+$)/g, '') || 'employee';
}

export function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function anyNegative(...vals) {
  return vals.some((v) => typeof v === 'number' && !Number.isNaN(v) && v < 0);
}

/* ---------- Consistent Business Calendar Periods ----------
   Daily   : today
   Weekly  : Monday through Sunday (of current week)
   Monthly : 1st through last calendar day of current month
   SinceOct: Oct 1 of current year (or last year if currently Jan–Sep) through today
   YTD     : Jan 1 through today
------------------------------------------------------------ */
export function getWeekRange(refDay = todayStr()) {
  const d = parseDay(refDay);
  const dow = (d.getDay() + 6) % 7; // Monday = 0, Sunday = 6
  const start = new Date(d);
  start.setDate(d.getDate() - dow);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { from: fmtDay(start), to: fmtDay(end), asOf: refDay, label: 'This Week (Mon–Sun)' };
}

export function getMonthRange(refDay = todayStr()) {
  const d = parseDay(refDay);
  const start = new Date(d.getFullYear(), d.getMonth(), 1);
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const monthName = start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  return { from: fmtDay(start), to: fmtDay(end), asOf: refDay, label: monthName };
}

export function getYtdRange(refDay = todayStr()) {
  const d = parseDay(refDay);
  return { from: `${d.getFullYear()}-01-01`, to: refDay, asOf: refDay, label: `Year to Date (${d.getFullYear()})` };
}

export function getSinceOctRange(refDay = todayStr()) {
  const d = parseDay(refDay);
  const yr = d.getMonth() >= 9 ? d.getFullYear() : d.getFullYear() - 1;
  return { from: `${yr}-10-01`, to: refDay, asOf: refDay, label: `Since Oct ${yr}` };
}

export function getPeriodRange(periodKey, customFrom, customTo, refDay = todayStr()) {
  if (periodKey === 'today') {
    return { from: refDay, to: refDay, asOf: refDay, label: 'Today', isOngoing: true };
  }
  if (periodKey === 'week') {
    const r = getWeekRange(refDay);
    return { ...r, queryTo: refDay < r.to ? refDay : r.to, isOngoing: refDay <= r.to };
  }
  if (periodKey === 'month') {
    const r = getMonthRange(refDay);
    return { ...r, queryTo: refDay < r.to ? refDay : r.to, isOngoing: refDay <= r.to };
  }
  if (periodKey === 'oct') {
    const r = getSinceOctRange(refDay);
    return { ...r, queryTo: r.to, isOngoing: true };
  }
  if (periodKey === 'ytd') {
    const r = getYtdRange(refDay);
    return { ...r, queryTo: r.to, isOngoing: true };
  }
  if (periodKey === 'custom' && customFrom && customTo) {
    const f = customFrom <= customTo ? customFrom : customTo;
    const t = customFrom <= customTo ? customTo : customFrom;
    return { from: f, to: t, queryTo: t, asOf: refDay, label: `${fmtShortDate(f)} – ${fmtShortDate(t)}`, isOngoing: refDay >= f && refDay <= t };
  }
  const r = getMonthRange(refDay);
  return { ...r, queryTo: refDay < r.to ? refDay : r.to, isOngoing: true };
}

export function getPreviousPeriodRange(periodKey, range) {
  if (periodKey === 'month') {
    const curStart = parseDay(range.from);
    const prevStart = new Date(curStart.getFullYear(), curStart.getMonth() - 1, 1);
    const prevEnd = new Date(curStart.getFullYear(), curStart.getMonth(), 0);
    return {
      from: fmtDay(prevStart),
      to: fmtDay(prevEnd),
      label: prevStart.toLocaleDateString(undefined, { month: 'long' }),
    };
  }
  if (periodKey === 'week') {
    return {
      from: addDays(range.from, -7),
      to: addDays(range.from, -1),
      label: 'previous week',
    };
  }
  if (periodKey === 'ytd') {
    const y = Number(range.from.slice(0, 4)) - 1;
    return {
      from: `${y}-01-01`,
      to: `${y}${range.queryTo.slice(4)}`,
      label: `${y} YTD`,
    };
  }
  const qEnd = range.queryTo || range.to;
  const span = daysBetween(range.from, qEnd);
  const prevEnd = addDays(range.from, -1);
  const prevStart = addDays(prevEnd, -(span - 1));
  return {
    from: prevStart,
    to: prevEnd,
    label: periodKey === 'today' ? 'yesterday' : `previous ${span} days`,
  };
}

/* ---------- CSV & Clipboard Helpers ---------- */
export function downloadCsv(filename, rows) {
  const csv = rows
    .map((r) => r.map((v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function shareOrCopyText(title, text) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch {
      // User cancelled or share unsupported for desktop; fallback to clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return 'copied';
  }
}

/* ---------- Toast & 10-Second Undo Toast ---------- */
let toastTimer = null;

export function showToast(msg, duration = 2800) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  t.appendChild(span);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), duration);
}

export function showUndoToast(msg, onUndo, allowUndo = true) {
  if (!allowUndo) {
    showToast(msg);
    return;
  }
  const t = document.getElementById('toast');
  if (!t) return;
  t.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-undo';
  btn.textContent = 'Undo';
  btn.addEventListener('click', () => {
    clearTimeout(toastTimer);
    t.classList.remove('show');
    onUndo();
  });
  t.appendChild(span);
  t.appendChild(btn);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 10000);
}
