// =========================================================================
// Imyoo Studio - js/firebase.js (원본 100% 복원)
// =========================================================================
import { appId, firebaseConfig, createSampleEventPayload, FIRESTORE_BATCH_LIMIT } from './config.js';
import { state, runtime, localOrdersDocs, localExpensesDocs, localWorkLogsByEvent } from './state.js';
import {
  withTimeout, escapeHtml, setElementVisible, sortEventsList, markLocalWrite,
  showToast, getCurrentEvent, isUserActivelyEditingForm, parkSharedModules,
  isViewingOrdersTab, isViewingExpensesTab
} from './utils.js';

let unsubscribeEvents = null;
let unsubscribeAdminPw = null;
let unsubscribeStaffPw = null;
let unsubscribeLogs = null;
let unsubscribeOrdersDoc = null;
let unsubscribeExpensesDoc = null;
let ordersSubscribedEventId = null;
let expensesSubscribedEventId = null;

let callbacks = {};

export function registerFirebaseCallbacks(cbs) {
  callbacks = cbs || {};
}

export function isCloudConnected() {
  return Boolean(runtime.db && runtime.fsMod && runtime.currentUser && !runtime.isLocalPreviewMode);
}

export function updateCloudStatusBadge(mode, text) {
  const badge = document.getElementById('cloud-status-badge');
  if (!badge) return;
  if (mode === 'connected') {
    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold';
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>${escapeHtml(text || 'Firebase 실시간 연결됨')}</span>`;
  } else if (mode === 'local') {
    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold';
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500"></span><span>${escapeHtml(text || '로컬 미리보기 모드 (샘플 데이터 · PW 123456)')}</span>`;
  } else {
    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-500 text-[11px] font-semibold';
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span><span>${escapeHtml(text || '실시간 데이터 연결 확인 중...')}</span>`;
  }
}

export function detachAllFirebaseListeners() {
  if (unsubscribeEvents) { try { unsubscribeEvents(); } catch (e) {} unsubscribeEvents = null; }
  if (unsubscribeAdminPw) { try { unsubscribeAdminPw(); } catch (e) {} unsubscribeAdminPw = null; }
  if (unsubscribeStaffPw) { try { unsubscribeStaffPw(); } catch (e) {} unsubscribeStaffPw = null; }
  detachLogsListener();
  detachDetailListeners();
}

export function enterLocalPreviewMode(reasonText) {
  if (runtime.isLocalPreviewMode) return;
  runtime.isLocalPreviewMode = true;
  detachAllFirebaseListeners();
  if (state.events.length === 0) {
    state.events = [{ id: 'sample_local_event', ...createSampleEventPayload() }];
    localWorkLogsByEvent.set('sample_local_event', []);
  }
  updateCloudStatusBadge('local', reasonText || '로컬 미리보기 모드 (샘플 데이터 · PW 123456)');
  if (!isUserActivelyEditingForm()) callbacks.renderApp?.();
}

export async function runLocalCloudWrite(asyncFn) {
  runtime.activeLocalWrites++;
  markLocalWrite();
  try {
    return await asyncFn();
  } finally {
    runtime.activeLocalWrites = Math.max(0, runtime.activeLocalWrites - 1);
    markLocalWrite();
  }
}

export async function deleteRefsInChunks(docRefs) {
  for (let i = 0; i < docRefs.length; i += FIRESTORE_BATCH_LIMIT) {
    const chunk = docRefs.slice(i, i + FIRESTORE_BATCH_LIMIT);
    const batch = runtime.fsMod.writeBatch(runtime.db);
    chunk.forEach(ref => batch.delete(ref));
    await batch.commit();
  }
}

export function isOwnEventSummaryChange(docId, prevEv, nextData) {
  if (!prevEv) return false;
  const keys = new Set([...Object.keys(prevEv), ...Object.keys(nextData || {})]);
  keys.delete('id');
  for (const k of keys) {
    const a = prevEv[k];
    const b = nextData?.[k];
    if (a === b) continue;
    try {
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
    } catch (e) {}
    if (k === 'ordersSummary' && (
      (runtime.lastOwnOrdersUpdatedAt !== null && b?.updatedAt === runtime.lastOwnOrdersUpdatedAt) ||
      (runtime.lastOwnOrdersClearedEventId === docId && (b === null || b === undefined))
    )) continue;
    if (k === 'ordersData' && b === undefined) continue;
    if (k === 'expensesSummary' && (
      (runtime.lastOwnExpensesUpdatedAt !== null && b?.updatedAt === runtime.lastOwnExpensesUpdatedAt) ||
      (runtime.lastOwnExpensesClearedEventId === docId && (b === null || b === undefined))
    )) continue;
    if (k === 'expensesData' && b === undefined) continue;
    return false;
  }
  return true;
}

export async function seedSampleEvent() {
  if (!isCloudConnected()) return;
  try {
    await runtime.fsMod.addDoc(
      runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', 'events'),
      createSampleEventPayload()
    );
  } catch (e) {
    console.warn('샘플 행사 생성 생략:', e?.message || e);
  }
}

export function detachLogsListener() {
  if (unsubscribeLogs) {
    try { unsubscribeLogs(); } catch (e) {}
    unsubscribeLogs = null;
  }
  state.workLogs = [];
}

export function subscribeLogs(eventId) {
  detachLogsListener();
  if (!eventId) return;
  if (!isCloudConnected()) {
    state.workLogs = [...(localWorkLogsByEvent.get(eventId) || [])]
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    return;
  }
  unsubscribeLogs = runtime.fsMod.onSnapshot(
    runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${eventId}`),
    (snapshot) => {
      state.workLogs = snapshot.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      if (state.screenStep === 'workspace') {
        if (state.mode === 'admin') {
          if (state.adminTab === 'settlement') callbacks.renderSettlementTab?.();
          else if (state.adminTab === 'profitloss') callbacks.renderProfitLossSection?.();
        } else if (state.mode === 'staff' && state.staffDirectorTab === 'work') {
          callbacks.renderStaffMyLogs?.();
        }
      }
    },
    (err) => {
      console.warn('workLogs 구독 경고:', err?.code || err?.message || err);
    }
  );
}

export function getOrdersDocRef(eventId) {
  return runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'eventOrders', eventId);
}

export function getExpensesDocRef(eventId) {
  return runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'eventExpenses', eventId);
}

export function detachOrdersListener() {
  if (unsubscribeOrdersDoc) {
    try { unsubscribeOrdersDoc(); } catch (e) {}
    unsubscribeOrdersDoc = null;
  }
  ordersSubscribedEventId = null;
  state.ordersRemoteDoc = null;
  state.ordersRemoteLoadedEventId = null;
  state.ordersLoading = false;
}

export function detachExpensesListener() {
  if (unsubscribeExpensesDoc) {
    try { unsubscribeExpensesDoc(); } catch (e) {}
    unsubscribeExpensesDoc = null;
  }
  expensesSubscribedEventId = null;
  state.expensesRemoteDoc = null;
  state.expensesRemoteLoadedEventId = null;
  state.expensesLoading = false;
}

export function detachDetailListeners() {
  detachOrdersListener();
  detachExpensesListener();
}

export function getEffectiveOrdersSource(ev) {
  if (!ev) return null;
  if (state.ordersRemoteLoadedEventId === ev.id && state.ordersRemoteDoc) {
    return state.ordersRemoteDoc;
  }
  return ev.ordersData || null;
}

export function getEffectiveExpensesSource(ev) {
  if (!ev) return null;
  if (state.expensesRemoteLoadedEventId === ev.id && state.expensesRemoteDoc) {
    return state.expensesRemoteDoc;
  }
  return ev.expensesData || null;
}

export async function migrateLegacyOrdersIfNeeded(ev, snap) {
  if (!ev || !ev.ordersData || !isCloudConnected() || runtime.migratedOrdersIds.has(ev.id)) return;
  if (state.ordersDirty && state.ordersDraftEventId === ev.id) return;
  runtime.migratedOrdersIds.add(ev.id);
  const prevOwnOrdersUpdatedAt = runtime.lastOwnOrdersUpdatedAt;
  try {
    const eventRef = runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id);
    if (!snap.exists()) {
      const payload = { ...ev.ordersData, updatedAt: ev.ordersData.updatedAt || Date.now() };
      runtime.lastOwnOrdersUpdatedAt = payload.updatedAt;
      await runLocalCloudWrite(async () => {
        const batch = runtime.fsMod.writeBatch(runtime.db);
        batch.set(getOrdersDocRef(ev.id), payload);
        batch.update(eventRef, { ordersSummary: callbacks.buildOrdersSummary?.(payload) ?? null, ordersData: runtime.fsMod.deleteField() });
        await batch.commit();
      });
      showToast('기존 발주내역을 별도 문서 구조로 자동 이전했습니다.');
    } else {
      const summary = ev.ordersSummary || (callbacks.buildOrdersSummary?.(snap.data()) ?? null);
      await runLocalCloudWrite(async () => {
        const batch = runtime.fsMod.writeBatch(runtime.db);
        batch.update(eventRef, { ordersSummary: summary, ordersData: runtime.fsMod.deleteField() });
        await batch.commit();
      });
    }
  } catch (err) {
    runtime.lastOwnOrdersUpdatedAt = prevOwnOrdersUpdatedAt;
    runtime.migratedOrdersIds.delete(ev.id);
    console.warn('발주내역 자동 마이그레이션 오류:', err?.message || err);
  }
}

export async function migrateLegacyExpensesIfNeeded(ev, snap) {
  if (!ev || !ev.expensesData || !isCloudConnected() || runtime.migratedExpensesIds.has(ev.id)) return;
  if (state.expensesDirty && state.expensesDraftEventId === ev.id) return;
  runtime.migratedExpensesIds.add(ev.id);
  const prevOwnExpensesUpdatedAt = runtime.lastOwnExpensesUpdatedAt;
  try {
    const eventRef = runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id);
    if (!snap.exists()) {
      const payload = { ...ev.expensesData, updatedAt: ev.expensesData.updatedAt || Date.now() };
      runtime.lastOwnExpensesUpdatedAt = payload.updatedAt;
      await runLocalCloudWrite(async () => {
        const batch = runtime.fsMod.writeBatch(runtime.db);
        batch.set(getExpensesDocRef(ev.id), payload);
        batch.update(eventRef, { expensesSummary: callbacks.buildExpensesSummary?.(payload) ?? null, expensesData: runtime.fsMod.deleteField() });
        await batch.commit();
      });
      showToast('기존 지출내역을 별도 문서 구조로 자동 이전했습니다.');
    } else {
      const summary = ev.expensesSummary || (callbacks.buildExpensesSummary?.(snap.data()) ?? null);
      await runLocalCloudWrite(async () => {
        const batch = runtime.fsMod.writeBatch(runtime.db);
        batch.update(eventRef, { expensesSummary: summary, expensesData: runtime.fsMod.deleteField() });
        await batch.commit();
      });
    }
  } catch (err) {
    runtime.lastOwnExpensesUpdatedAt = prevOwnExpensesUpdatedAt;
    runtime.migratedExpensesIds.delete(ev.id);
    console.warn('지출내역 자동 마이그레이션 오류:', err?.message || err);
  }
}

export function ensureOrdersSubscribed(eventId) {
  if (!eventId) return;
  if (!isCloudConnected()) {
    ordersSubscribedEventId = eventId;
    state.ordersRemoteDoc = localOrdersDocs.get(eventId) || null;
    state.ordersRemoteLoadedEventId = eventId;
    state.ordersLoading = false;
    return;
  }
  if (ordersSubscribedEventId === eventId && unsubscribeOrdersDoc) return;
  detachOrdersListener();
  ordersSubscribedEventId = eventId;
  state.ordersLoading = true;

  unsubscribeOrdersDoc = runtime.fsMod.onSnapshot(getOrdersDocRef(eventId), (snap) => {
    if (ordersSubscribedEventId !== eventId) return;
    const wasLoaded = state.ordersRemoteLoadedEventId === eventId;
    const prevExists = Boolean(state.ordersRemoteDoc);
    const prevUpdatedAt = state.ordersRemoteDoc?.updatedAt ?? null;
    const hasPendingWrites = Boolean(snap.metadata?.hasPendingWrites);
    const incomingData = snap.exists() ? snap.data() : null;
    const incomingExists = Boolean(incomingData);
    const incomingUpdatedAt = incomingData?.updatedAt ?? null;

    state.ordersRemoteDoc = incomingData;
    state.ordersRemoteLoadedEventId = eventId;
    state.ordersLoading = false;

    const curEv = getCurrentEvent();
    if (curEv && curEv.id === eventId && curEv.ordersData) {
      migrateLegacyOrdersIfNeeded(curEv, snap);
    }

    const isUnchangedAck = wasLoaded && prevExists === incomingExists && prevUpdatedAt === incomingUpdatedAt;
    const isOwnWriteEcho = hasPendingWrites
      || runtime.activeLocalWrites > 0
      || (incomingExists && incomingUpdatedAt !== null && incomingUpdatedAt === runtime.lastOwnOrdersUpdatedAt)
      || (!incomingExists && runtime.lastOwnOrdersClearedEventId === eventId);

    if (wasLoaded && (isUnchangedAck || isOwnWriteEcho)) {
      return;
    }
    if (wasLoaded && isUserActivelyEditingForm()) {
      state.pendingRemoteRefresh = true;
      setElementVisible('sync-pending-banner', true, ['flex']);
      return;
    }
    if (isViewingOrdersTab()) callbacks.renderOrdersTab?.();
  }, (err) => {
    console.warn('eventOrders 구독 오류:', err?.code || err?.message || err);
    if (ordersSubscribedEventId !== eventId) return;
    state.ordersLoading = false;
    state.ordersRemoteLoadedEventId = eventId;
    showToast('발주내역 데이터를 불러오는 중 오류가 발생했습니다.', 'error');
    if (isViewingOrdersTab()) callbacks.renderOrdersTab?.();
  });
}

export function ensureExpensesSubscribed(eventId) {
  if (!eventId) return;
  if (!isCloudConnected()) {
    expensesSubscribedEventId = eventId;
    state.expensesRemoteDoc = localExpensesDocs.get(eventId) || null;
    state.expensesRemoteLoadedEventId = eventId;
    state.expensesLoading = false;
    return;
  }
  if (expensesSubscribedEventId === eventId && unsubscribeExpensesDoc) return;
  detachExpensesListener();
  expensesSubscribedEventId = eventId;
  state.expensesLoading = true;

  unsubscribeExpensesDoc = runtime.fsMod.onSnapshot(getExpensesDocRef(eventId), (snap) => {
    if (expensesSubscribedEventId !== eventId) return;
    const wasLoaded = state.expensesRemoteLoadedEventId === eventId;
    const prevExists = Boolean(state.expensesRemoteDoc);
    const prevUpdatedAt = state.expensesRemoteDoc?.updatedAt ?? null;
    const hasPendingWrites = Boolean(snap.metadata?.hasPendingWrites);
    const incomingData = snap.exists() ? snap.data() : null;
    const incomingExists = Boolean(incomingData);
    const incomingUpdatedAt = incomingData?.updatedAt ?? null;

    state.expensesRemoteDoc = incomingData;
    state.expensesRemoteLoadedEventId = eventId;
    state.expensesLoading = false;

    const curEv = getCurrentEvent();
    if (curEv && curEv.id === eventId && curEv.expensesData) {
      migrateLegacyExpensesIfNeeded(curEv, snap);
    }

    const isUnchangedAck = wasLoaded && prevExists === incomingExists && prevUpdatedAt === incomingUpdatedAt;
    const isOwnWriteEcho = hasPendingWrites
      || runtime.activeLocalWrites > 0
      || (incomingExists && incomingUpdatedAt !== null && incomingUpdatedAt === runtime.lastOwnExpensesUpdatedAt)
      || (!incomingExists && runtime.lastOwnExpensesClearedEventId === eventId);

    if (wasLoaded && (isUnchangedAck || isOwnWriteEcho)) {
      return;
    }
    if (wasLoaded && isUserActivelyEditingForm()) {
      state.pendingRemoteRefresh = true;
      setElementVisible('sync-pending-banner', true, ['flex']);
      return;
    }
    if (isViewingExpensesTab()) callbacks.renderExpensesTab?.();
    else if (state.screenStep === 'workspace' && state.mode === 'admin' && state.adminTab === 'profitloss') {
      callbacks.renderProfitLossSection?.();
    }
  }, (err) => {
    console.warn('eventExpenses 구독 오류:', err?.code || err?.message || err);
    if (expensesSubscribedEventId !== eventId) return;
    state.expensesLoading = false;
    state.expensesRemoteLoadedEventId = eventId;
    showToast('지출내역 데이터를 불러오는 중 오류가 발생했습니다.', 'error');
    if (isViewingExpensesTab()) callbacks.renderExpensesTab?.();
  });
}

export async function patchEventFields(ev, fields) {
  const stampedFields = { ...fields, updatedAt: Date.now() };
  if (isCloudConnected()) {
    await runLocalCloudWrite(() =>
      runtime.fsMod.updateDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id), stampedFields)
    );
    callbacks.onCloudDataUpdated?.();
  } else {
    Object.assign(ev, stampedFields);
    sortEventsList(state.events);
    callbacks.onLocalDataChanged?.(ev.id);
    callbacks.renderApp?.();
  }
}

export async function reconnectFirebase() {
  if (isCloudConnected()) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  runtime.isLocalPreviewMode = false;
  await initApp();
  return isCloudConnected();
}

export async function initApp() {
  updateCloudStatusBadge('connecting', '실시간 데이터 연결 확인 중...');
  let firstSnapshotResolved = false;

  const startupTimer = setTimeout(() => {
    if (!firstSnapshotResolved && !runtime.isLocalPreviewMode) {
      enterLocalPreviewMode('오프라인/미리보기 모드 (샘플 데이터 · PW 123456)');
    }
  }, 5500);

  try {
    const [appMod, authMod, loadedFsMod] = await withTimeout(
      Promise.all([
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js')
      ]),
      5000,
      'Firebase SDK 로드'
    );

    runtime.fsMod = loadedFsMod;
    if (typeof runtime.fsMod.setLogLevel === 'function') {
      try { runtime.fsMod.setLogLevel('silent'); } catch (e) {}
    }

    const existingApps = typeof appMod.getApps === 'function' ? appMod.getApps() : [];
    runtime.app = existingApps.length > 0 ? appMod.getApp() : appMod.initializeApp(firebaseConfig);

    const isIframe = (() => {
      try { return window.self !== window.top; } catch (e) { return true; }
    })();

    if (isIframe && typeof authMod.initializeAuth === 'function' && authMod.inMemoryPersistence) {
      try {
        runtime.auth = authMod.initializeAuth(runtime.app, { persistence: authMod.inMemoryPersistence });
      } catch (e) {
        runtime.auth = authMod.getAuth(runtime.app);
      }
    } else {
      runtime.auth = authMod.getAuth(runtime.app);
    }

    try {
      runtime.db = typeof runtime.fsMod.initializeFirestore === 'function'
        ? runtime.fsMod.initializeFirestore(runtime.app, { experimentalAutoDetectLongPolling: true, ignoreUndefinedProperties: true })
        : runtime.fsMod.getFirestore(runtime.app);
    } catch (e) {
      runtime.db = runtime.fsMod.getFirestore(runtime.app);
    }

    if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
      try {
        await withTimeout(authMod.signInWithCustomToken(runtime.auth, __initial_auth_token), 4500, '커스텀 토큰 인증');
      } catch (tokenErr) {
        console.warn('커스텀 토큰 인증 실패, 익명 인증으로 전환:', tokenErr?.message || tokenErr);
        await withTimeout(authMod.signInAnonymously(runtime.auth), 4500, '익명 인증');
      }
    } else {
      await withTimeout(authMod.signInAnonymously(runtime.auth), 4500, '익명 인증');
    }

    runtime.currentUser = runtime.auth.currentUser;
    if (!runtime.currentUser) {
      clearTimeout(startupTimer);
      enterLocalPreviewMode('미리보기 모드 (샘플 데이터 · PW 123456)');
      return;
    }

    const eventsCol = runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', 'events');
    unsubscribeEvents = runtime.fsMod.onSnapshot(eventsCol, async (snapshot) => {
      try {
        const hadFirst = firstSnapshotResolved;
        firstSnapshotResolved = true;
        clearTimeout(startupTimer);

        const prevEvMap = new Map(state.events.map(e => [e.id, e]));
        const hasPendingWrites = Boolean(snapshot.metadata?.hasPendingWrites);
        const changes = typeof snapshot.docChanges === 'function' ? snapshot.docChanges() : null;
        const hasDocChanges = changes ? changes.length > 0 : true;

        state.events = sortEventsList(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));

        if (state.events.length === 0 && !hadFirst) {
          await seedSampleEvent();
        }

        if (state.selectedEventId && !state.events.some(e => e.id === state.selectedEventId)) {
          detachLogsListener();
          detachDetailListeners();
          state.selectedEventId = null;
          if (state.screenStep === 'workspace') {
            state.screenStep = 'hub';
            parkSharedModules();
          }
        }

        updateCloudStatusBadge('connected', 'Firebase 실시간 연결됨');

        if (hadFirst && !hasDocChanges) {
          return;
        }

        const isOnlyOwnSummaryEcho = Boolean(
          hadFirst && changes && changes.length > 0 && changes.every(ch =>
            ch.type === 'modified' && isOwnEventSummaryChange(ch.doc.id, prevEvMap.get(ch.doc.id), ch.doc.data())
          )
        );
        const isLocalEcho = hasPendingWrites || runtime.activeLocalWrites > 0 || isOnlyOwnSummaryEcho;

        if (hadFirst && !isLocalEcho && isUserActivelyEditingForm()) {
          state.pendingRemoteRefresh = true;
          setElementVisible('sync-pending-banner', true, ['flex']);
          return;
        }

        if (hadFirst && isOnlyOwnSummaryEcho && (isViewingOrdersTab() || isViewingExpensesTab())) {
          return;
        }

        if (!isLocalEcho) {
          state.pendingRemoteRefresh = false;
          setElementVisible('sync-pending-banner', false, ['flex']);
        }
        callbacks.onCloudDataUpdated?.();
        callbacks.renderApp?.();
      } catch (cbErr) {
        console.warn('events 스냅샷 처리 경고:', cbErr?.message || cbErr);
      }
    }, (error) => {
      firstSnapshotResolved = true;
      clearTimeout(startupTimer);
      console.warn('Firestore events 구독 제한, 로컬 미리보기 모드로 전환:', error?.code || error?.message || error);
      enterLocalPreviewMode('로컬 미리보기 모드 (클라우드 제한 · PW 123456)');
    });

    unsubscribeAdminPw = runtime.fsMod.onSnapshot(
      runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'admin'),
      (docSnap) => {
        if (docSnap.exists() && docSnap.data().password) {
          state.adminPassword = String(docSnap.data().password);
        }
      },
      (err) => {
        console.warn('admin 설정 구독 경고:', err?.code || err?.message || err);
      }
    );

    unsubscribeStaffPw = runtime.fsMod.onSnapshot(
      runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'staffPasswords'),
      (docSnap) => {
        if (docSnap.exists() && docSnap.data().passwords) {
          state.staffPasswords = docSnap.data().passwords || {};
          const modal = document.getElementById('admin-staff-pw-modal');
          if (modal && !modal.classList.contains('hidden')) {
            callbacks.renderAdminStaffPasswordsModalList?.();
          }
        }
      },
      (err) => {
        console.warn('staffPasswords 설정 구독 경고:', err?.code || err?.message || err);
      }
    );
  } catch (err) {
    firstSnapshotResolved = true;
    clearTimeout(startupTimer);
    console.warn('Firebase 초기화 제한, 로컬 미리보기 모드로 전환:', err?.code || err?.message || err);
    enterLocalPreviewMode('로컬 미리보기 모드 (샘플 데이터 · PW 123456)');
  }
}