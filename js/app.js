// =========================================================================
// Imyoo Studio 행사 준비 및 인력관리 시스템 - js/app.js (1단계 분리용)
// 기존 index_3.html <script> 태그 내부 코드 전체를 그대로 옮긴 파일입니다.
// =========================================================================
(() => {
  'use strict';

  const fallbackFirebaseConfig = {
    apiKey: "AIzaSyDvE9gAeRD5uCYdDkR379t8TnU-OVkOp8s",
    authDomain: "imyoo-studio-event-1643c.firebaseapp.com",
    projectId: "imyoo-studio-event-1643c",
    storageBucket: "imyoo-studio-event-1643c.firebasestorage.app",
    messagingSenderId: "183427770770",
    appId: "1:183427770770:web:2046021c6ffadbe9b2794b",
    measurementId: "G-24EL05YD02"
  };

  const rawAppId = typeof __app_id !== 'undefined' && __app_id ? String(__app_id) : 'imyoo-studio-project-pro';
  const appId = rawAppId.replace(/\//g, '_');

  let fsMod = null, app = null, auth = null, db = null, currentUser = null, isLocalPreviewMode = false;
  let unsubscribeEvents = null, unsubscribeAdminPw = null, unsubscribeStaffPw = null, unsubscribeLogs = null;
  let unsubscribeOrdersDoc = null, unsubscribeExpensesDoc = null;
  let ordersSubscribedEventId = null, expensesSubscribedEventId = null;

  const localOrdersDocs = new Map();
  const localExpensesDocs = new Map();
  const localWorkLogsByEvent = new Map();
  const eventDatesCache = new Map();

  const EXPENSE_FIELDS = ['transport', 'taxi', 'meal', 'snack', 'lodging', 'etc'];
  const RATE_OPTIONS = {
    '디렉팅 수당': [
      { label: '정규모 (700,000원)', value: 700000 },
      { label: '소규모 (500,000원)', value: 500000 },
      { label: '1회 산정 완료 (0원)', value: 0 }
    ],
    '일당': [
      { label: '100,000원', value: 100000 },
      { label: '150,000원', value: 150000 },
      { label: '200,000원', value: 200000 },
      { label: '500,000원', value: 500000 },
      { label: '700,000원', value: 700000 }
    ],
    '수준별 일급': [
      { label: '초급 (150,000원)', value: 150000 },
      { label: '중급 (200,000원)', value: 200000 },
      { label: '고급 (250,000원)', value: 250000 },
      { label: '수석 (300,000원)', value: 300000 }
    ],
    '시급': [
      { label: '13,000원 / 시간', value: 13000 },
      { label: '15,000원 / 시간', value: 15000 }
    ]
  };

  function createEmptyExpenseCategory() {
    return { sheetName: '', headers: [], rows: [], amountColIdx: -1, filterSummary: '', missingFilterCols: [] };
  }

  function createSampleEventPayload() {
    return {
      clientName: '전주시청 문화예술과',
      eventName: '2026 전주 전통문화 페스티벌 (샘플)',
      location: '전주',
      prepStartDate: '2026-05-14',
      prepEndDate: '2026-05-14',
      eventStartDate: '2026-05-15',
      eventEndDate: '2026-05-16',
      revenue: 25000000,
      depositDate: '2026-05-25',
      accountHolder: '(주)임유스튜디오',
      todosByDate: {
        '2026-05-14': [
          { id: 't1', text: '무대 음향/조명 반입 및 리허설 세팅' },
          { id: 't2', text: '현장 운영 부스 및 안내 배너 설치' }
        ],
        '2026-05-15': [{ id: 't3', text: '개막식 VIP 의전 및 무대 큐시트 진행' }],
        '2026-05-16': [{ id: 't4', text: '폐막 공연 운영 및 장비 철수 검수' }]
      },
      staffByDate: {
        '2026-05-14': [
          { id: 's1', name: '김총괄', role: '디렉터', payType: '디렉팅 수당', rate: 700000 },
          { id: 's2', name: '이파트너', role: '파트너', payType: '일당', rate: 200000 }
        ],
        '2026-05-15': [
          { id: 's3', name: '김총괄', role: '디렉터', payType: '디렉팅 수당', rate: 0 },
          { id: 's4', name: '이파트너', role: '파트너', payType: '일당', rate: 200000 },
          { id: 's5', name: '정플라워', role: '플로리스트', payType: '수준별 일급', rate: 200000 },
          { id: 's6', name: '박현장', role: '일용직', payType: '시급', rate: 15000 }
        ],
        '2026-05-16': [
          { id: 's7', name: '김총괄', role: '디렉터', payType: '디렉팅 수당', rate: 0 },
          { id: 's8', name: '박현장', role: '일용직', payType: '시급', rate: 15000 }
        ]
      },
      ordersSummary: null,
      expensesSummary: null,
      createdAt: Date.now()
    };
  }

  const state = {
    screenStep: 'landing',
    mode: 'admin',
    adminTab: 'info',
    staffDirectorTab: 'work',
    scheduleViewMode: 'auto',
    calendarSelectedDate: '',
    staffViewMode: 'auto',
    staffSelectedDate: '',
    adminAuthenticated: false,
    adminPassword: '123456',
    events: [],
    selectedEventId: null,
    workLogs: [],
    staffPasswords: {},
    authenticatedStaffName: '',
    pendingStaffName: '',
    staffAuthMode: 'verify',
    initialWorklogSnapshot: '',
    initialEventInfoSnapshot: '',
    staffExpenseExpanded: false,
    directorTempExpanded: false,
    pendingRemoteRefresh: false,
    returnToProfitLoss: false,
    editingDirectorTodoDate: null,
    editingDirectorTodoId: null,

    ordersWorkbook: null,
    ordersFileName: '',
    ordersSheetAoaCache: new Map(),
    ordersDraft: null,
    ordersDraftEventId: null,
    ordersDirty: false,
    ordersImportPanelOpen: true,
    ordersSearchKeyword: '',
    ordersSelectedDates: [],
    ordersRemoteDoc: null,
    ordersRemoteLoadedEventId: null,
    ordersLoading: false,

    expensesWorkbook: null,
    expensesFileName: '',
    expensesCsvEncoding: '',
    expensesDraft: {
      fileName: '',
      materials: createEmptyExpenseCategory(),
      promotion: createEmptyExpenseCategory(),
      common: createEmptyExpenseCategory(),
      updatedAt: null
    },
    expensesDraftEventId: null,
    expensesDirty: false,
    expensesImportPanelOpen: true,
    expensesActiveCategory: 'materials',
    expenseCategorySums: { materials: 0, promotion: 0, common: 0 },
    expenseCategoryRawSums: { materials: 0, promotion: 0, common: 0 },
    expensesRemoteDoc: null,
    expensesRemoteLoadedEventId: null,
    expensesLoading: false
  };

  // =========================================================================
  // 유틸리티
  // =========================================================================
  function isCloudConnected() {
    return Boolean(db && fsMod && currentUser && !isLocalPreviewMode);
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatCurrency(num) {
    return (Math.round(Number(num) || 0)).toLocaleString('ko-KR') + '원';
  }

  function parseFormattedNumber(val) {
    if (val === null || val === undefined || val === '') return 0;
    return Number(String(val).replace(/[^\d]/g, '')) || 0;
  }
  window.parseFormattedNumber = parseFormattedNumber;

  window.formatCurrencyInput = function(inputEl) {
    if (!inputEl) return;
    const rawDigits = String(inputEl.value || '').replace(/[^\d]/g, '');
    inputEl.value = rawDigits ? Number(rawDigits).toLocaleString('ko-KR') : '';
  };

  function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    const bgClass = type === 'error' ? 'bg-red-600' : type === 'warning' ? 'bg-amber-600' : 'bg-slate-900';
    toast.className = `${bgClass} text-white px-4 py-3 rounded-2xl shadow-lg text-xs sm:text-sm font-semibold pointer-events-auto`;
    toast.textContent = String(message ?? '');
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
  }

  function setElementVisible(elOrId, visible, displayClasses = []) {
    const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
    if (!el) return;
    el.classList.toggle('hidden', !visible);
    displayClasses.forEach(cls => el.classList.toggle(cls, visible));
  }

  function requireAdminAuth() {
    if (!state.adminAuthenticated) {
      showToast('관리자 인증이 필요합니다.', 'error');
      return false;
    }
    return true;
  }

  function getLocalDateStr(dt = new Date()) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }

  function normalizeRoleName(role) {
    return role === '파트너스' ? '파트너' : (role || '파트너');
  }

  function isNonSeoulLocation(location) {
    const trimmed = String(location || '').trim();
    return trimmed !== '' && !trimmed.includes('서울');
  }

  function sortEventsList(list) {
    return list.sort((a, b) => {
      const startA = String(a.eventStartDate || a.prepStartDate || '');
      const startB = String(b.eventStartDate || b.prepStartDate || '');
      return startB.localeCompare(startA) || ((Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    });
  }

  function getAllEventDates(ev) {
    if (!ev) return [];
    const key = `${ev.prepStartDate || ''}|${ev.prepEndDate || ''}|${ev.eventStartDate || ''}|${ev.eventEndDate || ''}`;
    if (eventDatesCache.has(key)) return eventDatesCache.get(key);
    const map = new Map();
    const dow = ['일', '월', '화', '수', '목', '금', '토'];
    const addRange = (s, e, label) => {
      if (!s) return;
      const cur = new Date(s + 'T00:00:00');
      const end = new Date((e || s) + 'T00:00:00');
      if (isNaN(cur.getTime())) return;
      let guard = 0;
      while (cur <= end && guard++ < 180) {
        const iso = getLocalDateStr(cur);
        map.set(iso, map.has(iso) ? `${map.get(iso)} · ${label}` : label);
        cur.setDate(cur.getDate() + 1);
      }
    };
    addRange(ev.prepStartDate, ev.prepEndDate, '행사준비');
    addRange(ev.eventStartDate, ev.eventEndDate, '본행사');
    const result = Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, phase]) => ({ date, phase, label: `${date} (${dow[new Date(date + 'T00:00:00').getDay()]})` }));
    eventDatesCache.set(key, result);
    return result;
  }

  function getCurrentEvent() {
    return state.events.find(e => e.id === state.selectedEventId) || null;
  }

  function getAssignedStaffEntry(ev, staffName, dateStr) {
    return (ev?.staffByDate?.[dateStr] || []).find(s => s.name === staffName) || null;
  }

  function isStaffDirectorInEvent(ev, staffName) {
    if (!ev || !staffName) return false;
    return getAllEventDates(ev).some(d => normalizeRoleName(getAssignedStaffEntry(ev, staffName, d.date)?.role) === '디렉터');
  }

  async function patchEventFields(ev, fields) {
    if (isCloudConnected()) {
      await fsMod.updateDoc(fsMod.doc(db, 'artifacts', appId, 'public', 'data', 'events', ev.id), fields);
    } else {
      Object.assign(ev, fields);
      renderApp();
    }
  }

  // =========================================================================
  // 디렉터 전용 할 일(To-Do) 추가 · 수정 · 삭제
  // =========================================================================
  window.addTodoByDirector = async function(dateStr) {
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
    await patchEventFields(ev, { todosByDate });
    if (input) input.value = '';
    showToast('할 일이 추가되었습니다.');
  };

  window.startEditTodoByDirector = function(dateStr, todoId) {
    const ev = getCurrentEvent();
    if (!ev || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
      showToast('디렉터만 할 일을 수정할 수 있습니다.', 'error');
      return;
    }
    state.editingDirectorTodoDate = dateStr;
    state.editingDirectorTodoId = todoId;
    renderStaffView();
    setTimeout(() => document.getElementById(`dir-todo-edit-input-${dateStr}-${todoId}`)?.focus(), 30);
  };

  window.cancelEditTodoByDirector = function() {
    state.editingDirectorTodoDate = null;
    state.editingDirectorTodoId = null;
    renderStaffView();
  };

  window.saveEditTodoByDirector = async function(dateStr, todoId) {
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
    await patchEventFields(ev, { todosByDate });
    showToast('할 일이 수정되었습니다.');
  };

  window.deleteTodoByDirector = async function(dateStr, todoId) {
    const ev = getCurrentEvent();
    if (!ev || !isStaffDirectorInEvent(ev, state.authenticatedStaffName)) {
      showToast('디렉터만 할 일을 삭제할 수 있습니다.', 'error');
      return;
    }
    const todosByDate = { ...(ev.todosByDate || {}) };
    todosByDate[dateStr] = (todosByDate[dateStr] || []).filter(t => t.id !== todoId);
    await patchEventFields(ev, { todosByDate });
    showToast('할 일이 삭제되었습니다.');
  };

  // =========================================================================
  // 종합 손익 계산 ↔ 세부 페이지 이동 및 복귀
  // =========================================================================
  window.switchAdminTab = function(tabName) {
    if (!requireAdminAuth()) return;
    if (tabName === 'profitloss' || tabName === 'info') state.returnToProfitLoss = false;
    state.adminTab = tabName;
    renderAdminView();
  };

  window.openDetailFromProfitLoss = function(tabName, expenseCatKey = null) {
    if (!requireAdminAuth()) return;
    state.returnToProfitLoss = true;
    if (tabName === 'expenses' && expenseCatKey) state.expensesActiveCategory = expenseCatKey;
    state.adminTab = tabName;
    renderAdminView();
  };

  window.returnToProfitLossFromDetail = function() {
    if (!requireAdminAuth()) return;
    state.returnToProfitLoss = false;
    state.adminTab = 'profitloss';
    renderAdminView();
  };

  // =========================================================================
  // 초기화 진입점
  // =========================================================================
  function enterLocalPreviewMode(reasonText) {
    if (isLocalPreviewMode) return;
    isLocalPreviewMode = true;
    if (state.events.length === 0) {
      state.events = [{ id: 'sample_local_event', ...createSampleEventPayload() }];
      localWorkLogsByEvent.set('sample_local_event', []);
    }
    const badge = document.getElementById('cloud-status-badge');
    if (badge) {
      badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold';
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500"></span><span>${escapeHtml(reasonText || '로컬 미리보기 모드 (샘플 데이터 · PW 123456)')}</span>`;
    }
    renderApp();
  }

  async function initApp() {
    const timer = setTimeout(() => enterLocalPreviewMode('로컬 미리보기 모드 (샘플 데이터 · PW 123456)'), 5500);
    try {
      const [appMod, authMod, loadedFsMod] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js')
      ]);
      fsMod = loadedFsMod;
      app = appMod.initializeApp(fallbackFirebaseConfig);
      auth = authMod.getAuth(app);
      db = fsMod.getFirestore(app);
      await authMod.signInAnonymously(auth);
      currentUser = auth.currentUser;
      if (!currentUser) return;
      unsubscribeEvents = fsMod.onSnapshot(
        fsMod.collection(db, 'artifacts', appId, 'public', 'data', 'events'),
        (snap) => {
          clearTimeout(timer);
          state.events = sortEventsList(snap.docs.map(d => ({ id: d.id, ...d.data() })));
          renderApp();
        },
        () => {
          clearTimeout(timer);
          enterLocalPreviewMode('로컬 미리보기 모드 (클라우드 제한 · PW 123456)');
        }
      );
    } catch (e) {
      clearTimeout(timer);
      enterLocalPreviewMode('로컬 미리보기 모드 (샘플 데이터 · PW 123456)');
    }
  }

  // 기존 index_3.html의 renderApp / renderAdminView / renderStaffView / orders / expenses 함수를
  // 이 아래에 그대로 이어서 두시면 1단계 분리가 완료됩니다.
  function renderApp() {
    const isLanding = state.screenStep === 'landing';
    document.getElementById('global-header')?.classList.toggle('hidden', isLanding);
    setElementVisible('landing-view', isLanding);
    setElementVisible('event-hub-view', state.screenStep === 'hub');
    setElementVisible('admin-view', state.screenStep === 'workspace' && state.mode === 'admin');
    setElementVisible('staff-view', state.screenStep === 'workspace' && state.mode === 'staff');
  }

  function renderAdminView() {
    const ev = getCurrentEvent();
    if (!ev) return;
    setElementVisible('admin-nav-bar', state.adminTab !== 'info', ['flex']);
    setElementVisible('admin-back-to-info-btn', state.adminTab !== 'info', ['flex']);
    setElementVisible('admin-back-to-pl-btn', Boolean(state.returnToProfitLoss && state.adminTab !== 'profitloss' && state.adminTab !== 'info'), ['flex']);
    ['info', 'schedule', 'settlement', 'orders', 'expenses', 'profitloss'].forEach(t => {
      document.getElementById(`admin-tab-${t}`)?.classList.toggle('hidden', t !== state.adminTab);
    });
  }

  function renderStaffView() {
    const ev = getCurrentEvent();
    if (!ev) return;
    // 기존 index_3.html의 renderStaffView 로직을 그대로 사용하세요.
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { renderApp(); initApp(); }, { once: true });
  } else {
    renderApp();
    initApp();
  }
})();