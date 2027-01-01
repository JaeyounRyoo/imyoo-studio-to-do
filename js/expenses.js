// =========================================================================
// Imyoo Studio - js/expenses.js (원본 100% 복원: 지출내역 관리)
// =========================================================================
import { appId, createEmptyExpenseCategory } from './config.js';
import { state, runtime, localExpensesDocs } from './state.js';
import {
  escapeHtml, getLocalDateStr, formatCurrency, parseOrderNumber,
  indexToExcelCol, measureTextPixelWidth, normalizeHeaderKey, showToast,
  getCurrentEvent, isAuthorizedForOrdersAndExpenses, readSpreadsheetWorkbook,
  checkFirestorePayloadSize, escapeCsvField, downloadCsvRows
} from './utils.js';
import {
  isCloudConnected, runLocalCloudWrite, getExpensesDocRef, getEffectiveExpensesSource
} from './firebase.js';
import { notifyCloudDataUpdated, notifyLocalDataChanged } from './sync.js';

export function calculateExpenseColumnWidth(cat, colIdx) {
  if (!cat || !Array.isArray(cat.headers)) return 80;
  const headerText = String(cat.headers[colIdx] ?? '');
  const isAmt = colIdx === cat.amountColIdx;
  const headerFont = '700 11px "Noto Sans KR", Inter, sans-serif';
  const bodyFont = isAmt
    ? '700 12px "Noto Sans KR", Inter, sans-serif'
    : '400 12px "Noto Sans KR", Inter, sans-serif';

  let maxW = measureTextPixelWidth(headerText, headerFont) + 27;
  const rows = Array.isArray(cat.rows) ? cat.rows : [];
  for (let r = 0; r < rows.length; r++) {
    const val = String(rows[r].cells?.[String(colIdx)] ?? '');
    if (!val) continue;
    const w = measureTextPixelWidth(val, bodyFont) + 37;
    if (w > maxW) maxW = w;
  }
  return Math.min(480, Math.max(56, Math.ceil(maxW * 1.05)));
}

function applyExpenseTableTotalWidth(cat) {
  const tableEl = document.getElementById('expenses-data-table');
  if (!tableEl) return;
  let totalWidth = 52;
  const len = Array.isArray(cat?.headers) ? cat.headers.length : 0;
  for (let i = 0; i < len; i++) {
    totalWidth += Number(document.getElementById(`expense-col-${i}`)?.dataset?.colWidth || 80);
  }
  tableEl.style.width = `${totalWidth}px`;
}

export function updateExpenseTableColWidth(cat, colIdx) {
  const colEl = document.getElementById(`expense-col-${colIdx}`);
  if (!colEl) return;
  const newWidth = calculateExpenseColumnWidth(cat, colIdx);
  const prevWidth = Number(colEl.dataset.colWidth || 80);
  if (newWidth === prevWidth) return;
  colEl.style.width = `${newWidth}px`;
  colEl.dataset.colWidth = String(newWidth);
  applyExpenseTableTotalWidth(cat);
}

export function clearExpenseColResizeTimers() {
  Object.values(runtime.expenseColResizeTimers).forEach(t => clearTimeout(t));
  runtime.expenseColResizeTimers = {};
}

function updateExpenseTableColWidthFast(cat, colIdx, newValue) {
  const colEl = document.getElementById(`expense-col-${colIdx}`);
  const tableEl = document.getElementById('expenses-data-table');
  if (!colEl || !tableEl) return;

  const isAmt = colIdx === cat.amountColIdx;
  const bodyFont = isAmt
    ? '700 12px "Noto Sans KR", Inter, sans-serif'
    : '400 12px "Noto Sans KR", Inter, sans-serif';
  const cellNeedW = Math.min(480, Math.max(56, Math.ceil((measureTextPixelWidth(newValue, bodyFont) + 37) * 1.05)));
  const curW = Number(colEl.dataset.colWidth || 80);

  if (cellNeedW > curW) {
    if (runtime.expenseColResizeTimers[colIdx]) {
      clearTimeout(runtime.expenseColResizeTimers[colIdx]);
      delete runtime.expenseColResizeTimers[colIdx];
    }
    colEl.style.width = `${cellNeedW}px`;
    colEl.dataset.colWidth = String(cellNeedW);
    const curTableW = parseFloat(tableEl.style.width) || 0;
    if (curTableW > 0) tableEl.style.width = `${curTableW + (cellNeedW - curW)}px`;
    else applyExpenseTableTotalWidth(cat);
  } else {
    if (runtime.expenseColResizeTimers[colIdx]) clearTimeout(runtime.expenseColResizeTimers[colIdx]);
    const targetCatKey = state.expensesActiveCategory;
    runtime.expenseColResizeTimers[colIdx] = setTimeout(() => {
      delete runtime.expenseColResizeTimers[colIdx];
      if (state.expensesActiveCategory !== targetCatKey || state.expensesDraft?.[targetCatKey] !== cat) return;
      updateExpenseTableColWidth(cat, colIdx);
    }, 180);
  }
}

export function parseExpensesObject(saved) {
  const parseCat = (src) => {
    if (!src || !Array.isArray(src.headers)) return createEmptyExpenseCategory();
    let rows = [];
    try { rows = src.rowsJson ? JSON.parse(src.rowsJson) : []; } catch (e) { rows = []; }
    return {
      sheetName: src.sheetName || '',
      headers: [...src.headers],
      rows,
      amountColIdx: typeof src.amountColIdx === 'number' ? src.amountColIdx : -1,
      filterSummary: src.filterSummary || '',
      missingFilterCols: Array.isArray(src.missingFilterCols) ? src.missingFilterCols : []
    };
  };
  return {
    fileName: saved?.fileName || '',
    materials: parseCat(saved?.materials),
    promotion: parseCat(saved?.promotion),
    common: parseCat(saved?.common),
    updatedAt: saved?.updatedAt || null
  };
}

export function sumExpenseCategoryRaw(cat) {
  if (!cat || cat.amountColIdx < 0 || !Array.isArray(cat.rows)) return 0;
  const key = String(cat.amountColIdx);
  let sum = 0;
  for (let i = 0; i < cat.rows.length; i++) sum += parseOrderNumber(cat.rows[i].cells?.[key]);
  return sum;
}

export function sumExpenseCategory(cat) {
  return Math.round(sumExpenseCategoryRaw(cat));
}

export function buildExpensesSummary(expObj, sums = null) {
  if (!expObj) return null;
  const parseCatMeta = (cat, preSum) => {
    if (!cat || !Array.isArray(cat.headers)) return { count: 0, sum: 0 };
    let rows = [];
    if (Array.isArray(cat.rows)) rows = cat.rows;
    else if (cat.rowsJson) {
      try { rows = JSON.parse(cat.rowsJson); } catch (e) { rows = []; }
    }
    const safeRows = Array.isArray(rows) ? rows : [];
    const sum = preSum !== null && preSum !== undefined
      ? preSum
      : sumExpenseCategory({
          headers: cat.headers,
          rows: safeRows,
          amountColIdx: typeof cat.amountColIdx === 'number' ? cat.amountColIdx : -1
        });
    return { count: safeRows.length, sum: Math.round(sum) };
  };
  const m = parseCatMeta(expObj.materials, sums ? sums.materials : null);
  const p = parseCatMeta(expObj.promotion, sums ? sums.promotion : null);
  const c = parseCatMeta(expObj.common, sums ? sums.common : null);
  return {
    fileName: expObj.fileName || '',
    materialsSum: m.sum,
    promotionSum: p.sum,
    commonSum: c.sum,
    materialsCount: m.count,
    promotionCount: p.count,
    commonCount: c.count,
    updatedAt: expObj.updatedAt || Date.now()
  };
}

export function recalcAllExpenseSums() {
  const d = state.expensesDraft;
  const mRaw = sumExpenseCategoryRaw(d?.materials);
  const pRaw = sumExpenseCategoryRaw(d?.promotion);
  const cRaw = sumExpenseCategoryRaw(d?.common);
  state.expenseCategoryRawSums = { materials: mRaw, promotion: pRaw, common: cRaw };
  state.expenseCategorySums = {
    materials: Math.round(mRaw),
    promotion: Math.round(pRaw),
    common: Math.round(cRaw)
  };
}

export function hydrateExpensesDraftFromEvent(ev) {
  if (!ev) return state.expensesDraft;
  const saved = getEffectiveExpensesSource(ev);
  const remoteUpdatedAt = saved?.updatedAt || null;
  if (state.expensesDraftEventId === ev.id) {
    if (state.expensesDirty) return state.expensesDraft;
    if ((state.expensesDraft?.updatedAt || null) === remoteUpdatedAt) return state.expensesDraft;
  }
  state.expensesDraft = parseExpensesObject(saved);
  state.expensesDraftEventId = ev.id;
  state.expensesDirty = false;
  recalcAllExpenseSums();
  if (state.expensesDraft.materials.rows.length + state.expensesDraft.promotion.rows.length + state.expensesDraft.common.rows.length > 0) {
    state.expensesImportPanelOpen = false;
  }
  return state.expensesDraft;
}

function isExcelColumnHidden(ws, colIdx) {
  const meta = ws?.['!cols']?.[colIdx];
  return Boolean(meta && (meta.hidden === true || meta.hidden === 1 || meta.wpx === 0 || meta.wch === 0));
}

function isValidCalendarDate(year, month, day) {
  const y = Number(year), m = Number(month), d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function formatValidIsoDate(year, month, day) {
  if (!isValidCalendarDate(year, month, day)) return '';
  return `${String(Number(year)).padStart(4, '0')}-${String(Number(month)).padStart(2, '0')}-${String(Number(day)).padStart(2, '0')}`;
}

function normalizeExpenseDateStr(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (raw instanceof Date) {
    return isNaN(raw.getTime()) ? '' : formatValidIsoDate(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    const serialDays = Math.floor(raw + 1e-6);
    const dt = new Date((serialDays - 25569) * 86400 * 1000);
    return isNaN(dt.getTime()) ? '' : formatValidIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const s = String(raw).trim();
  if (!s) return '';

  const m4 = s.match(/(\d{4})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})(?!\d)/);
  if (m4) return formatValidIsoDate(m4[1], m4[2], m4[3]);

  const mCompact = s.match(/^(\d{4})(\d{2})(\d{2})(?!\d)$/);
  if (mCompact) return formatValidIsoDate(mCompact[1], mCompact[2], mCompact[3]);

  const mUs4 = s.match(/^(\d{1,2})([.\-/])(\d{1,2})\2(\d{4})(?!\d)/);
  if (mUs4) return formatValidIsoDate(mUs4[4], mUs4[1], mUs4[3]);

  const mShort = s.match(/^(\d{1,2})([.\-/])(\d{1,2})\2(\d{2})(?!\d)/);
  if (mShort) {
    const a = Number(mShort[1]);
    const sep = mShort[2];
    const b = Number(mShort[3]);
    const c = Number(mShort[4]);
    if (a > 12) return formatValidIsoDate(2000 + a, b, c);
    if (c >= 20 && a <= 12) {
      return formatValidIsoDate(2000 + c, a, b) || formatValidIsoDate(2000 + a, b, c);
    }
    if (sep === '/') {
      return formatValidIsoDate(2000 + c, a, b) || formatValidIsoDate(2000 + a, b, c);
    }
    return formatValidIsoDate(2000 + a, b, c) || formatValidIsoDate(2000 + c, a, b);
  }
  return '';
}

function getWorksheetCellText(ws, r, c) {
  const cell = ws[XLSX.utils.encode_cell({ r, c })];
  if (!cell || cell.t === 'z') return '';
  if (cell.w !== undefined && cell.w !== null) return String(cell.w).trim();
  if (typeof XLSX.utils.format_cell === 'function') {
    try { return String(XLSX.utils.format_cell(cell) ?? '').trim(); } catch (e) {}
  }
  return cell.v !== undefined && cell.v !== null ? String(cell.v).trim() : '';
}

function findExpenseHeaderRowIndexFromSheet(ws, decoded, visibleCols) {
  const kws = ['날짜', '일자', '행사', '지역', '장소', '금액', '합계', '항목', '품목', '내역', '업체'];
  let bestRow = decoded.s.r, bestScore = -1;
  const endRow = Math.min(decoded.e.r, decoded.s.r + 14);
  for (let r = decoded.s.r; r <= endRow; r++) {
    let score = 0, nonEmpty = 0;
    for (let i = 0; i < visibleCols.length; i++) {
      const val = normalizeHeaderKey(getWorksheetCellText(ws, r, visibleCols[i]));
      if (val) nonEmpty++;
      if (kws.some(k => val.includes(k))) score += 2;
    }
    const total = score + nonEmpty * 0.2;
    if (total > bestScore && nonEmpty >= 2) { bestScore = total; bestRow = r; }
  }
  return bestRow;
}

function detectExpenseColumnMapping(headers) {
  let dateIdx = -1, eventNameIdx = -1, locationIdx = -1, amountIdx = -1;
  const norm = headers.map(h => normalizeHeaderKey(h));
  norm.forEach((k, i) => {
    if (dateIdx === -1 && (k.includes('행사일') || k.includes('일자') || k.includes('날짜') || k.includes('사용일') || k.includes('결제일') || k === '일시')) dateIdx = i;
    if (eventNameIdx === -1 && (k.includes('행사명') || k.includes('프로젝트') || k.includes('건명'))) eventNameIdx = i;
    if (locationIdx === -1 && (k.includes('행사지역') || k.includes('지역') || k.includes('장소'))) locationIdx = i;
  });
  norm.forEach((k, i) => {
    if (amountIdx === -1 && !k.includes('단가') && (k.includes('총금액') || k.includes('합계금액') || k.includes('지출금액') || k.includes('결제금액') || k.includes('실지출'))) amountIdx = i;
  });
  if (amountIdx === -1) {
    norm.forEach((k, i) => {
      if (amountIdx === -1 && !k.includes('단가') && (k.includes('금액') || k.includes('비용') || k === '합계' || k.includes('지출'))) amountIdx = i;
    });
  }
  return { dateIdx, eventNameIdx, locationIdx, amountIdx };
}

export function toggleExpensesImportPanel() {
  state.expensesImportPanelOpen = !state.expensesImportPanelOpen;
  document.getElementById('expenses-import-panel')?.classList.toggle('hidden', !state.expensesImportPanelOpen);
}

export function updateExpensesFilterCriteriaPreview() {
  const ev = getCurrentEvent();
  const critEl = document.getElementById('expenses-filter-criteria-preview');
  if (!critEl || !ev) return;
  const matchMode = document.getElementById('expenses-match-mode')?.value === 'contains' ? 'contains' : 'exact';
  const matchLabel = matchMode === 'contains'
    ? '부분 포함(2자 이상 대상어 포함 검색)'
    : '정확 일치(공백·대소문자 무시, 오탐 방지)';
  critEl.innerHTML = `<strong>재료비·행사추진비 필터 기준 [${matchLabel}]:</strong> 본행사 기간(${ev.eventStartDate || '-'} ~ ${ev.eventEndDate || '-'}, 준비기간 미포함) · 행사명(<strong>${escapeHtml(ev.eventName)}</strong>) · 지역(<strong>${escapeHtml(ev.location)}</strong>)<br/><strong>공통경비(살림살이) 필터 기준:</strong> 행사준비 시작일 ~ 행사 종료일(${ev.prepStartDate || ev.eventStartDate || '-'} ~ ${ev.eventEndDate || ev.prepEndDate || '-'})`;
}

export function handleExpensesExcelFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  if (typeof XLSX === 'undefined') { showToast('Excel 라이브러리를 불러오지 못했습니다.', 'error'); return; }
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const { wb, encoding } = readSpreadsheetWorkbook(file, e.target.result, { cellStyles: true });
      state.expensesWorkbook = wb;
      state.expensesFileName = file.name;
      state.expensesCsvEncoding = encoding;
      document.getElementById('expenses-file-status-badge').textContent =
        `${file.name} (${wb.SheetNames.length}개 시트${encoding ? ` · ${encoding}` : ''})`;

      const pickSheet = (kws) => wb.SheetNames.find(n => kws.some(k => normalizeHeaderKey(n).includes(k))) || '';
      const fillSel = (id, selected) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = `<option value="">-- 시트 선택 안 함 --</option>` + wb.SheetNames.map(n => `<option value="${escapeHtml(n)}" ${n === selected ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');
      };
      fillSel('expenses-sheet-materials', pickSheet(['재료비', '재료', '자재']));
      fillSel('expenses-sheet-promotion', pickSheet(['행사추진비', '추진비', '행사추진']));
      fillSel('expenses-sheet-common', pickSheet(['공통경비', '살림살이', '공통', '살림']));

      updateExpensesFilterCriteriaPreview();
      document.getElementById('expenses-sheet-selectors')?.classList.remove('hidden');
      showToast(`[${file.name}] 시트를 불러왔습니다.${encoding ? ` (CSV 인코딩: ${encoding})` : ''} 필터링 가져오기를 눌러 주세요.`);
    } catch (err) {
      console.warn(err);
      showToast('지출내역 엑셀/CSV 파일을 읽는 중 오류가 발생했습니다.', 'error');
    }
  };
  reader.readAsArrayBuffer(file);
}

function extractFilteredExpenseCategory(wb, sheetName, catKey, ev, forcedHeaderRow, matchMode = 'exact') {
  if (!sheetName || !wb.Sheets[sheetName]) return createEmptyExpenseCategory();
  const ws = wb.Sheets[sheetName];
  const ref = ws['!ref'];
  if (!ref) return { ...createEmptyExpenseCategory(), sheetName };

  const decoded = XLSX.utils.decode_range(ref);
  const visibleCols = [];
  let hiddenCount = 0;
  for (let c = decoded.s.c; c <= decoded.e.c; c++) {
    if (isExcelColumnHidden(ws, c)) hiddenCount++;
    else visibleCols.push(c);
  }

  const hdrRowIdx = forcedHeaderRow > 0
    ? (forcedHeaderRow - 1)
    : findExpenseHeaderRowIndexFromSheet(ws, decoded, visibleCols);
  const headers = visibleCols.map(ci => getWorksheetCellText(ws, hdrRowIdx, ci) || `열_${indexToExcelCol(ci)}`);
  const mapping = detectExpenseColumnMapping(headers);

  const isCommon = catKey === 'common';
  const missingFilterCols = [];
  if (mapping.dateIdx < 0) missingFilterCols.push('날짜');
  if (!isCommon && mapping.eventNameIdx < 0) missingFilterCols.push('행사명');
  if (!isCommon && mapping.locationIdx < 0) missingFilterCols.push('지역');

  const minDate = isCommon ? (ev.prepStartDate || ev.eventStartDate || '') : (ev.eventStartDate || '');
  const maxDate = isCommon ? (ev.eventEndDate || ev.prepEndDate || minDate) : (ev.eventEndDate || minDate);
  const targetName = normalizeHeaderKey(ev.eventName);
  const targetLoc = normalizeHeaderKey(ev.location);

  const isPartialMatch = (cellNorm, targetNorm) => {
    if (!cellNorm || !targetNorm) return false;
    return cellNorm === targetNorm || (targetNorm.length >= 2 && cellNorm.includes(targetNorm));
  };
  const valueMatches = (cellNorm, targetNorm) => {
    if (!cellNorm) return false;
    return matchMode === 'contains' ? isPartialMatch(cellNorm, targetNorm) : cellNorm === targetNorm;
  };

  const rows = [];
  let partialHintCount = 0;
  for (let r = hdrRowIdx + 1; r <= decoded.e.r; r++) {
    if (mapping.dateIdx >= 0 && minDate && maxDate) {
      const origCol = visibleCols[mapping.dateIdx];
      const dateCell = ws[XLSX.utils.encode_cell({ r, c: origCol })];
      const rawDateVal = dateCell && dateCell.t !== 'z' ? dateCell.v : '';
      const fmtDateVal = getWorksheetCellText(ws, r, origCol);
      const iso = normalizeExpenseDateStr(rawDateVal) || normalizeExpenseDateStr(fmtDateVal);
      if (!iso || iso < minDate || iso > maxDate) continue;
    }

    let partialMissed = false;
    if (!isCommon) {
      let matched = true;
      let partialMatched = true;
      if (mapping.eventNameIdx >= 0 && targetName) {
        const cName = normalizeHeaderKey(getWorksheetCellText(ws, r, visibleCols[mapping.eventNameIdx]));
        if (!valueMatches(cName, targetName)) matched = false;
        if (!isPartialMatch(cName, targetName)) partialMatched = false;
      }
      if (mapping.locationIdx >= 0 && targetLoc) {
        const cLoc = normalizeHeaderKey(getWorksheetCellText(ws, r, visibleCols[mapping.locationIdx]));
        if (!valueMatches(cLoc, targetLoc)) matched = false;
        if (!isPartialMatch(cLoc, targetLoc)) partialMatched = false;
      }
      if (!matched) {
        if (matchMode === 'exact' && partialMatched) partialMissed = true;
        else continue;
      }
    }

    let hasAny = false;
    const cells = {};
    for (let idx = 0; idx < visibleCols.length; idx++) {
      const val = getWorksheetCellText(ws, r, visibleCols[idx]);
      if (val !== '') hasAny = true;
      cells[String(idx)] = val;
    }
    if (!hasAny) continue;
    if (partialMissed) { partialHintCount++; continue; }

    rows.push({ id: `exp_${catKey}_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 5)}`, cells });
  }

  const periodLabel = isCommon ? `준비~행사(${minDate}~${maxDate})` : `본행사(${minDate}~${maxDate})`;
  const modeNote = isCommon ? '' : ` · ${matchMode === 'contains' ? '부분 포함' : '정확 일치'}`;
  const partialHintNote = (!isCommon && matchMode === 'exact' && rows.length === 0 && partialHintCount > 0)
    ? ` · 부분 포함 후보 ${partialHintCount}건(표기 차이 시 '부분 포함'으로 재시도)`
    : '';
  return {
    sheetName,
    headers,
    rows,
    amountColIdx: mapping.amountIdx,
    filterSummary: `${sheetName} · ${periodLabel}${modeNote} · 추출 ${rows.length}건${hiddenCount > 0 ? ` · 숨긴 열 ${hiddenCount}개 제외` : ''}${partialHintNote}`,
    missingFilterCols,
    partialHintCount
  };
}

export function importFilteredExpensesFromWorkbook() {
  const ev = getCurrentEvent();
  const wb = state.expensesWorkbook;
  if (!ev || !wb) { showToast('지출내역 엑셀 파일을 먼저 선택해 주세요.', 'warning'); return; }
  const forcedHdr = Math.max(0, Number(document.getElementById('expenses-header-row-input')?.value || 0));
  const matchMode = document.getElementById('expenses-match-mode')?.value === 'contains' ? 'contains' : 'exact';
  const mSheet = document.getElementById('expenses-sheet-materials')?.value || '';
  const pSheet = document.getElementById('expenses-sheet-promotion')?.value || '';
  const cSheet = document.getElementById('expenses-sheet-common')?.value || '';
  if (!mSheet && !pSheet && !cSheet) { showToast('최소 1개 이상의 시트를 선택해 주세요.', 'warning'); return; }

  const nextDraft = {
    fileName: state.expensesFileName || '',
    materials: mSheet ? extractFilteredExpenseCategory(wb, mSheet, 'materials', ev, forcedHdr, matchMode) : state.expensesDraft.materials,
    promotion: pSheet ? extractFilteredExpenseCategory(wb, pSheet, 'promotion', ev, forcedHdr, matchMode) : state.expensesDraft.promotion,
    common: cSheet ? extractFilteredExpenseCategory(wb, cSheet, 'common', ev, forcedHdr, matchMode) : state.expensesDraft.common,
    updatedAt: null
  };
  state.expensesDraft = nextDraft;
  state.expensesDraftEventId = ev.id;
  state.expensesDirty = true;
  state.expensesImportPanelOpen = false;
  clearExpenseColResizeTimers();
  recalcAllExpenseSums();
  renderExpensesTab();

  const missing = [];
  if (mSheet && nextDraft.materials.missingFilterCols.length) missing.push(`재료비(${nextDraft.materials.missingFilterCols.join(',')})`);
  if (pSheet && nextDraft.promotion.missingFilterCols.length) missing.push(`행사추진비(${nextDraft.promotion.missingFilterCols.join(',')})`);
  if (cSheet && nextDraft.common.missingFilterCols.length) missing.push(`공통경비(${nextDraft.common.missingFilterCols.join(',')})`);

  const hintItems = [];
  if (mSheet && nextDraft.materials.rows.length === 0 && nextDraft.materials.partialHintCount > 0) hintItems.push(`재료비 ${nextDraft.materials.partialHintCount}건`);
  if (pSheet && nextDraft.promotion.rows.length === 0 && nextDraft.promotion.partialHintCount > 0) hintItems.push(`추진비 ${nextDraft.promotion.partialHintCount}건`);

  if (missing.length) {
    showToast(`필터 열 미인식 경고: ${missing.join(' / ')} — 해당 조건 없이 추출되었습니다.`, 'warning');
  } else if (hintItems.length) {
    showToast(`정확 일치 0건 — 부분 포함 후보(${hintItems.join(', ')})가 있습니다. 필요 시 일치 방식을 '부분 포함'으로 바꿔 가져와 보세요.`, 'warning');
  } else {
    showToast(`필터링 완료! 재료비 ${nextDraft.materials.rows.length}건 · 추진비 ${nextDraft.promotion.rows.length}건 · 공통경비 ${nextDraft.common.rows.length}건`);
  }
}

export function updateExpensesSaveAndSummaryUI() {
  document.getElementById('expenses-dirty-badge')?.classList.toggle('hidden', !state.expensesDirty);
  const saveBtn = document.getElementById('expenses-save-btn');
  if (saveBtn) saveBtn.disabled = !state.expensesDirty;

  const d = state.expensesDraft, sums = state.expenseCategorySums;
  document.getElementById('exp-cnt-materials').textContent = (d.materials?.rows?.length || 0).toLocaleString();
  document.getElementById('exp-sum-materials').textContent = formatCurrency(sums.materials);
  document.getElementById('exp-cnt-promotion').textContent = (d.promotion?.rows?.length || 0).toLocaleString();
  document.getElementById('exp-sum-promotion').textContent = formatCurrency(sums.promotion);
  document.getElementById('exp-cnt-common').textContent = (d.common?.rows?.length || 0).toLocaleString();
  document.getElementById('exp-sum-common').textContent = formatCurrency(sums.common);
  document.getElementById('exp-sum-total').textContent = formatCurrency(sums.materials + sums.promotion + sums.common);

  const ftEl = document.getElementById('expenses-foot-sum');
  if (ftEl) ftEl.textContent = formatCurrency(sums[state.expensesActiveCategory] || 0);
}

export function switchExpenseCategoryTab(catKey) {
  clearExpenseColResizeTimers();
  state.expensesActiveCategory = catKey;
  renderExpensesTab();
}

export function changeExpenseAmountColumn(val) {
  clearExpenseColResizeTimers();
  const cat = state.expensesDraft?.[state.expensesActiveCategory];
  if (!cat) return;
  cat.amountColIdx = Number(val);
  state.expensesDirty = true;
  recalcAllExpenseSums();
  renderExpensesTab();
}

export function handleExpenseCellChange(rowId, colIdx, newVal) {
  const cIdx = Number(colIdx);
  const catKey = state.expensesActiveCategory;
  const cat = state.expensesDraft?.[catKey];
  if (!cat) return;
  const row = cat.rows.find(r => r.id === rowId);
  if (!row) return;
  if (!row.cells) row.cells = {};

  const oldVal = row.cells[String(cIdx)] ?? '';
  row.cells[String(cIdx)] = newVal;
  state.expensesDirty = true;
  if (cIdx === cat.amountColIdx) {
    const nextRaw = (state.expenseCategoryRawSums[catKey] || 0) + parseOrderNumber(newVal) - parseOrderNumber(oldVal);
    state.expenseCategoryRawSums[catKey] = nextRaw;
    state.expenseCategorySums[catKey] = Math.round(nextRaw);
  }
  updateExpensesSaveAndSummaryUI();
  updateExpenseTableColWidthFast(cat, cIdx, newVal);
}

export function handleExpenseCellBlur(colIdx) {
  const cIdx = Number(colIdx);
  const catKey = state.expensesActiveCategory;
  const cat = state.expensesDraft?.[catKey];
  if (!cat) return;
  if (runtime.expenseColResizeTimers[cIdx]) { clearTimeout(runtime.expenseColResizeTimers[cIdx]); delete runtime.expenseColResizeTimers[cIdx]; }
  updateExpenseTableColWidth(cat, cIdx);
  if (cIdx === cat.amountColIdx) {
    const raw = sumExpenseCategoryRaw(cat);
    state.expenseCategoryRawSums[catKey] = raw;
    state.expenseCategorySums[catKey] = Math.round(raw);
    updateExpensesSaveAndSummaryUI();
  }
}

export function addManualExpenseRow() {
  clearExpenseColResizeTimers();
  const catKey = state.expensesActiveCategory;
  const cat = state.expensesDraft?.[catKey];
  if (!cat) return;
  if (!Array.isArray(cat.headers) || cat.headers.length === 0) {
    cat.headers = ['날짜', '행사명', '지역', '내용', '금액', '비고'];
    cat.amountColIdx = 4;
  }
  const cells = {};
  cat.headers.forEach((_, i) => { cells[String(i)] = ''; });
  cat.rows.push({ id: `exp_${catKey}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, cells });
  state.expensesDirty = true;
  renderExpensesTab();
}

export function deleteExpenseRow(rowId) {
  clearExpenseColResizeTimers();
  const catKey = state.expensesActiveCategory;
  const cat = state.expensesDraft?.[catKey];
  if (!cat) return;
  cat.rows = cat.rows.filter(r => r.id !== rowId);
  const raw = sumExpenseCategoryRaw(cat);
  state.expenseCategoryRawSums[catKey] = raw;
  state.expenseCategorySums[catKey] = Math.round(raw);
  state.expensesDirty = true;
  renderExpensesTab();
}

export function resetExpensesLocalUI() {
  clearExpenseColResizeTimers();
  state.expensesWorkbook = null;
  state.expensesFileName = '';
  state.expensesCsvEncoding = '';
  state.expensesDraft = { fileName: '', materials: createEmptyExpenseCategory(), promotion: createEmptyExpenseCategory(), common: createEmptyExpenseCategory(), updatedAt: null };
  state.expenseCategoryRawSums = { materials: 0, promotion: 0, common: 0 };
  state.expenseCategorySums = { materials: 0, promotion: 0, common: 0 };
  state.expensesDirty = false;
  state.expensesImportPanelOpen = true;
  const fEl = document.getElementById('expenses-excel-file'); if (fEl) fEl.value = '';
  const hEl = document.getElementById('expenses-header-row-input'); if (hEl) hEl.value = '0';
  const mEl = document.getElementById('expenses-match-mode'); if (mEl) mEl.value = 'exact';
  const bEl = document.getElementById('expenses-file-status-badge'); if (bEl) bEl.textContent = '파일 미선택';
  ['expenses-sheet-materials', 'expenses-sheet-promotion', 'expenses-sheet-common'].forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = ''; });
  const cEl = document.getElementById('expenses-filter-criteria-preview'); if (cEl) cEl.innerHTML = '';
  document.getElementById('expenses-sheet-selectors')?.classList.add('hidden');
}

export async function clearExpensesData() {
  if (runtime.isClearingExpenses) return;
  const ev = getCurrentEvent();
  if (ev && !isAuthorizedForOrdersAndExpenses(ev)) {
    showToast('관리자 또는 해당 행사의 디렉터 권한이 필요합니다.', 'error');
    return;
  }
  if (state.expensesLoading) {
    showToast('지출내역을 불러오는 중입니다. 잠시 후 다시 시도해 주세요.', 'warning');
    return;
  }
  const hasRemoteExpenses = Boolean(ev && (ev.expensesSummary || ev.expensesData || state.expensesRemoteDoc));
  if (ev && hasRemoteExpenses) {
    runtime.isClearingExpenses = true;
    const prevOwnExpensesClearedEventId = runtime.lastOwnExpensesClearedEventId;
    const prevOwnExpensesUpdatedAt = runtime.lastOwnExpensesUpdatedAt;
    try {
      if (isCloudConnected()) {
        runtime.lastOwnExpensesClearedEventId = ev.id;
        runtime.lastOwnExpensesUpdatedAt = null;
        await runLocalCloudWrite(async () => {
          const batch = runtime.fsMod.writeBatch(runtime.db);
          batch.delete(getExpensesDocRef(ev.id));
          batch.update(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id), {
            expensesSummary: null,
            expensesData: runtime.fsMod.deleteField()
          });
          await batch.commit();
        });
      } else {
        localExpensesDocs.delete(ev.id);
      }
      ev.expensesSummary = null;
      delete ev.expensesData;
      state.expensesRemoteDoc = null;
      state.expensesRemoteLoadedEventId = ev.id;
      if (isCloudConnected()) notifyCloudDataUpdated();
      else notifyLocalDataChanged(ev.id);
    } catch (err) {
      runtime.lastOwnExpensesClearedEventId = prevOwnExpensesClearedEventId;
      runtime.lastOwnExpensesUpdatedAt = prevOwnExpensesUpdatedAt;
      console.warn(err);
      showToast('저장된 지출내역 초기화에 실패하여 기존 데이터를 유지했습니다.', 'error');
      return;
    } finally {
      runtime.isClearingExpenses = false;
    }
  }
  resetExpensesLocalUI();
  state.expensesDraftEventId = ev ? ev.id : null;
  renderExpensesTab();
  showToast('지출내역 및 선택된 파일이 모두 초기화되었습니다.');
}

export async function saveExpensesData() {
  const ev = getCurrentEvent();
  if (!ev) return false;
  if (!isAuthorizedForOrdersAndExpenses(ev)) {
    showToast('관리자 또는 해당 행사의 디렉터 권한이 필요합니다.', 'error');
    return false;
  }
  const d = state.expensesDraft;
  recalcAllExpenseSums();
  const updatedAt = Date.now();
  const serialize = (c) => ({
    sheetName: c.sheetName || '',
    headers: c.headers || [],
    rowsJson: JSON.stringify(c.rows || []),
    amountColIdx: typeof c.amountColIdx === 'number' ? c.amountColIdx : -1,
    filterSummary: c.filterSummary || '',
    missingFilterCols: c.missingFilterCols || []
  });
  const expensesDocPayload = {
    fileName: d.fileName || '',
    materials: serialize(d.materials),
    promotion: serialize(d.promotion),
    common: serialize(d.common),
    updatedAt
  };
  if (!checkFirestorePayloadSize(expensesDocPayload, '지출내역')) return false;
  const expensesSummary = buildExpensesSummary(d, state.expenseCategorySums);
  expensesSummary.updatedAt = updatedAt;
  const prevOwnExpensesUpdatedAt = runtime.lastOwnExpensesUpdatedAt;
  const prevOwnExpensesClearedEventId = runtime.lastOwnExpensesClearedEventId;
  const hadMigrated = runtime.migratedExpensesIds.has(ev.id);
  try {
    if (isCloudConnected()) {
      runtime.lastOwnExpensesUpdatedAt = updatedAt;
      runtime.lastOwnExpensesClearedEventId = null;
      runtime.migratedExpensesIds.add(ev.id);
      await runLocalCloudWrite(async () => {
        const batch = runtime.fsMod.writeBatch(runtime.db);
        batch.set(getExpensesDocRef(ev.id), expensesDocPayload);
        batch.update(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id), {
          expensesSummary,
          expensesData: runtime.fsMod.deleteField()
        });
        await batch.commit();
      });
    } else {
      localExpensesDocs.set(ev.id, expensesDocPayload);
      ev.expensesSummary = expensesSummary;
      delete ev.expensesData;
    }
    state.expensesRemoteDoc = expensesDocPayload;
    state.expensesRemoteLoadedEventId = ev.id;
    d.updatedAt = updatedAt;
    state.expensesDirty = false;
    updateExpensesSaveAndSummaryUI();
    if (isCloudConnected()) notifyCloudDataUpdated();
    else notifyLocalDataChanged(ev.id);
    showToast('지출내역이 저장되었습니다. 종합 손익 계산표에도 자동 반영됩니다.');
    return true;
  } catch (err) {
    runtime.lastOwnExpensesUpdatedAt = prevOwnExpensesUpdatedAt;
    runtime.lastOwnExpensesClearedEventId = prevOwnExpensesClearedEventId;
    if (!hadMigrated) runtime.migratedExpensesIds.delete(ev.id);
    console.warn(err);
    showToast('지출내역 저장 중 오류가 발생했습니다. (별도 문서 1MiB 한도 초과 여부 확인)', 'error');
    return false;
  }
}

export function exportExpensesToCSV() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const d = state.expensesDraft;
  recalcAllExpenseSums();
  const rows = [];
  [['materials', '재료비'], ['promotion', '행사추진비'], ['common', '공통경비(살림살이)']].forEach(([key, label]) => {
    const cat = d[key];
    rows.push([`[${label}] 합계: ${state.expenseCategorySums[key] || 0}원`].map(escapeCsvField).join(','));
    if (cat?.headers.length > 0) {
      rows.push(cat.headers.map(escapeCsvField).join(','));
      cat.rows.forEach(r => rows.push(cat.headers.map((_, i) => escapeCsvField(r.cells?.[String(i)] ?? '')).join(',')));
    } else {
      rows.push(['내역 없음'].map(escapeCsvField).join(','));
    }
    rows.push('');
  });
  downloadCsvRows(rows, `${(ev.eventName || '행사').replace(/[\\/:*?"<>|]/g, '_')}_지출내역_${getLocalDateStr()}.csv`);
  showToast('지출내역이 CSV로 저장되었습니다.');
}

export function renderExpensesTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  clearExpenseColResizeTimers();
  const wrap = document.getElementById('expenses-table-wrapper');
  if (state.expensesLoading && !state.expensesDirty && !ev.expensesData) {
    document.getElementById('expenses-import-panel')?.classList.add('hidden');
    document.getElementById('expenses-dirty-badge')?.classList.add('hidden');
    const saveBtn = document.getElementById('expenses-save-btn');
    if (saveBtn) saveBtn.disabled = true;
    const sum = ev.expensesSummary;
    document.getElementById('exp-cnt-materials').textContent = sum ? Number(sum.materialsCount || 0).toLocaleString() : '-';
    document.getElementById('exp-sum-materials').textContent = sum ? formatCurrency(sum.materialsSum || 0) : '-';
    document.getElementById('exp-cnt-promotion').textContent = sum ? Number(sum.promotionCount || 0).toLocaleString() : '-';
    document.getElementById('exp-sum-promotion').textContent = sum ? formatCurrency(sum.promotionSum || 0) : '-';
    document.getElementById('exp-cnt-common').textContent = sum ? Number(sum.commonCount || 0).toLocaleString() : '-';
    document.getElementById('exp-sum-common').textContent = sum ? formatCurrency(sum.commonSum || 0) : '-';
    document.getElementById('exp-sum-total').textContent = sum ? formatCurrency((sum.materialsSum || 0) + (sum.promotionSum || 0) + (sum.commonSum || 0)) : '-';
    if (wrap) {
      wrap.innerHTML = `<div class="p-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2"><div class="w-6 h-6 border-2 border-emerald-200 border-t-emerald-600 rounded-full animate-spin"></div><span>지출내역을 불러오고 있습니다...</span></div>`;
    }
    return;
  }

  hydrateExpensesDraftFromEvent(ev);
  document.getElementById('expenses-import-panel')?.classList.toggle('hidden', !state.expensesImportPanelOpen);

  const catKey = state.expensesActiveCategory;
  const tabColors = { materials: 'text-amber-700', promotion: 'text-indigo-700', common: 'text-teal-700' };
  ['materials', 'promotion', 'common'].forEach(k => {
    const btn = document.getElementById(`exp-cat-tab-${k}`);
    if (btn) btn.className = k === catKey
      ? `px-3 py-1.5 rounded-md text-xs font-bold bg-white ${tabColors[k]} shadow-sm transition`
      : 'px-3 py-1.5 rounded-md text-xs font-bold text-slate-600 hover:text-slate-900 transition';
  });

  const cat = state.expensesDraft[catKey] || createEmptyExpenseCategory();
  const amtSel = document.getElementById('expenses-amount-col-select');
  if (amtSel) {
    amtSel.innerHTML = `<option value="-1">선택 안 함</option>` + (cat.headers || []).map((h, i) => `<option value="${i}" ${i === cat.amountColIdx ? 'selected' : ''}>${escapeHtml(h)}</option>`).join('');
  }

  const infoEl = document.getElementById('expenses-active-filter-info');
  if (infoEl) {
    const hasMissing = Array.isArray(cat.missingFilterCols) && cat.missingFilterCols.length > 0;
    if (cat.filterSummary || hasMissing) {
      infoEl.className = hasMissing
        ? 'bg-amber-50 border border-amber-300 text-amber-900 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold flex flex-wrap items-center gap-2'
        : 'bg-slate-50 border border-slate-200 text-slate-600 rounded-lg px-2.5 py-1.5 text-[11px] font-medium';
      infoEl.innerHTML = `${hasMissing ? `<span><i class="fa-solid fa-triangle-exclamation text-amber-600 mr-1"></i>필터 열 미인식(${escapeHtml(cat.missingFilterCols.join(', '))}): 해당 조건이 생략되었으니 다른 행사 항목이 포함되지 않았는지 확인해 주세요.</span>` : ''}${cat.filterSummary ? `<span>${escapeHtml(cat.filterSummary)}</span>` : ''}`;
    } else {
      infoEl.className = 'hidden';
    }
  }

  if (!wrap) return;
  updateExpensesSaveAndSummaryUI();
  if (!Array.isArray(cat.headers) || cat.headers.length === 0) {
    wrap.innerHTML = `<div class="p-10 text-center text-xs text-slate-400">엑셀 가져오기를 실행하거나 [+ 행 추가] 버튼을 눌러 항목을 입력해 주세요.</div>`;
    return;
  }

  const colWidths = cat.headers.map((_, i) => calculateExpenseColumnWidth(cat, i));
  const totalWidth = 52 + colWidths.reduce((a, b) => a + b, 0);
  const colgroupHtml = colWidths.map((w, i) => `<col id="expense-col-${i}" data-col-width="${w}" style="width:${w}px;" />`).join('') + `<col style="width:52px;" />`;
  const thHtml = cat.headers.map((h, i) => `<th class="py-2 px-2 ${i === cat.amountColIdx ? 'bg-emerald-50 text-emerald-900' : 'bg-slate-50 text-slate-700'} border-b border-r border-slate-200 text-[11px] font-bold whitespace-nowrap truncate" title="${escapeHtml(h)}">${escapeHtml(h)}</th>`).join('') +
    `<th class="py-2 px-1 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 text-center">삭제</th>`;

  const bodyHtml = cat.rows.length === 0
    ? `<tr><td colspan="${cat.headers.length + 1}" class="py-8 text-center text-xs text-slate-400">필터링된 내역이 없습니다.</td></tr>`
    : cat.rows.map(r => {
        const tds = cat.headers.map((_, i) => {
          const v = r.cells?.[String(i)] ?? '';
          const isAmt = i === cat.amountColIdx;
          return `<td class="p-0.5 ${isAmt ? 'bg-emerald-50/20' : 'bg-white'} border-b border-r border-slate-200"><input type="text" data-exp-cell="1" data-row-id="${r.id}" data-col-idx="${i}" value="${escapeHtml(v)}" title="${escapeHtml(v)}" class="w-full px-1.5 py-1 bg-transparent focus:bg-blue-50/50 rounded text-xs ${isAmt ? 'text-right font-bold text-emerald-900' : 'text-slate-800'} outline-none" /></td>`;
        }).join('');
        return `<tr>${tds}<td class="p-0.5 bg-white border-b border-slate-200 text-center"><button type="button" data-exp-delete="1" data-row-id="${r.id}" class="text-slate-400 hover:text-red-500 p-1"><i class="fa-solid fa-trash-can text-xs"></i></button></td></tr>`;
      }).join('');

  wrap.innerHTML = `
    <table id="expenses-data-table" class="border-collapse table-fixed" style="width:${totalWidth}px;">
      <colgroup>${colgroupHtml}</colgroup>
      <thead class="sticky top-0 z-10"><tr>${thHtml}</tr></thead>
      <tbody>${bodyHtml}</tbody>
      <tfoot class="sticky bottom-0 z-10">
        <tr class="bg-slate-100 border-t-2 border-slate-300">
          <td colspan="${cat.headers.length + 1}" class="py-2 px-3 text-xs font-extrabold text-slate-900">
            <div class="sticky left-3 inline-flex items-center gap-2 whitespace-nowrap">
              <span>현재 탭 합계 (${cat.rows.length}건):</span>
              <span id="expenses-foot-sum" class="text-emerald-700 text-sm">${formatCurrency(state.expenseCategorySums[catKey] || 0)}</span>
            </div>
          </td>
        </tr>
      </tfoot>
    </table>`;
}