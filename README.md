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
