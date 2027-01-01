# 多多與球球記分本

給多多、球球兩兄弟的每日行為記分本：每日 A–E 評分（A +3、B +1、C 0、D −1、E −2）、
整週補登、週統整與趨勢、額外加減分、累計總分換零用金、願望清單。
爸爸、媽媽各用自己的帳號登入，資料即時同步到兩支手機。

線上版：https://yzhsage.github.io/modoballscore/

## 開發方式

原始碼是 `src/app.jsx`（React 18 UMD + JSX），**不要直接改 `app.js`**。
改完原始碼後預先編譯，瀏覽器不再即時轉譯：

```bash
npm install
npm run build   # src/app.jsx -> app.js
npm test        # 純函式邏輯測試（tests/logic.test.mjs）
```

部署就是把整個目錄推上 GitHub Pages（`index.html` + `app.js` + `sw.js` + 圖示）。
`sw.js` 是 service worker：導覽與程式 network-first（永遠拿最新版）、圖示 cache-first，
離線也能開殼看本機快取。

## 登入與資料庫存取控制

用 Firebase Authentication 的電子郵件／密碼登入，只有爸爸與媽媽兩個帳號
（UID 白名單寫在 `src/app.jsx` 的 `AUTH_ALLOWED_USERS`）能進入；
資料庫請求帶 ID token，未登入不讀寫。登入狀態保存在裝置上
（refresh token 存 localStorage），ID token 過期自動換新；頁首有「登出」按鈕。

Firebase Web `apiKey` 寫在 `src/app.jsx` 的 `FIREBASE_API_KEY`，
它是公開的專案識別碼、不是密碼；真正的存取控制靠 Realtime Database 規則
（repo 根目錄 `firebase.rules.json`，只允許爸爸、媽媽兩個 UID 讀寫根節點，
新資料 key 自動涵蓋，不需改規則）。

首次啟用順序（順序很重要，不要先套規則，否則舊版會立刻讀不到資料）：

1. 填入 `FIREBASE_API_KEY` 後部署新版。
2. 爸爸、媽媽各登入一次，確認能正常讀寫、同步。
3. 最後才到 Firebase 主控台 Realtime Database「規則」頁籤貼上
   `firebase.rules.json` 並發布。
4. 發布後再各登入一次確認同步正常，未登入只會看到登入畫面。

## 資料結構（Firebase Realtime Database）

| key | 內容 |
|---|---|
| `records-duoduo` / `records-qiuqiu` | 每名小孩的 `days`（每日分數，`scores` 以項目 id 為 key）、`bonuses`（加減分）、`deductions`（兌換扣點）、`wishes`（願望清單） |
| `daytype-settings` | 每名小孩的上課／假日單日覆寫與日期區間 |
| `daytype-overrides` | 舊版共用日型覆寫，只讀取遷移、不再寫入 |
| `settings-base-score` | 每名小孩起始底分 |
| `settings-exchange-rate` | 兌換匯率（1 點 = 幾元，預設 5） |
| `settings-items` | 每名小孩自訂評分項目 `{duoduo:{common,school,holiday},qiuqiu:{...}}`，項目 `{id,name,archived?}` |

舊版分數以中文項目名稱為 key（例如 `起床`），讀取時自動對應成預設項目 id
（`wake`、`lunch`、`nap`、`tidy`、`dinner`、`bath`、`sleep`、
`school`、`homework`、`bag`、`math`、`language`、`behavior`）；
新分數一律以 id 儲存，所以改項目名稱不影響歷史分數。

## 同步機制

- 每 15 秒同步一次，讀取用 Firebase ETag 條件請求（`If-None-Match`），
  雲端沒變回 304、不下載內容；寫入成功後失效對應 key 的 ETag。
- 寫入先進本機 pending 佇列（localStorage）再送出，斷網或失敗自動重試；
  卡住時畫面橫幅顯示哪一筆、什麼原因，可下載備份後放棄該筆。
- 本機快取讓離線時仍可看資料。

## 功能備註

- **日型與計分**：統計只算當日日型適用的項目（共同 + 上課或假日其一）。
  某天改日型後，不適用項目的舊分數保留但不計入，改回來就恢復計算。
- **自訂項目**：總分頁「調整匯率 / 起始初始分數」設定區內可改名、新增、封存／還原
  每名小孩三個分類的項目。封存項目不出現在每日／週補登，歷史分數仍計入總分與統計。
- **願望清單**：總分頁每名小孩卡片下，價格（新台幣）換算所需點數（無條件進位），
  顯示進度條；兌換時同一個 patch 新增扣點紀錄（原因「兌換：名稱」）並刪除願望。
  餘額不足仍可兌換變負分（與既有扣點一致的故意設計），確認對話框會提醒。
- **小孩唯讀模式**：頁首「小孩模式」開啟後只能看、不能改（切換小孩、分頁、日期導覽可用），
  重開 app 仍唯讀；按「解鎖」輸入爸爸或媽媽的登入密碼驗證後解除。
- **日期規則**：單日覆寫優先，其次日期區間，最後平日上課／週末假日的自動判斷；
  區間重疊時後新增的優先。兩名小孩各自獨立設定。

## 圖示

`modoball-score-icon.svg` 為主要向量圖示，另有 180／192／512 PNG 與
`manifest.webmanifest` 供 iOS／Android 加入主畫面。第一次重新安裝前，
先移除手機桌面上的舊捷徑再重新加入，手機通常會快取舊圖示。
