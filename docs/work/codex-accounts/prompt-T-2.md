# 任務 T-2：Codex 用量查詢與 token refresh（codexusage.ts＋測試）

專案：`C:\presonal_project\Switching_account\app`（TypeScript，vitest）。
請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`
- `C:\presonal_project\Switching_account\docs\work\codex-accounts\2-spec.md` 的「用量與 token」一節與 T-2 列
- 參考：`src/core/agyquota.ts`（FetchLike、HttpError、快取、SAFE_ID 寫法）、`src/core/codexauth.ts`（`CodexAuth`、`codexIdentity`）、`src/core/paths.ts`（`codexUsageDir`）

## 只做這些

1. 新檔 `src/core/codexusage.ts`（不得 import electron；fetch 一律由參數注入，不得用全域 fetch）。
   - `export const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'`
   - `export const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'`
   - `type FetchLike`：從 `./agyquota` import 並 re-export。
   - 型別：
     ```ts
     interface CodexWindow { used_percent: number; resets_at: number | null }  // resets_at：epoch 秒
     interface CodexUsage {
       ts: number                      // unix 秒
       plan: string | null
       five_hour: CodexWindow | null
       weekly: CodexWindow | null
       limit_reached: boolean
       error: string | null
       error_kind?: 'auth_expired' | 'active_expired' | 'network' | null
     }
     ```
   - `fetchCodexUsage(auth: CodexAuth, version: string, fetchImpl: FetchLike, prev: CodexUsage | null, active: boolean, nowSec: number): Promise<CodexUsage>`，不丟例外。
     - 請求：GET `CODEX_USAGE_URL`，headers 為 `Authorization: Bearer <tokens.access_token>`、`ChatGPT-Account-Id: <tokens.account_id>`、`User-Agent: codex_cli_rs/<version>`，加上 `signal: AbortSignal.timeout(20000)`。
     - 200：
       - 依 `rate_limit.primary_window`／`rate_limit.secondary_window` 各自的 `limit_window_seconds` 對應：`<= 18000` 為 `five_hour`；`>= 86400` 為 `weekly`。
       - `used_percent`：取數字。
       - `resets_at`：取 `reset_at`（數字）；沒有時用 `nowSec + reset_after_seconds`；兩者都沒有時為 null。
       - `limit_reached`：`rate_limit.limit_reached === true`，或 `rate_limit.allowed === false`。
       - `plan` 取 `plan_type`。`error` 為 null。
     - 401／403：
       - `active` 為 true 時，`error = t('err.codexActiveExpired')`，`error_kind = 'active_expired'`。
       - 否則 `error = t('err.codexAuthExpired')`，`error_kind = 'auth_expired'`。
       - 兩種情況的數值都沿用 `prev`。
     - 其他 HTTP 狀態或網路錯誤：`error = t('err.codexUsageFailed', { detail: 'HTTP 500' 或錯誤類別名稱 })`，`error_kind = 'network'`，數值沿用 `prev`。
     - 沒有 `prev` 時：視窗為 null，`limit_reached` 為 false，`plan` 為 null。
     - error 內容絕不能含 token 或 response body。
     - `tokens.access_token` 或 `account_id` 缺少時不發請求，回傳 `auth_expired`。
   - `type RefreshResult = { ok: true; tokens: { id_token: string; access_token: string; refresh_token: string } } | { ok: false; kind: 'invalid' | 'transient' }`
   - `refreshCodexToken(auth: CodexAuth, fetchImpl: FetchLike): Promise<RefreshResult>`，不丟例外。
     - 請求：POST `CODEX_TOKEN_URL`，`Content-Type: application/json`，body 為 `{ client_id: tokens.oauth_provenance.client_id, grant_type: 'refresh_token', refresh_token: tokens.refresh_token, scope: 'openid profile email' }`，timeout 20 秒。
     - 缺 `client_id` 或 `refresh_token` 時回 `{ok:false, kind:'invalid'}`。
     - 200：
       - 回應有 `access_token` 時成功。
       - `id_token`、`refresh_token` 沒有回傳時，沿用原值。
     - 400／401：讀 JSON body。下列任一情況回 `invalid`，其他情況回 `transient`：
       - `error` 為 `invalid_grant`；
       - `error`（字串，或物件的 `code`）含 `refresh_token_expired`、`refresh_token_reused`、`refresh_token_invalidated`。
     - 其他狀態或網路錯誤：回 `transient`。
   - 快取：`readCodexUsage(slotId)`、`writeCodexUsage(slotId, u)`。
     - 檔案路徑為 `paths.codexUsageDir()/<slotId>.json`。
     - `SAFE_ID` 驗證比照 agyquota；讀取時驗證欄位型別，壞檔回 null。
   - `export function isStale(u: CodexUsage | null, nowSec: number, maxAgeSec = 600): boolean`
2. i18n：`src/shared/i18n/main.ts` 的 `mainZh` 與 `mainEn` 都新增下列鍵（加前先搜尋，確認不重複）：
   - `err.codexAuthExpired`：「Codex 登入已失效，需要重新登入」
   - `err.codexActiveExpired`：「Codex token 已過期，開啟 codex 後會自動更新」
   - `err.codexUsageFailed`：「Codex 用量查詢失敗：{detail}」
3. 新測試 `tests/codexusage.test.ts`：用 `useTempEnv()`，假 fetch 回傳 `new Response(JSON.stringify(...), { status })`。涵蓋：
   - 視窗依秒數對應（primary 為 604800 時要對應到 weekly）
   - `reset_after_seconds` 後備
   - `limit_reached`／`allowed:false`
   - 401 時 active 與非 active 兩種情況
   - 500 與網路例外保留 prev
   - error 不含 token
   - 請求 headers 正確
   - refresh：成功、缺 refresh_token 沿用原值、invalid_grant、`refresh_token_reused`、500 為 transient、缺 client_id 為 invalid
   - 快取讀寫與壞檔
   - SAFE_ID

## 規則

- **讀檔、搜尋、列目錄只用檔案工具（read file、list dir、grep 工具），不得用 Bash／shell 指令**（cat、ls、type、Get-Content、dir、findstr 都會被拒絕並使整個任務失敗）。Bash 只能執行下面列出的指令。

- 註解只用繁體中文（台灣用語）或英文。不要 commit，不要改上面以外的檔案。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接：
  - `npx vitest run tests/codexusage.test.ts tests/i18n.test.ts`
  - `npm run typecheck`
- 完成後回報：改了哪些檔案、指令的結果行。
