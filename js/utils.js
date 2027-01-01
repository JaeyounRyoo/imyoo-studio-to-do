// =========================================================================
// Imyoo Studio - js/utils.js (3단계 분리 모듈: 공통 유틸리티)
// =========================================================================
import { EXPENSE_FIELDS, FIRESTORE_SAFE_DOC_BYTES } from './config.js';
import { state, eventDatesCache, runtime } from './state.js';

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function formatCurrency(num) {
  return (Math.round(Number(num) || 0)).toLocaleString('ko-KR') + '원';
}

export function parseFormattedNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  return Number(String(val).replace(/[^\d]/g, '')) || 0;
}

export function formatCurrencyInput(inputEl) {
  if (!inputEl) return;
  const rawDigits = String(inputEl.value || '').replace(/[^\d]/g, '');
  inputEl.value = rawDigits ? Number(rawDigits).toLocaleString('ko-KR') : '';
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
  toast.className = `${bgClass} px-4 py-3 rounded-2xl shadow-lg text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition-all pointer-events-auto`;
  toast.textContent = String(message ?? '');
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

export function setElementVisible(elOrId, visible, displayClasses = []) {
  const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
  if (!el) return;
  el.classList.toggle('hidden', !visible);
  for (let i = 0; i < displayClasses.length; i++) {
    el.classList.toggle(displayClasses[i], visible);
  }
}

export function getLocalDateStr(dt = new Date()) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

export function isNonSeoulLocation(location) {
  const trimmed = String(location || '').trim();
  return trimmed !== '' && !trimmed.includes('서울');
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
  } catch (e) {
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
  return EXPENSE_FIELDS.reduce((sum, k) => sum + (Number(log[k]) || 0), 0);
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
  if (inputEl) { inputEl.value = ''; inputEl.type = 'password'; }
  if (eyeEl) eyeEl.className = 'fa-solid fa-eye text-sm';
}

export function validateEventDateRanges(prepStart, prepEnd, eventStart, eventEnd) {
  if (prepStart && prepEnd && prepStart > prepEnd) return '행사준비 시작일이 종료일보다 늦습니다.';
  if (eventStart && eventEnd && eventStart > eventEnd) return '행사 시작일이 종료일보다 늦습니다.';
  return '';
}

export function isQuantityChanged(ev, dateStr, rawVal) {
  const savedQty = Number(ev?.quantitiesByDate?.[dateStr] || 0);
  const trimmed = String(rawVal ?? '').trim();
  const curQty = trimmed === '' ? 0 : Math.max(0, parseInt(trimmed, 10) || 0);
  return curQty !== savedQty;
}

export function estimateFirestoreDocBytes(payload) {
  const raw = JSON.stringify(payload || {});
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(raw).length + 128 : raw.length * 2 + 128;
}

export function checkFirestorePayloadSize(payload, label) {
  const bytes = estimateFirestoreDocBytes(payload);
  if (bytes > FIRESTORE_SAFE_DOC_BYTES) {
    showToast(`${label} 용량이 저장 한도(${Math.floor(FIRESTORE_SAFE_DOC_BYTES / 1024)}KB)를 초과했습니다.`, 'error');
    return false;
  }
  return true;
}

export function sortEventsList(list) {
  return list.sort((a, b) => {
    const startA = String(a.eventStartDate || a.prepStartDate || '');
    const startB = String(b.eventStartDate || b.prepStartDate || '');
    const cmp = startB.localeCompare(startA);
    return cmp !== 0 ? cmp : (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
  });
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
    let cur = new Date(start), guard = 0;
    while (cur <= end && guard < 180) {
      const iso = getLocalDateStr(cur);
      const existing = datesMap.get(iso);
      datesMap.set(iso, existing ? (existing.includes(phaseLabel) ? existing : `${existing} · ${phaseLabel}`) : phaseLabel);
      cur.setDate(cur.getDate() + 1);
      guard++;
    }
  };
  addRange(ev.prepStartDate, ev.prepEndDate, '행사준비');
  addRange(ev.eventStartDate, ev.eventEndDate, '본행사');
  const dow = ['일', '월', '화', '수', '목', '금', '토'];
  const result = Array.from(datesMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, phase]) => ({ date, phase, label: `${date} (${dow[new Date(date + 'T00:00:00').getDay()]})` }));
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
  return getAllEventDates(ev).some(d => normalizeRoleName(getAssignedStaffEntry(ev, staffName, d.date)?.role) === '디렉터');
}

export function getTotalEventQuantity(ev) {
  if (!ev) return 0;
  return getAllEventDates(ev).reduce((sum, d) => sum + (Number(ev.quantitiesByDate?.[d.date]) || 0), 0);
}

export function calculateEventRevenue(ev) {
  if (!ev) return 0;
  return getAllEventDates(ev).length >= 15 ? getTotalEventQuantity(ev) * 50000 : (Number(ev.revenue) || 0);
}

export function hasPerDiemForEntry(ev, entry) {
  if (!ev || !entry || !isNonSeoulLocation(ev.location)) return false;
  return normalizeRoleName(entry.role) !== '일용직' && entry.excludePerDiem !== true;
}

export function needsTimeInputForEntry(entry) {
  if (!entry) return false;
  return entry.payType === '시급' || normalizeRoleName(entry.role) === '플로리스트';
}

export function getWorkTimeBreakdown(startTime, endTime) {
  if (!startTime || !endTime) return { totalHours: 0, breakHours: 0, netHours: 0, isNextDay: false };
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const startMin = sh * 60 + sm;
  let endMin = eh * 60 + em;
  const isNextDay = endMin < startMin;
  if (isNextDay) endMin += 24 * 60;
  const totalHours = Math.max(0, (endMin - startMin) / 60);
  const breakHours = Math.floor(totalHours / 4) * 0.5;
  return { totalHours, breakHours, netHours: Math.max(0, totalHours - breakHours), isNextDay };
}

export function calculateEntryLaborPay(entry, log) {
  if (!entry) return 0;
  const rate = Number(entry.rate) || 0;
  if (entry.payType === '시급') {
    return (log?.startTime && log?.endTime) ? Math.round(getWorkTimeBreakdown(log.startTime, log.endTime).netHours * rate) : 0;
  }
  return rate;
}

export function requireAdminAuth() {
  if (!state.adminAuthenticated) { showToast('관리자 인증이 필요합니다.', 'error'); return false; }
  return true;
}

export function isAuthorizedForOrdersAndExpenses(ev) {
  if (!ev) return false;
  if (state.mode === 'admin') return state.adminAuthenticated;
  return Boolean(state.mode === 'staff' && state.authenticatedStaffName && isStaffDirectorInEvent(ev, state.authenticatedStaffName));
}

export function markLocalWrite() {
  runtime.lastLocalWriteAt = Date.now();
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