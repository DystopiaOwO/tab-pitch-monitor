# Tab Pitch Monitor

[English](./README.md) | **繁體中文**

適用於 Chrome 的 Manifest V3 擴充功能，可在 Side Panel 即時偵測分頁音訊音高、繪製捲動曲線並匯出 CSV 紀錄。

## 核心功能

- **Side Panel 即時音高偵測**：點擊工具列圖示即可開啟 Chrome 側邊欄，透過 Offscreen Document（`offscreen.html`）搭配 YIN 演算法（`50 Hz – 2000 Hz`、`fftSize = 4096`，每 `50 ms` 取樣一次）進行音高偵測，並以短時穩定化器（連續 `2` 幀、最大跳動 `1` 半音、`clarity >= 0.7`）過濾單幀雜訊。
- **當前／記錄雙音高顯示與統計**：即時顯示當前音名、頻率（`Hz`）與音分偏移（`cents`），並統計最高音、最低音與紀錄筆數（每筆間隔至少 `100 ms`，單一分頁最多保留 `5000` 筆），同時於時間軸列表顯示最近 `100` 筆紀錄。
- **Canvas 即時捲動曲線**：使用 `C2 – C6` 音域刻度（MIDI `36 – 84`，參考線標示 `C2`、`C3`、`C4`、`C5`、`C6`）繪製最近 `30` 秒的捲動音高曲線；間隔超過 `0.6 s` 時自動斷開線段，並標示最新一點。
- **音樂類型濾波 Preset 與自訂微調**：內建 5 組情境 Preset（流行／樂團 Cover、吉他／鋼琴自彈自唱、清唱／男聲、清唱／女聲、純樂器獨奏）與可折疊進階微調滑桿（人聲中置提取、高通／低通截止頻率、中頻衰減、YIN／RMS／clarity 門檻與容錯幀數）。監聽中可熱切換並即時生效，設定自動保存於 `chrome.storage.local`。
- **`getDisplayMedia` 自動備援**：若目前分頁已取得 `activeTab` 授權則直接走 `tabCapture`；否則自動改用 `getDisplayMedia({ video: true, audio: true })` 擷取分頁音訊（立即停止視訊軌道，且不直通輸出至喇叭以避免回音），並對受限的瀏覽器／商店頁面提供明確引導。
- **原分頁聲音直通不靜音**：透過 `tabCapture` 監聽時，將擷取的 `MediaStreamAudioSourceNode` 同時連接至 `AnalyserNode` 與 `AudioContext.destination`，監聽期間原分頁仍會正常播放聲音。
- **分頁關閉自動清除暫存**：各分頁狀態與紀錄存放在 `chrome.storage.session`（`pitch_session_<tabId>`），當分頁關閉（`chrome.tabs.onRemoved`）時會停止該分頁擷取（若監聽中），並自動清除記憶體與暫存中的資料。
- **一鍵匯出 CSV**：將當前分頁已記錄的音高資料匯出為可下載的 CSV 檔案（`pitch-log-tab-<tabId>-<timestamp>.csv`）。

## 快速安裝與 Chrome 載入步驟

### 方式一：從 GitHub Releases 下載 ZIP 安裝（免開發環境）

1. 前往 [GitHub Releases](https://github.com/DystopiaOwO/tab-pitch-monitor/releases/latest) 下載最新的 `tab-pitch-monitor-v*.zip` 並解壓縮（確認 `manifest.json` 位於解壓縮資料夾根目錄）。
2. 在 Chrome 開啟 `chrome://extensions`，並開啟右上角的「**開發人員模式**」。
3. 點擊「**載入未封裝項目**」，選擇剛解壓縮的資料夾即可使用。

### 方式二：從原始碼建置

事前需求：Node.js 與 [pnpm](https://pnpm.io/)。

```bash
pnpm install
pnpm build
```

1. 在 Chrome 開啟 `chrome://extensions`。
2. 開啟右上角的「**開發人員模式**」。
3. 點擊「**載入未封裝項目**」，選擇建置產生的 `dist/` 資料夾。

## 使用方式

1. 切換到正在播放音訊的分頁（例如音樂或人聲影片）。
2. 點擊工具列上的 **Tab Pitch Monitor** 圖示開啟 Side Panel。
3. 點擊「**開始監聽**」開始擷取當前分頁音訊。同一時間僅會監聽一個分頁；在另一分頁開始監聽時會自動停止原本的擷取。
4. 即可在面板中檢視即時音高、最高音／最低音／筆數統計、`C2 – C6` 捲動曲線與時間軸列表。
5. 點擊「**停止監聽**」可暫停擷取、「**清空**」可重置當前分頁紀錄，或點擊「**匯出 CSV**」下載紀錄檔。

## CSV 匯出格式

匯出的 CSV 欄位定義如下：

- `timestamp`：ISO 8601 UTC 時間戳記
- `elapsed_sec`：自開始監聽起經過的秒數（小數點後 2 位）
- `note`：音名（例如 `A4`、`C#5`）
- `midi`：四捨五入後的 MIDI 音高編號
- `frequency_hz`：偵測頻率，單位 Hz（小數點後 2 位）

範例：

```csv
timestamp,elapsed_sec,note,midi,frequency_hz
2026-12-20T08:00:00.000Z,0.00,C3,48,130.81
2026-12-20T08:00:00.400Z,0.40,E3,52,164.81
2026-12-20T08:00:00.800Z,0.80,G3,55,196.00
2026-12-20T08:00:01.200Z,1.20,C4,60,261.63
2026-12-20T08:00:02.000Z,2.00,A4,69,440.00
```

## 開發指令

```bash
pnpm install     # 安裝依賴
pnpm dev         # 啟動 Vite 開發伺服器（加上 ?demo=1 可預覽模擬資料）
pnpm typecheck   # 執行 TypeScript 型別檢查（tsc --noEmit）
pnpm test        # 執行 Vitest 單元測試
pnpm build       # 建置擴充功能至 dist/
```

## 模組架構概覽

```text
.
├── public/
│   └── manifest.json        # Chrome Manifest V3 設定檔
├── src/
│   ├── core/                # 音高偵測、音名轉換、穩定化、Session 統計與 CSV 匯出邏輯
│   │   ├── note.ts
│   │   ├── session.ts
│   │   ├── stabilizer.ts
│   │   ├── types.ts
│   │   └── yin.ts
│   ├── audio/               # 分頁音訊串流擷取與 Web Audio 直通分析
│   │   └── capture.ts
│   ├── ui/                  # Side Panel 介面控制、樣式與 Canvas 捲動曲線圖
│   │   ├── chart.ts
│   │   ├── sidepanel.css
│   │   └── sidepanel.ts
│   └── extension/           # MV3 Service Worker、Offscreen Document 與訊息型別
│       ├── background.ts
│       ├── messages.ts
│       └── offscreen.ts
├── tests/
│   └── pitch.test.ts        # Vitest 單元測試
├── offscreen.html           # Offscreen Document 入口
└── sidepanel.html           # Side Panel 入口
```

## 權限說明

對照 [`public/manifest.json`](./public/manifest.json)：

| 權限 | 用途 |
| --- | --- |
| `tabCapture` | 透過 `chrome.tabCapture.getMediaStreamId` 取得目標分頁音訊串流 ID。 |
| `sidePanel` | 在 Chrome 側邊欄開啟並顯示監聽介面。 |
| `offscreen` | 建立 `offscreen.html`，於 Manifest V3 環境下擷取並分析分頁音訊。 |
| `storage` | 使用 `chrome.storage.session` 暫存各分頁的監聽狀態與音高紀錄。 |
| `tabs` | 查詢目前分頁，並監聽分頁切換與關閉事件（`onActivated`、`onRemoved`）以同步狀態與清除已關閉分頁的暫存。 |
| `activeTab` | 配合使用者點擊操作取得目前分頁的暫時存取權限。 |

## 授權

[MIT](./LICENSE) © 2026 DystopiaOwO
