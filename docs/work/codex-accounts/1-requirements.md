# 需求：Codex（OpenAI Codex CLI）多帳號管理

日期：2026-11-16　狀態：已確認（2026-11-17，使用者選「全部做，切換部分未實測」）

> 使用者只有一個 ChatGPT 帳號：AC-4～AC-6 與非使用中帳號的 token refresh 無法以真實帳號實測，只用假資料與假程序測試；AC-5 預設走 restart（結束 codex 後 `codex resume <id>`），live 模式等有第二個帳號實測後再評估。

## 目標

讓 SwitchPilot 也能管理多個 ChatGPT 訂閱帳號的 Codex CLI 登入：一次看到所有帳號的 5 小時／每週額度，額度用完時自動換帳號並接續工作，並讓 dev-workflow 派工可以指定 Codex。

## 使用者決定（2026-11-16）

- 第一期範圍：多帳號 slot 與手動切換、額度顯示、額度用完自動切換、加入 routing 派工。
- 只支援 ChatGPT 訂閱登入（`auth_mode: "chatgpt"`），不支援 API key。
- 一次只做一家；Copilot 之後另開。

## 實測結果（codex-cli 0.169.0，2026-11-16）

- 登入檔 `~/.codex/auth.json`：`auth_mode`、`OPENAI_API_KEY`（null）、`tokens{id_token, access_token, refresh_token, oauth_provenance{issuer, client_id}, login_owner_id, account_id}`、`last_refresh`。同目錄有 `auth.json.lock`、`auth.lock`。
- `id_token` claims：`email`、`name`、`https://api.openai.com/auth.{chatgpt_account_id, chatgpt_plan_type, chatgpt_user_id, chatgpt_subscription_active_until …}`，可取得帳號識別與方案（例：`plus`）。
- 用量 API：`GET https://chatgpt.com/backend-api/wham/usage`，標頭 `Authorization: Bearer <access_token>`、`ChatGPT-Account-Id: <account_id>`，回傳 200：
  - `rate_limit.primary_window`（`limit_window_seconds: 18000`，5 小時）與 `secondary_window`（`604800`，每週），各含 `used_percent`、`reset_at`（epoch 秒）、`reset_after_seconds`。
  - `rate_limit.allowed`、`rate_limit.limit_reached`、`rate_limit_reached_type`、`credits`、`plan_type`、`email`。
  - 未公開介面（codex 執行檔內的字串 `/wham/usage`）。
- 額度用完的錯誤字樣（執行檔字串）：`usage_limit_reached`、`rate_limit_exceeded`、`UsageLimitReached`。
- 程序結構：`codex.js`（node）→ `codex.exe`（TUI）→ 背景 `app-server`（`~/.codex/packages/app-server-daemon/…`，`--listen unix://`）與 `pid-update-loop`。TUI 預設連到共用的 app-server，登入狀態可能由它持有。
- 接續：`codex resume <id>`／`codex resume --last`；session 紀錄在 `~/.codex/state_5.sqlite` 的 `threads`（`rollout_path`、`cwd`）。

## 驗收條件

- **AC-1 帳號頁**：帳號頁新增「OpenAI」分組，每個 Codex 帳號一張卡片，顯示名稱、email、方案、使用中標籤、5 小時與每週用量進度條（百分比與重置時間）、資料更新時間；可切換、重新命名、刪除（確認對話框；使用中不可刪）。
- **AC-2 新增帳號**：「儲存目前登入的 Codex 帳號」把 `auth.json` 存成新 slot（同一個 `account_id` 已存在時更新該 slot，不重複新增）；「新增帳號（瀏覽器登入）」完成後，目前的 Codex 登入維持不變。
- **AC-3 額度顯示**：所有 Codex 帳號（含未使用中）的用量依現有輪詢間隔自動更新，也能手動重新整理；未使用中帳號 token 快過期時自動 refresh 並存回；refresh 失敗的卡片顯示「需要重新登入」。使用中帳號不由本程式 refresh。
- **AC-4 手動切換**：切換前先把目前 `auth.json` 存回對應 slot，再替換成目標帳號；切換後 `codex login status`（或等效檢查）顯示為目標帳號。
- **AC-5 執行中的 codex**：切換後，執行中的 codex 改用新帳號繼續工作（依實測結果：自動重讀則只換檔；否則結束後以 `codex resume <id>` 在原視窗或新分頁接續）。
- **AC-6 自動切換**：Codex 使用中帳號的 5 小時或每週用量達門檻（沿用現有兩個門檻設定）時：沒有互動式 codex 在執行就直接切到下一個未達門檻的帳號；有 codex 在執行則只通知一次，等用量 API 回報 `limit_reached`（codex 已停下）時才自動切換並以 `continue_prompt` 接續（使用者 2026-11-17 決定，避免回合中途結束 codex）。每次自動切換在事件紀錄留下一筆紀錄。
- **AC-7 全部用完**：所有 Codex 帳號都達門檻時不切換，顯示通知與最早重置時間。
- **AC-8 routing 派工**：`routing.json` 的項目可指定 `provider: "codex"`、`model`；`switcher-run.cjs` 輪到 codex 時依額度快取挑帳號、必要時切換，以 `codex exec` 執行並把最終回覆寫入 `--out`；額度用完時換下一個帳號或下一項。「模型分工」畫面可選 Codex。
- **AC-9 與 Claude／agy 互不影響**：Codex 的切換、輪詢與錯誤不改變 Claude 與 agy 的目前帳號、用量顯示與自動切換行為；未安裝 Codex 時 OpenAI 分組顯示「未偵測到 Codex CLI」，其他功能正常。

## 不做的範圍

- API key 登入、Codex Cloud、Codex Desktop app。
- GitHub Copilot（之後另開 `copilot-accounts`）。
- macOS／Linux。
- 修改 Codex 的設定檔（`config.toml`）或 hooks。

## 限制

- 介面文字一律加 i18n 鍵（`ui.ts`／`main.ts` 中英文）。
- 用量 API 與 token refresh 走 main 注入的 Electron `net.fetch`（TLS 攔截）；`switcher-run` 不做網路，只讀 GUI 寫的額度快取。
- token 不得出現在 log、事件紀錄、錯誤訊息。
- 寫檔用 `storage.writeJsonAtomic`；寫 slot 包 `withSlotLock`。
- 測試不得碰真實 `~/.codex`（新增 `SWITCHPILOT_CODEX_HOME` 環境變數隔離），不得對真實 API 發請求。

## 待確認問題（規格階段實測，需要第二個 ChatGPT 帳號）

- 換掉 `auth.json` 後，執行中的 codex／app-server 會不會重讀（決定 AC-5 走 live 或 restart）。
- token refresh 端點與參數（`auth.openai.com/oauth/token`、`client_id` 取自 `oauth_provenance`），以及 refresh token 是否輪替。
- 「新增帳號（瀏覽器登入）」的做法：以暫時的 `CODEX_HOME` 執行 `codex login`，避免動到目前登入。
- 額度用完時，codex 互動畫面停下的方式，以及能否偵測（事件紀錄或 `logs_2.sqlite`）。
