# 居服員空檔名片產生與彙整系統（believe-work）

純前端靜態網頁應用，提供 **居服員 PNG 空檔名片產生（含時段重疊偵測提醒）** 與 **PNG / CSV 批次彙整匯出 Excel** 功能，免設定任何 API 金鑰即可透過 GitHub Pages 直接部署上線。

- **線上網站（GitHub Pages）**：`https://believework.github.io/believe-work/`

---

## 主要功能

1. **空檔名片產生與時段重疊提醒**
   - 支援固定星期／特定日期排程、前案結束與後續開始時間（含「無後續行程」選項）及可接案行政區複選。
   - **時段重疊即時提醒**：同一星期或同一日期若出現時間區間重疊（例如皆選星期一，時段 1 後續開始為 `14:20`、時段 2 前案結束為 `14:05`），編輯當下即會跳出提醒並在卡片內標示衝突明細；下載 PNG 或匯出 CSV 時亦會再次彈出確認視窗。
   - **特質標籤完全自訂**：初始標籤與自訂標籤皆支援勾選、編輯、刪除，變更會自動儲存在本機瀏覽器，並提供「還原預設標籤」按鈕。
   - 產出 1200px 高解析度 PNG 名片（靜默內嵌 PNG Metadata 供系統批次讀取），並支援一鍵複製純文字摘要。
2. **上傳名片彙整 Excel / CSV**
   - 支援拖曳或批次選取多張本系統產出的原始 `.png` 名片檔與標準 `.csv` 檔。
   - 提供姓名／單位／電話搜尋、特質標籤、可接區域、固定星期與特定日期多條件篩選。
   - 一鍵匯出包含「人員總表」與「空檔明細」雙工作表的 `.xlsx` Excel 檔或 `.csv` 檔。

---

## 環境需求

- **Node.js**：`>= 20.0.0`（本機驗證版本：`v26.15.1` LTS；GitHub Actions 使用 Node `22`）
- **npm**：隨 Node.js 一併安裝
- **Git**：用於版本控制與推送至 GitHub

---

## 本機安裝與啟動

### 1. 取得專案並安裝相依套件

```bash
git clone https://github.com/believework/believe-work.git
cd believe-work
npm install
```

> 若在 Windows PowerShell 遇到執行原則限制（`npm.ps1 cannot be loaded`），可改用 `npm.cmd install` 與 `npm.cmd run dev`。

### 2. 常用指令

| 指令 | 說明 |
| --- | --- |
| `npm run dev` | 啟動 Vite 本機開發伺服器（預設 `http://localhost:3000`） |
| `npm run lint` | 執行 TypeScript 型別檢查（`tsc --noEmit`） |
| `npm run build` | 建置正式環境靜態檔案至 `dist/` |
| `npm run preview` | 預覽 `dist/` 正式建置結果 |
| `npm run clean` | 跨平台清除 `dist/` 建置目錄 |

---

## GitHub Actions 自動部署上線（GitHub Pages）

本專案已於 `.github/workflows/deploy.yml` 建立自動化 CI/CD 流程：每次推送至 `main` 分支（或手動觸發 `workflow_dispatch`）時，將自動執行：

1. `npm ci` 安裝鎖定版本套件
2. `npm run lint` 執行 TypeScript 型別檢查（失敗即中止部署）
3. `npm run build` 建置靜態資源（自動帶入 `VITE_BASE_PATH=/believe-work/` 與 `.nojekyll`）
4. 使用官方 `actions/deploy-pages@v4` 發佈至 GitHub Pages

### 首次上線設定步驟

1. **將程式碼提交並推送到 GitHub `main` 分支**：
   ```bash
   git add .
   git commit -m "feat: refine caregiver card editor and configure GitHub Pages deployment"
   git push origin main
   ```
2. **啟用 GitHub Pages（GitHub Actions 模式）**：
   - 前往 GitHub 儲存庫頁面 → **Settings** → **Pages**
   - 在 **Build and deployment → Source** 選擇 **GitHub Actions**
3. **確認部署結果**：
   - 前往儲存庫 **Actions** 分頁，查看 `Deploy to GitHub Pages` 工作流程狀態（亦可點選 **Run workflow** 手動重新部署）。
   - 部署完成後即可透過 `https://believework.github.io/believe-work/` 開啟網站。

---

## 工程設定與操作紀錄

### 1. `package.json` 精簡與依賴管理
- 修正專案名稱為 `believe-work`，移除原範本及已停用功能（XR/3D、QR Code、Google Maps、Express / Gemini AI 後端）之所有無關套件，僅保留前端核心相依 `xlsx` 與建置工具（`vite`、`tailwindcss`、`typescript`）。
- 改用跨平台 Node.js 指令實作 `clean` 腳本，修正 `rm -rf dist` 在 Windows 無法執行的問題。
- 產生 `package-lock.json` 並移除過時的 `bun.lock`，確保本機與 GitHub Actions 的 `npm ci` 依賴一致。

### 2. 功能調整紀錄
- **時段重疊提醒**：於 `src/services/cardCodec.ts` 新增 `detectSlotOverlaps()`，檢查同星期、同特定日期及固定星期與特定日期之間的時間區間衝突，並在 `src/ui/appController.ts` 提供即時 Toast 提醒、時段卡片警告框與匯出確認視窗。
- **移除雙軌 QR Code 數位名片區塊**：移除 `qrcode-generator`、`jsqr`、`lz-string` 與名片底部 QR Code 區塊，保留精簡的製表時間頁尾與 PNG Metadata 匯入能力。
- **移除地圖路線與即時情報**：移除第 3 分頁、`mapsService.ts`、`aiService.ts` 與 `server.ts`，改為純靜態網頁架構。
- **初始特質標籤可編輯與刪除**：改以 `localStorage`（`caregiver_available_tags_v2`）儲存完整標籤清單，初始標籤與自訂標籤皆可直接編輯或刪除，並提供一鍵還原預設標籤。

### 3. `.gitignore` 防護規則
- 排除 `node_modules/`、`dist/`、`build/`、`.vite/`、`coverage/`
- 排除 `.env`、`.env.*`（保留 `.env.example`）與各類私鑰／憑證檔
- 排除 `.gmp_cache/`（並自 Git 索引解除追蹤）、暫存檔與系統／IDE 檔
- 排除 `居服員空檔彙整_*.xlsx`、`居服員空檔彙整_*.csv` 以避免測試匯出之個資報表誤傳至公開儲存庫

---

## 專案結構

```text
believe-work/
├── .github/
│   └── workflows/
│       └── deploy.yml        # GitHub Actions 自動建置並部署至 GitHub Pages
├── src/
│   ├── services/
│   │   ├── cardCodec.ts      # 時段驗證、重疊偵測與 PNG Metadata 讀寫
│   │   ├── cardRenderer.ts   # Canvas 高解析度名片繪製引擎
│   │   └── csvExcel.ts       # CSV / Excel 匯入與匯出
│   ├── ui/
│   │   └── appController.ts  # 主介面互動邏輯（產出名片／批次彙整）
│   ├── constants.ts          # 行政區、預設標籤與常數定義
│   ├── index.css             # Tailwind CSS v4 樣式入口
│   ├── index.ts              # 前端進入點
│   └── types.ts              # TypeScript 型別定義
├── index.html                # Vite HTML 入口
├── vite.config.ts            # Vite 設定（支援動態 base 路徑）
├── tsconfig.json             # TypeScript 編譯設定
├── package.json              # 專案套件與指令定義
├── package-lock.json         # npm 鎖定檔（供 CI npm ci 使用）
├── .env.example              # 環境變數說明範本
├── .gitignore                # Git 排除規則
└── README.md                 # 專案說明與部署指南
```
