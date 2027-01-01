// =========================================================================
// Imyoo Studio - js/orders.js (2단계 분리 모듈: 발주내역 관리)
// =========================================================================

let deps = {};
let ordersSearchDebounceTimer = null;

/**
 * app.js에서 공용 상태 및 헬퍼 함수를 주입받아 모듈을 초기화합니다.
 */
export function initOrdersModule(injectedDeps) {
  deps = injectedDeps || {};
}

// 엄격한 숫자 형식 정규식
const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function normalizeOrderNumberStr(val) {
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

export function detectOrderColumnMapping(headers) {
  let vendorIdx = -1, itemIdx = -1, unitPriceIdx = -1, qtyIdx = -1, totalAmountIdx = -1;
  const norm = (headers || []).map(h => deps.normalizeHeaderKey(h));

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

export function buildOrdersSummary(ordersData) {
  if (!ordersData) return null;
  let itemCount = 0;
  if (Array.isArray(ordersData.rows)) itemCount = ordersData.rows.length;
  else if (ordersData.rowsJson) {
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

export function hydrateOrdersDraftFromEvent(ev) {
  const { state, getEffectiveOrdersSource } = deps;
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
  state.ordersSelectedDates = Array.isArray(saved.selectedDates) ? Array.from(new Set(saved.selectedDates.filter(Boolean))).sort() : [];
  state.ordersDraft = { fileName: saved.fileName || '', sheetName: saved.sheetName || '', headers: [...saved.headers], mapping, rows, updatedAt: remoteUpdatedAt };
  state.ordersDraftEventId = ev.id;
  state.ordersDirty = false;
  if (rows.length > 0) state.ordersImportPanelOpen = false;
  return state.ordersDraft;
}

export function toggleOrdersImportPanel() {
  deps.state.ordersImportPanelOpen = !deps.state.ordersImportPanelOpen;
  document.getElementById('orders-import-panel')?.classList.toggle('hidden', !deps.state.ordersImportPanelOpen);
}

export function handleOrdersExcelFile(event) {
  const { state, showToast, escapeHtml, readSpreadsheetWorkbook } = deps;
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
  const { state, indexToExcelCol } = deps;
  const wb = state.ordersWorkbook;
  const sheetName = document.getElementById('orders-sheet-select')?.value;
  if (!wb || !sheetName) return;
  const ws = wb.Sheets[sheetName];
  const ref = ws?.['!ref'];
  const rangeCtrl = document.getElementById('orders-range-controls');
  const dimBadge = document.getElementById('orders-sheet-dim-badge');
  if (!ref) { if (dimBadge) dimBadge.textContent = '빈 시트'; rangeCtrl?.classList.add('hidden'); return; }

  const decoded = XLSX.utils.decode_range(ref);
  const maxCol = Math.min(decoded.e.c, decoded.s.c + 60);
  if (dimBadge) dimBadge.textContent = `전체 범위: ${indexToExcelCol(decoded.s.c)}${decoded.s.r + 1} ~ ${indexToExcelCol(decoded.e.c)}${decoded.e.r + 1}`;
  const colOpts = [];
  for (let c = decoded.s.c; c <= maxCol; c++) colOpts.push(`<option value="${c}">${indexToExcelCol(c)}열 (${c + 1})</option>`);
  const sSel = document.getElementById('orders-start-col');
  const eSel = document.getElementById('orders-end-col');
  if (sSel) { sSel.innerHTML = colOpts.join(''); sSel.value = String(decoded.s.c); }
  if (eSel) { eSel.innerHTML = colOpts.join(''); eSel.value = String(maxCol); }
  const sRow = document.getElementById('orders-start-row');
  const eRow = document.getElementById('orders-end-row');
  if (sRow) sRow.value = String(decoded.s.r + 1);
  if (eRow) eRow.value = String(decoded.e.r + 1);
  rangeCtrl?.classList.remove('hidden');
  updateOrdersHeaderPreview();
}

export function updateOrdersHeaderPreview() {
  const { state, indexToExcelCol, escapeHtml } = deps;
  const wb = state.ordersWorkbook;
  const sheetName = document.getElementById('orders-sheet-select')?.value;
  const previewEl = document.getElementById('orders-header-preview');
  const ws = wb && sheetName ? wb.Sheets[sheetName] : null;
  if (!ws || !ws['!ref'] || !previewEl) return;

  const sCol = Number(document.getElementById('orders-start-col')?.value || 0);
  const eCol = Number(document.getElementById('orders-end-col')?.value || sCol);
  const sRow = Math.max(1, Number(document.getElementById('orders-start-row')?.value || 1));
  const eRow = Math.max(sRow, Number(document.getElementById('orders-end-row')?.value || sRow));
  if (sCol > eCol) { previewEl.innerHTML = `<span class="text-red-600 font-bold">시작 열이 끝 열보다 큽니다.</span>`; return; }

  const hdrAoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: true, range: { s: { r: sRow - 1, c: sCol }, e: { r: sRow - 1, c: eCol } } });
  const headers = [];
  for (let i = 0; i <= eCol - sCol; i++) headers.push(String(hdrAoa[0]?.[i] ?? '').trim() || `열_${indexToExcelCol(sCol + i)}`);
  previewEl.innerHTML = `<div class="font-bold">선택 범위: ${indexToExcelCol(sCol)}${sRow} ~ ${indexToExcelCol(eCol)}${eRow} (${headers.length}개 열)</div><div class="text-slate-600 break-all">${headers.map(h => escapeHtml(h)).join(' | ')}</div>`;
}

export function importOrdersFromSelectedRange() {
  const { state, getCurrentEvent, showToast, indexToExcelCol } = deps;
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

  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: true, range: { s: { r: sRow - 1, c: sCol }, e: { r: eRow - 1, c: eCol } } });
  const headers = [];
  for (let i = 0; i <= eCol - sCol; i++) headers.push(String(aoa[0]?.[i] ?? '').trim() || `열_${indexToExcelCol(sCol + i)}`);
  const mapping = detectOrderColumnMapping(headers);
  const rows = [];
  for (let r = 1; r <= eRow - sRow; r++) {
    const cells = {};
    let hasContent = false;
    for (let i = 0; i < headers.length; i++) {
      const val = String(aoa[r]?.[i] ?? '').trim();
      cells[String(i)] = val;
      if (val !== '') hasContent = true;
    }
    if (!hasContent) continue;
    const rowObj = { id: `ord_${Date.now()}_${r}`, cells, dailyQty: {}, unitPrice: 0, qty: 0, totalAmount: 0 };
    recalculateOrderRow(rowObj, mapping, headers);
    rows.push(rowObj);
  }
  state.ordersDraft = { fileName: state.ordersFileName || '', sheetName, headers, mapping, rows, updatedAt: null };
  state.ordersDraftEventId = ev.id;
  state.ordersDirty = true;
  state.ordersImportPanelOpen = false;
  renderOrdersTab();
  showToast(`발주내역 ${rows.length}건을 가져왔습니다. 저장 버튼을 눌러 반영해 주세요.`);
}

export function addManualOrderRow() {
  const { state, getCurrentEvent } = deps;
  const ev = getCurrentEvent();
  if (!ev) return;
  if (!state.ordersDraft || !Array.isArray(state.ordersDraft.headers) || state.ordersDraft.headers.length === 0) {
    const headers = ['업체', '품목', '단가', '총수량', '총금액', '비고'];
    state.ordersDraft = { fileName: '직접입력', sheetName: '기본', headers, mapping: detectOrderColumnMapping(headers), rows: [], updatedAt: null };
    state.ordersDraftEventId = ev.id;
  }
  const cells = {};
  state.ordersDraft.headers.forEach((_, i) => { cells[String(i)] = ''; });
  state.ordersDraft.rows.push({ id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, cells, dailyQty: {}, unitPrice: 0, qty: 0, totalAmount: 0 });
  state.ordersDirty = true;
  renderOrdersTab();
}

export function deleteOrderRow(rowId) {
  const { state } = deps;
  if (!state.ordersDraft) return;
  state.ordersDraft.rows = state.ordersDraft.rows.filter(r => r.id !== rowId);
  state.ordersDirty = true;
  renderOrdersTab();
}

export function resetOrdersLocalUI() {
  const { state } = deps;
  if (ordersSearchDebounceTimer) { clearTimeout(ordersSearchDebounceTimer); ordersSearchDebounceTimer = null; }
  state.ordersSheetAoaCache.clear();
  state.ordersWorkbook = null;
  state.ordersFileName = '';
  state.ordersDraft = null;
  state.ordersDirty = false;
  state.ordersSearchKeyword = '';
  state.ordersSelectedDates = [];
  state.ordersImportPanelOpen = true;
}

export async function saveOrdersData() {
  const { state, getCurrentEvent, isAuthorizedForOrdersAndExpenses, showToast, checkFirestorePayloadSize, isCloudConnected, persistOrdersDoc, localOrdersDocs } = deps;
  const ev = getCurrentEvent();
  const draft = state.ordersDraft;
  if (!ev) return false;
  if (!isAuthorizedForOrdersAndExpenses(ev)) { showToast('관리자 또는 해당 행사의 디렉터 권한이 필요합니다.', 'error'); return false; }
  if (!draft || !Array.isArray(draft.headers) || draft.headers.length === 0) return false;

  const updatedAt = Date.now();
  const totalAmount = draft.rows.reduce((s, r) => s + (Number(r.totalAmount) || 0), 0);
  const totalQty = draft.rows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
  const payload = { fileName: draft.fileName || '', sheetName: draft.sheetName || '', headers: draft.headers || [], mapping: draft.mapping || {}, rowsJson: JSON.stringify(draft.rows || []), selectedDates: state.ordersSelectedDates || [], totalAmount, totalQty, updatedAt };
  if (checkFirestorePayloadSize && !checkFirestorePayloadSize(payload, '발주내역')) return false;
  const summary = { fileName: payload.fileName, sheetName: payload.sheetName, itemCount: draft.rows.length, totalQty, totalAmount, updatedAt };

  try {
    if (isCloudConnected() && persistOrdersDoc) await persistOrdersDoc(ev.id, payload, summary);
    else { localOrdersDocs.set(ev.id, payload); ev.ordersSummary = summary; }
    state.ordersRemoteDoc = payload;
    state.ordersRemoteLoadedEventId = ev.id;
    draft.updatedAt = updatedAt;
    state.ordersDirty = false;
    renderOrdersTab();
    showToast('발주내역이 저장되었습니다.');
    return true;
  } catch (err) {
    console.warn(err);
    showToast('발주내역 저장 중 오류가 발생했습니다.', 'error');
    return false;
  }
}

export function renderOrdersTab() {
  const { state, getCurrentEvent, formatCurrency, escapeHtml } = deps;
  const ev = getCurrentEvent();
  const wrap = document.getElementById('orders-table-wrapper');
  if (!ev || !wrap) return;
  const draft = hydrateOrdersDraftFromEvent(ev);
  document.getElementById('orders-import-panel')?.classList.toggle('hidden', !state.ordersImportPanelOpen);
  document.getElementById('orders-dirty-badge')?.classList.toggle('hidden', !(state.ordersDirty && draft));
  const saveBtn = document.getElementById('orders-save-btn');
  if (saveBtn) saveBtn.disabled = !(state.ordersDirty && draft);

  const rows = draft?.rows || [];
  const qtyEl = document.getElementById('orders-kpi-qty');
  const amtEl = document.getElementById('orders-kpi-amount');
  const cntEl = document.getElementById('orders-kpi-count');
  if (cntEl) cntEl.textContent = rows.length.toLocaleString('ko-KR');
  if (qtyEl) qtyEl.textContent = formatOrderNumber(rows.reduce((s, r) => s + (Number(r.qty) || 0), 0));
  if (amtEl) amtEl.textContent = formatCurrency(rows.reduce((s, r) => s + (Number(r.totalAmount) || 0), 0));

  if (!draft || !draft.headers?.length) {
    wrap.innerHTML = `<div class="p-10 text-center text-xs text-slate-400">엑셀 가져오기를 진행하거나 [+ 품목 행 추가] 버튼을 눌러 발주내역을 입력해 주세요.</div>`;
    return;
  }
  const thead = `<tr>${draft.headers.map(h => `<th class="py-2 px-2 bg-slate-100 border-b border-r text-[11px] font-bold">${escapeHtml(h)}</th>`).join('')}<th class="py-2 px-2 bg-slate-100 border-b text-[11px] font-bold">삭제</th></tr>`;
  const tbody = rows.map(r => `<tr>${draft.headers.map((_, i) => `<td class="p-1 border-b border-r text-xs">${escapeHtml(r.cells?.[String(i)] ?? '')}</td>`).join('')}<td class="p-1 border-b text-center"><button type="button" data-ord-delete="1" data-row-id="${r.id}" class="text-slate-400 hover:text-red-500"><i class="fa-solid fa-trash-can text-xs"></i></button></td></tr>`).join('');
  wrap.innerHTML = `<table class="w-full border-collapse min-w-[600px]"><thead>${thead}</thead><tbody>${tbody}</tbody></table>`;
}