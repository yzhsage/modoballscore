# 多多與球球記分本：圖示與手機 App 顯示修正

## 檢查結果

原始 `index.html` 的頁首只有一個以 emoji 文字組成的 inline SVG favicon：

```html
<link rel="icon" href="data:image/svg+xml,...🏆...</svg>" />
```

這個設定只能處理瀏覽器分頁圖示，沒有提供 `apple-touch-icon`、Web App Manifest 或 Android 安裝捷徑所需的 PNG 圖示。不同手機瀏覽器／WebView 對 emoji 字型與 data URI SVG 的支援也不一致，因此加入手機桌面時可能顯示預設圖示、空白圖示或不正確的圖示。

原始程式也沒有在頁首實際放置圖片；頁首標題是文字與 emoji。修正版已把新的 SVG 放到頁首，並保留文字標題，讓標題與桌面圖示使用同一個視覺識別。另已加入手機版兩列頁首排版：第一列放圖示與標題，第二列放同步狀態及「爸爸／媽媽」切換器，避免窄螢幕下元件互相遮蓋。

## 已產生的資產

| 檔案 | 用途 |
|---|---|
| `modoball-score-icon.svg` | 主要向量圖示；可作為頁首圖片與瀏覽器 SVG favicon |
| `modoball-score-icon-180.png` | iOS `apple-touch-icon` 備援 |
| `modoball-score-icon-192.png` | Android／PWA 常用圖示尺寸 |
| `modoball-score-icon-512.png` | Android／PWA 高解析度圖示尺寸 |
| `manifest.webmanifest` | PWA 名稱、啟動畫面色彩、standalone 模式與圖示宣告 |
| `index-fixed.html` | 已接入圖示與 PWA 設定的完整 HTML 修正版 |

## 使用方式

將上述檔案放在同一個網站根目錄，使用 `index-fixed.html` 取代原本的 `index.html`，或把修正版中的 head 標籤、頁首 `header-brand` 結構與對應 CSS 合併回原檔。網站必須透過 HTTPS 或 localhost 提供，手機才會正常讀取 PWA 安裝相關資源。

若只想使用主要 SVG，頁首圖片可使用：

```html
<img src="./modoball-score-icon.svg" alt="" width="40" height="40" aria-hidden="true">
```

修正版已額外加入：

```html
<link rel="icon" type="image/svg+xml" href="./modoball-score-icon.svg">
<link rel="icon" type="image/png" sizes="512x512" href="./modoball-score-icon-512.png">
<link rel="apple-touch-icon" sizes="180x180" href="./modoball-score-icon-180.png">
<link rel="manifest" href="./manifest.webmanifest">
```

第一次重新安裝前，請先移除手機桌面上的舊捷徑，再重新整理網站並重新加入主畫面；手機通常會快取舊圖示。


## 日期規則功能

多多與球球現在各自擁有獨立的日期設定。請先在「多多／球球」切換器選擇要設定的孩子，再於單日日期下方點擊「上課日／假日」按鈕，選擇「設定日期區間」。輸入開始日期與結束日期後，可將整段設為假日或上課日，並可新增多段規則。

日期判斷的優先順序是：單日覆寫最高，其次是日期區間，最後才是原本依星期一至星期五為上課日、週六日為假日的自動判斷。若日期區間重疊，後新增的區間優先。週補登畫面也會依目前孩子自己的日期規則顯示上課／假日特別項目。

原本舊版共用的 `daytype-overrides` 資料仍可讀取。第一次使用新版日期設定時，舊有單日設定會分別複製到多多與球球作為初始值；之後兩位孩子的修改會寫入新的 `daytype-settings`，彼此不再連動。

建議的寒暑假設定方式是：例如先在球球的日期區間設定中新增 `2026-07-01` 至 `2026-08-31` 為假日，再新增實際需要上課的幾週為上課日。因為後新增的重疊區間優先，所以假期中的上課週會自動顯示上課特別項目；多多則可依自己的實際作息另行設定。

## 登入與資料庫存取控制

記分本已改為需要登入：用 Firebase Authentication 的電子郵件／密碼登入，
只有爸爸與媽媽兩個帳號（UID 白名單寫在 `index.html` 的 `AUTH_ALLOWED_USERS`）
能進入；資料庫請求會帶 ID token，未登入不會讀寫資料庫。
登入狀態保存在裝置上（refresh token 存 localStorage），ID token 過期會自動換新；
頁首有「登出」按鈕，換人使用時請先登出。

啟用順序（順序很重要，不要先套規則，否則舊版會立刻讀不到資料）：

1. 到 Firebase 主控台「專案設定 → 一般 → 您的應用程式」查看 Web 應用程式的
   `apiKey`（若專案還沒有 Web 應用程式，先新增一個），填入 `index.html` 的
   `FIREBASE_API_KEY` 常數。apiKey 是公開的專案識別碼、不是密碼。
2. 部署新版 `index.html`，用爸爸與媽媽的帳號各登入一次，確認能正常讀寫、同步。
3. 最後才到 Firebase 主控台 Realtime Database「規則」頁籤，貼上 repo 根目錄
   `firebase.rules.json` 的內容並發布。規則只允許爸爸、媽媽兩個 UID 讀寫，
   其餘（含未登入）全拒。
4. 發布規則後再各登入一次確認同步正常，並確認未登入時只會看到登入畫面。
