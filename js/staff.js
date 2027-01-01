// =========================================================================
// Imyoo Studio - js/staff.js (3단계 분리 모듈: 스태프 모드 & 디렉터 할 일)
// =========================================================================
import { state } from './state.js';
import {
  escapeHtml, setElementVisible, showToast, getAllEventDates, getCurrentEvent,
  getAssignedStaffEntry, isStaffDirectorInEvent
} from './utils.js';
import { patchEventFields, ensureOrdersSubscribed, ensureExpensesSubscribed } from './firebase.js';
import { renderOrdersTab } from './orders.js';
import { renderExpensesTab } from './expenses.js';

let staffCallbacks = {};
export function registerStaffCallbacks(cbs) { staffCallbacks = cbs || {}; }

export function switchStaffDirectorTab(tabName) {
  state.staffDirectorTab = tabName;
  renderStaffView();
}

export function selectStaffWorkDate(dateStr) {
  state.staffSelectedDate = dateStr;
  renderStaffView();
}

export function addTodoByDirector(dateStr) {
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
  patchEventFields(ev, { todosByDate }).then(() => {
    if (input) input.value = '';
    showToast('할 일이 추가되었습니다.');
  });
}

export function startEditTodoByDirector(dateStr, todoId) {
  const ev = getCurrentEvent();
  if (!ev || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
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

export function saveEditTodoByDirector(dateStr, todoId) {
  const ev = getCurrentEvent();
  if (!ev || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터만 할 일을 수정할 수 있습니다.', 'error');
    return;
  }
  const text = document.getElementById(`dir-todo-edit-input-${dateStr}-${todoId}`)?.value.trim() || '';
  if (!text) return;
  const todosByDate = { ...(ev.todosByDate || {}) };
  todosByDate[dateStr] = (todosByDate[dateStr] || []).map(t => t.id === todoId ? { ...t, text } : t);
  state.editingDirectorTodoDate = null;
  state.editingDirectorTodoId = null;
  patchEventFields(ev, { todosByDate }).then(() => showToast('할 일이 수정되었습니다.'));
}

export function deleteTodoByDirector(dateStr, todoId) {
  const ev = getCurrentEvent();
  if (!ev || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
    showToast('디렉터만 할 일을 삭제할 수 있습니다.', 'error');
    return;
  }
  const todosByDate = { ...(ev.todosByDate || {}) };
  todosByDate[dateStr] = (todosByDate[dateStr] || []).filter(t => t.id !== todoId);
  patchEventFields(ev, { todosByDate }).then(() => showToast('할 일이 삭제되었습니다.'));
}

export function renderStaffView() {
  const ev = getCurrentEvent();
  if (!ev) { staffCallbacks.backToEventHub?.(); return; }

  document.getElementById('staff-event-title').textContent = ev.eventName;
  document.getElementById('staff-event-location').textContent = `장소: ${ev.location}`;
  document.getElementById('staff-event-dates').textContent = `준비기간: ${ev.prepStartDate} ~ ${ev.prepEndDate} | 행사일자: ${ev.eventStartDate} ~ ${ev.eventEndDate}`;

  const names = Array.from(new Set(Object.values(ev.staffByDate || {}).flat().map(s => s.name).filter(Boolean)));
  const userSelect = document.getElementById('staff-user-select');
  userSelect.innerHTML = `<option value="">-- 본인 성명 선택 --</option>` +
    names.map(n => `<option value="${escapeHtml(n)}" ${state.authenticatedStaffName === n ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');

  const hasAuth = Boolean(state.authenticatedStaffName && names.includes(state.authenticatedStaffName));
  document.getElementById('staff-unselected-guide').classList.toggle('hidden', hasAuth);
  setElementVisible('staff-workspace-content', hasAuth, ['grid']);
  setElementVisible('staff-change-pw-btn', hasAuth, ['flex']);
  document.getElementById('staff-orders-panel')?.classList.add('hidden');
  document.getElementById('staff-expenses-panel')?.classList.add('hidden');
  if (!hasAuth) return;

  const staffName = state.authenticatedStaffName;
  const isDirectorUser = isStaffDirectorInEvent(ev, staffName);
  setElementVisible('staff-director-subtabs', isDirectorUser, ['flex']);
  document.getElementById('staff-current-user-label').textContent = staffName;

  if (isDirectorUser && state.staffDirectorTab === 'orders') {
    setElementVisible('staff-workspace-content', false, ['grid']);
    document.getElementById('staff-orders-panel')?.classList.remove('hidden');
    staffCallbacks.mountOrders?.('staff-orders-mount');
    ensureOrdersSubscribed(ev.id);
    renderOrdersTab();
    return;
  }
  if (isDirectorUser && state.staffDirectorTab === 'expenses') {
    setElementVisible('staff-workspace-content', false, ['grid']);
    document.getElementById('staff-expenses-panel')?.classList.remove('hidden');
    staffCallbacks.mountExpenses?.('staff-expenses-mount');
    ensureExpensesSubscribed(ev.id);
    renderExpensesTab();
    return;
  }

  const allDates = getAllEventDates(ev);
  const assignedDates = allDates.filter(d => Boolean(getAssignedStaffEntry(ev, staffName, d.date)));
  const targetDate = assignedDates.some(d => d.date === state.staffSelectedDate) ? state.staffSelectedDate : (assignedDates[0]?.date || '');
  state.staffSelectedDate = targetDate;

  const dateSel = document.getElementById('staff-work-date');
  dateSel.innerHTML = assignedDates.map(d => `<option value="${d.date}">${d.label}</option>`).join('');
  dateSel.value = targetDate;

  renderStaffScheduleCardsSection(ev, staffName, targetDate, allDates, isDirectorUser);
  renderStaffMyLogs(ev, staffName);
}

function renderStaffScheduleCardsSection(ev, staffName, targetDate, allDates, isDirectorUser) {
  const el = document.getElementById('staff-schedule-cards');
  if (!el) return;
  el.innerHTML = allDates.map(d => {
    const todos = ev.todosByDate?.[d.date] || [];
    const entry = getAssignedStaffEntry(ev, staffName, d.date);
    const canEditTodo = Boolean(entry && isDirectorUser);

    const todosHtml = todos.length === 0
      ? `<p class="text-[11px] text-slate-400 py-0.5">등록된 할 일이 없습니다.</p>`
      : `<ul class="space-y-1 mt-1">${todos.map((t, i) => {
          const isEditing = canEditTodo && state.editingDirectorTodoDate === d.date && state.editingDirectorTodoId === t.id;
          if (isEditing) {
            return `<li onclick="event.stopPropagation()" class="flex items-center gap-1 bg-emerald-50 border border-emerald-300 rounded-lg px-2 py-1.5 text-xs">
              <input type="text" id="dir-todo-edit-input-${d.date}-${t.id}" value="${escapeHtml(t.text)}" onkeydown="if(event.key==='Enter'){event.preventDefault();saveEditTodoByDirector('${d.date}','${t.id}');}" class="flex-1 min-w-0 px-2 py-1 bg-white border border-emerald-300 rounded text-xs outline-none" />
              <button type="button" onclick="saveEditTodoByDirector('${d.date}','${t.id}')" class="px-2 py-1 bg-emerald-600 text-white rounded text-[11px] font-bold">저장</button>
              <button type="button" onclick="cancelEditTodoByDirector()" class="px-2 py-1 bg-slate-200 text-slate-700 rounded text-[11px] font-bold">취소</button>
            </li>`;
          }
          return `<li class="flex items-center justify-between gap-1.5 bg-slate-50 border rounded-lg px-2.5 py-1.5 text-xs">
            <div class="flex items-start gap-1.5 min-w-0"><span class="font-bold text-emerald-700">${i + 1}.</span><span class="break-keep">${escapeHtml(t.text)}</span></div>
            ${canEditTodo ? `<div onclick="event.stopPropagation()" class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="startEditTodoByDirector('${d.date}','${t.id}')" class="px-1.5 py-0.5 text-emerald-700 hover:bg-emerald-100 rounded text-[11px]" title="할 일 수정"><i class="fa-solid fa-pen"></i></button>
              <button type="button" onclick="deleteTodoByDirector('${d.date}','${t.id}')" class="px-1.5 py-0.5 text-slate-400 hover:text-red-500 rounded text-[11px]" title="할 일 삭제"><i class="fa-solid fa-xmark"></i></button>
            </div>` : ''}
          </li>`;
        }).join('')}</ul>`;

    const directorAddTodoHtml = (canEditTodo && targetDate === d.date)
      ? `<div onclick="event.stopPropagation()" class="flex gap-1.5 pt-1.5 border-t border-slate-100">
          <input type="text" id="dir-todo-input-${d.date}" onkeydown="if(event.key==='Enter'){event.preventDefault();addTodoByDirector('${d.date}');}" placeholder="디렉터 할 일 추가..." class="flex-1 min-w-0 px-2.5 py-1.5 bg-slate-50 border border-emerald-200 rounded-lg text-xs outline-none" />
          <button type="button" onclick="addTodoByDirector('${d.date}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shrink-0">추가</button>
        </div>` : '';

    return `<div onclick="selectStaffWorkDate('${d.date}')" class="cursor-pointer rounded-xl p-2.5 border transition space-y-1.5 ${targetDate === d.date ? 'bg-emerald-50/60 border-emerald-600 ring-1 ring-emerald-600' : 'bg-white border-slate-200'}">
      <div class="flex items-center justify-between gap-1.5 flex-wrap">
        <span class="text-xs font-extrabold">${d.label}</span>
        <div class="flex items-center gap-1">
          ${canEditTodo ? `<span class="px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 text-[10px] font-bold">디렉터 편집 가능</span>` : ''}
          <span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[11px] font-bold">${d.phase}</span>
        </div>
      </div>
      ${todosHtml}
      ${directorAddTodoHtml}
    </div>`;
  }).join('');
}

function renderStaffMyLogs(ev, staffName) {
  const container = document.getElementById('staff-my-logs-list');
  if (!container) return;
  const myLogs = (state.workLogs || []).filter(l => l.staffName === staffName);
  container.innerHTML = myLogs.length === 0
    ? `<p class="text-xs text-slate-400 py-2.5 text-center">아직 등록한 근무/경비 내역이 없습니다.</p>`
    : myLogs.map(l => `<div class="bg-slate-50 border rounded-lg px-3 py-2 text-xs flex justify-between"><span><strong>${escapeHtml(l.date)}</strong> ${escapeHtml(l.startTime || '')}~${escapeHtml(l.endTime || '')}</span><span class="text-slate-500">${escapeHtml(l.memo || '')}</span></div>`).join('');
}