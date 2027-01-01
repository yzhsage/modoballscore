/* 由 tools/build.mjs 從 src/app.jsx 編譯產生，請勿直接修改；改 src/app.jsx 後跑 npm run build。 */
const {
  useState,
  useEffect,
  useMemo,
  useRef
} = React;

/* ---------------------------------------------------------
   雲端資料庫 (Firebase Realtime Database)
--------------------------------------------------------- */
const FIREBASE_URL = 'https://modoballscore-default-rtdb.asia-southeast1.firebasedatabase.app';

/* ---------------------------------------------------------
   登入 (Firebase Auth REST)
   FIREBASE_API_KEY 必填：到 Firebase 主控台「專案設定 → 一般 →
   您的應用程式」查看 Web 應用程式的 apiKey 後填入下方引號內
   （若專案還沒有 Web 應用程式，先新增一個再複製 apiKey）。
   apiKey 是公開的專案識別碼、不是密碼；真正的存取控制靠
   Realtime Database 規則（見 repo 根目錄 firebase.rules.json）。
--------------------------------------------------------- */
const FIREBASE_API_KEY = 'AIzaSyBQuP10gqxSdNC_4iaW99Fd6-Em5l0tpso';

// 只有這兩個帳號能使用記分本，UID 對應記錄者身分；
// 資料庫規則也只允許這兩個 UID 讀寫，兩邊要保持一致。
const AUTH_ALLOWED_USERS = {
  'w13ldj5fwkP4Y97V0bgPfoT4Xfo1': '爸爸',
  'ULLk1oNBrQUQuwM5QBMQID0t4593': '媽媽'
};
const LOCAL_AUTH_KEY = 'modoballscore-auth-v1';
// ID token 有效期 1 小時；到期前 60 秒就先換新，避免請求送出時剛好過期。
const ID_TOKEN_REFRESH_BUFFER_MS = 60 * 1000;
let currentIdToken = null; // 只放記憶體，不寫入 localStorage
let currentIdTokenExpiresAt = 0;
let refreshIdTokenPromise = null;
let authInvalidListener = null;
function readStoredAuth() {
  try {
    const stored = safeJsonParse(localStorage.getItem(LOCAL_AUTH_KEY), null);
    if (!stored || !stored.refreshToken || !AUTH_ALLOWED_USERS[stored.uid]) return null;
    return {
      refreshToken: String(stored.refreshToken),
      uid: stored.uid,
      email: stored.email || ''
    };
  } catch (e) {
    return null;
  }
}
function writeStoredAuth(auth) {
  try {
    localStorage.setItem(LOCAL_AUTH_KEY, JSON.stringify(auth));
  } catch (e) {
    console.error('auth local setting error', e);
  }
}
function clearStoredAuth() {
  currentIdToken = null;
  currentIdTokenExpiresAt = 0;
  try {
    localStorage.removeItem(LOCAL_AUTH_KEY);
  } catch (e) {
    console.error('auth local clear error', e);
  }
}
function setCurrentIdToken(token, expiresInSeconds) {
  currentIdToken = token || null;
  const seconds = Number(expiresInSeconds);
  currentIdTokenExpiresAt = currentIdToken && Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : 0;
}
function onAuthInvalid(listener) {
  authInvalidListener = listener;
}
function notifyAuthInvalid() {
  if (authInvalidListener) authInvalidListener();
}
function makeAuthError(code, message, definitive = false) {
  const err = new Error(message);
  err.code = code;
  // definitive = 登入狀態確定失效（refresh token 被撤銷等），要回登入畫面；
  // 網路錯誤不是 definitive，保留登入狀態、之後自動重試。
  err.definitive = definitive;
  return err;
}
const AUTH_ERROR_MESSAGES = {
  MISSING_API_KEY: '尚未設定 Firebase API Key，請先完成設定後再登入。',
  API_KEY_INVALID: 'Firebase API Key 設定不正確，請檢查 src/app.jsx 的 FIREBASE_API_KEY。',
  'API key not valid.': 'Firebase API Key 設定不正確，請檢查 src/app.jsx 的 FIREBASE_API_KEY。',
  INVALID_EMAIL: '電子郵件格式不正確，請重新確認。',
  EMAIL_NOT_FOUND: '帳號或密碼不正確，請重新確認。',
  INVALID_PASSWORD: '帳號或密碼不正確，請重新確認。',
  INVALID_LOGIN_CREDENTIALS: '帳號或密碼不正確，請重新確認。',
  USER_DISABLED: '這個帳號已被停用，請聯絡管理者。',
  TOO_MANY_ATTEMPTS_TRY_LATER: '登入失敗次數太多，請稍後再試。',
  UID_NOT_ALLOWED: '這個帳號沒有使用記分本的權限，請改用爸爸或媽媽的帳號登入。',
  NOT_SIGNED_IN: '尚未登入。',
  NETWORK_ERROR: '無法連線到登入服務，請確認網路後再試一次。'
};
async function readAuthError(res, fallbackCode) {
  let rawCode = fallbackCode;
  try {
    const body = await res.json();
    rawCode = body && body.error && body.error.message || body && body.error_description || rawCode;
  } catch (e) {/* 回應不是 JSON 時用預設代碼 */}
  const code = String(rawCode).split(/[\s:]/)[0];
  return {
    code,
    message: AUTH_ERROR_MESSAGES[rawCode] || AUTH_ERROR_MESSAGES[code] || '登入失敗，請再試一次。'
  };
}
async function signInWithPassword(email, password) {
  if (!FIREBASE_API_KEY) throw makeAuthError('MISSING_API_KEY', AUTH_ERROR_MESSAGES.MISSING_API_KEY);
  let res;
  try {
    res = await fetchWithTimeout(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(FIREBASE_API_KEY)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email,
        password,
        returnSecureToken: true
      })
    });
  } catch (e) {
    throw makeAuthError('NETWORK_ERROR', AUTH_ERROR_MESSAGES.NETWORK_ERROR);
  }
  if (!res.ok) {
    const {
      code,
      message
    } = await readAuthError(res, 'SIGN_IN_FAILED');
    throw makeAuthError(code, message);
  }
  const body = await res.json();
  if (!AUTH_ALLOWED_USERS[body.localId]) {
    throw makeAuthError('UID_NOT_ALLOWED', AUTH_ERROR_MESSAGES.UID_NOT_ALLOWED, true);
  }
  setCurrentIdToken(body.idToken, body.expiresIn);
  const auth = {
    refreshToken: body.refreshToken,
    uid: body.localId,
    email: body.email || email
  };
  writeStoredAuth(auth);
  return auth;
}
async function refreshIdToken() {
  if (refreshIdTokenPromise) return refreshIdTokenPromise;
  const stored = readStoredAuth();
  if (!stored) throw makeAuthError('NOT_SIGNED_IN', AUTH_ERROR_MESSAGES.NOT_SIGNED_IN, true);
  if (!FIREBASE_API_KEY) throw makeAuthError('MISSING_API_KEY', AUTH_ERROR_MESSAGES.MISSING_API_KEY);
  refreshIdTokenPromise = (async () => {
    let res;
    try {
      res = await fetchWithTimeout(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(FIREBASE_API_KEY)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: stored.refreshToken
        }).toString()
      });
    } catch (e) {
      throw makeAuthError('NETWORK_ERROR', AUTH_ERROR_MESSAGES.NETWORK_ERROR);
    }
    if (!res.ok) {
      const {
        code,
        message
      } = await readAuthError(res, 'REFRESH_FAILED');
      const definitive = ['INVALID_REFRESH_TOKEN', 'TOKEN_EXPIRED', 'USER_NOT_FOUND', 'USER_DISABLED', 'INVALID_GRANT', 'MISSING_REFRESH_TOKEN'].includes(code);
      if (definitive) {
        clearStoredAuth();
        notifyAuthInvalid();
      }
      throw makeAuthError(code, message, definitive);
    }
    const body = await res.json();
    if (!AUTH_ALLOWED_USERS[body.user_id]) {
      clearStoredAuth();
      notifyAuthInvalid();
      throw makeAuthError('UID_NOT_ALLOWED', AUTH_ERROR_MESSAGES.UID_NOT_ALLOWED, true);
    }
    setCurrentIdToken(body.id_token, body.expires_in);
    // refresh token 可能會輪替，每次都存最新的一組。
    writeStoredAuth({
      refreshToken: body.refresh_token || stored.refreshToken,
      uid: body.user_id,
      email: stored.email
    });
    return currentIdToken;
  })();
  try {
    return await refreshIdTokenPromise;
  } finally {
    refreshIdTokenPromise = null;
  }
}
async function getValidIdToken(forceRefresh = false) {
  if (!forceRefresh && currentIdToken && Date.now() < currentIdTokenExpiresAt - ID_TOKEN_REFRESH_BUFFER_MS) {
    return currentIdToken;
  }
  return refreshIdToken();
}
function signOut() {
  clearStoredAuth();
}
const DB_TIMEOUT_MS = 10000;
const LOCAL_CACHE_PREFIX = 'modoballscore-cache-v2:';
const LOCAL_PENDING_KEY = 'modoballscore-pending-v2';
const LOCAL_WHOAMI_KEY = 'modoballscore-who-am-i';
const LOCAL_READONLY_KEY = 'modoballscore-readonly-v1'; // 小孩唯讀模式，重開 app 仍唯讀
function safeJsonParse(value, fallback) {
  try {
    return value == null ? fallback : JSON.parse(value);
  } catch (e) {
    return fallback;
  }
}
function readLocalCache(key, fallback) {
  try {
    return safeJsonParse(localStorage.getItem(LOCAL_CACHE_PREFIX + key), fallback);
  } catch (e) {
    return fallback;
  }
}
function writeLocalCache(key, value) {
  try {
    localStorage.setItem(LOCAL_CACHE_PREFIX + key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.error('local cache write error', key, e);
    return false;
  }
}
function readWhoAmI() {
  try {
    return localStorage.getItem(LOCAL_WHOAMI_KEY) === '媽媽' ? '媽媽' : '爸爸';
  } catch (e) {
    return '爸爸';
  }
}
function writeWhoAmI(value) {
  try {
    localStorage.setItem(LOCAL_WHOAMI_KEY, value === '媽媽' ? '媽媽' : '爸爸');
  } catch (e) {
    console.error('whoAmI local setting error', e);
  }
}
function readPendingWrites() {
  try {
    const raw = safeJsonParse(localStorage.getItem(LOCAL_PENDING_KEY), {});
    return Object.fromEntries(Object.entries(raw || {}).map(([key, value]) => {
      if (value && value.type === 'patch') {
        // 舊版或損壞的 patch 可能缺 updates，送出去只會一直被拒；
        // 有 snapshot 就改成整份 put 自行修復，沒有就保留讓使用者在畫面上處理。
        if (value.updates && typeof value.updates === 'object' && Object.keys(value.updates).length) return [key, value];
        if (value.snapshot !== undefined) return [key, {
          type: 'put',
          value: value.snapshot,
          snapshot: value.snapshot,
          queuedAt: value.queuedAt
        }];
        return [key, value];
      }
      if (value && value.type === 'put') {
        if (value.value !== undefined) return [key, value];
        if (value.snapshot !== undefined) return [key, {
          ...value,
          value: value.snapshot
        }];
        return [key, value];
      }
      return [key, {
        type: 'put',
        value,
        snapshot: value
      }];
    }));
  } catch (e) {
    return {};
  }
}
const PENDING_KEY_LABELS = {
  'records-duoduo': '多多紀錄',
  'records-qiuqiu': '球球紀錄',
  'daytype-settings': '讀冊日／放假日設定',
  'daytype-overrides': '舊版日期設定',
  'settings-base-score': '起頭分',
  'settings-exchange-rate': '換算率',
  'settings-items': '項目設定'
};
function writePendingWrites(value) {
  try {
    localStorage.setItem(LOCAL_PENDING_KEY, JSON.stringify(value));
    return true;
  } catch (e) {
    console.error('pending write cache error', e);
    return false;
  }
}
function finiteNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function isCompleteNumberInput(value) {
  const text = String(value ?? '').trim();
  if (!text || text === '-' || text === '+' || text.endsWith('.')) return false;
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) && finiteNumber(text) !== null;
}
function decodeFirebaseKey(value) {
  try {
    return decodeURIComponent(value);
  } catch (e) {
    return value;
  }
}
function normalizeCollection(value) {
  if (Array.isArray(value)) return value.filter(entry => entry && typeof entry === 'object');
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).filter(([, entry]) => entry && typeof entry === 'object').map(([key, entry]) => ({
    ...entry,
    id: entry.id || decodeFirebaseKey(key)
  }));
}
function normalizeChildData(value) {
  const source = value && typeof value === 'object' ? value : {};
  const days = Object.fromEntries(Object.entries(source.days || {}).map(([date, day]) => {
    const scores = {};
    // 舊版分數以中文項目名稱為 key，讀取時對應成預設項目 id；
    // 同一天若新舊 key 並存，以新 id 的分數為準（舊 key 先寫、新 key 後寫覆蓋）。
    const entries = Object.entries(day?.scores || {}).map(([item, grade]) => [decodeFirebaseKey(item), grade]).sort(([a], [b]) => (LEGACY_ITEM_NAME_TO_ID[a] ? 0 : 1) - (LEGACY_ITEM_NAME_TO_ID[b] ? 0 : 1));
    entries.forEach(([item, grade]) => {
      scores[LEGACY_ITEM_NAME_TO_ID[item] || item] = grade;
    });
    return [date, {
      ...day,
      scores
    }];
  }));
  return {
    days,
    bonuses: normalizeCollection(source.bonuses),
    deductions: normalizeCollection(source.deductions),
    wishes: normalizeCollection(source.wishes).map(wish => ({
      ...wish,
      name: String(wish.name || ''),
      price: finiteNumber(wish.price) === null ? 0 : finiteNumber(wish.price)
    })).filter(wish => wish.name)
  };
}
function emptyDayTypeSettings() {
  return {
    duoduo: {
      overrides: {},
      ranges: []
    },
    qiuqiu: {
      overrides: {},
      ranges: []
    }
  };
}
function normalizeDayTypeSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const normalizeChildRules = childValue => {
    const child = childValue && typeof childValue === 'object' ? childValue : {};
    const rawOverrides = child.overrides && typeof child.overrides === 'object' ? child.overrides : {};
    const overrides = Object.fromEntries(Object.entries(rawOverrides).filter(([, type]) => type === 'school' || type === 'holiday'));
    const rawRanges = Array.isArray(child.ranges) ? child.ranges.map((entry, index) => [String(index), entry]) : child.ranges && typeof child.ranges === 'object' ? Object.entries(child.ranges) : [];
    const ranges = rawRanges.map(([key, entry]) => {
      const item = entry && typeof entry === 'object' ? entry : {};
      return {
        id: String(item.id || key),
        startDate: String(item.startDate || ''),
        endDate: String(item.endDate || ''),
        type: item.type === 'school' ? 'school' : item.type === 'holiday' ? 'holiday' : null
      };
    }).filter(range => range.type && /^\d{4}-\d{2}-\d{2}$/.test(range.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(range.endDate) && range.startDate <= range.endDate);
    return {
      overrides,
      ranges
    };
  };
  return {
    duoduo: normalizeChildRules(source.duoduo),
    qiuqiu: normalizeChildRules(source.qiuqiu)
  };
}
function migrateLegacyDayTypeOverrides(value) {
  const legacy = value && typeof value === 'object' ? value : {};
  const overrides = Object.fromEntries(Object.entries(legacy).filter(([, type]) => type === 'school' || type === 'holiday'));
  return {
    duoduo: {
      overrides: {
        ...overrides
      },
      ranges: []
    },
    qiuqiu: {
      overrides: {
        ...overrides
      },
      ranges: []
    }
  };
}
function resolveDayTypeSettings(value, legacyValue) {
  const source = value && typeof value === 'object' ? value : {};
  const normalized = normalizeDayTypeSettings(source);
  const legacy = migrateLegacyDayTypeOverrides(legacyValue);
  return ['duoduo', 'qiuqiu'].reduce((result, childId) => {
    const hasNewSettings = Object.prototype.hasOwnProperty.call(source, childId);
    result[childId] = hasNewSettings ? normalized[childId] : legacy[childId];
    return result;
  }, {});
}
async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DB_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}
// 所有資料庫請求都帶登入的 ID token；未登入（拿不到 token）時直接失敗，
// 不送出未授權的請求。401 代表 token 已過期或被撤銷，強制換新後重試一次。
async function dbRequest(path, options = {}, retryAfterRefresh = true) {
  const idToken = await getValidIdToken();
  const res = await fetchWithTimeout(`${FIREBASE_URL}/${path}.json?auth=${encodeURIComponent(idToken)}`, options);
  if (res.status === 401 && retryAfterRefresh) {
    if (currentIdToken === idToken) {
      currentIdTokenExpiresAt = 0;
      await getValidIdToken(true);
    }
    return dbRequest(path, options, false);
  }
  return res;
}
// 增量同步：每個 key 記住上次的 ETag 與內容，之後用 If-None-Match 條件請求；
// 雲端沒變時回 304、不下載內容，直接用記住的值。寫入成功後失效對應 key。
const dbEtags = {};
const dbEtagValues = {};
function invalidateDbEtag(key) {
  delete dbEtags[key];
  delete dbEtagValues[key];
}
function clearDbEtags() {
  Object.keys(dbEtags).forEach(invalidateDbEtag);
}
async function dbGet(key, fallback) {
  try {
    const headers = {
      'X-Firebase-ETag': 'true'
    };
    if (dbEtags[key]) headers['If-None-Match'] = dbEtags[key];
    const res = await dbRequest(key, {
      headers
    });
    if (res.status === 304) {
      const cached = Object.prototype.hasOwnProperty.call(dbEtagValues, key) ? dbEtagValues[key] : readLocalCache(key, fallback);
      // 回傳複本，避免呼叫端改到記住的內容。
      return cached && typeof cached === 'object' ? JSON.parse(JSON.stringify(cached)) : cached;
    }
    if (!res.ok) throw new Error('fetch failed');
    const val = await res.json();
    const result = val === null || val === undefined ? fallback : val;
    const etag = res.headers.get('ETag');
    if (etag) {
      dbEtags[key] = etag;
      dbEtagValues[key] = result && typeof result === 'object' ? JSON.parse(JSON.stringify(result)) : result;
    }
    return result;
  } catch (e) {
    console.error('dbGet error', key, e);
    return {
      __error: true,
      fallback
    };
  }
}
function describeWriteError(e, res) {
  if (res && !res.ok) return `雲端毋收（HTTP ${res.status}）`;
  if (e && e.name === 'AbortError') return '連線傷久';
  return '網路連袂上';
}
async function dbSet(key, value) {
  try {
    const res = await dbRequest(key, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(value)
    });
    if (!res.ok) return {
      ok: false,
      error: describeWriteError(null, res)
    };
    invalidateDbEtag(key);
    return {
      ok: true
    };
  } catch (e) {
    console.error('dbSet error', key, e);
    return {
      ok: false,
      error: describeWriteError(e)
    };
  }
}
async function dbPatch(updates) {
  try {
    const res = await dbRequest('', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(updates)
    });
    if (!res.ok) return {
      ok: false,
      error: describeWriteError(null, res)
    };
    Object.keys(updates || {}).forEach(path => invalidateDbEtag(String(path).split('/')[0]));
    return {
      ok: true
    };
  } catch (e) {
    console.error('dbPatch error', e);
    return {
      ok: false,
      error: describeWriteError(e)
    };
  }
}

/* ---------------------------------------------------------
   常數設定
--------------------------------------------------------- */
const CHILDREN = [{
  id: 'duoduo',
  name: '多多',
  color: '#0284C7',
  soft: '#E0F2FE',
  dark: '#0369A1',
  emoji: '🐷'
}, {
  id: 'qiuqiu',
  name: '球球',
  color: '#E11D48',
  soft: '#FFE4E6',
  dark: '#BE123C',
  emoji: '🐮'
}];

// 評分項目：id 是穩定識別碼（分數以 id 儲存），name 可在總分頁設定區改名，
// 改名不影響歷史分數。archived（封存）項目不出現在每日／週補登，
// 但歷史分數仍計入總分與統計。
const DEFAULT_ITEMS = {
  common: [{
    id: 'wake',
    name: '起床'
  }, {
    id: 'lunch',
    name: '中晝頓'
  }, {
    id: 'nap',
    name: '歇晝'
  }, {
    id: 'tidy',
    name: '收𨑨迌物仔'
  }, {
    id: 'dinner',
    name: '暗頓'
  }, {
    id: 'bath',
    name: '洗身軀'
  }, {
    id: 'sleep',
    name: '歇睏'
  }],
  school: [{
    id: 'school',
    name: '學校表現'
  }, {
    id: 'homework',
    name: '宿題'
  }, {
    id: 'bag',
    name: '收冊包'
  }],
  holiday: [{
    id: 'math',
    name: '算術'
  }, {
    id: 'language',
    name: '語言'
  }, {
    id: 'behavior',
    name: '行為'
  }]
};
// 舊版分數以中文名稱為 key，對應到預設 id。
const LEGACY_ITEM_NAME_TO_ID = {
  '起床': 'wake',
  '中晝頓': 'lunch',
  '歇晝': 'nap',
  '收𨑨迌物仔': 'tidy',
  '暗頓': 'dinner',
  '洗身軀': 'bath',
  '歇睏': 'sleep',
  '學校表現': 'school',
  '宿題': 'homework',
  '收冊包': 'bag',
  '算術': 'math',
  '語言': 'language',
  '行為': 'behavior'
};
const ITEM_CATEGORIES = [['common', '逐工項目'], ['school', '讀冊日特別項目'], ['holiday', '放假日特別項目']];
function cloneDefaultItems() {
  return {
    common: DEFAULT_ITEMS.common.map(item => ({
      ...item
    })),
    school: DEFAULT_ITEMS.school.map(item => ({
      ...item
    })),
    holiday: DEFAULT_ITEMS.holiday.map(item => ({
      ...item
    }))
  };
}
function emptyItemSettings() {
  return {
    duoduo: cloneDefaultItems(),
    qiuqiu: cloneDefaultItems()
  };
}
function normalizeItemList(value) {
  // Firebase 可能把陣列存成數字 key 的物件，兩種都要能讀。
  const raw = Array.isArray(value) ? value : value && typeof value === 'object' ? Object.entries(value).sort(([a], [b]) => Number(a) - Number(b)).map(([, entry]) => entry) : null;
  if (!raw) return null;
  const seen = new Set();
  return raw.filter(item => item && typeof item === 'object' && item.id && item.name).map(item => ({
    id: String(item.id),
    name: String(item.name),
    ...(item.archived ? {
      archived: true
    } : {})
  })).filter(item => seen.has(item.id) ? false : (seen.add(item.id), true));
}
function normalizeItemSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const normalizeChild = childValue => {
    const child = childValue && typeof childValue === 'object' ? childValue : {};
    const defaults = cloneDefaultItems();
    return {
      common: normalizeItemList(child.common) ?? defaults.common,
      school: normalizeItemList(child.school) ?? defaults.school,
      holiday: normalizeItemList(child.holiday) ?? defaults.holiday
    };
  };
  return {
    duoduo: normalizeChild(source.duoduo),
    qiuqiu: normalizeChild(source.qiuqiu)
  };
}
function activeItems(childItemSettings, category) {
  const list = childItemSettings?.[category];
  return (Array.isArray(list) ? list : []).filter(item => item && !item.archived);
}
function allItemsForChild(childItemSettings) {
  const settings = childItemSettings || cloneDefaultItems();
  return ITEM_CATEGORIES.flatMap(([category]) => Array.isArray(settings[category]) ? settings[category] : []);
}
function itemCategoryOf(childItemSettings, itemId) {
  const settings = childItemSettings || cloneDefaultItems();
  for (const [category] of ITEM_CATEGORIES) {
    if ((settings[category] || []).some(item => item && item.id === itemId)) return category;
  }
  return null;
}
// 當日適用的項目 id（共同 + 上課或假日其一，含封存項目：封存只隱藏輸入，歷史分數照算）。
function applicableItemIds(childItemSettings, dayType) {
  const settings = childItemSettings || cloneDefaultItems();
  const special = dayType === 'school' ? settings.school : settings.holiday;
  return new Set([...(settings.common || []), ...(special || [])].map(item => item && item.id).filter(Boolean));
}
function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
// 願望所需點數：價格除以匯率、無條件進位（與既有兌換換算一致）。
function wishPointsNeeded(price, exchangeRate) {
  const p = finiteNumber(price);
  const rate = finiteNumber(exchangeRate);
  if (p === null || p <= 0 || rate === null || rate <= 0) return 0;
  return Math.ceil(p / rate);
}
const GRADES = [{
  g: 'A',
  pt: 3
}, {
  g: 'B',
  pt: 1
}, {
  g: 'C',
  pt: 0
}, {
  g: 'D',
  pt: -1
}, {
  g: 'E',
  pt: -2
}];
const GRADE_POINTS = GRADES.reduce((m, g) => ({
  ...m,
  [g.g]: g.pt
}), {});
const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const STORAGE_KEYS = {
  duoduo: 'records-duoduo',
  qiuqiu: 'records-qiuqiu'
};

/* ---------------------------------------------------------
   日期工具
--------------------------------------------------------- */
const pad = n => String(n).padStart(2, '0');
const toDateStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDateStr = s => new Date(s + 'T00:00:00');
const addDays = (d, n) => {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
};
const getMonday = d => {
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(d, diff);
};
const weekdayIdx = d => (d.getDay() + 6) % 7;
function getDayTypeInfo(dateStr, settings = {}) {
  const safeSettings = settings && typeof settings === 'object' ? settings : {};
  const directOverride = safeSettings.overrides?.[dateStr];
  if (directOverride === 'school' || directOverride === 'holiday') {
    return {
      type: directOverride,
      source: 'date',
      range: null
    };
  }
  const ranges = Array.isArray(safeSettings.ranges) ? safeSettings.ranges : [];
  const range = [...ranges].reverse().find(item => item && item.startDate <= dateStr && dateStr <= item.endDate);
  if (range) return {
    type: range.type,
    source: 'range',
    range
  };
  const idx = weekdayIdx(parseDateStr(dateStr));
  return {
    type: idx >= 5 ? 'holiday' : 'school',
    source: 'default',
    range: null
  };
}
function getDayType(dateStr, settings = {}) {
  return getDayTypeInfo(dateStr, settings).type;
}
function itemsForDayType(type, childItemSettings) {
  const settings = childItemSettings || cloneDefaultItems();
  return type === 'school' ? [...activeItems(settings, 'common'), ...activeItems(settings, 'school')] : [...activeItems(settings, 'common'), ...activeItems(settings, 'holiday')];
}
function getWeekDateStrs(mondayStr) {
  const m = parseDateStr(mondayStr);
  return Array.from({
    length: 7
  }, (_, i) => toDateStr(addDays(m, i)));
}
function dateLabel(dateStr) {
  const d = parseDateStr(dateStr);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/* ---------------------------------------------------------
   計分工具
--------------------------------------------------------- */
function emptyChildData() {
  return {
    days: {},
    bonuses: [],
    deductions: [],
    wishes: []
  };
}

// 某一天的項目小計：只算當日日型適用的項目（共同 + 上課或假日其一）。
// 改日型後不適用項目的舊分數保留在資料裡、不計入，改回來就恢復計算。
function dayScoreTotal(day, dateStr, dayTypeSettingsForChild, childItemSettings) {
  if (!day || !day.scores) return 0;
  const applicable = applicableItemIds(childItemSettings, getDayType(dateStr, dayTypeSettingsForChild));
  let total = 0;
  Object.entries(day.scores).forEach(([itemId, grade]) => {
    if (!applicable.has(itemId)) return;
    const pt = GRADE_POINTS[grade];
    if (pt !== undefined) total += pt;
  });
  return total;
}
function allTimeTotalForChild(childData = emptyChildData(), base = 0, dayTypeSettingsForChild, childItemSettings) {
  const safeData = childData || emptyChildData();
  const safeDays = safeData.days || {};
  const safeBonuses = Array.isArray(safeData.bonuses) ? safeData.bonuses : [];
  const safeDeductions = Array.isArray(safeData.deductions) ? safeData.deductions : [];
  const safeBaseValue = finiteNumber(base);
  const safeBase = safeBaseValue === null ? 0 : safeBaseValue;
  let itemScore = 0;
  Object.entries(safeDays).forEach(([dateStr, day]) => {
    itemScore += dayScoreTotal(day, dateStr, dayTypeSettingsForChild, childItemSettings);
  });
  const bonusScore = safeBonuses.reduce((s, b) => {
    const n = finiteNumber(b?.points);
    return s + (n === null ? 0 : n);
  }, 0);
  const deductionScore = safeDeductions.reduce((s, d) => {
    const n = finiteNumber(d?.points);
    return s + (n === null ? 0 : n);
  }, 0);
  const total = safeBase + itemScore + bonusScore - deductionScore;
  return {
    itemScore,
    bonusScore,
    deductionScore,
    total
  };
}
function weekTotalForChild(childData = emptyChildData(), mondayStr, dayTypeSettingsForChild, childItemSettings) {
  const safeChildData = childData || emptyChildData();
  const safeDays = safeChildData.days || {};
  const safeBonuses = Array.isArray(safeChildData.bonuses) ? safeChildData.bonuses : [];
  const dateStrs = getWeekDateStrs(mondayStr);
  let dailyTotal = 0;
  const itemTotals = {};
  dateStrs.forEach(ds => {
    const day = safeDays[ds];
    if (!day) return;
    const applicable = applicableItemIds(childItemSettings, getDayType(ds, dayTypeSettingsForChild));
    Object.entries(day.scores || {}).forEach(([item, grade]) => {
      if (!applicable.has(item)) return;
      const pt = GRADE_POINTS[grade];
      if (pt === undefined) return;
      dailyTotal += pt;
      itemTotals[item] = (itemTotals[item] || 0) + pt;
    });
  });
  const bonusEntries = safeBonuses.filter(b => b && dateStrs.includes(b.date));
  const bonusTotal = bonusEntries.reduce((s, b) => {
    const n = finiteNumber(b?.points);
    return s + (n === null ? 0 : n);
  }, 0);
  return {
    dailyTotal,
    itemTotals,
    bonusTotal,
    bonusEntries: bonusEntries.sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    grandTotal: dailyTotal + bonusTotal
  };
}
function itemWeekTotal(childData = emptyChildData(), mondayStr, item, dayTypeSettingsForChild, childItemSettings) {
  const safeChildData = childData || emptyChildData();
  const safeDays = safeChildData.days || {};
  const dateStrs = getWeekDateStrs(mondayStr);
  const category = itemCategoryOf(childItemSettings, item);
  let total = 0;
  dateStrs.forEach(ds => {
    // 特別項目只算適用日型的日子；共同項目每天都算。
    if (category === 'school' || category === 'holiday') {
      if (getDayType(ds, dayTypeSettingsForChild) !== category) return;
    }
    const grade = safeDays[ds]?.scores?.[item];
    const pt = GRADE_POINTS[grade];
    // 未評分、空值或未知等級都視為 0，不能讓 total 變成 NaN。
    if (typeof pt === 'number' && Number.isFinite(pt)) total += pt;
  });
  return Number.isFinite(total) ? total : 0;
}

/* ---------------------------------------------------------
   SVG 折線圖
--------------------------------------------------------- */
function MiniLineChart({
  data,
  seriesKeys,
  colors,
  height = 200
}) {
  const width = 600;
  const padding = {
    top: 16,
    right: 16,
    bottom: 28,
    left: 12
  };
  const values = data.flatMap(d => seriesKeys.map(k => Number(d[k]) || 0));
  let minV = Math.min(0, ...values);
  let maxV = Math.max(1, ...values);
  if (minV === maxV) {
    minV -= 1;
    maxV += 1;
  }
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const xStep = data.length > 1 ? innerW / (data.length - 1) : 0;
  const xScale = i => padding.left + i * xStep;
  const yScale = v => padding.top + innerH - (v - minV) / (maxV - minV || 1) * innerH;
  const showEvery = Math.max(1, Math.ceil(data.length / 6));
  return /*#__PURE__*/React.createElement("svg", {
    viewBox: `0 0 ${width} ${height}`,
    style: {
      width: '100%',
      height,
      display: 'block'
    }
  }, minV < 0 && maxV > 0 && /*#__PURE__*/React.createElement("line", {
    x1: padding.left,
    x2: width - padding.right,
    y1: yScale(0),
    y2: yScale(0),
    stroke: "#CBD5E1",
    strokeDasharray: "4 4",
    strokeWidth: "1.5"
  }), seriesKeys.map((k, si) => {
    const points = data.map((d, i) => `${xScale(i)},${yScale(Number(d[k]) || 0)}`).join(' ');
    return /*#__PURE__*/React.createElement("g", {
      key: k
    }, /*#__PURE__*/React.createElement("polyline", {
      points: points,
      fill: "none",
      stroke: colors[si],
      strokeWidth: "3.5",
      strokeLinejoin: "round",
      strokeLinecap: "round"
    }), data.map((d, i) => /*#__PURE__*/React.createElement("circle", {
      key: i,
      cx: xScale(i),
      cy: yScale(Number(d[k]) || 0),
      r: "4.5",
      fill: "#fff",
      stroke: colors[si],
      strokeWidth: "3"
    })));
  }), data.map((d, i) => (i % showEvery === 0 || i === data.length - 1) && /*#__PURE__*/React.createElement("text", {
    key: i,
    x: xScale(i),
    y: height - 6,
    fontSize: "11",
    textAnchor: "middle",
    fill: "#64748B",
    fontWeight: "600",
    fontFamily: "Fredoka, sans-serif"
  }, d.label)));
}
function ChartLegend({
  items
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "trend-legend"
  }, items.map(it => /*#__PURE__*/React.createElement("span", {
    key: it.label
  }, /*#__PURE__*/React.createElement("i", {
    style: {
      background: it.color
    }
  }), it.label)));
}

/* ---------------------------------------------------------
   小元件
--------------------------------------------------------- */
function GradeChips({
  value,
  onChange
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "grade-row"
  }, GRADES.map(g => /*#__PURE__*/React.createElement("button", {
    key: g.g,
    type: "button",
    className: `grade-chip grade-${g.g}${value === g.g ? ' active' : ''}`,
    onClick: () => onChange(value === g.g ? null : g.g)
  }, g.g === 'A' && /*#__PURE__*/React.createElement("span", {
    className: "grade-star"
  }, "\u2605"), /*#__PURE__*/React.createElement("span", {
    className: "grade-letter"
  }, g.g), /*#__PURE__*/React.createElement("span", {
    className: "grade-pt"
  }, g.pt > 0 ? `+${g.pt}` : g.pt))));
}
function ChildSwitch({
  activeId,
  onChange
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "child-switch"
  }, CHILDREN.map(c => /*#__PURE__*/React.createElement("button", {
    key: c.id,
    type: "button",
    className: `child-pill allow ${c.id}${activeId === c.id ? ' active' : ''}`,
    onClick: () => onChange(c.id)
  }, /*#__PURE__*/React.createElement("span", {
    className: "child-emoji"
  }, c.emoji), c.name)));
}
function DateNav({
  dateStr,
  onPrev,
  onNext,
  onToday,
  dayType,
  overrideActive,
  rangeActive,
  onSetOverride,
  onOpenRangeSettings
}) {
  const [editing, setEditing] = useState(false);
  const d = parseDateStr(dateStr);
  const rangeLabel = rangeActive?.range ? `${rangeActive.range.startDate} ～ ${rangeActive.range.endDate}` : '';
  return /*#__PURE__*/React.createElement("div", {
    className: "date-nav"
  }, /*#__PURE__*/React.createElement("button", {
    className: "icon-btn allow",
    onClick: onPrev
  }, "\u2039"), /*#__PURE__*/React.createElement("div", {
    className: "date-nav-center"
  }, /*#__PURE__*/React.createElement("div", {
    className: "date-nav-label"
  }, d.getMonth() + 1, "\u6708", d.getDate(), "\u65E5 ", /*#__PURE__*/React.createElement("span", {
    className: "weekday"
  }, "\u79AE\u62DC", WEEKDAY_LABELS[weekdayIdx(d)])), !editing ? /*#__PURE__*/React.createElement("button", {
    className: `daytype-badge ${dayType}`,
    onClick: () => setEditing(true)
  }, dayType === 'school' ? '🏫 讀冊日' : '🎈 放假日', " \u270E") : /*#__PURE__*/React.createElement("div", {
    className: "daytype-editor"
  }, [['auto', '照規則'], ['school', '讀冊日'], ['holiday', '放假日']].map(([val, label]) => /*#__PURE__*/React.createElement("button", {
    key: val,
    className: `daytype-opt${val === 'auto' && !overrideActive || val === (overrideActive || '') ? ' selected' : ''}`,
    onClick: () => {
      onSetOverride(val);
      setEditing(false);
    }
  }, label)), /*#__PURE__*/React.createElement("button", {
    className: "daytype-range-link",
    onClick: () => {
      setEditing(false);
      onOpenRangeSettings();
    }
  }, "\u8A2D\u5B9A\u65E5\u671F\u6BB5")), rangeLabel && !overrideActive && /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-hint"
  }, "\u7528\u9019\u6BB5\uFF1A", rangeLabel)), /*#__PURE__*/React.createElement("button", {
    className: "icon-btn allow",
    onClick: onNext
  }, "\u203A"), /*#__PURE__*/React.createElement("button", {
    className: "today-btn allow",
    onClick: onToday
  }, "\u4ECA\u4ED4\u65E5"));
}
function DayTypeRangeEditor({
  childName,
  selectedDate,
  settings,
  onAddRange,
  onDeleteRange,
  onClose
}) {
  const [startDate, setStartDate] = useState(selectedDate || toDateStr(new Date()));
  const [endDate, setEndDate] = useState(selectedDate || toDateStr(new Date()));
  const [type, setType] = useState('holiday');
  const [error, setError] = useState('');
  const ranges = Array.isArray(settings?.ranges) ? settings.ranges : [];
  const saveRange = () => {
    if (!startDate || !endDate) {
      setError('請先揀開始佮結束的日子。');
      return;
    }
    if (startDate > endDate) {
      setError('結束的日子袂當比開始的較早。');
      return;
    }
    onAddRange({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      startDate,
      endDate,
      type
    });
    setError('');
    setStartDate(endDate);
    setEndDate(endDate);
  };
  return /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-card"
  }, /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-head"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-title"
  }, childName, " \u7684\u65E5\u671F\u6BB5"), /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-subtitle"
  }, "\u9019\u6BB5\u898F\u5247\u5E72\u7126\u7528\u4F47\u9019\u99AC\u7684\u56E1\u4ED4\uFF1B\u4E00\u5DE5\u7684\u8A2D\u5B9A\u6BD4\u9019\u6BB5\u8F03\u512A\u5148\u3002")), /*#__PURE__*/React.createElement("button", {
    className: "daytype-range-close",
    type: "button",
    onClick: onClose,
    "aria-label": "\u95DC\u8D77\u4F86\u65E5\u671F\u6BB5\u8A2D\u5B9A"
  }, "\u2715")), /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-fields"
  }, /*#__PURE__*/React.createElement("label", {
    className: "daytype-range-field"
  }, "\u958B\u59CB\u65E5", /*#__PURE__*/React.createElement("input", {
    className: "daytype-range-input",
    type: "date",
    value: startDate,
    onChange: e => setStartDate(e.target.value)
  })), /*#__PURE__*/React.createElement("label", {
    className: "daytype-range-field"
  }, "\u7D50\u675F\u65E5", /*#__PURE__*/React.createElement("input", {
    className: "daytype-range-input",
    type: "date",
    value: endDate,
    onChange: e => setEndDate(e.target.value)
  }))), /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-type"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `daytype-range-choice holiday${type === 'holiday' ? ' selected' : ''}`,
    onClick: () => setType('holiday')
  }, "\uD83C\uDF88 \u8A2D\u505A\u653E\u5047\u65E5"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `daytype-range-choice school${type === 'school' ? ' selected' : ''}`,
    onClick: () => setType('school')
  }, "\uD83C\uDFEB \u8A2D\u505A\u8B80\u518A\u65E5")), /*#__PURE__*/React.createElement("button", {
    className: "daytype-range-save",
    type: "button",
    onClick: saveRange
  }, "\u52A0\u65B0\u9019\u6BB5\u65E5\u671F\u898F\u5247"), error && /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-error"
  }, error), /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-list"
  }, /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-list-title"
  }, "\u5DF2\u7D93\u8A2D\u7684\u6BB5"), ranges.length === 0 ? /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-empty"
  }, "\u7336\u672A\u8A2D\u6BB5\uFF0C\u5E73\u5E38\u65E5\uFF0F\u79AE\u62DC\u5C3E\u6703\u7167\u539F\u672C\u7684\u898F\u5247\u5224\u65B7\u3002") : ranges.map(range => /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-item",
    key: range.id
  }, /*#__PURE__*/React.createElement("div", {
    className: "daytype-range-item-info"
  }, range.type === 'school' ? '🏫 讀冊日' : '🎈 放假日', /*#__PURE__*/React.createElement("small", null, range.startDate, " \uFF5E ", range.endDate)), /*#__PURE__*/React.createElement("button", {
    className: "daytype-range-delete",
    type: "button",
    onClick: () => onDeleteRange(range.id)
  }, "\u5223\u6389")))));
}
function WeekNav({
  mondayStr,
  onPrev,
  onNext,
  onThisWeek
}) {
  const dates = getWeekDateStrs(mondayStr);
  const start = parseDateStr(dates[0]);
  const end = parseDateStr(dates[6]);
  return /*#__PURE__*/React.createElement("div", {
    className: "date-nav"
  }, /*#__PURE__*/React.createElement("button", {
    className: "icon-btn allow",
    onClick: onPrev
  }, "\u2039"), /*#__PURE__*/React.createElement("div", {
    className: "date-nav-center"
  }, /*#__PURE__*/React.createElement("div", {
    className: "date-nav-label"
  }, start.getMonth() + 1, "/", start.getDate(), " - ", end.getMonth() + 1, "/", end.getDate())), /*#__PURE__*/React.createElement("button", {
    className: "icon-btn allow",
    onClick: onNext
  }, "\u203A"), /*#__PURE__*/React.createElement("button", {
    className: "today-btn allow",
    onClick: onThisWeek
  }, "\u9019\u79AE\u62DC"));
}
function GradeSheet({
  open,
  itemLabel,
  dateStr,
  value,
  onSelect,
  onClose
}) {
  if (!open) return null;
  return /*#__PURE__*/React.createElement("div", {
    className: "sheet-backdrop",
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    className: "sheet",
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    className: "sheet-header"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    className: "sheet-item"
  }, itemLabel), /*#__PURE__*/React.createElement("div", {
    className: "sheet-date"
  }, dateLabel(dateStr))), /*#__PURE__*/React.createElement("button", {
    className: "icon-btn",
    onClick: onClose
  }, "\u2715")), /*#__PURE__*/React.createElement(GradeChips, {
    value: value,
    onChange: g => {
      onSelect(g);
    }
  })));
}

/* ---------------------------------------------------------
   單日紀錄畫面
--------------------------------------------------------- */
function DailyRecordView({
  childId,
  childData,
  dayTypeSettings,
  itemSettings,
  whoAmI,
  onScoreChange,
  onOverride,
  onAddRange,
  onDeleteRange,
  selectedDate,
  setSelectedDate
}) {
  const [rangeSettingsOpen, setRangeSettingsOpen] = useState(false);
  const childSettings = dayTypeSettings?.[childId] || {
    overrides: {},
    ranges: []
  };
  const dayTypeInfo = getDayTypeInfo(selectedDate, childSettings);
  const dayType = dayTypeInfo.type;
  const childItemSettings = itemSettings?.[childId] || cloneDefaultItems();
  const commonItems = activeItems(childItemSettings, 'common');
  const specialItems = activeItems(childItemSettings, dayType === 'school' ? 'school' : 'holiday');
  const safeDays = childData?.days || {};
  const day = safeDays[selectedDate] || {};
  const scores = day.scores || {};
  const childMeta = CHILDREN.find(child => child.id === childId) || CHILDREN[0];
  return /*#__PURE__*/React.createElement("div", {
    className: "panel"
  }, /*#__PURE__*/React.createElement(DateNav, {
    dateStr: selectedDate,
    onPrev: () => setSelectedDate(toDateStr(addDays(parseDateStr(selectedDate), -1))),
    onNext: () => setSelectedDate(toDateStr(addDays(parseDateStr(selectedDate), 1))),
    onToday: () => setSelectedDate(toDateStr(new Date())),
    dayType: dayType,
    overrideActive: childSettings.overrides?.[selectedDate],
    rangeActive: dayTypeInfo.source === 'range' ? dayTypeInfo : null,
    onSetOverride: val => onOverride(childId, selectedDate, val),
    onOpenRangeSettings: () => setRangeSettingsOpen(true)
  }), rangeSettingsOpen && /*#__PURE__*/React.createElement(DayTypeRangeEditor, {
    childName: childMeta.name,
    selectedDate: selectedDate,
    settings: childSettings,
    onAddRange: range => onAddRange(childId, range),
    onDeleteRange: rangeId => onDeleteRange(childId, rangeId),
    onClose: () => setRangeSettingsOpen(false)
  }), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u9010\u5DE5\u9805\u76EE"), /*#__PURE__*/React.createElement("div", {
    className: "item-list"
  }, commonItems.map(item => /*#__PURE__*/React.createElement("div", {
    className: "item-row",
    key: item.id
  }, /*#__PURE__*/React.createElement("div", {
    className: "item-label"
  }, item.name), /*#__PURE__*/React.createElement(GradeChips, {
    value: scores[item.id] || null,
    onChange: g => onScoreChange(childId, selectedDate, item.id, g)
  })))), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, dayType === 'school' ? '讀冊日特別項目' : '放假日特別項目'), /*#__PURE__*/React.createElement("div", {
    className: "item-list"
  }, specialItems.map(item => /*#__PURE__*/React.createElement("div", {
    className: "item-row",
    key: item.id
  }, /*#__PURE__*/React.createElement("div", {
    className: "item-label"
  }, item.name), /*#__PURE__*/React.createElement(GradeChips, {
    value: scores[item.id] || null,
    onChange: g => onScoreChange(childId, selectedDate, item.id, g)
  })))), /*#__PURE__*/React.createElement("div", {
    className: "recorded-note"
  }, "\u9019\u5DE5\u5C0F\u8A08 ", dayScoreTotal(day, selectedDate, childSettings, childItemSettings) >= 0 ? '+' : '', dayScoreTotal(day, selectedDate, childSettings, childItemSettings), " \u5206\u30FB\u4E0A\u5C3E\u4ED4\u662F\u3010 ", day.recordedBy || whoAmI, " \u3011\u8A18\u7684"));
}

/* ---------------------------------------------------------
   整週補登畫面
--------------------------------------------------------- */
function WeekCatchUpView({
  childId,
  childData,
  dayTypeSettings,
  itemSettings,
  onScoreChange,
  weekMonday,
  setWeekMonday
}) {
  const dateStrs = getWeekDateStrs(weekMonday);
  const [sheet, setSheet] = useState(null);
  const childItemSettings = itemSettings?.[childId] || cloneDefaultItems();
  const commonItems = activeItems(childItemSettings, 'common');
  const specialItems = [...activeItems(childItemSettings, 'school').map(item => ({
    ...item,
    category: 'school'
  })), ...activeItems(childItemSettings, 'holiday').map(item => ({
    ...item,
    category: 'holiday'
  }))];
  const cellValue = (itemId, ds) => (childData?.days?.[ds]?.scores || {})[itemId] || null;
  return /*#__PURE__*/React.createElement("div", {
    className: "panel"
  }, /*#__PURE__*/React.createElement(WeekNav, {
    mondayStr: weekMonday,
    onPrev: () => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), -7))),
    onNext: () => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), 7))),
    onThisWeek: () => setWeekMonday(toDateStr(getMonday(new Date())))
  }), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u9010\u5DE5\u9805\u76EE"), /*#__PURE__*/React.createElement("div", {
    className: "week-table-wrap"
  }, /*#__PURE__*/React.createElement("table", {
    className: "week-table"
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("th", {
    className: "row-label-cell"
  }), dateStrs.map(ds => {
    const d = parseDateStr(ds);
    return /*#__PURE__*/React.createElement("th", {
      key: ds
    }, "\u79AE\u62DC", WEEKDAY_LABELS[weekdayIdx(d)], /*#__PURE__*/React.createElement("br", null), /*#__PURE__*/React.createElement("span", {
      className: "th-date"
    }, d.getMonth() + 1, "/", d.getDate()));
  }))), /*#__PURE__*/React.createElement("tbody", null, commonItems.map(item => /*#__PURE__*/React.createElement("tr", {
    key: item.id
  }, /*#__PURE__*/React.createElement("td", {
    className: "row-label-cell"
  }, item.name), dateStrs.map(ds => {
    const v = cellValue(item.id, ds);
    return /*#__PURE__*/React.createElement("td", {
      key: ds
    }, /*#__PURE__*/React.createElement("button", {
      className: `grid-cell${v ? ` g-${v}` : ''}`,
      onClick: () => setSheet({
        itemId: item.id,
        itemLabel: item.name,
        dateStr: ds
      })
    }, v || '－'));
  })))))), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u9019\u5DE5\u7279\u5225\u9805\u76EE"), /*#__PURE__*/React.createElement("div", {
    className: "week-table-wrap"
  }, /*#__PURE__*/React.createElement("table", {
    className: "week-table"
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("th", {
    className: "row-label-cell"
  }), dateStrs.map(ds => {
    const d = parseDateStr(ds);
    return /*#__PURE__*/React.createElement("th", {
      key: ds
    }, "\u79AE\u62DC", WEEKDAY_LABELS[weekdayIdx(d)], /*#__PURE__*/React.createElement("br", null), /*#__PURE__*/React.createElement("span", {
      className: "th-date"
    }, d.getMonth() + 1, "/", d.getDate()));
  }))), /*#__PURE__*/React.createElement("tbody", null, specialItems.map(item => /*#__PURE__*/React.createElement("tr", {
    key: item.id
  }, /*#__PURE__*/React.createElement("td", {
    className: "row-label-cell"
  }, item.name), dateStrs.map(ds => {
    const applicable = getDayType(ds, dayTypeSettings?.[childId]) === item.category;
    const v = cellValue(item.id, ds);
    return /*#__PURE__*/React.createElement("td", {
      key: ds
    }, applicable ? /*#__PURE__*/React.createElement("button", {
      className: `grid-cell${v ? ` g-${v}` : ''}`,
      onClick: () => setSheet({
        itemId: item.id,
        itemLabel: item.name,
        dateStr: ds
      })
    }, v || '－') : /*#__PURE__*/React.createElement("div", {
      className: "grid-cell disabled"
    }, "\xB7"));
  })))))), /*#__PURE__*/React.createElement(GradeSheet, {
    open: !!sheet,
    itemLabel: sheet?.itemLabel,
    dateStr: sheet?.dateStr,
    value: sheet ? cellValue(sheet.itemId, sheet.dateStr) : null,
    onSelect: g => {
      onScoreChange(childId, sheet.dateStr, sheet.itemId, g);
      setSheet(null);
    },
    onClose: () => setSheet(null)
  }));
}

/* ---------------------------------------------------------
   週統整畫面
--------------------------------------------------------- */
function SummaryCard({
  child,
  totals
}) {
  const grandTotal = totals?.grandTotal || 0;
  const dailyTotal = totals?.dailyTotal || 0;
  const bonusTotal = totals?.bonusTotal || 0;
  return /*#__PURE__*/React.createElement("div", {
    className: "summary-card",
    style: {
      borderColor: child.color
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "summary-card-head",
    style: {
      color: child.color
    }
  }, child.name), /*#__PURE__*/React.createElement("div", {
    className: "summary-total",
    style: {
      color: child.color
    }
  }, grandTotal > 0 ? `+${grandTotal}` : grandTotal), /*#__PURE__*/React.createElement("div", {
    className: "summary-sub"
  }, "\u6BCF\u65E5 ", dailyTotal >= 0 ? `+${dailyTotal}` : dailyTotal, " \uFF5C \u52A0\u6E1B\u5206 ", bonusTotal >= 0 ? `+${bonusTotal}` : bonusTotal));
}
function BreakdownList({
  totals,
  childItemSettings
}) {
  const itemTotals = totals?.itemTotals || {};
  const rows = allItemsForChild(childItemSettings).filter(item => Object.prototype.hasOwnProperty.call(itemTotals, item.id));
  if (rows.length === 0) return /*#__PURE__*/React.createElement("div", {
    className: "empty-note"
  }, "\u9019\u9031\u5C1A\u7121\u7D00\u9304");
  return /*#__PURE__*/React.createElement("div", {
    className: "breakdown-list"
  }, rows.map(item => {
    const v = itemTotals[item.id] || 0;
    return /*#__PURE__*/React.createElement("div", {
      className: "breakdown-row",
      key: item.id
    }, /*#__PURE__*/React.createElement("span", null, item.name, item.archived ? '（囥起來矣）' : ''), /*#__PURE__*/React.createElement("span", {
      className: v > 0 ? 'pos' : v < 0 ? 'neg' : ''
    }, v > 0 ? `+${v}` : v));
  }));
}
function SummaryView({
  data,
  dayTypeSettings,
  itemSettings,
  weekMonday,
  setWeekMonday
}) {
  const totalsDD = useMemo(() => weekTotalForChild(data?.duoduo, weekMonday, dayTypeSettings?.duoduo, itemSettings?.duoduo), [data?.duoduo, weekMonday, dayTypeSettings?.duoduo, itemSettings?.duoduo]);
  const totalsQQ = useMemo(() => weekTotalForChild(data?.qiuqiu, weekMonday, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu), [data?.qiuqiu, weekMonday, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu]);
  const [trendItem, setTrendItem] = useState('wake');
  // 單項趨勢選項：兩名小孩未封存項目的聯集（同 id 只列一次，名稱不同時並列）。
  const trendOptions = useMemo(() => ITEM_CATEGORIES.map(([category, label]) => {
    const byId = new Map();
    CHILDREN.forEach(child => {
      activeItems(itemSettings?.[child.id], category).forEach(item => {
        const existing = byId.get(item.id);
        if (!existing) byId.set(item.id, {
          id: item.id,
          names: [item.name]
        });else if (!existing.names.includes(item.name)) existing.names.push(item.name);
      });
    });
    return {
      category,
      label,
      items: [...byId.values()]
    };
  }), [itemSettings]);
  const trendData = useMemo(() => {
    const monday = parseDateStr(weekMonday);
    const arr = [];
    for (let i = 7; i >= 0; i--) {
      const m = addDays(monday, -7 * i);
      const mStr = toDateStr(m);
      const dd = weekTotalForChild(data?.duoduo, mStr, dayTypeSettings?.duoduo, itemSettings?.duoduo);
      const qq = weekTotalForChild(data?.qiuqiu, mStr, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu);
      arr.push({
        label: `${m.getMonth() + 1}/${m.getDate()}`,
        多多: dd.grandTotal,
        球球: qq.grandTotal
      });
    }
    return arr;
  }, [data, weekMonday, dayTypeSettings, itemSettings]);
  const itemTrendData = useMemo(() => {
    const monday = parseDateStr(weekMonday);
    const arr = [];
    for (let i = 7; i >= 0; i--) {
      const m = addDays(monday, -7 * i);
      const mStr = toDateStr(m);
      const dd = itemWeekTotal(data?.duoduo, mStr, trendItem, dayTypeSettings?.duoduo, itemSettings?.duoduo);
      const qq = itemWeekTotal(data?.qiuqiu, mStr, trendItem, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu);
      arr.push({
        label: `${m.getMonth() + 1}/${m.getDate()}`,
        多多: dd,
        球球: qq
      });
    }
    return arr;
  }, [data, weekMonday, trendItem, dayTypeSettings, itemSettings]);
  return /*#__PURE__*/React.createElement("div", {
    className: "panel"
  }, /*#__PURE__*/React.createElement(WeekNav, {
    mondayStr: weekMonday,
    onPrev: () => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), -7))),
    onNext: () => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), 7))),
    onThisWeek: () => setWeekMonday(toDateStr(getMonday(new Date())))
  }), /*#__PURE__*/React.createElement("div", {
    className: "summary-cards"
  }, /*#__PURE__*/React.createElement(SummaryCard, {
    child: CHILDREN[0],
    totals: totalsDD
  }), /*#__PURE__*/React.createElement(SummaryCard, {
    child: CHILDREN[1],
    totals: totalsQQ
  })), /*#__PURE__*/React.createElement("div", {
    className: "breakdown-grid",
    style: {
      marginTop: 12
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    className: "section-title",
    style: {
      color: CHILDREN[0].color
    }
  }, "\u591A\u591A\u7D30\u9805"), /*#__PURE__*/React.createElement(BreakdownList, {
    totals: totalsDD,
    childItemSettings: itemSettings?.duoduo
  }), totalsDD.bonusEntries.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "bonus-mini-list"
  }, totalsDD.bonusEntries.map(b => /*#__PURE__*/React.createElement("div", {
    key: b.id,
    className: "bonus-mini-row"
  }, /*#__PURE__*/React.createElement("span", null, dateLabel(b.date), "\u30FB", b.reason), /*#__PURE__*/React.createElement("span", {
    className: b.points >= 0 ? 'pos' : 'neg'
  }, b.points >= 0 ? `+${b.points}` : b.points))))), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    className: "section-title",
    style: {
      color: CHILDREN[1].color
    }
  }, "\u7403\u7403\u7D30\u9805"), /*#__PURE__*/React.createElement(BreakdownList, {
    totals: totalsQQ,
    childItemSettings: itemSettings?.qiuqiu
  }), totalsQQ.bonusEntries.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "bonus-mini-list"
  }, totalsQQ.bonusEntries.map(b => /*#__PURE__*/React.createElement("div", {
    key: b.id,
    className: "bonus-mini-row"
  }, /*#__PURE__*/React.createElement("span", null, dateLabel(b.date), "\u30FB", b.reason), /*#__PURE__*/React.createElement("span", {
    className: b.points >= 0 ? 'pos' : 'neg'
  }, b.points >= 0 ? `+${b.points}` : b.points)))))), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u8FD1\u516B\u9031\u7E3D\u5206\u8DA8\u52E2"), /*#__PURE__*/React.createElement("div", {
    className: "trend-chart"
  }, /*#__PURE__*/React.createElement(MiniLineChart, {
    data: trendData,
    seriesKeys: ['多多', '球球'],
    colors: [CHILDREN[0].color, CHILDREN[1].color],
    height: 200
  })), /*#__PURE__*/React.createElement(ChartLegend, {
    items: [{
      label: '多多',
      color: CHILDREN[0].color
    }, {
      label: '球球',
      color: CHILDREN[1].color
    }]
  }), /*#__PURE__*/React.createElement("div", {
    className: "trend-header-row"
  }, /*#__PURE__*/React.createElement("div", {
    className: "section-title",
    style: {
      margin: '20px 0 0'
    }
  }, "\u55AE\u9805\u5206\u6578\u8DA8\u52E2"), /*#__PURE__*/React.createElement("select", {
    className: "item-select allow",
    value: trendItem,
    onChange: e => setTrendItem(e.target.value)
  }, trendOptions.map(({
    category,
    label,
    items
  }) => /*#__PURE__*/React.createElement("optgroup", {
    key: category,
    label: label
  }, items.map(it => /*#__PURE__*/React.createElement("option", {
    key: it.id,
    value: it.id
  }, it.names.join('／'))))))), /*#__PURE__*/React.createElement("div", {
    className: "trend-chart",
    style: {
      marginTop: 8
    }
  }, /*#__PURE__*/React.createElement(MiniLineChart, {
    data: itemTrendData,
    seriesKeys: ['多多', '球球'],
    colors: [CHILDREN[0].color, CHILDREN[1].color],
    height: 180
  })), /*#__PURE__*/React.createElement(ChartLegend, {
    items: [{
      label: '多多',
      color: CHILDREN[0].color
    }, {
      label: '球球',
      color: CHILDREN[1].color
    }]
  }));
}

/* ---------------------------------------------------------
   加減分畫面
--------------------------------------------------------- */
function BonusView({
  childId,
  childData,
  whoAmI,
  onAdd,
  onDelete
}) {
  const [date, setDate] = useState(toDateStr(new Date()));
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [confirmId, setConfirmId] = useState(null);
  const [formError, setFormError] = useState('');
  const submit = () => {
    const n = finiteNumber(points);
    if (n === null || n === 0) {
      setFormError('請輸入不為 0 的有效分數');
      return;
    }
    if (!reason.trim()) {
      setFormError('請填寫加減分原因');
      return;
    }
    setFormError('');
    onAdd(childId, {
      date,
      points: n,
      reason: reason.trim()
    });
    setPoints('');
    setReason('');
  };
  const safeBonuses = Array.isArray(childData?.bonuses) ? childData.bonuses : [];
  const sorted = [...safeBonuses].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return /*#__PURE__*/React.createElement("div", {
    className: "panel"
  }, /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u65B0\u589E\u52A0\u6E1B\u5206"), /*#__PURE__*/React.createElement("div", {
    className: "bonus-form"
  }, /*#__PURE__*/React.createElement("input", {
    type: "date",
    className: "input",
    value: date,
    onChange: e => setDate(e.target.value)
  }), /*#__PURE__*/React.createElement("input", {
    type: "number",
    min: "-1000000",
    max: "1000000",
    step: "any",
    className: "input",
    placeholder: "\u5206\u6578 (\u6B63\u6578\u52A0\u5206\uFF0C\u8CA0\u6578\u6263\u5206)",
    value: points,
    onChange: e => setPoints(e.target.value)
  }), /*#__PURE__*/React.createElement("input", {
    type: "text",
    className: "input",
    placeholder: "\u539F\u56E0\uFF0C\u4F8B\u5982\uFF1A\u4E3B\u52D5\u6536\u73A9\u5177\u3001\u5E6B\u5FD9\u505A\u5BB6\u4E8B",
    value: reason,
    onChange: e => setReason(e.target.value)
  }), formError && /*#__PURE__*/React.createElement("div", {
    className: "form-error"
  }, formError), /*#__PURE__*/React.createElement("button", {
    className: "add-btn",
    onClick: submit
  }, "\uFF0B \u78BA\u8A8D\u7D00\u9304")), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u52A0\u6E1B\u5206\u6B77\u53F2\u7D00\u9304"), sorted.length === 0 ? /*#__PURE__*/React.createElement("div", {
    className: "empty-note"
  }, "\u5C1A\u7121\u52A0\u6E1B\u5206\u7D00\u9304") : /*#__PURE__*/React.createElement("div", {
    className: "bonus-list"
  }, sorted.map(b => /*#__PURE__*/React.createElement("div", {
    className: "bonus-row",
    key: b.id
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    className: "bonus-reason"
  }, b.reason), /*#__PURE__*/React.createElement("div", {
    className: "bonus-meta"
  }, dateLabel(b.date), "\u30FB", b.recordedBy)), /*#__PURE__*/React.createElement("div", {
    className: "bonus-right"
  }, /*#__PURE__*/React.createElement("span", {
    className: b.points >= 0 ? 'pos big' : 'neg big'
  }, b.points >= 0 ? `+${b.points}` : b.points), /*#__PURE__*/React.createElement("button", {
    className: "icon-btn",
    onClick: () => {
      if (confirmId === b.id) {
        onDelete(childId, b.id);
        setConfirmId(null);
      } else setConfirmId(b.id);
    }
  }, confirmId === b.id ? /*#__PURE__*/React.createElement("span", {
    className: "confirm-text"
  }, "\u78BA\u5B9A?") : '🗑'))))));
}

/* ---------------------------------------------------------
   總分／存款／扣點畫面
--------------------------------------------------------- */
function TotalCard({
  child,
  stats,
  exchangeRate
}) {
  const totalNumber = finiteNumber(stats?.total);
  const safeTotal = totalNumber === null ? 0 : totalNumber;
  const rateNumber = finiteNumber(exchangeRate);
  const safeRate = rateNumber !== null && rateNumber > 0 ? rateNumber : 1;
  const savings = safeTotal * safeRate;
  return /*#__PURE__*/React.createElement("div", {
    className: "summary-card total-card",
    style: {
      borderColor: child.color
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "summary-card-head",
    style: {
      color: child.color
    }
  }, child.emoji, " ", child.name), /*#__PURE__*/React.createElement("div", {
    className: "summary-total",
    style: {
      color: child.color
    }
  }, safeTotal.toLocaleString()), /*#__PURE__*/React.createElement("div", {
    className: "summary-sub"
  }, "\u7D2F\u8A08\u7E3D\u5F97\u5206"), /*#__PURE__*/React.createElement("div", {
    className: "savings-amount"
  }, "$", savings.toLocaleString()), /*#__PURE__*/React.createElement("div", {
    className: "summary-sub"
  }, "\u96F6\u7528\u91D1\u5B58\u6B3E\uFF081\u9EDE = $", safeRate, "\uFF09"));
}
function WishList({
  child,
  wishes,
  balance,
  exchangeRate,
  onAddWish,
  onDeleteWish,
  onRedeemWish
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [formError, setFormError] = useState('');
  const safeWishes = Array.isArray(wishes) ? wishes : [];
  const safeBalance = finiteNumber(balance) === null ? 0 : finiteNumber(balance);
  const submit = () => {
    const priceNumber = finiteNumber(price);
    if (!name.trim()) {
      setFormError('請填願望名');
      return;
    }
    if (priceNumber === null || priceNumber <= 0) {
      setFormError('價錢愛比 0 較大');
      return;
    }
    setFormError('');
    onAddWish(child.id, {
      name: name.trim(),
      price: priceNumber
    });
    setName('');
    setPrice('');
  };
  return /*#__PURE__*/React.createElement("div", {
    className: "wish-section"
  }, /*#__PURE__*/React.createElement("div", {
    className: "section-title",
    style: {
      color: child.color
    }
  }, child.emoji, " ", child.name, " \u7684\u9858\u671B\u55AE"), safeWishes.length === 0 ? /*#__PURE__*/React.createElement("div", {
    className: "empty-note"
  }, "\u7336\u7121\u9858\u671B\uFF0C\u5148\u52A0\u4E00\u4E2A\u76EE\u6A19") : /*#__PURE__*/React.createElement("div", {
    className: "wish-list"
  }, safeWishes.map(wish => {
    const needed = wishPointsNeeded(wish.price, exchangeRate);
    const pct = needed > 0 ? Math.min(100, Math.max(0, safeBalance / needed * 100)) : 0;
    return /*#__PURE__*/React.createElement("div", {
      className: "wish-row",
      key: wish.id
    }, /*#__PURE__*/React.createElement("div", {
      className: "wish-head"
    }, /*#__PURE__*/React.createElement("span", {
      className: "wish-name"
    }, wish.name), /*#__PURE__*/React.createElement("span", {
      className: "wish-price"
    }, "$", Number(wish.price).toLocaleString(), "\u30FB\u611B ", needed, " \u9EDE")), /*#__PURE__*/React.createElement("div", {
      className: "wish-progress"
    }, /*#__PURE__*/React.createElement("div", {
      className: "wish-progress-bar",
      style: {
        width: `${pct}%`,
        background: child.color
      }
    })), /*#__PURE__*/React.createElement("div", {
      className: "wish-meta"
    }, /*#__PURE__*/React.createElement("span", null, "\u9019\u99AC ", safeBalance, " \u9EDE", needed > safeBalance ? `，猶欠 ${needed - safeBalance} 點` : '，會當換矣！'), /*#__PURE__*/React.createElement("span", {
      className: "wish-actions"
    }, /*#__PURE__*/React.createElement("button", {
      className: "wish-redeem-btn",
      onClick: () => onRedeemWish(child.id, wish)
    }, "\u63DB"), /*#__PURE__*/React.createElement("button", {
      className: "wish-delete-btn",
      onClick: () => {
        if (window.confirm(`確定欲刣掉願望「${wish.name}」？`)) onDeleteWish(child.id, wish.id);
      }
    }, "\u5223\u6389"))));
  })), /*#__PURE__*/React.createElement("div", {
    className: "wish-form"
  }, /*#__PURE__*/React.createElement("input", {
    type: "text",
    className: "input",
    placeholder: "\u9858\u671B\u540D\uFF0C\u8B6C\u8AD6\u8B1B\uFF1A\u6A02\u9AD8\u7A4D\u6728",
    value: name,
    onChange: e => setName(e.target.value)
  }), /*#__PURE__*/React.createElement("input", {
    type: "number",
    min: "0.01",
    max: "1000000",
    step: "any",
    className: "input",
    placeholder: "\u50F9\u9322 ($)",
    value: price,
    onChange: e => setPrice(e.target.value)
  }), /*#__PURE__*/React.createElement("button", {
    className: "add-btn",
    onClick: submit
  }, "\uFF0B \u52A0\u65B0\u9858\u671B")), formError && /*#__PURE__*/React.createElement("div", {
    className: "form-error"
  }, formError));
}
function ItemSettingsEditor({
  itemSettings,
  onRenameItem,
  onAddItem,
  onArchiveItem
}) {
  const [drafts, setDrafts] = useState({});
  const addItem = (childId, category) => {
    const key = `${childId}:${category}`;
    const name = (drafts[key] || '').trim();
    if (!name) return;
    onAddItem(childId, category, name);
    setDrafts(prev => ({
      ...prev,
      [key]: ''
    }));
  };
  return /*#__PURE__*/React.createElement("div", {
    className: "item-editor"
  }, /*#__PURE__*/React.createElement("div", {
    className: "item-editor-title"
  }, "\u9805\u76EE\u8A2D\u5B9A"), /*#__PURE__*/React.createElement("div", {
    className: "item-editor-note"
  }, "\u6539\u540D\u4E86\u5F8C\uFF0C\u820A\u5206\u6578\u7336\u539F\u7B97\uFF1B\u56E5\u8D77\u4F86\u4E86\u5F8C\uFF0C\u9010\u5DE5\u7D00\u9304\u4F6E\u898F\u79AE\u62DC\u88DC\u767B\u8882\u51FA\u73FE\uFF0C\u820A\u5206\u6578\u7336\u539F\u7B97\u5165\u7E3D\u5206\u3002"), CHILDREN.map(child => /*#__PURE__*/React.createElement("div", {
    key: child.id,
    className: "item-editor-child"
  }, /*#__PURE__*/React.createElement("div", {
    className: "item-editor-child-name",
    style: {
      color: child.color
    }
  }, child.emoji, " ", child.name), ITEM_CATEGORIES.map(([category, label]) => /*#__PURE__*/React.createElement("div", {
    key: category,
    className: "item-editor-category"
  }, /*#__PURE__*/React.createElement("div", {
    className: "item-editor-category-label"
  }, label), (itemSettings?.[child.id]?.[category] || []).map(item => /*#__PURE__*/React.createElement("div", {
    key: item.id,
    className: `item-editor-row${item.archived ? ' archived' : ''}`
  }, /*#__PURE__*/React.createElement("input", {
    className: "input item-editor-input",
    type: "text",
    defaultValue: item.name,
    key: `${item.id}:${item.name}`,
    "aria-label": `${child.name}${label}項目名稱`,
    onBlur: e => {
      const next = e.target.value.trim();
      if (next && next !== item.name) onRenameItem(child.id, category, item.id, next);else e.target.value = item.name;
    },
    onKeyDown: e => {
      if (e.key === 'Enter') e.target.blur();
    }
  }), /*#__PURE__*/React.createElement("button", {
    className: "item-editor-archive-btn",
    onClick: () => onArchiveItem(child.id, category, item.id, !item.archived)
  }, item.archived ? '提--出來' : '囥起來'))), /*#__PURE__*/React.createElement("div", {
    className: "item-editor-row"
  }, /*#__PURE__*/React.createElement("input", {
    className: "input item-editor-input",
    type: "text",
    placeholder: "\u65B0\u9805\u76EE\u540D",
    value: drafts[`${child.id}:${category}`] || '',
    onChange: e => setDrafts(prev => ({
      ...prev,
      [`${child.id}:${category}`]: e.target.value
    })),
    onKeyDown: e => {
      if (e.key === 'Enter') addItem(child.id, category);
    }
  }), /*#__PURE__*/React.createElement("button", {
    className: "item-editor-add-btn",
    onClick: () => addItem(child.id, category)
  }, "\u52A0\u65B0")))))));
}
function TotalView({
  data,
  baseScores,
  baseScoreInputs,
  exchangeRate,
  exchangeRateInput,
  onBaseScoreChange,
  onExchangeRateChange,
  activeChild,
  setActiveChild,
  onAddDeduction,
  onDeleteDeduction,
  dayTypeSettings,
  itemSettings,
  onAddWish,
  onDeleteWish,
  onRedeemWish,
  onRenameItem,
  onAddItem,
  onArchiveItem
}) {
  const [showSettings, setShowSettings] = useState(false);
  const [mode, setMode] = useState('points');
  const [date, setDate] = useState(toDateStr(new Date()));
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [confirmId, setConfirmId] = useState(null);
  const [formError, setFormError] = useState('');
  const rateNumber = finiteNumber(exchangeRate);
  const safeRate = rateNumber !== null && rateNumber > 0 ? rateNumber : 1;
  const amountNumber = finiteNumber(amount);
  const numAmount = amountNumber === null ? 0 : amountNumber;
  const statsDD = allTimeTotalForChild(data?.duoduo, baseScores?.duoduo, dayTypeSettings?.duoduo, itemSettings?.duoduo);
  const statsQQ = allTimeTotalForChild(data?.qiuqiu, baseScores?.qiuqiu, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu);
  const activeChildData = data?.[activeChild] || emptyChildData();
  const computedPoints = mode === 'money' ? Math.ceil(numAmount / safeRate) : Math.ceil(numAmount);
  const submit = () => {
    if (amountNumber === null || amountNumber <= 0) {
      setFormError('請先輸入大於 0 的數字');
      return;
    }
    if (!reason.trim()) {
      setFormError('請填寫兌換/扣點原因');
      return;
    }
    if (computedPoints <= 0) {
      setFormError('計算出的扣點數必須大於 0');
      return;
    }
    setFormError('');
    onAddDeduction(activeChild, {
      date,
      points: computedPoints,
      reason: reason.trim(),
      mode,
      moneyAmount: mode === 'money' ? Number(amount) : null
    });
    setAmount('');
    setReason('');
  };
  const safeDeductions = Array.isArray(activeChildData?.deductions) ? activeChildData.deductions : [];
  const sortedDeductions = [...safeDeductions].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return /*#__PURE__*/React.createElement("div", {
    className: "panel"
  }, /*#__PURE__*/React.createElement("div", {
    className: "summary-cards"
  }, /*#__PURE__*/React.createElement(TotalCard, {
    child: CHILDREN[0],
    stats: statsDD,
    exchangeRate: exchangeRate
  }), /*#__PURE__*/React.createElement(TotalCard, {
    child: CHILDREN[1],
    stats: statsQQ,
    exchangeRate: exchangeRate
  })), /*#__PURE__*/React.createElement("button", {
    className: "settings-toggle allow",
    onClick: () => setShowSettings(v => !v)
  }, showSettings ? '▲ 隱藏設定' : '⚙️ 換算率 / 起頭分 / 項目設定'), showSettings && /*#__PURE__*/React.createElement("div", {
    className: "settings-panel"
  }, /*#__PURE__*/React.createElement("div", {
    className: "settings-row"
  }, /*#__PURE__*/React.createElement("span", null, "\u63DB\u7B97\u7387\uFF081 \u9EDE = \u5E7E\u7B8D\uFF09"), /*#__PURE__*/React.createElement("input", {
    className: "input small",
    type: "text",
    inputMode: "decimal",
    value: exchangeRateInput ?? '',
    onChange: e => onExchangeRateChange(e.target.value),
    "aria-label": "\u63DB\u7B97\u7387"
  })), CHILDREN.map(c => /*#__PURE__*/React.createElement("div", {
    className: "settings-row",
    key: c.id
  }, /*#__PURE__*/React.createElement("span", null, c.emoji, " ", c.name, " \u8D77\u982D\u5206"), /*#__PURE__*/React.createElement("input", {
    className: "input small",
    type: "text",
    inputMode: "decimal",
    value: baseScoreInputs?.[c.id] ?? '',
    onChange: e => onBaseScoreChange(c.id, e.target.value),
    "aria-label": `${c.name} 起頭分`
  }))), /*#__PURE__*/React.createElement(ItemSettingsEditor, {
    itemSettings: itemSettings,
    onRenameItem: onRenameItem,
    onAddItem: onAddItem,
    onArchiveItem: onArchiveItem
  })), /*#__PURE__*/React.createElement(WishList, {
    child: CHILDREN[0],
    wishes: data?.duoduo?.wishes,
    balance: statsDD.total,
    exchangeRate: exchangeRate,
    onAddWish: onAddWish,
    onDeleteWish: onDeleteWish,
    onRedeemWish: onRedeemWish
  }), /*#__PURE__*/React.createElement(WishList, {
    child: CHILDREN[1],
    wishes: data?.qiuqiu?.wishes,
    balance: statsQQ.total,
    exchangeRate: exchangeRate,
    onAddWish: onAddWish,
    onDeleteWish: onDeleteWish,
    onRedeemWish: onRedeemWish
  }), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u514C\u63DB\u734E\u52F5 / \u6263\u9EDE\u7D00\u9304"), /*#__PURE__*/React.createElement(ChildSwitch, {
    activeId: activeChild,
    onChange: setActiveChild
  }), /*#__PURE__*/React.createElement("div", {
    className: "mode-toggle",
    style: {
      padding: '12px 0 0'
    }
  }, /*#__PURE__*/React.createElement("button", {
    className: `mode-btn${mode === 'points' ? ' active' : ''}`,
    onClick: () => setMode('points')
  }, "\u76F4\u63A5\u6263\u9664\u9EDE\u6578"), /*#__PURE__*/React.createElement("button", {
    className: `mode-btn${mode === 'money' ? ' active' : ''}`,
    onClick: () => setMode('money')
  }, "\u7528\u6B32\u63DB\u91D1\u984D\u63DB\u7B97")), /*#__PURE__*/React.createElement("div", {
    className: "bonus-form",
    style: {
      marginTop: 10
    }
  }, /*#__PURE__*/React.createElement("input", {
    type: "date",
    className: "input",
    value: date,
    onChange: e => setDate(e.target.value)
  }), /*#__PURE__*/React.createElement("input", {
    type: "number",
    min: "0.01",
    max: "1000000",
    step: "any",
    className: "input",
    placeholder: mode === 'points' ? '欲扣除點數' : '欲兌換金額 ($)',
    value: amount,
    onChange: e => setAmount(e.target.value)
  }), mode === 'money' && amount && amountNumber !== null ? /*#__PURE__*/React.createElement("div", {
    className: "convert-preview"
  }, "= \u5C07\u6263\u9664 ", /*#__PURE__*/React.createElement("b", null, computedPoints), " \u9EDE\uFF08\u7121\u689D\u4EF6\u9032\u4F4D\uFF09") : null, /*#__PURE__*/React.createElement("input", {
    type: "text",
    className: "input",
    placeholder: "\u539F\u56E0\uFF0C\u4F8B\u5982\uFF1A\u8CB7\u6A02\u9AD8\u73A9\u5177\u3001\u63DB\u73FE\u91D1",
    value: reason,
    onChange: e => setReason(e.target.value)
  }), formError && /*#__PURE__*/React.createElement("div", {
    className: "form-error"
  }, formError), /*#__PURE__*/React.createElement("button", {
    className: "add-btn deduct-btn",
    onClick: submit
  }, "\uFF0B \u78BA\u8A8D\u514C\u63DB\u6263\u9EDE")), /*#__PURE__*/React.createElement("div", {
    className: "section-title"
  }, "\u514C\u63DB\u6B77\u53F2\u7D00\u9304"), sortedDeductions.length === 0 ? /*#__PURE__*/React.createElement("div", {
    className: "empty-note"
  }, "\u5C1A\u7121\u514C\u63DB\u6263\u9EDE\u7D00\u9304") : /*#__PURE__*/React.createElement("div", {
    className: "bonus-list"
  }, sortedDeductions.map(d => /*#__PURE__*/React.createElement("div", {
    className: "bonus-row",
    key: d.id
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    className: "bonus-reason"
  }, d.reason), /*#__PURE__*/React.createElement("div", {
    className: "bonus-meta"
  }, dateLabel(d.date), "\u30FB", d.recordedBy, d.mode === 'money' ? `・$${d.moneyAmount}` : '')), /*#__PURE__*/React.createElement("div", {
    className: "bonus-right"
  }, /*#__PURE__*/React.createElement("span", {
    className: "neg big"
  }, "-", d.points), /*#__PURE__*/React.createElement("button", {
    className: "icon-btn",
    onClick: () => {
      if (confirmId === d.id) {
        onDeleteDeduction(activeChild, d.id);
        setConfirmId(null);
      } else setConfirmId(d.id);
    }
  }, confirmId === d.id ? /*#__PURE__*/React.createElement("span", {
    className: "confirm-text"
  }, "\u78BA\u5B9A?") : '🗑'))))));
}

/* ---------------------------------------------------------
   登入畫面
--------------------------------------------------------- */
function LoginView({
  onSignedIn
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const apiKeyMissing = !FIREBASE_API_KEY;
  const submit = async e => {
    e.preventDefault();
    if (submitting) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('請輸入電子郵件與密碼。');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const auth = await signInWithPassword(trimmedEmail, password);
      setPassword('');
      onSignedIn(auth);
    } catch (err) {
      setError(err && err.message || '登入失敗，請再試一次。');
    } finally {
      setSubmitting(false);
    }
  };
  return /*#__PURE__*/React.createElement("div", {
    className: "login-screen"
  }, /*#__PURE__*/React.createElement("form", {
    className: "login-card",
    onSubmit: submit
  }, /*#__PURE__*/React.createElement("img", {
    className: "login-logo",
    src: "./modoball-score-icon.svg",
    alt: "",
    width: "64",
    height: "64",
    "aria-hidden": "true"
  }), /*#__PURE__*/React.createElement("div", {
    className: "login-title"
  }, "\u591A\u591A \uFF06 \u7403\u7403\u8A18\u5206\u672C"), /*#__PURE__*/React.createElement("div", {
    className: "login-subtitle"
  }, "\u8ACB\u7528\u7238\u7238\u6216\u5ABD\u5ABD\u7684\u5E33\u865F\u767B\u5165"), apiKeyMissing && /*#__PURE__*/React.createElement("div", {
    className: "login-config-warning"
  }, "\u5C1A\u672A\u8A2D\u5B9A Firebase API Key\uFF0C\u66AB\u6642\u7121\u6CD5\u767B\u5165\u3002\u8ACB\u5148\u5728 src/app.jsx \u586B\u5165 FIREBASE_API_KEY\u3002"), /*#__PURE__*/React.createElement("label", {
    className: "login-field"
  }, "\u96FB\u5B50\u90F5\u4EF6", /*#__PURE__*/React.createElement("input", {
    className: "input",
    type: "email",
    autoComplete: "username",
    inputMode: "email",
    autoCapitalize: "none",
    autoCorrect: "off",
    placeholder: "name@example.com",
    value: email,
    onChange: e => setEmail(e.target.value),
    disabled: submitting
  })), /*#__PURE__*/React.createElement("label", {
    className: "login-field"
  }, "\u5BC6\u78BC", /*#__PURE__*/React.createElement("input", {
    className: "input",
    type: "password",
    autoComplete: "current-password",
    placeholder: "\u8ACB\u62CD\u5BC6\u78BC",
    value: password,
    onChange: e => setPassword(e.target.value),
    disabled: submitting
  })), error && /*#__PURE__*/React.createElement("div", {
    className: "form-error login-error"
  }, error), /*#__PURE__*/React.createElement("button", {
    className: "add-btn login-btn",
    type: "submit",
    disabled: submitting || apiKeyMissing
  }, submitting ? '登入中…' : '登入'), /*#__PURE__*/React.createElement("div", {
    className: "login-note"
  }, "\u767B\u5165\u5F8C\u6703\u4FDD\u6301\u767B\u5165\u72C0\u614B\uFF1B\u63DB\u4EBA\u4F7F\u7528\u6642\uFF0C\u8ACB\u5148\u767B\u51FA\u518D\u7528\u81EA\u5DF1\u7684\u5E33\u865F\u767B\u5165\u3002")));
}

/* ---------------------------------------------------------
   主程式
--------------------------------------------------------- */
function App() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({
    duoduo: emptyChildData(),
    qiuqiu: emptyChildData()
  });
  const [dayTypeSettings, setDayTypeSettings] = useState(emptyDayTypeSettings());
  const [itemSettings, setItemSettings] = useState(emptyItemSettings());
  const [readOnly, setReadOnly] = useState(() => {
    try {
      return localStorage.getItem(LOCAL_READONLY_KEY) === '1';
    } catch (e) {
      return false;
    }
  });
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [whoAmI, setWhoAmI] = useState(() => readWhoAmI());
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [pendingInfo, setPendingInfo] = useState([]); // [{key, queuedAt, error}]

  const [activeTab, setActiveTab] = useState('daily');
  useEffect(() => {
    if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
  }, [activeTab]);
  const [dailyMode, setDailyMode] = useState('single');
  const [activeChild, setActiveChild] = useState('duoduo');
  const [selectedDate, setSelectedDate] = useState(toDateStr(new Date()));
  const [weekMonday, setWeekMonday] = useState(toDateStr(getMonday(new Date())));
  const [baseScores, setBaseScores] = useState({
    duoduo: 0,
    qiuqiu: 0
  });
  const [baseScoreInputs, setBaseScoreInputs] = useState({
    duoduo: '0',
    qiuqiu: '0'
  });
  const [exchangeRate, setExchangeRate] = useState(5);
  const [exchangeRateInput, setExchangeRateInput] = useState('5');
  const [authStatus, setAuthStatus] = useState('checking'); // checking | signed-out | signed-in
  const [authUser, setAuthUser] = useState(null);
  const applySignedInUser = auth => {
    setAuthUser(auth);
    const who = AUTH_ALLOWED_USERS[auth.uid];
    if (who) {
      writeWhoAmI(who);
      setWhoAmI(who);
    }
  };
  useEffect(() => {
    onAuthInvalid(() => {
      setAuthUser(null);
      setAuthStatus('signed-out');
      setLoading(false);
    });
    const stored = readStoredAuth();
    if (!stored) {
      setAuthStatus('signed-out');
      setLoading(false);
      return () => onAuthInvalid(null);
    }
    // 有保存的登入狀態就先進入主畫面（離線時仍可看本機快取、寫入先進
    // pending 佇列），ID token 在背景換新；若 refresh token 已失效，
    // refreshIdToken 會透過 onAuthInvalid 把畫面切回登入畫面。
    applySignedInUser(stored);
    setAuthStatus('signed-in');
    refreshIdToken().catch(() => {/* 資料庫請求會再重試換 token */});
    return () => onAuthInvalid(null);
  }, []);
  const writeQueues = useRef({});
  const fetchAllRef = useRef(null);
  const mainScrollRef = useRef(null);
  const retryPendingWritesRef = useRef(null);
  const pendingWrites = useRef(readPendingWrites());
  const pendingErrors = useRef({});
  const refreshPendingInfo = () => {
    setPendingInfo(Object.entries(pendingWrites.current).map(([key, pending]) => ({
      key,
      queuedAt: pending && pending.queuedAt ? pending.queuedAt : 0,
      error: pendingErrors.current[key] || null
    })));
  };
  const fetchVersion = useRef(0);
  const localMutationVersion = useRef(0);
  const markLocalMutation = () => {
    localMutationVersion.current += 1;
  };
  const hasPending = key => Object.prototype.hasOwnProperty.call(pendingWrites.current, key);
  const applyRemoteOrLocal = (key, remote, fallback) => {
    if (hasPending(key)) {
      const pending = pendingWrites.current[key];
      return pending && pending.snapshot !== undefined ? pending.snapshot : pending;
    }
    if (remote && remote.__error) {
      const cached = readLocalCache(key, remote.fallback ?? fallback);
      if (key === STORAGE_KEYS.duoduo || key === STORAGE_KEYS.qiuqiu) return normalizeChildData(cached);
      if (key === 'settings-items') return normalizeItemSettings(cached);
      return cached;
    }
    const value = remote === null || remote === undefined ? fallback : remote;
    const normalized = key === STORAGE_KEYS.duoduo || key === STORAGE_KEYS.qiuqiu ? normalizeChildData(value) : key === 'settings-items' ? normalizeItemSettings(value) : value;
    writeLocalCache(key, normalized);
    return normalized;
  };
  const enqueueWrite = (key, writer) => {
    const previous = writeQueues.current[key] || Promise.resolve();
    const next = previous.catch(() => {}).then(writer);
    writeQueues.current[key] = next.finally(() => {
      if (writeQueues.current[key] === next) delete writeQueues.current[key];
    });
    return next;
  };
  const fetchAll = async isInitial => {
    const requestVersion = ++fetchVersion.current;
    const mutationAtStart = localMutationVersion.current;
    const [dd, qq, settings, legacyOverrides, base, rate, items] = await Promise.all([dbGet(STORAGE_KEYS.duoduo, emptyChildData()), dbGet(STORAGE_KEYS.qiuqiu, emptyChildData()), dbGet('daytype-settings', null), dbGet('daytype-overrides', {}), dbGet('settings-base-score', {
      duoduo: 0,
      qiuqiu: 0
    }), dbGet('settings-exchange-rate', 5), dbGet('settings-items', null)]);
    if (requestVersion !== fetchVersion.current || mutationAtStart !== localMutationVersion.current) {
      if (isInitial) setLoading(false);
      return;
    }
    const anyError = [dd, qq, settings, legacyOverrides, base, rate, items].some(r => r && r.__error);
    const hasPendingData = Object.keys(pendingWrites.current).length > 0;
    const hasPendingError = Object.keys(pendingErrors.current).length > 0;
    // 讀取成功不能把寫入失敗蓋成黃燈，否則卡住的待送出永遠看不出原因。
    setSyncStatus(anyError || hasPendingError ? 'error' : hasPendingData ? 'connecting' : 'ok');
    refreshPendingInfo();
    const rawDD = applyRemoteOrLocal(STORAGE_KEYS.duoduo, dd, emptyChildData());
    const rawQQ = applyRemoteOrLocal(STORAGE_KEYS.qiuqiu, qq, emptyChildData());
    const rawSettings = applyRemoteOrLocal('daytype-settings', settings, null);
    const rawLegacyOverrides = applyRemoteOrLocal('daytype-overrides', legacyOverrides, {});
    const nextDayTypeSettings = resolveDayTypeSettings(rawSettings, rawLegacyOverrides);
    const rawBase = applyRemoteOrLocal('settings-base-score', base, {
      duoduo: 0,
      qiuqiu: 0
    });
    const rawRate = applyRemoteOrLocal('settings-exchange-rate', rate, 5);
    const rawItems = applyRemoteOrLocal('settings-items', items, null);

    // pending snapshot 可能是舊格式，一律再 normalize（舊中文 key 對應 id、補 wishes）。
    setData({
      duoduo: normalizeChildData(rawDD),
      qiuqiu: normalizeChildData(rawQQ)
    });
    setDayTypeSettings(nextDayTypeSettings);
    setItemSettings(normalizeItemSettings(rawItems));
    const nextBaseScores = rawBase || {
      duoduo: 0,
      qiuqiu: 0
    };
    setBaseScores(nextBaseScores);
    setBaseScoreInputs({
      duoduo: String(nextBaseScores.duoduo ?? 0),
      qiuqiu: String(nextBaseScores.qiuqiu ?? 0)
    });
    const fetchedRate = finiteNumber(rawRate);
    const nextRate = fetchedRate !== null && fetchedRate > 0 ? fetchedRate : 5;
    setExchangeRate(nextRate);
    setExchangeRateInput(String(nextRate));
    if (isInitial) setLoading(false);
  };
  useEffect(() => {
    // 未登入不讀快取、不打資料庫；登入後才載入並開始同步。
    if (authStatus !== 'signed-in') return undefined;
    const cachedDD = readLocalCache(STORAGE_KEYS.duoduo, emptyChildData());
    const cachedQQ = readLocalCache(STORAGE_KEYS.qiuqiu, emptyChildData());
    const cachedSettings = readLocalCache('daytype-settings', null);
    const cachedLegacyOverrides = readLocalCache('daytype-overrides', {});
    const initialDayTypeSettings = resolveDayTypeSettings(cachedSettings, cachedLegacyOverrides);
    const cachedBase = readLocalCache('settings-base-score', {
      duoduo: 0,
      qiuqiu: 0
    });
    const cachedRate = readLocalCache('settings-exchange-rate', 5);
    const cachedItems = readLocalCache('settings-items', null);
    setData({
      duoduo: normalizeChildData(cachedDD),
      qiuqiu: normalizeChildData(cachedQQ)
    });
    setDayTypeSettings(initialDayTypeSettings);
    setItemSettings(normalizeItemSettings(cachedItems));
    const nextCachedBase = cachedBase || {
      duoduo: 0,
      qiuqiu: 0
    };
    setBaseScores(nextCachedBase);
    setBaseScoreInputs({
      duoduo: String(nextCachedBase.duoduo ?? 0),
      qiuqiu: String(nextCachedBase.qiuqiu ?? 0)
    });
    const cachedRateNumber = finiteNumber(cachedRate);
    const nextCachedRate = cachedRateNumber !== null && cachedRateNumber > 0 ? cachedRateNumber : 5;
    setExchangeRate(nextCachedRate);
    setExchangeRateInput(String(nextCachedRate));
    refreshPendingInfo();
    retryPendingWritesRef.current?.();
    fetchAllRef.current?.(true);
    const interval = setInterval(() => {
      retryPendingWritesRef.current?.();
      fetchAllRef.current?.(false);
    }, 15000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        retryPendingWritesRef.current?.();
        fetchAllRef.current?.(false);
      }
    };
    const onOnline = () => {
      setSyncStatus('connecting');
      retryPendingWritesRef.current?.();
      fetchAllRef.current?.(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [authStatus]);
  const finishPending = (key, pendingAtStart, result) => {
    const ok = !!(result && result.ok);
    if (ok) {
      delete pendingErrors.current[key];
      if (pendingWrites.current[key] === pendingAtStart) {
        const nextPending = {
          ...pendingWrites.current
        };
        delete nextPending[key];
        pendingWrites.current = nextPending;
        writePendingWrites(nextPending);
      }
    } else {
      pendingErrors.current[key] = result && result.error || '送袂出去';
    }
    refreshPendingInfo();
    setSyncStatus(ok ? Object.keys(pendingErrors.current).length ? 'error' : Object.keys(pendingWrites.current).length ? 'connecting' : 'ok' : 'error');
    return ok;
  };
  const flushPending = key => enqueueWrite(key, async () => {
    const pendingAtStart = pendingWrites.current[key];
    if (!pendingAtStart) return true;
    let result;
    if (pendingAtStart.type === 'patch') {
      const updates = pendingAtStart.updates;
      result = updates && typeof updates === 'object' && Object.keys(updates).length ? await dbPatch(updates) : {
        ok: false,
        error: '欲送的資料歹去矣'
      };
    } else if (pendingAtStart.value === undefined) {
      result = {
        ok: false,
        error: '欲送的資料歹去矣'
      };
    } else {
      result = await dbSet(key, pendingAtStart.value);
    }
    return finishPending(key, pendingAtStart, result);
  });
  const persist = (key, value) => {
    if (readOnly) return Promise.resolve(false);
    writeLocalCache(key, value);
    const previous = pendingWrites.current[key];
    pendingWrites.current = {
      ...pendingWrites.current,
      [key]: {
        type: 'put',
        value,
        snapshot: value,
        queuedAt: previous && previous.queuedAt || Date.now()
      }
    };
    writePendingWrites(pendingWrites.current);
    refreshPendingInfo();
    return flushPending(key);
  };
  const persistPatch = (key, snapshot, updates) => {
    if (readOnly) return Promise.resolve(false);
    writeLocalCache(key, snapshot);
    const previous = pendingWrites.current[key];
    const previousUpdates = previous && previous.type === 'patch' && previous.updates ? previous.updates : {};
    pendingWrites.current = {
      ...pendingWrites.current,
      [key]: {
        type: 'patch',
        updates: {
          ...previousUpdates,
          ...updates
        },
        snapshot,
        queuedAt: previous && previous.queuedAt || Date.now()
      }
    };
    writePendingWrites(pendingWrites.current);
    refreshPendingInfo();
    return flushPending(key);
  };
  const retryPendingWrites = () => {
    Object.keys(pendingWrites.current).forEach(key => {
      if (!writeQueues.current[key]) flushPending(key);
    });
  };
  const downloadPendingBackup = () => {
    const payload = JSON.stringify({
      exportedAt: new Date().toISOString(),
      pending: pendingWrites.current
    }, null, 2);
    const blob = new Blob([payload], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `modoballscore-pending-backup-${toDateStr(new Date())}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const discardPending = key => {
    if (readOnly) return;
    const label = PENDING_KEY_LABELS[key] || key;
    if (!window.confirm(`確定欲擲掉「${label}」這筆卡牢的資料？\n\n擲掉後畫面會以雲端的為準，這筆干焦佇這支手機的修改會消失。建議先按「下載備份」留一份。`)) return;
    const nextPending = {
      ...pendingWrites.current
    };
    delete nextPending[key];
    pendingWrites.current = nextPending;
    delete pendingErrors.current[key];
    writePendingWrites(nextPending);
    refreshPendingInfo();
    setSyncStatus(Object.keys(nextPending).length ? 'connecting' : 'ok');
    fetchAllRef.current?.(false);
  };
  fetchAllRef.current = fetchAll;
  retryPendingWritesRef.current = retryPendingWrites;
  const pathPart = value => encodeURIComponent(String(value));
  const childPath = childId => STORAGE_KEYS[childId];
  const persistDayTypeSettings = (next, childId, childSettings) => persistPatch('daytype-settings', next, {
    [`daytype-settings/${pathPart(childId)}`]: childSettings
  });
  const persistBaseScores = (next, childId, value) => persistPatch('settings-base-score', next, {
    [`settings-base-score/${pathPart(childId)}`]: value
  });
  const persistExchangeRate = v => persist('settings-exchange-rate', v);
  const persistItemSettings = (next, childId, childSettings) => persistPatch('settings-items', next, {
    [`settings-items/${pathPart(childId)}`]: childSettings
  });
  const handleBaseScoreChange = (childId, value) => {
    if (readOnly) return;
    markLocalMutation();
    setBaseScoreInputs(prev => ({
      ...prev,
      [childId]: value
    }));
    if (!isCompleteNumberInput(value)) return;
    const val = finiteNumber(value);
    if (val === null || val < -1000000 || val > 1000000) return;
    setBaseScores(prev => {
      const next = {
        ...prev,
        [childId]: val
      };
      persistBaseScores(next, childId, val);
      return next;
    });
  };
  const handleExchangeRateChange = value => {
    if (readOnly) return;
    markLocalMutation();
    setExchangeRateInput(value);
    if (!isCompleteNumberInput(value)) return;
    const val = finiteNumber(value);
    if (val === null || val <= 0) return;
    setExchangeRate(val);
    persistExchangeRate(val);
  };
  const handleAddDeduction = (childId, entry) => {
    if (readOnly) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const existingDeductions = Array.isArray(childData.deductions) ? childData.deductions : [];
      const newDeduction = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        ...entry,
        recordedBy: whoAmI
      };
      const newChildData = {
        ...childData,
        deductions: [newDeduction, ...existingDeductions]
      };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/deductions/${pathPart(newDeduction.id)}`]: newDeduction
      });
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const handleDeleteDeduction = (childId, id) => {
    if (readOnly) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const existingDeductions = Array.isArray(childData.deductions) ? childData.deductions : [];
      const newChildData = {
        ...childData,
        deductions: existingDeductions.filter(d => d && d.id !== id)
      };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/deductions/${pathPart(id)}`]: null
      });
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const handleScoreChange = (childId, dateStr, item, grade) => {
    if (readOnly) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const safeDays = childData.days || {};
      const existingDay = safeDays[dateStr] || {
        scores: {},
        recordedBy: whoAmI
      };
      const newScores = {
        ...(existingDay.scores || {})
      };
      if (grade) newScores[item] = grade;else delete newScores[item];
      const nextDays = {
        ...safeDays
      };
      if (Object.keys(newScores).length === 0) delete nextDays[dateStr];else nextDays[dateStr] = {
        scores: newScores,
        recordedBy: whoAmI
      };
      const newChildData = {
        ...childData,
        days: nextDays
      };
      const dayRoot = `${childPath(childId)}/days/${pathPart(dateStr)}`;
      const scoreUpdates = Object.keys(newScores).length === 0 ? {
        [dayRoot]: null
      } : {
        [`${dayRoot}/scores/${pathPart(item)}`]: grade || null,
        [`${dayRoot}/recordedBy`]: whoAmI
      };
      persistPatch(childPath(childId), newChildData, scoreUpdates);
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const handleOverride = (childId, dateStr, val) => {
    if (readOnly) return;
    markLocalMutation();
    setDayTypeSettings(prev => {
      const currentChild = prev?.[childId] || {
        overrides: {},
        ranges: []
      };
      const nextOverrides = {
        ...(currentChild.overrides || {})
      };
      if (val === 'auto') delete nextOverrides[dateStr];else nextOverrides[dateStr] = val;
      const nextChild = {
        ...currentChild,
        overrides: nextOverrides
      };
      const next = {
        ...prev,
        [childId]: nextChild
      };
      persistDayTypeSettings(next, childId, nextChild);
      return next;
    });
  };
  const handleAddDayTypeRange = (childId, range) => {
    if (readOnly) return;
    markLocalMutation();
    setDayTypeSettings(prev => {
      const currentChild = prev?.[childId] || {
        overrides: {},
        ranges: []
      };
      const nextChild = {
        ...currentChild,
        ranges: [...(currentChild.ranges || []), range]
      };
      const next = {
        ...prev,
        [childId]: nextChild
      };
      persistDayTypeSettings(next, childId, nextChild);
      return next;
    });
  };
  const handleDeleteDayTypeRange = (childId, rangeId) => {
    if (readOnly) return;
    markLocalMutation();
    setDayTypeSettings(prev => {
      const currentChild = prev?.[childId] || {
        overrides: {},
        ranges: []
      };
      const nextChild = {
        ...currentChild,
        ranges: (currentChild.ranges || []).filter(range => range.id !== rangeId)
      };
      const next = {
        ...prev,
        [childId]: nextChild
      };
      persistDayTypeSettings(next, childId, nextChild);
      return next;
    });
  };
  const handleAddBonus = (childId, entry) => {
    if (readOnly) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const existingBonuses = Array.isArray(childData.bonuses) ? childData.bonuses : [];
      const newBonus = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        ...entry,
        recordedBy: whoAmI
      };
      const newChildData = {
        ...childData,
        bonuses: [newBonus, ...existingBonuses]
      };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/bonuses/${pathPart(newBonus.id)}`]: newBonus
      });
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const handleDeleteBonus = (childId, id) => {
    if (readOnly) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const existingBonuses = Array.isArray(childData.bonuses) ? childData.bonuses : [];
      const newChildData = {
        ...childData,
        bonuses: existingBonuses.filter(b => b && b.id !== id)
      };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/bonuses/${pathPart(id)}`]: null
      });
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const handleWhoAmI = v => {
    if (readOnly) return;
    writeWhoAmI(v);
    setWhoAmI(v);
  };
  const handleAddWish = (childId, entry) => {
    if (readOnly) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const existingWishes = Array.isArray(childData.wishes) ? childData.wishes : [];
      const newWish = {
        id: genId(),
        name: entry.name,
        price: entry.price,
        createdAt: Date.now(),
        who: whoAmI
      };
      const newChildData = {
        ...childData,
        wishes: [...existingWishes, newWish]
      };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/wishes/${pathPart(newWish.id)}`]: newWish
      });
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const handleDeleteWish = (childId, id) => {
    if (readOnly) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const existingWishes = Array.isArray(childData.wishes) ? childData.wishes : [];
      const newChildData = {
        ...childData,
        wishes: existingWishes.filter(w => w && w.id !== id)
      };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/wishes/${pathPart(id)}`]: null
      });
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const handleRedeemWish = (childId, wish) => {
    if (readOnly) return;
    const needed = wishPointsNeeded(wish.price, exchangeRate);
    if (needed <= 0) return;
    const balance = allTimeTotalForChild(data?.[childId], baseScores?.[childId], dayTypeSettings?.[childId], itemSettings?.[childId]).total;
    const childName = CHILDREN.find(c => c.id === childId)?.name || '';
    // 餘額不足仍可兌換（與既有扣點一致的故意設計），只在確認時提醒會變負分。
    const warning = needed > balance ? `\n\n注意：這馬賰 ${balance} 點，換了後會變做 ${balance - needed} 點（負分）。` : '';
    if (!window.confirm(`確定欲予${childName}換「${wish.name}」？\n會扣 ${needed} 點（$${Number(wish.price).toLocaleString()}）。${warning}`)) return;
    markLocalMutation();
    setData(prev => {
      const childData = prev[childId] || emptyChildData();
      const existingDeductions = Array.isArray(childData.deductions) ? childData.deductions : [];
      const existingWishes = Array.isArray(childData.wishes) ? childData.wishes : [];
      const newDeduction = {
        id: genId(),
        date: toDateStr(new Date()),
        points: needed,
        reason: `換願望：${wish.name}`,
        mode: 'wish',
        moneyAmount: wish.price,
        recordedBy: whoAmI
      };
      const newChildData = {
        ...childData,
        deductions: [newDeduction, ...existingDeductions],
        wishes: existingWishes.filter(w => w && w.id !== wish.id)
      };
      // 同一個 patch 同時新增扣點紀錄並刪除願望，避免只完成一半。
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/deductions/${pathPart(newDeduction.id)}`]: newDeduction,
        [`${childPath(childId)}/wishes/${pathPart(wish.id)}`]: null
      });
      return {
        ...prev,
        [childId]: newChildData
      };
    });
  };
  const updateItemSettings = (childId, category, transform) => {
    if (readOnly) return;
    markLocalMutation();
    setItemSettings(prev => {
      const currentChild = prev?.[childId] || cloneDefaultItems();
      const nextChild = {
        ...currentChild,
        [category]: transform(currentChild[category] || [])
      };
      const next = {
        ...prev,
        [childId]: nextChild
      };
      persistItemSettings(next, childId, nextChild);
      return next;
    });
  };
  const handleRenameItem = (childId, category, itemId, name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed) return;
    updateItemSettings(childId, category, list => list.map(item => item.id === itemId ? {
      ...item,
      name: trimmed
    } : item));
  };
  const handleAddItem = (childId, category, name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed) return;
    updateItemSettings(childId, category, list => [...list, {
      id: `item-${genId()}`,
      name: trimmed
    }]);
  };
  const handleArchiveItem = (childId, category, itemId, archived) => {
    updateItemSettings(childId, category, list => list.map(item => {
      if (item.id !== itemId) return item;
      const next = {
        ...item
      };
      if (archived) next.archived = true;else delete next.archived;
      return next;
    }));
  };
  const handleEnableReadOnly = () => {
    if (!window.confirm('欲開囡仔模式？\n\n開了後干焦會當看、袂當改；欲解除愛拍爸爸抑是媽媽的登入密碼。')) return;
    try {
      localStorage.setItem(LOCAL_READONLY_KEY, '1');
    } catch (e) {/* 存不進去仍先唯讀本次 */}
    setReadOnly(true);
  };
  const handleUnlock = async e => {
    e.preventDefault();
    if (unlocking) return;
    if (!authUser?.email) {
      setUnlockError('揣無登入帳號，請重新整理閣試。');
      return;
    }
    if (!unlockPassword) {
      setUnlockError('請拍密碼。');
      return;
    }
    setUnlocking(true);
    setUnlockError('');
    try {
      const auth = await signInWithPassword(authUser.email, unlockPassword);
      if (!AUTH_ALLOWED_USERS[auth.uid]) throw new Error('這个帳號無使用記分本的權限。');
      applySignedInUser(auth);
      try {
        localStorage.removeItem(LOCAL_READONLY_KEY);
      } catch (err) {/* 忽略 */}
      setReadOnly(false);
      setUnlockPassword('');
      setUnlockOpen(false);
    } catch (err) {
      setUnlockError(err && err.message || '密碼毋著，請閣試一擺。');
    } finally {
      setUnlocking(false);
    }
  };
  const handleSignedIn = auth => {
    applySignedInUser(auth);
    setLoading(true);
    setSyncStatus('connecting');
    setAuthStatus('signed-in');
  };
  const handleSignOut = () => {
    if (readOnly) return;
    signOut();
    clearDbEtags();
    fetchVersion.current += 1; // 讓登出前送出的讀取結果失效
    setAuthUser(null);
    setAuthStatus('signed-out');
    setLoading(false);
    setSyncStatus('connecting');
    // 清掉畫面上的資料；本機快取與 pending 佇列保留，下次登入後繼續同步。
    setData({
      duoduo: emptyChildData(),
      qiuqiu: emptyChildData()
    });
    setDayTypeSettings(emptyDayTypeSettings());
    setItemSettings(emptyItemSettings());
  };
  const activeChildMeta = CHILDREN.find(c => c.id === activeChild) || CHILDREN[0];
  return /*#__PURE__*/React.createElement("div", {
    className: `app-root${readOnly ? ' readonly' : ''}`
  }, authStatus === 'checking' ? /*#__PURE__*/React.createElement("div", {
    className: "loading-screen"
  }, "\u2728 \u7E7D\u7D1B\u8A18\u5206\u672C\u8F09\u5165\u4E2D...") : authStatus === 'signed-out' ? /*#__PURE__*/React.createElement(LoginView, {
    onSignedIn: handleSignedIn
  }) : loading ? /*#__PURE__*/React.createElement("div", {
    className: "loading-screen"
  }, "\u2728 \u7E7D\u7D1B\u8A18\u5206\u672C\u8F09\u5165\u4E2D...") : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    className: "header"
  }, /*#__PURE__*/React.createElement("div", {
    className: "header-brand"
  }, /*#__PURE__*/React.createElement("img", {
    className: "header-logo",
    src: "./modoball-score-icon.svg",
    alt: "",
    width: "40",
    height: "40",
    "aria-hidden": "true"
  }), /*#__PURE__*/React.createElement("div", {
    className: "header-title"
  }, /*#__PURE__*/React.createElement("span", {
    className: "b"
  }, "\u591A\u591A"), " \uFF06 ", /*#__PURE__*/React.createElement("span", {
    className: "r"
  }, "\u7403\u7403"), " \u8A18\u5206\u672C")), /*#__PURE__*/React.createElement("div", {
    className: "header-right"
  }, /*#__PURE__*/React.createElement("div", {
    className: `sync-dot ${syncStatus}`,
    title: syncStatus === 'ok' ? '雲端同步正常' : syncStatus === 'error' ? '無法連線雲端資料庫' : '連線中...'
  }), readOnly ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("span", {
    className: "kid-mode-badge"
  }, "\uD83E\uDDD2 \u56E1\u4ED4\u6A21\u5F0F"), /*#__PURE__*/React.createElement("button", {
    className: "logout-btn",
    onClick: () => {
      setUnlockError('');
      setUnlockOpen(true);
    }
  }, "\u958B\u9396")) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    className: "whoami"
  }, ['爸爸', '媽媽'].map(w => /*#__PURE__*/React.createElement("button", {
    key: w,
    className: whoAmI === w ? 'active' : '',
    onClick: () => handleWhoAmI(w)
  }, w))), /*#__PURE__*/React.createElement("button", {
    className: "logout-btn",
    onClick: handleEnableReadOnly,
    title: "\u958B\u4E86\u5F8C\u5E72\u7126\u6703\u7576\u770B\u3001\u8882\u7576\u6539\uFF0C\u6B32\u89E3\u9664\u611B\u62CD\u5BC6\u78BC"
  }, "\u56E1\u4ED4\u6A21\u5F0F"), /*#__PURE__*/React.createElement("button", {
    className: "logout-btn",
    onClick: handleSignOut,
    title: authUser && authUser.email ? `目前登入：${authUser.email}` : '登出'
  }, "\u767B\u51FA")))), syncStatus === 'error' && pendingInfo.length === 0 && /*#__PURE__*/React.createElement("div", {
    className: "sync-error-banner"
  }, "\u26A0\uFE0F \u4F6E\u96F2\u7AEF\u540C\u6B65\u5931\u6557\uFF1B\u8CC7\u6599\u5148\u56E5\u4F47\u9019\u652F\u624B\u6A5F\uFF0C\u7DB2\u8DEF\u597D\u77E3\u6703\u5BB6\u5DF1\u95A3\u8A66"), pendingInfo.some(p => p.error || Date.now() - p.queuedAt > 20000) && /*#__PURE__*/React.createElement("div", {
    className: "pending-banner"
  }, /*#__PURE__*/React.createElement("div", null, "\u26A0\uFE0F \u6709\u8CC7\u6599\u7336\u672A\u9001\u51FA\u53BB\u3001\u5361\u7262\u54A7\uFF08\u5176\u4ED6\u8CC7\u6599\u540C\u6B65\u6B63\u5E38\uFF09\uFF1A"), pendingInfo.filter(p => p.error || Date.now() - p.queuedAt > 20000).map(p => /*#__PURE__*/React.createElement("div", {
    className: "pending-row",
    key: p.key
  }, /*#__PURE__*/React.createElement("span", null, PENDING_KEY_LABELS[p.key] || p.key, p.error ? `（${p.error}）` : '（送傷久矣）'), /*#__PURE__*/React.createElement("button", {
    onClick: () => retryPendingWrites()
  }, "\u95A3\u8A66\u4E00\u64FA"), /*#__PURE__*/React.createElement("button", {
    onClick: downloadPendingBackup
  }, "\u4E0B\u8F09\u5099\u4EFD"), !readOnly && /*#__PURE__*/React.createElement("button", {
    className: "danger",
    onClick: () => discardPending(p.key)
  }, "\u64F2\u6389\u9019\u7B46")))), /*#__PURE__*/React.createElement("div", {
    className: "main-scroll",
    ref: mainScrollRef
  }, activeTab === 'daily' && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(ChildSwitch, {
    activeId: activeChild,
    onChange: setActiveChild
  }), /*#__PURE__*/React.createElement("div", {
    className: "mode-toggle"
  }, /*#__PURE__*/React.createElement("button", {
    className: `mode-btn allow${dailyMode === 'single' ? ' active' : ''}`,
    onClick: () => setDailyMode('single')
  }, "\u4E00\u5DE5\u7D00\u9304"), /*#__PURE__*/React.createElement("button", {
    className: `mode-btn allow${dailyMode === 'week' ? ' active' : ''}`,
    onClick: () => setDailyMode('week')
  }, "\u898F\u79AE\u62DC\u88DC\u767B")), /*#__PURE__*/React.createElement("div", {
    className: `child-theme ${activeChild}`,
    style: {
      '--accent': activeChildMeta.color,
      '--accent-soft': activeChildMeta.soft,
      '--accent-dark': activeChildMeta.dark
    }
  }, dailyMode === 'single' ? /*#__PURE__*/React.createElement(DailyRecordView, {
    childId: activeChild,
    childData: data[activeChild],
    dayTypeSettings: dayTypeSettings,
    itemSettings: itemSettings,
    whoAmI: whoAmI,
    onScoreChange: handleScoreChange,
    onOverride: handleOverride,
    onAddRange: handleAddDayTypeRange,
    onDeleteRange: handleDeleteDayTypeRange,
    selectedDate: selectedDate,
    setSelectedDate: setSelectedDate
  }) : /*#__PURE__*/React.createElement(WeekCatchUpView, {
    childId: activeChild,
    childData: data[activeChild],
    dayTypeSettings: dayTypeSettings,
    itemSettings: itemSettings,
    onScoreChange: handleScoreChange,
    weekMonday: weekMonday,
    setWeekMonday: setWeekMonday
  }))), activeTab === 'summary' && /*#__PURE__*/React.createElement(SummaryView, {
    data: data,
    dayTypeSettings: dayTypeSettings,
    itemSettings: itemSettings,
    weekMonday: weekMonday,
    setWeekMonday: setWeekMonday
  }), activeTab === 'bonus' && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(ChildSwitch, {
    activeId: activeChild,
    onChange: setActiveChild
  }), /*#__PURE__*/React.createElement("div", {
    className: `child-theme ${activeChild}`,
    style: {
      '--accent': activeChildMeta.color,
      '--accent-soft': activeChildMeta.soft,
      '--accent-dark': activeChildMeta.dark
    }
  }, /*#__PURE__*/React.createElement(BonusView, {
    childId: activeChild,
    childData: data[activeChild],
    whoAmI: whoAmI,
    onAdd: handleAddBonus,
    onDelete: handleDeleteBonus
  }))), activeTab === 'total' && /*#__PURE__*/React.createElement(TotalView, {
    data: data,
    baseScores: baseScores,
    baseScoreInputs: baseScoreInputs,
    exchangeRate: exchangeRate,
    exchangeRateInput: exchangeRateInput,
    onBaseScoreChange: handleBaseScoreChange,
    onExchangeRateChange: handleExchangeRateChange,
    activeChild: activeChild,
    setActiveChild: setActiveChild,
    onAddDeduction: handleAddDeduction,
    onDeleteDeduction: handleDeleteDeduction,
    dayTypeSettings: dayTypeSettings,
    itemSettings: itemSettings,
    onAddWish: handleAddWish,
    onDeleteWish: handleDeleteWish,
    onRedeemWish: handleRedeemWish,
    onRenameItem: handleRenameItem,
    onAddItem: handleAddItem,
    onArchiveItem: handleArchiveItem
  })), unlockOpen && /*#__PURE__*/React.createElement("div", {
    className: "sheet-backdrop",
    onClick: () => {
      if (!unlocking) setUnlockOpen(false);
    }
  }, /*#__PURE__*/React.createElement("form", {
    className: "sheet unlock-sheet",
    onClick: e => e.stopPropagation(),
    onSubmit: handleUnlock
  }, /*#__PURE__*/React.createElement("div", {
    className: "sheet-header"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    className: "sheet-item"
  }, "\u89E3\u9664\u56E1\u4ED4\u6A21\u5F0F"), /*#__PURE__*/React.createElement("div", {
    className: "sheet-date"
  }, "\u8ACB\u62CD", whoAmI, "\u7684\u767B\u5165\u5BC6\u78BC")), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "icon-btn",
    onClick: () => setUnlockOpen(false)
  }, "\u2715")), /*#__PURE__*/React.createElement("input", {
    className: "input",
    type: "password",
    autoComplete: "current-password",
    placeholder: "\u8ACB\u62CD\u5BC6\u78BC",
    value: unlockPassword,
    onChange: e => setUnlockPassword(e.target.value),
    disabled: unlocking,
    autoFocus: true
  }), unlockError && /*#__PURE__*/React.createElement("div", {
    className: "form-error",
    style: {
      marginTop: 10
    }
  }, unlockError), /*#__PURE__*/React.createElement("button", {
    className: "add-btn",
    type: "submit",
    disabled: unlocking,
    style: {
      marginTop: 14,
      width: '100%'
    }
  }, unlocking ? '檢查中…' : '開鎖'))), /*#__PURE__*/React.createElement("div", {
    className: "bottom-nav"
  }, /*#__PURE__*/React.createElement("button", {
    className: `nav-btn${activeTab === 'daily' ? ' active' : ''}`,
    onClick: () => setActiveTab('daily')
  }, /*#__PURE__*/React.createElement("span", {
    className: "nav-glyph"
  }, "\uD83D\uDCC5"), /*#__PURE__*/React.createElement("span", {
    className: "label"
  }, "\u7D00\u9304")), /*#__PURE__*/React.createElement("button", {
    className: `nav-btn${activeTab === 'summary' ? ' active' : ''}`,
    onClick: () => setActiveTab('summary')
  }, /*#__PURE__*/React.createElement("span", {
    className: "nav-glyph"
  }, "\uD83D\uDCCA"), /*#__PURE__*/React.createElement("span", {
    className: "label"
  }, "\u79AE\u62DC\u7D71\u6574")), /*#__PURE__*/React.createElement("button", {
    className: `nav-btn${activeTab === 'bonus' ? ' active' : ''}`,
    onClick: () => setActiveTab('bonus')
  }, /*#__PURE__*/React.createElement("span", {
    className: "nav-glyph"
  }, "\u270D\uFE0F"), /*#__PURE__*/React.createElement("span", {
    className: "label"
  }, "\u52A0\u6E1B\u5206")), /*#__PURE__*/React.createElement("button", {
    className: `nav-btn${activeTab === 'total' ? ' active' : ''}`,
    onClick: () => setActiveTab('total')
  }, /*#__PURE__*/React.createElement("span", {
    className: "nav-glyph"
  }, "\uD83C\uDFC6"), /*#__PURE__*/React.createElement("span", {
    className: "label"
  }, "\u7E3D\u5206")))));
}
const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(/*#__PURE__*/React.createElement(App, null));
