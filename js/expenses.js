// =========================================================================
// Imyoo Studio - js/expenses.js (2단계 분리 모듈: 지출내역 관리)
// =========================================================================
import { parseOrderNumber } from './orders.js';

let deps = {};

/**
 * app.js에서 공용 상태 및 헬퍼 함수를 주입받아 모듈을 초기화합니다.
 */
export function initExpensesModule(injectedDeps) {
  deps = injectedDeps || {};
}

export function createEmptyExpenseCategory() {
  return {
    sheetName: '',
    headers: [],
    rows: [],
    amountColIdx: -1,
    filterSummary: '',
    missingFilterCols: []
  };
}

export function sumExpenseCategoryRaw(cat) {
  if (!cat || cat.amountColIdx < 0 || !Array.isArray(cat.rows)) return 0;
  const key = String(cat.amountColIdx);
  let sum = 0;
  for (let i = 0; i < cat.rows.length; i++) {
    sum += parseOrderNumber(cat.rows[i].cells?.[key]);
  }
  return sum;
}

export function sumExpenseCategory(cat) {
  return Math.round(sumExpenseCategoryRaw(cat));
}

export function recalcAllExpenseSums() {
  const { state } = deps;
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
      : sumExpenseCategory({ headers: cat.headers, rows: safeRows, amountColIdx: typeof cat.amountColIdx === 'number' ? cat.amountColIdx : -1 });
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

export function toggleExpensesImportPanel() {
  deps.state.expensesImportPanelOpen = !deps.state.expensesImportPanelOpen;
  document.getElementById('expenses-import-panel')?.classList.toggle('hidden', !deps.state.expensesImportPanelOpen);
}

export function switchExpenseCategoryTab(catKey) {
  deps.state.expensesActiveCategory = catKey;
  renderExpensesTab();
}

export function changeExpenseAmountColumn(val) {
  const { state } = deps;
  const cat = state.expensesDraft?.[state.expensesActiveCategory];
  if (!cat) return;
  cat.amountColIdx = Number(val);
  state.expensesDirty = true;
  recalcAllExpenseSums();
  renderExpensesTab();
}

export function addManualExpenseRow() {
  const { state } = deps;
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
  const { state } = deps;
  const catKey = state.expensesActiveCategory;
  const cat = state.expensesDraft?.[catKey];
  if (!cat) return;
  cat.rows = cat.rows.filter(r => r.id !== rowId);
  recalcAllExpenseSums();
  state.expensesDirty = true;
  renderExpensesTab();
}

export function resetExpensesLocalUI() {
  const { state } = deps;
  state.expensesWorkbook = null;
  state.expensesFileName = '';
  state.expensesCsvEncoding = '';
  state.expensesDraft = { fileName: '', materials: createEmptyExpenseCategory(), promotion: createEmptyExpenseCategory(), common: createEmptyExpenseCategory(), updatedAt: null };
  state.expenseCategoryRawSums = { materials: 0, promotion: 0, common: 0 };
  state.expenseCategorySums = { materials: 0, promotion: 0, common: 0 };
  state.expensesDirty = false;
  state.expensesImportPanelOpen = true;
}

export async function saveExpensesData() {
  const { state, getCurrentEvent, isAuthorizedForOrdersAndExpenses, showToast, checkFirestorePayloadSize, isCloudConnected, persistExpensesDoc, localExpensesDocs } = deps;
  const ev = getCurrentEvent();
  if (!ev) return false;
  if (!isAuthorizedForOrdersAndExpenses(ev)) { showToast('관리자 또는 해당 행사의 디렉터 권한이 필요합니다.', 'error'); return false; }

  recalcAllExpenseSums();
  const d = state.expensesDraft;
  const updatedAt = Date.now();
  const serialize = (c) => ({
    sheetName: c.sheetName || '',
    headers: c.headers || [],
    rowsJson: JSON.stringify(c.rows || []),
    amountColIdx: typeof c.amountColIdx === 'number' ? c.amountColIdx : -1,
    filterSummary: c.filterSummary || '',
    missingFilterCols: c.missingFilterCols || []
  });
  const payload = { fileName: d.fileName || '', materials: serialize(d.materials), promotion: serialize(d.promotion), common: serialize(d.common), updatedAt };
  if (checkFirestorePayloadSize && !checkFirestorePayloadSize(payload, '지출내역')) return false;
  const summary = buildExpensesSummary(d, state.expenseCategorySums);
  summary.updatedAt = updatedAt;

  try {
    if (isCloudConnected() && persistExpensesDoc) await persistExpensesDoc(ev.id, payload, summary);
    else { localExpensesDocs.set(ev.id, payload); ev.expensesSummary = summary; }
    state.expensesRemoteDoc = payload;
    state.expensesRemoteLoadedEventId = ev.id;
    d.updatedAt = updatedAt;
    state.expensesDirty = false;
    renderExpensesTab();
    showToast('지출내역이 저장되었습니다.');
    return true;
  } catch (err) {
    console.warn(err);
    showToast('지출내역 저장 중 오류가 발생했습니다.', 'error');
    return false;
  }
}

export function renderExpensesTab() {
  const { state, formatCurrency, escapeHtml } = deps;
  const wrap = document.getElementById('expenses-table-wrapper');
  if (!wrap) return;
  const catKey = state.expensesActiveCategory;
  const cat = state.expensesDraft?.[catKey] || createEmptyExpenseCategory();
  recalcAllExpenseSums();

  const sums = state.expenseCategorySums;
  const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setText('exp-cnt-materials', (state.expensesDraft.materials?.rows?.length || 0).toLocaleString());
  setText('exp-sum-materials', formatCurrency(sums.materials));
  setText('exp-cnt-promotion', (state.expensesDraft.promotion?.rows?.length || 0).toLocaleString());
  setText('exp-sum-promotion', formatCurrency(sums.promotion));
  setText('exp-cnt-common', (state.expensesDraft.common?.rows?.length || 0).toLocaleString());
  setText('exp-sum-common', formatCurrency(sums.common));
  setText('exp-sum-total', formatCurrency(sums.materials + sums.promotion + sums.common));

  if (!cat.headers?.length) {
    wrap.innerHTML = `<div class="p-10 text-center text-xs text-slate-400">엑셀 가져오기를 실행하거나 [+ 행 추가] 버튼을 눌러 항목을 입력해 주세요.</div>`;
    return;
  }
  const thead = `<tr>${cat.headers.map(h => `<th class="py-2 px-2 bg-slate-50 border-b border-r text-[11px] font-bold">${escapeHtml(h)}</th>`).join('')}<th class="py-2 px-2 bg-slate-50 border-b text-[11px] font-bold">삭제</th></tr>`;
  const tbody = cat.rows.map(r => `<tr>${cat.headers.map((_, i) => `<td class="p-1 border-b border-r text-xs">${escapeHtml(r.cells?.[String(i)] ?? '')}</td>`).join('')}<td class="p-1 border-b text-center"><button type="button" data-exp-delete="1" data-row-id="${r.id}" class="text-slate-400 hover:text-red-500"><i class="fa-solid fa-trash-can text-xs"></i></button></td></tr>`).join('');
  wrap.innerHTML = `<table class="w-full border-collapse min-w-[600px]"><thead>${thead}</thead><tbody>${tbody}</tbody></table>`;
}