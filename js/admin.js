// =========================================================================
// Imyoo Studio - js/admin.js (3단계 분리 모듈: 관리자 대시보드 & 손익)
// =========================================================================
import { RATE_OPTIONS, EXPENSE_FIELDS } from './config.js';
import { state } from './state.js';
import {
  escapeHtml, formatCurrency, parseFormattedNumber, showToast, setElementVisible,
  requireAdminAuth, getAllEventDates, getCurrentEvent, getAssignedStaffEntry,
  isNonSeoulLocation, getTotalEventQuantity, calculateEventRevenue, hasPerDiemForEntry,
  needsTimeInputForEntry, getWorkTimeBreakdown, calculateEntryLaborPay,
  sumWorkLogExpenses, normalizeRoleName, getRoleOrder
} from './utils.js';
import { patchEventFields, ensureOrdersSubscribed, ensureExpensesSubscribed } from './firebase.js';
import { renderOrdersTab } from './orders.js';
import { renderExpensesTab, parseExpensesObject, sumExpenseCategory } from './expenses.js';

let adminCallbacks = {};
export function registerAdminCallbacks(cbs) { adminCallbacks = cbs || {}; }

export function switchAdminTab(tabName) {
  if (!requireAdminAuth()) return;
  if (tabName === 'profitloss' || tabName === 'info') state.returnToProfitLoss = false;
  state.adminTab = tabName;
  renderAdminView();
}

export function openDetailFromProfitLoss(tabName, expenseCatKey = null) {
  if (!requireAdminAuth()) return;
  state.returnToProfitLoss = true;
  if (tabName === 'expenses' && expenseCatKey) state.expensesActiveCategory = expenseCatKey;
  state.adminTab = tabName;
  renderAdminView();
}

export function returnToProfitLossFromDetail() {
  if (!requireAdminAuth()) return;
  state.returnToProfitLoss = false;
  state.adminTab = 'profitloss';
  renderAdminView();
}

export function computeSettlementSummary(ev, logs) {
  const allDates = getAllEventDates(ev);
  const personMap = new Map();
  const logMap = new Map();
  (logs || []).forEach(l => logMap.set(`${l.staffName}__${l.date}`, l));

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

  (logs || []).forEach(l => {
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

export function computeProfitLossSummary(ev, logs) {
  const grossRevenue = calculateEventRevenue(ev);
  const vatAmount = Math.round(grossRevenue / 11);
  const supplyRevenue = grossRevenue - vatAmount;
  const settlement = computeSettlementSummary(ev, logs);
  const laborCost = settlement.totalLabor + settlement.totalPerDiem + settlement.totalExpense;

  let materialsCost = 0, promotionCost = 0, commonCost = 0;
  if (ev.expensesSummary) {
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
  return { grossRevenue, vatAmount, supplyRevenue, materialsCost, laborCost, laborBreakdown: { labor: settlement.totalLabor, perDiem: settlement.totalPerDiem, staffExpense: settlement.totalExpense }, promotionCost, commonCost, totalCost, netProfit, profitRate };
}

export function renderAdminView() {
  const ev = getCurrentEvent();
  if (!ev) { adminCallbacks.backToEventHub?.(); return; }

  document.getElementById('admin-badge-client').textContent = ev.clientName || '거래처 미지정';
  document.getElementById('admin-badge-location').textContent = `장소: ${ev.location || '미정'}`;
  document.getElementById('admin-header-title').textContent = ev.eventName;
  document.getElementById('admin-header-dates').textContent = `준비기간: ${ev.prepStartDate} ~ ${ev.prepEndDate} | 행사일자: ${ev.eventStartDate} ~ ${ev.eventEndDate}`;

  const isScheduleSection = state.adminTab === 'schedule' || state.adminTab === 'settlement';
  setElementVisible('admin-nav-bar', state.adminTab !== 'info', ['flex']);
  setElementVisible('admin-back-to-info-btn', state.adminTab !== 'info', ['flex']);
  setElementVisible('admin-back-to-pl-btn', Boolean(state.returnToProfitLoss && state.adminTab !== 'profitloss' && state.adminTab !== 'info'), ['flex']);
  setElementVisible('admin-schedule-subtabs', isScheduleSection, ['grid']);

  ['info', 'schedule', 'settlement', 'orders', 'expenses', 'profitloss'].forEach(t => {
    document.getElementById(`admin-tab-${t}`)?.classList.toggle('hidden', t !== state.adminTab);
  });

  if (state.adminTab === 'info') renderAdminInfoTab();
  else if (state.adminTab === 'profitloss') renderProfitLossSection();
  else if (state.adminTab === 'schedule') renderScheduleTab();
  else if (state.adminTab === 'settlement') renderSettlementTab();
  else if (state.adminTab === 'orders') { adminCallbacks.mountOrders?.('admin-orders-mount'); ensureOrdersSubscribed(ev.id); renderOrdersTab(); }
  else if (state.adminTab === 'expenses') { adminCallbacks.mountExpenses?.('admin-expenses-mount'); ensureExpensesSubscribed(ev.id); renderExpensesTab(); }
}

function renderAdminInfoTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const isLong = getAllEventDates(ev).length >= 15;
  document.getElementById('info-clientName').value = ev.clientName || '';
  document.getElementById('info-eventName').value = ev.eventName || '';
  document.getElementById('info-location').value = ev.location || '';
  document.getElementById('info-prepStartDate').value = ev.prepStartDate || '';
  document.getElementById('info-prepEndDate').value = ev.prepEndDate || '';
  document.getElementById('info-eventStartDate').value = ev.eventStartDate || '';
  document.getElementById('info-eventEndDate').value = ev.eventEndDate || '';
  document.getElementById('info-depositDate').value = ev.depositDate || '';
  document.getElementById('info-accountHolder').value = ev.accountHolder || '';
  const revInput = document.getElementById('info-revenue');
  if (revInput) { revInput.value = Number(calculateEventRevenue(ev)).toLocaleString('ko-KR'); revInput.disabled = isLong; }
  document.getElementById('info-revenue-auto-hint')?.classList.toggle('hidden', !isLong);
  const submitBtn = document.getElementById('event-info-submit-btn');
  if (submitBtn) submitBtn.disabled = false;
}

export function renderProfitLossSection() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const pl = computeProfitLossSummary(ev, state.workLogs);
  const pct = (v) => pl.supplyRevenue > 0 ? `${((v / pl.supplyRevenue) * 100).toFixed(1)}%` : '-';
  const pos = pl.netProfit >= 0;

  document.getElementById('pl-kpi-grid').innerHTML = `
    <div class="bg-slate-50 border rounded-xl p-3"><div class="text-[11px] text-slate-500">공급가액</div><div class="text-lg font-extrabold">${formatCurrency(pl.supplyRevenue)}</div></div>
    <div class="bg-rose-50 border border-rose-200 rounded-xl p-3"><div class="text-[11px] text-rose-700">총 지출</div><div class="text-lg font-extrabold text-rose-800">${formatCurrency(pl.totalCost)}</div></div>
    <div class="${pos ? 'bg-blue-600' : 'bg-red-600'} text-white rounded-xl p-3"><div class="text-[11px] opacity-80">순이익</div><div class="text-lg font-extrabold">${formatCurrency(pl.netProfit)}</div></div>
    <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3"><div class="text-[11px] text-emerald-700">순이익률</div><div class="text-lg font-extrabold text-emerald-900">${pl.profitRate.toFixed(1)}%</div></div>`;

  document.getElementById('pl-detail-tbody').innerHTML = `
    <tr onclick="openDetailFromProfitLoss('info')" class="cursor-pointer hover:bg-blue-50/60"><td class="py-2 px-3 font-bold">매출액 (VAT 포함) <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-slate-400 ml-1"></i></td><td class="py-2 px-3 text-slate-500">기본정보 이동</td><td class="py-2 px-3 text-right font-bold">${formatCurrency(pl.grossRevenue)}</td><td class="py-2 px-3 text-right">-</td></tr>
    <tr onclick="openDetailFromProfitLoss('info')" class="cursor-pointer hover:bg-blue-50/60"><td class="py-2 px-3">부가세 (VAT)</td><td class="py-2 px-3 text-slate-500">매출액 ÷ 11</td><td class="py-2 px-3 text-right">-${formatCurrency(pl.vatAmount)}</td><td class="py-2 px-3 text-right">-</td></tr>
    <tr onclick="openDetailFromProfitLoss('info')" class="cursor-pointer bg-blue-50/60 font-extrabold"><td class="py-2 px-3 text-blue-900">공급가액 (순매출)</td><td class="py-2 px-3 text-blue-700">매출액 − 부가세</td><td class="py-2 px-3 text-right text-blue-900">${formatCurrency(pl.supplyRevenue)}</td><td class="py-2 px-3 text-right">100.0%</td></tr>
    <tr onclick="openDetailFromProfitLoss('expenses', 'materials')" class="cursor-pointer hover:bg-amber-50/60"><td class="py-2 px-3 font-semibold text-amber-800">재료비 <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-amber-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">지출내역 &gt; 재료비</td><td class="py-2 px-3 text-right font-bold">${formatCurrency(pl.materialsCost)}</td><td class="py-2 px-3 text-right">${pct(pl.materialsCost)}</td></tr>
    <tr onclick="openDetailFromProfitLoss('settlement')" class="cursor-pointer hover:bg-blue-50/60"><td class="py-2 px-3 font-semibold text-blue-800">인건비 (전체) <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-blue-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">정산·결재 이동</td><td class="py-2 px-3 text-right font-bold">${formatCurrency(pl.laborCost)}</td><td class="py-2 px-3 text-right">${pct(pl.laborCost)}</td></tr>
    <tr onclick="openDetailFromProfitLoss('expenses', 'promotion')" class="cursor-pointer hover:bg-indigo-50/60"><td class="py-2 px-3 font-semibold text-indigo-800">행사추진비 <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-indigo-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">지출내역 &gt; 행사추진비</td><td class="py-2 px-3 text-right font-bold">${formatCurrency(pl.promotionCost)}</td><td class="py-2 px-3 text-right">${pct(pl.promotionCost)}</td></tr>
    <tr onclick="openDetailFromProfitLoss('expenses', 'common')" class="cursor-pointer hover:bg-teal-50/60"><td class="py-2 px-3 font-semibold text-teal-800">공통경비 (살림살이) <i class="fa-solid fa-arrow-up-right-from-square text-[10px] text-teal-500 ml-1"></i></td><td class="py-2 px-3 text-slate-500">지출내역 &gt; 공통경비</td><td class="py-2 px-3 text-right font-bold">${formatCurrency(pl.commonCost)}</td><td class="py-2 px-3 text-right">${pct(pl.commonCost)}</td></tr>`;
}

function renderScheduleTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  document.getElementById('schedule-location-label').textContent = ev.location || '미정';
  document.getElementById('schedule-perdiem-status').textContent = isNonSeoulLocation(ev.location) ? '일비 30,000원 적용' : '일비 없음';
  const days = getAllEventDates(ev);
  document.getElementById('schedule-days-container').innerHTML = days.map(d => {
    const todos = ev.todosByDate?.[d.date] || [];
    const staffList = ev.staffByDate?.[d.date] || [];
    return `<div class="bg-white border rounded-xl p-3.5 space-y-2"><div class="font-bold text-xs">${d.label} (${d.phase}) · 할 일 ${todos.length}건 · 인력 ${staffList.length}명</div><ul class="space-y-1">${todos.map(t => `<li class="text-xs bg-slate-50 px-2.5 py-1 rounded">${escapeHtml(t.text)}</li>`).join('')}</ul></div>`;
  }).join('');
}

export function renderSettlementTab() {
  const ev = getCurrentEvent();
  if (!ev) return;
  const s = computeSettlementSummary(ev, state.workLogs);
  document.getElementById('settlement-kpi-cards').innerHTML = `
    <div class="bg-white border rounded-xl p-3"><div class="text-[11px] text-slate-500">매출액</div><div class="text-base font-extrabold">${formatCurrency(s.revenue)}</div></div>
    <div class="bg-white border rounded-xl p-3"><div class="text-[11px] text-slate-500">총 인건비</div><div class="text-base font-extrabold">${formatCurrency(s.totalLabor)}</div></div>
    <div class="bg-white border rounded-xl p-3"><div class="text-[11px] text-slate-500">일비+경비</div><div class="text-base font-extrabold">${formatCurrency(s.totalPerDiem + s.totalExpense)}</div></div>
    <div class="bg-blue-600 text-white rounded-xl p-3"><div class="text-[11px] opacity-80">실지급 총액</div><div class="text-base font-extrabold">${formatCurrency(s.grandTotalPayout)}</div></div>`;
  document.getElementById('settlement-person-tbody').innerHTML = s.peopleList.map(p => `<tr><td class="py-2 px-3 font-bold">${escapeHtml(p.name)} (${escapeHtml(p.role)})</td><td class="py-2 px-3 text-right">${p.assignedDays}일</td><td class="py-2 px-3 text-right">${formatCurrency(p.laborCost)}</td><td class="py-2 px-3 text-right text-rose-600">-${formatCurrency(p.taxDeduction)}</td><td class="py-2 px-3 text-right">${formatCurrency(p.perDiemCost)}</td><td class="py-2 px-3 text-right">${formatCurrency(p.expenseCost)}</td><td class="py-2 px-3 text-right font-extrabold text-blue-700">${formatCurrency(p.finalPayout)}</td></tr>`).join('');
  document.getElementById('settlement-logs-tbody').innerHTML = state.workLogs.length === 0
    ? `<tr><td colspan="11" class="py-5 text-center text-xs text-slate-400">등록된 근무 로그가 없습니다.</td></tr>`
    : state.workLogs.map(l => `<tr><td class="py-2 px-3">${escapeHtml(l.date)}</td><td class="py-2 px-3">${escapeHtml(l.staffName)}</td><td class="py-2 px-3">${escapeHtml(l.startTime || '-')}~${escapeHtml(l.endTime || '-')}</td>${EXPENSE_FIELDS.map(k => `<td class="py-2 px-3 text-right">${formatCurrency(l[k])}</td>`).join('')}<td class="py-2 px-3">${escapeHtml(l.memo || '-')}</td><td class="py-2 px-3 text-center">-</td></tr>`).join('');
}

export async function saveEventInfo(e) {
  e.preventDefault();
  if (!requireAdminAuth()) return;
  const ev = getCurrentEvent();
  if (!ev) return;
  const isLong = getAllEventDates(ev).length >= 15;
  await patchEventFields(ev, {
    clientName: document.getElementById('info-clientName').value.trim(),
    eventName: document.getElementById('info-eventName').value.trim(),
    location: document.getElementById('info-location').value.trim(),
    prepStartDate: document.getElementById('info-prepStartDate').value,
    prepEndDate: document.getElementById('info-prepEndDate').value,
    eventStartDate: document.getElementById('info-eventStartDate').value,
    eventEndDate: document.getElementById('info-eventEndDate').value,
    depositDate: document.getElementById('info-depositDate').value,
    accountHolder: document.getElementById('info-accountHolder').value.trim(),
    revenue: isLong ? getTotalEventQuantity(ev) * 50000 : parseFormattedNumber(document.getElementById('info-revenue').value)
  });
  showToast('행사 기본정보가 저장되었습니다.');
}