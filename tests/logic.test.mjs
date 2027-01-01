// 從 src/app.jsx 擷取純函式原始碼來測，不需要瀏覽器環境。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'src', 'app.jsx'), 'utf8');

// 擷取 function 原始碼（以大括號配對找結尾）。
function grabFunction(name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `找不到 function ${name}`);
  // 先跳過參數列（預設參數可能含 {}），再找函式本體的 {
  let paren = 0;
  let open = -1;
  for (let i = src.indexOf('(', start); i < src.length; i++) {
    if (src[i] === '(') paren++;
    else if (src[i] === ')') {
      paren--;
      if (paren === 0) { open = src.indexOf('{', i); break; }
    }
  }
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`function ${name} 大括號不配對`);
}
// 擷取 const 宣告（到該行或區塊結尾的分號）。
function grabConst(name) {
  const start = src.indexOf(`const ${name} =`);
  assert.notEqual(start, -1, `找不到 const ${name}`);
  const rest = src.slice(start);
  const blockEnd = rest.search(/\n\];|\n\};|\n/);
  // 陣列/物件型 const 取到 ]; 或 };，單行 const 取到行尾。
  if (/=\s*[[{]/.test(rest.slice(0, 60))) {
    const end = rest.search(/\n\];|\n\};/);
    return rest.slice(0, end + 3);
  }
  return rest.slice(0, blockEnd + 1);
}

const prelude = [
  grabConst('DEFAULT_ITEMS'),
  grabConst('LEGACY_ITEM_NAME_TO_ID'),
  grabConst('ITEM_CATEGORIES'),
  grabConst('GRADES'),
  grabConst('GRADE_POINTS'),
  grabConst('pad'),
  grabConst('toDateStr'),
  grabConst('parseDateStr'),
  grabConst('addDays'),
  grabConst('getMonday'),
  grabConst('weekdayIdx'),
  ...[
    'finiteNumber',
    'decodeFirebaseKey',
    'normalizeCollection',
    'normalizeChildData',
    'cloneDefaultItems',
    'emptyItemSettings',
    'normalizeItemList',
    'normalizeItemSettings',
    'activeItems',
    'allItemsForChild',
    'itemCategoryOf',
    'applicableItemIds',
    'wishPointsNeeded',
    'getDayTypeInfo',
    'getDayType',
    'getWeekDateStrs',
    'emptyChildData',
    'dayScoreTotal',
    'allTimeTotalForChild',
    'weekTotalForChild',
    'itemWeekTotal',
  ].map(grabFunction),
].join('\n');

const api = new Function(
  `${prelude}\nreturn { normalizeChildData, normalizeItemSettings, emptyItemSettings, cloneDefaultItems, wishPointsNeeded, getMonday, toDateStr, addDays, getDayType, dayScoreTotal, allTimeTotalForChild, weekTotalForChild, itemWeekTotal };`,
)();

// 2027-01-04 是週一，2027-01-09 是週六。
const MONDAY = '2027-01-04';
const SATURDAY = '2027-01-09';

test('隱形分數：上課項目在假日不計入總分與週總分', () => {
  const childData = {
    days: {
      // 週六（假日）卻有上課項目 school=A(+3)，共同 wake=B(+1)，假日 math=A(+3)
      [SATURDAY]: { scores: { wake: 'B', school: 'A', math: 'A' } },
    },
    bonuses: [],
    deductions: [],
    wishes: [],
  };
  const items = api.cloneDefaultItems();
  const all = api.allTimeTotalForChild(childData, 0, { overrides: {}, ranges: [] }, items);
  assert.equal(all.itemScore, 1 + 3); // school 的 +3 不算
  const week = api.weekTotalForChild(childData, MONDAY, { overrides: {}, ranges: [] }, items);
  assert.equal(week.dailyTotal, 4);
  assert.equal(week.itemTotals.school, undefined);
  assert.equal(api.itemWeekTotal(childData, MONDAY, 'school', { overrides: {}, ranges: [] }, items), 0);
  assert.equal(api.itemWeekTotal(childData, MONDAY, 'math', { overrides: {}, ranges: [] }, items), 3);
});

test('改回上課日後，舊分數恢復計算（資料保留）', () => {
  const childData = {
    days: { [SATURDAY]: { scores: { wake: 'B', school: 'A', math: 'A' } } },
    bonuses: [],
    deductions: [],
    wishes: [],
  };
  const items = api.cloneDefaultItems();
  const asSchoolDay = { overrides: { [SATURDAY]: 'school' }, ranges: [] };
  const all = api.allTimeTotalForChild(childData, 0, asSchoolDay, items);
  assert.equal(all.itemScore, 1 + 3); // 改上課日：school 算、math 不算
  assert.equal(api.dayScoreTotal(childData.days[SATURDAY], SATURDAY, asSchoolDay, items), 4);
  assert.equal(api.itemWeekTotal(childData, MONDAY, 'school', asSchoolDay, items), 3);
});

test('封存項目歷史分數仍計入', () => {
  const items = api.cloneDefaultItems();
  items.common = items.common.map((i) => (i.id === 'wake' ? { ...i, archived: true } : i));
  const childData = {
    days: { [MONDAY]: { scores: { wake: 'A' } } },
    bonuses: [],
    deductions: [],
    wishes: [],
  };
  assert.equal(api.allTimeTotalForChild(childData, 0, {}, items).itemScore, 3);
});

test('舊中文 key 對應預設 id，新 key 優先', () => {
  const normalized = api.normalizeChildData({
    days: {
      [MONDAY]: { scores: { '起床': 'A', '學校表現': 'B', '收𨑨迌物仔': 'C' } },
      '2027-01-05': { scores: { '起床': 'E', wake: 'A' } },
    },
    bonuses: [],
    deductions: [],
  });
  assert.deepEqual(normalized.days[MONDAY].scores, { wake: 'A', school: 'B', tidy: 'C' });
  assert.equal(normalized.days['2027-01-05'].scores.wake, 'A');
  assert.deepEqual(normalized.wishes, []);
});

test('項目設定 normalize：缺值給預設、Firebase 數字 key 物件可讀', () => {
  const defaults = api.normalizeItemSettings(null);
  assert.equal(defaults.duoduo.common[0].id, 'wake');
  const custom = api.normalizeItemSettings({
    duoduo: { common: { 0: { id: 'wake', name: '起床囉' }, 1: { id: 'item-x', name: '練琴', archived: true } } },
  });
  assert.equal(custom.duoduo.common[0].name, '起床囉');
  assert.equal(custom.duoduo.common[1].archived, true);
  assert.equal(custom.duoduo.school[0].id, 'school'); // 缺的分類補預設
  assert.equal(custom.qiuqiu.holiday[0].id, 'math');
});

test('願望所需點數無條件進位', () => {
  assert.equal(api.wishPointsNeeded(100, 5), 20);
  assert.equal(api.wishPointsNeeded(101, 5), 21);
  assert.equal(api.wishPointsNeeded(1, 5), 1);
  assert.equal(api.wishPointsNeeded(0, 5), 0);
  assert.equal(api.wishPointsNeeded(100, 0), 0);
});

test('日期函式', () => {
  // 週日歸到前一個週一
  assert.equal(api.toDateStr(api.getMonday(new Date(2027, 0, 10))), '2027-01-04');
  assert.equal(api.toDateStr(api.getMonday(new Date(2027, 0, 4))), '2027-01-04');
  // 跨月
  assert.equal(api.toDateStr(api.addDays(new Date(2027, 0, 31), 1)), '2027-02-01');
  // 日型：週末假日、單日覆寫優先、區間其次
  assert.equal(api.getDayType(SATURDAY, {}), 'holiday');
  assert.equal(api.getDayType(MONDAY, {}), 'school');
  assert.equal(api.getDayType(SATURDAY, { overrides: { [SATURDAY]: 'school' }, ranges: [] }), 'school');
  assert.equal(
    api.getDayType(MONDAY, { overrides: {}, ranges: [{ id: 'r1', startDate: MONDAY, endDate: SATURDAY, type: 'holiday' }] }),
    'holiday',
  );
});
