// =========================================================================
// Imyoo Studio - js/staff.js (원본 100% 복원 + 디렉터 할 일 추가·수정·삭제)
// =========================================================================
import { appId } from './config.js';
import { state, runtime, localWorkLogsByEvent } from './state.js';
import {
  escapeHtml, formatCurrency, parseFormattedNumber, showToast, setElementVisible,
  requireAdminAuth, resetPasswordField, isQuantityChanged,
  getAllEventDates, getCurrentEvent, getAssignedStaffEntry, isStaffDirectorInEvent,
  hasPerDiemForEntry, needsTimeInputForEntry, calculateEntryLaborPay,
  calculateFloristPay, getWorkTimeBreakdown, isNextDayCheckout,
  getCombinedTimeFromSelects, isPartialTimeSelected, setCombinedTimeToSelects,
  sumWorkLogExpenses, readExpenseFields, fillExpenseFields,
  normalizeRoleName, parkSharedModules, mountOrdersModule, mountExpensesModule,
  isViewingOrdersTab, isViewingExpensesTab
} from './utils.js';
import {
  isCloudConnected, runLocalCloudWrite, patchEventFields,
  ensureOrdersSubscribed, ensureExpensesSubscribed
} from './firebase.js';
import { renderOrdersTab } from './orders.js';
import { renderExpensesTab } from './expenses.js';
import { persistDateQuantity, renderMonthlyCalendarHtml } from './admin.js';
import { notifyCloudDataUpdated, notifyLocalDataChanged } from './sync.js';

let staffCallbacks = {};
export function registerStaffCallbacks(cbs) {
  staffCallbacks = cbs || {};
}

export function switchStaffDirectorTab(tabName) {
  if (tabName === state.staffDirectorTab) return;
  const scope = state.staffDirectorTab === 'orders' ? 'orders' : state.staffDirectorTab === 'expenses' ? 'expenses' : null;
  const navigate = () => {
    state.staffDirectorTab = tabName;
    renderStaffView();
  };
  if (scope && staffCallbacks.guardUnsavedDraftChanges) {
    staffCallbacks.guardUnsavedDraftChanges(navigate, null, scope);
  } else {
    navigate();
  }
}

export function setStaffViewMode(mode) {
  state.staffViewMode = mode;
  renderStaffView();
}

// =========================================================================
// 디렉터 전용 할 일(To-Do) 추가 · 수정 · 삭제
// =========================================================================
export async function addTodoByDirector(dateStr) {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터만 할 일을 추가할 수 있습니다.', 'error');
    return;
  }
  const input = document.getElementById(`dir-todo-input-${dateStr}`);
  const text = input?.value.trim() || '';
  if (!text) return;
  const todosByDate = { ...(ev.todosByDate || {}) };
  todosByDate[dateStr] = [...(todosByDate[dateStr] || []), { id: 'td_' + Date.now(), text }];
  try {
    await patchEventFields(ev, { todosByDate });
    if (input) input.value = '';
    showToast('할 일이 추가되었습니다.');
  } catch (err) {
    console.warn(err);
    showToast('할 일 추가 중 오류가 발생했습니다.', 'error');
  }
}

export function startEditTodoByDirector(dateStr, todoId) {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터만 할 일을 수정할 수 있습니다.', 'error');
    return;
  }
  state.editingDirectorTodoDate = dateStr;
  state.editingDirectorTodoId = todoId;
  renderStaffView();
  setTimeout(() => document.getElementById(`dir-todo-edit-input-${dateStr}-${todoId}`)?.focus(), 30);
}

export function cancelEditTodoByDirector() {
  state.editingDirectorTodoDate = null;
  state.editingDirectorTodoId = null;
  renderStaffView();
}

export async function saveEditTodoByDirector(dateStr, todoId) {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터만 할 일을 수정할 수 있습니다.', 'error');
    return;
  }
  const text = document.getElementById(`dir-todo-edit-input-${dateStr}-${todoId}`)?.value.trim() || '';
  if (!text) return;
  const todosByDate = { ...(ev.todosByDate || {}) };
  todosByDate[dateStr] = (todosByDate[dateStr] || []).map(t => t.id === todoId ? { ...t, text } : t);
  state.editingDirectorTodoDate = null;
  state.editingDirectorTodoId = null;
  try {
    await patchEventFields(ev, { todosByDate });
    showToast('할 일이 수정되었습니다.');
  } catch (err) {
    console.warn(err);
    showToast('할 일 수정 중 오류가 발생했습니다.', 'error');
  }
}

export async function deleteTodoByDirector(dateStr, todoId) {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터만 할 일을 삭제할 수 있습니다.', 'error');
    return;
  }
  const todosByDate = { ...(ev.todosByDate || {}) };
  todosByDate[dateStr] = (todosByDate[dateStr] || []).filter(t => t.id !== todoId);
  try {
    await patchEventFields(ev, { todosByDate });
    showToast('할 일이 삭제되었습니다.');
  } catch (err) {
    console.warn(err);
    showToast('할 일 삭제 중 오류가 발생했습니다.', 'error');
  }
}

// =========================================================================
// 스태프 일자별 할 일 & 달력 카드 렌더링
// =========================================================================
function renderStaffScheduleCardsSection(ev, staffName, targetDate, allDates, assignedDates, isLong, isDirectorUser) {
  const scheduleCardsEl = document.getElementById('staff-schedule-cards');
  if (!scheduleCardsEl) return;
  const useStaffCal = isLong && (state.staffViewMode === 'calendar' || state.staffViewMode === 'auto');
  const totalQty = allDates.reduce((s, d) => s + (Number(ev.quantitiesByDate?.[d.date]) || 0), 0);

  const renderTodoCard = (d) => {
    const todos = ev.todosByDate?.[d.date] || [];
    const entry = getAssignedStaffEntry(ev, staffName, d.date);
    const qtyVal = ev.quantitiesByDate?.[d.date] || '';
    const canEditTodo = Boolean(entry && isDirectorUser);

    const todosHtml = todos.length === 0
      ? `<p class="text-[11px] text-slate-400 py-0.5">등록된 할 일이 없습니다.</p>`
      : `<ul class="space-y-1 mt-1">${todos.map((t, i) => {
          const isEditing = canEditTodo && state.editingDirectorTodoDate === d.date && state.editingDirectorTodoId === t.id;
          if (isEditing) {
            return `<li onclick="event.stopPropagation()" class="flex items-center gap-1 bg-emerald-50 border border-emerald-300 rounded-lg px-2 py-1.5 text-xs">
              <input type="text" id="dir-todo-edit-input-${d.date}-${t.id}" value="${escapeHtml(t.text)}" onkeydown="if(event.key==='Enter'){event.preventDefault();saveEditTodoByDirector('${d.date}','${t.id}');}" class="flex-1 min-w-0 px-2 py-1 bg-white border border-emerald-300 rounded text-xs outline-none focus:ring-1 focus:ring-emerald-500" />
              <button type="button" onclick="saveEditTodoByDirector('${d.date}','${t.id}')" class="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-bold shrink-0">저장</button>
              <button type="button" onclick="cancelEditTodoByDirector()" class="px-2 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded text-[11px] font-bold shrink-0">취소</button>
            </li>`;
          }
          return `<li class="flex items-center justify-between gap-1.5 bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5 text-xs text-slate-800">
            <div class="flex items-start gap-1.5 min-w-0">
              <span class="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-extrabold shrink-0 mt-0.5">${i + 1}</span>
              <span class="font-medium break-keep">${escapeHtml(t.text)}</span>
            </div>
            ${canEditTodo ? `<div onclick="event.stopPropagation()" class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="startEditTodoByDirector('${d.date}','${t.id}')" class="px-1.5 py-0.5 text-emerald-700 hover:bg-emerald-100 rounded text-[11px]" title="할 일 수정"><i class="fa-solid fa-pen"></i></button>
              <button type="button" onclick="deleteTodoByDirector('${d.date}','${t.id}')" class="px-1.5 py-0.5 text-slate-400 hover:text-red-500 rounded text-[11px]" title="할 일 삭제"><i class="fa-solid fa-xmark"></i></button>
            </div>` : ''}
          </li>`;
        }).join('')}</ul>`;

    if (!entry) {
      return `<div class="rounded-xl p-2.5 bg-slate-50/70 border border-slate-200/80 opacity-65 select-none space-y-1.5"><div class="flex items-center justify-between gap-1.5 flex-wrap"><span class="text-xs font-bold text-slate-600">${d.label}</span><span class="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-slate-200/80 text-slate-500">${d.phase} · 미배정</span></div>${todosHtml}</div>`;
    }
    const rVal = Number(entry.rate) || 0;
    const payLabel = entry.payType === '시급' ? `시급 ${rVal.toLocaleString()}원` : `${entry.payType} ${rVal.toLocaleString()}원`;
    const directorAddTodoHtml = (canEditTodo && targetDate === d.date)
      ? `<div onclick="event.stopPropagation()" class="flex gap-1.5 pt-1.5 border-t border-slate-100">
          <input type="text" id="dir-todo-input-${d.date}" onkeydown="if(event.key==='Enter'){event.preventDefault();addTodoByDirector('${d.date}');}" placeholder="디렉터 할 일 추가..." class="flex-1 min-w-0 px-2.5 py-1.5 bg-slate-50 border border-emerald-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-emerald-500" />
          <button type="button" onclick="addTodoByDirector('${d.date}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shrink-0">추가</button>
        </div>`
      : '';

    return `
      <div onclick="selectStaffWorkDate('${d.date}')" class="cursor-pointer rounded-xl p-2.5 border transition space-y-1.5 ${targetDate === d.date ? 'bg-emerald-50/60 border-emerald-600 ring-1 ring-emerald-600' : 'bg-white hover:bg-emerald-50/40 border-emerald-200'}">
        <div class="flex items-center justify-between gap-1.5 flex-wrap">
          <span class="text-xs font-extrabold text-slate-900"><span class="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1"></span>${d.label}</span>
          <div class="flex items-center gap-1 flex-wrap">
            ${canEditTodo ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-700">디렉터 편집</span>` : ''}
            ${isLong && qtyVal !== '' ? `<span class="px-1.5 py-0.5 rounded text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">${Number(qtyVal).toLocaleString()}</span>` : ''}
            <span class="px-1.5 py-0.5 rounded text-[11px] font-bold bg-blue-50 text-blue-700">${escapeHtml(payLabel)}</span>
            <span class="px-1.5 py-0.5 rounded text-[11px] font-bold bg-emerald-100 text-emerald-700">${d.phase}</span>
          </div>
        </div>
        ${todosHtml}
        ${directorAddTodoHtml}
      </div>`;
  };

  if (!useStaffCal) {
    const banner = isLong ? `<div class="bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-1.5 text-xs"><span class="font-bold text-emerald-900">부케 배달 목록 · 총 수량 ${totalQty.toLocaleString()}</span><button type="button" onclick="setStaffViewMode('calendar')" class="px-2.5 py-1 bg-emerald-600 text-white font-bold rounded">달력 보기</button></div>` : '';
    scheduleCardsEl.innerHTML = banner + allDates.map(d => renderTodoCard(d)).join('');
  } else {
    const selectedDayObj = allDates.find(d => d.date === targetDate) || assignedDates[0] || allDates[0];
    scheduleCardsEl.innerHTML = `
      <div class="bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-1.5 text-xs">
        <span class="font-bold text-emerald-900"><i class="fa-solid fa-calendar-days mr-1"></i>부케 배달 달력 · 총 수량 ${totalQty.toLocaleString()}</span>
        <button type="button" onclick="setStaffViewMode('list')" class="px-2 py-0.5 bg-white text-emerald-700 border border-emerald-200 font-bold rounded">목록 보기</button>
      </div>
      ${renderMonthlyCalendarHtml({ ev, days: allDates, selectedDate: targetDate, modeType: 'staff', staffName, isDirector: isDirectorUser })}
      ${selectedDayObj ? `<div>${renderTodoCard(selectedDayObj)}</div>` : ''}`;
  }
}

// =========================================================================
// 스태프 모드 메인 렌더링 (원본 100%)
// =========================================================================
export function renderStaffView() {
  const ev = getCurrentEvent();
  if (!ev) { staffCallbacks.backToEventHub?.(); return; }

  document.getElementById('staff-event-title').textContent = ev.eventName;
  document.getElementById('staff-event-location').textContent = `장소: ${ev.location}`;
  document.getElementById('staff-event-dates').textContent = `준비기간: ${ev.prepStartDate} ~ ${ev.prepEndDate}  |  행사일자: ${ev.eventStartDate} ~ ${ev.eventEndDate}`;

  const staffNamesSet = new Set();
  Object.values(ev.staffByDate || {}).forEach(list => (list || []).forEach(st => { if (st.name) staffNamesSet.add(st.name); }));
  const allNames = Array.from(staffNamesSet);
  const userSelect = document.getElementById('staff-user-select');
  userSelect.innerHTML = `<option value="">-- 본인 성명 선택 --</option>` +
    allNames.map(n => `<option value="${escapeHtml(n)}" ${state.authenticatedStaffName === n ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');

  const guideEl = document.getElementById('staff-unselected-guide');
  const workspaceEl = document.getElementById('staff-workspace-content');
  const changePwBtn = document.getElementById('staff-change-pw-btn');
  const dirSubtabs = document.getElementById('staff-director-subtabs');
  const staffOrdersPanel = document.getElementById('staff-orders-panel');
  const staffExpensesPanel = document.getElementById('staff-expenses-panel');

  if (!state.authenticatedStaffName || !allNames.includes(state.authenticatedStaffName)) {
    state.authenticatedStaffName = '';
    state.staffSelectedDate = '';
    userSelect.value = '';
    guideEl.classList.remove('hidden');
    setElementVisible(workspaceEl, false, ['grid']);
    setElementVisible(changePwBtn, false, ['flex']);
    setElementVisible(dirSubtabs, false, ['flex']);
    staffOrdersPanel.classList.add('hidden');
    staffExpensesPanel.classList.add('hidden');
    parkSharedModules();
    return;
  }

  const staffName = state.authenticatedStaffName;
  const isDirectorUser = isStaffDirectorInEvent(ev, staffName);
  guideEl.classList.add('hidden');
  setElementVisible(changePwBtn, true, ['flex']);
  setElementVisible(dirSubtabs, isDirectorUser, ['flex']);

  if (!isDirectorUser) state.staffDirectorTab = 'work';
  ['work', 'orders', 'expenses'].forEach(t => {
    const b = document.getElementById(`staff-tab-btn-${t}`);
    if (b) b.className = t === state.staffDirectorTab
      ? 'px-2 sm:px-5 py-2.5 sm:py-3 min-h-[52px] rounded-xl text-sm sm:text-base font-extrabold bg-emerald-600 text-white shadow-md transition flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 whitespace-nowrap'
      : 'px-2 sm:px-5 py-2.5 sm:py-3 min-h-[52px] rounded-xl text-sm sm:text-base font-bold bg-white/80 hover:bg-white text-slate-700 hover:text-emerald-700 transition flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 whitespace-nowrap';
  });

  if (state.staffDirectorTab === 'orders') {
    setElementVisible(workspaceEl, false, ['grid']);
    staffExpensesPanel.classList.add('hidden');
    staffOrdersPanel.classList.remove('hidden');
    mountOrdersModule('staff-orders-mount');
    ensureOrdersSubscribed(ev.id);
    renderOrdersTab();
    return;
  }
  if (state.staffDirectorTab === 'expenses') {
    setElementVisible(workspaceEl, false, ['grid']);
    staffOrdersPanel.classList.add('hidden');
    staffExpensesPanel.classList.remove('hidden');
    mountExpensesModule('staff-expenses-mount');
    ensureExpensesSubscribed(ev.id);
    renderExpensesTab();
    return;
  }

  staffOrdersPanel.classList.add('hidden');
  staffExpensesPanel.classList.add('hidden');
  setElementVisible(workspaceEl, true, ['grid']);
  document.getElementById('staff-current-user-label').textContent = staffName;

  const allDates = getAllEventDates(ev);
  const isLong = allDates.length >= 15;
  const assignedDates = allDates.filter(d => Boolean(getAssignedStaffEntry(ev, staffName, d.date)));
  const dateSelect = document.getElementById('staff-work-date');
  const prevDate = state.staffSelectedDate || dateSelect.value;

  dateSelect.innerHTML = assignedDates.length === 0
    ? `<option value="">배정된 근무 일정이 없습니다</option>`
    : assignedDates.map(d => {
        if (isLong) return `<option value="${d.date}">${d.label}</option>`;
        const entry = getAssignedStaffEntry(ev, staffName, d.date);
        const rVal = Number(entry.rate) || 0;
        return `<option value="${d.date}">${d.label} (${d.phase}) · ${entry.payType === '시급' ? `시급 ${rVal.toLocaleString()}원` : `${entry.payType} ${rVal.toLocaleString()}원`}</option>`;
      }).join('');

  const targetDate = assignedDates.some(d => d.date === prevDate) ? prevDate : (assignedDates[0]?.date || '');
  state.staffSelectedDate = targetDate;

  renderStaffScheduleCardsSection(ev, staffName, targetDate, allDates, assignedDates, isLong, isDirectorUser);

  if (targetDate) {
    dateSelect.value = targetDate;
    loadExistingLogForDate(targetDate);
  } else {
    dateSelect.value = '';
    setElementVisible('staff-selected-date-pay-badge', false, ['flex']);
    ['staff-director-manage-panel', 'staff-hourly-time-section', 'staff-expense-section'].forEach(id => document.getElementById(id)?.classList.add('hidden'));
  }
  renderStaffMyLogs();
}

// =========================================================================
// 스태프 비밀번호 인증 · 설정 · 변경
// =========================================================================
function openStaffPasswordModal(staffName, mode) {
  if (!staffName) return;
  state.pendingStaffName = staffName;
  state.staffAuthMode = mode;

  resetPasswordField('staff-password-input', 'staff-password-eye');
  resetPasswordField('staff-password-confirm-input', 'staff-password-confirm-eye');

  const inputEl = document.getElementById('staff-password-input');
  const confirmEl = document.getElementById('staff-password-confirm-input');
  const confirmGroup = document.getElementById('staff-password-confirm-group');
  const titleEl = document.getElementById('staff-auth-modal-title');
  const descEl = document.getElementById('staff-auth-modal-desc');
  const labelEl = document.getElementById('staff-password-label');
  const submitBtn = document.getElementById('staff-auth-submit-btn');

  if (mode === 'setup' || mode === 'change') {
    titleEl.textContent = mode === 'setup' ? `[${staffName}] 개인 비밀번호 최초 설정` : `[${staffName}] 개인 비밀번호 변경`;
    descEl.textContent = mode === 'setup' ? '본인 외 타인이 열람할 수 없도록 숫자 6자리 비밀번호를 설정해 주세요.' : '새로 사용할 숫자 6자리 비밀번호를 입력해 주세요.';
    labelEl.textContent = '새 개인 비밀번호 (숫자 6자리)';
    inputEl.placeholder = '새 숫자 6자리';
    confirmGroup.classList.remove('hidden');
    confirmEl.required = true;
    submitBtn.textContent = mode === 'setup' ? '설정 완료' : '비밀번호 변경';
  } else {
    titleEl.textContent = `[${staffName}] 본인 비밀번호 인증`;
    descEl.textContent = '설정하신 숫자 6자리 개인 비밀번호를 입력해 주세요.';
    labelEl.textContent = '개인 비밀번호 (숫자 6자리)';
    inputEl.placeholder = '숫자 6자리 입력';
    confirmGroup.classList.add('hidden');
    confirmEl.required = false;
    submitBtn.textContent = '인증하기';
  }
  setElementVisible('staff-auth-modal', true, ['flex']);
  setTimeout(() => inputEl?.focus(), 50);
}

export function handleStaffSelect(name) {
  if (!name) {
    if (!state.authenticatedStaffName) { renderStaffView(); return; }
    staffCallbacks.guardUnsavedDraftChanges?.(
      () => {
        state.authenticatedStaffName = '';
        state.staffSelectedDate = '';
        renderStaffView();
      },
      () => {
        const sel = document.getElementById('staff-user-select');
        if (sel) sel.value = state.authenticatedStaffName || '';
      },
      'all'
    );
    return;
  }
  if (state.authenticatedStaffName === name) { renderStaffView(); return; }
  const proceed = () => {
    if (isViewingOrdersTab() && state.ordersDraftEventId === null) renderOrdersTab();
    if (isViewingExpensesTab() && state.expensesDraftEventId === null) renderExpensesTab();
    openStaffPasswordModal(name, state.staffPasswords[name] ? 'verify' : 'setup');
  };
  if (!state.authenticatedStaffName) {
    proceed();
    return;
  }
  staffCallbacks.guardUnsavedDraftChanges?.(
    proceed,
    () => {
      const sel = document.getElementById('staff-user-select');
      if (sel) sel.value = state.authenticatedStaffName || '';
    },
    'all'
  );
}

export function openChangeCurrentStaffPwModal() {
  if (!state.authenticatedStaffName) { showToast('먼저 본인 성명을 선택하고 인증해 주세요.', 'warning'); return; }
  openStaffPasswordModal(state.authenticatedStaffName, 'change');
}

export function closeStaffAuthModal() {
  setElementVisible('staff-auth-modal', false, ['flex']);
  if (state.staffAuthMode !== 'change') {
    const sel = document.getElementById('staff-user-select');
    if (sel) sel.value = state.authenticatedStaffName || '';
  }
}

export async function submitStaffPasswordModal(e) {
  e.preventDefault();
  const inputPw = document.getElementById('staff-password-input').value.trim();
  const targetName = state.pendingStaffName;
  if (!/^\d{6}$/.test(inputPw)) { showToast('비밀번호는 숫자 6자리로 입력해 주세요.', 'warning'); return; }

  if (state.staffAuthMode === 'setup' || state.staffAuthMode === 'change') {
    const confirmPw = document.getElementById('staff-password-confirm-input').value.trim();
    if (inputPw !== confirmPw) { showToast('입력한 두 비밀번호가 일치하지 않습니다.', 'error'); return; }
    try {
      const updated = { ...(state.staffPasswords || {}), [targetName]: inputPw };
      if (isCloudConnected()) {
        await runLocalCloudWrite(() =>
          runtime.fsMod.setDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'staffPasswords'), { passwords: updated, updatedAt: Date.now() })
        );
      }
      state.staffPasswords = updated;
      state.authenticatedStaffName = targetName;
      state.staffSelectedDate = '';
      setElementVisible('staff-auth-modal', false, ['flex']);
      showToast(state.staffAuthMode === 'setup' ? `${targetName}님의 비밀번호가 설정되었습니다.` : `${targetName}님의 비밀번호가 변경되었습니다.`);
      renderStaffView();
    } catch (err) {
      console.warn(err);
      showToast('비밀번호 저장 중 오류가 발생했습니다.', 'error');
    }
  } else {
    if (inputPw === state.staffPasswords[targetName]) {
      state.authenticatedStaffName = targetName;
      state.staffSelectedDate = '';
      setElementVisible('staff-auth-modal', false, ['flex']);
      showToast(`${targetName}님 본인 인증이 완료되었습니다.`);
      renderStaffView();
    } else {
      showToast('비밀번호가 일치하지 않습니다. 분실 시 관리자에게 초기화를 요청하세요.', 'error');
      document.getElementById('staff-password-input').select();
    }
  }
}

// =========================================================================
// 스태프 근무일 선택, 달력 인라인 수량, 부케 배달 디렉터 패널
// =========================================================================
export function selectStaffWorkDate(dateStr) {
  const ev = getCurrentEvent();
  const staffName = state.authenticatedStaffName;
  if (!ev || !staffName) return;
  if (!getAssignedStaffEntry(ev, staffName, dateStr)) {
    showToast('본인이 배정된 근무 날짜만 선택할 수 있습니다.', 'warning');
    return;
  }
  state.staffSelectedDate = dateStr;
  const dateSelect = document.getElementById('staff-work-date');
  if (dateSelect) dateSelect.value = dateStr;

  const allDates = getAllEventDates(ev);
  const assignedDates = allDates.filter(d => Boolean(getAssignedStaffEntry(ev, staffName, d.date)));
  renderStaffScheduleCardsSection(ev, staffName, dateStr, allDates, assignedDates, allDates.length >= 15, isStaffDirectorInEvent(ev, staffName));
  loadExistingLogForDate(dateStr);
}

export function toggleInlineCalendarSaveBtn(dateStr, modeType) {
  const inputEl = document.getElementById(`cal-inline-qty-${modeType}-${dateStr}`);
  const btn = document.getElementById(`cal-inline-save-${modeType}-${dateStr}`);
  if (inputEl && btn) btn.classList.toggle('hidden', !isQuantityChanged(getCurrentEvent(), dateStr, inputEl.value));
}

export function saveInlineCalendarQuantity(dateStr, modeType) {
  const ev = getCurrentEvent();
  if (!ev) return;
  if (modeType === 'admin' && !requireAdminAuth()) return;
  if (modeType === 'staff' && (!state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName))) {
    showToast('디렉터 권한이 필요합니다.', 'error');
    return;
  }
  const inputEl = document.getElementById(`cal-inline-qty-${modeType}-${dateStr}`);
  if (inputEl) persistDateQuantity(dateStr, inputEl.value, `cal-inline-save-${modeType}-${dateStr}`);
}

function applyDirectorTempCollapseUI() {
  document.getElementById('staff-director-temp-fields-wrap')?.classList.toggle('hidden', !state.directorTempExpanded);
  const t = document.getElementById('staff-director-temp-toggle-text');
  const i = document.getElementById('staff-director-temp-toggle-icon');
  if (t) t.textContent = state.directorTempExpanded ? '숨기기' : '펼치기';
  if (i) i.className = `fa-solid fa-chevron-${state.directorTempExpanded ? 'up' : 'down'} text-[10px]`;
}

export function toggleDirectorTempFields() {
  state.directorTempExpanded = !state.directorTempExpanded;
  applyDirectorTempCollapseUI();
}

function applyStaffExpenseCollapseUI() {
  setElementVisible('staff-expense-fields-wrap', state.staffExpenseExpanded, ['grid']);
  const t = document.getElementById('staff-expense-toggle-text');
  const i = document.getElementById('staff-expense-toggle-icon');
  if (t) t.textContent = state.staffExpenseExpanded ? '숨기기' : '펼치기';
  if (i) i.className = `fa-solid fa-chevron-${state.staffExpenseExpanded ? 'up' : 'down'} text-[10px]`;
}

export function toggleStaffExpenseFields() {
  state.staffExpenseExpanded = !state.staffExpenseExpanded;
  applyStaffExpenseCollapseUI();
}

function renderDirectorManagePanelForDate(ev, staffName, dateStr) {
  const panelEl = document.getElementById('staff-director-manage-panel');
  if (!panelEl) return;
  const allDates = getAllEventDates(ev);
  if (allDates.length < 15 || !isStaffDirectorInEvent(ev, staffName) || !dateStr) {
    panelEl.classList.add('hidden');
    return;
  }
  panelEl.classList.remove('hidden');
  const dayObj = allDates.find(d => d.date === dateStr);
  document.getElementById('staff-director-target-date-label').textContent = dayObj ? dayObj.label : dateStr;
  document.getElementById('staff-director-qty-input').value = ev.quantitiesByDate?.[dateStr] || '';
  updateDirectorQtySubmitState();
  updateDirectorTempFormState();
  applyDirectorTempCollapseUI();

  const tempListEl = document.getElementById('staff-director-temp-list');
  const temps = (ev.staffByDate?.[dateStr] || []).filter(s => normalizeRoleName(s.role) === '일용직');
  tempListEl.innerHTML = temps.length === 0
    ? `<p class="text-[11px] text-slate-400 py-1">이 날짜에 배정된 일용직 인원이 없습니다.</p>`
    : temps.map(tw => `<div class="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs"><div class="flex items-center gap-2 flex-wrap"><span class="font-bold text-slate-900">${escapeHtml(tw.name)}</span><span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">일용직</span><span class="text-slate-600 font-semibold">시급 ${Number(tw.rate || 0).toLocaleString()}원</span></div><button type="button" onclick="removeTempStaffByDirector('${escapeHtml(tw.id)}')" class="px-2.5 py-1 bg-white hover:bg-red-50 text-red-600 border border-red-200 rounded-lg text-[11px] font-bold">삭제</button></div>`).join('');
}

export function applyDirectorTempRatePreset() {
  const p = document.getElementById('staff-director-temp-rate-preset');
  const r = document.getElementById('staff-director-temp-rate');
  if (!p || !r) return;
  if (p.value === 'custom') { r.value = ''; r.focus(); }
  else r.value = Number(p.value).toLocaleString('ko-KR');
}

export function onDirectorTempRateInput(inputEl) {
  window.formatCurrencyInput(inputEl);
  const p = document.getElementById('staff-director-temp-rate-preset');
  if (p) p.value = 'custom';
}

export function updateDirectorTempFormState() {
  const hasName = (document.getElementById('staff-director-temp-name')?.value || '').trim().length > 0;
  ['staff-director-temp-rate-preset', 'staff-director-temp-rate', 'staff-director-temp-add-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = !hasName;
  });
}

export function updateDirectorQtySubmitState() {
  const dateStr = document.getElementById('staff-work-date')?.value || '';
  const qtyInput = document.getElementById('staff-director-qty-input');
  const saveBtn = document.getElementById('staff-director-qty-save-btn');
  if (qtyInput && saveBtn) saveBtn.disabled = !isQuantityChanged(getCurrentEvent(), dateStr, qtyInput.value);
}

export function saveStaffDirectorQuantity() {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터 권한이 필요합니다.', 'error');
    return;
  }
  const dateStr = document.getElementById('staff-work-date')?.value || '';
  const inputEl = document.getElementById('staff-director-qty-input');
  if (dateStr && inputEl) persistDateQuantity(dateStr, inputEl.value, 'staff-director-qty-save-btn');
}

export async function addTempStaffByDirector() {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터 권한이 필요합니다.', 'error');
    return;
  }
  const dateStr = document.getElementById('staff-work-date')?.value || '';
  const nameInput = document.getElementById('staff-director-temp-name');
  const tempName = nameInput?.value.trim() || '';
  const hourlyRate = parseFormattedNumber(document.getElementById('staff-director-temp-rate')?.value) || 13000;
  if (!ev || !dateStr || !tempName) {
    if (!tempName) showToast('추가할 일용직 성명을 입력해 주세요.', 'warning');
    return;
  }
  const staffByDate = { ...(ev.staffByDate || {}) };
  staffByDate[dateStr] = [...(staffByDate[dateStr] || []), { id: 'st_dir_' + Date.now(), name: tempName, role: '일용직', payType: '시급', rate: hourlyRate }];
  try {
    await patchEventFields(ev, { staffByDate });
    if (nameInput) nameInput.value = '';
    updateDirectorTempFormState();
    showToast(`${dateStr} 일정에 일용직 [${tempName}]님이 추가되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('일용직 추가 중 오류가 발생했습니다.', 'error');
  }
}

export async function removeTempStaffByDirector(staffId) {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터 권한이 필요합니다.', 'error');
    return;
  }
  const dateStr = document.getElementById('staff-work-date')?.value || '';
  if (!dateStr) return;
  const staffByDate = { ...(ev.staffByDate || {}) };
  staffByDate[dateStr] = (staffByDate[dateStr] || []).filter(s => s.id !== staffId);
  try {
    await patchEventFields(ev, { staffByDate });
    showToast(`${dateStr} 일용직 배정이 삭제되었습니다.`);
  } catch (err) {
    console.warn(err);
    showToast('일용직 삭제 중 오류가 발생했습니다.', 'error');
  }
}

// =========================================================================
// 스태프 근무시간 및 경비 입력 / 저장 / 삭제 (원본 100%)
// =========================================================================
function getCurrentWorklogFormSnapshot() {
  const entry = getAssignedStaffEntry(getCurrentEvent(), state.authenticatedStaffName, document.getElementById('staff-work-date')?.value || '');
  const canExp = !entry || normalizeRoleName(entry.role) !== '일용직';
  return JSON.stringify({
    date: document.getElementById('staff-work-date')?.value || '',
    startTime: getCombinedTimeFromSelects('staff-start-hour', 'staff-start-min'),
    endTime: getCombinedTimeFromSelects('staff-end-hour', 'staff-end-min'),
    ...readExpenseFields('exp', canExp),
    memo: (document.getElementById('staff-memo')?.value || '').trim()
  });
}

export function updateWorklogSubmitButtonState() {
  const btn = document.getElementById('staff-worklog-submit-btn');
  if (!btn) return;
  const entry = getAssignedStaffEntry(getCurrentEvent(), state.authenticatedStaffName, document.getElementById('staff-work-date')?.value || '');
  if (!entry) { btn.disabled = true; return; }
  const isTimeReq = entry.payType === '시급' || normalizeRoleName(entry.role) === '일용직';
  const s = getCombinedTimeFromSelects('staff-start-hour', 'staff-start-min');
  const e = getCombinedTimeFromSelects('staff-end-hour', 'staff-end-min');
  if (isTimeReq && (!s || !e)) { btn.disabled = true; return; }
  btn.disabled = getCurrentWorklogFormSnapshot() === state.initialWorklogSnapshot;
}

function loadExistingLogForDate(dateStr) {
  const ev = getCurrentEvent();
  const staffName = state.authenticatedStaffName;
  const entry = getAssignedStaffEntry(ev, staffName, dateStr);
  if (!ev || !staffName || !entry) return;

  renderDirectorManagePanelForDate(ev, staffName, dateStr);
  const role = normalizeRoleName(entry.role);
  const isTime = needsTimeInputForEntry(entry);
  const canExp = role !== '일용직';

  document.getElementById('staff-worklog-submit-label').textContent = role === '일용직' ? '근무시간 저장하기' : '경비내역 저장하기';
  const dirBadge = document.getElementById('staff-director-allowance-badge');
  const payBadge = document.getElementById('staff-selected-date-pay-badge');
  const rateVal = Number(entry.rate) || 0;

  if (role === '디렉터') {
    let total = 0;
    getAllEventDates(ev).forEach(d => {
      const en = getAssignedStaffEntry(ev, staffName, d.date);
      if (en && en.payType === '디렉팅 수당') total += Number(en.rate) || 0;
    });
    dirBadge.classList.remove('hidden');
    dirBadge.innerHTML = `<i class="fa-solid fa-won-sign text-purple-600 mr-1"></i>디렉터 수당: ${formatCurrency(total || rateVal)}`;
    setElementVisible(payBadge, false, ['flex']);
  } else {
    dirBadge.classList.add('hidden');
    setElementVisible(payBadge, true, ['flex']);
    payBadge.innerHTML = `<i class="fa-solid fa-won-sign text-blue-600"></i><span>${escapeHtml(entry.payType || '일당')}: ${formatCurrency(rateVal)}${entry.payType === '시급' ? '/시간' : ''}</span>`;
  }

  document.getElementById('staff-perdiem-badge').classList.toggle('hidden', !hasPerDiemForEntry(ev, entry));
  document.getElementById('staff-hourly-time-section').classList.toggle('hidden', !isTime);
  if (isTime) {
    document.getElementById('staff-time-rule-label').innerHTML = role === '플로리스트'
      ? `<i class="fa-solid fa-clock mr-1 text-blue-600"></i>출퇴근 시간 (4시간마다 30분 순차 휴게 · 실근무 10h 초과분 중 22:00~06:00 구간만 1.5배 적용)`
      : `<i class="fa-solid fa-clock mr-1 text-blue-600"></i>출퇴근 시간 입력 (24시간제 · 4시간당 30분 휴게시간 자동 제외)`;
  }
  document.getElementById('staff-expense-section').classList.toggle('hidden', !canExp);
  if (canExp) applyStaffExpenseCollapseUI();

  const existing = state.workLogs.find(l => l.staffName === staffName && l.date === dateStr);
  setCombinedTimeToSelects('staff-start-hour', 'staff-start-min', existing?.startTime || '');
  setCombinedTimeToSelects('staff-end-hour', 'staff-end-min', existing?.endTime || '');
  fillExpenseFields('exp', canExp ? existing : null);
  document.getElementById('staff-memo').value = existing?.memo || '';
  state.initialWorklogSnapshot = getCurrentWorklogFormSnapshot();
  updateWorkTimePreview();
}

export function updateWorkTimePreview() {
  const s = getCombinedTimeFromSelects('staff-start-hour', 'staff-start-min');
  const e = getCombinedTimeFromSelects('staff-end-hour', 'staff-end-min');
  document.getElementById('staff-nextday-badge')?.classList.toggle('hidden', !isNextDayCheckout(s, e));

  const previewEl = document.getElementById('staff-work-hours-preview');
  if (previewEl) {
    if (!s || !e) {
      previewEl.textContent = '출근·퇴근 시/분을 선택하면 실근무시간과 예상 임금이 자동 계산됩니다.';
    } else {
      const isSameTime = s === e;
      const sameTimeWarn = isSameTime
        ? `<span class="block text-[11px] font-bold text-amber-700 mt-0.5"><i class="fa-solid fa-triangle-exclamation mr-1"></i>출근·퇴근 시각이 동일합니다 (0.0h). 입력 시각을 다시 확인해 주세요.</span>`
        : '';
      const entry = getAssignedStaffEntry(getCurrentEvent(), state.authenticatedStaffName, document.getElementById('staff-work-date')?.value || '');
      const role = entry ? normalizeRoleName(entry.role) : '';
      const rate = entry ? (Number(entry.rate) || 0) : 0;
      if (role === '플로리스트') {
        const fc = calculateFloristPay(rate, s, e);
        const detailParts = [];
        if (fc.overtimeNightHours > 0) detailParts.push(`22~06시 ${fc.overtimeNightHours.toFixed(1)}h × 22,500원`);
        if (fc.overtimeDayHours > 0) detailParts.push(`미지급 초과 ${fc.overtimeDayHours.toFixed(1)}h`);
        const extraDetail = detailParts.length > 0 ? ` (${detailParts.join(' · ')})` : '';
        previewEl.innerHTML = `총 ${fc.totalHours.toFixed(1)}h (휴게 -${fc.breakHours.toFixed(1)}h) → <strong>실 ${fc.netHours.toFixed(1)}h</strong> · 기본 ${formatCurrency(fc.basePay)} + 야간초과 ${formatCurrency(fc.overtimePay)}${extraDetail} = <strong class="text-blue-900">합계 ${formatCurrency(fc.totalPay)}</strong>${sameTimeWarn}`;
      } else {
        const { totalHours, breakHours, netHours } = getWorkTimeBreakdown(s, e);
        previewEl.innerHTML = `총 ${totalHours.toFixed(1)}h (휴게 -${breakHours.toFixed(1)}h) → <strong>실 ${netHours.toFixed(1)}h</strong> × ${rate.toLocaleString()}원 = <strong class="text-blue-900">예상 ${formatCurrency(Math.round(netHours * rate))}</strong>${sameTimeWarn}`;
      }
    }
  }
  updateWorklogSubmitButtonState();
}

export async function saveStaffWorkLog(e) {
  e.preventDefault();
  const ev = getCurrentEvent();
  const staffName = state.authenticatedStaffName;
  const dateStr = document.getElementById('staff-work-date').value;
  const entry = getAssignedStaffEntry(ev, staffName, dateStr);
  if (!ev || !staffName || !entry) return;

  const role = normalizeRoleName(entry.role);
  const isTime = needsTimeInputForEntry(entry);
  const canExp = role !== '일용직';

  if (isTime && (isPartialTimeSelected('staff-start-hour', 'staff-start-min') || isPartialTimeSelected('staff-end-hour', 'staff-end-min'))) {
    showToast('출근·퇴근 시와 분을 모두 선택해 주세요.', 'warning');
    return;
  }
  const startTime = isTime ? getCombinedTimeFromSelects('staff-start-hour', 'staff-start-min') : '';
  const endTime = isTime ? getCombinedTimeFromSelects('staff-end-hour', 'staff-end-min') : '';
  if (entry.payType === '시급' && (!startTime || !endTime)) { showToast('시급제 근무자는 출근·퇴근 시간을 모두 선택해 주세요.', 'warning'); return; }
  if (isTime && ((startTime && !endTime) || (!startTime && endTime))) { showToast('출근·퇴근 시간을 모두 선택해 주세요.', 'warning'); return; }

  const docId = `${staffName.replace(/\//g, '_')}_${dateStr}`;
  const logData = {
    staffName, role, date: dateStr, isHourly: isTime, startTime, endTime,
    ...readExpenseFields('exp', canExp),
    memo: document.getElementById('staff-memo').value.trim(),
    updatedAt: Date.now()
  };
  try {
    if (isCloudConnected()) {
      await runLocalCloudWrite(() =>
        runtime.fsMod.setDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${ev.id}`, docId), logData)
      );
      notifyCloudDataUpdated();
    } else {
      const list = [...(localWorkLogsByEvent.get(ev.id) || [])];
      const idx = list.findIndex(l => l.id === docId);
      const fullLog = { id: docId, ...logData };
      if (idx !== -1) list[idx] = fullLog;
      else list.push(fullLog);
      list.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      localWorkLogsByEvent.set(ev.id, list);
      state.workLogs = list;
      notifyLocalDataChanged(ev.id);
      renderStaffMyLogs();
    }
    state.initialWorklogSnapshot = getCurrentWorklogFormSnapshot();
    updateWorklogSubmitButtonState();
    const isSameTime = Boolean(isTime && startTime && endTime && startTime === endTime);
    showToast(
      isSameTime
        ? `${dateStr} 출근·퇴근 시각이 동일해 0.0h로 저장되었습니다. 입력 시각을 확인해 주세요.`
        : (role === '일용직' ? `${dateStr} 근무시간이 저장되었습니다.` : `${dateStr} 경비내역이 저장되었습니다.`),
      isSameTime ? 'warning' : 'success'
    );
  } catch (err) {
    console.warn(err);
    showToast('저장 중 오류가 발생했습니다.', 'error');
  }
}

export function renderStaffMyLogs() {
  const ev = getCurrentEvent();
  const staffName = state.authenticatedStaffName;
  const container = document.getElementById('staff-my-logs-list');
  if (!ev || !staffName || !container) return;

  const myLogs = state.workLogs.filter(l => l.staffName === staffName);
  container.innerHTML = myLogs.length === 0
    ? `<p class="text-xs text-slate-400 py-2.5 text-center">아직 등록한 근무/경비 내역이 없습니다.</p>`
    : myLogs.map(l => {
      const entry = getAssignedStaffEntry(ev, staffName, l.date);
      const role = entry ? normalizeRoleName(entry.role) : normalizeRoleName(l.role);
      const isTime = entry ? needsTimeInputForEntry(entry) : Boolean(l.isHourly);
      const canExp = role !== '일용직';
      const laborPay = entry ? calculateEntryLaborPay(entry, l) : 0;
      const expSum = canExp ? sumWorkLogExpenses(l) : 0;
      const { netHours, isNextDay } = getWorkTimeBreakdown(l.startTime, l.endTime);

      return `
        <div class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div class="space-y-0.5">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="font-extrabold text-slate-900">${l.date}</span>
              <span class="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[11px] font-bold">${entry?.payType ? `${entry.payType}: ` : '인건비: '}${formatCurrency(laborPay)}</span>
              ${isTime && l.startTime && l.endTime ? `<span class="text-slate-600 text-[11px] font-semibold">${l.startTime}~${l.endTime}${isNextDay ? ' <span class="px-1 py-[2px] rounded bg-amber-100 text-amber-800 text-[10px] font-extrabold">+1</span>' : ''} (실 ${netHours.toFixed(1)}h)</span>` : ''}
            </div>
            <div class="text-[11px] text-slate-600 flex flex-wrap gap-x-2.5">
              ${canExp ? `<span>경비 합계: <strong class="text-emerald-700">${formatCurrency(expSum)}</strong></span>` : ''}
              ${l.memo ? `<span class="text-slate-500">메모: ${escapeHtml(l.memo)}</span>` : ''}
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" onclick="selectStaffWorkDate('${l.date}')" class="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded text-[11px] font-bold">수정</button>
            <button type="button" data-log-id="${escapeHtml(l.id)}" onclick="deleteMyWorkLog(this.dataset.logId)" class="px-2.5 py-1 bg-white hover:bg-red-50 text-red-600 border border-red-200 rounded text-[11px] font-bold">삭제</button>
          </div>
        </div>`;
    }).join('');
}

export async function deleteMyWorkLog(logId) {
  const ev = getCurrentEvent();
  if (!ev || !state.authenticatedStaffName) return;
  const targetLog = state.workLogs.find(l => l.id === logId);
  if (!targetLog || targetLog.staffName !== state.authenticatedStaffName) {
    showToast('본인이 등록한 내역만 삭제할 수 있습니다.', 'error');
    return;
  }
  try {
    if (isCloudConnected()) {
      await runLocalCloudWrite(() =>
        runtime.fsMod.deleteDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${ev.id}`, logId))
      );
      notifyCloudDataUpdated();
    } else {
      const list = (localWorkLogsByEvent.get(ev.id) || []).filter(l => l.id !== logId);
      localWorkLogsByEvent.set(ev.id, list);
      notifyLocalDataChanged(ev.id);
    }
    state.workLogs = state.workLogs.filter(l => l.id !== logId);
    renderStaffMyLogs();
    const curDate = document.getElementById('staff-work-date')?.value || '';
    if (curDate) loadExistingLogForDate(curDate);
    showToast('등록된 내역이 삭제되었습니다.');
  } catch (err) {
    console.warn(err);
    showToast('삭제 중 오류가 발생했습니다.', 'error');
  }
}