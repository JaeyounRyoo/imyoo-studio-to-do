// =========================================================================
// Imyoo Studio - js/main.js (3단계 분리 모듈: 진입점 및 전역 바인딩)
// =========================================================================
import { appId } from './config.js';
import { state, runtime, localOrdersDocs, localExpensesDocs, localWorkLogsByEvent } from './state.js';
import {
  escapeHtml, formatCurrency, parseFormattedNumber, formatCurrencyInput, showToast,
  setElementVisible, normalizeHeaderKey, indexToExcelCol, readSpreadsheetWorkbook,
  validateEventDateRanges, isQuantityChanged, checkFirestorePayloadSize, sortEventsList,
  getAllEventDates, getCurrentEvent, isStaffDirectorInEvent, requireAdminAuth,
  isAuthorizedForOrdersAndExpenses, resetPasswordField
} from './utils.js';
import {
  initApp, detachAllListeners, detachLogsListener, detachDetailListeners,
  subscribeLogs, isCloudConnected, runLocalCloudWrite, patchEventFields,
  persistOrdersDoc, persistExpensesDoc, getEffectiveOrdersSource, getEffectiveExpensesSource
} from './firebase.js';
import {
  initOrdersModule, toggleOrdersImportPanel, handleOrdersExcelFile, handleOrdersSheetChange,
  updateOrdersHeaderPreview, importOrdersFromSelectedRange, addManualOrderRow,
  resetOrdersLocalUI, saveOrdersData, renderOrdersTab
} from './orders.js';
import {
  initExpensesModule, toggleExpensesImportPanel, switchExpenseCategoryTab,
  changeExpenseAmountColumn, addManualExpenseRow, resetExpensesLocalUI,
  saveExpensesData, renderExpensesTab
} from './expenses.js';
import {
  registerAdminCallbacks, switchAdminTab, openDetailFromProfitLoss,
  returnToProfitLossFromDetail, renderAdminView, saveEventInfo
} from './admin.js';
import {
  registerStaffCallbacks, switchStaffDirectorTab, selectStaffWorkDate,
  addTodoByDirector, startEditTodoByDirector, cancelEditTodoByDirector,
  saveEditTodoByDirector, deleteTodoByDirector, renderStaffView
} from './staff.js';

function parkSharedModules() {
  const park = document.getElementById('shared-modules-park');
  ['shared-orders-module', 'shared-expenses-module'].forEach(id => {
    const el = document.getElementById(id);
    if (park && el && el.parentElement !== park) park.appendChild(el);
  });
}

function mountOrdersModule(targetId) {
  const target = document.getElementById(targetId);
  const mod = document.getElementById('shared-orders-module');
  if (target && mod && mod.parentElement !== target) target.appendChild(mod);
}

function mountExpensesModule(targetId) {
  const target = document.getElementById(targetId);
  const mod = document.getElementById('shared-expenses-module');
  if (target && mod && mod.parentElement !== target) target.appendChild(mod);
}

function closeAllModals() {
  [
    'new-event-modal', 'admin-auth-modal', 'admin-change-pw-modal', 'staff-auth-modal',
    'admin-edit-log-modal', 'admin-staff-pw-modal', 'delete-event-confirm-modal',
    'unsaved-changes-modal', 'director-delete-confirm-modal'
  ].forEach(id => setElementVisible(id, false, ['flex']));
}

function renderEventHub() {
  const isAdmin = state.mode === 'admin';
  document.getElementById('hub-event-count').textContent = state.events.length;
  ['hub-admin-pw-btn', 'hub-staff-pw-btn', 'hub-create-btn'].forEach(id => {
    document.getElementById(id)?.classList.toggle('hidden', !isAdmin);
  });
  document.getElementById('hub-event-list').innerHTML = state.events.map(ev => `
    <div onclick="openEventFromHub('${escapeHtml(ev.id)}')" class="cursor-pointer bg-white border border-slate-200 hover:border-blue-500 rounded-xl p-4 shadow-sm transition">
      <div class="text-xs text-slate-500 mb-1">${escapeHtml(ev.clientName)} · ${escapeHtml(ev.location)}</div>
      <div class="text-base font-extrabold text-slate-900">${escapeHtml(ev.eventName)}</div>
      <div class="text-[11px] text-slate-500 mt-1">${escapeHtml(ev.eventStartDate)} ~ ${escapeHtml(ev.eventEndDate)}</div>
    </div>`).join('');
}

function renderApp() {
  const isLanding = state.screenStep === 'landing';
  document.getElementById('global-header')?.classList.toggle('hidden', isLanding);
  setElementVisible('landing-view', isLanding);
  setElementVisible('event-hub-view', state.screenStep === 'hub');
  setElementVisible('admin-view', state.screenStep === 'workspace' && state.mode === 'admin');
  setElementVisible('staff-view', state.screenStep === 'workspace' && state.mode === 'staff');

  const sel = document.getElementById('event-selector');
  if (sel) {
    const sig = state.events.map(e => `${e.id}|${e.eventName}`).join(';;');
    if (sig !== runtime.lastEventSelectorSig) {
      runtime.lastEventSelectorSig = sig;
      sel.innerHTML = `<option value="">-- 행사 선택 --</option>` +
        state.events.map(e => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.eventName)}</option>`).join('');
    }
    sel.value = state.selectedEventId || '';
  }

  if (state.screenStep === 'hub') renderEventHub();
  else if (state.screenStep === 'workspace') {
    if (state.mode === 'admin') renderAdminView();
    else renderStaffView();
  }
}

function openSelectedEvent(eventId) {
  if (!eventId) return;
  detachDetailListeners();
  resetOrdersLocalUI();
  resetExpensesLocalUI();
  state.selectedEventId = eventId;
  state.adminTab = 'info';
  state.staffDirectorTab = 'work';
  state.returnToProfitLoss = false;
  state.screenStep = 'workspace';
  subscribeLogs(eventId);
  renderApp();
}

Object.assign(window, {
  formatCurrencyInput,
  goToLanding: () => { detachAllListeners(); closeAllModals(); state.adminAuthenticated = false; state.authenticatedStaffName = ''; state.selectedEventId = null; state.returnToProfitLoss = false; state.screenStep = 'landing'; parkSharedModules(); renderApp(); },
  selectRole: (role) => {
    if (role === 'admin' && !state.adminAuthenticated) {
      resetPasswordField('admin-password-input', 'admin-password-eye');
      setElementVisible('admin-auth-modal', true, ['flex']);
      return;
    }
    state.mode = role; state.screenStep = 'hub'; parkSharedModules(); renderApp();
  },
  backToEventHub: () => { detachLogsListener(); detachDetailListeners(); state.returnToProfitLoss = false; state.screenStep = 'hub'; parkSharedModules(); renderApp(); },
  openEventFromHub: openSelectedEvent,
  handleEventChange: openSelectedEvent,
  switchAdminTab,
  openDetailFromProfitLoss,
  returnToProfitLossFromDetail,
  switchStaffDirectorTab,
  selectStaffWorkDate,
  addTodoByDirector,
  startEditTodoByDirector,
  cancelEditTodoByDirector,
  saveEditTodoByDirector,
  deleteTodoByDirector,
  saveEventInfo,
  closeAdminAuthModal: () => setElementVisible('admin-auth-modal', false, ['flex']),
  verifyAdminPassword: (e) => {
    e.preventDefault();
    if (document.getElementById('admin-password-input').value.trim() === state.adminPassword) {
      state.adminAuthenticated = true;
      setElementVisible('admin-auth-modal', false, ['flex']);
      state.mode = 'admin';
      state.screenStep = 'hub';
      renderApp();
      showToast('관리자 인증이 완료되었습니다.');
    } else {
      showToast('관리자 비밀번호가 일치하지 않습니다.', 'error');
    }
  },
  togglePasswordFieldVisibility: (id, iconId) => {
    const el = document.getElementById(id), ic = document.getElementById(iconId);
    if (!el) return;
    const hide = el.type === 'password';
    el.type = hide ? 'text' : 'password';
    if (ic) ic.className = hide ? 'fa-solid fa-eye-slash text-sm' : 'fa-solid fa-eye text-sm';
  },
  handleStaffSelect: (name) => {
    if (!name) { state.authenticatedStaffName = ''; renderStaffView(); return; }
    state.pendingStaffName = name;
    state.staffAuthMode = state.staffPasswords[name] ? 'verify' : 'setup';
    document.getElementById('staff-auth-modal-title').textContent = state.staffAuthMode === 'setup' ? `[${name}] 개인 비밀번호 최초 설정` : `[${name}] 본인 비밀번호 인증`;
    document.getElementById('staff-password-confirm-group').classList.toggle('hidden', state.staffAuthMode !== 'setup');
    setElementVisible('staff-auth-modal', true, ['flex']);
  },
  closeStaffAuthModal: () => setElementVisible('staff-auth-modal', false, ['flex']),
  submitStaffPasswordModal: async (e) => {
    e.preventDefault();
    const pw = document.getElementById('staff-password-input').value.trim();
    if (!/^\d{6}$/.test(pw)) return showToast('숫자 6자리를 입력해 주세요.', 'warning');
    if (state.staffAuthMode === 'setup') {
      const cf = document.getElementById('staff-password-confirm-input').value.trim();
      if (pw !== cf) return showToast('비밀번호가 일치하지 않습니다.', 'error');
      const updated = { ...state.staffPasswords, [state.pendingStaffName]: pw };
      if (isCloudConnected()) await runLocalCloudWrite(() => runtime.fsMod.setDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'staffPasswords'), { passwords: updated, updatedAt: Date.now() }));
      state.staffPasswords = updated;
    } else if (state.staffPasswords[state.pendingStaffName] !== pw) {
      return showToast('비밀번호가 일치하지 않습니다.', 'error');
    }
    state.authenticatedStaffName = state.pendingStaffName;
    setElementVisible('staff-auth-modal', false, ['flex']);
    renderStaffView();
  },
  openNewEventModal: () => { if (requireAdminAuth()) setElementVisible('new-event-modal', true, ['flex']); },
  closeNewEventModal: () => setElementVisible('new-event-modal', false, ['flex']),
  createNewEvent: async (e) => {
    e.preventDefault();
    if (!requireAdminAuth()) return;
    const prepStart = document.getElementById('new-prepStartDate').value;
    const prepEnd = document.getElementById('new-prepEndDate').value;
    const eventStart = document.getElementById('new-eventStartDate').value;
    const eventEnd = document.getElementById('new-eventEndDate').value;
    const dateErr = validateEventDateRanges(prepStart, prepEnd, eventStart, eventEnd);
    if (dateErr) return showToast(dateErr, 'warning');
    const payload = {
      clientName: document.getElementById('new-clientName').value.trim(),
      eventName: document.getElementById('new-eventName').value.trim(),
      location: document.getElementById('new-location').value.trim(),
      prepStartDate: prepStart, prepEndDate: prepEnd, eventStartDate: eventStart, eventEndDate: eventEnd,
      revenue: parseFormattedNumber(document.getElementById('new-revenue').value),
      depositDate: document.getElementById('new-depositDate').value,
      accountHolder: document.getElementById('new-accountHolder').value.trim(),
      todosByDate: {}, staffByDate: {}, ordersSummary: null, expensesSummary: null, createdAt: Date.now()
    };
    let newId = 'local_ev_' + Date.now();
    if (isCloudConnected()) {
      const ref = await runLocalCloudWrite(() => runtime.fsMod.addDoc(runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', 'events'), payload));
      newId = ref.id;
    } else {
      state.events = sortEventsList([{ id: newId, ...payload }, ...state.events]);
      localWorkLogsByEvent.set(newId, []);
    }
    setElementVisible('new-event-modal', false, ['flex']);
    openSelectedEvent(newId);
    showToast('새 행사가 등록되었습니다.');
  },
  toggleOrdersImportPanel, handleOrdersExcelFile, handleOrdersSheetChange, updateOrdersHeaderPreview,
  importOrdersFromSelectedRange, addManualOrderRow, saveOrdersData,
  toggleExpensesImportPanel, switchExpenseCategoryTab, changeExpenseAmountColumn, addManualExpenseRow, saveExpensesData,
  copyShareLink: () => showToast('공유 안내가 준비되었습니다.')
});

function bootstrap() {
  initOrdersModule({
    state, getCurrentEvent, showToast, escapeHtml, formatCurrency, normalizeHeaderKey,
    indexToExcelCol, readSpreadsheetWorkbook, isAuthorizedForOrdersAndExpenses,
    checkFirestorePayloadSize, isCloudConnected, persistOrdersDoc, localOrdersDocs, getEffectiveOrdersSource
  });
  initExpensesModule({
    state, getCurrentEvent, showToast, escapeHtml, formatCurrency,
    isAuthorizedForOrdersAndExpenses, checkFirestorePayloadSize, isCloudConnected,
    persistExpensesDoc, localExpensesDocs, getEffectiveExpensesSource
  });
  registerAdminCallbacks({
    renderApp, backToEventHub: window.backToEventHub, mountOrders: mountOrdersModule, mountExpenses: mountExpensesModule
  });
  registerStaffCallbacks({
    backToEventHub: window.backToEventHub, mountOrders: mountOrdersModule, mountExpenses: mountExpensesModule
  });
  renderApp();
  initApp();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
else bootstrap();