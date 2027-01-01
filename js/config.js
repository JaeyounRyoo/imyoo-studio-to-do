// =========================================================================
// Imyoo Studio - js/config.js (원본 100% 복원)
// =========================================================================

export const fallbackFirebaseConfig = {
  apiKey: "AIzaSyDvE9gAeRD5uCYdDkR379t8TnU-OVkOp8s",
  authDomain: "imyoo-studio-event-1643c.firebaseapp.com",
  projectId: "imyoo-studio-event-1643c",
  storageBucket: "imyoo-studio-event-1643c.firebasestorage.app",
  messagingSenderId: "183427770770",
  appId: "1:183427770770:web:2046021c6ffadbe9b2794b",
  measurementId: "G-24EL05YD02"
};

export const rawAppId = typeof __app_id !== 'undefined' && __app_id ? String(__app_id) : 'imyoo-studio-project-pro';
export const appId = rawAppId.replace(/\//g, '_');

export function resolveFirebaseConfig() {
  try {
    if (typeof __firebase_config !== 'undefined' && __firebase_config) {
      const parsed = typeof __firebase_config === 'string'
        ? JSON.parse(__firebase_config)
        : __firebase_config;
      if (parsed && typeof parsed === 'object' && parsed.apiKey && parsed.projectId) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('__firebase_config 파싱 실패, 기본 설정 사용:', e);
  }
  return fallbackFirebaseConfig;
}

export const firebaseConfig = resolveFirebaseConfig();

export const FIRESTORE_SAFE_DOC_BYTES = 950 * 1024;
export const FIRESTORE_BATCH_LIMIT = 450;

export const EXPENSE_FIELDS = ['transport', 'taxi', 'meal', 'snack', 'lodging', 'etc'];

export const RATE_OPTIONS = {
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

export function createEmptyExpenseCategory() {
  return {
    sheetName: '',
    headers: [],
    rows: [],
    amountColIdx: -1,
    filterSummary: '',
    missingFilterCols: []
  };
}

export function createSampleEventPayload() {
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