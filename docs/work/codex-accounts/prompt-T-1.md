# 任務 T-1：Codex 帳號資料層（paths、codexauth、codexaccounts、測試）

專案：`C:\presonal_project\Switching_account\app`（Electron + TypeScript，vitest）。
請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`（專案規則與不變條件）
- `C:\presonal_project\Switching_account\docs\work\codex-accounts\2-spec.md` 的「資料與檔案」「要改的檔案」中 paths／codexauth／codexaccounts 三列，以及 T-1 列
- 參考實作：`src/core/agyaccounts.ts`（slot 結構與寫法）、`src/core/paths.ts`、`src/core/storage.ts`（`writeJsonAtomic`、`readJsonStrict`）、`tests/helpers.ts`、`tests/agyaccounts.test.ts`

## 只做這些（不要改其他檔案）

1. `src/core/paths.ts` 新增：
   - `codexHome()`：`envVar('CODEX_HOME') || path.join(os.homedir(), '.codex')`，比照 `claudeHome()` 寫法（`envVar` 來自 `../shared/env`）
   - `codexAuthFile()` = `<codexHome>/auth.json`
   - `codexModelsCacheFile()` = `<codexHome>/models_cache.json`
   - `codexDir()` = `<appDir()>/codex`
   - `codexSlotsDir()`、`codexUsageDir()`、`codexLoginDir()`：`codexDir()` 下的 `slots`、`usage`、`login`
   - `codexLockFile()`、`codexExhaustedFile()`：`codexDir()` 下的 `codex.lock`、`exhausted.json`
2. `tests/helpers.ts`：`KEYS` 加 `'SWITCHPILOT_CODEX_HOME'`；beforeEach 設為 `path.join(root, 'codex')` 並建立該目錄。
3. 新檔 `src/core/codexauth.ts`（不得 import electron；不做網路）：
   - `interface CodexAuth { auth_mode?: string; OPENAI_API_KEY?: unknown; tokens?: { id_token?: string; access_token?: string; refresh_token?: string; account_id?: string; oauth_provenance?: { issuer?: string; client_id?: string }; [k: string]: unknown }; last_refresh?: string; [k: string]: unknown }`
   - `decodeJwt(token: string): Record<string, unknown> | null`：取第二段，base64url 解碼成 JSON；任何錯誤回 null。不驗簽。
   - `interface CodexIdentity { user_id: string; account_id: string; email: string; plan: string | null; access_exp: number | null }`
   - `codexIdentity(auth: unknown): CodexIdentity | null`：
     - 條件：`auth_mode === 'chatgpt'`，且 `tokens.id_token`、`tokens.account_id` 都是字串，才往下解析；否則回 null。
     - `user_id`：取 id_token claims 的 `['https://api.openai.com/auth'].chatgpt_user_id`，沒有就用 `sub`；兩者都沒有回 null。
     - `email`：取 claims 的 `email`，轉小寫，沒有用 `''`。
     - `plan`：取 `['https://api.openai.com/auth'].chatgpt_plan_type`，沒有用 null。
     - `access_exp`：解 access_token 的 `exp`（數字，epoch 秒），沒有用 null。
     - 不丟例外。
   - `sameIdentity(a, b)`：比對 `user_id` 與 `account_id` 都相同。
   - `readCodexAuth(): CodexAuth | null`：檔案不存在回 null；存在但 JSON 壞掉時丟出錯誤（用 `storage.readJsonStrict` 或同等寫法），呼叫端據此不得覆寫。
   - `writeCodexAuth(auth: CodexAuth): void`：`storage.writeJsonAtomic(paths.codexAuthFile(), auth)`。
4. 新檔 `src/core/codexaccounts.ts`（檔頭註解寫明：本模組不取 `codex.lock`，呼叫端必須持有；slot 含 token）：
   - `interface CodexSlot { id: string; name: string; email: string; user_id: string; account_id: string; plan: string | null; auth: CodexAuth; saved_at: number; needs_login?: boolean }`；id 為 6 位小寫 hex，比照 agy 的 `ID_RE`、`toSlot` 驗證。slot 的 `auth` 必須能解出 identity，否則 `toSlot` 回 null。
   - `listCodexSlots()`：依 `saved_at`、`id` 排序，壞檔略過。
   - `readCodexSlot(id)`：回傳 slot 或 null。
   - `findCodexSlot(identity)`：找出識別相同的 slot。
   - `currentCodexSlotId()`：讀 `auth.json`，比對 slot。不存在、壞掉、無 identity 都回 null（壞掉時吞錯誤）。
   - `isUnsavedCodexLogin()`：`auth.json` 有 identity，但找不到對應 slot 時回 true。
   - `saveCodexAuthAsSlot(auth, name?)`：
     - identity 為 null 時丟 `Error(t('err.codexNoLogin'))`。
     - 已有同識別的 slot 就更新它：更新 `auth`、`email`、`plan`、`saved_at`，清除 `needs_login`；保留 `name`，除非有傳入 `name`。
     - 否則用 `randomBytes(3)` 產生新 id，`name` 預設為 email。
     - 回傳 slot。
   - `saveCurrentCodex(name?)`：讀 `auth.json` 後呼叫上面的函式；沒有登入時丟 `Error(t('err.codexNoLogin'))`。
   - `syncCurrentCodexBack()`：`auth.json` 的 identity 等於某個 slot，且 `JSON.stringify(auth.tokens)` 不同或 `last_refresh` 不同時，把 slot 的 `auth` 換成目前的 `auth.json` 並清除 `needs_login`。回傳是否有寫入。`auth.json` 壞掉或不存在時回 false。
   - `writeCodexSlotTokens(id, tokens: {id_token, access_token, refresh_token}, lastRefresh: string)`：只替換 slot.auth.tokens 的這三個欄位與 `auth.last_refresh`，並清除 `needs_login`；其他欄位原樣保留。
   - `setCodexNeedsLogin(id, v: boolean)`
   - `switchCodexFile(id)`，流程：
     1. 讀目標 slot，不存在時丟 `Error(t('err.codexSlotMissing'))`。
     2. `readCodexAuth()`；壞掉時讓錯誤往外丟，不得覆寫。
     3. `isUnsavedCodexLogin()` 為 true 時丟 `Error(t('err.codexUnsavedLogin'))`。
     4. `syncCurrentCodexBack()`。
     5. `writeCodexAuth(slot.auth)`。
     6. 讀回並比對 identity；不符時把第 2 步讀到的原內容寫回（原本不存在時刪除檔案），並丟 `Error(t('err.codexSwitchVerify'))`。
   - `renameCodex(id, name)`、`deleteCodex(id)`：delete 只刪 slot 檔與 `codexUsageDir()/<id>.json`，不動 `auth.json`。
   - 寫檔一律 `storage.writeJsonAtomic`。
5. i18n：在 `src/shared/i18n/main.ts` 的 `mainZh` 與 `mainEn` 兩個字典都新增 `err.codexNoLogin`、`err.codexSlotMissing`、`err.codexUnsavedLogin`、`err.codexSwitchVerify`。中文用繁體中文（台灣用語），例如：
   - `err.codexNoLogin`：「目前沒有可管理的 Codex（ChatGPT）登入」
   - `err.codexUnsavedLogin`：「目前的 Codex 登入尚未儲存，請先按「儲存目前登入」，以免被覆蓋」
   - 加鍵前先搜尋兩個字典，確認沒有重複的鍵。
6. 新測試 `tests/codexaccounts.test.ts`，用 `useTempEnv()` 隔離。
   - 假 JWT 用 `'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y'` 產生。
   - 涵蓋：`decodeJwt` 壞輸入、`codexIdentity`（缺欄位、非 chatgpt）、存目前登入（新增；同識別時更新並保留名稱）、`currentCodexSlotId`、`isUnsavedCodexLogin`、`syncCurrentCodexBack`（有變才寫）、`writeCodexSlotTokens` 只換 tokens、`switchCodexFile`（成功、未儲存登入時拒絕、壞 auth.json 時拒絕且檔案內容不變）、rename、delete。
   - 測試不得碰真實 `~/.codex`。

## 規則

- **讀檔、搜尋、列目錄只用檔案工具（read file、list dir、grep 工具），不得用 Bash／shell 指令**（cat、ls、type、Get-Content、dir、findstr 都會被拒絕並使整個任務失敗）。Bash 只能執行下面列出的指令。

- 註解與文字只用繁體中文（台灣用語）或英文。
- 不要 commit，不要改上面以外的檔案。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接；工作目錄已正確：
  - `npx vitest run tests/codexaccounts.test.ts tests/i18n.test.ts`
  - `npm run typecheck`
- 完成後回報：改了哪些檔案、上面兩個指令的結果行。
