// =========================================================================
// Imyoo Studio - js/orders.js (원본 100% 복원: 발주내역 관리)
// =========================================================================
import { appId } from './config.js';
import { state, runtime, localOrdersDocs } from './state.js';
import {
  escapeHtml, getLocalDateStr, formatCurrency, isStrictOrderNumber,
  parseOrderNumber, formatOrderNumber, isEnteredQtyValue, indexToExcelCol,
  normalizeHeaderKey, showToast, getCurrentEvent, getAllEventDates,
  isAuthorizedForOrdersAndExpenses, readSpreadsheetWorkbook,
  checkFirestorePayloadSize, escapeCsvField, downloadCsvRows
} from './utils.js';
import {
  isCloudConnected, runLocalCloudWrite, getOrdersDocRef, getEffectiveOrdersSource
} from './firebase.js';
import { notifyCloudDataUpdated, notifyLocalDataChanged } from './sync.js';

export function hasOrdersDraft() {
  return Boolean(state.ordersDraft && Array.isArray(state.ordersDraft.headers) && state.ordersDraft.headers.length > 0);
}

export function buildOrdersSummary(ordersData) {
  if (!ordersData) return null;
  let itemCount = 0;
  if (Array.isArray(ordersData.rows)) {
    itemCount = ordersData.rows.length;
  } else if (ordersData.rowsJson) {
    try { itemCount = JSON.parse(ordersData.rowsJson).length || 0; } catch (e) { itemCount = 0; }
  }
  return {
    fileName: ordersData.fileName || '',
    sheetName: ordersData.sheetName || '',
    itemCount,
    totalQty: Number(ordersData.totalQty) || 0,
    totalAmount: Number(ordersData.totalAmount) || 0,
    updatedAt: ordersData.updatedAt || Date.now()
  };
}

export function detectOrderColumnMapping(headers) {
  let vendorIdx = -1, itemIdx = -1, unitPriceIdx = -1, qtyIdx = -1, totalAmountIdx = -1;
  const norm = (headers || []).map(h => normalizeHeaderKey(h));

  norm.forEach((k, i) => {
    if (unitPriceIdx === -1 && (k.includes('업체단가') || k.includes('공급단가') || k.includes('매입단가') || k === '단가' || k.includes('단가') || k.includes('unitprice'))) unitPriceIdx = i;
  });
  norm.forEach((k, i) => {
    if (vendorIdx === -1 && i !== unitPriceIdx && !k.includes('단가') && (k.includes('업체') || k.includes('거래처') || k.includes('공급처') || k.includes('발주처') || k.includes('vendor'))) vendorIdx = i;
  });
  norm.forEach((k, i) => {
    if (itemIdx === -1 && i !== vendorIdx && i !== unitPriceIdx && (k.includes('품목') || k.includes('상품') || k.includes('제품') || k.includes('자재') || k.includes('item'))) itemIdx = i;
  });
  norm.forEach((k, i) => {
    if (qtyIdx === -1 && (k.includes('총수량') || k.includes('수량합계') || k.includes('합계수량') || k.includes('totalqty'))) qtyIdx = i;
  });
  if (qtyIdx === -1) {
    for (let i = norm.length - 1; i >= 0; i--) {
      if (norm[i] === '수량' || norm[i] === 'qty' || norm[i].includes('수량')) { qtyIdx = i; break; }
    }
  }
  norm.forEach((k, i) => {
    if (totalAmountIdx === -1 && i !== unitPriceIdx && i !== qtyIdx && !k.includes('단가') && !k.includes('수량') && (k.includes('총금액') || k.includes('합계금액') || k.includes('총합계') || k.includes('발주금액') || k.includes('금액합계'))) totalAmountIdx = i;
  });
  if (totalAmountIdx === -1) {
    norm.forEach((k, i) => {
      if (totalAmountIdx === -1 && i !== unitPriceIdx && i !== qtyIdx && !k.includes('단가') && !k.includes('수량') && (k.includes('금액') || k === '합계' || k.includes('total'))) totalAmountIdx = i;
    });
  }
  return { vendorIdx, itemIdx, unitPriceIdx, qtyIdx, totalAmountIdx };
}

export function getOrderBetweenPriceAndQtyCols(mapping, headerCount) {
  if (!mapping) return [];
  const { unitPriceIdx: u, qtyIdx: q } = mapping;
  if (u < 0 || q <= u + 1) return [];
  const res = [];
  for (let i = u + 1; i < q && i < headerCount; i++) {
    if (i === mapping.vendorIdx || i === mapping.itemIdx || i === mapping.totalAmountIdx) continue;
    res.push(i);
  }
  return res;
}

export function recalculateOrderRow(row, mapping, headers) {
  if (!row.cells) row.cells = {};
  if (!row.dailyQty) row.dailyQty = {};

  const unitPrice = Math.max(0, parseOrderNumber(mapping.unitPriceIdx >= 0 ? row.cells[String(mapping.unitPriceIdx)] : row.unitPrice));
  row.unitPrice = unitPrice;

  const betweenCols = getOrderBetweenPriceAndQtyCols(mapping, Array.isArray(headers) ? headers.length : Infinity);
  let betweenQtySum = 0, hasBetween = false;
  for (let i = 0; i < betweenCols.length; i++) {
    const val = row.cells[String(betweenCols[i])];
    if (isEnteredQtyValue(val)) { hasBetween = true; betweenQtySum += Math.max(0, parseOrderNumber(val)); }
  }

  let dailyQtySum = 0, hasDaily = false;
  const dailyVals = Object.values(row.dailyQty);
  for (let i = 0; i < dailyVals.length; i++) {
    if (isEnteredQtyValue(dailyVals[i])) { hasDaily = true; dailyQtySum += Math.max(0, parseOrderNumber(dailyVals[i])); }
  }

  const hasAnyAutoQty = hasBetween || hasDaily;
  let qty = 0;
  if (hasAnyAutoQty) {
    qty = betweenQtySum + dailyQtySum;
  } else {
    const rawQty = mapping.qtyIdx >= 0 ? row.cells[String(mapping.qtyIdx)] : row.qty;
    const parsedRawQty = Math.max(0, parseOrderNumber(rawQty));
    qty = (unitPrice > 0 && (rawQty === '' || rawQty === null || rawQty === undefined || parsedRawQty === 0)) ? 1 : parsedRawQty;
  }

  const rawTotalCell = mapping.totalAmountIdx >= 0 ? row.cells[String(mapping.totalAmountIdx)] : '';
  const rawTotal = mapping.totalAmountIdx >= 0 ? Math.max(0, parseOrderNumber(rawTotalCell)) : 0;
  const totalAmount = unitPrice > 0 ? Math.round(unitPrice * qty) : rawTotal;
  row.qty = qty;
  row.totalAmount = totalAmount;

  if (mapping.qtyIdx >= 0) row.cells[String(mapping.qtyIdx)] = qty > 0 ? formatOrderNumber(qty) : (hasAnyAutoQty ? '0' : '');
  if (mapping.totalAmountIdx >= 0) {
    if (unitPrice > 0) {
      row.cells[String(mapping.totalAmountIdx)] = totalAmount > 0 ? formatOrderNumber(totalAmount) : (hasAnyAutoQty ? '0' : '');
    } else {
      row.cells[String(mapping.totalAmountIdx)] = totalAmount > 0
        ? formatOrderNumber(totalAmount)
        : (isStrictOrderNumber(rawTotalCell) ? '0' : String(rawTotalCell ?? ''));
    }
  }
}

export function hydrateOrdersDraftFromEvent(ev) {
  if (!ev) return null;
  const saved = getEffectiveOrdersSource(ev);
  const remoteUpdatedAt = saved?.updatedAt || null;
  if (state.ordersDraftEventId === ev.id) {
    if (state.ordersDirty) return state.ordersDraft;
    if (state.ordersDraft && saved && (state.ordersDraft.updatedAt || null) === remoteUpdatedAt) return state.ordersDraft;
    if (!state.ordersDraft && !saved) return null;
  }

  if (!saved || !saved.headers) {
    state.ordersDraft = null;
    if (state.ordersDraftEventId !== ev.id) state.ordersSelectedDates = [];
    state.ordersDraftEventId = ev.id;
    state.ordersDirty = false;
    return null;
  }

  let rows = [];
  try { rows = saved.rowsJson ? JSON.parse(saved.rowsJson) : []; } catch (e) { rows = []; }
  const mapping = saved.mapping || detectOrderColumnMapping(saved.headers);
  rows.forEach(r => recalculateOrderRow(r, mapping, saved.headers));

  let restoredDates = [];
  if (Array.isArray(saved.selectedDates)) {
    restoredDates = Array.from(new Set(saved.selectedDates.filter(Boolean))).sort();
  } else {
    const used = new Set();
    rows.forEach(r => Object.entries(r.dailyQty || {}).forEach(([d, v]) => { if (isEnteredQtyValue(v)) used.add(d); }));
    restoredDates = Array.from(used).sort();
  }

  state.ordersSelectedDates = restoredDates;
  state.ordersDraft = {
    fileName: saved.fileName || '',
    sheetName: saved.sheetName || '',
    headers: [...saved.headers],
    mapping,
    rows,
    updatedAt: remoteUpdatedAt
  };
  state.ordersDraftEventId = ev.id;
  state.ordersDirty = false;
  if (rows.length > 0) state.ordersImportPanelOpen = false;
  return state.ordersDraft;
}

export function getSelectedOrderDisplayDates(ev) {
  const dayMap = new Map(getAllEventDates(ev).map(d => [d.date, d]));
  const dowArr = ['일', '월', '화', '수', '목', '금', '토'];
  return Array.from(new Set((state.ordersSelectedDates || []).filter(Boolean))).sort().map(dateStr => {
    if (dayMap.has(dateStr)) return dayMap.get(dateStr);
    const dt = new Date(dateStr + 'T00:00:00');
    return { date: dateStr, phase: '직접선택', label: isNaN(dt.getTime()) ? dateStr : `${dateStr} (${dowArr[dt.getDay()]})` };
  });
}

export function toggleOrdersImportPanel() {
  state.ordersImportPanelOpen = !state.ordersImportPanelOpen;
  document.getElementById('orders-import-panel')?.classList.toggle('hidden', !state.ordersImportPanelOpen);
}

function getCachedOrdersSheetAoa(ws, sheetName) {
  if (!ws || !ws['!ref']) return null;
  const decoded = XLSX.utils.decode_range(ws['!ref']);
  const cellCount = (decoded.e.r - decoded.s.r + 1) * (decoded.e.c - decoded.s.c + 1);
  if (cellCount > 250000) return null;
  const cacheKey = `${state.ordersFileName || ''}::${sheetName}`;
  if (state.ordersSheetAoaCache.has(cacheKey)) {
    return state.ordersSheetAoaCache.get(cacheKey);
  }
  const aoa = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: true,
    range: decoded
  });
  const entry = { decoded, aoa };
  state.ordersSheetAoaCache.set(cacheKey, entry);
  return entry;
}

export function handleOrdersExcelFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  if (typeof XLSX === 'undefined') { showToast('Excel 라이브러리를 불러오지 못했습니다.', 'error'); return; }
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const { wb, encoding } = readSpreadsheetWorkbook(file, e.target.result);
      state.ordersSheetAoaCache.clear();
      state.ordersWorkbook = wb;
      state.ordersFileName = file.name;
      const sheetSel = document.getElementById('orders-sheet-select');
      sheetSel.innerHTML = wb.SheetNames.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
      sheetSel.disabled = false;
      handleOrdersSheetChange();
      showToast(`[${file.name}] 시트 ${wb.SheetNames.length}개를 불러왔습니다.${encoding ? ` (CSV 인코딩: ${encoding})` : ''}`);
    } catch (err) {
      console.warn(err);
      showToast('엑셀/CSV 파일을 읽는 중 오류가 발생했습니다.', 'error');
    }
  };
  reader.readAsArrayBuffer(file);
}

export function handleOrdersSheetChange() {
  const wb = state.ordersWorkbook;
  const sheetName = document.getElementById('orders-sheet-select')?.value;
  if (!wb || !sheetName) return;
  const ws = wb.Sheets[sheetName];
  const ref = ws?.['!ref'];
  const rangeCtrl = document.getElementById('orders-range-controls');
  const dimBadge = document.getElementById('orders-sheet-dim-badge');
  if (!ref) {
    if (dimBadge) dimBadge.textContent = '빈 시트';
    rangeCtrl?.classList.add('hidden');
    return;
  }

  const decoded = XLSX.utils.decode_range(ref);
  const maxCol = Math.min(decoded.e.c, decoded.s.c + 60);
  const maxRow = decoded.e.r + 1;
  const colCapNote = decoded.e.c > maxCol
    ? ` · 시작 열 기준 최대 61개 열(${indexToExcelCol(decoded.s.c)}~${indexToExcelCol(maxCol)}) 표시`
    : '';
  if (dimBadge) dimBadge.textContent = `전체 범위: ${indexToExcelCol(decoded.s.c)}${decoded.s.r + 1} ~ ${indexToExcelCol(decoded.e.c)}${maxRow}${colCapNote}`;

  const colOpts = [];
  for (let c = decoded.s.c; c <= maxCol; c++) colOpts.push(`<option value="${c}">${indexToExcelCol(c)}열 (${c + 1})</option>`);
  const sSel = document.getElementById('orders-start-col');
  const eSel = document.getElementById('orders-end-col');
  sSel.innerHTML = colOpts.join('');
  eSel.innerHTML = colOpts.join('');
  sSel.value = String(decoded.s.c);
  eSel.value = String(maxCol);
  document.getElementById('orders-start-row').value = String(decoded.s.r + 1);
  document.getElementById('orders-end-row').value = String(maxRow);
  rangeCtrl?.classList.remove('hidden');
  updateOrdersHeaderPreview();
}

export function updateOrdersHeaderPreview() {
  const wb = state.ordersWorkbook;
  const sheetName = document.getElementById('orders-sheet-select')?.value;
  const previewEl = document.getElementById('orders-header-preview');
  const ws = wb && sheetName ? wb.Sheets[sheetName] : null;
  if (!ws || !ws['!ref'] || !previewEl) return;

  const sCol = Number(document.getElementById('orders-start-col')?.value || 0);
  const eCol = Number(document.getElementById('orders-end-col')?.value || sCol);
  const sRow = Math.max(1, Number(document.getElementById('orders-start-row')?.value || 1));
  const eRow = Math.max(sRow, Number(document.getElementById('orders-end-row')?.value || sRow));
  if (sCol > eCol) {
    previewEl.innerHTML = `<span class="text-red-600 font-bold">시작 열이 끝 열보다 큽니다. 열 범위를 다시 선택해 주세요.</span>`;
    return;
  }

  const cached = getCachedOrdersSheetAoa(ws, sheetName);
  const hdrAoa = cached ? null : XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: true,
    range: { s: { r: sRow - 1, c: sCol }, e: { r: sRow - 1, c: eCol } }
  });
  const headers = [];
  for (let i = 0; i <= eCol - sCol; i++) {
    let cellVal = '';
    if (cached) {
      const rOff = (sRow - 1) - cached.decoded.s.r;
      const cOff = (sCol + i) - cached.decoded.s.c;
      cellVal = (rOff >= 0 && cOff >= 0) ? String(cached.aoa[rOff]?.[cOff] ?? '').trim() : '';
    } else {
      cellVal = String(hdrAoa[0]?.[i] ?? '').trim();
    }
    headers.push(cellVal || `열_${indexToExcelCol(sCol + i)}`);
  }
  const m = detectOrderColumnMapping(headers);
  const badge = (idx, label, cls) => idx >= 0 ? `<span class="px-1.5 py-0.5 rounded ${cls} font-bold">${label}: ${escapeHtml(headers[idx])}</span>` : '';

  previewEl.innerHTML = `
    <div class="font-bold mb-1">선택 범위: ${indexToExcelCol(sCol)}${sRow} ~ ${indexToExcelCol(eCol)}${eRow} (${headers.length}개 열 · 약 ${Math.max(0, eRow - sRow)}개 데이터 행)</div>
    <div class="flex flex-wrap gap-1 mb-1">
      ${badge(m.vendorIdx, '업체', 'bg-blue-100 text-blue-800')}
      ${badge(m.itemIdx, '품목', 'bg-emerald-100 text-emerald-800')}
      ${badge(m.unitPriceIdx, '단가', 'bg-amber-100 text-amber-800')}
      ${badge(m.qtyIdx, '총수량', 'bg-purple-100 text-purple-800')}
      ${badge(m.totalAmountIdx, '총금액', 'bg-indigo-100 text-indigo-800')}
    </div>
    <div class="text-slate-600 break-all">전체 열: ${headers.map(h => escapeHtml(h)).join(' | ')}</div>`;
}

export function importOrdersFromSelectedRange() {
  const ev = getCurrentEvent();
  const wb = state.ordersWorkbook;
  const sheetName = document.getElementById('orders-sheet-select')?.value;
  if (!ev || !wb || !sheetName) { showToast('엑셀 파일과 시트를 먼저 선택해 주세요.', 'warning'); return; }
  const ws = wb.Sheets[sheetName];
  if (!ws || !ws['!ref']) { showToast('선택한 시트가 비어 있습니다.', 'warning'); return; }

  const sCol = Number(document.getElementById('orders-start-col')?.value || 0);
  const eCol = Number(document.getElementById('orders-end-col')?.value || sCol);
  const sRow = Math.max(1, Number(document.getElementById('orders-start-row')?.value || 1));
  const eRow = Math.max(sRow, Number(document.getElementById('orders-end-row')?.value || sRow));
  if (sCol > eCol) { showToast('시작 열은 끝 열보다 같거나 작아야 합니다.', 'warning'); return; }

  const cached = getCachedOrdersSheetAoa(ws, sheetName);
  const aoa = cached ? null : XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: true,
    range: { s: { r: sRow - 1, c: sCol }, e: { r: eRow - 1, c: eCol } }
  });
  const getCell = (rIdx, cIdx) => {
    if (cached) {
      const rOff = (sRow - 1 + rIdx) - cached.decoded.s.r;
      const cOff = (sCol + cIdx) - cached.decoded.s.c;
      if (rOff < 0 || cOff < 0) return '';
      return String(cached.aoa[rOff]?.[cOff] ?? '').trim();
    }
    return String(aoa[rIdx]?.[cIdx] ?? '').trim();
  };

  const headers = [];
  for (let i = 0; i <= eCol - sCol; i++) {
    headers.push(getCell(0, i) || `열_${indexToExcelCol(sCol + i)}`);
  }
  const mapping = detectOrderColumnMapping(headers);
  const rows = [];
  let skipped = 0;

  for (let r = 1; r <= eRow - sRow; r++) {
    const cells = {};
    let hasContent = false;
    for (let i = 0; i < headers.length; i++) {
      const val = getCell(r, i);
      cells[String(i)] = val;
      if (val !== '') hasContent = true;
    }
    if (!hasContent) { skipped++; continue; }
    const rowObj = { id: `ord_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 5)}`, cells, dailyQty: {}, unitPrice: 0, qty: 0, totalAmount: 0 };
    recalculateOrderRow(rowObj, mapping, headers);
    rows.push(rowObj);
  }

  state.ordersDraft = { fileName: state.ordersFileName || '', sheetName, headers, mapping, rows, updatedAt: null };
  state.ordersDraftEventId = ev.id;
  state.ordersDirty = true;
  state.ordersImportPanelOpen = false;
  state.ordersSearchKeyword = '';
  const searchEl = document.getElementById('orders-search-input');
  if (searchEl) searchEl.value = '';
  renderOrdersTab();
  showToast(`발주내역 ${rows.length}건을 가져왔습니다.${skipped > 0 ? ` (빈 행 ${skipped}건 제외)` : ''} 저장 버튼을 눌러 반영해 주세요.`);
}

export function buildOrdersDisplayColumnPlan(draft) {
  const headers = draft?.headers || [];
  const m = draft?.mapping || {};
  const betweenSet = new Set(getOrderBetweenPriceAndQtyCols(m, headers.length));
  const fixedCols = [];
  if (m.vendorIdx >= 0 && m.vendorIdx < headers.length) fixedCols.push(m.vendorIdx);
  if (m.itemIdx >= 0 && m.itemIdx < headers.length && m.itemIdx !== m.vendorIdx) fixedCols.push(m.itemIdx);
  const fixedSet = new Set(fixedCols);
  const scrollCols = [];
  let insertDatesAfterIdx = -1;
  for (let i = 0; i < headers.length; i++) {
    if (fixedSet.has(i)) continue;
    scrollCols.push(i);
    if (i === m.totalAmountIdx) insertDatesAfterIdx = scrollCols.length - 1;
  }
  if (insertDatesAfterIdx === -1) insertDatesAfterIdx = scrollCols.length - 1;
  return { fixedCols, scrollCols, betweenSet, insertDatesAfterIdx };
}

function rowMatchesOrderKeyword(row, headers, kwLower) {
  if (!kwLower) return true;
  for (let i = 0; i < headers.length; i++) {
    if (String(row.cells?.[String(i)] ?? '').toLowerCase().includes(kwLower)) return true;
  }
  return false;
}

function getFilteredOrderRows(draft) {
  const rows = draft?.rows || [];
  const kw = (state.ordersSearchKeyword || '').trim().toLowerCase();
  return kw ? rows.filter(r => rowMatchesOrderKeyword(r, draft.headers || [], kw)) : rows;
}

export function updateOrdersSaveAndKpiUI() {
  const draft = state.ordersDraft;
  const hasDraft = Boolean(draft && Array.isArray(draft.headers) && draft.headers.length > 0);
  const isDirtyWithDraft = Boolean(state.ordersDirty && hasDraft);
  document.getElementById('orders-dirty-badge')?.classList.toggle('hidden', !isDirtyWithDraft);
  const saveBtn = document.getElementById('orders-save-btn');
  if (saveBtn) saveBtn.disabled = !isDirtyWithDraft;

  const rows = draft?.rows || [];
  let totalQty = 0, totalAmt = 0;
  for (let i = 0; i < rows.length; i++) {
    totalQty += Number(rows[i].qty) || 0;
    totalAmt += Number(rows[i].totalAmount) || 0;
  }
  document.getElementById('orders-kpi-count').textContent = rows.length.toLocaleString('ko-KR');
  document.getElementById('orders-kpi-qty').textContent = formatOrderNumber(totalQty);
  document.getElementById('orders-kpi-amount').textContent = formatCurrency(totalAmt);
}

export function updateOrdersFooterSums() {
  const ev = getCurrentEvent();
  const draft = state.ordersDraft;
  if (!ev || !draft) return;

  const betweenCols = getOrderBetweenPriceAndQtyCols(draft.mapping || {}, draft.headers.length);
  const displayDates = getSelectedOrderDisplayDates(ev);
  const filtered = getFilteredOrderRows(draft);

  let sumQty = 0, sumAmt = 0;
  const betweenSums = new Array(betweenCols.length).fill(0);
  const dateSums = new Array(displayDates.length).fill(0);

  for (let r = 0; r < filtered.length; r++) {
    const row = filtered[r];
    sumQty += Number(row.qty) || 0;
    sumAmt += Number(row.totalAmount) || 0;
    for (let b = 0; b < betweenCols.length; b++) {
      const val = row.cells?.[String(betweenCols[b])];
      if (isEnteredQtyValue(val)) betweenSums[b] += Math.max(0, parseOrderNumber(val));
    }
    for (let d = 0; d < displayDates.length; d++) {
      const dv = row.dailyQty?.[displayDates[d].date];
      if (isEnteredQtyValue(dv)) dateSums[d] += Math.max(0, parseOrderNumber(dv));
    }
  }

  const qtyFt = document.getElementById('orders-foot-qty');
  const amtFt = document.getElementById('orders-foot-amount');
  if (qtyFt) qtyFt.textContent = formatOrderNumber(sumQty);
  if (amtFt) amtFt.textContent = formatCurrency(sumAmt);

  betweenCols.forEach((ci, i) => {
    const el = document.getElementById(`orders-foot-col-${ci}`);
    if (el) el.textContent = betweenSums[i] > 0 ? formatOrderNumber(betweenSums[i]) : '-';
  });
  displayDates.forEach((d, i) => {
    const el = document.getElementById(`orders-foot-date-${d.date}`);
    if (el) el.textContent = dateSums[i] > 0 ? formatOrderNumber(dateSums[i]) : '-';
  });
  updateOrdersSaveAndKpiUI();
}

function syncOrderRowComputedDOM(row, mapping, skipQtyInputValue = false) {
  if (mapping.qtyIdx >= 0 && !skipQtyInputValue) {
    const qEl = document.getElementById(`ord-cell-${row.id}-${mapping.qtyIdx}`);
    if (qEl) qEl.value = row.cells[String(mapping.qtyIdx)] ?? '';
  }
  if (mapping.totalAmountIdx >= 0) {
    const tEl = document.getElementById(`ord-cell-${row.id}-${mapping.totalAmountIdx}`);
    if (tEl) tEl.value = row.cells[String(mapping.totalAmountIdx)] ?? '';
  }
}

function renderOrdersDatePickerChips(ev, draft) {
  const chipsEl = document.getElementById('orders-date-picker-chips');
  if (!chipsEl || !ev) return;
  const selectedSet = new Set(state.ordersSelectedDates || []);
  const allEventDates = getAllEventDates(ev);
  const eventDateSet = new Set(allEventDates.map(d => d.date));
  const extraDates = (state.ordersSelectedDates || []).filter(d => !eventDateSet.has(d)).sort();

  const qtyCountByDate = {};
  (draft?.rows || []).forEach(r => Object.entries(r.dailyQty || {}).forEach(([d, v]) => {
    if (isEnteredQtyValue(v) && parseOrderNumber(v) > 0) qtyCountByDate[d] = (qtyCountByDate[d] || 0) + 1;
  }));

  const makeChip = (dateStr, shortLabel, isPrep, isExtra = false) => {
    const active = selectedSet.has(dateStr);
    const cnt = qtyCountByDate[dateStr] || 0;
    const cls = active
      ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
      : isPrep ? 'bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200'
      : 'bg-blue-50/70 hover:bg-blue-100 text-blue-700 border-blue-200';
    return `<button type="button" data-date="${dateStr}" title="${dateStr}${isExtra ? ' (직접추가)' : isPrep ? ' (준비기간)' : ' (본행사)'}" class="px-2 py-1 rounded-lg border text-[11px] font-bold transition inline-flex items-center gap-1 ${cls}"><span>${shortLabel}</span>${cnt > 0 ? `<span class="px-1 rounded-full text-[9px] font-extrabold ${active ? 'bg-white text-emerald-700' : 'bg-amber-200 text-amber-900'}">${cnt}</span>` : ''}</button>`;
  };

  const parts = allEventDates.map(d => makeChip(d.date, `${d.date.slice(5).replace('-', '/')}${d.phase.includes('행사준비') && !d.phase.includes('본행사') ? '(준)' : ''}`, d.phase.includes('행사준비') && !d.phase.includes('본행사'), false));
  extraDates.forEach(d => parts.push(makeChip(d, d.slice(5).replace('-', '/'), false, true)));
  chipsEl.innerHTML = parts.length > 0 ? parts.join('') : `<span class="text-[11px] text-slate-400">행사에 설정된 날짜가 없습니다.</span>`;
}

export function toggleOrderDateColumn(dateStr) {
  const draft = state.ordersDraft;
  const hasDraft = Boolean(draft && Array.isArray(draft.headers) && draft.headers.length > 0);
  const set = new Set(Array.isArray(state.ordersSelectedDates) ? state.ordersSelectedDates : []);
  if (set.has(dateStr)) {
    set.delete(dateStr);
    if (hasDraft) {
      let removedQty = false;
      draft.rows.forEach(r => {
        if (r.dailyQty && Object.prototype.hasOwnProperty.call(r.dailyQty, dateStr)) {
          if (isEnteredQtyValue(r.dailyQty[dateStr])) removedQty = true;
          delete r.dailyQty[dateStr];
          recalculateOrderRow(r, draft.mapping, draft.headers);
        }
      });
      if (removedQty) showToast(`${dateStr} 열을 제외하고 총수량·총금액을 재계산했습니다.`);
    }
  } else {
    set.add(dateStr);
  }
  state.ordersSelectedDates = Array.from(set).sort();
  state.ordersDirty = hasDraft;
  renderOrdersTab();
}

export function addCustomOrderDateColumn() {
  const input = document.getElementById('orders-custom-date-input');
  const dateStr = input?.value || '';
  if (!dateStr) { showToast('추가할 날짜를 선택해 주세요.', 'warning'); return; }
  const selected = Array.isArray(state.ordersSelectedDates) ? state.ordersSelectedDates : [];
  const hasDraft = Boolean(state.ordersDraft && Array.isArray(state.ordersDraft.headers) && state.ordersDraft.headers.length > 0);
  if (!selected.includes(dateStr)) {
    state.ordersSelectedDates = [...selected, dateStr].sort();
    if (hasDraft) state.ordersDirty = true;
    else showToast(`${dateStr} 날짜가 선택되었습니다. 엑셀 가져오기 또는 [+ 품목 행 추가] 후 함께 저장됩니다.`);
  }
  if (input) input.value = '';
  renderOrdersTab();
}

export function clearAllSelectedOrderDates() {
  if (!Array.isArray(state.ordersSelectedDates) || state.ordersSelectedDates.length === 0) return;
  state.ordersSelectedDates = [];
  const draft = state.ordersDraft;
  const hasDraft = Boolean(draft && Array.isArray(draft.headers) && draft.headers.length > 0);
  if (hasDraft) {
    draft.rows.forEach(r => {
      if (r.dailyQty && Object.keys(r.dailyQty).length > 0) {
        r.dailyQty = {};
        recalculateOrderRow(r, draft.mapping, draft.headers);
      }
    });
    state.ordersDirty = true;
  } else {
    state.ordersDirty = false;
  }
  renderOrdersTab();
  showToast('선택된 날짜 열이 모두 해제되었습니다.');
}

export function handleOrdersSearch(val) {
  state.ordersSearchKeyword = val || '';
  if (runtime.ordersSearchDebounceTimer) clearTimeout(runtime.ordersSearchDebounceTimer);
  runtime.ordersSearchDebounceTimer = setTimeout(() => {
    runtime.ordersSearchDebounceTimer = null;
    const draft = state.ordersDraft;
    if (!draft) return;
    const kw = state.ordersSearchKeyword.trim().toLowerCase();
    let visibleCount = 0;
    for (let i = 0; i < draft.rows.length; i++) {
      const row = draft.rows[i];
      const matched = rowMatchesOrderKeyword(row, draft.headers || [], kw);
      document.getElementById(`ord-row-${row.id}`)?.classList.toggle('hidden', !matched);
      if (matched) visibleCount++;
    }
    document.getElementById('orders-search-empty-row')?.classList.toggle('hidden', visibleCount > 0);
    updateOrdersFooterSums();
  }, 150);
}

function formatOrderQtyInputBlur(inputEl) {
  if (!inputEl) return;
  const raw = inputEl.value.trim();
  if (raw !== '' && isEnteredQtyValue(raw)) {
    inputEl.value = formatOrderNumber(Math.max(0, parseOrderNumber(raw)));
  }
}

export function handleOrderCellChange(rowId, colIdx, rawVal) {
  const draft = state.ordersDraft;
  if (!draft) return;
  const row = draft.rows.find(r => r.id === rowId);
  if (!row) return;
  if (!row.cells) row.cells = {};

  const m = draft.mapping || {};
  const betweenCols = getOrderBetweenPriceAndQtyCols(m, draft.headers.length);
  const isNum = colIdx === m.unitPriceIdx || colIdx === m.qtyIdx || colIdx === m.totalAmountIdx || betweenCols.includes(colIdx);
  const isQtyCol = betweenCols.includes(colIdx) || colIdx === m.qtyIdx;
  const isValidNumber = isQtyCol ? isEnteredQtyValue(rawVal) : isStrictOrderNumber(rawVal);

  let nextVal = rawVal;
  if (isNum && isValidNumber && parseOrderNumber(rawVal) < 0) {
    nextVal = '0';
    const el = document.getElementById(`ord-cell-${rowId}-${colIdx}`);
    if (el) el.value = '0';
  }
  row.cells[String(colIdx)] = nextVal;
  state.ordersDirty = true;

  const isManualTotal = colIdx === m.totalAmountIdx && row.unitPrice === 0;
  if (!isManualTotal) {
    recalculateOrderRow(row, m, draft.headers);
    syncOrderRowComputedDOM(row, m, colIdx === m.qtyIdx);
  } else {
    row.totalAmount = Math.max(0, parseOrderNumber(nextVal));
  }
  updateOrdersFooterSums();
}

export function handleOrderCellBlur(rowId, colIdx, inputEl) {
  const draft = state.ordersDraft;
  if (!draft) return;
  const row = draft.rows.find(r => r.id === rowId);
  if (!row) return;
  const m = draft.mapping || {};
  const betweenCols = getOrderBetweenPriceAndQtyCols(m, draft.headers.length);

  if (betweenCols.includes(colIdx)) {
    formatOrderQtyInputBlur(inputEl);
    row.cells[String(colIdx)] = inputEl.value;
  } else if (colIdx === m.qtyIdx) {
    recalculateOrderRow(row, m, draft.headers);
    syncOrderRowComputedDOM(row, m, false);
  } else if (colIdx === m.unitPriceIdx && isStrictOrderNumber(inputEl.value)) {
    inputEl.value = formatOrderNumber(Math.max(0, parseOrderNumber(inputEl.value)));
    row.cells[String(colIdx)] = inputEl.value;
  } else if (colIdx === m.totalAmountIdx && row.unitPrice === 0 && isStrictOrderNumber(inputEl.value)) {
    const formattedTotal = formatOrderNumber(Math.max(0, parseOrderNumber(inputEl.value)));
    inputEl.value = formattedTotal;
    row.cells[String(colIdx)] = formattedTotal;
    row.totalAmount = Math.max(0, parseOrderNumber(formattedTotal));
  }
  updateOrdersFooterSums();
}

export function handleOrderDailyQtyChange(rowId, dateStr, rawVal) {
  const draft = state.ordersDraft;
  if (!draft) return;
  const row = draft.rows.find(r => r.id === rowId);
  if (!row) return;
  if (!row.dailyQty) row.dailyQty = {};

  const trimmed = String(rawVal ?? '').trim();
  if (trimmed === '') delete row.dailyQty[dateStr];
  else {
    const num = Math.max(0, parseOrderNumber(trimmed));
    row.dailyQty[dateStr] = String(num);
    if (parseOrderNumber(trimmed) < 0) {
      const el = document.getElementById(`ord-daily-${rowId}-${dateStr}`);
      if (el) el.value = '0';
    }
  }
  state.ordersDirty = true;
  recalculateOrderRow(row, draft.mapping, draft.headers);
  syncOrderRowComputedDOM(row, draft.mapping, false);
  updateOrdersFooterSums();
}

export function addManualOrderRow() {
  const ev = getCurrentEvent();
  if (!ev) return;
  if (runtime.ordersSearchDebounceTimer) {
    clearTimeout(runtime.ordersSearchDebounceTimer);
    runtime.ordersSearchDebounceTimer = null;
  }
  const searchEl = document.getElementById('orders-search-input');
  const hadSearch = Boolean((state.ordersSearchKeyword || '').trim() || (searchEl?.value || '').trim());
  if (hadSearch) {
    state.ordersSearchKeyword = '';
    if (searchEl) searchEl.value = '';
  }

  if (!state.ordersDraft || !Array.isArray(state.ordersDraft.headers) || state.ordersDraft.headers.length === 0) {
    const headers = ['업체', '품목', '단가', '총수량', '총금액', '비고'];
    state.ordersDraft = { fileName: '직접입력', sheetName: '기본', headers, mapping: detectOrderColumnMapping(headers), rows: [], updatedAt: null };
    state.ordersDraftEventId = ev.id;
  }
  const newRowId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const cells = {};
  state.ordersDraft.headers.forEach((_, i) => { cells[String(i)] = ''; });
  state.ordersDraft.rows.push({ id: newRowId, cells, dailyQty: {}, unitPrice: 0, qty: 0, totalAmount: 0 });
  state.ordersDirty = true;
  renderOrdersTab();

  if (hadSearch) {
    showToast('검색 필터를 해제하고 새 품목 행을 추가했습니다.');
  }
  requestAnimationFrame(() => {
    const newRowEl = document.getElementById(`ord-row-${newRowId}`);
    if (newRowEl) {
      newRowEl.scrollIntoView({ block: 'nearest' });
      newRowEl.querySelector('input')?.focus();
    }
  });
}

export function deleteOrderRow(rowId) {
  if (!state.ordersDraft) return;
  state.ordersDraft.rows = state.ordersDraft.rows.filter(r => r.id !== rowId);
  state.ordersDirty = true;
  renderOrdersTab();
}

export function resetOrdersLocalUI() {
  if (runtime.ordersSearchDebounceTimer) { clearTimeout(runtime.ordersSearchDebounceTimer); runtime.ordersSearchDebounceTimer = null; }
  state.ordersSheetAoaCache.clear();
  state.ordersWorkbook = null;
  state.ordersFileName = '';
  state.ordersDraft = null;
  state.ordersDirty = false;
  state.ordersSearchKeyword = '';
  state.ordersSelectedDates = [];
  state.ordersImportPanelOpen = true;
  const fileEl = document.getElementById('orders-excel-file'); if (fileEl) fileEl.value = '';
  const sheetSel = document.getElementById('orders-sheet-select');
  if (sheetSel) { sheetSel.innerHTML = '<option value="">파일을 먼저 선택하세요</option>'; sheetSel.disabled = true; }
  const dimBadge = document.getElementById('orders-sheet-dim-badge'); if (dimBadge) dimBadge.textContent = '전체 범위: -';
  document.getElementById('orders-range-controls')?.classList.add('hidden');
  const prevEl = document.getElementById('orders-header-preview'); if (prevEl) prevEl.innerHTML = '';
  const searchEl = document.getElementById('orders-search-input'); if (searchEl) searchEl.value = '';
  const customDateEl = document.getElementById('orders-custom-date-input'); if (customDateEl) customDateEl.value = '';
}

export async function clearOrdersData() {
  if (runtime.isClearingOrders) return;
  const ev = getCurrentEvent();
  if (ev && !isAuthorizedForOrdersAndExpenses(ev)) {
    showToast('관리자 또는 해당 행사의 디렉터 권한이 필요합니다.', 'error');
    return;
  }
  if (state.ordersLoading) {
    showToast('발주내역을 불러오는 중입니다. 잠시 후 다시 시도해 주세요.', 'warning');
    return;
  }
  const hasRemoteOrders = Boolean(ev && (ev.ordersSummary || ev.ordersData || state.ordersRemoteDoc));
  if (ev && hasRemoteOrders) {
    runtime.isClearingOrders = true;
    const prevOwnOrdersClearedEventId = runtime.lastOwnOrdersClearedEventId;
    const prevOwnOrdersUpdatedAt = runtime.lastOwnOrdersUpdatedAt;
    try {
      if (isCloudConnected()) {
        runtime.lastOwnOrdersClearedEventId = ev.id;
        runtime.lastOwnOrdersUpdatedAt = null;
        await runLocalCloudWrite(async () => {
          const batch = runtime.fsMod.writeBatch(runtime.db);
          batch.delete(getOrdersDocRef(ev.id));
          batch.update(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id), {
            ordersSummary: null,
            ordersData: runtime.fsMod.deleteField()
          });
          await batch.commit();
        });
      } else {
        localOrdersDocs.delete(ev.id);
      }
      ev.ordersSummary = null;
      delete ev.ordersData;
      state.ordersRemoteDoc = null;
      state.ordersRemoteLoadedEventId = ev.id;
      if (isCloudConnected()) notifyCloudDataUpdated();
      else notifyLocalDataChanged(ev.id);
    } catch (err) {
      runtime.lastOwnOrdersClearedEventId = prevOwnOrdersClearedEventId;
      runtime.lastOwnOrdersUpdatedAt = prevOwnOrdersUpdatedAt;
      console.warn(err);
      showToast('저장된 발주내역 초기화에 실패하여 기존 데이터를 유지했습니다.', 'error');
      return;
    } finally {
      runtime.isClearingOrders = false;
    }
  }
  resetOrdersLocalUI();
  state.ordersDraftEventId = ev ? ev.id : null;
  renderOrdersTab();
  showToast('발주내역 및 선택된 파일이 모두 초기화되었습니다.');
}

export async function saveOrdersData() {
  const ev = getCurrentEvent();
  const draft = state.ordersDraft;
  if (!ev) {
    showToast('선택된 행사가 없습니다.', 'warning');
    return false;
  }
  if (!isAuthorizedForOrdersAndExpenses(ev)) {
    showToast('관리자 또는 해당 행사의 디렉터 권한이 필요합니다.', 'error');
    return false;
  }
  if (!draft || !Array.isArray(draft.headers) || draft.headers.length === 0) {
    state.ordersDirty = false;
    updateOrdersSaveAndKpiUI();
    showToast('저장할 발주 품목 데이터가 없습니다. 엑셀 가져오기 또는 [+ 품목 행 추가]를 먼저 진행해 주세요.', 'warning');
    return false;
  }

  const updatedAt = Date.now();
  const totalAmount = draft.rows.reduce((s, r) => s + (Number(r.totalAmount) || 0), 0);
  const totalQty = draft.rows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
  const ordersDocPayload = {
    fileName: draft.fileName || '',
    sheetName: draft.sheetName || '',
    headers: draft.headers || [],
    mapping: draft.mapping || {},
    rowsJson: JSON.stringify(draft.rows || []),
    selectedDates: state.ordersSelectedDates || [],
    totalAmount,
    totalQty,
    updatedAt
  };
  if (!checkFirestorePayloadSize(ordersDocPayload, '발주내역')) return false;
  const ordersSummary = {
    fileName: draft.fileName || '',
    sheetName: draft.sheetName || '',
    itemCount: (draft.rows || []).length,
    totalQty,
    totalAmount,
    updatedAt
  };
  const prevOwnOrdersUpdatedAt = runtime.lastOwnOrdersUpdatedAt;
  const prevOwnOrdersClearedEventId = runtime.lastOwnOrdersClearedEventId;
  const hadMigrated = runtime.migratedOrdersIds.has(ev.id);
  try {
    if (isCloudConnected()) {
      runtime.lastOwnOrdersUpdatedAt = updatedAt;
      runtime.lastOwnOrdersClearedEventId = null;
      runtime.migratedOrdersIds.add(ev.id);
      await runLocalCloudWrite(async () => {
        const batch = runtime.fsMod.writeBatch(runtime.db);
        batch.set(getOrdersDocRef(ev.id), ordersDocPayload);
        batch.update(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id), {
          ordersSummary,
          ordersData: runtime.fsMod.deleteField()
        });
        await batch.commit();
      });
    } else {
      localOrdersDocs.set(ev.id, ordersDocPayload);
      ev.ordersSummary = ordersSummary;
      delete ev.ordersData;
    }
    state.ordersRemoteDoc = ordersDocPayload;
    state.ordersRemoteLoadedEventId = ev.id;
    draft.updatedAt = updatedAt;
    state.ordersDirty = false;
    updateOrdersSaveAndKpiUI();
    if (isCloudConnected()) notifyCloudDataUpdated();
    else notifyLocalDataChanged(ev.id);
    showToast('발주내역이 저장되었습니다.');
    return true;
  } catch (err) {
    runtime.lastOwnOrdersUpdatedAt = prevOwnOrdersUpdatedAt;
    runtime.lastOwnOrdersClearedEventId = prevOwnOrdersClearedEventId;
    if (!hadMigrated) runtime.migratedOrdersIds.delete(ev.id);
    console.warn(err);
    showToast('발주내역 저장 중 오류가 발생했습니다. (별도 문서 1MiB 한도 초과 여부 확인)', 'error');
    return false;
  }
}

export function exportOrdersToCSV() {
  const ev = getCurrentEvent();
  const draft = state.ordersDraft;
  if (!ev || !draft || draft.rows.length === 0) { showToast('내보낼 발주내역이 없습니다.', 'warning'); return; }
  const { fixedCols, scrollCols, insertDatesAfterIdx } = buildOrdersDisplayColumnPlan(draft);
  const displayDates = getSelectedOrderDisplayDates(ev);
  const headerLine = [];
  fixedCols.forEach(ci => headerLine.push(draft.headers[ci]));
  scrollCols.forEach((ci, pos) => {
    headerLine.push(draft.headers[ci]);
    if (pos === insertDatesAfterIdx) displayDates.forEach(d => headerLine.push(d.date));
  });
  const csvRows = [headerLine.map(escapeCsvField).join(',')];
  draft.rows.forEach(r => {
    const line = [];
    fixedCols.forEach(ci => line.push(r.cells?.[String(ci)] ?? ''));
    scrollCols.forEach((ci, pos) => {
      line.push(r.cells?.[String(ci)] ?? '');
      if (pos === insertDatesAfterIdx) displayDates.forEach(d => line.push(r.dailyQty?.[d.date] ?? ''));
    });
    csvRows.push(line.map(escapeCsvField).join(','));
  });
  downloadCsvRows(csvRows, `${(ev.eventName || '행사').replace(/[\\/:*?"<>|]/g, '_')}_발주내역_${getLocalDateStr()}.csv`);
  showToast('발주내역이 CSV로 저장되었습니다.');
}

export function renderOrdersTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const wrap = document.getElementById('orders-table-wrapper');
  if (state.ordersLoading && !state.ordersDirty && !ev.ordersData) {
    document.getElementById('orders-import-panel')?.classList.add('hidden');
    document.getElementById('orders-dirty-badge')?.classList.add('hidden');
    const saveBtn = document.getElementById('orders-save-btn');
    if (saveBtn) saveBtn.disabled = true;
    const sum = ev.ordersSummary;
    document.getElementById('orders-kpi-count').textContent = sum ? Number(sum.itemCount || 0).toLocaleString('ko-KR') : '-';
    document.getElementById('orders-kpi-qty').textContent = sum ? formatOrderNumber(sum.totalQty || 0) : '-';
    document.getElementById('orders-kpi-amount').textContent = sum ? formatCurrency(sum.totalAmount || 0) : '-';
    if (wrap) {
      wrap.innerHTML = `<div class="p-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2"><div class="w-6 h-6 border-2 border-indigo-200 border-t-indigo-600 rounded-full animate-spin"></div><span>발주내역을 불러오고 있습니다...</span></div>`;
    }
    return;
  }

  const draft = hydrateOrdersDraftFromEvent(ev);
  document.getElementById('orders-import-panel')?.classList.toggle('hidden', !state.ordersImportPanelOpen);
  renderOrdersDatePickerChips(ev, draft);

  if (!wrap) return;
  if (!draft || !Array.isArray(draft.headers) || draft.headers.length === 0) {
    state.ordersDirty = false;
    const pendingDateCount = Array.isArray(state.ordersSelectedDates) ? state.ordersSelectedDates.length : 0;
    const pendingDateHint = pendingDateCount > 0
      ? `<div class="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold"><i class="fa-solid fa-calendar-check"></i><span>선택된 날짜 열 ${pendingDateCount}개가 대기 중입니다. 엑셀 가져오기 또는 [+ 품목 행 추가] 후 함께 반영·저장됩니다.</span></div>`
      : '';
    wrap.innerHTML = `<div class="p-10 text-center text-xs text-slate-400"><div>엑셀 범위 가져오기를 진행하거나 [+ 품목 행 추가] 버튼을 눌러 발주내역을 입력해 주세요.</div>${pendingDateHint}</div>`;
    updateOrdersSaveAndKpiUI();
    return;
  }

  const m = draft.mapping || {};
  const { fixedCols, scrollCols, betweenSet, insertDatesAfterIdx } = buildOrdersDisplayColumnPlan(draft);
  const displayDates = getSelectedOrderDisplayDates(ev);
  const kw = (state.ordersSearchKeyword || '').trim().toLowerCase();
  const hasSecondSticky = fixedCols.length >= 2;
  const totalColCount = fixedCols.length + scrollCols.length + displayDates.length + 1;

  const getColWidthCls = (ci) => {
    if (betweenSet.has(ci) || ci === m.qtyIdx) return 'w-[76px] min-w-[76px] max-w-[76px] box-border';
    if (ci === m.unitPriceIdx) return 'w-[100px] min-w-[100px] box-border';
    if (ci === m.totalAmountIdx) return 'w-[110px] min-w-[110px] box-border';
    return 'w-[100px] min-w-[100px] box-border';
  };

  const theadParts = [];
  fixedCols.forEach((ci, idx) => {
    const stCls = idx === 0 ? `order-sticky-col-1 ${hasSecondSticky ? '' : 'no-col-2'} z-30` : 'order-sticky-col-2 z-30';
    theadParts.push(`<th class="py-2 px-2 bg-slate-100 border-b border-r border-slate-200 text-[11px] font-extrabold text-slate-800 ${stCls}">${escapeHtml(draft.headers[ci])}</th>`);
  });

  const dateHeadersHtml = displayDates.map(d => `
    <th class="py-1.5 px-1 bg-emerald-50 border-b border-r border-emerald-200 text-[10px] font-extrabold text-emerald-900 w-[84px] min-w-[84px] text-center align-middle">
      <div class="flex items-center justify-center gap-0.5 leading-tight">
        <span>${d.date.slice(5).replace('-', '/')}</span>
        <button type="button" data-ord-remove-date="1" data-date="${d.date}" title="이 날짜 열 제외" class="text-emerald-600 hover:text-red-600 px-0.5"><i class="fa-solid fa-xmark text-[9px]"></i></button>
      </div>
      <div class="text-[9px] font-semibold text-emerald-700">${d.label.slice(-3)}</div>
    </th>`).join('');

  scrollCols.forEach((ci, pos) => {
    const thBg = ci === m.totalAmountIdx ? 'bg-indigo-50 text-indigo-900' : ci === m.qtyIdx ? 'bg-purple-50 text-purple-900' : betweenSet.has(ci) ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700';
    theadParts.push(`<th class="py-2 px-1.5 ${thBg} border-b border-r border-slate-200 text-[11px] font-bold text-center break-words leading-tight ${getColWidthCls(ci)}">${escapeHtml(draft.headers[ci])}</th>`);
    if (pos === insertDatesAfterIdx && dateHeadersHtml) theadParts.push(dateHeadersHtml);
  });
  theadParts.push(`<th class="py-2 px-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 w-[48px] min-w-[48px] text-center">삭제</th>`);

  let visibleCount = 0;
  const tbodyRowsHtml = draft.rows.map(row => {
    const matched = rowMatchesOrderKeyword(row, draft.headers, kw);
    if (matched) visibleCount++;
    const tds = [];

    fixedCols.forEach((ci, idx) => {
      const stCls = idx === 0 ? `order-sticky-col-1 ${hasSecondSticky ? '' : 'no-col-2'} z-10` : 'order-sticky-col-2 z-10';
      const v = row.cells?.[String(ci)] ?? '';
      tds.push(`<td class="p-1 bg-white border-b border-r border-slate-200 ${stCls}"><input type="text" id="ord-cell-${row.id}-${ci}" data-ord-cell="1" data-row-id="${row.id}" data-col-idx="${ci}" value="${escapeHtml(v)}" class="w-full px-1.5 py-1 bg-transparent hover:bg-slate-50 focus:bg-blue-50/50 rounded text-xs font-semibold text-slate-900 outline-none" /></td>`);
    });

    const dateCellsHtml = displayDates.map(d => {
      const dv = row.dailyQty?.[d.date] ?? '';
      return `<td class="p-1 bg-emerald-50/20 border-b border-r border-slate-200 w-[84px] min-w-[84px]"><input type="number" min="0" step="any" inputmode="decimal" id="ord-daily-${row.id}-${d.date}" data-ord-daily="1" data-row-id="${row.id}" data-date="${d.date}" value="${escapeHtml(dv)}" placeholder="-" class="w-full px-1 py-1 bg-white/80 border border-emerald-200/70 focus:border-emerald-500 rounded text-xs font-bold text-right text-emerald-900 outline-none" /></td>`;
    }).join('');

    scrollCols.forEach((ci, pos) => {
      const v = row.cells?.[String(ci)] ?? '';
      const isBetween = betweenSet.has(ci), isQty = ci === m.qtyIdx, isPrice = ci === m.unitPriceIdx, isTotal = ci === m.totalAmountIdx;
      const alignCls = (isBetween || isQty || isPrice || isTotal) ? 'text-right font-bold' : 'text-left';
      const cellBg = isTotal ? 'bg-indigo-50/30 text-indigo-900' : isQty ? 'bg-purple-50/30 text-purple-900' : isBetween ? 'bg-amber-50/20 text-slate-800' : 'bg-white text-slate-800';
      tds.push(`<td class="p-1 ${cellBg} border-b border-r border-slate-200 ${getColWidthCls(ci)}"><input type="text" id="ord-cell-${row.id}-${ci}" data-ord-cell="1" data-row-id="${row.id}" data-col-idx="${ci}" value="${escapeHtml(v)}" class="w-full px-1 py-1 bg-transparent focus:bg-white rounded text-xs ${alignCls} outline-none box-border" /></td>`);
      if (pos === insertDatesAfterIdx && dateCellsHtml) tds.push(dateCellsHtml);
    });

    tds.push(`<td class="p-1 bg-white border-b border-slate-200 text-center w-[48px] min-w-[48px]"><button type="button" data-ord-delete="1" data-row-id="${row.id}" class="text-slate-400 hover:text-red-500 p-1"><i class="fa-solid fa-trash-can text-xs"></i></button></td>`);
    return `<tr id="ord-row-${row.id}" class="${matched ? '' : 'hidden'} hover:bg-slate-50/60">${tds.join('')}</tr>`;
  }).join('');

  const tfootParts = [];
  fixedCols.forEach((ci, idx) => {
    const stCls = idx === 0 ? `order-sticky-col-1 ${hasSecondSticky ? '' : 'no-col-2'} z-30` : 'order-sticky-col-2 z-30';
    tfootParts.push(`<td class="py-2 px-2 bg-slate-100 border-t-2 border-r border-slate-300 text-xs font-extrabold text-slate-900 ${stCls}">${idx === 0 ? '합계' : ''}</td>`);
  });
  const dateFootHtml = displayDates.map(d => `<td id="orders-foot-date-${d.date}" class="py-2 px-1.5 bg-emerald-100/70 border-t-2 border-r border-slate-300 text-[11px] font-extrabold text-right text-emerald-900 w-[84px] min-w-[84px]">-</td>`).join('');

  scrollCols.forEach((ci, pos) => {
    let idAttr = '', cls = 'bg-slate-100 text-slate-500';
    if (betweenSet.has(ci)) { idAttr = `id="orders-foot-col-${ci}"`; cls = 'bg-amber-100/60 text-amber-900'; }
    else if (ci === m.qtyIdx) { idAttr = `id="orders-foot-qty"`; cls = 'bg-purple-100/70 text-purple-900'; }
    else if (ci === m.totalAmountIdx) { idAttr = `id="orders-foot-amount"`; cls = 'bg-indigo-100/80 text-indigo-900'; }
    tfootParts.push(`<td ${idAttr} class="py-2 px-1.5 ${cls} border-t-2 border-r border-slate-300 text-[11px] font-extrabold text-right ${getColWidthCls(ci)}">${idAttr ? '0' : ''}</td>`);
    if (pos === insertDatesAfterIdx && dateFootHtml) tfootParts.push(dateFootHtml);
  });
  tfootParts.push(`<td class="py-2 px-1 bg-slate-100 border-t-2 border-slate-300 w-[48px] min-w-[48px]"></td>`);

  wrap.innerHTML = `
    <table class="border-collapse table-fixed w-max min-w-full">
      <thead class="sticky top-0 z-20"><tr>${theadParts.join('')}</tr></thead>
      <tbody>
        ${tbodyRowsHtml}
        <tr id="orders-search-empty-row" class="${visibleCount > 0 ? 'hidden' : ''}"><td colspan="${totalColCount}" class="py-6 text-center text-xs text-slate-400">검색 조건에 맞는 발주 품목이 없습니다.</td></tr>
      </tbody>
      <tfoot class="sticky bottom-0 z-20"><tr>${tfootParts.join('')}</tr></tfoot>
    </table>`;
  updateOrdersFooterSums();
}