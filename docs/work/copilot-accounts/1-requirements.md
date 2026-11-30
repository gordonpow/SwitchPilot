# 需求：GitHub Copilot CLI 多帳號管理

日期：2026-11-18　狀態：已確認（2026-11-18）

> 使用者只有一個有 Copilot 的 GitHub 帳號：AC-4～AC-6 的實際切換無法以真實帳號實測，只用假資料與假程序測試，標為未實測（同 Codex 做法）。

## 目標

讓 SwitchPilot 也能管理多個 GitHub 帳號的 Copilot CLI 登入：一次看到所有帳號的每月 premium requests 額度，用完時自動換帳號並接續工作，並讓 dev-workflow 派工可以指定 Copilot。

## 使用者決定（2026-11-18）

- 範圍比照 Codex：多帳號 slot 與手動切換、額度顯示、用完自動切換、routing 派工。
- 只有一個帳號，切換部分照實測與推測實作，標為未實測。
- 同意以真實 token 對額度 API 發一次唯讀請求實測（結果見下）。

## 實測結果（Copilot CLI 1.0.113，2026-11-18）

- 安裝位置：`%LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe`（不在 PATH；`where copilot` 找不到）。程式本體解壓在 `%LOCALAPPDATA%\copilot\pkg\win32-x64\<版本>\`，會自動更新。
- 設定資料夾 `~/.copilot`（`COPILOT_HOME` 可覆寫）。`config.json` 開頭有 `//` 註解（不是嚴格 JSON），含 `loggedInUsers: [{host, login, kind}]`、`lastLoggedInUser: {host, login}`。
- token：Windows 認證管理員，target `https://github.com:<login>.copilot-cli`（另有一筆 `https://github.com:<login>:github.copilot-cli`，內容相同），blob 為 UTF-16 的 `gho_…`（40 字元）。OAuth token，不會過期、沒有 refresh token。
- 環境變數 `COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN` 會覆蓋已存的登入。
- 額度 API：`GET https://api.github.com/copilot_internal/user`，標頭 `Authorization: token <gho_…>`，回 200：
  - `copilot_plan`（`individual`）、`access_type_sku`（`free_educational_quota`）、`quota_reset_date_utc`（`2026-12-01T00:00:00.000Z`，每月 1 日）。
  - `quota_snapshots.premium_interactions`：`entitlement` 200、`remaining` 200、`percent_remaining` 100、`unlimited` false、`overage_permitted` false。`chat`／`completions` 為 `unlimited: true`。
  - 未公開介面（VS Code 擴充使用）。
- CLI 原生支援多帳號：`/user`（list／switch）、`/login`、`/logout`；`copilot login` 預設開瀏覽器（loopback callback），也有 `--device-code`。選帳號邏輯在原生程式碼，`lastLoggedInUser` 是否決定下次啟動的帳號**未實測**。
- 非互動：`copilot -p <prompt> -s --model <m> --no-ask-user --allow-tool <rule> --add-dir <dir> -C <dir>`；`--continue`／`--resume <id>` 接續。
- 額度用完的訊息（社群回報，未實測）：`You have exceeded your premium request allowance`、HTTP 429。

## 驗收條件

- **AC-1 帳號頁**：帳號頁新增「GitHub」分組，每個 Copilot 帳號一張卡片，顯示名稱、GitHub login、方案、使用中標籤、本月 premium requests 用量進度條（已用／總額、百分比、重置日）、資料更新時間；可切換、重新命名、刪除（確認對話框；使用中不可刪）。方案為無限時顯示「無限」，不畫進度條。
- **AC-2 新增帳號**：「儲存目前登入的 Copilot 帳號」把目前帳號（login＋token）存成 slot（同 host＋login 已存在時更新，不重複）；「新增帳號（瀏覽器登入）」以暫時的 `COPILOT_HOME` 執行 `copilot login`，完成後存成 slot，目前的 `~/.copilot/config.json` 不變。
- **AC-3 額度顯示**：所有 Copilot 帳號（含未使用中）的額度依現有輪詢間隔自動更新，也能手動重新整理；API 回 401 的卡片顯示「需要重新登入」。
- **AC-4 手動切換**：切換時確保目標帳號的 token 在認證管理員，並把 `~/.copilot/config.json` 的 `lastLoggedInUser` 設為目標帳號（`loggedInUsers` 缺少時補上），保留其他欄位與開頭註解。（未實測）
- **AC-5 執行中的 copilot**：切換時結束互動式 copilot，換帳號後在原 shell 注入 `copilot --continue`（同 Codex 的 restart 流程）。（未實測）
- **AC-6 自動切換**：使用中帳號 premium requests 用量達門檻（沿用「每週」門檻設定）時只通知一次；額度 API 回報 `remaining` 為 0 且不允許超額時，自動切到下一個還有額度的帳號並接續；沒有互動 copilot 時直接切換。每次自動切換在事件紀錄留下一筆。
- **AC-7 全部用完**：所有 Copilot 帳號都用完時不切換，顯示通知與最早重置時間。
- **AC-8 routing 派工**：`routing.json` 的項目可指定 `provider: "copilot"`、`model`；`switcher-run.cjs` 輪到 copilot 時依額度快取挑帳號，以 `COPILOT_GITHUB_TOKEN` 環境變數指定帳號執行 `copilot -p`（不改使用者的登入狀態），把最終回覆寫入 `--out`；額度用完換下一個帳號或下一項。「模型分工」畫面可選 Copilot。
- **AC-9 互不影響**：Copilot 的切換、輪詢與錯誤不改變 Claude、agy、Codex 的目前帳號與自動切換；未安裝 Copilot CLI 時 GitHub 分組顯示「未偵測到 Copilot CLI」，其他功能正常。

## 不做的範圍

- GitHub Enterprise（`--host`）、fine-grained PAT 登入、`gh` CLI 的登入。
- VS Code／JetBrains 的 Copilot 擴充、Copilot app。
- `COPILOT_GITHUB_TOKEN` 等環境變數已設定時的切換（偵測到就提示，不處理）。
- 修改 `~/.copilot/settings.json`、hooks、MCP 設定。
- macOS／Linux。

## 限制

- 介面文字一律加 i18n 鍵（`ui.ts`／`main.ts` 中英文）。
- 額度 API 走 main 注入的 Electron `net.fetch`；`switcher-run` 不做網路，只讀 GUI 寫的額度快取。
- token 不得出現在 log、事件紀錄、錯誤訊息；派工時只經由子程序環境變數傳遞。
- 寫檔用 `storage.writeJsonAtomic`；寫 `~/.copilot/config.json` 時保留開頭 `//` 註解，壞檔不得覆寫。
- 認證管理員讀寫沿用 `agycred.ps1` 的做法（PowerShell 5.1，註解只用英文）。
- 測試不得碰真實 `~/.copilot` 與認證管理員（新增 `SWITCHPILOT_COPILOT_HOME`，認證存取可注入），不得對真實 API 發請求。

## 待確認問題（需要第二個帳號）

- `lastLoggedInUser` 是否決定 CLI 下次啟動用的帳號；執行中的 copilot 是否會重讀（決定能否 live 切換）。
- 額度用完時 CLI 的實際錯誤字樣。
