const { useState, useEffect, useMemo, useRef } = React;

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
  'ULLk1oNBrQUQuwM5QBMQID0t4593': '媽媽',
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
    return { refreshToken: String(stored.refreshToken), uid: stored.uid, email: stored.email || '' };
  } catch (e) { return null; }
}
function writeStoredAuth(auth) {
  try { localStorage.setItem(LOCAL_AUTH_KEY, JSON.stringify(auth)); }
  catch (e) { console.error('auth local setting error', e); }
}
function clearStoredAuth() {
  currentIdToken = null;
  currentIdTokenExpiresAt = 0;
  try { localStorage.removeItem(LOCAL_AUTH_KEY); }
  catch (e) { console.error('auth local clear error', e); }
}
function setCurrentIdToken(token, expiresInSeconds) {
  currentIdToken = token || null;
  const seconds = Number(expiresInSeconds);
  currentIdTokenExpiresAt = currentIdToken && Number.isFinite(seconds) && seconds > 0
    ? Date.now() + seconds * 1000
    : 0;
}
function onAuthInvalid(listener) { authInvalidListener = listener; }
function notifyAuthInvalid() { if (authInvalidListener) authInvalidListener(); }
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
  NETWORK_ERROR: '無法連線到登入服務，請確認網路後再試一次。',
};
async function readAuthError(res, fallbackCode) {
  let rawCode = fallbackCode;
  try {
    const body = await res.json();
    rawCode = (body && body.error && body.error.message) || (body && body.error_description) || rawCode;
  } catch (e) { /* 回應不是 JSON 時用預設代碼 */ }
  const code = String(rawCode).split(/[\s:]/)[0];
  return { code, message: AUTH_ERROR_MESSAGES[rawCode] || AUTH_ERROR_MESSAGES[code] || '登入失敗，請再試一次。' };
}
async function signInWithPassword(email, password) {
  if (!FIREBASE_API_KEY) throw makeAuthError('MISSING_API_KEY', AUTH_ERROR_MESSAGES.MISSING_API_KEY);
  let res;
  try {
    res = await fetchWithTimeout(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
      },
    );
  } catch (e) {
    throw makeAuthError('NETWORK_ERROR', AUTH_ERROR_MESSAGES.NETWORK_ERROR);
  }
  if (!res.ok) {
    const { code, message } = await readAuthError(res, 'SIGN_IN_FAILED');
    throw makeAuthError(code, message);
  }
  const body = await res.json();
  if (!AUTH_ALLOWED_USERS[body.localId]) {
    throw makeAuthError('UID_NOT_ALLOWED', AUTH_ERROR_MESSAGES.UID_NOT_ALLOWED, true);
  }
  setCurrentIdToken(body.idToken, body.expiresIn);
  const auth = { refreshToken: body.refreshToken, uid: body.localId, email: body.email || email };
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
      res = await fetchWithTimeout(
        `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: stored.refreshToken }).toString(),
        },
      );
    } catch (e) {
      throw makeAuthError('NETWORK_ERROR', AUTH_ERROR_MESSAGES.NETWORK_ERROR);
    }
    if (!res.ok) {
      const { code, message } = await readAuthError(res, 'REFRESH_FAILED');
      const definitive = ['INVALID_REFRESH_TOKEN', 'TOKEN_EXPIRED', 'USER_NOT_FOUND', 'USER_DISABLED', 'INVALID_GRANT', 'MISSING_REFRESH_TOKEN'].includes(code);
      if (definitive) { clearStoredAuth(); notifyAuthInvalid(); }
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
    writeStoredAuth({ refreshToken: body.refresh_token || stored.refreshToken, uid: body.user_id, email: stored.email });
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
  try { return value == null ? fallback : JSON.parse(value); }
  catch (e) { return fallback; }
}
function readLocalCache(key, fallback) {
  try { return safeJsonParse(localStorage.getItem(LOCAL_CACHE_PREFIX + key), fallback); }
  catch (e) { return fallback; }
}
function writeLocalCache(key, value) {
  try { localStorage.setItem(LOCAL_CACHE_PREFIX + key, JSON.stringify(value)); return true; }
  catch (e) { console.error('local cache write error', key, e); return false; }
}
function readWhoAmI() {
  try { return localStorage.getItem(LOCAL_WHOAMI_KEY) === '媽媽' ? '媽媽' : '爸爸'; }
  catch (e) { return '爸爸'; }
}
function writeWhoAmI(value) {
  try { localStorage.setItem(LOCAL_WHOAMI_KEY, value === '媽媽' ? '媽媽' : '爸爸'); }
  catch (e) { console.error('whoAmI local setting error', e); }
}
function readPendingWrites() {
  try {
    const raw = safeJsonParse(localStorage.getItem(LOCAL_PENDING_KEY), {});
    return Object.fromEntries(Object.entries(raw || {}).map(([key, value]) => {
      if (value && value.type === 'patch') {
        // 舊版或損壞的 patch 可能缺 updates，送出去只會一直被拒；
        // 有 snapshot 就改成整份 put 自行修復，沒有就保留讓使用者在畫面上處理。
        if (value.updates && typeof value.updates === 'object' && Object.keys(value.updates).length) return [key, value];
        if (value.snapshot !== undefined) return [key, { type: 'put', value: value.snapshot, snapshot: value.snapshot, queuedAt: value.queuedAt }];
        return [key, value];
      }
      if (value && value.type === 'put') {
        if (value.value !== undefined) return [key, value];
        if (value.snapshot !== undefined) return [key, { ...value, value: value.snapshot }];
        return [key, value];
      }
      return [key, { type: 'put', value, snapshot: value }];
    }));
  } catch (e) { return {}; }
}
const PENDING_KEY_LABELS = {
  'records-duoduo': '多多紀錄',
  'records-qiuqiu': '球球紀錄',
  'daytype-settings': '讀冊日／放假日設定',
  'daytype-overrides': '舊版日期設定',
  'settings-base-score': '起頭分',
  'settings-exchange-rate': '換算率',
  'settings-items': '項目設定',
};
function writePendingWrites(value) {
  try { localStorage.setItem(LOCAL_PENDING_KEY, JSON.stringify(value)); return true; }
  catch (e) { console.error('pending write cache error', e); return false; }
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
  try { return decodeURIComponent(value); } catch (e) { return value; }
}
function normalizeCollection(value) {
  if (Array.isArray(value)) return value.filter((entry) => entry && typeof entry === 'object');
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value)
    .filter(([, entry]) => entry && typeof entry === 'object')
    .map(([key, entry]) => ({ ...entry, id: entry.id || decodeFirebaseKey(key) }));
}
function normalizeChildData(value) {
  const source = value && typeof value === 'object' ? value : {};
  const days = Object.fromEntries(Object.entries(source.days || {}).map(([date, day]) => {
    const scores = {};
    // 舊版分數以中文項目名稱為 key，讀取時對應成預設項目 id；
    // 同一天若新舊 key 並存，以新 id 的分數為準（舊 key 先寫、新 key 後寫覆蓋）。
    const entries = Object.entries(day?.scores || {})
      .map(([item, grade]) => [decodeFirebaseKey(item), grade])
      .sort(([a], [b]) => (LEGACY_ITEM_NAME_TO_ID[a] ? 0 : 1) - (LEGACY_ITEM_NAME_TO_ID[b] ? 0 : 1));
    entries.forEach(([item, grade]) => { scores[LEGACY_ITEM_NAME_TO_ID[item] || item] = grade; });
    return [date, { ...day, scores }];
  }));
  return {
    days,
    bonuses: normalizeCollection(source.bonuses),
    deductions: normalizeCollection(source.deductions),
    wishes: normalizeCollection(source.wishes)
      .map((wish) => ({
        ...wish,
        name: String(wish.name || ''),
        price: finiteNumber(wish.price) === null ? 0 : finiteNumber(wish.price),
      }))
      .filter((wish) => wish.name),
  };
}
function emptyDayTypeSettings() {
  return {
    duoduo: { overrides: {}, ranges: [] },
    qiuqiu: { overrides: {}, ranges: [] },
  };
}
function normalizeDayTypeSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const normalizeChildRules = (childValue) => {
    const child = childValue && typeof childValue === 'object' ? childValue : {};
    const rawOverrides = child.overrides && typeof child.overrides === 'object' ? child.overrides : {};
    const overrides = Object.fromEntries(Object.entries(rawOverrides).filter(([, type]) => type === 'school' || type === 'holiday'));
    const rawRanges = Array.isArray(child.ranges)
      ? child.ranges.map((entry, index) => [String(index), entry])
      : child.ranges && typeof child.ranges === 'object' ? Object.entries(child.ranges) : [];
    const ranges = rawRanges.map(([key, entry]) => {
      const item = entry && typeof entry === 'object' ? entry : {};
      return {
        id: String(item.id || key),
        startDate: String(item.startDate || ''),
        endDate: String(item.endDate || ''),
        type: item.type === 'school' ? 'school' : item.type === 'holiday' ? 'holiday' : null,
      };
    }).filter((range) => range.type && /^\d{4}-\d{2}-\d{2}$/.test(range.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(range.endDate) && range.startDate <= range.endDate);
    return { overrides, ranges };
  };
  return {
    duoduo: normalizeChildRules(source.duoduo),
    qiuqiu: normalizeChildRules(source.qiuqiu),
  };
}
function migrateLegacyDayTypeOverrides(value) {
  const legacy = value && typeof value === 'object' ? value : {};
  const overrides = Object.fromEntries(Object.entries(legacy).filter(([, type]) => type === 'school' || type === 'holiday'));
  return {
    duoduo: { overrides: { ...overrides }, ranges: [] },
    qiuqiu: { overrides: { ...overrides }, ranges: [] },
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
    return await fetch(url, { ...options, signal: controller.signal });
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
    const headers = { 'X-Firebase-ETag': 'true' };
    if (dbEtags[key]) headers['If-None-Match'] = dbEtags[key];
    const res = await dbRequest(key, { headers });
    if (res.status === 304) {
      const cached = Object.prototype.hasOwnProperty.call(dbEtagValues, key)
        ? dbEtagValues[key]
        : readLocalCache(key, fallback);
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
    return { __error: true, fallback };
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    if (!res.ok) return { ok: false, error: describeWriteError(null, res) };
    invalidateDbEtag(key);
    return { ok: true };
  } catch (e) {
    console.error('dbSet error', key, e);
    return { ok: false, error: describeWriteError(e) };
  }
}
async function dbPatch(updates) {
  try {
    const res = await dbRequest('', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    if (!res.ok) return { ok: false, error: describeWriteError(null, res) };
    Object.keys(updates || {}).forEach((path) => invalidateDbEtag(String(path).split('/')[0]));
    return { ok: true };
  } catch (e) {
    console.error('dbPatch error', e);
    return { ok: false, error: describeWriteError(e) };
  }
}

/* ---------------------------------------------------------
   常數設定
--------------------------------------------------------- */
const CHILDREN = [
  { id: 'duoduo', name: '多多', color: '#0284C7', soft: '#E0F2FE', dark: '#0369A1', emoji: '🐷' },
  { id: 'qiuqiu', name: '球球', color: '#E11D48', soft: '#FFE4E6', dark: '#BE123C', emoji: '🐮' },
];

// 評分項目：id 是穩定識別碼（分數以 id 儲存），name 可在總分頁設定區改名，
// 改名不影響歷史分數。archived（封存）項目不出現在每日／週補登，
// 但歷史分數仍計入總分與統計。
const DEFAULT_ITEMS = {
  common: [
    { id: 'wake', name: '起床' },
    { id: 'lunch', name: '中晝頓' },
    { id: 'nap', name: '歇晝' },
    { id: 'tidy', name: '收𨑨迌物仔' },
    { id: 'dinner', name: '暗頓' },
    { id: 'bath', name: '洗身軀' },
    { id: 'sleep', name: '歇睏' },
  ],
  school: [
    { id: 'school', name: '學校表現' },
    { id: 'homework', name: '宿題' },
    { id: 'bag', name: '收冊包' },
  ],
  holiday: [
    { id: 'math', name: '算術' },
    { id: 'language', name: '語言' },
    { id: 'behavior', name: '行為' },
  ],
};
// 舊版分數以中文名稱為 key，對應到預設 id。
const LEGACY_ITEM_NAME_TO_ID = {
  '起床': 'wake', '中晝頓': 'lunch', '歇晝': 'nap', '收𨑨迌物仔': 'tidy',
  '暗頓': 'dinner', '洗身軀': 'bath', '歇睏': 'sleep',
  '學校表現': 'school', '宿題': 'homework', '收冊包': 'bag',
  '算術': 'math', '語言': 'language', '行為': 'behavior',
};
const ITEM_CATEGORIES = [
  ['common', '逐工項目'],
  ['school', '讀冊日特別項目'],
  ['holiday', '放假日特別項目'],
];
function cloneDefaultItems() {
  return {
    common: DEFAULT_ITEMS.common.map((item) => ({ ...item })),
    school: DEFAULT_ITEMS.school.map((item) => ({ ...item })),
    holiday: DEFAULT_ITEMS.holiday.map((item) => ({ ...item })),
  };
}
function emptyItemSettings() {
  return { duoduo: cloneDefaultItems(), qiuqiu: cloneDefaultItems() };
}
function normalizeItemList(value) {
  // Firebase 可能把陣列存成數字 key 的物件，兩種都要能讀。
  const raw = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.entries(value).sort(([a], [b]) => Number(a) - Number(b)).map(([, entry]) => entry)
      : null;
  if (!raw) return null;
  const seen = new Set();
  return raw
    .filter((item) => item && typeof item === 'object' && item.id && item.name)
    .map((item) => ({ id: String(item.id), name: String(item.name), ...(item.archived ? { archived: true } : {}) }))
    .filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
}
function normalizeItemSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const normalizeChild = (childValue) => {
    const child = childValue && typeof childValue === 'object' ? childValue : {};
    const defaults = cloneDefaultItems();
    return {
      common: normalizeItemList(child.common) ?? defaults.common,
      school: normalizeItemList(child.school) ?? defaults.school,
      holiday: normalizeItemList(child.holiday) ?? defaults.holiday,
    };
  };
  return { duoduo: normalizeChild(source.duoduo), qiuqiu: normalizeChild(source.qiuqiu) };
}
function activeItems(childItemSettings, category) {
  const list = childItemSettings?.[category];
  return (Array.isArray(list) ? list : []).filter((item) => item && !item.archived);
}
function allItemsForChild(childItemSettings) {
  const settings = childItemSettings || cloneDefaultItems();
  return ITEM_CATEGORIES.flatMap(([category]) => (Array.isArray(settings[category]) ? settings[category] : []));
}
function itemCategoryOf(childItemSettings, itemId) {
  const settings = childItemSettings || cloneDefaultItems();
  for (const [category] of ITEM_CATEGORIES) {
    if ((settings[category] || []).some((item) => item && item.id === itemId)) return category;
  }
  return null;
}
// 當日適用的項目 id（共同 + 上課或假日其一，含封存項目：封存只隱藏輸入，歷史分數照算）。
function applicableItemIds(childItemSettings, dayType) {
  const settings = childItemSettings || cloneDefaultItems();
  const special = dayType === 'school' ? settings.school : settings.holiday;
  return new Set([...(settings.common || []), ...(special || [])].map((item) => item && item.id).filter(Boolean));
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

const GRADES = [
  { g: 'A', pt: 3 },
  { g: 'B', pt: 1 },
  { g: 'C', pt: 0 },
  { g: 'D', pt: -1 },
  { g: 'E', pt: -2 },
];
const GRADE_POINTS = GRADES.reduce((m, g) => ({ ...m, [g.g]: g.pt }), {});

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const STORAGE_KEYS = { duoduo: 'records-duoduo', qiuqiu: 'records-qiuqiu' };

/* ---------------------------------------------------------
   日期工具
--------------------------------------------------------- */
const pad = (n) => String(n).padStart(2, '0');
const toDateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDateStr = (s) => new Date(s + 'T00:00:00');
const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
const getMonday = (d) => { const day = d.getDay(); const diff = day === 0 ? -6 : 1 - day; return addDays(d, diff); };
const weekdayIdx = (d) => (d.getDay() + 6) % 7;

function getDayTypeInfo(dateStr, settings = {}) {
  const safeSettings = settings && typeof settings === 'object' ? settings : {};
  const directOverride = safeSettings.overrides?.[dateStr];
  if (directOverride === 'school' || directOverride === 'holiday') {
    return { type: directOverride, source: 'date', range: null };
  }
  const ranges = Array.isArray(safeSettings.ranges) ? safeSettings.ranges : [];
  const range = [...ranges].reverse().find((item) => item && item.startDate <= dateStr && dateStr <= item.endDate);
  if (range) return { type: range.type, source: 'range', range };
  const idx = weekdayIdx(parseDateStr(dateStr));
  return { type: idx >= 5 ? 'holiday' : 'school', source: 'default', range: null };
}
function getDayType(dateStr, settings = {}) {
  return getDayTypeInfo(dateStr, settings).type;
}
function itemsForDayType(type, childItemSettings) {
  const settings = childItemSettings || cloneDefaultItems();
  return type === 'school'
    ? [...activeItems(settings, 'common'), ...activeItems(settings, 'school')]
    : [...activeItems(settings, 'common'), ...activeItems(settings, 'holiday')];
}
function getWeekDateStrs(mondayStr) {
  const m = parseDateStr(mondayStr);
  return Array.from({ length: 7 }, (_, i) => toDateStr(addDays(m, i)));
}
function dateLabel(dateStr) {
  const d = parseDateStr(dateStr);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/* ---------------------------------------------------------
   計分工具
--------------------------------------------------------- */
function emptyChildData() { return { days: {}, bonuses: [], deductions: [], wishes: [] }; }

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
  const bonusScore = safeBonuses.reduce((s, b) => { const n = finiteNumber(b?.points); return s + (n === null ? 0 : n); }, 0);
  const deductionScore = safeDeductions.reduce((s, d) => { const n = finiteNumber(d?.points); return s + (n === null ? 0 : n); }, 0);
  const total = safeBase + itemScore + bonusScore - deductionScore;
  return { itemScore, bonusScore, deductionScore, total };
}

function weekTotalForChild(childData = emptyChildData(), mondayStr, dayTypeSettingsForChild, childItemSettings) {
  const safeChildData = childData || emptyChildData();
  const safeDays = safeChildData.days || {};
  const safeBonuses = Array.isArray(safeChildData.bonuses) ? safeChildData.bonuses : [];
  const dateStrs = getWeekDateStrs(mondayStr);
  let dailyTotal = 0;
  const itemTotals = {};
  dateStrs.forEach((ds) => {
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
  const bonusEntries = safeBonuses.filter((b) => b && dateStrs.includes(b.date));
  const bonusTotal = bonusEntries.reduce((s, b) => { const n = finiteNumber(b?.points); return s + (n === null ? 0 : n); }, 0);
  return { dailyTotal, itemTotals, bonusTotal, bonusEntries: bonusEntries.sort((a,b)=>(b.date || '').localeCompare(a.date || '')), grandTotal: dailyTotal + bonusTotal };
}

function itemWeekTotal(childData = emptyChildData(), mondayStr, item, dayTypeSettingsForChild, childItemSettings) {
  const safeChildData = childData || emptyChildData();
  const safeDays = safeChildData.days || {};
  const dateStrs = getWeekDateStrs(mondayStr);
  const category = itemCategoryOf(childItemSettings, item);
  let total = 0;
  dateStrs.forEach((ds) => {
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
function MiniLineChart({ data, seriesKeys, colors, height = 200 }) {
  const width = 600;
  const padding = { top: 16, right: 16, bottom: 28, left: 12 };
  const values = data.flatMap((d) => seriesKeys.map((k) => Number(d[k]) || 0));
  let minV = Math.min(0, ...values);
  let maxV = Math.max(1, ...values);
  if (minV === maxV) { minV -= 1; maxV += 1; }
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const xStep = data.length > 1 ? innerW / (data.length - 1) : 0;
  const xScale = (i) => padding.left + i * xStep;
  const yScale = (v) => padding.top + innerH - ((v - minV) / (maxV - minV || 1)) * innerH;
  const showEvery = Math.max(1, Math.ceil(data.length / 6));

  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height, display: 'block' }}>
      {minV < 0 && maxV > 0 && (
        <line x1={padding.left} x2={width - padding.right} y1={yScale(0)} y2={yScale(0)} stroke="#CBD5E1" strokeDasharray="4 4" strokeWidth="1.5" />
      )}
      {seriesKeys.map((k, si) => {
        const points = data.map((d, i) => `${xScale(i)},${yScale(Number(d[k]) || 0)}`).join(' ');
        return (
          <g key={k}>
            <polyline points={points} fill="none" stroke={colors[si]} strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round" />
            {data.map((d, i) => (
              <circle key={i} cx={xScale(i)} cy={yScale(Number(d[k]) || 0)} r="4.5" fill="#fff" stroke={colors[si]} strokeWidth="3" />
            ))}
          </g>
        );
      })}
      {data.map((d, i) => (
        (i % showEvery === 0 || i === data.length - 1) && (
          <text key={i} x={xScale(i)} y={height - 6} fontSize="11" textAnchor="middle" fill="#64748B" fontWeight="600" fontFamily="Fredoka, sans-serif">{d.label}</text>
        )
      ))}
    </svg>
  );
}
function ChartLegend({ items }) {
  return (
    <div className="trend-legend">
      {items.map((it) => (
        <span key={it.label}><i style={{ background: it.color }} />{it.label}</span>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------
   小元件
--------------------------------------------------------- */
function GradeChips({ value, onChange }) {
  return (
    <div className="grade-row">
      {GRADES.map((g) => (
        <button
          key={g.g}
          type="button"
          className={`grade-chip grade-${g.g}${value === g.g ? ' active' : ''}`}
          onClick={() => onChange(value === g.g ? null : g.g)}
        >
          {g.g === 'A' && <span className="grade-star">★</span>}
          <span className="grade-letter">{g.g}</span>
          <span className="grade-pt">{g.pt > 0 ? `+${g.pt}` : g.pt}</span>
        </button>
      ))}
    </div>
  );
}

function ChildSwitch({ activeId, onChange }) {
  return (
    <div className="child-switch">
      {CHILDREN.map((c) => (
        <button
          key={c.id}
          type="button"
          className={`child-pill allow ${c.id}${activeId === c.id ? ' active' : ''}`}
          onClick={() => onChange(c.id)}
        >
          <span className="child-emoji">{c.emoji}</span>{c.name}
        </button>
      ))}
    </div>
  );
}

function DateNav({ dateStr, onPrev, onNext, onToday, dayType, overrideActive, rangeActive, onSetOverride, onOpenRangeSettings }) {
  const [editing, setEditing] = useState(false);
  const d = parseDateStr(dateStr);
  const rangeLabel = rangeActive?.range ? `${rangeActive.range.startDate} ～ ${rangeActive.range.endDate}` : '';
  return (
    <div className="date-nav">
      <button className="icon-btn allow" onClick={onPrev}>‹</button>
      <div className="date-nav-center">
        <div className="date-nav-label">{d.getMonth() + 1}月{d.getDate()}日 <span className="weekday">禮拜{WEEKDAY_LABELS[weekdayIdx(d)]}</span></div>
        {!editing ? (
          <button className={`daytype-badge ${dayType}`} onClick={() => setEditing(true)}>
            {dayType === 'school' ? '🏫 讀冊日' : '🎈 放假日'} ✎
          </button>
        ) : (
          <div className="daytype-editor">
            {[['auto', '照規則'], ['school', '讀冊日'], ['holiday', '放假日']].map(([val, label]) => (
              <button
                key={val}
                className={`daytype-opt${(val === 'auto' && !overrideActive) || val === (overrideActive || '') ? ' selected' : ''}`}
                onClick={() => { onSetOverride(val); setEditing(false); }}
              >{label}</button>
            ))}
            <button className="daytype-range-link" onClick={() => { setEditing(false); onOpenRangeSettings(); }}>設定日期段</button>
          </div>
        )}
        {rangeLabel && !overrideActive && <div className="daytype-range-hint">用這段：{rangeLabel}</div>}
      </div>
      <button className="icon-btn allow" onClick={onNext}>›</button>
      <button className="today-btn allow" onClick={onToday}>今仔日</button>
    </div>
  );
}

function DayTypeRangeEditor({ childName, selectedDate, settings, onAddRange, onDeleteRange, onClose }) {
  const [startDate, setStartDate] = useState(selectedDate || toDateStr(new Date()));
  const [endDate, setEndDate] = useState(selectedDate || toDateStr(new Date()));
  const [type, setType] = useState('holiday');
  const [error, setError] = useState('');
  const ranges = Array.isArray(settings?.ranges) ? settings.ranges : [];
  const saveRange = () => {
    if (!startDate || !endDate) { setError('請先揀開始佮結束的日子。'); return; }
    if (startDate > endDate) { setError('結束的日子袂當比開始的較早。'); return; }
    onAddRange({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      startDate,
      endDate,
      type,
    });
    setError('');
    setStartDate(endDate);
    setEndDate(endDate);
  };
  return (
    <div className="daytype-range-card">
      <div className="daytype-range-head">
        <div>
          <div className="daytype-range-title">{childName} 的日期段</div>
          <div className="daytype-range-subtitle">這段規則干焦用佇這馬的囡仔；一工的設定比這段較優先。</div>
        </div>
        <button className="daytype-range-close" type="button" onClick={onClose} aria-label="關起來日期段設定">✕</button>
      </div>
      <div className="daytype-range-fields">
        <label className="daytype-range-field">開始日
          <input className="daytype-range-input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </label>
        <label className="daytype-range-field">結束日
          <input className="daytype-range-input" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </label>
      </div>
      <div className="daytype-range-type">
        <button type="button" className={`daytype-range-choice holiday${type === 'holiday' ? ' selected' : ''}`} onClick={() => setType('holiday')}>🎈 設做放假日</button>
        <button type="button" className={`daytype-range-choice school${type === 'school' ? ' selected' : ''}`} onClick={() => setType('school')}>🏫 設做讀冊日</button>
      </div>
      <button className="daytype-range-save" type="button" onClick={saveRange}>加新這段日期規則</button>
      {error && <div className="daytype-range-error">{error}</div>}
      <div className="daytype-range-list">
        <div className="daytype-range-list-title">已經設的段</div>
        {ranges.length === 0 ? (
          <div className="daytype-range-empty">猶未設段，平常日／禮拜尾會照原本的規則判斷。</div>
        ) : ranges.map((range) => (
          <div className="daytype-range-item" key={range.id}>
            <div className="daytype-range-item-info">
              {range.type === 'school' ? '🏫 讀冊日' : '🎈 放假日'}
              <small>{range.startDate} ～ {range.endDate}</small>
            </div>
            <button className="daytype-range-delete" type="button" onClick={() => onDeleteRange(range.id)}>刣掉</button>
          </div>
        ))}
      </div>
    </div>
  );
}
function WeekNav({ mondayStr, onPrev, onNext, onThisWeek }) {
  const dates = getWeekDateStrs(mondayStr);
  const start = parseDateStr(dates[0]);
  const end = parseDateStr(dates[6]);
  return (
    <div className="date-nav">
      <button className="icon-btn allow" onClick={onPrev}>‹</button>
      <div className="date-nav-center">
        <div className="date-nav-label">{start.getMonth() + 1}/{start.getDate()} - {end.getMonth() + 1}/{end.getDate()}</div>
      </div>
      <button className="icon-btn allow" onClick={onNext}>›</button>
      <button className="today-btn allow" onClick={onThisWeek}>這禮拜</button>
    </div>
  );
}

function GradeSheet({ open, itemLabel, dateStr, value, onSelect, onClose }) {
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <div>
            <div className="sheet-item">{itemLabel}</div>
            <div className="sheet-date">{dateLabel(dateStr)}</div>
          </div>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        <GradeChips value={value} onChange={(g) => { onSelect(g); }} />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------
   單日紀錄畫面
--------------------------------------------------------- */
function DailyRecordView({ childId, childData, dayTypeSettings, itemSettings, whoAmI, onScoreChange, onOverride, onAddRange, onDeleteRange, selectedDate, setSelectedDate }) {
  const [rangeSettingsOpen, setRangeSettingsOpen] = useState(false);
  const childSettings = dayTypeSettings?.[childId] || { overrides: {}, ranges: [] };
  const dayTypeInfo = getDayTypeInfo(selectedDate, childSettings);
  const dayType = dayTypeInfo.type;
  const childItemSettings = itemSettings?.[childId] || cloneDefaultItems();
  const commonItems = activeItems(childItemSettings, 'common');
  const specialItems = activeItems(childItemSettings, dayType === 'school' ? 'school' : 'holiday');
  const safeDays = childData?.days || {};
  const day = safeDays[selectedDate] || {};
  const scores = day.scores || {};
  const childMeta = CHILDREN.find((child) => child.id === childId) || CHILDREN[0];
  return (
    <div className="panel">
      <DateNav
        dateStr={selectedDate}
        onPrev={() => setSelectedDate(toDateStr(addDays(parseDateStr(selectedDate), -1)))}
        onNext={() => setSelectedDate(toDateStr(addDays(parseDateStr(selectedDate), 1)))}
        onToday={() => setSelectedDate(toDateStr(new Date()))}
        dayType={dayType}
        overrideActive={childSettings.overrides?.[selectedDate]}
        rangeActive={dayTypeInfo.source === 'range' ? dayTypeInfo : null}
        onSetOverride={(val) => onOverride(childId, selectedDate, val)}
        onOpenRangeSettings={() => setRangeSettingsOpen(true)}
      />
      {rangeSettingsOpen && (
        <DayTypeRangeEditor
          childName={childMeta.name}
          selectedDate={selectedDate}
          settings={childSettings}
          onAddRange={(range) => onAddRange(childId, range)}
          onDeleteRange={(rangeId) => onDeleteRange(childId, rangeId)}
          onClose={() => setRangeSettingsOpen(false)}
        />
      )}
      <div className="section-title">逐工項目</div>
      <div className="item-list">
        {commonItems.map((item) => (
          <div className="item-row" key={item.id}>
            <div className="item-label">{item.name}</div>
            <GradeChips value={scores[item.id] || null} onChange={(g) => onScoreChange(childId, selectedDate, item.id, g)} />
          </div>
        ))}
      </div>
      <div className="section-title">{dayType === 'school' ? '讀冊日特別項目' : '放假日特別項目'}</div>
      <div className="item-list">
        {specialItems.map((item) => (
          <div className="item-row" key={item.id}>
            <div className="item-label">{item.name}</div>
            <GradeChips value={scores[item.id] || null} onChange={(g) => onScoreChange(childId, selectedDate, item.id, g)} />
          </div>
        ))}
      </div>
      <div className="recorded-note">這工小計 {dayScoreTotal(day, selectedDate, childSettings, childItemSettings) >= 0 ? '+' : ''}{dayScoreTotal(day, selectedDate, childSettings, childItemSettings)} 分・上尾仔是【 {day.recordedBy || whoAmI} 】記的</div>
    </div>
  );
}

/* ---------------------------------------------------------
   整週補登畫面
--------------------------------------------------------- */
function WeekCatchUpView({ childId, childData, dayTypeSettings, itemSettings, onScoreChange, weekMonday, setWeekMonday }) {
  const dateStrs = getWeekDateStrs(weekMonday);
  const [sheet, setSheet] = useState(null);

  const childItemSettings = itemSettings?.[childId] || cloneDefaultItems();
  const commonItems = activeItems(childItemSettings, 'common');
  const specialItems = [
    ...activeItems(childItemSettings, 'school').map((item) => ({ ...item, category: 'school' })),
    ...activeItems(childItemSettings, 'holiday').map((item) => ({ ...item, category: 'holiday' })),
  ];
  const cellValue = (itemId, ds) => (childData?.days?.[ds]?.scores || {})[itemId] || null;

  return (
    <div className="panel">
      <WeekNav
        mondayStr={weekMonday}
        onPrev={() => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), -7)))}
        onNext={() => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), 7)))}
        onThisWeek={() => setWeekMonday(toDateStr(getMonday(new Date())))}
      />

      <div className="section-title">逐工項目</div>
      <div className="week-table-wrap">
        <table className="week-table">
          <thead>
            <tr>
              <th className="row-label-cell"></th>
              {dateStrs.map((ds) => {
                const d = parseDateStr(ds);
                return <th key={ds}>禮拜{WEEKDAY_LABELS[weekdayIdx(d)]}<br /><span className="th-date">{d.getMonth() + 1}/{d.getDate()}</span></th>;
              })}
            </tr>
          </thead>
          <tbody>
            {commonItems.map((item) => (
              <tr key={item.id}>
                <td className="row-label-cell">{item.name}</td>
                {dateStrs.map((ds) => {
                  const v = cellValue(item.id, ds);
                  return (
                    <td key={ds}>
                      <button className={`grid-cell${v ? ` g-${v}` : ''}`} onClick={() => setSheet({ itemId: item.id, itemLabel: item.name, dateStr: ds })}>{v || '－'}</button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="section-title">這工特別項目</div>
      <div className="week-table-wrap">
        <table className="week-table">
          <thead>
            <tr>
              <th className="row-label-cell"></th>
              {dateStrs.map((ds) => {
                const d = parseDateStr(ds);
                return <th key={ds}>禮拜{WEEKDAY_LABELS[weekdayIdx(d)]}<br /><span className="th-date">{d.getMonth() + 1}/{d.getDate()}</span></th>;
              })}
            </tr>
          </thead>
          <tbody>
            {specialItems.map((item) => (
              <tr key={item.id}>
                <td className="row-label-cell">{item.name}</td>
                {dateStrs.map((ds) => {
                  const applicable = getDayType(ds, dayTypeSettings?.[childId]) === item.category;
                  const v = cellValue(item.id, ds);
                  return (
                    <td key={ds}>
                      {applicable ? (
                        <button className={`grid-cell${v ? ` g-${v}` : ''}`} onClick={() => setSheet({ itemId: item.id, itemLabel: item.name, dateStr: ds })}>{v || '－'}</button>
                      ) : (
                        <div className="grid-cell disabled">·</div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <GradeSheet
        open={!!sheet}
        itemLabel={sheet?.itemLabel}
        dateStr={sheet?.dateStr}
        value={sheet ? cellValue(sheet.itemId, sheet.dateStr) : null}
        onSelect={(g) => { onScoreChange(childId, sheet.dateStr, sheet.itemId, g); setSheet(null); }}
        onClose={() => setSheet(null)}
      />
    </div>
  );
}

/* ---------------------------------------------------------
   週統整畫面
--------------------------------------------------------- */
function SummaryCard({ child, totals }) {
  const grandTotal = totals?.grandTotal || 0;
  const dailyTotal = totals?.dailyTotal || 0;
  const bonusTotal = totals?.bonusTotal || 0;
  return (
    <div className="summary-card" style={{ borderColor: child.color }}>
      <div className="summary-card-head" style={{ color: child.color }}>{child.name}</div>
      <div className="summary-total" style={{ color: child.color }}>{grandTotal > 0 ? `+${grandTotal}` : grandTotal}</div>
      <div className="summary-sub">每日 {dailyTotal >= 0 ? `+${dailyTotal}` : dailyTotal} ｜ 加減分 {bonusTotal >= 0 ? `+${bonusTotal}` : bonusTotal}</div>
    </div>
  );
}

function BreakdownList({ totals, childItemSettings }) {
  const itemTotals = totals?.itemTotals || {};
  const rows = allItemsForChild(childItemSettings).filter((item) => Object.prototype.hasOwnProperty.call(itemTotals, item.id));
  if (rows.length === 0) return <div className="empty-note">這週尚無紀錄</div>;
  return (
    <div className="breakdown-list">
      {rows.map((item) => {
        const v = itemTotals[item.id] || 0;
        return (
          <div className="breakdown-row" key={item.id}>
            <span>{item.name}{item.archived ? '（囥起來矣）' : ''}</span>
            <span className={v > 0 ? 'pos' : v < 0 ? 'neg' : ''}>{v > 0 ? `+${v}` : v}</span>
          </div>
        );
      })}
    </div>
  );
}

function SummaryView({ data, dayTypeSettings, itemSettings, weekMonday, setWeekMonday }) {
  const totalsDD = useMemo(() => weekTotalForChild(data?.duoduo, weekMonday, dayTypeSettings?.duoduo, itemSettings?.duoduo), [data?.duoduo, weekMonday, dayTypeSettings?.duoduo, itemSettings?.duoduo]);
  const totalsQQ = useMemo(() => weekTotalForChild(data?.qiuqiu, weekMonday, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu), [data?.qiuqiu, weekMonday, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu]);
  const [trendItem, setTrendItem] = useState('wake');
  // 單項趨勢選項：兩名小孩未封存項目的聯集（同 id 只列一次，名稱不同時並列）。
  const trendOptions = useMemo(() => ITEM_CATEGORIES.map(([category, label]) => {
    const byId = new Map();
    CHILDREN.forEach((child) => {
      activeItems(itemSettings?.[child.id], category).forEach((item) => {
        const existing = byId.get(item.id);
        if (!existing) byId.set(item.id, { id: item.id, names: [item.name] });
        else if (!existing.names.includes(item.name)) existing.names.push(item.name);
      });
    });
    return { category, label, items: [...byId.values()] };
  }), [itemSettings]);

  const trendData = useMemo(() => {
    const monday = parseDateStr(weekMonday);
    const arr = [];
    for (let i = 7; i >= 0; i--) {
      const m = addDays(monday, -7 * i);
      const mStr = toDateStr(m);
      const dd = weekTotalForChild(data?.duoduo, mStr, dayTypeSettings?.duoduo, itemSettings?.duoduo);
      const qq = weekTotalForChild(data?.qiuqiu, mStr, dayTypeSettings?.qiuqiu, itemSettings?.qiuqiu);
      arr.push({ label: `${m.getMonth() + 1}/${m.getDate()}`, 多多: dd.grandTotal, 球球: qq.grandTotal });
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
      arr.push({ label: `${m.getMonth() + 1}/${m.getDate()}`, 多多: dd, 球球: qq });
    }
    return arr;
  }, [data, weekMonday, trendItem, dayTypeSettings, itemSettings]);

  return (
    <div className="panel">
      <WeekNav
        mondayStr={weekMonday}
        onPrev={() => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), -7)))}
        onNext={() => setWeekMonday(toDateStr(addDays(parseDateStr(weekMonday), 7)))}
        onThisWeek={() => setWeekMonday(toDateStr(getMonday(new Date())))}
      />

      <div className="summary-cards">
        <SummaryCard child={CHILDREN[0]} totals={totalsDD} />
        <SummaryCard child={CHILDREN[1]} totals={totalsQQ} />
      </div>

      <div className="breakdown-grid" style={{ marginTop: 12 }}>
        <div>
          <div className="section-title" style={{ color: CHILDREN[0].color }}>多多細項</div>
          <BreakdownList totals={totalsDD} childItemSettings={itemSettings?.duoduo} />
          {totalsDD.bonusEntries.length > 0 && (
            <div className="bonus-mini-list">
              {totalsDD.bonusEntries.map((b) => (
                <div key={b.id} className="bonus-mini-row"><span>{dateLabel(b.date)}・{b.reason}</span><span className={b.points >= 0 ? 'pos' : 'neg'}>{b.points >= 0 ? `+${b.points}` : b.points}</span></div>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="section-title" style={{ color: CHILDREN[1].color }}>球球細項</div>
          <BreakdownList totals={totalsQQ} childItemSettings={itemSettings?.qiuqiu} />
          {totalsQQ.bonusEntries.length > 0 && (
            <div className="bonus-mini-list">
              {totalsQQ.bonusEntries.map((b) => (
                <div key={b.id} className="bonus-mini-row"><span>{dateLabel(b.date)}・{b.reason}</span><span className={b.points >= 0 ? 'pos' : 'neg'}>{b.points >= 0 ? `+${b.points}` : b.points}</span></div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="section-title">近八週總分趨勢</div>
      <div className="trend-chart">
        <MiniLineChart data={trendData} seriesKeys={['多多', '球球']} colors={[CHILDREN[0].color, CHILDREN[1].color]} height={200} />
      </div>
      <ChartLegend items={[{ label: '多多', color: CHILDREN[0].color }, { label: '球球', color: CHILDREN[1].color }]} />

      <div className="trend-header-row">
        <div className="section-title" style={{ margin: '20px 0 0' }}>單項分數趨勢</div>
        <select className="item-select allow" value={trendItem} onChange={(e) => setTrendItem(e.target.value)}>
          {trendOptions.map(({ category, label, items }) => (
            <optgroup key={category} label={label}>
              {items.map((it) => <option key={it.id} value={it.id}>{it.names.join('／')}</option>)}
            </optgroup>
          ))}
        </select>
      </div>
      <div className="trend-chart" style={{ marginTop: 8 }}>
        <MiniLineChart data={itemTrendData} seriesKeys={['多多', '球球']} colors={[CHILDREN[0].color, CHILDREN[1].color]} height={180} />
      </div>
      <ChartLegend items={[{ label: '多多', color: CHILDREN[0].color }, { label: '球球', color: CHILDREN[1].color }]} />
    </div>
  );
}

/* ---------------------------------------------------------
   加減分畫面
--------------------------------------------------------- */
function BonusView({ childId, childData, whoAmI, onAdd, onDelete }) {
  const [date, setDate] = useState(toDateStr(new Date()));
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [confirmId, setConfirmId] = useState(null);
  const [formError, setFormError] = useState('');

  const submit = () => {
    const n = finiteNumber(points);
    if (n === null || n === 0) { setFormError('請輸入不為 0 的有效分數'); return; }
    if (!reason.trim()) { setFormError('請填寫加減分原因'); return; }
    setFormError('');
    onAdd(childId, { date, points: n, reason: reason.trim() });
    setPoints('');
    setReason('');
  };

  const safeBonuses = Array.isArray(childData?.bonuses) ? childData.bonuses : [];
  const sorted = [...safeBonuses].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  return (
    <div className="panel">
      <div className="section-title">新增加減分</div>
      <div className="bonus-form">
        <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        <input type="number" min="-1000000" max="1000000" step="any" className="input" placeholder="分數 (正數加分，負數扣分)" value={points} onChange={(e) => setPoints(e.target.value)} />
        <input type="text" className="input" placeholder="原因，例如：主動收玩具、幫忙做家事" value={reason} onChange={(e) => setReason(e.target.value)} />
        {formError && <div className="form-error">{formError}</div>}
        <button className="add-btn" onClick={submit}>＋ 確認紀錄</button>
      </div>

      <div className="section-title">加減分歷史紀錄</div>
      {sorted.length === 0 ? (
        <div className="empty-note">尚無加減分紀錄</div>
      ) : (
        <div className="bonus-list">
          {sorted.map((b) => (
            <div className="bonus-row" key={b.id}>
              <div>
                <div className="bonus-reason">{b.reason}</div>
                <div className="bonus-meta">{dateLabel(b.date)}・{b.recordedBy}</div>
              </div>
              <div className="bonus-right">
                <span className={b.points >= 0 ? 'pos big' : 'neg big'}>{b.points >= 0 ? `+${b.points}` : b.points}</span>
                <button className="icon-btn" onClick={() => {
                  if (confirmId === b.id) { onDelete(childId, b.id); setConfirmId(null); }
                  else setConfirmId(b.id);
                }}>
                  {confirmId === b.id ? <span className="confirm-text">確定?</span> : '🗑'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------
   總分／存款／扣點畫面
--------------------------------------------------------- */
function TotalCard({ child, stats, exchangeRate }) {
  const totalNumber = finiteNumber(stats?.total);
  const safeTotal = totalNumber === null ? 0 : totalNumber;
  const rateNumber = finiteNumber(exchangeRate);
  const safeRate = rateNumber !== null && rateNumber > 0 ? rateNumber : 1;
  const savings = safeTotal * safeRate;

  return (
    <div className="summary-card total-card" style={{ borderColor: child.color }}>
      <div className="summary-card-head" style={{ color: child.color }}>{child.emoji} {child.name}</div>
      <div className="summary-total" style={{ color: child.color }}>{safeTotal.toLocaleString()}</div>
      <div className="summary-sub">累計總得分</div>
      <div className="savings-amount">${savings.toLocaleString()}</div>
      <div className="summary-sub">零用金存款（1點 = ${safeRate}）</div>
    </div>
  );
}

function WishList({ child, wishes, balance, exchangeRate, onAddWish, onDeleteWish, onRedeemWish }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [formError, setFormError] = useState('');
  const safeWishes = Array.isArray(wishes) ? wishes : [];
  const safeBalance = finiteNumber(balance) === null ? 0 : finiteNumber(balance);

  const submit = () => {
    const priceNumber = finiteNumber(price);
    if (!name.trim()) { setFormError('請填願望名'); return; }
    if (priceNumber === null || priceNumber <= 0) { setFormError('價錢愛比 0 較大'); return; }
    setFormError('');
    onAddWish(child.id, { name: name.trim(), price: priceNumber });
    setName('');
    setPrice('');
  };

  return (
    <div className="wish-section">
      <div className="section-title" style={{ color: child.color }}>{child.emoji} {child.name} 的願望單</div>
      {safeWishes.length === 0 ? (
        <div className="empty-note">猶無願望，先加一个目標</div>
      ) : (
        <div className="wish-list">
          {safeWishes.map((wish) => {
            const needed = wishPointsNeeded(wish.price, exchangeRate);
            const pct = needed > 0 ? Math.min(100, Math.max(0, (safeBalance / needed) * 100)) : 0;
            return (
              <div className="wish-row" key={wish.id}>
                <div className="wish-head">
                  <span className="wish-name">{wish.name}</span>
                  <span className="wish-price">${Number(wish.price).toLocaleString()}・愛 {needed} 點</span>
                </div>
                <div className="wish-progress"><div className="wish-progress-bar" style={{ width: `${pct}%`, background: child.color }} /></div>
                <div className="wish-meta">
                  <span>這馬 {safeBalance} 點{needed > safeBalance ? `，猶欠 ${needed - safeBalance} 點` : '，會當換矣！'}</span>
                  <span className="wish-actions">
                    <button className="wish-redeem-btn" onClick={() => onRedeemWish(child.id, wish)}>換</button>
                    <button className="wish-delete-btn" onClick={() => { if (window.confirm(`確定欲刣掉願望「${wish.name}」？`)) onDeleteWish(child.id, wish.id); }}>刣掉</button>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="wish-form">
        <input type="text" className="input" placeholder="願望名，譬論講：樂高積木" value={name} onChange={(e) => setName(e.target.value)} />
        <input type="number" min="0.01" max="1000000" step="any" className="input" placeholder="價錢 ($)" value={price} onChange={(e) => setPrice(e.target.value)} />
        <button className="add-btn" onClick={submit}>＋ 加新願望</button>
      </div>
      {formError && <div className="form-error">{formError}</div>}
    </div>
  );
}

function ItemSettingsEditor({ itemSettings, onRenameItem, onAddItem, onArchiveItem }) {
  const [drafts, setDrafts] = useState({});
  const addItem = (childId, category) => {
    const key = `${childId}:${category}`;
    const name = (drafts[key] || '').trim();
    if (!name) return;
    onAddItem(childId, category, name);
    setDrafts((prev) => ({ ...prev, [key]: '' }));
  };
  return (
    <div className="item-editor">
      <div className="item-editor-title">項目設定</div>
      <div className="item-editor-note">改名了後，舊分數猶原算；囥起來了後，逐工紀錄佮規禮拜補登袂出現，舊分數猶原算入總分。</div>
      {CHILDREN.map((child) => (
        <div key={child.id} className="item-editor-child">
          <div className="item-editor-child-name" style={{ color: child.color }}>{child.emoji} {child.name}</div>
          {ITEM_CATEGORIES.map(([category, label]) => (
            <div key={category} className="item-editor-category">
              <div className="item-editor-category-label">{label}</div>
              {(itemSettings?.[child.id]?.[category] || []).map((item) => (
                <div key={item.id} className={`item-editor-row${item.archived ? ' archived' : ''}`}>
                  <input
                    className="input item-editor-input"
                    type="text"
                    defaultValue={item.name}
                    key={`${item.id}:${item.name}`}
                    aria-label={`${child.name}${label}項目名稱`}
                    onBlur={(e) => {
                      const next = e.target.value.trim();
                      if (next && next !== item.name) onRenameItem(child.id, category, item.id, next);
                      else e.target.value = item.name;
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
                  />
                  <button
                    className="item-editor-archive-btn"
                    onClick={() => onArchiveItem(child.id, category, item.id, !item.archived)}
                  >{item.archived ? '提--出來' : '囥起來'}</button>
                </div>
              ))}
              <div className="item-editor-row">
                <input
                  className="input item-editor-input"
                  type="text"
                  placeholder="新項目名"
                  value={drafts[`${child.id}:${category}`] || ''}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [`${child.id}:${category}`]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') addItem(child.id, category); }}
                />
                <button className="item-editor-add-btn" onClick={() => addItem(child.id, category)}>加新</button>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function TotalView({
  data, baseScores, baseScoreInputs, exchangeRate, exchangeRateInput,
  onBaseScoreChange, onExchangeRateChange,
  activeChild, setActiveChild, onAddDeduction, onDeleteDeduction,
  dayTypeSettings, itemSettings,
  onAddWish, onDeleteWish, onRedeemWish,
  onRenameItem, onAddItem, onArchiveItem,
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

  const computedPoints = mode === 'money'
    ? Math.ceil(numAmount / safeRate)
    : Math.ceil(numAmount);

  const submit = () => {
    if (amountNumber === null || amountNumber <= 0) { setFormError('請先輸入大於 0 的數字'); return; }
    if (!reason.trim()) { setFormError('請填寫兌換/扣點原因'); return; }
    if (computedPoints <= 0) { setFormError('計算出的扣點數必須大於 0'); return; }
    setFormError('');
    onAddDeduction(activeChild, {
      date, points: computedPoints, reason: reason.trim(), mode,
      moneyAmount: mode === 'money' ? Number(amount) : null,
    });
    setAmount('');
    setReason('');
  };

  const safeDeductions = Array.isArray(activeChildData?.deductions) ? activeChildData.deductions : [];
  const sortedDeductions = [...safeDeductions].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  return (
    <div className="panel">
      <div className="summary-cards">
        <TotalCard child={CHILDREN[0]} stats={statsDD} exchangeRate={exchangeRate} />
        <TotalCard child={CHILDREN[1]} stats={statsQQ} exchangeRate={exchangeRate} />
      </div>

      <button className="settings-toggle allow" onClick={() => setShowSettings((v) => !v)}>
        {showSettings ? '▲ 隱藏設定' : '⚙️ 換算率 / 起頭分 / 項目設定'}
      </button>
      {showSettings && (
        <div className="settings-panel">
          <div className="settings-row">
            <span>換算率（1 點 = 幾箍）</span>
            <input className="input small" type="text" inputMode="decimal" value={exchangeRateInput ?? ''} onChange={(e) => onExchangeRateChange(e.target.value)} aria-label="換算率" />
          </div>
          {CHILDREN.map((c) => (
            <div className="settings-row" key={c.id}>
              <span>{c.emoji} {c.name} 起頭分</span>
              <input className="input small" type="text" inputMode="decimal" value={baseScoreInputs?.[c.id] ?? ''} onChange={(e) => onBaseScoreChange(c.id, e.target.value)} aria-label={`${c.name} 起頭分`} />
            </div>
          ))}
          <ItemSettingsEditor
            itemSettings={itemSettings}
            onRenameItem={onRenameItem}
            onAddItem={onAddItem}
            onArchiveItem={onArchiveItem}
          />
        </div>
      )}

      <WishList
        child={CHILDREN[0]}
        wishes={data?.duoduo?.wishes}
        balance={statsDD.total}
        exchangeRate={exchangeRate}
        onAddWish={onAddWish}
        onDeleteWish={onDeleteWish}
        onRedeemWish={onRedeemWish}
      />
      <WishList
        child={CHILDREN[1]}
        wishes={data?.qiuqiu?.wishes}
        balance={statsQQ.total}
        exchangeRate={exchangeRate}
        onAddWish={onAddWish}
        onDeleteWish={onDeleteWish}
        onRedeemWish={onRedeemWish}
      />

      <div className="section-title">兌換獎勵 / 扣點紀錄</div>
      <ChildSwitch activeId={activeChild} onChange={setActiveChild} />

      <div className="mode-toggle" style={{ padding: '12px 0 0' }}>
        <button className={`mode-btn${mode === 'points' ? ' active' : ''}`} onClick={() => setMode('points')}>直接扣除點數</button>
        <button className={`mode-btn${mode === 'money' ? ' active' : ''}`} onClick={() => setMode('money')}>用欲換金額換算</button>
      </div>

      <div className="bonus-form" style={{ marginTop: 10 }}>
        <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        <input type="number" min="0.01" max="1000000" step="any" className="input" placeholder={mode === 'points' ? '欲扣除點數' : '欲兌換金額 ($)'} value={amount} onChange={(e) => setAmount(e.target.value)} />
        {mode === 'money' && amount && amountNumber !== null ? (
          <div className="convert-preview">= 將扣除 <b>{computedPoints}</b> 點（無條件進位）</div>
        ) : null}
        <input type="text" className="input" placeholder="原因，例如：買樂高玩具、換現金" value={reason} onChange={(e) => setReason(e.target.value)} />
        {formError && <div className="form-error">{formError}</div>}
        <button className="add-btn deduct-btn" onClick={submit}>＋ 確認兌換扣點</button>
      </div>

      <div className="section-title">兌換歷史紀錄</div>
      {sortedDeductions.length === 0 ? (
        <div className="empty-note">尚無兌換扣點紀錄</div>
      ) : (
        <div className="bonus-list">
          {sortedDeductions.map((d) => (
            <div className="bonus-row" key={d.id}>
              <div>
                <div className="bonus-reason">{d.reason}</div>
                <div className="bonus-meta">{dateLabel(d.date)}・{d.recordedBy}{d.mode === 'money' ? `・$${d.moneyAmount}` : ''}</div>
              </div>
              <div className="bonus-right">
                <span className="neg big">-{d.points}</span>
                <button className="icon-btn" onClick={() => {
                  if (confirmId === d.id) { onDeleteDeduction(activeChild, d.id); setConfirmId(null); }
                  else setConfirmId(d.id);
                }}>
                  {confirmId === d.id ? <span className="confirm-text">確定?</span> : '🗑'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------
   登入畫面
--------------------------------------------------------- */
function LoginView({ onSignedIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const apiKeyMissing = !FIREBASE_API_KEY;

  const submit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) { setError('請輸入電子郵件與密碼。'); return; }
    setSubmitting(true);
    setError('');
    try {
      const auth = await signInWithPassword(trimmedEmail, password);
      setPassword('');
      onSignedIn(auth);
    } catch (err) {
      setError((err && err.message) || '登入失敗，請再試一次。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <img className="login-logo" src="./modoball-score-icon.svg" alt="" width="64" height="64" aria-hidden="true" />
        <div className="login-title">多多 ＆ 球球記分本</div>
        <div className="login-subtitle">請用爸爸或媽媽的帳號登入</div>
        {apiKeyMissing && (
          <div className="login-config-warning">尚未設定 Firebase API Key，暫時無法登入。請先在 src/app.jsx 填入 FIREBASE_API_KEY。</div>
        )}
        <label className="login-field">電子郵件
          <input
            className="input"
            type="email"
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            autoCorrect="off"
            placeholder="name@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
          />
        </label>
        <label className="login-field">密碼
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            placeholder="請拍密碼"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
          />
        </label>
        {error && <div className="form-error login-error">{error}</div>}
        <button className="add-btn login-btn" type="submit" disabled={submitting || apiKeyMissing}>
          {submitting ? '登入中…' : '登入'}
        </button>
        <div className="login-note">登入後會保持登入狀態；換人使用時，請先登出再用自己的帳號登入。</div>
      </form>
    </div>
  );
}

/* ---------------------------------------------------------
   主程式
--------------------------------------------------------- */
function App() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({ duoduo: emptyChildData(), qiuqiu: emptyChildData() });
  const [dayTypeSettings, setDayTypeSettings] = useState(emptyDayTypeSettings());
  const [itemSettings, setItemSettings] = useState(emptyItemSettings());
  const [readOnly, setReadOnly] = useState(() => {
    try { return localStorage.getItem(LOCAL_READONLY_KEY) === '1'; } catch (e) { return false; }
  });
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [whoAmI, setWhoAmI] = useState(() => readWhoAmI());
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [pendingInfo, setPendingInfo] = useState([]); // [{key, queuedAt, error}]

  const [activeTab, setActiveTab] = useState('daily');
  useEffect(() => { if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0; }, [activeTab]);
  const [dailyMode, setDailyMode] = useState('single');
  const [activeChild, setActiveChild] = useState('duoduo');
  const [selectedDate, setSelectedDate] = useState(toDateStr(new Date()));
  const [weekMonday, setWeekMonday] = useState(toDateStr(getMonday(new Date())));
  const [baseScores, setBaseScores] = useState({ duoduo: 0, qiuqiu: 0 });
  const [baseScoreInputs, setBaseScoreInputs] = useState({ duoduo: '0', qiuqiu: '0' });
  const [exchangeRate, setExchangeRate] = useState(5);
  const [exchangeRateInput, setExchangeRateInput] = useState('5');
  const [authStatus, setAuthStatus] = useState('checking'); // checking | signed-out | signed-in
  const [authUser, setAuthUser] = useState(null);
  const applySignedInUser = (auth) => {
    setAuthUser(auth);
    const who = AUTH_ALLOWED_USERS[auth.uid];
    if (who) { writeWhoAmI(who); setWhoAmI(who); }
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
    refreshIdToken().catch(() => { /* 資料庫請求會再重試換 token */ });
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
      error: pendingErrors.current[key] || null,
    })));
  };
  const fetchVersion = useRef(0);
  const localMutationVersion = useRef(0);
  const markLocalMutation = () => { localMutationVersion.current += 1; };

  const hasPending = (key) => Object.prototype.hasOwnProperty.call(pendingWrites.current, key);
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
    const normalized = key === STORAGE_KEYS.duoduo || key === STORAGE_KEYS.qiuqiu
      ? normalizeChildData(value)
      : key === 'settings-items'
        ? normalizeItemSettings(value)
        : value;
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

  const fetchAll = async (isInitial) => {
    const requestVersion = ++fetchVersion.current;
    const mutationAtStart = localMutationVersion.current;
    const [dd, qq, settings, legacyOverrides, base, rate, items] = await Promise.all([
      dbGet(STORAGE_KEYS.duoduo, emptyChildData()),
      dbGet(STORAGE_KEYS.qiuqiu, emptyChildData()),
      dbGet('daytype-settings', null),
      dbGet('daytype-overrides', {}),
      dbGet('settings-base-score', { duoduo: 0, qiuqiu: 0 }),
      dbGet('settings-exchange-rate', 5),
      dbGet('settings-items', null),
    ]);
    if (requestVersion !== fetchVersion.current || mutationAtStart !== localMutationVersion.current) {
      if (isInitial) setLoading(false);
      return;
    }
    const anyError = [dd, qq, settings, legacyOverrides, base, rate, items].some((r) => r && r.__error);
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
    const rawBase = applyRemoteOrLocal('settings-base-score', base, { duoduo: 0, qiuqiu: 0 });
    const rawRate = applyRemoteOrLocal('settings-exchange-rate', rate, 5);
    const rawItems = applyRemoteOrLocal('settings-items', items, null);

    // pending snapshot 可能是舊格式，一律再 normalize（舊中文 key 對應 id、補 wishes）。
    setData({
      duoduo: normalizeChildData(rawDD),
      qiuqiu: normalizeChildData(rawQQ),
    });
    setDayTypeSettings(nextDayTypeSettings);
    setItemSettings(normalizeItemSettings(rawItems));
    const nextBaseScores = rawBase || { duoduo: 0, qiuqiu: 0 };
    setBaseScores(nextBaseScores);
    setBaseScoreInputs({
      duoduo: String(nextBaseScores.duoduo ?? 0),
      qiuqiu: String(nextBaseScores.qiuqiu ?? 0),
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
    const cachedBase = readLocalCache('settings-base-score', { duoduo: 0, qiuqiu: 0 });
    const cachedRate = readLocalCache('settings-exchange-rate', 5);
    const cachedItems = readLocalCache('settings-items', null);
    setData({
      duoduo: normalizeChildData(cachedDD),
      qiuqiu: normalizeChildData(cachedQQ),
    });
    setDayTypeSettings(initialDayTypeSettings);
    setItemSettings(normalizeItemSettings(cachedItems));
    const nextCachedBase = cachedBase || { duoduo: 0, qiuqiu: 0 };
    setBaseScores(nextCachedBase);
    setBaseScoreInputs({
      duoduo: String(nextCachedBase.duoduo ?? 0),
      qiuqiu: String(nextCachedBase.qiuqiu ?? 0),
    });
    const cachedRateNumber = finiteNumber(cachedRate);
    const nextCachedRate = cachedRateNumber !== null && cachedRateNumber > 0 ? cachedRateNumber : 5;
    setExchangeRate(nextCachedRate);
    setExchangeRateInput(String(nextCachedRate));
    refreshPendingInfo();
    retryPendingWritesRef.current?.();
    fetchAllRef.current?.(true);
    const interval = setInterval(() => { retryPendingWritesRef.current?.(); fetchAllRef.current?.(false); }, 15000);
    const onVisible = () => { if (document.visibilityState === 'visible') { retryPendingWritesRef.current?.(); fetchAllRef.current?.(false); } };
    const onOnline = () => { setSyncStatus('connecting'); retryPendingWritesRef.current?.(); fetchAllRef.current?.(false); };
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
        const nextPending = { ...pendingWrites.current };
        delete nextPending[key];
        pendingWrites.current = nextPending;
        writePendingWrites(nextPending);
      }
    } else {
      pendingErrors.current[key] = (result && result.error) || '送袂出去';
    }
    refreshPendingInfo();
    setSyncStatus(ok
      ? (Object.keys(pendingErrors.current).length ? 'error' : Object.keys(pendingWrites.current).length ? 'connecting' : 'ok')
      : 'error');
    return ok;
  };
  const flushPending = (key) => enqueueWrite(key, async () => {
    const pendingAtStart = pendingWrites.current[key];
    if (!pendingAtStart) return true;
    let result;
    if (pendingAtStart.type === 'patch') {
      const updates = pendingAtStart.updates;
      result = updates && typeof updates === 'object' && Object.keys(updates).length
        ? await dbPatch(updates)
        : { ok: false, error: '欲送的資料歹去矣' };
    } else if (pendingAtStart.value === undefined) {
      result = { ok: false, error: '欲送的資料歹去矣' };
    } else {
      result = await dbSet(key, pendingAtStart.value);
    }
    return finishPending(key, pendingAtStart, result);
  });
  const persist = (key, value) => {
    if (readOnly) return Promise.resolve(false);
    writeLocalCache(key, value);
    const previous = pendingWrites.current[key];
    pendingWrites.current = { ...pendingWrites.current, [key]: { type: 'put', value, snapshot: value, queuedAt: (previous && previous.queuedAt) || Date.now() } };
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
      [key]: { type: 'patch', updates: { ...previousUpdates, ...updates }, snapshot, queuedAt: (previous && previous.queuedAt) || Date.now() },
    };
    writePendingWrites(pendingWrites.current);
    refreshPendingInfo();
    return flushPending(key);
  };
  const retryPendingWrites = () => {
    Object.keys(pendingWrites.current).forEach((key) => {
      if (!writeQueues.current[key]) flushPending(key);
    });
  };
  const downloadPendingBackup = () => {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), pending: pendingWrites.current }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `modoballscore-pending-backup-${toDateStr(new Date())}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const discardPending = (key) => {
    if (readOnly) return;
    const label = PENDING_KEY_LABELS[key] || key;
    if (!window.confirm(`確定欲擲掉「${label}」這筆卡牢的資料？\n\n擲掉後畫面會以雲端的為準，這筆干焦佇這支手機的修改會消失。建議先按「下載備份」留一份。`)) return;
    const nextPending = { ...pendingWrites.current };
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
  const pathPart = (value) => encodeURIComponent(String(value));
  const childPath = (childId) => STORAGE_KEYS[childId];
  const persistDayTypeSettings = (next, childId, childSettings) => persistPatch('daytype-settings', next, {
    [`daytype-settings/${pathPart(childId)}`]: childSettings,
  });
  const persistBaseScores = (next, childId, value) => persistPatch('settings-base-score', next, {
    [`settings-base-score/${pathPart(childId)}`]: value,
  });
  const persistExchangeRate = (v) => persist('settings-exchange-rate', v);
  const persistItemSettings = (next, childId, childSettings) => persistPatch('settings-items', next, {
    [`settings-items/${pathPart(childId)}`]: childSettings,
  });

  const handleBaseScoreChange = (childId, value) => {
    if (readOnly) return;
    markLocalMutation();
    setBaseScoreInputs((prev) => ({ ...prev, [childId]: value }));
    if (!isCompleteNumberInput(value)) return;
    const val = finiteNumber(value);
    if (val === null || val < -1000000 || val > 1000000) return;
    setBaseScores((prev) => {
      const next = { ...prev, [childId]: val };
      persistBaseScores(next, childId, val);
      return next;
    });
  };
  const handleExchangeRateChange = (value) => {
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
    setData((prev) => {
      const childData = prev[childId] || emptyChildData();
      const existingDeductions = Array.isArray(childData.deductions) ? childData.deductions : [];
      const newDeduction = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...entry, recordedBy: whoAmI };
      const newChildData = { ...childData, deductions: [newDeduction, ...existingDeductions] };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/deductions/${pathPart(newDeduction.id)}`]: newDeduction,
      });
      return { ...prev, [childId]: newChildData };
    });
  };
  const handleDeleteDeduction = (childId, id) => {
    if (readOnly) return;
    markLocalMutation();
    setData((prev) => {
      const childData = prev[childId] || emptyChildData();
      const existingDeductions = Array.isArray(childData.deductions) ? childData.deductions : [];
      const newChildData = { ...childData, deductions: existingDeductions.filter((d) => d && d.id !== id) };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/deductions/${pathPart(id)}`]: null,
      });
      return { ...prev, [childId]: newChildData };
    });
  };

  const handleScoreChange = (childId, dateStr, item, grade) => {
    if (readOnly) return;
    markLocalMutation();
    setData((prev) => {
      const childData = prev[childId] || emptyChildData();
      const safeDays = childData.days || {};
      const existingDay = safeDays[dateStr] || { scores: {}, recordedBy: whoAmI };
      const newScores = { ...(existingDay.scores || {}) };
      
      if (grade) newScores[item] = grade; else delete newScores[item];
      
      const nextDays = { ...safeDays };
      if (Object.keys(newScores).length === 0) delete nextDays[dateStr];
      else nextDays[dateStr] = { scores: newScores, recordedBy: whoAmI };
      const newChildData = { ...childData, days: nextDays };
      const dayRoot = `${childPath(childId)}/days/${pathPart(dateStr)}`;
      const scoreUpdates = Object.keys(newScores).length === 0
        ? { [dayRoot]: null }
        : {
            [`${dayRoot}/scores/${pathPart(item)}`]: grade || null,
            [`${dayRoot}/recordedBy`]: whoAmI,
          };
      persistPatch(childPath(childId), newChildData, scoreUpdates);
      return { ...prev, [childId]: newChildData };
    });
  };

  const handleOverride = (childId, dateStr, val) => {
    if (readOnly) return;
    markLocalMutation();
    setDayTypeSettings((prev) => {
      const currentChild = prev?.[childId] || { overrides: {}, ranges: [] };
      const nextOverrides = { ...(currentChild.overrides || {}) };
      if (val === 'auto') delete nextOverrides[dateStr]; else nextOverrides[dateStr] = val;
      const nextChild = { ...currentChild, overrides: nextOverrides };
      const next = { ...prev, [childId]: nextChild };
      persistDayTypeSettings(next, childId, nextChild);
      return next;
    });
  };
  const handleAddDayTypeRange = (childId, range) => {
    if (readOnly) return;
    markLocalMutation();
    setDayTypeSettings((prev) => {
      const currentChild = prev?.[childId] || { overrides: {}, ranges: [] };
      const nextChild = { ...currentChild, ranges: [...(currentChild.ranges || []), range] };
      const next = { ...prev, [childId]: nextChild };
      persistDayTypeSettings(next, childId, nextChild);
      return next;
    });
  };
  const handleDeleteDayTypeRange = (childId, rangeId) => {
    if (readOnly) return;
    markLocalMutation();
    setDayTypeSettings((prev) => {
      const currentChild = prev?.[childId] || { overrides: {}, ranges: [] };
      const nextChild = { ...currentChild, ranges: (currentChild.ranges || []).filter((range) => range.id !== rangeId) };
      const next = { ...prev, [childId]: nextChild };
      persistDayTypeSettings(next, childId, nextChild);
      return next;
    });
  };

  const handleAddBonus = (childId, entry) => {
    if (readOnly) return;
    markLocalMutation();
    setData((prev) => {
      const childData = prev[childId] || emptyChildData();
      const existingBonuses = Array.isArray(childData.bonuses) ? childData.bonuses : [];
      const newBonus = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...entry, recordedBy: whoAmI };
      const newChildData = { ...childData, bonuses: [newBonus, ...existingBonuses] };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/bonuses/${pathPart(newBonus.id)}`]: newBonus,
      });
      return { ...prev, [childId]: newChildData };
    });
  };
  const handleDeleteBonus = (childId, id) => {
    if (readOnly) return;
    markLocalMutation();
    setData((prev) => {
      const childData = prev[childId] || emptyChildData();
      const existingBonuses = Array.isArray(childData.bonuses) ? childData.bonuses : [];
      const newChildData = { ...childData, bonuses: existingBonuses.filter((b) => b && b.id !== id) };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/bonuses/${pathPart(id)}`]: null,
      });
      return { ...prev, [childId]: newChildData };
    });
  };

  const handleWhoAmI = (v) => { if (readOnly) return; writeWhoAmI(v); setWhoAmI(v); };

  const handleAddWish = (childId, entry) => {
    if (readOnly) return;
    markLocalMutation();
    setData((prev) => {
      const childData = prev[childId] || emptyChildData();
      const existingWishes = Array.isArray(childData.wishes) ? childData.wishes : [];
      const newWish = { id: genId(), name: entry.name, price: entry.price, createdAt: Date.now(), who: whoAmI };
      const newChildData = { ...childData, wishes: [...existingWishes, newWish] };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/wishes/${pathPart(newWish.id)}`]: newWish,
      });
      return { ...prev, [childId]: newChildData };
    });
  };
  const handleDeleteWish = (childId, id) => {
    if (readOnly) return;
    markLocalMutation();
    setData((prev) => {
      const childData = prev[childId] || emptyChildData();
      const existingWishes = Array.isArray(childData.wishes) ? childData.wishes : [];
      const newChildData = { ...childData, wishes: existingWishes.filter((w) => w && w.id !== id) };
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/wishes/${pathPart(id)}`]: null,
      });
      return { ...prev, [childId]: newChildData };
    });
  };
  const handleRedeemWish = (childId, wish) => {
    if (readOnly) return;
    const needed = wishPointsNeeded(wish.price, exchangeRate);
    if (needed <= 0) return;
    const balance = allTimeTotalForChild(data?.[childId], baseScores?.[childId], dayTypeSettings?.[childId], itemSettings?.[childId]).total;
    const childName = CHILDREN.find((c) => c.id === childId)?.name || '';
    // 餘額不足仍可兌換（與既有扣點一致的故意設計），只在確認時提醒會變負分。
    const warning = needed > balance ? `\n\n注意：這馬賰 ${balance} 點，換了後會變做 ${balance - needed} 點（負分）。` : '';
    if (!window.confirm(`確定欲予${childName}換「${wish.name}」？\n會扣 ${needed} 點（$${Number(wish.price).toLocaleString()}）。${warning}`)) return;
    markLocalMutation();
    setData((prev) => {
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
        recordedBy: whoAmI,
      };
      const newChildData = {
        ...childData,
        deductions: [newDeduction, ...existingDeductions],
        wishes: existingWishes.filter((w) => w && w.id !== wish.id),
      };
      // 同一個 patch 同時新增扣點紀錄並刪除願望，避免只完成一半。
      persistPatch(childPath(childId), newChildData, {
        [`${childPath(childId)}/deductions/${pathPart(newDeduction.id)}`]: newDeduction,
        [`${childPath(childId)}/wishes/${pathPart(wish.id)}`]: null,
      });
      return { ...prev, [childId]: newChildData };
    });
  };

  const updateItemSettings = (childId, category, transform) => {
    if (readOnly) return;
    markLocalMutation();
    setItemSettings((prev) => {
      const currentChild = prev?.[childId] || cloneDefaultItems();
      const nextChild = { ...currentChild, [category]: transform(currentChild[category] || []) };
      const next = { ...prev, [childId]: nextChild };
      persistItemSettings(next, childId, nextChild);
      return next;
    });
  };
  const handleRenameItem = (childId, category, itemId, name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed) return;
    updateItemSettings(childId, category, (list) => list.map((item) => (item.id === itemId ? { ...item, name: trimmed } : item)));
  };
  const handleAddItem = (childId, category, name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed) return;
    updateItemSettings(childId, category, (list) => [...list, { id: `item-${genId()}`, name: trimmed }]);
  };
  const handleArchiveItem = (childId, category, itemId, archived) => {
    updateItemSettings(childId, category, (list) => list.map((item) => {
      if (item.id !== itemId) return item;
      const next = { ...item };
      if (archived) next.archived = true; else delete next.archived;
      return next;
    }));
  };

  const handleEnableReadOnly = () => {
    if (!window.confirm('欲開囡仔模式？\n\n開了後干焦會當看、袂當改；欲解除愛拍爸爸抑是媽媽的登入密碼。')) return;
    try { localStorage.setItem(LOCAL_READONLY_KEY, '1'); } catch (e) { /* 存不進去仍先唯讀本次 */ }
    setReadOnly(true);
  };
  const handleUnlock = async (e) => {
    e.preventDefault();
    if (unlocking) return;
    if (!authUser?.email) { setUnlockError('揣無登入帳號，請重新整理閣試。'); return; }
    if (!unlockPassword) { setUnlockError('請拍密碼。'); return; }
    setUnlocking(true);
    setUnlockError('');
    try {
      const auth = await signInWithPassword(authUser.email, unlockPassword);
      if (!AUTH_ALLOWED_USERS[auth.uid]) throw new Error('這个帳號無使用記分本的權限。');
      applySignedInUser(auth);
      try { localStorage.removeItem(LOCAL_READONLY_KEY); } catch (err) { /* 忽略 */ }
      setReadOnly(false);
      setUnlockPassword('');
      setUnlockOpen(false);
    } catch (err) {
      setUnlockError((err && err.message) || '密碼毋著，請閣試一擺。');
    } finally {
      setUnlocking(false);
    }
  };

  const handleSignedIn = (auth) => {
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
    setData({ duoduo: emptyChildData(), qiuqiu: emptyChildData() });
    setDayTypeSettings(emptyDayTypeSettings());
    setItemSettings(emptyItemSettings());
  };

  const activeChildMeta = CHILDREN.find((c) => c.id === activeChild) || CHILDREN[0];

  return (
    <div className={`app-root${readOnly ? ' readonly' : ''}`}>
      {authStatus === 'checking' ? (
        <div className="loading-screen">✨ 繽紛記分本載入中...</div>
      ) : authStatus === 'signed-out' ? (
        <LoginView onSignedIn={handleSignedIn} />
      ) : loading ? (
        <div className="loading-screen">✨ 繽紛記分本載入中...</div>
      ) : (
        <>
          <div className="header">
            <div className="header-brand">
              <img className="header-logo" src="./modoball-score-icon.svg" alt="" width="40" height="40" aria-hidden="true" />
              <div className="header-title"><span className="b">多多</span> ＆ <span className="r">球球</span> 記分本</div>
            </div>
            <div className="header-right">
              <div className={`sync-dot ${syncStatus}`} title={syncStatus === 'ok' ? '雲端同步正常' : syncStatus === 'error' ? '無法連線雲端資料庫' : '連線中...'} />
              {readOnly ? (
                <>
                  <span className="kid-mode-badge">🧒 囡仔模式</span>
                  <button className="logout-btn" onClick={() => { setUnlockError(''); setUnlockOpen(true); }}>開鎖</button>
                </>
              ) : (
                <>
                  <div className="whoami">
                    {['爸爸', '媽媽'].map((w) => (
                      <button key={w} className={whoAmI === w ? 'active' : ''} onClick={() => handleWhoAmI(w)}>{w}</button>
                    ))}
                  </div>
                  <button className="logout-btn" onClick={handleEnableReadOnly} title="開了後干焦會當看、袂當改，欲解除愛拍密碼">囡仔模式</button>
                  <button
                    className="logout-btn"
                    onClick={handleSignOut}
                    title={authUser && authUser.email ? `目前登入：${authUser.email}` : '登出'}
                  >登出</button>
                </>
              )}
            </div>
          </div>
          {syncStatus === 'error' && pendingInfo.length === 0 && (
            <div className="sync-error-banner">⚠️ 佮雲端同步失敗；資料先囥佇這支手機，網路好矣會家己閣試</div>
          )}
          {pendingInfo.some((p) => p.error || Date.now() - p.queuedAt > 20000) && (
            <div className="pending-banner">
              <div>⚠️ 有資料猶未送出去、卡牢咧（其他資料同步正常）：</div>
              {pendingInfo.filter((p) => p.error || Date.now() - p.queuedAt > 20000).map((p) => (
                <div className="pending-row" key={p.key}>
                  <span>{PENDING_KEY_LABELS[p.key] || p.key}{p.error ? `（${p.error}）` : '（送傷久矣）'}</span>
                  <button onClick={() => retryPendingWrites()}>閣試一擺</button>
                  <button onClick={downloadPendingBackup}>下載備份</button>
                  {!readOnly && <button className="danger" onClick={() => discardPending(p.key)}>擲掉這筆</button>}
                </div>
              ))}
            </div>
          )}

          <div className="main-scroll" ref={mainScrollRef}>
          {activeTab === 'daily' && (
            <>
              <ChildSwitch activeId={activeChild} onChange={setActiveChild} />
              <div className="mode-toggle">
                <button className={`mode-btn allow${dailyMode === 'single' ? ' active' : ''}`} onClick={() => setDailyMode('single')}>一工紀錄</button>
                <button className={`mode-btn allow${dailyMode === 'week' ? ' active' : ''}`} onClick={() => setDailyMode('week')}>規禮拜補登</button>
              </div>
              <div
                className={`child-theme ${activeChild}`}
                style={{ '--accent': activeChildMeta.color, '--accent-soft': activeChildMeta.soft, '--accent-dark': activeChildMeta.dark }}
              >
                {dailyMode === 'single' ? (
                  <DailyRecordView
                    childId={activeChild}
                    childData={data[activeChild]}
                    dayTypeSettings={dayTypeSettings}
                    itemSettings={itemSettings}
                    whoAmI={whoAmI}
                    onScoreChange={handleScoreChange}
                    onOverride={handleOverride}
                    onAddRange={handleAddDayTypeRange}
                    onDeleteRange={handleDeleteDayTypeRange}
                    selectedDate={selectedDate}
                    setSelectedDate={setSelectedDate}
                  />
                ) : (
                  <WeekCatchUpView
                    childId={activeChild}
                    childData={data[activeChild]}
                    dayTypeSettings={dayTypeSettings}
                    itemSettings={itemSettings}
                    onScoreChange={handleScoreChange}
                    weekMonday={weekMonday}
                    setWeekMonday={setWeekMonday}
                  />
                )}
              </div>
            </>
          )}

          {activeTab === 'summary' && (
            <SummaryView data={data} dayTypeSettings={dayTypeSettings} itemSettings={itemSettings} weekMonday={weekMonday} setWeekMonday={setWeekMonday} />
          )}

          {activeTab === 'bonus' && (
            <>
              <ChildSwitch activeId={activeChild} onChange={setActiveChild} />
              <div
                className={`child-theme ${activeChild}`}
                style={{ '--accent': activeChildMeta.color, '--accent-soft': activeChildMeta.soft, '--accent-dark': activeChildMeta.dark }}
              >
                <BonusView
                  childId={activeChild}
                  childData={data[activeChild]}
                  whoAmI={whoAmI}
                  onAdd={handleAddBonus}
                  onDelete={handleDeleteBonus}
                />
              </div>
            </>
          )}

          {activeTab === 'total' && (
            <TotalView
              data={data}
              baseScores={baseScores}
              baseScoreInputs={baseScoreInputs}
              exchangeRate={exchangeRate}
              exchangeRateInput={exchangeRateInput}
              onBaseScoreChange={handleBaseScoreChange}
              onExchangeRateChange={handleExchangeRateChange}
              activeChild={activeChild}
              setActiveChild={setActiveChild}
              onAddDeduction={handleAddDeduction}
              onDeleteDeduction={handleDeleteDeduction}
              dayTypeSettings={dayTypeSettings}
              itemSettings={itemSettings}
              onAddWish={handleAddWish}
              onDeleteWish={handleDeleteWish}
              onRedeemWish={handleRedeemWish}
              onRenameItem={handleRenameItem}
              onAddItem={handleAddItem}
              onArchiveItem={handleArchiveItem}
            />
          )}
          </div>

          {unlockOpen && (
            <div className="sheet-backdrop" onClick={() => { if (!unlocking) setUnlockOpen(false); }}>
              <form className="sheet unlock-sheet" onClick={(e) => e.stopPropagation()} onSubmit={handleUnlock}>
                <div className="sheet-header">
                  <div>
                    <div className="sheet-item">解除囡仔模式</div>
                    <div className="sheet-date">請拍{whoAmI}的登入密碼</div>
                  </div>
                  <button type="button" className="icon-btn" onClick={() => setUnlockOpen(false)}>✕</button>
                </div>
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  placeholder="請拍密碼"
                  value={unlockPassword}
                  onChange={(e) => setUnlockPassword(e.target.value)}
                  disabled={unlocking}
                  autoFocus
                />
                {unlockError && <div className="form-error" style={{ marginTop: 10 }}>{unlockError}</div>}
                <button className="add-btn" type="submit" disabled={unlocking} style={{ marginTop: 14, width: '100%' }}>
                  {unlocking ? '檢查中…' : '開鎖'}
                </button>
              </form>
            </div>
          )}

          <div className="bottom-nav">
            <button className={`nav-btn${activeTab === 'daily' ? ' active' : ''}`} onClick={() => setActiveTab('daily')}>
              <span className="nav-glyph">📅</span><span className="label">紀錄</span>
            </button>
            <button className={`nav-btn${activeTab === 'summary' ? ' active' : ''}`} onClick={() => setActiveTab('summary')}>
              <span className="nav-glyph">📊</span><span className="label">禮拜統整</span>
            </button>
            <button className={`nav-btn${activeTab === 'bonus' ? ' active' : ''}`} onClick={() => setActiveTab('bonus')}>
              <span className="nav-glyph">✍️</span><span className="label">加減分</span>
            </button>
            <button className={`nav-btn${activeTab === 'total' ? ' active' : ''}`} onClick={() => setActiveTab('total')}>
              <span className="nav-glyph">🏆</span><span className="label">總分</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);
