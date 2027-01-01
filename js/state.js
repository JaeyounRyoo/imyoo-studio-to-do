// =========================================================================
// Imyoo Studio - js/state.js (원본 100% 복원)
// =========================================================================
import { createEmptyExpenseCategory } from './config.js';

export const state = {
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

  // 추가 기능 상태 (종합 손익 복귀 & 디렉터 할 일 인라인 수정)
  returnToProfitLoss: false,
  editingDirectorTodoDate: null,
  editingDirectorTodoId: null,

  // 발주내역 상태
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

  // 지출내역 상태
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

export const localOrdersDocs = new Map();
export const localExpensesDocs = new Map();
export const localWorkLogsByEvent = new Map();
export const eventDatesCache = new Map();
export const dateInputTypingState = new WeakMap();

export const runtime = {
  fsMod: null,
  app: null,
  auth: null,
  db: null,
  currentUser: null,
  isLocalPreviewMode: false,
  initialLoadDone: true,
  lastLocalWriteAt: 0,
  textMeasureCanvas: null,
  lastEventSelectorSig: '',
  ordersSearchDebounceTimer: null,
  expenseColResizeTimers: {},
  pendingDiscardAction: null,
  isSavingBeforeLeave: false,
  activeLocalWrites: 0,
  lastOwnOrdersUpdatedAt: null,
  lastOwnExpensesUpdatedAt: null,
  lastOwnOrdersClearedEventId: null,
  lastOwnExpensesClearedEventId: null,
  isDeletingEvent: false,
  isClearingOrders: false,
  isClearingExpenses: false,
  pendingDirectorDelete: null,
  migratedOrdersIds: new Set(),
  migratedExpensesIds: new Set()
};