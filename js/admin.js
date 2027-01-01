// =========================================================================
// Imyoo Studio - js/admin.js (원본 100% 복원: 허브·기본정보·일정·정산·손익·CSV)
// =========================================================================
import { appId, RATE_OPTIONS, EXPENSE_FIELDS } from './config.js';
import { state, runtime, localOrdersDocs, localExpensesDocs, localWorkLogsByEvent } from './state.js';
import {
  escapeHtml, getLocalDateStr, formatCurrency, parseFormattedNumber, showToast,
  setElementVisible, requireAdminAuth, validateEventDateRanges, isQuantityChanged,
  getAllEventDates, getCurrentEvent, getAssignedStaffEntry, isNonSeoulLocation,
  getTotalEventQuantity, calculateEventRevenue, hasPerDiemForEntry,
  needsTimeInputForEntry, getWorkTimeBreakdown, calculateEntryLaborPay,
  sumWorkLogExpenses, readExpenseFields, fillExpenseFields,
  getCombinedTimeFromSelects, isPartialTimeSelected, setCombinedTimeToSelects,
  isNextDayCheckout, normalizeRoleName, getRoleOrder,
  escapeCsvField, downloadCsvRows, parkSharedModules, mountOrdersModule, mountExpensesModule
} from './utils.js';
import {
  isCloudConnected, runLocalCloudWrite, deleteRefsInChunks,
  patchEventFields, getOrdersDocRef, getExpensesDocRef,
  ensureOrdersSubscribed, ensureExpensesSubscribed, detachLogsListener
} from './firebase.js';
import { renderOrdersTab } from './orders.js';
import { renderExpensesTab, parseExpensesObject, sumExpenseCategory } from './expenses.js';
import { notifyCloudDataUpdated, notifyLocalDataChanged } from './sync.js';

let adminCallbacks = {};
export function registerAdminCallbacks(cbs) {
  adminCallbacks = cbs || {};
}

// =========================================================================
// 공통 달력 및 수량 저장 헬퍼 (admin.js / staff.js 공용)
// =========================================================================
export async function persistDateQuantity(dateStr, rawVal, hideBtnId = null) {
  const ev = getCurrentEvent();
  if (!ev || !dateStr) return;

  const qtyNum = String(rawVal).trim() === '' ? 0 : Math.max(0, parseInt(rawVal, 10) || 0);
  const quantitiesByDate = { ...(ev.quantitiesByDate || {}) };
  if (qtyNum > 0) quantitiesByDate[dateStr] = qtyNum;
  else delete quantitiesByDate[dateStr];

  const updatePayload = { quantitiesByDate };
  const allDates = getAllEventDates(ev);
  if (allDates.length >= 15) {
    updatePayload.revenue = allDates.reduce((s, d) => s + (Number(quantitiesByDate[d.date]) || 0), 0) * 50000;
  }

  try {
    await patchEventFields(ev, updatePayload);
    if (hideBtnId) {
      const btn = document.getElementById(hideBtnId);
      if (btn) {
        if (btn.id.startsWith('cal-inline-save-')) btn.classList.add('hidden');
        else btn.disabled = true;
      }
    }
    showToast(`${dateStr} 수량(${qtyNum})이 저장되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('수량 저장 중 오류가 발생했습니다.', 'error');
  }
}

export function renderMonthlyCalendarHtml({ ev, days, selectedDate, modeType, staffName = '', isDirector = false }) {
  const dayMap = new Map(days.map(d => [d.date, d]));
  const monthKeys = Array.from(new Set(days.map(d => d.date.slice(0, 7)))).sort();
  const isStaff = modeType === 'staff';
  const cellMinH = isStaff ? 'min-h-[54px] sm:min-h-[66px]' : 'min-h-[58px] sm:min-h-[72px]';

  return monthKeys.map(ym => {
    const [yearStr, monthStr] = ym.split('-');
    const year = Number(yearStr), month = Number(monthStr);
    const firstDow = new Date(year, month - 1, 1).getDay();
    const lastDate = new Date(year, month, 0).getDate();

    let cells = '';
    for (let i = 0; i < firstDow; i++) cells += `<div class="bg-slate-50/50 border border-slate-100 rounded-lg ${cellMinH}"></div>`;

    for (let dayNum = 1; dayNum <= lastDate; dayNum++) {
      const iso = `${ym}-${String(dayNum).padStart(2, '0')}`;
      if (!dayMap.has(iso)) {
        cells += `<div class="bg-slate-50/40 border border-slate-100 rounded-lg p-1 ${cellMinH} opacity-40"><div class="text-[10px] font-semibold text-slate-400">${dayNum}</div></div>`;
        continue;
      }
      const isSelected = selectedDate === iso;
      const isAssigned = !isStaff || Boolean(getAssignedStaffEntry(ev, staffName, iso));
      const qtyVal = ev.quantitiesByDate?.[iso] || '';
      const hasQty = qtyVal !== '' && Number(qtyVal) > 0;
      const dayStaff = hasQty ? (ev.staffByDate?.[iso] || []).slice().sort((a, b) => getRoleOrder(a.role) - getRoleOrder(b.role)) : [];
      const dirNames = hasQty ? dayStaff.filter(s => normalizeRoleName(s.role) === '디렉터').map(s => s.name) : [];
      const otherNames = hasQty ? dayStaff.filter(s => normalizeRoleName(s.role) !== '디렉터').map(s => s.name) : [];

      if (isStaff && !isAssigned) {
        cells += `<div class="bg-slate-50/70 border border-slate-200/70 rounded-lg p-1 ${cellMinH} opacity-65 flex flex-col gap-0.5 select-none"><div class="text-[10px] font-bold text-slate-500 leading-none">${dayNum}</div>${hasQty ? `<div class="px-1 rounded bg-amber-50 text-[10px] font-bold text-amber-700 leading-tight truncate">${Number(qtyVal).toLocaleString()}</div>${dirNames.length ? `<div class="px-1 rounded bg-purple-50/80 text-purple-700 text-[9px] font-bold truncate">${escapeHtml(dirNames.join(', '))}</div>` : ''}${otherNames.length ? `<div class="px-1 rounded bg-amber-100/70 text-amber-800 text-[9px] font-bold truncate">${escapeHtml(otherNames.join(', '))}</div>` : ''}` : ''}</div>`;
        continue;
      }

      const allowInlineQty = isSelected && (!isStaff || isDirector);
      const clickAction = isStaff ? `selectStaffWorkDate('${iso}')` : `selectCalendarDate('${iso}')`;
      const selCls = isStaff
        ? (isSelected ? 'bg-emerald-50 border-emerald-600 ring-1 ring-emerald-600' : 'bg-white hover:bg-emerald-50/50 border-emerald-200')
        : (isSelected ? 'bg-blue-50/80 border-blue-600 ring-1 ring-blue-600' : 'bg-white hover:bg-slate-50 border-slate-200');
      const dayNumCls = isSelected ? (isStaff ? 'text-emerald-700' : 'text-blue-700') : 'text-slate-900';

      cells += `
        <div onclick="if(!event.target.closest('.cal-inline-qty-box')) ${clickAction}" role="button" tabindex="0" class="cursor-pointer text-left rounded-lg p-1 ${cellMinH} border transition flex flex-col gap-0.5 ${selCls}">
          <div class="text-[11px] font-extrabold leading-none ${dayNumCls}">${dayNum}</div>
          ${allowInlineQty ? `
            <div class="cal-inline-qty-box w-full flex flex-col gap-0.5 mt-0.5" onclick="event.stopPropagation()">
              <input type="number" inputmode="numeric" min="0" id="cal-inline-qty-${modeType}-${iso}" value="${qtyVal}" placeholder="수량" oninput="toggleInlineCalendarSaveBtn('${iso}', '${modeType}')" onkeydown="if(event.key==='Enter'){event.preventDefault();const b=document.getElementById('cal-inline-save-${modeType}-${iso}');if(b&&!b.classList.contains('hidden'))saveInlineCalendarQuantity('${iso}', '${modeType}');}" class="w-full px-1 py-0.5 bg-white border border-amber-400 rounded text-[11px] font-extrabold text-amber-900 text-right outline-none focus:ring-1 focus:ring-amber-500" />
              <button type="button" id="cal-inline-save-${modeType}-${iso}" onclick="saveInlineCalendarQuantity('${iso}', '${modeType}')" class="hidden w-full py-0.5 bg-amber-600 hover:bg-amber-700 text-white rounded text-[10px] font-bold">저장</button>
            </div>` : (hasQty ? `<div class="px-1 rounded bg-amber-50 border border-amber-200 text-[10px] font-extrabold text-amber-800 leading-tight truncate">${Number(qtyVal).toLocaleString()}</div>` : '')}
          ${hasQty ? `<div class="w-full space-y-0.5 overflow-hidden">${dirNames.length ? `<div class="px-1 rounded bg-purple-50 text-purple-800 text-[9px] font-bold truncate leading-tight" title="디렉터: ${escapeHtml(dirNames.join(', '))}">${escapeHtml(dirNames.join(', '))}</div>` : ''}${otherNames.length ? `<div class="px-1 rounded bg-amber-100/80 text-amber-900 text-[9px] font-bold truncate leading-tight" title="스태프: ${escapeHtml(otherNames.join(', '))}">${escapeHtml(otherNames.join(', '))}</div>` : ''}</div>` : ''}
        </div>`;
    }

    return `<div class="bg-white border border-slate-200 rounded-xl p-2.5 shadow-sm space-y-1.5"><div class="flex items-center justify-between"><h4 class="text-xs sm:text-sm font-extrabold text-slate-900">${year}년 ${month}월</h4><span class="text-[10px] text-slate-500">${isStaff ? '배정일 클릭' : '날짜 클릭 시 수량 입력'}</span></div><div class="grid grid-cols-7 gap-1 text-center text-[10px] font-bold text-slate-500"><div class="text-rose-500">일</div><div>월</div><div>화</div><div>수</div><div>목</div><div>금</div><div class="text-blue-600">토</div></div><div class="grid grid-cols-7 gap-1">${cells}</div></div>`;
  }).join('');
}

// =========================================================================
// 행사 선택 허브 렌더링 (원본 100%)
// =========================================================================
export function renderEventHub() {
  const isAdmin = state.mode === 'admin';
  const badgeEl = document.getElementById('hub-role-badge');
  badgeEl.className = isAdmin
    ? 'px-2.5 py-0.5 rounded-md text-xs font-bold bg-blue-100 text-blue-700'
    : 'px-2.5 py-0.5 rounded-md text-xs font-bold bg-emerald-100 text-emerald-700';
  badgeEl.textContent = isAdmin ? '관리자 모드' : '스태프 모드';
  document.getElementById('hub-title').textContent = isAdmin ? '저장된 행사를 불러오거나 새 행사를 입력하세요' : '참여 중인 행사를 선택해 주세요';
  document.getElementById('hub-subtitle').textContent = isAdmin
    ? '기존 행사를 선택하면 행사 정보, 발주·지출, 인력 배정 및 정산 대시보드로 이동합니다.'
    : '행사를 불러온 뒤 본인의 성명을 선택하고 비밀번호 인증 후 출퇴근 및 경비를 입력할 수 있습니다.';
  ['hub-cloud-sync-btn', 'hub-admin-pw-btn', 'hub-staff-pw-btn', 'hub-create-btn'].forEach(id => {
    document.getElementById(id)?.classList.toggle('hidden', !isAdmin);
  });
  setElementVisible('hub-export-all-csv-btn', isAdmin, ['flex']);
  document.getElementById('hub-event-count').textContent = state.events.length;

  const listEl = document.getElementById('hub-event-list');
  if (state.events.length === 0) {
    listEl.innerHTML = `<div class="col-span-full bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center"><p class="text-sm font-bold text-slate-700">등록된 행사가 아직 없습니다.</p><p class="text-xs text-slate-500 mt-1">${isAdmin ? '상단의 [+ 새 행사] 버튼을 눌러 첫 행사를 등록해 주세요.' : '관리자가 행사를 등록하면 이곳에 표시됩니다.'}</p></div>`;
    return;
  }

  const cardBorderCls = isAdmin ? 'hover:border-blue-500' : 'hover:border-emerald-500';
  const titleHoverCls = isAdmin ? 'group-hover:text-blue-600' : 'group-hover:text-emerald-600';
  const actionTextCls = isAdmin ? 'text-blue-600' : 'text-emerald-600';

  listEl.innerHTML = state.events.map(ev => {
    const nonSeoul = isNonSeoulLocation(ev.location);
    const totalDays = getAllEventDates(ev).length;
    return `
      <div onclick="openEventFromHub('${escapeHtml(ev.id)}')" class="cursor-pointer group bg-white border border-slate-200 ${cardBorderCls} rounded-xl p-3 sm:p-3.5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between gap-2">
        <div>
          <div class="flex items-center justify-between gap-1.5 mb-1.5">
            <span class="px-2 py-0.5 bg-slate-100 text-slate-700 rounded text-[11px] font-semibold truncate">${escapeHtml(ev.clientName)}</span>
            <div class="flex items-center gap-1 shrink-0">
              ${totalDays >= 15 ? `<span class="px-1.5 py-0.5 bg-indigo-50 text-indigo-700 rounded text-[11px] font-bold">부케 배달(${totalDays}일)</span>` : ''}
              <span class="px-2 py-0.5 ${nonSeoul ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'} rounded text-[11px] font-semibold"><i class="fa-solid fa-location-dot mr-0.5"></i>${escapeHtml(ev.location)}</span>
            </div>
          </div>
          <h4 class="text-sm sm:text-base font-extrabold text-slate-900 ${titleHoverCls} transition-colors leading-snug truncate">${escapeHtml(ev.eventName)}</h4>
          <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
            <span><strong class="font-semibold text-slate-600">준비:</strong> ${escapeHtml(ev.prepStartDate || '-')} ~ ${escapeHtml(ev.prepEndDate || '-')}</span>
            <span><strong class="font-semibold text-slate-600">행사:</strong> ${escapeHtml(ev.eventStartDate || '-')} ~ ${escapeHtml(ev.eventEndDate || '-')}</span>
          </div>
        </div>
        <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-xs font-bold">
          <span class="${actionTextCls} flex items-center gap-1">
            <span>${isAdmin ? '행사 관리 및 정산 열기' : '행사 불러오기'}</span>
            <i class="fa-solid fa-chevron-right group-hover:translate-x-1 transition-transform"></i>
          </span>
          ${isAdmin ? `<button type="button" onclick="event.stopPropagation(); exportSingleEventFromHubToCSV('${escapeHtml(ev.id)}')" title="이 행사 전체 데이터를 CSV로 저장" class="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border border-emerald-200 rounded-md text-[11px] font-bold transition flex items-center gap-1 shrink-0"><i class="fa-solid fa-file-csv"></i><span>CSV 저장</span></button>` : ''}
        </div>
      </div>`;
  }).join('');
}

// =========================================================================
// 관리자 탭 전환 및 종합 손익 드릴다운/복귀
// =========================================================================
export function switchAdminTab(tabName) {
  if (!requireAdminAuth()) return;
  if (tabName === state.adminTab) return;
  const scope = state.adminTab === 'orders' ? 'orders' : state.adminTab === 'expenses' ? 'expenses' : null;
  const navigate = () => {
    if (tabName === 'profitloss' || tabName === 'info') {
      state.returnToProfitLoss = false;
    }
    state.adminTab = tabName;
    renderAdminView();
  };
  if (scope && adminCallbacks.guardUnsavedDraftChanges) {
    adminCallbacks.guardUnsavedDraftChanges(navigate, null, scope);
  } else {
    navigate();
  }
}

export function openDetailFromProfitLoss(tabName, expenseCatKey = null) {
  if (!requireAdminAuth()) return;
  const scope = state.adminTab === 'orders' ? 'orders' : state.adminTab === 'expenses' ? 'expenses' : null;
  const navigate = () => {
    state.returnToProfitLoss = true;
    if (tabName === 'expenses' && expenseCatKey) {
      state.expensesActiveCategory = expenseCatKey;
    }
    state.adminTab = tabName;
    renderAdminView();
  };
  if (scope && adminCallbacks.guardUnsavedDraftChanges) {
    adminCallbacks.guardUnsavedDraftChanges(navigate, null, scope);
  } else {
    navigate();
  }
}

export function returnToProfitLossFromDetail() {
  if (!requireAdminAuth()) return;
  const scope = state.adminTab === 'orders' ? 'orders' : state.adminTab === 'expenses' ? 'expenses' : null;
  const navigate = () => {
    state.returnToProfitLoss = false;
    state.adminTab = 'profitloss';
    renderAdminView();
  };
  if (scope && adminCallbacks.guardUnsavedDraftChanges) {
    adminCallbacks.guardUnsavedDraftChanges(navigate, null, scope);
  } else {
    navigate();
  }
}

// =========================================================================
// 관리자 대시보드 및 종합 손익 계산표
// =========================================================================
export function renderAdminView() {
  const ev = getCurrentEvent();
  if (!ev) { adminCallbacks.backToEventHub?.(); return; }

  document.getElementById('admin-badge-client').textContent = ev.clientName || '거래처 미지정';
  document.getElementById('admin-badge-location').textContent = `장소: ${ev.location || '미정'}`;
  document.getElementById('admin-header-title').textContent = ev.eventName;
  document.getElementById('admin-header-dates').textContent = `준비기간: ${ev.prepStartDate} ~ ${ev.prepEndDate}  |  행사일자: ${ev.eventStartDate} ~ ${ev.eventEndDate}`;

  const isScheduleSection = state.adminTab === 'schedule' || state.adminTab === 'settlement';
  const showReturnToPl = Boolean(state.returnToProfitLoss && state.adminTab !== 'profitloss');
  setElementVisible('admin-nav-bar', state.adminTab !== 'info' || showReturnToPl, ['flex']);
  setElementVisible('admin-back-to-info-btn', state.adminTab !== 'info', ['flex']);
  setElementVisible('admin-back-to-pl-btn', showReturnToPl, ['flex']);
  setElementVisible('admin-schedule-subtabs', isScheduleSection, ['grid']);

  ['info', 'schedule', 'settlement', 'orders', 'expenses', 'profitloss'].forEach(t => {
    document.getElementById(`admin-tab-${t}`)?.classList.toggle('hidden', t !== state.adminTab);
  });
  ['schedule', 'settlement'].forEach(t => {
    const btn = document.getElementById(`tab-btn-${t}`);
    if (btn) btn.className = t === state.adminTab
      ? 'px-2 sm:px-5 py-2.5 sm:py-3 min-h-[46px] sm:min-h-[52px] rounded-xl text-sm sm:text-base font-extrabold bg-blue-600 text-white shadow-md transition flex items-center justify-center gap-1 sm:gap-2 whitespace-nowrap'
      : 'px-2 sm:px-5 py-2.5 sm:py-3 min-h-[46px] sm:min-h-[52px] rounded-xl text-sm sm:text-base font-bold bg-white/80 hover:bg-white text-slate-700 hover:text-blue-700 transition flex items-center justify-center gap-1 sm:gap-2 whitespace-nowrap';
  });

  if (state.adminTab === 'info') renderAdminInfoTab();
  else if (state.adminTab === 'schedule') renderScheduleTab();
  else if (state.adminTab === 'settlement') renderSettlementTab();
  else if (state.adminTab === 'orders') { mountOrdersModule('admin-orders-mount'); ensureOrdersSubscribed(ev.id); renderOrdersTab(); }
  else if (state.adminTab === 'expenses') { mountExpensesModule('admin-expenses-mount'); ensureExpensesSubscribed(ev.id); renderExpensesTab(); }
  else if (state.adminTab === 'profitloss') renderProfitLossSection();
}

export function computeProfitLossSummary(ev, logs) {
  const grossRevenue = calculateEventRevenue(ev);
  const vatAmount = Math.round(grossRevenue / 11);
  const supplyRevenue = grossRevenue - vatAmount;

  const settlement = computeSettlementSummary(ev, logs);
  const laborCost = settlement.totalLabor + settlement.totalPerDiem + settlement.totalExpense;

  let materialsCost = 0, promotionCost = 0, commonCost = 0;
  const remoteUpdatedAt = ev.expensesSummary?.updatedAt || ev.expensesData?.updatedAt || null;
  if (state.expensesDraftEventId === ev.id && state.expensesDraft && (state.expensesDirty || (state.expensesDraft.updatedAt || null) === remoteUpdatedAt)) {
    materialsCost = state.expenseCategorySums.materials || 0;
    promotionCost = state.expenseCategorySums.promotion || 0;
    commonCost = state.expenseCategorySums.common || 0;
  } else if (ev.expensesSummary) {
    materialsCost = Number(ev.expensesSummary.materialsSum) || 0;
    promotionCost = Number(ev.expensesSummary.promotionSum) || 0;
    commonCost = Number(ev.expensesSummary.commonSum) || 0;
  } else {
    const expObj = parseExpensesObject(ev.expensesData);
    materialsCost = sumExpenseCategory(expObj.materials);
    promotionCost = sumExpenseCategory(expObj.promotion);
    commonCost = sumExpenseCategory(expObj.common);
  }

  const totalCost = materialsCost + laborCost + promotionCost + commonCost;
  const netProfit = supplyRevenue - totalCost;
  const profitRate = supplyRevenue > 0 ? (netProfit / supplyRevenue) * 100 : 0;

  return {
    grossRevenue, vatAmount, supplyRevenue,
    materialsCost, laborCost,
    laborBreakdown: { labor: settlement.totalLabor, perDiem: settlement.totalPerDiem, staffExpense: settlement.totalExpense },
    promotionCost, commonCost, totalCost, netProfit, profitRate
  };
}

export function renderProfitLossSection() {
  const ev = getCurrentEvent();
  const kpiEl = document.getElementById('pl-kpi-grid');
  const tbodyEl = document.getElementById('pl-detail-tbody');
  if (!ev || !kpiEl || !tbodyEl) return;

  const pl = computeProfitLossSummary(ev, state.workLogs);
  const pct = (val) => pl.supplyRevenue > 0 ? `${((val / pl.supplyRevenue) * 100).toFixed(1)}%` : '-';
  const pos = pl.netProfit >= 0;

  kpiEl.innerHTML = `
    <div class="bg-slate-50 border border-slate-200 rounded-xl p-2.5 sm:p-3">
      <div class="text-[11px] font-semibold text-slate-500">공급가액 (매출 − 부가세)</div>
      <div class="text-sm sm:text-lg font-extrabold text-slate-900 mt-0.5">${formatCurrency(pl.supplyRevenue)}</div>
      <div class="text-[11px] text-slate-500 mt-0.5">매출 ${formatCurrency(pl.grossRevenue)} · 부가세 ${formatCurrency(pl.vatAmount)}</div>
    </div>
    <div class="bg-rose-50/60 border border-rose-200 rounded-xl p-2.5 sm:p-3">
      <div class="text-[11px] font-semibold text-rose-700">총 지출 (4개 항목 합계)</div>
      <div class="text-sm sm:text-lg font-extrabold text-rose-800 mt-0.5">${formatCurrency(pl.totalCost)}</div>
      <div class="text-[11px] text-rose-600/80 mt-0.5">공급가액 대비 ${pct(pl.totalCost)}</div>
    </div>
    <div class="${pos ? 'bg-blue-600 text-white' : 'bg-red-600 text-white'} rounded-xl p-2.5 sm:p-3 shadow-sm">
      <div class="text-[11px] font-semibold ${pos ? 'text-blue-100' : 'text-red-100'}">순이익 (공급가액 − 총지출)</div>
      <div class="text-sm sm:text-lg font-extrabold mt-0.5">${formatCurrency(pl.netProfit)}</div>
      <div class="text-[11px] ${pos ? 'text-blue-100' : 'text-red-100'} mt-0.5">${pos ? '흑자 운영' : '적자 주의'}</div>
    </div>
    <div class="${pos ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-red-50 border-red-200 text-red-900'} border rounded-xl p-2.5 sm:p-3">
      <div class="text-[11px] font-semibold ${pos ? 'text-emerald-700' : 'text-red-700'}">순이익률 (공급가액 기준)</div>
      <div class="text-sm sm:text-lg font-extrabold mt-0.5">${pl.supplyRevenue > 0 ? pl.profitRate.toFixed(1) + '%' : '-'}</div>
      <div class="text-[11px] opacity-75 mt-0.5">순이익 ÷ 공급가액 × 100</div>
    </div>`;

  tbodyEl.innerHTML = `
    <tr onclick="openDetailFromProfitLoss('info')" class="cursor-pointer bg-slate-50/70 hover:bg-blue-50/60 transition"><td class="py-2 px-3 font-bold text-slate-900">매출액 (VAT 포함) <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-slate-400 ml-1"></i></td><td class="py-2 px-3 text-slate-500">행사 총 매출액 (기본정보 확인)</td><td class="py-2 px-3 text-right font-bold text-slate-900">${formatCurrency(pl.grossRevenue)}</td><td class="py-2 px-3 text-right text-slate-400">-</td></tr>
    <tr onclick="openDetailFromProfitLoss('info')" class="cursor-pointer hover:bg-blue-50/60 transition"><td class="py-2 px-3 font-semibold text-slate-700">부가세 (VAT)</td><td class="py-2 px-3 text-slate-500">매출액 ÷ 11</td><td class="py-2 px-3 text-right font-semibold text-slate-700">-${formatCurrency(pl.vatAmount)}</td><td class="py-2 px-3 text-right text-slate-400">-</td></tr>
    <tr onclick="openDetailFromProfitLoss('info')" class="cursor-pointer bg-blue-50/60 font-extrabold hover:bg-blue-100/70 transition"><td class="py-2 px-3 text-blue-900">공급가액 (순매출)</td><td class="py-2 px-3 text-blue-700 font-medium">매출액 − 부가세 (손익 계산 기준)</td><td class="py-2 px-3 text-right text-blue-900">${formatCurrency(pl.supplyRevenue)}</td><td class="py-2 px-3 text-right text-blue-800">100.0%</td></tr>
    <tr onclick="openDetailFromProfitLoss('expenses', 'materials')" class="cursor-pointer hover:bg-amber-50/60 transition"><td class="py-2 px-3 font-semibold text-amber-800">재료비 <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-amber-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">지출내역 &gt; 재료비 시트 합계</td><td class="py-2 px-3 text-right font-bold text-slate-800">${formatCurrency(pl.materialsCost)}</td><td class="py-2 px-3 text-right text-slate-600">${pct(pl.materialsCost)}</td></tr>
    <tr onclick="openDetailFromProfitLoss('settlement')" class="cursor-pointer hover:bg-blue-50/60 transition"><td class="py-2 px-3 font-semibold text-blue-800">인건비 (전체) <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-blue-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">공제 전 인건비 ${formatCurrency(pl.laborBreakdown.labor)} + 일비 ${formatCurrency(pl.laborBreakdown.perDiem)} + 스태프경비 ${formatCurrency(pl.laborBreakdown.staffExpense)}</td><td class="py-2 px-3 text-right font-bold text-slate-800">${formatCurrency(pl.laborCost)}</td><td class="py-2 px-3 text-right text-slate-600">${pct(pl.laborCost)}</td></tr>
    <tr onclick="openDetailFromProfitLoss('expenses', 'promotion')" class="cursor-pointer hover:bg-indigo-50/60 transition"><td class="py-2 px-3 font-semibold text-indigo-800">행사추진비 <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-indigo-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">지출내역 &gt; 행사추진비 시트 합계</td><td class="py-2 px-3 text-right font-bold text-slate-800">${formatCurrency(pl.promotionCost)}</td><td class="py-2 px-3 text-right text-slate-600">${pct(pl.promotionCost)}</td></tr>
    <tr onclick="openDetailFromProfitLoss('expenses', 'common')" class="cursor-pointer hover:bg-teal-50/60 transition"><td class="py-2 px-3 font-semibold text-teal-800">공통경비 (살림살이) <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-teal-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">지출내역 &gt; 공통경비 시트 합계</td><td class="py-2 px-3 text-right font-bold text-slate-800">${formatCurrency(pl.commonCost)}</td><td class="py-2 px-3 text-right text-slate-600">${pct(pl.commonCost)}</td></tr>
    <tr class="bg-rose-50/70 font-extrabold"><td class="py-2 px-3 text-rose-900">총 지출</td><td class="py-2 px-3 text-rose-700 font-medium">재료비 + 인건비 + 행사추진비 + 공통경비</td><td class="py-2 px-3 text-right text-rose-800">${formatCurrency(pl.totalCost)}</td><td class="py-2 px-3 text-right text-rose-800">${pct(pl.totalCost)}</td></tr>
    <tr class="${pos ? 'bg-emerald-50/80 text-emerald-900' : 'bg-red-50/80 text-red-900'} font-extrabold text-xs sm:text-sm"><td class="py-2.5 px-3">최종 순이익 / 순이익률</td><td class="py-2.5 px-3 font-semibold text-xs">공급가액 − 총 지출</td><td class="py-2.5 px-3 text-right">${formatCurrency(pl.netProfit)}</td><td class="py-2.5 px-3 text-right">${pl.supplyRevenue > 0 ? pl.profitRate.toFixed(1) + '%' : '-'}</td></tr>`;
}

// =========================================================================
// TAB 1: 행사 기본정보 입력/수정 및 행사 삭제
// =========================================================================
function applyAdminInfoRevenueState(evLike, revenueVal) {
  const isLongEvent = getAllEventDates(evLike).length >= 15;
  const revenueInput = document.getElementById('info-revenue');
  if (revenueInput) {
    revenueInput.value = revenueVal ? Number(revenueVal).toLocaleString('ko-KR') : (isLongEvent ? '0' : '');
    revenueInput.disabled = isLongEvent;
  }
  document.getElementById('info-revenue-auto-hint')?.classList.toggle('hidden', !isLongEvent);
}

export function renderAdminInfoTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const computedRevenue = calculateEventRevenue(ev);

  document.getElementById('info-clientName').value = ev.clientName || '';
  document.getElementById('info-eventName').value = ev.eventName || '';
  document.getElementById('info-location').value = ev.location || '';
  document.getElementById('info-prepStartDate').value = ev.prepStartDate || '';
  document.getElementById('info-prepEndDate').value = ev.prepEndDate || '';
  applyAdminInfoRevenueState(ev, computedRevenue);
  document.getElementById('info-eventStartDate').value = ev.eventStartDate || '';
  document.getElementById('info-eventEndDate').value = ev.eventEndDate || '';
  document.getElementById('info-depositDate').value = ev.depositDate || '';
  document.getElementById('info-accountHolder').value = ev.accountHolder || '';

  setupEventInfoChangeDetection();
}

function getCurrentEventInfoSnapshot() {
  return JSON.stringify({
    clientName: (document.getElementById('info-clientName')?.value || '').trim(),
    eventName: (document.getElementById('info-eventName')?.value || '').trim(),
    location: (document.getElementById('info-location')?.value || '').trim(),
    prepStartDate: document.getElementById('info-prepStartDate')?.value || '',
    prepEndDate: document.getElementById('info-prepEndDate')?.value || '',
    revenue: parseFormattedNumber(document.getElementById('info-revenue')?.value),
    eventStartDate: document.getElementById('info-eventStartDate')?.value || '',
    eventEndDate: document.getElementById('info-eventEndDate')?.value || '',
    depositDate: document.getElementById('info-depositDate')?.value || '',
    accountHolder: (document.getElementById('info-accountHolder')?.value || '').trim()
  });
}

function updateEventInfoSubmitState() {
  const btn = document.getElementById('event-info-submit-btn');
  if (btn) btn.disabled = getCurrentEventInfoSnapshot() === state.initialEventInfoSnapshot;
}

function setupEventInfoChangeDetection() {
  const form = document.getElementById('event-info-form');
  if (!form) return;
  state.initialEventInfoSnapshot = getCurrentEventInfoSnapshot();
  updateEventInfoSubmitState();
  if (!form.dataset.changeBound) {
    form.dataset.changeBound = 'true';
    form.addEventListener('input', updateEventInfoSubmitState);
    form.addEventListener('change', updateEventInfoSubmitState);
  }
}

export async function saveEventInfo(e) {
  e.preventDefault();
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;

  const prepStart = document.getElementById('info-prepStartDate').value;
  const prepEnd = document.getElementById('info-prepEndDate').value;
  const eventStart = document.getElementById('info-eventStartDate').value;
  const eventEnd = document.getElementById('info-eventEndDate').value;
  const dateErr = validateEventDateRanges(prepStart, prepEnd, eventStart, eventEnd);
  if (dateErr) { showToast(dateErr, 'warning'); return; }

  const wasLong = getAllEventDates(ev).length >= 15;
  const preview = { ...ev, prepStartDate: prepStart, prepEndDate: prepEnd, eventStartDate: eventStart, eventEndDate: eventEnd };
  const isNowLong = getAllEventDates(preview).length >= 15;
  const finalRevenue = isNowLong
    ? getTotalEventQuantity(preview) * 50000
    : parseFormattedNumber(document.getElementById('info-revenue').value);

  try {
    await patchEventFields(ev, {
      clientName: document.getElementById('info-clientName').value.trim(),
      eventName: document.getElementById('info-eventName').value.trim(),
      location: document.getElementById('info-location').value.trim(),
      prepStartDate: prepStart,
      prepEndDate: prepEnd,
      revenue: finalRevenue,
      eventStartDate: eventStart,
      eventEndDate: eventEnd,
      depositDate: document.getElementById('info-depositDate').value,
      accountHolder: document.getElementById('info-accountHolder').value.trim()
    });
    applyAdminInfoRevenueState(preview, finalRevenue);
    state.initialEventInfoSnapshot = getCurrentEventInfoSnapshot();
    updateEventInfoSubmitState();
    if (!wasLong && isNowLong) {
      showToast('행사 기본정보가 저장되었습니다. (15일 이상 부케 배달 전환: 매출액 자동 산정)');
    } else if (wasLong && !isNowLong) {
      showToast('행사 기본정보가 저장되었습니다. (15일 미만 일반 행사 전환: 매출액 수동 입력 가능)');
    } else {
      showToast('행사 기본정보가 저장되었습니다.');
    }
  } catch (err) {
    console.warn(err);
    showToast('행사 정보 저장 중 오류가 발생했습니다.', 'error');
  }
}

export function deleteCurrentEvent() {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  const desc = document.getElementById('delete-event-confirm-desc');
  if (desc) desc.textContent = `[${ev.eventName}] 행사를 정말 삭제하시겠습니까? 삭제된 행사 정보, 발주·지출 내역 및 근무·경비 기록은 복구할 수 없습니다.`;
  setElementVisible('delete-event-confirm-modal', true, ['flex']);
}

export function closeDeleteEventModal() {
  if (runtime.isDeletingEvent) return;
  setElementVisible('delete-event-confirm-modal', false, ['flex']);
}

export async function confirmDeleteCurrentEvent() {
  if (runtime.isDeletingEvent) return;
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;

  runtime.isDeletingEvent = true;
  const confirmBtn = document.getElementById('delete-event-confirm-btn');
  const cancelBtn = document.getElementById('delete-event-cancel-btn');
  const prevBtnText = confirmBtn ? confirmBtn.textContent : '삭제하기';
  if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = '삭제 중...'; }
  if (cancelBtn) cancelBtn.disabled = true;

  let deletedLogCount = 0;
  try {
    if (isCloudConnected()) {
      const eventId = ev.id;
      const logSnap = await runtime.fsMod.getDocs(runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${eventId}`));
      const logRefs = logSnap.docs.map(d => d.ref);
      deletedLogCount = logRefs.length;
      const allRefs = [
        ...logRefs,
        getOrdersDocRef(eventId),
        getExpensesDocRef(eventId),
        runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', eventId)
      ];
      await runLocalCloudWrite(() => deleteRefsInChunks(allRefs));
      runtime.migratedOrdersIds.delete(eventId);
      runtime.migratedExpensesIds.delete(eventId);
    } else {
      deletedLogCount = (localWorkLogsByEvent.get(ev.id) || []).length;
      state.events = state.events.filter(item => item.id !== ev.id);
      localOrdersDocs.delete(ev.id);
      localExpensesDocs.delete(ev.id);
      localWorkLogsByEvent.delete(ev.id);
    }
    detachLogsListener();
    adminCallbacks.resetTempDraftsForEventSwitch?.();
    state.selectedEventId = null;
    state.returnToProfitLoss = false;
    state.screenStep = 'hub';
    parkSharedModules();
    setElementVisible('delete-event-confirm-modal', false, ['flex']);
    if (isCloudConnected()) notifyCloudDataUpdated();
    else notifyLocalDataChanged(ev.id);
    showToast(
      deletedLogCount > 0
        ? `행사가 삭제되었습니다. (근무·경비 기록 ${deletedLogCount}건 함께 정리)`
        : '행사가 삭제되었습니다.'
    );
    adminCallbacks.renderApp?.();
  } catch (err) {
    console.warn(err);
    showToast('행사 및 하위 근무 기록 삭제 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.', 'error');
  } finally {
    runtime.isDeletingEvent = false;
    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = prevBtnText; }
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

// =========================================================================
// TAB 2: 날짜별 할 일 및 인력 배정 (원본 100%)
// =========================================================================
export function setScheduleViewMode(mode) { state.scheduleViewMode = mode; renderScheduleTab(); }
export function selectCalendarDate(dateStr) { state.calendarSelectedDate = dateStr; renderScheduleTab(); }

export function updateDateQuantitySubmitState(dateStr) {
  const inputEl = document.getElementById(`qty-input-${dateStr}`);
  const saveBtn = document.getElementById(`qty-save-btn-${dateStr}`);
  if (inputEl && saveBtn) saveBtn.disabled = !isQuantityChanged(getCurrentEvent(), dateStr, inputEl.value);
}

export function saveDateQuantity(dateStr) {
  if (!requireAdminAuth()) return;
  const inputEl = document.getElementById(`qty-input-${dateStr}`);
  if (inputEl) persistDateQuantity(dateStr, inputEl.value, `qty-save-btn-${dateStr}`);
}

export async function toggleStaffPerDiem(dateStr, staffId) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  const staffByDate = { ...(ev.staffByDate || {}) };
  const list = [...(staffByDate[dateStr] || [])];
  const idx = list.findIndex(s => s.id === staffId);
  if (idx === -1) return;

  const target = { ...list[idx] };
  const nextExclude = !target.excludePerDiem;
  const isDirector = normalizeRoleName(target.role) === '디렉터';

  if (isDirector) {
    Object.keys(staffByDate).forEach(dKey => {
      staffByDate[dKey] = (staffByDate[dKey] || []).map(item =>
        (normalizeRoleName(item.role) === '디렉터' && item.name === target.name) ? { ...item, excludePerDiem: nextExclude } : item
      );
    });
  } else {
    target.excludePerDiem = nextExclude;
    list[idx] = target;
    staffByDate[dateStr] = list;
  }

  try {
    await patchEventFields(ev, { staffByDate });
    showToast(isDirector ? `디렉터 [${target.name}]님의 전 일정 지방 일비가 ${nextExclude ? '제외' : '적용'}되었습니다.` : `${target.name}님의 ${dateStr} 지방 일비가 ${nextExclude ? '제외' : '적용'}되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('일비 설정 변경 중 오류가 발생했습니다.', 'error');
  }
}

function buildDayScheduleCardHtml(ev, day, nonSeoul, singleStaffMode = false) {
  const todos = ev.todosByDate?.[day.date] || [];
  const staffList = [...(ev.staffByDate?.[day.date] || [])].sort((a, b) => getRoleOrder(a.role) - getRoleOrder(b.role));
  const qtyVal = ev.quantitiesByDate?.[day.date] || '';
  const limitReached = singleStaffMode && staffList.filter(s => normalizeRoleName(s.role) !== '디렉터').length >= 1;

  return `
    <div class="bg-white border border-slate-200 rounded-xl p-3 sm:p-3.5 shadow-sm space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="text-xs sm:text-sm font-extrabold text-slate-900">${day.label}</span>
          <span class="px-2 py-0.5 rounded text-[11px] font-bold ${day.phase.includes('본행사') ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-700'}">${day.phase}</span>
        </div>
        <span class="text-[11px] text-slate-500 font-medium">할 일 ${todos.length}건 · 인력 ${staffList.length}명</span>
      </div>

      ${singleStaffMode ? `
        <div class="bg-amber-50/70 border border-amber-200 rounded-lg px-2.5 py-1.5 flex flex-nowrap items-center justify-between gap-2">
          <label for="qty-input-${day.date}" class="flex items-center gap-1 text-xs font-bold text-slate-800 shrink-0 whitespace-nowrap"><i class="fa-solid fa-boxes-stacked text-amber-600"></i><span>수량 입력</span></label>
          <div class="flex flex-nowrap items-center gap-1.5 flex-1 sm:flex-initial justify-end min-w-0">
            <input type="number" inputmode="numeric" min="0" id="qty-input-${day.date}" value="${qtyVal}" oninput="updateDateQuantitySubmitState('${day.date}')" onkeydown="if(event.key==='Enter'){event.preventDefault();const b=document.getElementById('qty-save-btn-${day.date}');if(b&&!b.disabled)saveDateQuantity('${day.date}');}" placeholder="수량" class="w-full sm:w-24 min-w-0 px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold text-right outline-none focus:ring-2 focus:ring-amber-500" />
            <button type="button" id="qty-save-btn-${day.date}" disabled onclick="saveDateQuantity('${day.date}')" class="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white text-xs font-bold rounded transition shrink-0 whitespace-nowrap">저장</button>
          </div>
        </div>` : ''}

      <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4">
        <div class="lg:col-span-5 space-y-1.5">
          <h4 class="text-[11px] font-bold text-slate-700 flex items-center gap-1"><i class="fa-solid fa-clipboard-list text-blue-600"></i><span>해야 할 일 (To-Do)</span></h4>
          <div class="flex gap-1.5">
            <input type="text" id="todo-input-${day.date}" onkeydown="if(event.key==='Enter'){event.preventDefault();addTodoItem('${day.date}');}" placeholder="할 일 입력 후 추가" class="flex-1 px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-blue-500" />
            <button type="button" onclick="addTodoItem('${day.date}')" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold rounded-lg transition shrink-0">추가</button>
          </div>
          <ul class="space-y-1">
            ${todos.length === 0 ? `<li class="text-[11px] text-slate-400 py-1">등록된 할 일이 없습니다.</li>` : todos.map(t => `<li class="flex items-center justify-between gap-1.5 bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1 text-xs"><span class="text-slate-700 leading-snug">${escapeHtml(t.text)}</span><button type="button" onclick="deleteTodoItem('${day.date}', '${t.id}')" class="text-slate-400 hover:text-red-500 p-0.5 shrink-0"><i class="fa-solid fa-xmark"></i></button></li>`).join('')}
          </ul>
        </div>

        <div class="lg:col-span-7 space-y-1.5">
          <h4 class="text-[11px] font-bold text-slate-700 flex items-center gap-1"><i class="fa-solid fa-users text-blue-600"></i><span>${singleStaffMode ? '근무 인력 배정 (전 일정 디렉터 + 일별 스태프 1명)' : '근무 인력 배정 및 인건비 설정'}</span></h4>
          ${limitReached ? `<div class="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-600 font-medium"><i class="fa-solid fa-user-check text-blue-600 mr-1"></i>이 날짜에는 스태프 1명이 배정 완료되었습니다.</div>` : `
            <div class="grid grid-cols-2 sm:grid-cols-12 gap-1.5 bg-slate-50 p-2 rounded-lg border border-slate-200/80">
              <input type="text" id="staff-name-${day.date}" oninput="updateAssignStaffFormState('${day.date}')" placeholder="스태프 성명" class="col-span-2 sm:col-span-3 px-2.5 py-1.5 bg-white border border-slate-200 rounded text-xs font-semibold outline-none focus:ring-2 focus:ring-blue-500" />
              <select id="staff-role-${day.date}" disabled onchange="handleAssignRoleChange('${day.date}')" class="col-span-1 sm:col-span-2 px-2 py-1.5 bg-white border border-slate-200 rounded text-xs font-semibold outline-none disabled:bg-slate-100 disabled:text-slate-400">
                <option value="디렉터" selected>디렉터</option><option value="파트너">파트너</option><option value="플로리스트">플로리스트</option><option value="일용직">일용직</option>
              </select>
              <select id="staff-paytype-${day.date}" disabled onchange="updateRateSelectOptions('${day.date}')" class="col-span-1 sm:col-span-2 px-2 py-1.5 bg-white border border-slate-200 rounded text-xs font-semibold outline-none disabled:bg-slate-100 disabled:text-slate-400">
                <option value="디렉팅 수당" selected>디렉팅 수당</option><option value="일당">일당</option><option value="수준별 일급">수준별 일급</option><option value="시급">시급</option>
              </select>
              <div class="col-span-2 sm:col-span-4 flex items-center gap-1">
                <select id="staff-rate-preset-${day.date}" disabled onchange="applyRatePreset('${day.date}')" class="w-1/2 px-1.5 py-1.5 bg-white border border-slate-200 rounded text-xs font-semibold outline-none disabled:bg-slate-100 disabled:text-slate-400">
                  ${RATE_OPTIONS['디렉팅 수당'].map(o => `<option value="${o.value}">${o.label}</option>`).join('')}<option value="custom">직접 입력</option>
                </select>
                <input type="text" inputmode="numeric" id="staff-rate-${day.date}" disabled value="700,000" oninput="onCustomRateInput('${day.date}', this)" placeholder="금액" class="w-1/2 px-2 py-1.5 bg-white border border-slate-200 rounded text-xs font-bold text-right text-slate-900 outline-none disabled:bg-slate-100 disabled:text-slate-400" />
              </div>
              <button type="button" id="staff-assign-btn-${day.date}" disabled onclick="assignStaffToDate('${day.date}', ${singleStaffMode})" class="col-span-2 sm:col-span-1 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 text-white text-xs font-bold rounded transition flex items-center justify-center gap-1"><i class="fa-solid fa-plus"></i><span class="sm:hidden">배정</span></button>
            </div>`}
          <div class="space-y-1.5">
            ${staffList.length === 0 ? `<p class="text-[11px] text-slate-400 py-1">배정된 인력이 없습니다.</p>` : staffList.map(st => {
              const role = normalizeRoleName(st.role);
              const eligible = nonSeoul && role !== '일용직';
              const excluded = st.excludePerDiem === true;
              const opts = RATE_OPTIONS[st.payType] || RATE_OPTIONS['일당'];
              const matchedOpt = opts.find(o => o.value === Number(st.rate));
              const badgeCls = role === '디렉터' ? 'bg-purple-100 text-purple-700' : role === '파트너' ? 'bg-blue-100 text-blue-700' : role === '플로리스트' ? 'bg-pink-100 text-pink-700' : 'bg-amber-100 text-amber-700';
              return `
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-bold text-slate-900">${escapeHtml(st.name)}</span>
                    <span class="px-1.5 py-0.5 rounded text-[11px] font-semibold ${badgeCls}">${role}</span>
                    ${eligible ? (!excluded
                      ? `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold"><span>+일비 30,000원</span><button type="button" onclick="toggleStaffPerDiem('${day.date}', '${st.id}')" title="지방 일비 제외" class="text-emerald-600 hover:text-red-600 px-0.5"><i class="fa-solid fa-xmark"></i></button></span>`
                      : `<button type="button" onclick="toggleStaffPerDiem('${day.date}', '${st.id}')" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-emerald-50 text-slate-500 border border-slate-200 text-[11px] font-semibold"><span class="line-through">일비 제외</span><span class="text-[10px] text-emerald-600 font-bold">+복원</span></button>`) : ''}
                  </div>
                  <div class="flex items-center gap-1 flex-wrap">
                    <select onchange="updateAssignedStaffPay('${day.date}', '${st.id}', this.value, null)" class="px-1.5 py-1 bg-slate-50 border border-slate-200 rounded text-[11px] font-semibold text-slate-700 outline-none">
                      ${['디렉팅 수당', '일당', '수준별 일급', '시급'].map(pt => `<option value="${pt}" ${st.payType === pt ? 'selected' : ''}>${pt}</option>`).join('')}
                    </select>
                    <select onchange="if(this.value!=='custom') updateAssignedStaffPay('${day.date}', '${st.id}', null, Number(this.value))" class="px-1.5 py-1 bg-slate-50 border border-slate-200 rounded text-[11px] font-semibold text-slate-700 outline-none">
                      ${opts.map(o => `<option value="${o.value}" ${Number(st.rate) === o.value ? 'selected' : ''}>${o.label}</option>`).join('')}<option value="custom" ${!matchedOpt ? 'selected' : ''}>직접 입력</option>
                    </select>
                    <input type="text" inputmode="numeric" value="${Number(st.rate || 0).toLocaleString('ko-KR')}" oninput="formatCurrencyInput(this)" onchange="updateAssignedStaffPay('${day.date}', '${st.id}', null, parseFormattedNumber(this.value))" class="w-20 px-2 py-1 bg-slate-50 border border-slate-200 rounded text-[11px] font-bold text-right text-slate-900 outline-none" />
                    <button type="button" onclick="removeAssignedStaff('${day.date}', '${st.id}')" class="text-slate-400 hover:text-red-500 p-1"><i class="fa-solid fa-trash-can"></i></button>
                  </div>
                </div>`;
            }).join('')}
          </div>
        </div>
      </div>
    </div>`;
}

export function renderScheduleTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const nonSeoul = isNonSeoulLocation(ev.location);
  document.getElementById('schedule-location-label').textContent = ev.location || '미정';
  document.getElementById('schedule-perdiem-status').textContent = nonSeoul
    ? '비서울 지역이므로 일용직 제외 인원에게 일비 30,000원이 자동 적용됩니다.'
    : '서울 지역이므로 별도 지방 일비가 발생하지 않습니다.';

  const days = getAllEventDates(ev);
  const container = document.getElementById('schedule-days-container');
  if (days.length === 0) {
    container.innerHTML = `<div class="bg-white border border-slate-200 rounded-xl p-6 text-center text-xs sm:text-sm text-slate-500">행사준비기간과 행사일자를 먼저 입력해 주세요.</div>`;
    return;
  }

  const isLongEvent = days.length >= 15;
  const useCalendar = state.scheduleViewMode === 'calendar' || (state.scheduleViewMode === 'auto' && isLongEvent);
  const totalQty = days.reduce((s, d) => s + (Number(ev.quantitiesByDate?.[d.date]) || 0), 0);

  if (!useCalendar) {
    const banner = isLongEvent ? `<div class="bg-indigo-50 border border-indigo-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"><span class="font-bold text-indigo-900"><i class="fa-solid fa-calendar-week mr-1"></i>부케 배달(${days.length}일) 목록 보기 · 총 수량 ${totalQty.toLocaleString()}</span><button type="button" onclick="setScheduleViewMode('calendar')" class="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg transition">달력 보기</button></div>` : '';
    container.innerHTML = banner + days.map(d => buildDayScheduleCardHtml(ev, d, nonSeoul, isLongEvent)).join('');
    return;
  }

  if (!state.calendarSelectedDate || !days.some(d => d.date === state.calendarSelectedDate)) state.calendarSelectedDate = days[0].date;
  const selectedDayObj = days.find(d => d.date === state.calendarSelectedDate) || days[0];
  container.innerHTML = `
    <div class="bg-indigo-50 border border-indigo-200 rounded-xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
      <span class="font-bold text-indigo-900"><i class="fa-solid fa-calendar-days mr-1"></i>부케 배달(${days.length}일) 달력 보기 (총 수량: <span class="underline">${totalQty.toLocaleString()}</span>)</span>
      <button type="button" onclick="setScheduleViewMode('list')" class="px-2.5 py-1 bg-white hover:bg-slate-100 text-indigo-700 border border-indigo-200 font-bold rounded-lg transition">목록 보기</button>
    </div>
    ${renderMonthlyCalendarHtml({ ev, days, selectedDate: state.calendarSelectedDate, modeType: 'admin' })}
    <div>${buildDayScheduleCardHtml(ev, selectedDayObj, nonSeoul, true)}</div>`;
}

export async function addTodoItem(dateStr) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  const input = document.getElementById(`todo-input-${dateStr}`);
  const text = input?.value.trim() || '';
  if (!ev || !text) return;
  const todosByDate = { ...(ev.todosByDate || {}) };
  todosByDate[dateStr] = [...(todosByDate[dateStr] || []), { id: 'td_' + Date.now(), text }];
  try {
    await patchEventFields(ev, { todosByDate });
    if (input) input.value = '';
  } catch (err) {
    console.warn(err);
    showToast('할 일 추가 중 오류가 발생했습니다.', 'error');
  }
}

export async function deleteTodoItem(dateStr, todoId) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  const todosByDate = { ...(ev.todosByDate || {}) };
  todosByDate[dateStr] = (todosByDate[dateStr] || []).filter(t => t.id !== todoId);
  try {
    await patchEventFields(ev, { todosByDate });
  } catch (err) {
    console.warn(err);
    showToast('할 일 삭제 중 오류가 발생했습니다.', 'error');
  }
}

export function updateAssignStaffFormState(dateStr) {
  const hasName = (document.getElementById(`staff-name-${dateStr}`)?.value || '').trim().length > 0;
  ['staff-role-', 'staff-paytype-', 'staff-rate-preset-', 'staff-rate-', 'staff-assign-btn-'].forEach(p => {
    const el = document.getElementById(p + dateStr);
    if (el) el.disabled = !hasName;
  });
}

export function handleAssignRoleChange(dateStr) {
  const role = document.getElementById(`staff-role-${dateStr}`)?.value;
  const paySelect = document.getElementById(`staff-paytype-${dateStr}`);
  if (!paySelect) return;
  paySelect.value = ({ '디렉터': '디렉팅 수당', '파트너': '일당', '플로리스트': '수준별 일급', '일용직': '시급' })[role] || '일당';
  updateRateSelectOptions(dateStr);
}

export function updateRateSelectOptions(dateStr) {
  const paySelect = document.getElementById(`staff-paytype-${dateStr}`);
  const presetSelect = document.getElementById(`staff-rate-preset-${dateStr}`);
  const rateInput = document.getElementById(`staff-rate-${dateStr}`);
  if (!paySelect || !presetSelect || !rateInput) return;
  const opts = RATE_OPTIONS[paySelect.value] || RATE_OPTIONS['일당'];
  presetSelect.innerHTML = opts.map(o => `<option value="${o.value}">${o.label}</option>`).join('') + `<option value="custom">직접 입력</option>`;
  rateInput.value = Number(opts[0].value).toLocaleString('ko-KR');
}

export function applyRatePreset(dateStr) {
  const presetSelect = document.getElementById(`staff-rate-preset-${dateStr}`);
  const rateInput = document.getElementById(`staff-rate-${dateStr}`);
  if (!presetSelect || !rateInput) return;
  if (presetSelect.value === 'custom') { rateInput.value = ''; rateInput.focus(); }
  else rateInput.value = Number(presetSelect.value).toLocaleString('ko-KR');
}

export function onCustomRateInput(dateStr, inputEl) {
  window.formatCurrencyInput(inputEl);
  const presetSelect = document.getElementById(`staff-rate-preset-${dateStr}`);
  if (presetSelect) presetSelect.value = 'custom';
}

export async function assignStaffToDate(dateStr, singleStaffMode = false) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  const nameInput = document.getElementById(`staff-name-${dateStr}`);
  const name = nameInput?.value.trim() || '';
  const role = normalizeRoleName(document.getElementById(`staff-role-${dateStr}`)?.value);
  const payType = document.getElementById(`staff-paytype-${dateStr}`)?.value || '일당';
  const rate = parseFormattedNumber(document.getElementById(`staff-rate-${dateStr}`)?.value);
  if (!name) { showToast('배정할 스태프의 성명을 입력해 주세요.', 'warning'); return; }

  const staffByDate = { ...(ev.staffByDate || {}) };
  if (role === '디렉터') {
    getAllEventDates(ev).forEach((d, idx) => {
      const dayList = [...(staffByDate[d.date] || [])];
      const exIdx = dayList.findIndex(item => item.name === name && normalizeRoleName(item.role) === '디렉터');
      const assignedRate = idx === 0 ? rate : 0;
      if (exIdx !== -1) dayList[exIdx] = { ...dayList[exIdx], payType, rate: assignedRate };
      else dayList.push({ id: `st_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`, name, role: '디렉터', payType, rate: assignedRate });
      staffByDate[d.date] = dayList;
    });
  } else {
    const list = [...(staffByDate[dateStr] || [])];
    if (singleStaffMode && list.filter(s => normalizeRoleName(s.role) !== '디렉터').length >= 1) {
      showToast('부케 배달에서는 디렉터 외 일별 스태프 1명만 배정할 수 있습니다.', 'warning');
      return;
    }
    list.push({ id: 'st_' + Date.now(), name, role, payType, rate });
    staffByDate[dateStr] = list;
  }

  try {
    await patchEventFields(ev, { staffByDate });
    if (nameInput) nameInput.value = '';
    updateAssignStaffFormState(dateStr);
    showToast(role === '디렉터' ? `디렉터 [${name}]님이 전 일정에 자동 배정되었으며 디렉팅 수당은 1회만 산정됩니다.` : `${name}님이 ${dateStr} 일정에 배정되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('인력 배정 중 오류가 발생했습니다.', 'error');
  }
}

export async function updateAssignedStaffPay(dateStr, staffId, newPayType, newRate) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  const staffByDate = { ...(ev.staffByDate || {}) };
  const list = [...(staffByDate[dateStr] || [])];
  const idx = list.findIndex(s => s.id === staffId);
  if (idx === -1) return;

  const updated = { ...list[idx] };
  if (newPayType !== null) {
    updated.payType = newPayType;
    updated.rate = (RATE_OPTIONS[newPayType] || RATE_OPTIONS['일당'])[0].value;
  }
  if (newRate !== null) updated.rate = Number(newRate) || 0;
  list[idx] = updated;
  staffByDate[dateStr] = list;

  try {
    await patchEventFields(ev, { staffByDate });
    showToast(`${updated.name}님의 급여 설정이 업데이트되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('급여 수정 중 오류가 발생했습니다.', 'error');
  }
}

export async function removeAssignedStaff(dateStr, staffId) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  const staffByDate = { ...(ev.staffByDate || {}) };
  const dayList = staffByDate[dateStr] || [];
  const target = dayList.find(s => s.id === staffId);
  if (!target) return;

  if (normalizeRoleName(target.role) === '디렉터' && Number(target.rate) > 0) {
    const otherEntries = [];
    Object.keys(staffByDate).sort().forEach(dKey => {
      (staffByDate[dKey] || []).forEach(item => {
        if (dKey === dateStr && item.id === staffId) return;
        if (normalizeRoleName(item.role) === '디렉터' && item.name === target.name) {
          otherEntries.push({ dateStr: dKey, id: item.id, rate: Number(item.rate) || 0 });
        }
      });
    });
    if (otherEntries.length > 0) {
      runtime.pendingDirectorDelete = {
        eventId: ev.id,
        dateStr,
        staffId,
        staffName: target.name,
        rate: Number(target.rate) || 0,
        nextDate: otherEntries[0].dateStr,
        otherCount: otherEntries.length
      };
      const descEl = document.getElementById('director-delete-confirm-desc');
      if (descEl) {
        descEl.textContent = `[${target.name}] 디렉터의 ${dateStr} 항목에 수당 ${formatCurrency(target.rate)}이(가) 배정되어 있습니다. 나머지 배정일(${otherEntries.length}일)은 그대로 유지되므로 그대로 삭제하면 총 수당이 줄어들거나 0원이 됩니다. 원하시는 처리 방식을 선택해 주세요.`;
      }
      const transferBtn = document.getElementById('director-delete-transfer-btn');
      if (transferBtn) {
        transferBtn.innerHTML = `<i class="fa-solid fa-right-left"></i><span>수당을 ${otherEntries[0].dateStr}로 이전 후 삭제</span>`;
      }
      setElementVisible('director-delete-confirm-modal', true, ['flex']);
      return;
    }
  }

  staffByDate[dateStr] = dayList.filter(s => s.id !== staffId);
  try {
    await patchEventFields(ev, { staffByDate });
    showToast('배정 인력이 삭제되었습니다.');
  } catch (err) {
    console.warn(err);
    showToast('삭제 중 오류가 발생했습니다.', 'error');
  }
}

export function closeDirectorDeleteModal() {
  runtime.pendingDirectorDelete = null;
  setElementVisible('director-delete-confirm-modal', false, ['flex']);
}

export async function confirmDirectorDelete(action) {
  if (!requireAdminAuth()) return;
  const pending = runtime.pendingDirectorDelete;
  if (!pending) return;
  const ev = getCurrentEvent();
  if (!ev || ev.id !== pending.eventId) {
    closeDirectorDeleteModal();
    showToast('선택된 행사가 변경되어 디렉터 삭제가 취소되었습니다.', 'warning');
    return;
  }
  const staffByDate = { ...(ev.staffByDate || {}) };
  const curList = [...(staffByDate[pending.dateStr] || [])];
  const target = curList.find(s => s.id === pending.staffId);
  if (!target) {
    closeDirectorDeleteModal();
    showToast('이미 삭제되었거나 변경된 배정 항목입니다.', 'warning');
    return;
  }

  let toastMsg = '';
  let toastType = 'success';
  if (action === 'all') {
    Object.keys(staffByDate).forEach(dKey => {
      staffByDate[dKey] = (staffByDate[dKey] || []).filter(
        item => !(normalizeRoleName(item.role) === '디렉터' && item.name === pending.staffName)
      );
    });
    toastMsg = `디렉터 [${pending.staffName}]님이 전 일정에서 일괄 삭제되었습니다.`;
  } else if (action === 'transfer') {
    staffByDate[pending.dateStr] = curList.filter(s => s.id !== pending.staffId);
    let recipient = null;
    Object.keys(staffByDate).sort().forEach(dKey => {
      if (recipient) return;
      const rIdx = (staffByDate[dKey] || []).findIndex(
        item => normalizeRoleName(item.role) === '디렉터' && item.name === pending.staffName
      );
      if (rIdx !== -1) recipient = { dateStr: dKey, idx: rIdx };
    });
    if (recipient) {
      const rList = [...(staffByDate[recipient.dateStr] || [])];
      const prevItem = rList[recipient.idx];
      const prevRate = Number(prevItem.rate) || 0;
      const movedRate = Number(target.rate) || 0;
      rList[recipient.idx] = {
        ...prevItem,
        payType: prevRate > 0 ? prevItem.payType : (target.payType || prevItem.payType),
        rate: prevRate + movedRate
      };
      staffByDate[recipient.dateStr] = rList;
      toastMsg = `디렉터 [${pending.staffName}]님의 ${pending.dateStr} 항목을 삭제하고 수당 ${formatCurrency(movedRate)}을(를) ${recipient.dateStr}로 이전했습니다.`;
    } else {
      toastMsg = `디렉터 [${pending.staffName}]님의 ${pending.dateStr} 항목이 삭제되었습니다. (이전할 잔여 배정일 없음)`;
      toastType = 'warning';
    }
  } else {
    staffByDate[pending.dateStr] = curList.filter(s => s.id !== pending.staffId);
    toastMsg = `디렉터 [${pending.staffName}]님의 ${pending.dateStr} 항목만 삭제되었습니다. (잔여 배정일 수당을 확인해 주세요)`;
    toastType = 'warning';
  }

  try {
    await patchEventFields(ev, { staffByDate });
    closeDirectorDeleteModal();
    showToast(toastMsg, toastType);
  } catch (err) {
    console.warn(err);
    showToast('디렉터 삭제 처리 중 오류가 발생했습니다.', 'error');
  }
}

// =========================================================================
// TAB 3: 정산 및 개인결재 대시보드 + CSV 병렬 내보내기 (원본 100%)
// =========================================================================
export function computeSettlementSummary(ev, logs) {
  const allDates = getAllEventDates(ev);
  const personMap = new Map();
  const logMap = new Map();
  for (let i = 0; i < logs.length; i++) logMap.set(`${logs[i].staffName}__${logs[i].date}`, logs[i]);

  const ensurePerson = (name, role) => {
    const r = normalizeRoleName(role);
    if (!personMap.has(name)) personMap.set(name, { name, role: r, assignedDays: 0, laborCost: 0, perDiemCost: 0, expenseCost: 0 });
    else if (r === '디렉터') personMap.get(name).role = '디렉터';
    return personMap.get(name);
  };

  allDates.forEach(d => {
    (ev.staffByDate?.[d.date] || []).forEach(st => {
      const p = ensurePerson(st.name, st.role);
      p.assignedDays += 1;
      p.laborCost += calculateEntryLaborPay(st, logMap.get(`${st.name}__${d.date}`));
      if (hasPerDiemForEntry(ev, st)) p.perDiemCost += 30000;
    });
  });

  logs.forEach(l => {
    const entry = getAssignedStaffEntry(ev, l.staffName, l.date);
    const effRole = entry ? normalizeRoleName(entry.role) : normalizeRoleName(l.role);
    const p = ensurePerson(l.staffName, effRole);
    if (effRole !== '일용직') p.expenseCost += sumWorkLogExpenses(l);
  });

  const taxExcludedMap = ev.taxExcludedByStaff || {};
  const peopleList = Array.from(personMap.values())
    .sort((a, b) => getRoleOrder(a.role) - getRoleOrder(b.role))
    .map(p => {
      const isTaxApplied = taxExcludedMap[p.name] !== true;
      const taxDeduction = isTaxApplied ? Math.floor(p.laborCost * 0.033) : 0;
      return { ...p, isTaxApplied, taxDeduction, finalPayout: (p.laborCost - taxDeduction) + p.perDiemCost + p.expenseCost };
    });

  const totalLabor = peopleList.reduce((a, p) => a + p.laborCost, 0);
  const totalTax = peopleList.reduce((a, p) => a + p.taxDeduction, 0);
  const totalPerDiem = peopleList.reduce((a, p) => a + p.perDiemCost, 0);
  const totalExpense = peopleList.reduce((a, p) => a + p.expenseCost, 0);
  const grandTotalPayout = peopleList.reduce((a, p) => a + p.finalPayout, 0);
  const revenue = calculateEventRevenue(ev);
  return { peopleList, totalLabor, totalTax, totalPerDiem, totalExpense, grandTotalPayout, revenue, netProfit: revenue - grandTotalPayout };
}

export async function toggleStaffTaxDeduction(staffName, isChecked) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev || !staffName) return;
  const taxExcludedByStaff = { ...(ev.taxExcludedByStaff || {}) };
  if (isChecked) delete taxExcludedByStaff[staffName];
  else taxExcludedByStaff[staffName] = true;
  try {
    await patchEventFields(ev, { taxExcludedByStaff });
    showToast(`${staffName}님의 3.3% 세금 공제가 ${isChecked ? '적용' : '제외'}되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('세금 공제 설정 저장 중 오류가 발생했습니다.', 'error');
  }
}

export function renderSettlementTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const { peopleList, totalLabor, totalTax, totalPerDiem, totalExpense, grandTotalPayout, revenue, netProfit } = computeSettlementSummary(ev, state.workLogs);
  const isLong = getAllEventDates(ev).length >= 15;

  document.getElementById('settlement-kpi-cards').innerHTML = `
    <div class="bg-white border border-slate-200 rounded-xl p-2.5 sm:p-3.5 shadow-sm"><p class="text-[11px] font-semibold text-slate-500 truncate">행사 매출액 ${isLong ? `<span class="text-blue-600">(${getTotalEventQuantity(ev).toLocaleString()}×5만)</span>` : ''}</p><p class="text-sm sm:text-lg font-extrabold text-slate-900 mt-0.5">${formatCurrency(revenue)}</p><p class="text-[11px] text-slate-400 mt-0.5">입금예정: ${ev.depositDate || '미지정'}</p></div>
    <div class="bg-white border border-slate-200 rounded-xl p-2.5 sm:p-3.5 shadow-sm"><p class="text-[11px] font-semibold text-slate-500 truncate">총 인건비 (공제 전)</p><p class="text-sm sm:text-lg font-extrabold text-slate-900 mt-0.5">${formatCurrency(totalLabor)}</p><p class="text-[11px] text-rose-500 mt-0.5">3.3% 공제: -${formatCurrency(totalTax)}</p></div>
    <div class="bg-white border border-slate-200 rounded-xl p-2.5 sm:p-3.5 shadow-sm"><p class="text-[11px] font-semibold text-slate-500 truncate">지방 일비 + 경비 합계</p><p class="text-sm sm:text-lg font-extrabold text-emerald-700 mt-0.5">${formatCurrency(totalPerDiem + totalExpense)}</p><p class="text-[11px] text-slate-400 mt-0.5 truncate">일비 ${formatCurrency(totalPerDiem)} · 경비 ${formatCurrency(totalExpense)}</p></div>
    <div class="bg-blue-600 text-white rounded-xl p-2.5 sm:p-3.5 shadow-sm"><p class="text-[11px] font-semibold text-blue-100 truncate">실지급 총액 / 예상 잔액</p><p class="text-sm sm:text-lg font-extrabold mt-0.5">${formatCurrency(grandTotalPayout)}</p><p class="text-[11px] text-blue-100 mt-0.5">잔액: ${formatCurrency(netProfit)}</p></div>`;

  document.getElementById('settlement-person-tbody').innerHTML = peopleList.length === 0
    ? `<tr><td colspan="7" class="py-5 text-center text-xs text-slate-400">배정된 인력이나 제출된 정산 내역이 없습니다.</td></tr>`
    : peopleList.map(p => `
      <tr class="hover:bg-slate-50/80 transition">
        <td class="py-2 px-3"><span class="font-bold text-slate-900">${escapeHtml(p.name)}</span><span class="text-[11px] text-slate-500 ml-1">(${escapeHtml(p.role)})</span></td>
        <td class="py-2 px-3 text-right font-medium text-slate-700">${p.assignedDays}일</td>
        <td class="py-2 px-3 text-right font-semibold text-slate-800">${formatCurrency(p.laborCost)}</td>
        <td class="py-2 px-3 text-right font-semibold"><label class="inline-flex items-center justify-end gap-1.5 cursor-pointer select-none"><input type="checkbox" ${p.isTaxApplied ? 'checked' : ''} data-staff-name="${escapeHtml(p.name)}" onchange="toggleStaffTaxDeduction(this.dataset.staffName, this.checked)" class="w-3.5 h-3.5 rounded border-slate-300 text-rose-600 cursor-pointer" /><span class="${p.isTaxApplied ? 'text-rose-600' : 'text-slate-400 line-through'}">-${formatCurrency(p.taxDeduction)}</span></label></td>
        <td class="py-2 px-3 text-right font-semibold text-emerald-700">${formatCurrency(p.perDiemCost)}</td>
        <td class="py-2 px-3 text-right font-semibold text-slate-800">${formatCurrency(p.expenseCost)}</td>
        <td class="py-2 px-3 text-right font-extrabold text-blue-700 text-xs sm:text-sm">${formatCurrency(p.finalPayout)}</td>
      </tr>`).join('') + `<tr class="bg-slate-50 font-extrabold text-slate-900 border-t-2 border-slate-200"><td class="py-2 px-3">합계 (${peopleList.length}명)</td><td class="py-2 px-3 text-right">-</td><td class="py-2 px-3 text-right">${formatCurrency(totalLabor)}</td><td class="py-2 px-3 text-right text-rose-600">-${formatCurrency(totalTax)}</td><td class="py-2 px-3 text-right text-emerald-700">${formatCurrency(totalPerDiem)}</td><td class="py-2 px-3 text-right">${formatCurrency(totalExpense)}</td><td class="py-2 px-3 text-right text-blue-700 text-xs sm:text-sm">${formatCurrency(grandTotalPayout)}</td></tr>`;

  document.getElementById('settlement-logs-tbody').innerHTML = state.workLogs.length === 0
    ? `<tr><td colspan="11" class="py-5 text-center text-xs text-slate-400">스태프가 입력한 근무시간 및 경비 내역이 없습니다.</td></tr>`
    : state.workLogs.map(l => {
      const entry = getAssignedStaffEntry(ev, l.staffName, l.date);
      const role = entry ? normalizeRoleName(entry.role) : normalizeRoleName(l.role);
      const isTime = entry ? needsTimeInputForEntry(entry) : Boolean(l.isHourly);
      const canExp = role !== '일용직';
      const { netHours, isNextDay } = getWorkTimeBreakdown(l.startTime, l.endTime);
      const expTds = EXPENSE_FIELDS.map(k => canExp
        ? `<td class="py-2 px-3 text-right whitespace-nowrap">${formatCurrency(l[k])}</td>`
        : `<td class="py-2 px-3 text-right whitespace-nowrap text-slate-300" title="일용직 경비 제외">-</td>`).join('');
      return `
        <tr class="hover:bg-slate-50/80 transition">
          <td class="py-2 px-3 font-semibold text-slate-800 whitespace-nowrap">${escapeHtml(l.date)}</td>
          <td class="py-2 px-3 whitespace-nowrap"><span class="font-bold text-slate-900">${escapeHtml(l.staffName)}</span><span class="text-[11px] text-slate-500 ml-0.5">(${escapeHtml(role)})</span></td>
          <td class="py-2 px-3 text-[11px] whitespace-nowrap">${isTime && l.startTime && l.endTime ? `<span class="px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded font-semibold">${l.startTime}~${l.endTime}${isNextDay ? '(+1)' : ''} (${netHours.toFixed(1)}h)</span>` : `<span class="text-slate-400">-</span>`}</td>
          ${expTds}
          <td class="py-2 px-3 text-[11px] text-slate-500 max-w-[140px] truncate" title="${escapeHtml(l.memo)}">${escapeHtml(l.memo || '-')}</td>
          <td class="py-2 px-3 text-center whitespace-nowrap"><div class="inline-flex items-center gap-1"><button type="button" data-log-id="${escapeHtml(l.id)}" onclick="openAdminEditLogModal(this.dataset.logId)" class="px-2 py-0.5 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 rounded text-[11px] font-bold">수정</button><button type="button" data-log-id="${escapeHtml(l.id)}" onclick="deleteWorkLogByAdmin(this.dataset.logId)" class="px-2 py-0.5 bg-slate-100 hover:bg-red-50 text-slate-600 hover:text-red-600 rounded text-[11px] font-bold">삭제</button></div></td>
        </tr>`;
    }).join('');
}

function buildEventCsvSections(ev, logs) {
  const { peopleList, totalLabor, totalTax, totalPerDiem, totalExpense, grandTotalPayout, revenue } = computeSettlementSummary(ev, logs);
  const pl = computeProfitLossSummary(ev, logs);
  const allDates = getAllEventDates(ev);
  const rows = [];

  rows.push([`[1. 행사 기본정보 및 종합 손익] ${ev.eventName || ''}`].map(escapeCsvField).join(','));
  rows.push(['거래처', '행사명', '지역', '준비시작', '준비종료', '행사시작', '행사종료', '부케수량', '매출(VAT포함)', '부가세', '공급가액', '재료비', '인건비(전체)', '행사추진비', '공통경비', '총지출', '순이익', '순이익률(%)'].map(escapeCsvField).join(','));
  rows.push([ev.clientName || '', ev.eventName || '', ev.location || '', ev.prepStartDate || '', ev.prepEndDate || '', ev.eventStartDate || '', ev.eventEndDate || '', allDates.length >= 15 ? getTotalEventQuantity(ev) : '-', revenue, pl.vatAmount, pl.supplyRevenue, pl.materialsCost, pl.laborCost, pl.promotionCost, pl.commonCost, pl.totalCost, pl.netProfit, pl.supplyRevenue > 0 ? pl.profitRate.toFixed(1) : '-'].map(escapeCsvField).join(','));
  rows.push('');

  rows.push(['[2. 날짜별 할 일 및 근무 인력 배정]'].map(escapeCsvField).join(','));
  rows.push(['날짜', '구분', '수량', '할 일', '성명', '직군', '인건비 구분', '단가', '일비제외'].map(escapeCsvField).join(','));
  allDates.forEach(d => {
    const todoText = (ev.todosByDate?.[d.date] || []).map(t => t.text).join(' / ') || '-';
    const qtyVal = ev.quantitiesByDate?.[d.date] || '';
    const staffList = ev.staffByDate?.[d.date] || [];
    if (staffList.length === 0) rows.push([d.date, d.phase, qtyVal, todoText, '-', '-', '-', 0, '-'].map(escapeCsvField).join(','));
    else staffList.forEach(st => rows.push([d.date, d.phase, qtyVal, todoText, st.name || '', normalizeRoleName(st.role), st.payType || '', Number(st.rate) || 0, st.excludePerDiem ? '제외' : '적용'].map(escapeCsvField).join(',')));
  });
  rows.push('');

  rows.push(['[3. 개인별 인건비 및 경비 합산]'].map(escapeCsvField).join(','));
  rows.push(['성명', '직군', '일수', '인건비', '3.3%적용', '세금공제', '일비', '경비합계', '최종지급'].map(escapeCsvField).join(','));
  peopleList.forEach(p => rows.push([p.name, p.role, p.assignedDays, p.laborCost, p.isTaxApplied ? '적용' : '미적용', p.taxDeduction, p.perDiemCost, p.expenseCost, p.finalPayout].map(escapeCsvField).join(',')));
  rows.push(['합계', `${peopleList.length}명`, '', totalLabor, '', totalTax, totalPerDiem, totalExpense, grandTotalPayout].map(escapeCsvField).join(','));
  rows.push('');

  rows.push(['[4. 일자별 스태프 근무 및 경비 상세]'].map(escapeCsvField).join(','));
  rows.push(['날짜', '성명', '직군', '출근', '퇴근', '익일여부', '실근무(h)', '교통비', '택시', '식사', '간식', '숙박비', '기타', '메모'].map(escapeCsvField).join(','));
  logs.forEach(l => {
    const entry = getAssignedStaffEntry(ev, l.staffName, l.date);
    const role = entry ? normalizeRoleName(entry.role) : normalizeRoleName(l.role);
    const canExp = role !== '일용직';
    const { netHours, isNextDay } = getWorkTimeBreakdown(l.startTime, l.endTime);
    rows.push([l.date || '', l.staffName || '', role, l.startTime || '-', l.endTime || '-', isNextDay ? '+1' : '-', (l.startTime && l.endTime) ? netHours.toFixed(1) : '-', ...EXPENSE_FIELDS.map(k => canExp ? (Number(l[k]) || 0) : 0), l.memo || ''].map(escapeCsvField).join(','));
  });
  return rows;
}

export function exportAllEventDataToCSV() {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  downloadCsvRows(buildEventCsvSections(ev, state.workLogs), `${(ev.eventName || '행사데이터').replace(/[\\/:*?"<>|]/g, '_')}_전체정산데이터_${getLocalDateStr()}.csv`);
  showToast('현재 행사의 전체 데이터가 CSV 파일로 저장되었습니다.');
}

export async function exportSingleEventFromHubToCSV(eventId) {
  if (!requireAdminAuth()) return;
  const ev = state.events.find(e => e.id === eventId);
  if (!ev) return;
  try {
    let logs = [];
    if (isCloudConnected()) {
      const snap = await runtime.fsMod.getDocs(runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${ev.id}`));
      logs = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    } else {
      logs = [...(localWorkLogsByEvent.get(ev.id) || [])].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    }
    downloadCsvRows(buildEventCsvSections(ev, logs), `${(ev.eventName || '행사데이터').replace(/[\\/:*?"<>|]/g, '_')}_전체데이터_${getLocalDateStr()}.csv`);
    showToast(`[${ev.eventName}] 전체 데이터가 CSV로 저장되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('CSV 내보내기 중 오류가 발생했습니다.', 'error');
  }
}

export async function exportAllHubEventsToCSV() {
  if (!requireAdminAuth()) return;
  if (state.events.length === 0) { showToast('내보낼 행사 데이터가 없습니다.', 'warning'); return; }
  try {
    showToast('전체 행사 데이터를 병렬로 취합하고 있습니다...');
    const todayStr = getLocalDateStr();
    let logsByIdx = [];
    if (isCloudConnected()) {
      const snapshots = await Promise.all(
        state.events.map(ev => runtime.fsMod.getDocs(runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${ev.id}`)))
      );
      logsByIdx = snapshots.map(snap => snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))));
    } else {
      logsByIdx = state.events.map(ev => [...(localWorkLogsByEvent.get(ev.id) || [])].sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))));
    }
    const allRows = [['[Imyoo Studio 전체 행사 통합 데이터 내보내기]', `출력일자: ${todayStr}`, `총 행사수: ${state.events.length}건`].map(escapeCsvField).join(','), ''];
    state.events.forEach((ev, i) => {
      allRows.push([`=== 행사 ${i + 1}: ${ev.eventName || ''} (${ev.clientName || ''}) ===`].map(escapeCsvField).join(','));
      allRows.push(...buildEventCsvSections(ev, logsByIdx[i]), '', '');
    });
    downloadCsvRows(allRows, `ImyooStudio_전체행사통합데이터_${todayStr}.csv`);
    showToast(`전체 ${state.events.length}건의 행사 데이터가 CSV로 저장되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('전체 행사 CSV 내보내기 중 오류가 발생했습니다.', 'error');
  }
}

// =========================================================================
// 관리자용 스태프 근무/경비 직접 수정 및 삭제 모달
// =========================================================================
export function updateAdminEditNextDayBadge() {
  const s = getCombinedTimeFromSelects('admin-edit-start-hour', 'admin-edit-start-min');
  const e = getCombinedTimeFromSelects('admin-edit-end-hour', 'admin-edit-end-min');
  document.getElementById('admin-edit-nextday-badge')?.classList.toggle('hidden', !isNextDayCheckout(s, e));
  document.getElementById('admin-edit-sametime-badge')?.classList.toggle('hidden', !(s && e && s === e));
}

export function openAdminEditLogModal(logId) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  const log = state.workLogs.find(l => l.id === logId);
  if (!ev || !log) return;
  const entry = getAssignedStaffEntry(ev, log.staffName, log.date);
  const role = entry ? normalizeRoleName(entry.role) : normalizeRoleName(log.role);
  const isTime = entry ? needsTimeInputForEntry(entry) : Boolean(log.isHourly);

  document.getElementById('admin-edit-log-id').value = log.id;
  document.getElementById('admin-edit-log-subtitle').textContent = `${log.date} · ${log.staffName} (${role})`;
  document.getElementById('admin-edit-time-section').classList.toggle('hidden', !isTime);
  setCombinedTimeToSelects('admin-edit-start-hour', 'admin-edit-start-min', isTime ? (log.startTime || '') : '');
  setCombinedTimeToSelects('admin-edit-end-hour', 'admin-edit-end-min', isTime ? (log.endTime || '') : '');
  if (isTime) updateAdminEditNextDayBadge();

  const canExp = role !== '일용직';
  document.getElementById('admin-edit-expense-disabled-note')?.classList.toggle('hidden', canExp);
  EXPENSE_FIELDS.forEach(k => {
    const el = document.getElementById(`admin-edit-${k}`);
    if (el) el.disabled = !canExp;
  });
  fillExpenseFields('admin-edit', canExp ? log : null);
  document.getElementById('admin-edit-memo').value = log.memo || '';
  setElementVisible('admin-edit-log-modal', true, ['flex']);
}

export function closeAdminEditLogModal() {
  setElementVisible('admin-edit-log-modal', false, ['flex']);
}

export async function saveAdminEditedWorkLog(e) {
  e.preventDefault();
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  const logId = document.getElementById('admin-edit-log-id').value;
  const log = state.workLogs.find(l => l.id === logId);
  if (!ev || !log) return;
  const entry = getAssignedStaffEntry(ev, log.staffName, log.date);
  const role = entry ? normalizeRoleName(entry.role) : normalizeRoleName(log.role);
  const isTime = entry ? needsTimeInputForEntry(entry) : Boolean(log.isHourly);
  const canExp = role !== '일용직';
  if (isTime && (isPartialTimeSelected('admin-edit-start-hour', 'admin-edit-start-min') || isPartialTimeSelected('admin-edit-end-hour', 'admin-edit-end-min'))) {
    showToast('출근·퇴근 시와 분을 모두 선택해 주세요.', 'warning');
    return;
  }

  const startTime = isTime ? getCombinedTimeFromSelects('admin-edit-start-hour', 'admin-edit-start-min') : '';
  const endTime = isTime ? getCombinedTimeFromSelects('admin-edit-end-hour', 'admin-edit-end-min') : '';
  const updatedFields = {
    startTime,
    endTime,
    ...readExpenseFields('admin-edit', canExp),
    memo: document.getElementById('admin-edit-memo').value.trim(),
    updatedAt: Date.now()
  };
  try {
    if (isCloudConnected()) {
      await runLocalCloudWrite(() =>
        runtime.fsMod.updateDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${ev.id}`, logId), updatedFields)
      );
      notifyCloudDataUpdated();
    } else {
      Object.assign(log, updatedFields);
      notifyLocalDataChanged(ev.id);
      renderSettlementTab();
    }
    closeAdminEditLogModal();
    const isSameTime = Boolean(isTime && startTime && endTime && startTime === endTime);
    showToast(
      isSameTime
        ? `${log.staffName}님의 ${log.date} 출근·퇴근 시각이 동일해 0.0h로 저장되었습니다. 입력 시각을 확인해 주세요.`
        : `${log.staffName}님의 ${log.date} 내역이 수정되었습니다.`,
      isSameTime ? 'warning' : 'success'
    );
  } catch (err) {
    console.warn(err);
    showToast('내역 수정 중 오류가 발생했습니다.', 'error');
  }
}

export async function deleteWorkLogByAdmin(logId) {
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  try {
    if (isCloudConnected()) {
      await runLocalCloudWrite(() =>
        runtime.fsMod.deleteDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${ev.id}`, logId))
      );
      notifyCloudDataUpdated();
    } else {
      const list = (localWorkLogsByEvent.get(ev.id) || []).filter(l => l.id !== logId);
      localWorkLogsByEvent.set(ev.id, list);
      state.workLogs = list;
      notifyLocalDataChanged(ev.id);
      renderSettlementTab();
    }
    showToast('선택한 내역이 삭제되었습니다.');
  } catch (err) {
    console.warn(err);
    showToast('삭제 중 오류가 발생했습니다.', 'error');
  }
}