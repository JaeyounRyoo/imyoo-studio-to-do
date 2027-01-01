// =========================================================================
// Imyoo Studio - js/utils.js (원본 100% 복원)
// =========================================================================
import { EXPENSE_FIELDS, FIRESTORE_SAFE_DOC_BYTES } from './config.js';
import { state, eventDatesCache, runtime } from './state.js';

export function withTimeout(promise, ms, label) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label || '요청'} 시간 초과`)), ms);
    })
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

export function sortEventsList(list) {
  return list.sort((a, b) => {
    const startA = String(a.eventStartDate || a.prepStartDate || '');
    const startB = String(b.eventStartDate || b.prepStartDate || '');
    const cmp = startB.localeCompare(startA);
    return cmp !== 0 ? cmp : (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
  });
}

export function setElementVisible(elOrId, visible, displayClasses = []) {
  const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
  if (!el) return;
  el.classList.toggle('hidden', !visible);
  for (let i = 0; i < displayClasses.length; i++) {
    el.classList.toggle(displayClasses[i], visible);
  }
}

export function closeAllModals() {
  [
    'new-event-modal',
    'admin-auth-modal',
    'admin-change-pw-modal',
    'staff-auth-modal',
    'admin-edit-log-modal',
    'admin-staff-pw-modal',
    'delete-event-confirm-modal',
    'unsaved-changes-modal',
    'director-delete-confirm-modal',
    'cloud-sync-modal'
  ].forEach(id => setElementVisible(id, false, ['flex']));
}

export function requireAdminAuth() {
  if (!state.adminAuthenticated) {
    showToast('관리자 인증이 필요합니다.', 'error');
    return false;
  }
  return true;
}

export function isAuthorizedForOrdersAndExpenses(ev) {
  if (!ev) return false;
  if (state.mode === 'admin') return state.adminAuthenticated;
  return Boolean(
    state.mode === 'staff' &&
    state.authenticatedStaffName &&
    isStaffDirectorInEvent(ev, state.authenticatedStaffName)
  );
}

export function readSpreadsheetWorkbook(file, arrayBuffer, options = {}) {
  const bytes = new Uint8Array(arrayBuffer);
  const isCsv = /\.csv$/i.test(file?.name || '') || file?.type === 'text/csv';
  if (!isCsv || typeof TextDecoder === 'undefined') {
    return { wb: XLSX.read(bytes, { type: 'array', ...options }), encoding: '' };
  }
  let text = '';
  let encoding = 'UTF-8';
  try {
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      text = new TextDecoder('utf-16le').decode(bytes);
      encoding = 'UTF-16LE';
    } else if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      text = new TextDecoder('utf-16be').decode(bytes);
      encoding = 'UTF-16BE';
    } else {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      encoding = 'UTF-8';
    }
  } catch (utfErr) {
    try {
      text = new TextDecoder('euc-kr').decode(bytes);
      encoding = 'CP949/EUC-KR';
    } catch (krErr) {
      return { wb: XLSX.read(bytes, { type: 'array', ...options }), encoding: '' };
    }
  }
  text = text.replace(/^\uFEFF/, '');
  return { wb: XLSX.read(text, { type: 'string', raw: true, ...options }), encoding };
}

export function sumWorkLogExpenses(log) {
  if (!log) return 0;
  let sum = 0;
  for (let i = 0; i < EXPENSE_FIELDS.length; i++) {
    sum += Number(log[EXPENSE_FIELDS[i]]) || 0;
  }
  return sum;
}

export function readExpenseFields(prefix, enabled = true) {
  const out = {};
  for (let i = 0; i < EXPENSE_FIELDS.length; i++) {
    const k = EXPENSE_FIELDS[i];
    out[k] = enabled ? parseFormattedNumber(document.getElementById(`${prefix}-${k}`)?.value) : 0;
  }
  return out;
}

export function fillExpenseFields(prefix, log) {
  for (let i = 0; i < EXPENSE_FIELDS.length; i++) {
    const k = EXPENSE_FIELDS[i];
    const el = document.getElementById(`${prefix}-${k}`);
    if (el) el.value = log?.[k] ? Number(log[k]).toLocaleString('ko-KR') : '';
  }
}

export function resetPasswordField(inputId, eyeId) {
  const inputEl = document.getElementById(inputId);
  const eyeEl = document.getElementById(eyeId);
  if (inputEl) {
    inputEl.value = '';
    inputEl.type = 'password';
  }
  if (eyeEl) {
    eyeEl.className = 'fa-solid fa-eye text-sm';
  }
}

export function validateEventDateRanges(prepStart, prepEnd, eventStart, eventEnd) {
  if (prepStart && prepEnd && prepStart > prepEnd) {
    return '행사준비 시작일이 종료일보다 늦습니다. 날짜를 확인해 주세요.';
  }
  if (eventStart && eventEnd && eventStart > eventEnd) {
    return '행사 시작일이 종료일보다 늦습니다. 날짜를 확인해 주세요.';
  }
  return '';
}

export function isQuantityChanged(ev, dateStr, rawVal) {
  const savedQty = Number(ev?.quantitiesByDate?.[dateStr] || 0);
  const trimmed = String(rawVal ?? '').trim();
  const curQty = trimmed === '' ? 0 : Math.max(0, parseInt(trimmed, 10) || 0);
  return curQty !== savedQty;
}

export function estimateFirestoreDocBytes(payload) {
  if (!payload || typeof payload !== 'object') return 0;
  const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const strBytes = (s) => {
    const str = String(s ?? '');
    if (enc) return enc.encode(str).length;
    return unescape(encodeURIComponent(str)).length;
  };
  const valueBytes = (v) => {
    if (v === null || v === undefined || typeof v === 'boolean') return 1;
    if (typeof v === 'number') return 8;
    if (typeof v === 'string') return strBytes(v) + 1;
    if (Array.isArray(v)) {
      let total = 4;
      for (let i = 0; i < v.length; i++) total += valueBytes(v[i]);
      return total;
    }
    if (typeof v === 'object') {
      let total = 4;
      const keys = Object.keys(v);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        total += strBytes(k) + 1 + valueBytes(v[k]);
      }
      return total;
    }
    return strBytes(v) + 1;
  };
  return valueBytes(payload) + 128;
}

export function checkFirestorePayloadSize(payload, label) {
  const bytes = estimateFirestoreDocBytes(payload);
  if (bytes > FIRESTORE_SAFE_DOC_BYTES) {
    const kbText = Math.ceil(bytes / 1024).toLocaleString('ko-KR');
    const limitKbText = Math.floor(FIRESTORE_SAFE_DOC_BYTES / 1024).toLocaleString('ko-KR');
    showToast(
      `${label} 용량이 저장 한도를 초과했습니다 (${kbText}KB / 권장 상한 ${limitKbText}KB). 불필요한 행·열을 줄인 뒤 다시 저장해 주세요.`,
      'error'
    );
    return false;
  }
  return true;
}

export function markLocalWrite() {
  runtime.lastLocalWriteAt = Date.now();
}

export function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  const bgClass = type === 'error'
    ? 'bg-red-600 text-white'
    : type === 'warning'
    ? 'bg-amber-600 text-white'
    : 'bg-slate-900 text-white';
  toast.className = `${bgClass} px-4 py-3 rounded-2xl shadow-lg text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition-all transform translate-y-2 opacity-0 pointer-events-auto`;
  const icon = document.createElement('i');
  icon.className = `fa-solid ${type === 'error' ? 'fa-circle-exclamation' : type === 'warning' ? 'fa-triangle-exclamation' : 'fa-circle-check text-emerald-400'}`;
  const span = document.createElement('span');
  span.textContent = String(message ?? '');
  toast.appendChild(icon);
  toast.appendChild(span);
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.remove('translate-y-2', 'opacity-0'));
  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function getLocalDateStr(dt = new Date()) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatCurrency(num) {
  return (Math.round(Number(num) || 0)).toLocaleString('ko-KR') + '원';
}

export function parseFormattedNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  const digits = String(val).replace(/[^\d]/g, '');
  return Number(digits) || 0;
}

export function formatCurrencyInput(inputEl) {
  if (!inputEl) return;
  const rawDigits = String(inputEl.value || '').replace(/[^\d]/g, '');
  inputEl.value = rawDigits ? Number(rawDigits).toLocaleString('ko-KR') : '';
  if (typeof window.updateWorklogSubmitButtonState === 'function') {
    window.updateWorklogSubmitButtonState();
  }
}

export const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

export function normalizeOrderNumberStr(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .trim()
    .replace(/−/g, '-')
    .replace(/^([+-]?)\s*[₩￦]\s*/, '$1')
    .replace(/\s*원$/, '')
    .replace(/,/g, '')
    .trim();
}

export function isStrictOrderNumber(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'number') return Number.isFinite(val);
  const cleaned = normalizeOrderNumberStr(val);
  return cleaned !== '' && STRICT_NUMBER_RE.test(cleaned);
}

export function parseOrderNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const cleaned = normalizeOrderNumberStr(val);
  if (!cleaned || !STRICT_NUMBER_RE.test(cleaned)) return 0;
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

export function formatOrderNumber(num) {
  const n = Number(num);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n - Math.round(n)) < 1e-6) return Math.round(n).toLocaleString('ko-KR');
  return Number(n.toFixed(2)).toLocaleString('ko-KR');
}

export function isEnteredQtyValue(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'number') return Number.isFinite(val);
  const s = String(val).trim().replace(/−/g, '-').replace(/,/g, '').trim();
  if (s === '') return false;
  return STRICT_NUMBER_RE.test(s);
}

export function indexToExcelCol(idx) {
  let n = idx + 1;
  let col = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

export function measureTextPixelWidth(text, fontStr) {
  const str = String(text ?? '');
  if (!str) return 0;
  try {
    if (!runtime.textMeasureCanvas) runtime.textMeasureCanvas = document.createElement('canvas');
    const ctx = runtime.textMeasureCanvas.getContext('2d');
    if (ctx) {
      ctx.font = fontStr;
      return ctx.measureText(str).width;
    }
  } catch (e) {}
  let approx = 0;
  for (let i = 0; i < str.length; i++) {
    approx += str.charCodeAt(i) > 255 ? 12 : 7;
  }
  return approx;
}

export function normalizeHeaderKey(str) {
  return String(str || '').replace(/\s+/g, '').toLowerCase();
}

export function normalizeRoleName(role) {
  return role === '파트너스' ? '파트너' : (role || '파트너');
}

export function getRoleOrder(role) {
  const r = normalizeRoleName(role);
  if (r === '디렉터') return 1;
  if (r === '파트너') return 2;
  if (r === '플로리스트') return 3;
  if (r === '일용직') return 4;
  return 5;
}

export function isUserActivelyEditingForm() {
  if (state.screenStep !== 'workspace') return false;
  if (Date.now() - runtime.lastLocalWriteAt < 1800) return false;
  if (state.ordersDirty || state.expensesDirty) return true;

  const active = document.activeElement;
  if (active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
    if (active.id === 'event-selector' || active.id === 'staff-user-select') return false;
    return true;
  }
  if (state.mode === 'admin' && state.adminTab === 'info') {
    const btn = document.getElementById('event-info-submit-btn');
    if (btn && !btn.disabled) return true;
  }
  if (state.mode === 'staff' && state.staffDirectorTab === 'work') {
    const btn = document.getElementById('staff-worklog-submit-btn');
    if (btn && !btn.disabled) return true;
  }
  return false;
}

export function populate24HourTimeSelects() {
  const hourIds = ['staff-start-hour', 'staff-end-hour', 'admin-edit-start-hour', 'admin-edit-end-hour'];
  const minIds = ['staff-start-min', 'staff-end-min', 'admin-edit-start-min', 'admin-edit-end-min'];

  let hourOpts = '<option value="">시</option>';
  for (let h = 0; h < 24; h++) {
    const hh = String(h).padStart(2, '0');
    hourOpts += `<option value="${hh}">${hh}시</option>`;
  }
  let minOpts = '<option value="">분</option>';
  for (let m = 0; m < 60; m += 10) {
    const mm = String(m).padStart(2, '0');
    minOpts += `<option value="${mm}">${mm}분</option>`;
  }
  hourIds.forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = hourOpts; });
  minIds.forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = minOpts; });
}

export function getCombinedTimeFromSelects(hourId, minId) {
  const h = document.getElementById(hourId)?.value || '';
  const m = document.getElementById(minId)?.value || '';
  return (!h || !m) ? '' : `${h}:${m}`;
}

export function isPartialTimeSelected(hourId, minId) {
  const h = document.getElementById(hourId)?.value || '';
  const m = document.getElementById(minId)?.value || '';
  return (Boolean(h) && !m) || (!h && Boolean(m));
}

export function setCombinedTimeToSelects(hourId, minId, timeStr) {
  const hEl = document.getElementById(hourId);
  const mEl = document.getElementById(minId);
  if (!hEl || !mEl) return;
  if (!timeStr || !timeStr.includes(':')) { hEl.value = ''; mEl.value = ''; return; }
  const [hh, mm] = timeStr.split(':');
  hEl.value = hh || '';
  mEl.value = mm || '';
}

export function isNextDayCheckout(startTime, endTime) {
  if (!startTime || !endTime) return false;
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  return (eh * 60 + em) < (sh * 60 + sm);
}

export function getWorkTimeBreakdown(startTime, endTime) {
  if (!startTime || !endTime) {
    return { totalHours: 0, breakHours: 0, netHours: 0, isNextDay: false };
  }
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const startMin = sh * 60 + sm;
  let endMin = eh * 60 + em;
  const isNextDay = endMin < startMin;
  if (isNextDay) endMin += 24 * 60;

  const totalHours = Math.max(0, (endMin - startMin) / 60);
  const breakHours = Math.floor(totalHours / 4) * 0.5;
  const netHours = Math.max(0, totalHours - breakHours);
  return { totalHours, breakHours, netHours, isNextDay };
}

export function calculateWorkedHours(startTime, endTime) {
  return getWorkTimeBreakdown(startTime, endTime).netHours;
}

export function getNightOverlapMinutes(segStart, segEnd) {
  if (segEnd <= segStart) return 0;
  let nightMin = 0;
  const startDay = Math.floor(segStart / 1440) - 1;
  const endDay = Math.floor(segEnd / 1440) + 1;
  for (let d = startDay; d <= endDay; d++) {
    const wStart = d * 1440 + 22 * 60;
    const wEnd = (d + 1) * 1440 + 6 * 60;
    const overlap = Math.min(segEnd, wEnd) - Math.max(segStart, wStart);
    if (overlap > 0) nightMin += overlap;
  }
  return nightMin;
}

export function calculateFloristPay(baseDailyRate, startTime, endTime) {
  const base = Number(baseDailyRate) || 0;
  if (!startTime || !endTime) {
    return { basePay: base, overtimeDayHours: 0, overtimeNightHours: 0, overtimePay: 0, totalPay: base, netHours: 0, breakHours: 0, totalHours: 0, isNextDay: false };
  }

  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const startMin = sh * 60 + sm;
  let endMin = eh * 60 + em;
  const isNextDay = endMin < startMin;
  if (isNextDay) endMin += 24 * 60;

  const totalMinutes = Math.max(0, endMin - startMin);
  const totalHours = totalMinutes / 60;
  const fullBlocks = Math.floor(totalMinutes / 240);
  const breakHours = fullBlocks * 0.5;
  const netHours = Math.max(0, totalHours - breakHours);

  const workSegments = [];
  let cursor = startMin;
  for (let b = 0; b < fullBlocks; b++) {
    workSegments.push([cursor, cursor + 210]);
    cursor += 240;
  }
  if (cursor < endMin) workSegments.push([cursor, endMin]);

  const BASE_WORK_MIN = 600;
  let accWorkMin = 0;
  let overtimeNightMin = 0;
  let overtimeOtherMin = 0;

  for (const [s, e] of workSegments) {
    const dur = e - s;
    if (accWorkMin + dur <= BASE_WORK_MIN) { accWorkMin += dur; continue; }
    const otStart = accWorkMin >= BASE_WORK_MIN ? s : s + (BASE_WORK_MIN - accWorkMin);
    accWorkMin += dur;
    const otDur = e - otStart;
    const nightMin = getNightOverlapMinutes(otStart, e);
    overtimeNightMin += nightMin;
    overtimeOtherMin += Math.max(0, otDur - nightMin);
  }

  const overtimePay = Math.round((overtimeNightMin * 15000 * 1.5) / 60);
  return {
    basePay: base,
    overtimeDayHours: overtimeOtherMin / 60,
    overtimeNightHours: overtimeNightMin / 60,
    overtimePay,
    totalPay: base + overtimePay,
    netHours,
    breakHours,
    totalHours,
    isNextDay
  };
}

export function needsTimeInputForEntry(entry) {
  if (!entry) return false;
  return entry.payType === '시급' || normalizeRoleName(entry.role) === '플로리스트';
}

export function calculateEntryLaborPay(entry, log) {
  if (!entry) return 0;
  const role = normalizeRoleName(entry.role);
  const rate = Number(entry.rate) || 0;
  if (role === '플로리스트') {
    return (log?.startTime && log?.endTime) ? calculateFloristPay(rate, log.startTime, log.endTime).totalPay : rate;
  }
  if (entry.payType === '시급') {
    return (log?.startTime && log?.endTime) ? Math.round(calculateWorkedHours(log.startTime, log.endTime) * rate) : 0;
  }
  return rate;
}

export function isNonSeoulLocation(location) {
  const trimmed = String(location || '').trim();
  return trimmed !== '' && !trimmed.includes('서울');
}

export function hasPerDiemForEntry(ev, entry) {
  if (!ev || !entry || !isNonSeoulLocation(ev.location)) return false;
  return normalizeRoleName(entry.role) !== '일용직' && entry.excludePerDiem !== true;
}

export function getAllEventDates(ev) {
  if (!ev) return [];
  const cacheKey = `${ev.prepStartDate || ''}|${ev.prepEndDate || ''}|${ev.eventStartDate || ''}|${ev.eventEndDate || ''}`;
  if (eventDatesCache.has(cacheKey)) return eventDatesCache.get(cacheKey);

  const datesMap = new Map();
  const addRange = (startStr, endStr, phaseLabel) => {
    if (!startStr) return;
    const start = new Date(startStr + 'T00:00:00');
    const end = endStr ? new Date(endStr + 'T00:00:00') : start;
    if (isNaN(start.getTime())) return;
    const finalEnd = isNaN(end.getTime()) || end < start ? start : end;
    let cur = new Date(start);
    let guard = 0;
    while (cur <= finalEnd && guard < 180) {
      const iso = getLocalDateStr(cur);
      const existing = datesMap.get(iso);
      if (existing) {
        if (!existing.includes(phaseLabel)) datesMap.set(iso, `${existing} · ${phaseLabel}`);
      } else {
        datesMap.set(iso, phaseLabel);
      }
      cur.setDate(cur.getDate() + 1);
      guard++;
    }
  };

  addRange(ev.prepStartDate, ev.prepEndDate, '행사준비');
  addRange(ev.eventStartDate, ev.eventEndDate, '본행사');

  const daysOfWeek = ['일', '월', '화', '수', '목', '금', '토'];
  const result = Array.from(datesMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, phase]) => ({ date, phase, label: `${date} (${daysOfWeek[new Date(date + 'T00:00:00').getDay()]})` }));

  if (eventDatesCache.size > 200) eventDatesCache.delete(eventDatesCache.keys().next().value);
  eventDatesCache.set(cacheKey, result);
  return result;
}

export function getCurrentEvent() {
  return state.events.find(e => e.id === state.selectedEventId) || null;
}

export function getAssignedStaffEntry(ev, staffName, dateStr) {
  if (!ev || !staffName || !dateStr) return null;
  return (ev.staffByDate?.[dateStr] || []).find(s => s.name === staffName) || null;
}

export function isStaffDirectorInEvent(ev, staffName) {
  if (!ev || !staffName) return false;
  return getAllEventDates(ev).some(d => {
    const entry = getAssignedStaffEntry(ev, staffName, d.date);
    return entry && normalizeRoleName(entry.role) === '디렉터';
  });
}

export function getTotalEventQuantity(ev) {
  if (!ev) return 0;
  return getAllEventDates(ev).reduce((sum, d) => sum + (Number(ev.quantitiesByDate?.[d.date]) || 0), 0);
}

export function calculateEventRevenue(ev) {
  if (!ev) return 0;
  return getAllEventDates(ev).length >= 15 ? getTotalEventQuantity(ev) * 50000 : (Number(ev.revenue) || 0);
}

export function escapeCsvField(val) {
  return val === null || val === undefined ? '""' : `"${String(val).replace(/"/g, '""')}"`;
}

export function downloadCsvRows(rows, filename) {
  const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.setAttribute('download', filename);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parkSharedModules() {
  const park = document.getElementById('shared-modules-park');
  const ordersMod = document.getElementById('shared-orders-module');
  const expensesMod = document.getElementById('shared-expenses-module');
  if (park && ordersMod && ordersMod.parentElement !== park) park.appendChild(ordersMod);
  if (park && expensesMod && expensesMod.parentElement !== park) park.appendChild(expensesMod);
}

export function mountOrdersModule(targetId) {
  const target = document.getElementById(targetId);
  const mod = document.getElementById('shared-orders-module');
  if (target && mod && mod.parentElement !== target) target.appendChild(mod);
}

export function mountExpensesModule(targetId) {
  const target = document.getElementById(targetId);
  const mod = document.getElementById('shared-expenses-module');
  if (target && mod && mod.parentElement !== target) target.appendChild(mod);
}

export function isViewingOrdersTab() {
  return state.screenStep === 'workspace' && (
    (state.mode === 'admin' && state.adminTab === 'orders') ||
    (state.mode === 'staff' && state.staffDirectorTab === 'orders')
  );
}

export function isViewingExpensesTab() {
  return state.screenStep === 'workspace' && (
    (state.mode === 'admin' && state.adminTab === 'expenses') ||
    (state.mode === 'staff' && state.staffDirectorTab === 'expenses')
  );
}