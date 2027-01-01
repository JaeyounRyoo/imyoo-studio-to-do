// =========================================================================
// Imyoo Studio - js/firebase.js (3단계 분리 모듈: Firebase 동기화)
// =========================================================================
import { appId, fallbackFirebaseConfig, createSampleEventPayload, FIRESTORE_BATCH_LIMIT } from './config.js';
import { state, runtime, localOrdersDocs, localExpensesDocs, localWorkLogsByEvent } from './state.js';
import { escapeHtml, setElementVisible, sortEventsList, markLocalWrite } from './utils.js';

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

export function getOrdersDocRef(eventId) {
  return runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'eventOrders', eventId);
}

export function getExpensesDocRef(eventId) {
  return runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'eventExpenses', eventId);
}

export function getEffectiveOrdersSource(ev) {
  if (!ev) return null;
  if (state.ordersRemoteLoadedEventId === ev.id && state.ordersRemoteDoc) return state.ordersRemoteDoc;
  return ev.ordersData || null;
}

export function getEffectiveExpensesSource(ev) {
  if (!ev) return null;
  if (state.expensesRemoteLoadedEventId === ev.id && state.expensesRemoteDoc) return state.expensesRemoteDoc;
  return ev.expensesData || null;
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

export async function patchEventFields(ev, fields) {
  if (isCloudConnected()) {
    await runLocalCloudWrite(() =>
      runtime.fsMod.updateDoc(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', ev.id), fields)
    );
  } else {
    Object.assign(ev, fields);
    sortEventsList(state.events);
    callbacks.renderApp?.();
  }
}

export async function persistOrdersDoc(eventId, payload, summary) {
  runtime.lastOwnOrdersUpdatedAt = payload.updatedAt;
  runtime.lastOwnOrdersClearedEventId = null;
  runtime.migratedOrdersIds.add(eventId);
  await runLocalCloudWrite(async () => {
    const batch = runtime.fsMod.writeBatch(runtime.db);
    batch.set(getOrdersDocRef(eventId), payload);
    batch.update(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', eventId), {
      ordersSummary: summary,
      ordersData: runtime.fsMod.deleteField()
    });
    await batch.commit();
  });
}

export async function persistExpensesDoc(eventId, payload, summary) {
  runtime.lastOwnExpensesUpdatedAt = payload.updatedAt;
  runtime.lastOwnExpensesClearedEventId = null;
  runtime.migratedExpensesIds.add(eventId);
  await runLocalCloudWrite(async () => {
    const batch = runtime.fsMod.writeBatch(runtime.db);
    batch.set(getExpensesDocRef(eventId), payload);
    batch.update(runtime.fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'events', eventId), {
      expensesSummary: summary,
      expensesData: runtime.fsMod.deleteField()
    });
    await batch.commit();
  });
}

export function detachLogsListener() {
  if (unsubscribeLogs) { try { unsubscribeLogs(); } catch (e) {} unsubscribeLogs = null; }
  state.workLogs = [];
}

export function detachDetailListeners() {
  if (unsubscribeOrdersDoc) { try { unsubscribeOrdersDoc(); } catch (e) {} unsubscribeOrdersDoc = null; }
  if (unsubscribeExpensesDoc) { try { unsubscribeExpensesDoc(); } catch (e) {} unsubscribeExpensesDoc = null; }
  ordersSubscribedEventId = null;
  expensesSubscribedEventId = null;
  state.ordersRemoteDoc = null;
  state.expensesRemoteDoc = null;
  state.ordersRemoteLoadedEventId = null;
  state.expensesRemoteLoadedEventId = null;
}

export function subscribeLogs(eventId) {
  detachLogsListener();
  if (!eventId) return;
  if (!isCloudConnected()) {
    state.workLogs = [...(localWorkLogsByEvent.get(eventId) || [])];
    return;
  }
  unsubscribeLogs = runtime.fsMod.onSnapshot(
    runtime.fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', `workLogs_${eventId}`),
    (snapshot) => {
      state.workLogs = snapshot.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      callbacks.onLogsUpdated?.();
    }
  );
}

export function ensureOrdersSubscribed(eventId) {
  if (!eventId) return;
  if (!isCloudConnected()) {
    ordersSubscribedEventId = eventId;
    state.ordersRemoteDoc = localOrdersDocs.get(eventId) || null;
    state.ordersRemoteLoadedEventId = eventId;
    return;
  }
  if (ordersSubscribedEventId === eventId && unsubscribeOrdersDoc) return;
  ordersSubscribedEventId = eventId;
  state.ordersLoading = true;
  unsubscribeOrdersDoc = runtime.fsMod.onSnapshot(getOrdersDocRef(eventId), (snap) => {
    state.ordersRemoteDoc = snap.exists() ? snap.data() : null;
    state.ordersRemoteLoadedEventId = eventId;
    state.ordersLoading = false;
    callbacks.onOrdersUpdated?.();
  });
}

export function ensureExpensesSubscribed(eventId) {
  if (!eventId) return;
  if (!isCloudConnected()) {
    expensesSubscribedEventId = eventId;
    state.expensesRemoteDoc = localExpensesDocs.get(eventId) || null;
    state.expensesRemoteLoadedEventId = eventId;
    return;
  }
  if (expensesSubscribedEventId === eventId && unsubscribeExpensesDoc) return;
  expensesSubscribedEventId = eventId;
  state.expensesLoading = true;
  unsubscribeExpensesDoc = runtime.fsMod.onSnapshot(getExpensesDocRef(eventId), (snap) => {
    state.expensesRemoteDoc = snap.exists() ? snap.data() : null;
    state.expensesRemoteLoadedEventId = eventId;
    state.expensesLoading = false;
    callbacks.onExpensesUpdated?.();
  });
}

export function enterLocalPreviewMode(reasonText) {
  if (runtime.isLocalPreviewMode) return;
  runtime.isLocalPreviewMode = true;
  if (state.events.length === 0) {
    state.events = [{ id: 'sample_local_event', ...createSampleEventPayload() }];
    localWorkLogsByEvent.set('sample_local_event', []);
  }
  const badge = document.getElementById('cloud-status-badge');
  if (badge) {
    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold';
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500"></span><span>${escapeHtml(reasonText || '로컬 미리보기 모드 (샘플 데이터 · PW 123456)')}</span>`;
  }
  callbacks.renderApp?.();
}

export async function initApp() {
  let resolved = false;
  const timer = setTimeout(() => {
    if (!resolved && !runtime.isLocalPreviewMode) enterLocalPreviewMode('로컬 미리보기 모드 (샘플 데이터 · PW 123456)');
  }, 5500);

  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js')
    ]);
    runtime.fsMod = fsMod;
    runtime.app = appMod.initializeApp(fallbackFirebaseConfig);
    runtime.auth = authMod.getAuth(runtime.app);
    runtime.db = fsMod.getFirestore(runtime.app);
    await authMod.signInAnonymously(runtime.auth);
    runtime.currentUser = runtime.auth.currentUser;
    if (!runtime.currentUser) { clearTimeout(timer); enterLocalPreviewMode('미리보기 모드'); return; }

    unsubscribeEvents = fsMod.onSnapshot(
      fsMod.collection(runtime.db, 'artifacts', appId, 'public', 'data', 'events'),
      (snap) => {
        resolved = true;
        clearTimeout(timer);
        state.events = sortEventsList(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        const badge = document.getElementById('cloud-status-badge');
        if (badge) {
          badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold';
          badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>Firebase 실시간 연결됨</span>`;
        }
        callbacks.renderApp?.();
      },
      () => { resolved = true; clearTimeout(timer); enterLocalPreviewMode('로컬 미리보기 모드 (클라우드 제한)'); }
    );

    unsubscribeAdminPw = fsMod.onSnapshot(
      fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'admin'),
      (snap) => { if (snap.exists() && snap.data().password) state.adminPassword = String(snap.data().password); }
    );

    unsubscribeStaffPw = fsMod.onSnapshot(
      fsMod.doc(runtime.db, 'artifacts', appId, 'public', 'data', 'settings', 'staffPasswords'),
      (snap) => { if (snap.exists() && snap.data().passwords) state.staffPasswords = snap.data().passwords || {}; }
    );
  } catch (e) {
    resolved = true;
    clearTimeout(timer);
    enterLocalPreviewMode('로컬 미리보기 모드 (샘플 데이터 · PW 123456)');
  }
}

export function detachAllListeners() {
  [unsubscribeEvents, unsubscribeAdminPw, unsubscribeStaffPw].forEach(fn => { if (fn) { try { fn(); } catch (e) {} } });
  unsubscribeEvents = unsubscribeAdminPw = unsubscribeStaffPw = null;
  detachLogsListener();
  detachDetailListeners();
  setElementVisible('sync-pending-banner', false, ['flex']);
}