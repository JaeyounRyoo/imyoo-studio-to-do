// =========================================================================
// Imyoo Studio - js/sync.js
// Firebase ↔ 로컬(IndexedDB) 백업, JSON 파일 백업/복원, 변경 감지 양방향 동기화
// =========================================================================
import { appId, FIRESTORE_BATCH_LIMIT } from './config.js';
import {
  state, runtime, localOrdersDocs, localExpensesDocs, localWorkLogsByEvent
} from './state.js';
import {
  escapeHtml, getLocalDateStr, showToast, setElementVisible,
  requireAdminAuth, sortEventsList, checkFirestorePayloadSize
} from './utils.js';
import {
  isCloudConnected, runLocalCloudWrite, getOrdersDocRef, getExpensesDocRef
} from './firebase.js';

const SYNC_DB_NAME = `imyoo_sync_db_${appId}`;
const SYNC_STORE_NAME = 'snapshots';
const SYNC_KEY_MAIN = 'main_backup';
const LS_FALLBACK_KEY = `imyoo_sync_fallback_${appId}`;

let syncCallbacks = {};
let localSaveTimer = null;

export const syncState = {
  isSyncing: false,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  lastSyncedAt: null,
  lastLocalSavedAt: null,
  lastSyncSummary: '',
  dirtyEventIds: new Set(),
  pendingRestoreData: null,
  pendingRestoreFileName: ''
};

// =========================================================================
// IndexedDB 저장소 (대용량 발주·지출 지원, iframe 차단 시 localStorage 폴백)
// =========================================================================
function openSyncDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB 미지원'));
      return;
    }
    const req = indexedDB.open(SYNC_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SYNC_STORE_NAME)) {
        db.createObjectStore(SYNC_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 열기 실패'));
  });
}

async function writeLocalSnapshot(snapshotObj) {
  try {
    const db = await openSyncDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SYNC_STORE_NAME, 'readwrite');
      tx.objectStore(SYNC_STORE_NAME).put(snapshotObj, SYNC_KEY_MAIN);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch (err) {
    try {
      localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(snapshotObj));
      return true;
    } catch (lsErr) {
      console.warn('로컬 스냅샷 저장 제한:', lsErr?.message || lsErr);
      return false;
    }
  }
}

async function readLocalSnapshot() {
  try {
    const db = await openSyncDb();
    const data = await new Promise((resolve, reject) => {
      const tx = db.transaction(SYNC_STORE_NAME, 'readonly');
      const req = tx.objectStore(SYNC_STORE_NAME).get(SYNC_KEY_MAIN);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (data) return data;
  } catch (err) {
    // 폴백으로 진행
  }
  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

// =========================================================================
// 현재 메모리 데이터 → 로컬 스냅샷 직렬화 및 변경 감지
// =========================================================================
function buildCurrentMemorySnapshot(existingCache = null) {
  const ordersByEvent = { ...(existingCache?.ordersByEvent || {}) };
  localOrdersDocs.forEach((doc, evId) => { ordersByEvent[evId] = doc; });
  if (state.selectedEventId && state.ordersRemoteLoadedEventId === state.selectedEventId && state.ordersRemoteDoc) {
    ordersByEvent[state.selectedEventId] = state.ordersRemoteDoc;
  }

  const expensesByEvent = { ...(existingCache?.expensesByEvent || {}) };
  localExpensesDocs.forEach((doc, evId) => { expensesByEvent[evId] = doc; });
  if (state.selectedEventId && state.expensesRemoteLoadedEventId === state.selectedEventId && state.expensesRemoteDoc) {
    expensesByEvent[state.selectedEventId] = state.expensesRemoteDoc;
  }

  const workLogsByEvent = { ...(existingCache?.workLogsByEvent || {}) };
  localWorkLogsByEvent.forEach((logs, evId) => { workLogsByEvent[evId] = logs; });
  if (state.selectedEventId && Array.isArray(state.workLogs)) {
    workLogsByEvent[state.selectedEventId] = state.workLogs;
  }

  return {
    version: 1,
    appId,
    exportedAt: Date.now(),
    lastSyncedAt: syncState.lastSyncedAt,
    dirtyEventIds: Array.from(syncState.dirtyEventIds),
    events: state.events.map(ev => ({ ...ev })),
    ordersByEvent,
    expensesByEvent,
    workLogsByEvent,
    settings: {
      adminPassword: state.adminPassword || '123456',
      staffPasswords: { ...(state.staffPasswords || {}) }
    }
  };
}

export function scheduleLocalSnapshotSave(markEventIdDirty = null) {
  if (markEventIdDirty) {
    syncState.dirtyEventIds.add(markEventIdDirty);
  }
  if (localSaveTimer) clearTimeout(localSaveTimer);
  localSaveTimer = setTimeout(async () => {
    localSaveTimer = null;
    const existing = await readLocalSnapshot();
    const snap = buildCurrentMemorySnapshot(existing);
    const saved = await writeLocalSnapshot(snap);
    if (saved) {
      syncState.lastLocalSavedAt = snap.exportedAt;
      updateSyncStatusUI();
    }
  }, 500);
}

export function notifyCloudDataUpdated() {
  scheduleLocalSnapshotSave(null);
}

export function notifyLocalDataChanged(eventId = null) {
  scheduleLocalSnapshotSave(eventId || state.selectedEventId || '__global__');
}

// =========================================================================
// 로딩 인디케이터 · 네트워크 상태 UI 업데이트
// =========================================================================
function formatDateTimeShort(ts) {
  if (!ts) return '기록 없음';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '기록 없음';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function setSyncLoadingUI(loading, stepMessage = '') {
  syncState.isSyncing = loading;

  const headerBtn = document.getElementById('header-cloud-sync-btn');
  const headerIcon = document.getElementById('header-cloud-sync-icon');
  const headerLabel = document.getElementById('header-cloud-sync-label');
  if (headerBtn) headerBtn.disabled = loading;
  if (headerIcon) headerIcon.className = loading ? 'fa-solid fa-rotate fa-spin' : 'fa-solid fa-cloud-arrow-up';
  if (headerLabel) headerLabel.textContent = loading ? '동기화 중...' : '클라우드 동기화';

  const hubBtn = document.getElementById('hub-cloud-sync-btn');
  const hubIcon = document.getElementById('hub-cloud-sync-icon');
  const hubLabel = document.getElementById('hub-cloud-sync-label');
  if (hubBtn) hubBtn.disabled = loading;
  if (hubIcon) hubIcon.className = loading ? 'fa-solid fa-rotate fa-spin text-sky-600' : 'fa-solid fa-cloud-arrow-up text-sky-600';
  if (hubLabel) hubLabel.textContent = loading ? '동기화 중...' : '클라우드 동기화';

  const runBtn = document.getElementById('sync-modal-run-btn');
  if (runBtn) {
    runBtn.disabled = loading;
    runBtn.innerHTML = loading
      ? `<i class="fa-solid fa-spinner fa-spin"></i><span>양방향 동기화 진행 중...</span>`
      : `<i class="fa-solid fa-arrows-rotate"></i><span>지금 양방향 동기화 실행</span>`;
  }

  const progressBox = document.getElementById('sync-progress-box');
  const progressText = document.getElementById('sync-progress-text');
  setElementVisible(progressBox, loading, ['flex']);
  if (progressText && stepMessage) progressText.textContent = stepMessage;
}

export function updateSyncStatusUI() {
  syncState.isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const connected = isCloudConnected();

  const netBadge = document.getElementById('sync-network-badge');
  if (netBadge) {
    if (!syncState.isOnline) {
      netBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-50 border border-red-200 text-red-700 text-xs font-bold';
      netBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-red-500"></span><span>오프라인 (네트워크 끊김)</span>`;
    } else if (connected) {
      netBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold';
      netBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>온라인 · Firebase 연결됨</span>`;
    } else {
      netBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold';
      netBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500"></span><span>온라인 · 로컬 대기 모드</span>`;
    }
  }

  const lastSyncEl = document.getElementById('sync-last-time');
  if (lastSyncEl) lastSyncEl.textContent = formatDateTimeShort(syncState.lastSyncedAt);

  const localSavedEl = document.getElementById('sync-local-saved-time');
  if (localSavedEl) localSavedEl.textContent = formatDateTimeShort(syncState.lastLocalSavedAt);

  const pendingEl = document.getElementById('sync-pending-count');
  if (pendingEl) {
    const cnt = syncState.dirtyEventIds.size;
    pendingEl.textContent = cnt > 0 ? `${cnt}건 대기` : '없음 (최신)';
    pendingEl.className = cnt > 0 ? 'font-extrabold text-amber-700' : 'font-bold text-emerald-700';
  }

  const summaryEl = document.getElementById('sync-last-summary');
  if (summaryEl) {
    summaryEl.textContent = syncState.lastSyncSummary || '아직 수동 동기화를 실행하지 않았습니다.';
  }
}

// =========================================================================
// 모달 열기 / 닫기
// =========================================================================
export function openCloudSyncModal() {
  if (!requireAdminAuth()) return;
  syncState.pendingRestoreData = null;
  syncState.pendingRestoreFileName = '';
  const fileEl = document.getElementById('sync-restore-file-input');
  if (fileEl) fileEl.value = '';
  document.getElementById('sync-restore-preview')?.classList.add('hidden');
  updateSyncStatusUI();
  setElementVisible('cloud-sync-modal', true, ['flex']);
}

export function closeCloudSyncModal() {
  if (syncState.isSyncing) return;
  setElementVisible('cloud-sync-modal', false, ['flex']);
}

// =========================================================================
// 네트워크 확인 후 Firebase 전체 데이터 다운로드 헬퍼
// =========================================================================
async function fetchFullCloudDataset() {
  const fs = runtime.fsMod;
  const db = runtime.db;

  const [evSnap, ordSnap, expSnap, adminPwSnap, staffPwSnap] = await Promise.all([
    fs.getDocs(fs.collection(db, 'artifacts', appId, 'public', 'data', 'events')),
    fs.getDocs(fs.collection(db, 'artifacts', appId, 'public', 'data', 'eventOrders')),
    fs.getDocs(fs.collection(db, 'artifacts', appId, 'public', 'data', 'eventExpenses')),
    fs.getDoc(fs.doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'admin')),
    fs.getDoc(fs.doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'staffPasswords'))
  ]);

  const events = evSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const ordersByEvent = {};
  ordSnap.docs.forEach(d => { ordersByEvent[d.id] = d.data(); });
  const expensesByEvent = {};
  expSnap.docs.forEach(d => { expensesByEvent[d.id] = d.data(); });

  const workLogsByEvent = {};
  const logSnaps = await Promise.all(
    events.map(ev => fs.getDocs(fs.collection(db, 'artifacts', appId, 'public', 'data', `workLogs_${ev.id}`)))
  );
  events.forEach((ev, idx) => {
    workLogsByEvent[ev.id] = logSnaps[idx].docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  });

  return {
    events,
    ordersByEvent,
    expensesByEvent,
    workLogsByEvent,
    settings: {
      adminPassword: adminPwSnap.exists() && adminPwSnap.data().password ? String(adminPwSnap.data().password) : state.adminPassword,
      staffPasswords: staffPwSnap.exists() && staffPwSnap.data().passwords ? staffPwSnap.data().passwords : {}
    }
  };
}

// 다수 쓰기 작업을 450건 청크로 안전하게 커밋
async function commitSetOperationsInChunks(ops) {
  const fs = runtime.fsMod;
  const db = runtime.db;
  for (let i = 0; i < ops.length; i += FIRESTORE_BATCH_LIMIT) {
    const chunk = ops.slice(i, i + FIRESTORE_BATCH_LIMIT);
    const batch = fs.writeBatch(db);
    chunk.forEach(({ ref, data }) => batch.set(ref, data, { merge: true }));
    await batch.commit();
  }
}

// =========================================================================
// 핵심: 네트워크 확인 → 업로드 / 다운로드 양방향 동기화
// =========================================================================
export async function runCloudTwoWaySync({ auto = false } = {}) {
  if (syncState.isSyncing) return;
  if (!auto && !requireAdminAuth()) return;
  if (auto && !state.adminAuthenticated) return;

  // 1. 네트워크 상태 확인
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    updateSyncStatusUI();
    showToast('오프라인 상태입니다. 네트워크 연결 후 다시 동기화해 주세요.', 'warning');
    return;
  }

  setSyncLoadingUI(true, '네트워크 및 Firebase 연결 상태를 확인하고 있습니다...');

  try {
    // 로컬 폴백 상태였다면 재연결 시도
    if (!isCloudConnected() && typeof syncCallbacks.reconnectFirebase === 'function') {
      await syncCallbacks.reconnectFirebase();
    }
    if (!isCloudConnected()) {
      showToast('Firebase 클라우드에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.', 'error');
      return;
    }

    // 2. 클라우드 데이터 다운로드
    setSyncLoadingUI(true, '클라우드 데이터를 다운로드하고 있습니다...');
    const cloud = await fetchFullCloudDataset();

    // 3. 로컬 데이터 수집 (메모리 + IndexedDB 캐시)
    setSyncLoadingUI(true, '로컬 데이터와 클라우드 변경사항을 비교하고 있습니다...');
    const cached = await readLocalSnapshot();
    const localSnap = buildCurrentMemorySnapshot(cached);

    const cloudEventMap = new Map(cloud.events.map(e => [e.id, e]));
    const localEventMap = new Map(localSnap.events.map(e => [e.id, e]));

    const fs = runtime.fsMod;
    const db = runtime.db;
    const uploadOps = [];
    let uploadedCount = 0;
    let downloadedCount = 0;

    // 3-1. 행사(events) 양방향 병합
    const mergedEventsMap = new Map();
    const allEventIds = new Set([...cloudEventMap.keys(), ...localEventMap.keys()]);

    for (const evId of allEventIds) {
      if (evId === 'sample_local_event') continue; // 로컬 전용 임시 샘플 제외
      const cEv = cloudEventMap.get(evId);
      const lEv = localEventMap.get(evId);
      const cTime = Number(cEv?.updatedAt || cEv?.createdAt || 0);
      const lTime = Number(lEv?.updatedAt || lEv?.createdAt || 0);
      const isLocalDirty = syncState.dirtyEventIds.has(evId);

      if (lEv && (!cEv || isLocalDirty && lTime >= cTime || lTime > cTime)) {
        const { id, ...payload } = lEv;
        payload.updatedAt = payload.updatedAt || Date.now();
        uploadOps.push({
          ref: fs.doc(db, 'artifacts', appId, 'public', 'data', 'events', evId),
          data: payload
        });
        mergedEventsMap.set(evId, { id: evId, ...payload });
        uploadedCount++;
      } else if (cEv) {
        mergedEventsMap.set(evId, cEv);
        if (!lEv || cTime > lTime) downloadedCount++;
      }
    }

    // 3-2. 발주(eventOrders) 양방향 병합
    const mergedOrders = {};
    const allOrderIds = new Set([
      ...Object.keys(cloud.ordersByEvent || {}),
      ...Object.keys(localSnap.ordersByEvent || {})
    ]);
    for (const evId of allOrderIds) {
      if (evId === 'sample_local_event') continue;
      const cOrd = cloud.ordersByEvent[evId];
      const lOrd = localSnap.ordersByEvent[evId];
      const cTime = Number(cOrd?.updatedAt || 0);
      const lTime = Number(lOrd?.updatedAt || 0);
      if (lOrd && (!cOrd || lTime > cTime)) {
        if (checkFirestorePayloadSize(lOrd, '발주내역')) {
          uploadOps.push({ ref: getOrdersDocRef(evId), data: lOrd });
          mergedOrders[evId] = lOrd;
          uploadedCount++;
        }
      } else if (cOrd) {
        mergedOrders[evId] = cOrd;
        if (!lOrd || cTime > lTime) downloadedCount++;
      }
    }

    // 3-3. 지출(eventExpenses) 양방향 병합
    const mergedExpenses = {};
    const allExpenseIds = new Set([
      ...Object.keys(cloud.expensesByEvent || {}),
      ...Object.keys(localSnap.expensesByEvent || {})
    ]);
    for (const evId of allExpenseIds) {
      if (evId === 'sample_local_event') continue;
      const cExp = cloud.expensesByEvent[evId];
      const lExp = localSnap.expensesByEvent[evId];
      const cTime = Number(cExp?.updatedAt || 0);
      const lTime = Number(lExp?.updatedAt || 0);
      if (lExp && (!cExp || lTime > cTime)) {
        if (checkFirestorePayloadSize(lExp, '지출내역')) {
          uploadOps.push({ ref: getExpensesDocRef(evId), data: lExp });
          mergedExpenses[evId] = lExp;
          uploadedCount++;
        }
      } else if (cExp) {
        mergedExpenses[evId] = cExp;
        if (!lExp || cTime > lTime) downloadedCount++;
      }
    }

    // 3-4. 근무·경비 기록(workLogs_{eventId}) 양방향 병합
    const mergedWorkLogs = {};
    const allLogEventIds = new Set([
      ...Object.keys(cloud.workLogsByEvent || {}),
      ...Object.keys(localSnap.workLogsByEvent || {})
    ]);
    for (const evId of allLogEventIds) {
      if (evId === 'sample_local_event') continue;
      const cMap = new Map((cloud.workLogsByEvent[evId] || []).map(l => [l.id, l]));
      const lMap = new Map((localSnap.workLogsByEvent[evId] || []).map(l => [l.id, l]));
      const logIds = new Set([...cMap.keys(), ...lMap.keys()]);
      const mergedList = [];
      for (const lid of logIds) {
        const cLog = cMap.get(lid);
        const lLog = lMap.get(lid);
        const cTime = Number(cLog?.updatedAt || 0);
        const lTime = Number(lLog?.updatedAt || 0);
        if (lLog && (!cLog || lTime > cTime)) {
          const { id, ...logPayload } = lLog;
          uploadOps.push({
            ref: fs.doc(db, 'artifacts', appId, 'public', 'data', `workLogs_${evId}`, lid),
            data: logPayload
          });
          mergedList.push(lLog);
          uploadedCount++;
        } else if (cLog) {
          mergedList.push(cLog);
          if (!lLog || cTime > lTime) downloadedCount++;
        }
      }
      mergedWorkLogs[evId] = mergedList.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    }

    // 4. 업로드 실행
    if (uploadOps.length > 0) {
      setSyncLoadingUI(true, `로컬 변경사항 ${uploadOps.length}건을 클라우드에 업로드하고 있습니다...`);
      await runLocalCloudWrite(() => commitSetOperationsInChunks(uploadOps));
    }

    // 5. 병합 결과를 메모리 및 로컬 IndexedDB에 저장
    setSyncLoadingUI(true, '로컬 백업 캐시를 최신 상태로 갱신하고 있습니다...');
    state.events = sortEventsList(Array.from(mergedEventsMap.values()));
    localOrdersDocs.clear();
    Object.entries(mergedOrders).forEach(([k, v]) => localOrdersDocs.set(k, v));
    localExpensesDocs.clear();
    Object.entries(mergedExpenses).forEach(([k, v]) => localExpensesDocs.set(k, v));
    localWorkLogsByEvent.clear();
    Object.entries(mergedWorkLogs).forEach(([k, v]) => localWorkLogsByEvent.set(k, v));

    if (state.selectedEventId) {
      state.workLogs = [...(mergedWorkLogs[state.selectedEventId] || [])];
      if (mergedOrders[state.selectedEventId]) {
        state.ordersRemoteDoc = mergedOrders[state.selectedEventId];
        state.ordersRemoteLoadedEventId = state.selectedEventId;
      }
      if (mergedExpenses[state.selectedEventId]) {
        state.expensesRemoteDoc = mergedExpenses[state.selectedEventId];
        state.expensesRemoteLoadedEventId = state.selectedEventId;
      }
    }

    if (cloud.settings?.adminPassword) state.adminPassword = cloud.settings.adminPassword;
    if (cloud.settings?.staffPasswords) state.staffPasswords = { ...state.staffPasswords, ...cloud.settings.staffPasswords };

    syncState.dirtyEventIds.clear();
    syncState.lastSyncedAt = Date.now();
    syncState.lastLocalSavedAt = syncState.lastSyncedAt;
    syncState.lastSyncSummary = `업로드 ${uploadedCount}건 · 다운로드 ${downloadedCount}건 (총 행사 ${state.events.length}건)`;

    await writeLocalSnapshot({
      version: 1,
      appId,
      exportedAt: syncState.lastSyncedAt,
      lastSyncedAt: syncState.lastSyncedAt,
      dirtyEventIds: [],
      events: state.events,
      ordersByEvent: mergedOrders,
      expensesByEvent: mergedExpenses,
      workLogsByEvent: mergedWorkLogs,
      settings: {
        adminPassword: state.adminPassword,
        staffPasswords: state.staffPasswords
      }
    });

    updateSyncStatusUI();
    syncCallbacks.renderApp?.();
    showToast(`클라우드 양방향 동기화 완료! (업로드 ${uploadedCount}건 · 다운로드 ${downloadedCount}건)`);
  } catch (err) {
    console.warn('양방향 동기화 오류:', err);
    showToast('클라우드 동기화 중 오류가 발생했습니다. 네트워크 상태를 확인해 주세요.', 'error');
  } finally {
    setSyncLoadingUI(false);
    updateSyncStatusUI();
  }
}

// =========================================================================
// 로컬 백업 파일(.json) 다운로드
// =========================================================================
export async function exportLocalBackupJson() {
  if (!requireAdminAuth()) return;
  if (syncState.isSyncing) return;

  setSyncLoadingUI(true, '전체 데이터를 수집해 로컬 백업 파일을 생성하고 있습니다...');
  try {
    let backupObj;
    if (isCloudConnected() && navigator.onLine !== false) {
      const cloud = await fetchFullCloudDataset();
      backupObj = {
        version: 1,
        appId,
        exportedAt: Date.now(),
        source: 'firebase_cloud',
        ...cloud
      };
      await writeLocalSnapshot({ ...backupObj, lastSyncedAt: Date.now(), dirtyEventIds: [] });
      syncState.lastLocalSavedAt = backupObj.exportedAt;
    } else {
      const cached = await readLocalSnapshot();
      backupObj = {
        ...buildCurrentMemorySnapshot(cached),
        source: 'local_cache'
      };
    }

    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
    const filename = `ImyooStudio_Backup_${getLocalDateStr(now)}_${hhmm}.json`;
    const blob = new Blob([JSON.stringify(backupObj, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.setAttribute('download', filename);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    showToast(`로컬 백업 파일(${filename})이 다운로드되었습니다. (행사 ${backupObj.events.length}건)`);
  } catch (err) {
    console.warn('로컬 백업 생성 오류:', err);
    showToast('로컬 백업 파일 생성 중 오류가 발생했습니다.', 'error');
  } finally {
    setSyncLoadingUI(false);
    updateSyncStatusUI();
  }
}

// =========================================================================
// 로컬 백업 파일(.json) 선택 → 미리보기 → 복원 (로컬 + 클라우드 업로드)
// =========================================================================
export function handleBackupRestoreFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(String(e.target.result || ''));
      if (!parsed || !Array.isArray(parsed.events)) {
        showToast('올바른 Imyoo Studio 백업 JSON 파일이 아닙니다.', 'error');
        return;
      }
      syncState.pendingRestoreData = parsed;
      syncState.pendingRestoreFileName = file.name;

      const orderCnt = Object.keys(parsed.ordersByEvent || {}).length;
      const expCnt = Object.keys(parsed.expensesByEvent || {}).length;
      const logCnt = Object.values(parsed.workLogsByEvent || {}).reduce((s, arr) => s + (Array.isArray(arr) ? arr.length : 0), 0);

      const previewEl = document.getElementById('sync-restore-preview');
      const infoEl = document.getElementById('sync-restore-preview-text');
      if (infoEl) {
        infoEl.innerHTML = `<strong>${escapeHtml(file.name)}</strong> (${formatDateTimeShort(parsed.exportedAt)})<br/>행사 <strong>${parsed.events.length}건</strong> · 발주 <strong>${orderCnt}건</strong> · 지출 <strong>${expCnt}건</strong> · 근무/경비 <strong>${logCnt}건</strong>`;
      }
      previewEl?.classList.remove('hidden');
    } catch (err) {
      console.warn('백업 파일 파싱 오류:', err);
      showToast('백업 파일을 읽는 중 오류가 발생했습니다. JSON 형식을 확인해 주세요.', 'error');
    }
  };
  reader.readAsText(file, 'utf-8');
}

export function cancelBackupRestorePreview() {
  syncState.pendingRestoreData = null;
  syncState.pendingRestoreFileName = '';
  const fileEl = document.getElementById('sync-restore-file-input');
  if (fileEl) fileEl.value = '';
  document.getElementById('sync-restore-preview')?.classList.add('hidden');
}

export async function confirmRestoreFromBackup() {
  if (!requireAdminAuth()) return;
  const data = syncState.pendingRestoreData;
  if (!data || !Array.isArray(data.events)) {
    showToast('복원할 백업 파일을 먼저 선택해 주세요.', 'warning');
    return;
  }

  setSyncLoadingUI(true, '백업 데이터를 로컬 및 클라우드에 복원하고 있습니다...');
  try {
    // 1. 로컬 메모리 및 IndexedDB에 먼저 복원
    state.events = sortEventsList(data.events.map(ev => ({ ...ev })));
    localOrdersDocs.clear();
    Object.entries(data.ordersByEvent || {}).forEach(([k, v]) => localOrdersDocs.set(k, v));
    localExpensesDocs.clear();
    Object.entries(data.expensesByEvent || {}).forEach(([k, v]) => localExpensesDocs.set(k, v));
    localWorkLogsByEvent.clear();
    Object.entries(data.workLogsByEvent || {}).forEach(([k, v]) => localWorkLogsByEvent.set(k, v));

    if (data.settings?.adminPassword) state.adminPassword = String(data.settings.adminPassword);
    if (data.settings?.staffPasswords) state.staffPasswords = { ...data.settings.staffPasswords };

    // 2. 온라인 & Firebase 연결 시 클라우드에도 일괄 업로드
    let cloudUploaded = false;
    if (navigator.onLine !== false && isCloudConnected()) {
      setSyncLoadingUI(true, '복원된 데이터를 Firebase 클라우드에 업로드하고 있습니다...');
      const fs = runtime.fsMod;
      const db = runtime.db;
      const ops = [];

      data.events.forEach(ev => {
        if (!ev?.id) return;
        const { id, ...payload } = ev;
        ops.push({ ref: fs.doc(db, 'artifacts', appId, 'public', 'data', 'events', id), data: payload });
      });
      Object.entries(data.ordersByEvent || {}).forEach(([evId, ord]) => {
        if (ord && checkFirestorePayloadSize(ord, '발주내역')) {
          ops.push({ ref: getOrdersDocRef(evId), data: ord });
        }
      });
      Object.entries(data.expensesByEvent || {}).forEach(([evId, exp]) => {
        if (exp && checkFirestorePayloadSize(exp, '지출내역')) {
          ops.push({ ref: getExpensesDocRef(evId), data: exp });
        }
      });
      Object.entries(data.workLogsByEvent || {}).forEach(([evId, logs]) => {
        (Array.isArray(logs) ? logs : []).forEach(l => {
          if (!l?.id) return;
          const { id, ...logPayload } = l;
          ops.push({ ref: fs.doc(db, 'artifacts', appId, 'public', 'data', `workLogs_${evId}`, id), data: logPayload });
        });
      });
      if (data.settings?.adminPassword) {
        ops.push({
          ref: fs.doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'admin'),
          data: { password: String(data.settings.adminPassword), updatedAt: Date.now() }
        });
      }
      if (data.settings?.staffPasswords) {
        ops.push({
          ref: fs.doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'staffPasswords'),
          data: { passwords: data.settings.staffPasswords, updatedAt: Date.now() }
        });
      }

      if (ops.length > 0) {
        await runLocalCloudWrite(() => commitSetOperationsInChunks(ops));
      }
      cloudUploaded = true;
      syncState.lastSyncedAt = Date.now();
      syncState.dirtyEventIds.clear();
    } else {
      data.events.forEach(ev => { if (ev?.id) syncState.dirtyEventIds.add(ev.id); });
    }

    syncState.lastLocalSavedAt = Date.now();
    await writeLocalSnapshot({
      ...data,
      exportedAt: syncState.lastLocalSavedAt,
      lastSyncedAt: syncState.lastSyncedAt,
      dirtyEventIds: Array.from(syncState.dirtyEventIds)
    });

    cancelBackupRestorePreview();
    syncCallbacks.renderApp?.();
    showToast(
      cloudUploaded
        ? `백업 복원 및 클라우드 업로드가 완료되었습니다! (행사 ${data.events.length}건)`
        : `오프라인 상태이므로 로컬 캐시에 복원되었습니다. 온라인 연결 후 동기화를 실행해 주세요.`,
      cloudUploaded ? 'success' : 'warning'
    );
  } catch (err) {
    console.warn('백업 복원 오류:', err);
    showToast('백업 복원 중 오류가 발생했습니다.', 'error');
  } finally {
    setSyncLoadingUI(false);
    updateSyncStatusUI();
  }
}

// =========================================================================
// 로컬 캐시(IndexedDB)에서 즉시 복구 (오프라인 진입 시 활용)
// =========================================================================
export async function hydrateFromLocalBackupCache() {
  const cached = await readLocalSnapshot();
  if (!cached || !Array.isArray(cached.events) || cached.events.length === 0) return false;

  syncState.lastSyncedAt = cached.lastSyncedAt || null;
  syncState.lastLocalSavedAt = cached.exportedAt || null;
  if (Array.isArray(cached.dirtyEventIds)) {
    cached.dirtyEventIds.forEach(id => syncState.dirtyEventIds.add(id));
  }

  // 클라우드 미연결(오프라인) 상태라면 캐시된 실제 데이터를 메모리로 복원
  if (!isCloudConnected()) {
    state.events = sortEventsList(cached.events.map(ev => ({ ...ev })));
    localOrdersDocs.clear();
    Object.entries(cached.ordersByEvent || {}).forEach(([k, v]) => localOrdersDocs.set(k, v));
    localExpensesDocs.clear();
    Object.entries(cached.expensesByEvent || {}).forEach(([k, v]) => localExpensesDocs.set(k, v));
    localWorkLogsByEvent.clear();
    Object.entries(cached.workLogsByEvent || {}).forEach(([k, v]) => localWorkLogsByEvent.set(k, v));
    if (cached.settings?.adminPassword) state.adminPassword = String(cached.settings.adminPassword);
    if (cached.settings?.staffPasswords) state.staffPasswords = { ...cached.settings.staffPasswords };
    return true;
  }
  return false;
}

// =========================================================================
// 동기화 매니저 초기화 (온라인/오프라인 이벤트 및 자동 양방향 동기화 감지)
// =========================================================================
export function initSyncManager(cbs = {}) {
  syncCallbacks = cbs;
  updateSyncStatusUI();

  // 이전 로컬 캐시 메타데이터 복원
  hydrateFromLocalBackupCache().then((restoredOffline) => {
    updateSyncStatusUI();
    if (restoredOffline) {
      syncCallbacks.renderApp?.();
    }
  });

  window.addEventListener('online', () => {
    syncState.isOnline = true;
    updateSyncStatusUI();
    showToast('네트워크가 다시 연결되었습니다. 변경사항을 확인합니다.');
    if (state.adminAuthenticated && (syncState.dirtyEventIds.size > 0 || runtime.isLocalPreviewMode)) {
      runCloudTwoWaySync({ auto: true });
    }
  });

  window.addEventListener('offline', () => {
    syncState.isOnline = false;
    updateSyncStatusUI();
    showToast('오프라인 상태로 전환되었습니다. 변경사항은 로컬에 안전하게 보관됩니다.', 'warning');
  });
}