// =========================================================================
// Imyoo Studio - js/main.js (원본 100% 복원: 진입점·이벤트 위임·전역 바인딩)
// =========================================================================
import { appId } from './config.js';
import { state, runtime, dateInputTypingState, localWorkLogsByEvent } from './state.js';
import {
  escapeHtml, showToast, setElementVisible, closeAllModals, requireAdminAuth,
  resetPasswordField, validateEventDateRanges, parseFormattedNumber,
  formatCurrencyInput, isUserActivelyEditingForm, populate24HourTimeSelects,
  getAllEventDates, sortEventsList, parkSharedModules,
  isViewingOrdersTab, isViewingExpensesTab
} from './utils.js';
import {
  registerFirebaseCallbacks, initApp, reconnectFirebase, isCloudConnected, runLocalCloudWrite,
  detachLogsListener, detachDetailListeners, subscribeLogs
} from './firebase.js';
import {
  initSyncManager, openCloudSyncModal, closeCloudSyncModal,
  runCloudTwoWaySync, exportLocalBackupJson, handleBackupRestoreFile,
  cancelBackupRestorePreview, confirmRestoreFromBackup,
  notifyCloudDataUpdated, notifyLocalDataChanged
} from './sync.js';
import {
  hasOrdersDraft, buildOrdersSummary, toggleOrdersImportPanel,
  handleOrdersExcelFile, handleOrdersSheetChange, updateOrdersHeaderPreview,
  importOrdersFromSelectedRange, toggleOrderDateColumn, addCustomOrderDateColumn,
  clearAllSelectedOrderDates, handleOrdersSearch, handleOrderCellChange,
  handleOrderCellBlur, handleOrderDailyQtyChange, addManualOrderRow,
  deleteOrderRow, resetOrdersLocalUI, clearOrdersData, saveOrdersData,
  exportOrdersToCSV, renderOrdersTab
} from './orders.js';
import {
  buildExpensesSummary, toggleExpensesImportPanel, updateExpensesFilterCriteriaPreview,
  handleExpensesExcelFile, importFilteredExpensesFromWorkbook,
  switchExpenseCategoryTab, changeExpenseAmountColumn, handleExpenseCellChange,
  handleExpenseCellBlur, addManualExpenseRow, deleteExpenseRow,
  resetExpensesLocalUI, clearExpensesData, saveExpensesData,
  exportExpensesToCSV, renderExpensesTab
} from './expenses.js';
import {
  registerAdminCallbacks, renderEventHub, switchAdminTab,
  openDetailFromProfitLoss, returnToProfitLossFromDetail,
  renderAdminView, renderProfitLossSection, renderSettlementTab,
  saveEventInfo, deleteCurrentEvent, closeDeleteEventModal, confirmDeleteCurrentEvent,
  setScheduleViewMode, selectCalendarDate, updateDateQuantitySubmitState,
  saveDateQuantity, toggleStaffPerDiem, addTodoItem, deleteTodoItem,
  updateAssignStaffFormState, handleAssignRoleChange, updateRateSelectOptions,
  applyRatePreset, onCustomRateInput, assignStaffToDate, updateAssignedStaffPay,
  removeAssignedStaff, closeDirectorDeleteModal, confirmDirectorDelete,
  toggleStaffTaxDeduction, exportAllEventDataToCSV, exportSingleEventFromHubToCSV,
  exportAllHubEventsToCSV, updateAdminEditNextDayBadge, openAdminEditLogModal,
  closeAdminEditLogModal, saveAdminEditedWorkLog, deleteWorkLogByAdmin
} from './admin.js';
import {
  registerStaffCallbacks, switchStaffDirectorTab, setStaffViewMode,
  addTodoByDirector, startEditTodoByDirector, cancelEditTodoByDirector,
  saveEditTodoByDirector, deleteTodoByDirector, renderStaffView, renderStaffMyLogs,
  handleStaffSelect, openChangeCurrentStaffPwModal, closeStaffAuthModal,
  submitStaffPasswordModal, selectStaffWorkDate, toggleInlineCalendarSaveBtn,
  saveInlineCalendarQuantity, toggleDirectorTempFields, toggleStaffExpenseFields,
  applyDirectorTempRatePreset, onDirectorTempRateInput, updateDirectorTempFormState,
  updateDirectorQtySubmitState, saveStaffDirectorQuantity, addTempStaffByDirector,
  removeTempStaffByDirector, updateWorklogSubmitButtonState, updateWorkTimePreview,
  saveStaffWorkLog, deleteMyWorkLog
} from './staff.js';

// =========================================================================
// 미리보기/샌드박스 오류 팝업 방어
// =========================================================================
function isIgnorablePreviewError(msg) {
  const text = String(msg || '');
  return /firebase|firestore|googleapis|gstatic|auth\/|permission-denied|indexeddb|webchannel|network-request-failed|securityerror/i.test(text);
}

window.addEventListener('error', (event) => {
  const msg = event?.message || event?.error?.message || '';
  if (isIgnorablePreviewError(msg)) {
    event.preventDefault?.();
    console.warn('[미리보기 안전 가드]', msg);
  }
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event?.reason;
  const msg = (reason && (reason.message || reason.code || String(reason))) || '';
  if (isIgnorablePreviewError(msg)) {
    event.preventDefault?.();
    console.warn('[미리보기 비동기 가드]', msg);
  }
});

// =========================================================================
// 임시 초안 초기화 및 미저장 변경사항 이탈 보호
// =========================================================================
function resetTempDraftsForEventSwitch() {
  detachDetailListeners();
  resetOrdersLocalUI();
  resetExpensesLocalUI();
  state.ordersDraftEventId = null;
  state.expensesDraftEventId = null;
  state.expensesActiveCategory = 'materials';
  state.staffSelectedDate = '';
  state.returnToProfitLoss = false;
  state.editingDirectorTodoDate = null;
  state.editingDirectorTodoId = null;
  runtime.lastOwnOrdersUpdatedAt = null;
  runtime.lastOwnExpensesUpdatedAt = null;
  runtime.lastOwnOrdersClearedEventId = null;
  runtime.lastOwnExpensesClearedEventId = null;
  runtime.pendingDirectorDelete = null;
  setElementVisible('director-delete-confirm-modal', false, ['flex']);
}

function getUnsavedDirtyFlags(scope = 'all') {
  if (state.screenStep !== 'workspace') return { orders: false, expenses: false };
  const orders = (scope === 'all' || scope === 'orders') && Boolean(state.ordersDirty && hasOrdersDraft());
  const expenses = (scope === 'all' || scope === 'expenses') && Boolean(state.expensesDirty);
  return { orders, expenses };
}

function hasUnsavedDraftChanges(scope = 'all') {
  const flags = getUnsavedDirtyFlags(scope);
  return flags.orders || flags.expenses;
}

function setUnsavedModalBusy(busy) {
  runtime.isSavingBeforeLeave = busy;
  const cancelBtn = document.getElementById('unsaved-cancel-btn');
  const discardBtn = document.getElementById('unsaved-discard-btn');
  const saveBtn = document.getElementById('unsaved-save-btn');
  const saveText = document.getElementById('unsaved-save-btn-text');
  if (cancelBtn) cancelBtn.disabled = busy;
  if (discardBtn) discardBtn.disabled = busy;
  if (saveBtn) saveBtn.disabled = busy;
  if (saveText) saveText.textContent = busy ? '저장 중...' : '저장하고 이동';
}

function discardUnsavedScopeDrafts(scope = 'all') {
  if (scope === 'all' || scope === 'orders') {
    if (state.ordersDirty) {
      resetOrdersLocalUI();
      state.ordersDraftEventId = null;
    }
  }
  if (scope === 'all' || scope === 'expenses') {
    if (state.expensesDirty) {
      resetExpensesLocalUI();
      state.expensesDraftEventId = null;
    }
  }
}

function guardUnsavedDraftChanges(actionFn, onCancelFn = null, scope = 'all') {
  const flags = getUnsavedDirtyFlags(scope);
  if (!flags.orders && !flags.expenses) { actionFn(); return; }
  runtime.pendingDiscardAction = { actionFn, onCancelFn, scope, flags };
  const labels = [];
  if (flags.orders) labels.push('발주내역');
  if (flags.expenses) labels.push('지출내역');
  const labelText = labels.join(' 및 ');
  const titleEl = document.getElementById('unsaved-changes-title');
  if (titleEl) titleEl.textContent = `저장하지 않은 ${labelText} 변경 내용`;
  const descEl = document.getElementById('unsaved-changes-desc');
  if (descEl) descEl.textContent = `저장하지 않은 ${labelText} 수정 내용이 있습니다. 저장한 뒤 이동하시겠습니까?`;
  setUnsavedModalBusy(false);
  setElementVisible('unsaved-changes-modal', true, ['flex']);
}

function cancelDiscardUnsavedChanges() {
  if (runtime.isSavingBeforeLeave) return;
  setElementVisible('unsaved-changes-modal', false, ['flex']);
  const cancelFn = runtime.pendingDiscardAction?.onCancelFn;
  runtime.pendingDiscardAction = null;
  if (typeof cancelFn === 'function') cancelFn();
}

function confirmDiscardUnsavedChanges() {
  if (runtime.isSavingBeforeLeave) return;
  const pending = runtime.pendingDiscardAction;
  runtime.pendingDiscardAction = null;
  setElementVisible('unsaved-changes-modal', false, ['flex']);
  discardUnsavedScopeDrafts(pending?.scope || 'all');
  if (typeof pending?.actionFn === 'function') pending.actionFn();
}

async function confirmSaveAndNavigate() {
  if (runtime.isSavingBeforeLeave) return;
  const pending = runtime.pendingDiscardAction;
  if (!pending) {
    setElementVisible('unsaved-changes-modal', false, ['flex']);
    return;
  }
  const needSaveOrders = Boolean(pending.flags?.orders && state.ordersDirty && hasOrdersDraft());
  const needSaveExpenses = Boolean(pending.flags?.expenses && state.expensesDirty);

  setUnsavedModalBusy(true);
  try {
    if (needSaveOrders) {
      const ok = await saveOrdersData();
      if (!ok) {
        setElementVisible('unsaved-changes-modal', false, ['flex']);
        runtime.pendingDiscardAction = null;
        if (typeof pending.onCancelFn === 'function') pending.onCancelFn();
        return;
      }
    }
    if (needSaveExpenses) {
      const ok = await saveExpensesData();
      if (!ok) {
        setElementVisible('unsaved-changes-modal', false, ['flex']);
        runtime.pendingDiscardAction = null;
        if (typeof pending.onCancelFn === 'function') pending.onCancelFn();
        return;
      }
    }
    runtime.pendingDiscardAction = null;
    setElementVisible('unsaved-changes-modal', false, ['flex']);
    if (typeof pending.actionFn === 'function') pending.actionFn();
  } finally {
    setUnsavedModalBusy(false);
  }
}

try {
  window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedDraftChanges()) { e.preventDefault(); e.returnValue = ''; }
  });
} catch (e) {}

// =========================================================================
// 메인 렌더링 컨트롤러 및 네비게이션
// =========================================================================
function renderApp() {
  const loadingEl = document.getElementById('loading-screen');
  const headerEl = document.getElementById('global-header');
  const landingEl = document.getElementById('landing-view');
  const hubEl = document.getElementById('event-hub-view');
  const adminEl = document.getElementById('admin-view');
  const staffEl = document.getElementById('staff-view');

  if (!runtime.initialLoadDone) {
    setElementVisible(loadingEl, true, ['flex']);
    [headerEl, landingEl, hubEl, adminEl, staffEl].forEach(el => el.classList.add('hidden'));
    return;
  }

  setElementVisible(loadingEl, false, ['flex']);

  const selector = document.getElementById('event-selector');
  const selectorSig = state.events.map(ev => `${ev.id}\u0001${ev.eventName || ''}\u0001${ev.clientName || ''}`).join('\u0002');
  if (selectorSig !== runtime.lastEventSelectorSig) {
    runtime.lastEventSelectorSig = selectorSig;
    selector.innerHTML = `<option value="">-- 행사를 선택하세요 --</option>` +
      state.events.map(ev => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.eventName)} (${escapeHtml(ev.clientName)})</option>`).join('');
  }
  selector.value = state.selectedEventId || '';

  const headerNewBtn = document.getElementById('header-new-event-btn');
  const headerSyncBtn = document.getElementById('header-cloud-sync-btn');
  const modeAdminBtn = document.getElementById('mode-admin-btn');
  const modeStaffBtn = document.getElementById('mode-staff-btn');
  if (state.mode === 'admin') {
    headerNewBtn.classList.remove('hidden');
    setElementVisible(headerSyncBtn, true, ['flex']);
    modeAdminBtn.className = 'flex-1 md:flex-initial px-3 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition flex items-center justify-center gap-1.5 bg-white text-blue-600 shadow-sm';
    modeStaffBtn.className = 'flex-1 md:flex-initial px-3 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition flex items-center justify-center gap-1.5 text-slate-600 hover:text-slate-900';
  } else {
    headerNewBtn.classList.add('hidden');
    setElementVisible(headerSyncBtn, false, ['flex']);
    modeStaffBtn.className = 'flex-1 md:flex-initial px-3 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition flex items-center justify-center gap-1.5 bg-white text-emerald-600 shadow-sm';
    modeAdminBtn.className = 'flex-1 md:flex-initial px-3 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition flex items-center justify-center gap-1.5 text-slate-600 hover:text-slate-900';
  }

  headerEl.classList.toggle('hidden', state.screenStep === 'landing');
  landingEl.classList.toggle('hidden', state.screenStep !== 'landing');
  hubEl.classList.toggle('hidden', state.screenStep !== 'hub');
  adminEl.classList.toggle('hidden', !(state.screenStep === 'workspace' && state.mode === 'admin'));
  staffEl.classList.toggle('hidden', !(state.screenStep === 'workspace' && state.mode === 'staff'));

  if (state.screenStep === 'hub') renderEventHub();
  else if (state.screenStep === 'workspace') {
    if (state.mode === 'admin') renderAdminView();
    else renderStaffView();
  }
}

function goToLanding() {
  guardUnsavedDraftChanges(() => {
    detachLogsListener();
    resetTempDraftsForEventSwitch();
    closeAllModals();
    state.adminAuthenticated = false;
    state.authenticatedStaffName = '';
    state.pendingStaffName = '';
    state.staffSelectedDate = '';
    state.selectedEventId = null;
    state.pendingRemoteRefresh = false;
    setElementVisible('sync-pending-banner', false, ['flex']);
    state.screenStep = 'landing';
    parkSharedModules();
    renderApp();
  });
}

function selectRole(role) {
  if (role === 'admin' && !state.adminAuthenticated) {
    resetPasswordField('admin-password-input', 'admin-password-eye');
    setElementVisible('admin-auth-modal', true, ['flex']);
    setTimeout(() => document.getElementById('admin-password-input')?.focus(), 50);
    return;
  }
  guardUnsavedDraftChanges(() => {
    detachLogsListener();
    resetTempDraftsForEventSwitch();
    state.mode = role;
    state.staffDirectorTab = 'work';
    state.screenStep = 'hub';
    parkSharedModules();
    renderApp();
  });
}

function backToEventHub() {
  guardUnsavedDraftChanges(() => {
    detachLogsListener();
    resetTempDraftsForEventSwitch();
    state.screenStep = 'hub';
    parkSharedModules();
    renderApp();
  });
}

function openSelectedEvent(eventId) {
  if (!eventId) return;
  if (state.selectedEventId !== eventId) resetTempDraftsForEventSwitch();
  state.selectedEventId = eventId;
  state.adminTab = 'info';
  state.staffDirectorTab = 'work';
  state.scheduleViewMode = 'auto';
  state.staffViewMode = 'auto';
  state.calendarSelectedDate = '';
  state.staffSelectedDate = '';
  state.returnToProfitLoss = false;
  state.pendingRemoteRefresh = false;
  setElementVisible('sync-pending-banner', false, ['flex']);
  state.screenStep = 'workspace';
  subscribeLogs(eventId);
  renderApp();
}

function handleEventChange(eventId) {
  if (!eventId || eventId === state.selectedEventId) return;
  const prevEventId = state.selectedEventId || '';
  guardUnsavedDraftChanges(
    () => openSelectedEvent(eventId),
    () => { const sel = document.getElementById('event-selector'); if (sel) sel.value = prevEventId; }
  );
}

function applyPendingRemoteRefresh() {
  state.pendingRemoteRefresh = false;
  setElementVisible('sync-pending-banner', false, ['flex']);
  renderApp();
  showToast('최신 데이터가 화면에 반영되었습니다.');
}

async function copyShareLink() {
  let currentUrl = '';
  try { currentUrl = window.location.href; } catch (e) { currentUrl = ''; }
  const shareText = `[Imyoo Studio 행사 준비 및 인력관리 시스템]\n접속 주소: ${currentUrl}\n※ 접속 후 [스태프 모드]를 선택하고 본인 성명을 선택해 출퇴근 시간과 경비 내역을 입력해 주세요.`;
  const tempInput = document.createElement('textarea');
  tempInput.value = shareText;
  tempInput.style.position = 'fixed';
  tempInput.style.opacity = '0';
  document.body.appendChild(tempInput);
  tempInput.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
  document.body.removeChild(tempInput);
  if (copied) {
    showToast('공유 링크와 안내 문구가 클립보드에 복사되었습니다!');
    return;
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(shareText);
      showToast('공유 링크와 안내 문구가 클립보드에 복사되었습니다!');
      return;
    } catch (e) {}
  }
  showToast('링크 복사에 실패했습니다. 브라우저 주소를 복사해 주세요.', 'error');
}

// =========================================================================
// 관리자 비밀번호 인증/변경 & 스태프 PW 관리 모달
// =========================================================================
function closeAdminAuthModal() { setElementVisible('admin-auth-modal', false, ['flex']); }

function verifyAdminPassword(e) {
  e.preventDefault();
  const inputPw = document.getElementById('admin-password-input').value.trim();
  if (!/^\d{6}$/.test(inputPw)) { showToast('비밀번호는 숫자 6자리로 입력해 주세요.', 'warning'); return; }
  if (inputPw === state.adminPassword) {
    state.adminAuthenticated = true;
    closeAdminAuthModal();
    showToast('관리자 인증이 완료되었습니다.');
    guardUnsavedDraftChanges(() => {
      detachLogsListener();
      resetTempDraftsForEventSwitch();
      state.mode = 'admin';
      state.screenStep = 'hub';
      parkSharedModules();
      renderApp();
    });
  } else {
    showToast('관리자 비밀번호가 일치하지 않습니다.', 'error');
    document.getElementById('admin-password-input').select();
  }
}

function openChangeAdminPwModal() {
  if (!requireAdminAuth()) return;
  resetPasswordField('new-admin-pw-input', 'new-admin-pw-eye');
  resetPasswordField('new-admin-pw-confirm-input', 'new-admin-pw-confirm-eye');
  setElementVisible('admin-change-pw-modal', true, ['flex']);
  setTimeout(() => document.getElementById('new-admin-pw-input')?.focus(), 50);
}

function closeChangeAdminPwModal() { setElementVisible('admin-change-pw-modal', false, ['flex']); }

async function saveNewAdminPassword(e) {
  e.preventDefault();
  if (!requireAdminAuth()) return;
  const newPw = (document.getElementById('new-admin-pw-input')?.value || '').trim();
  const confirmPw = (document.getElementById('new-admin-pw-confirm-input')?.value || '').trim();
  if (!/^\d{6}$/.test(newPw)) { showToast('새 비밀번호는 숫자 6자리로 입력해 주세요.', 'warning'); return; }
  if (newPw !== confirmPw) {
    showToast('입력한 두 비밀번호가 일치하지 않습니다.', 'error');
    document.getElementById('new-admin-pw-confirm-input')?.focus();
    return;
  }
  try {
    if (isCloudConnected()) {
      await runLocalCloudWrite(() =>
        runtime.fsMod.setDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'admin'), { password: newPw, updatedAt: Date.now() })
      );
    }
    state.adminPassword = newPw;
    closeChangeAdminPwModal();
    showToast('관리자 비밀번호가 변경되었습니다.');
  } catch (err) {
    console.warn(err);
    showToast('비밀번호 저장 중 오류가 발생했습니다.', 'error');
  }
}

function togglePasswordFieldVisibility(inputId, iconId) {
  const inputEl = document.getElementById(inputId);
  const iconEl = document.getElementById(iconId);
  if (!inputEl) return;
  const isHidden = inputEl.type === 'password';
  inputEl.type = isHidden ? 'text' : 'password';
  if (iconEl) iconEl.className = isHidden ? 'fa-solid fa-eye-slash text-sm' : 'fa-solid fa-eye text-sm';
}

function openAdminStaffPwModal() {
  if (!requireAdminAuth()) return;
  const searchInput = document.getElementById('staff-pw-search-input');
  if (searchInput) searchInput.value = '';
  renderAdminStaffPasswordsModalList();
  setElementVisible('admin-staff-pw-modal', true, ['flex']);
}

function closeAdminStaffPwModal() { setElementVisible('admin-staff-pw-modal', false, ['flex']); }

function renderAdminStaffPasswordsModalList() {
  const listEl = document.getElementById('admin-staff-pw-modal-list');
  if (!listEl) return;
  const keyword = (document.getElementById('staff-pw-search-input')?.value || '').trim().toLowerCase();
  const allStaffNames = new Set(Object.keys(state.staffPasswords || {}));
  state.events.forEach(ev => Object.values(ev.staffByDate || {}).forEach(list => (list || []).forEach(st => { if (st.name) allStaffNames.add(st.name); })));

  const filteredNames = Array.from(allStaffNames)
    .filter(n => !keyword || n.toLowerCase().includes(keyword))
    .sort((a, b) => a.localeCompare(b, 'ko'));

  if (filteredNames.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-slate-400 col-span-full py-8 text-center">일치하는 스태프 정보가 없습니다.</p>`;
    return;
  }

  listEl.innerHTML = filteredNames.map(name => {
    const pw = state.staffPasswords[name];
    return `
      <div class="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-3 text-xs">
        <div class="min-w-0">
          <div class="font-bold text-slate-900 truncate">${escapeHtml(name)}</div>
          <div class="font-mono font-bold mt-0.5 ${pw ? 'text-indigo-600' : 'text-slate-400'}">${pw ? `비밀번호: ${escapeHtml(pw)}` : '미설정 (최초 접속 대기)'}</div>
        </div>
        ${pw
          ? `<button type="button" data-reset-staff-name="${escapeHtml(name)}" onclick="resetStaffPasswordByAdmin(this.dataset.resetStaffName)" class="px-3 py-1.5 bg-white hover:bg-red-50 text-red-600 border border-red-200 rounded-lg font-bold transition shrink-0">초기화</button>`
          : `<span class="text-[11px] text-slate-400 shrink-0">대기 중</span>`}
      </div>`;
  }).join('');
}

async function resetStaffPasswordByAdmin(staffName) {
  if (!state.adminAuthenticated || !staffName) return;
  try {
    const updated = { ...(state.staffPasswords || {}) };
    delete updated[staffName];
    if (isCloudConnected()) {
      await runLocalCloudWrite(() =>
        runtime.fsMod.setDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'staffPasswords'), { passwords: updated, updatedAt: Date.now() })
      );
    }
    state.staffPasswords = updated;
    showToast(`${staffName}님의 비밀번호가 초기화되었습니다.`);
    renderAdminStaffPasswordsModalList();
  } catch (err) {
    console.warn(err);
    showToast('비밀번호 초기화 중 오류가 발생했습니다.', 'error');
  }
}

// =========================================================================
// 새 행사 등록 모달
// =========================================================================
function updateNewEventRevenueState() {
  const revInput = document.getElementById('new-revenue');
  const hintEl = document.getElementById('new-revenue-auto-hint');
  if (!revInput) return;
  const preview = {
    prepStartDate: document.getElementById('new-prepStartDate')?.value || '',
    prepEndDate: document.getElementById('new-prepEndDate')?.value || '',
    eventStartDate: document.getElementById('new-eventStartDate')?.value || '',
    eventEndDate: document.getElementById('new-eventEndDate')?.value || ''
  };
  const isLong = getAllEventDates(preview).length >= 15;
  if (isLong) {
    if (!revInput.disabled) revInput.dataset.manualValue = revInput.value || '';
    revInput.value = '0';
    revInput.disabled = true;
  } else if (revInput.disabled) {
    revInput.disabled = false;
    revInput.value = revInput.dataset.manualValue || '';
  }
  hintEl?.classList.toggle('hidden', !isLong);
}

function openNewEventModal() {
  if (!requireAdminAuth()) return;
  guardUnsavedDraftChanges(
    () => {
      if (isViewingOrdersTab() && state.ordersDraftEventId === null) renderOrdersTab();
      if (isViewingExpensesTab() && state.expensesDraftEventId === null) renderExpensesTab();
      const form = document.getElementById('new-event-form');
      if (form) form.reset();
      const revInput = document.getElementById('new-revenue');
      if (revInput) {
        revInput.disabled = false;
        revInput.value = '';
        revInput.dataset.manualValue = '';
      }
      document.getElementById('new-revenue-auto-hint')?.classList.add('hidden');
      setElementVisible('new-event-modal', true, ['flex']);
      setTimeout(() => document.getElementById('new-clientName')?.focus(), 50);
    },
    null,
    'all'
  );
}

function closeNewEventModal() { setElementVisible('new-event-modal', false, ['flex']); }

async function createNewEvent(e) {
  e.preventDefault();
  if (!requireAdminAuth()) return;
  const prepStart = document.getElementById('new-prepStartDate').value;
  const prepEnd = document.getElementById('new-prepEndDate').value;
  const eventStart = document.getElementById('new-eventStartDate').value;
  const eventEnd = document.getElementById('new-eventEndDate').value;
  const dateErr = validateEventDateRanges(prepStart, prepEnd, eventStart, eventEnd);
  if (dateErr) { showToast(dateErr, 'warning'); return; }

  const isLong = getAllEventDates({
    prepStartDate: prepStart,
    prepEndDate: prepEnd,
    eventStartDate: eventStart,
    eventEndDate: eventEnd
  }).length >= 15;

  const payload = {
    clientName: document.getElementById('new-clientName').value.trim(),
    eventName: document.getElementById('new-eventName').value.trim(),
    location: document.getElementById('new-location').value.trim(),
    prepStartDate: prepStart,
    prepEndDate: prepEnd,
    eventStartDate: eventStart,
    eventEndDate: eventEnd,
    revenue: isLong ? 0 : parseFormattedNumber(document.getElementById('new-revenue').value),
    depositDate: document.getElementById('new-depositDate').value,
    accountHolder: document.getElementById('new-accountHolder').value.trim(),
    todosByDate: {},
    staffByDate: {},
    ordersSummary: null,
    expensesSummary: null,
    createdAt: Date.now()
  };

  try {
    let newId = '';
    if (isCloudConnected()) {
      const docRef = await runLocalCloudWrite(() =>
        runtime.fsMod.addDoc(runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', 'events'), payload)
      );
      newId = docRef.id;
      notifyCloudDataUpdated();
    } else {
      newId = 'local_ev_' + Date.now();
      state.events = sortEventsList([{ id: newId, ...payload }, ...state.events]);
      localWorkLogsByEvent.set(newId, []);
      notifyLocalDataChanged(newId);
    }
    resetTempDraftsForEventSwitch();
    state.selectedEventId = newId;
    state.mode = 'admin';
    state.adminTab = 'info';
    state.scheduleViewMode = 'auto';
    state.staffViewMode = 'auto';
    state.calendarSelectedDate = '';
    state.screenStep = 'workspace';
    subscribeLogs(newId);
    closeNewEventModal();
    e.target.reset();
    updateNewEventRevenueState();
    showToast(isLong ? '새 행사(부케 배달 15일+)가 등록되었습니다. 수량 입력 시 매출액이 자동 산정됩니다.' : '새 행사가 등록되었습니다.');
    renderApp();
  } catch (err) {
    console.warn(err);
    showToast('행사 생성 중 오류가 발생했습니다.', 'error');
  }
}

// =========================================================================
// 전역 이벤트 위임 1회 등록 (날짜 입력 보정 + 발주·지출 테이블 + 동기화 복귀)
// =========================================================================
function setupGlobalEventDelegation() {
  document.addEventListener('focusout', () => {
    if (!state.pendingRemoteRefresh) return;
    setTimeout(() => {
      if (state.pendingRemoteRefresh && !isUserActivelyEditingForm()) {
        state.pendingRemoteRefresh = false;
        setElementVisible('sync-pending-banner', false, ['flex']);
        renderApp();
      }
    }, 250);
  });

  const resetDateBuf = (target) => {
    if (target && target.tagName === 'INPUT' && target.type === 'date') {
      dateInputTypingState.set(target, { buffer: '', lastTime: 0 });
    }
  };
  document.addEventListener('focusin', (e) => resetDateBuf(e.target));
  document.addEventListener('click', (e) => resetDateBuf(e.target));
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!el || el.tagName !== 'INPUT' || el.type !== 'date') return;
    const now = Date.now();
    const st = dateInputTypingState.get(el) || { buffer: '', lastTime: 0 };
    if (now - st.lastTime > 1500) st.buffer = '';
    st.lastTime = now;

    if (/^[0-9]$/.test(e.key)) {
      st.buffer += e.key;
      if (st.buffer.length === 4) {
        st.buffer = '';
        setTimeout(() => {
          try {
            el.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, which: 39, bubbles: true
            }));
          } catch (err) {}
        }, 0);
      }
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      st.buffer = st.buffer.slice(0, -1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab') {
      st.buffer = '';
    }
    dateInputTypingState.set(el, st);
  });
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el || el.tagName !== 'INPUT' || el.type !== 'date' || !el.value) return;
    const parts = el.value.split('-');
    if (parts[0] && parts[0].length > 4) {
      parts[0] = parts[0].slice(0, 4);
      el.value = parts.join('-');
    }
  });

  const dateChipsEl = document.getElementById('orders-date-picker-chips');
  dateChipsEl?.addEventListener('click', (e) => {
    const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('button[data-date]') : null;
    if (btn) toggleOrderDateColumn(btn.dataset.date);
  });

  const ordersWrap = document.getElementById('orders-table-wrapper');
  if (ordersWrap) {
    ordersWrap.addEventListener('input', (e) => {
      const el = e.target;
      if (!el || !el.dataset) return;
      if (el.dataset.ordCell !== undefined) {
        handleOrderCellChange(el.dataset.rowId, Number(el.dataset.colIdx), el.value);
      } else if (el.dataset.ordDaily !== undefined) {
        handleOrderDailyQtyChange(el.dataset.rowId, el.dataset.date, el.value);
      }
    });
    ordersWrap.addEventListener('focusout', (e) => {
      const el = e.target;
      if (el && el.dataset && el.dataset.ordCell !== undefined) {
        handleOrderCellBlur(el.dataset.rowId, Number(el.dataset.colIdx), el);
      }
    });
    ordersWrap.addEventListener('click', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const delBtn = e.target.closest('button[data-ord-delete]');
      if (delBtn) {
        deleteOrderRow(delBtn.dataset.rowId);
        return;
      }
      const rmDateBtn = e.target.closest('button[data-ord-remove-date]');
      if (rmDateBtn) {
        toggleOrderDateColumn(rmDateBtn.dataset.date);
      }
    });
  }

  const expWrap = document.getElementById('expenses-table-wrapper');
  if (expWrap) {
    expWrap.addEventListener('input', (e) => {
      const el = e.target;
      if (el && el.dataset && el.dataset.expCell !== undefined) {
        el.title = el.value;
        handleExpenseCellChange(el.dataset.rowId, Number(el.dataset.colIdx), el.value);
      }
    });
    expWrap.addEventListener('focusout', (e) => {
      const el = e.target;
      if (el && el.dataset && el.dataset.expCell !== undefined) {
        handleExpenseCellBlur(Number(el.dataset.colIdx));
      }
    });
    expWrap.addEventListener('click', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const delBtn = e.target.closest('button[data-exp-delete]');
      if (delBtn) {
        deleteExpenseRow(delBtn.dataset.rowId);
      }
    });
  }
}

// =========================================================================
// HTML 인라인 핸들러용 window 전역 바인딩
// =========================================================================
Object.assign(window, {
  parseFormattedNumber,
  formatCurrencyInput,
  applyPendingRemoteRefresh,
  goToLanding,
  selectRole,
  backToEventHub,
  openEventFromHub: openSelectedEvent,
  handleEventChange,
  copyShareLink,

  // 미저장 변경 모달
  cancelDiscardUnsavedChanges,
  confirmDiscardUnsavedChanges,
  confirmSaveAndNavigate,

  // 비밀번호 & 새 행사 모달
  closeAdminAuthModal,
  verifyAdminPassword,
  openChangeAdminPwModal,
  closeChangeAdminPwModal,
  saveNewAdminPassword,
  togglePasswordFieldVisibility,
  openAdminStaffPwModal,
  closeAdminStaffPwModal,
  renderAdminStaffPasswordsModalList,
  resetStaffPasswordByAdmin,
  updateNewEventRevenueState,
  openNewEventModal,
  closeNewEventModal,
  createNewEvent,

  // 관리자 대시보드·일정·정산·손익·CSV
  switchAdminTab,
  openDetailFromProfitLoss,
  returnToProfitLossFromDetail,
  saveEventInfo,
  deleteCurrentEvent,
  closeDeleteEventModal,
  confirmDeleteCurrentEvent,
  setScheduleViewMode,
  selectCalendarDate,
  updateDateQuantitySubmitState,
  saveDateQuantity,
  toggleStaffPerDiem,
  addTodoItem,
  deleteTodoItem,
  updateAssignStaffFormState,
  handleAssignRoleChange,
  updateRateSelectOptions,
  applyRatePreset,
  onCustomRateInput,
  assignStaffToDate,
  updateAssignedStaffPay,
  removeAssignedStaff,
  closeDirectorDeleteModal,
  confirmDirectorDelete,
  toggleStaffTaxDeduction,
  exportAllEventDataToCSV,
  exportSingleEventFromHubToCSV,
  exportAllHubEventsToCSV,
  updateAdminEditNextDayBadge,
  openAdminEditLogModal,
  closeAdminEditLogModal,
  saveAdminEditedWorkLog,
  deleteWorkLogByAdmin,

  // 발주내역
  toggleOrdersImportPanel,
  handleOrdersExcelFile,
  handleOrdersSheetChange,
  updateOrdersHeaderPreview,
  importOrdersFromSelectedRange,
  addCustomOrderDateColumn,
  clearAllSelectedOrderDates,
  handleOrdersSearch,
  addManualOrderRow,
  clearOrdersData,
  saveOrdersData,
  exportOrdersToCSV,

  // 지출내역
  toggleExpensesImportPanel,
  updateExpensesFilterCriteriaPreview,
  handleExpensesExcelFile,
  importFilteredExpensesFromWorkbook,
  switchExpenseCategoryTab,
  changeExpenseAmountColumn,
  addManualExpenseRow,
  clearExpensesData,
  saveExpensesData,
  exportExpensesToCSV,

  // 스태프 모드 & 디렉터 할 일 관리
  switchStaffDirectorTab,
  setStaffViewMode,
  handleStaffSelect,
  openChangeCurrentStaffPwModal,
  closeStaffAuthModal,
  submitStaffPasswordModal,
  selectStaffWorkDate,
  toggleInlineCalendarSaveBtn,
  saveInlineCalendarQuantity,
  toggleDirectorTempFields,
  toggleStaffExpenseFields,
  applyDirectorTempRatePreset,
  onDirectorTempRateInput,
  updateDirectorTempFormState,
  updateDirectorQtySubmitState,
  saveStaffDirectorQuantity,
  addTempStaffByDirector,
  removeTempStaffByDirector,
  updateWorklogSubmitButtonState,
  updateWorkTimePreview,
  saveStaffWorkLog,
  deleteMyWorkLog,
  addTodoByDirector,
  startEditTodoByDirector,
  cancelEditTodoByDirector,
  saveEditTodoByDirector,
  deleteTodoByDirector,

  // 클라우드 양방향 동기화 및 로컬 백업/복원
  openCloudSyncModal,
  closeCloudSyncModal,
  runCloudTwoWaySync,
  exportLocalBackupJson,
  handleBackupRestoreFile,
  cancelBackupRestorePreview,
  confirmRestoreFromBackup
});

window.__IMYOO_APP_READY__ = true;

// =========================================================================
// 모듈 콜백 연결 및 앱 부트스트랩
// =========================================================================
function bootstrapApp() {
  try {
    registerFirebaseCallbacks({
      renderApp,
      renderSettlementTab,
      renderProfitLossSection,
      renderStaffMyLogs,
      buildOrdersSummary,
      buildExpensesSummary,
      renderOrdersTab,
      renderExpensesTab,
      renderAdminStaffPasswordsModalList,
      onCloudDataUpdated: notifyCloudDataUpdated,
      onLocalDataChanged: notifyLocalDataChanged
    });
    registerAdminCallbacks({
      renderApp,
      backToEventHub,
      guardUnsavedDraftChanges,
      resetTempDraftsForEventSwitch
    });
    registerStaffCallbacks({
      backToEventHub,
      guardUnsavedDraftChanges
    });
    populate24HourTimeSelects();
    setupGlobalEventDelegation();
    initSyncManager({ renderApp, reconnectFirebase });
    renderApp();
    initApp();
  } catch (err) {
    console.warn('초기화 경고:', err?.message || err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapApp, { once: true });
} else {
  bootstrapApp();
}