# 任務 T-1：Copilot 帳號資料層（paths、config、認證管理員、slot、額度快取、測試）

專案：`C:\presonal_project\Switching_account\app`（Electron + TypeScript，vitest）。
請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`（專案規則與不變條件）
- `C:\presonal_project\Switching_account\docs\work\copilot-accounts\2-spec.md` 的「資料與檔案」與「要改的檔案」表
- 參考實作（照它的寫法）：`src/core/codexaccounts.ts`、`src/core/codexusagecache.ts`、`src/core/agycred.ts`、`src/core/paths.ts`（`codexHome` 那段）、`src/core/storage.ts`（`writeFileAtomic`、`writeJsonAtomic`）、`tests/helpers.ts`、`tests/codexaccounts.test.ts`

## 只做這些（不要改其他檔案）

1. `src/core/paths.ts` 新增（比照 `codexHome` 一段）：
   - `copilotHome()`：`envVar('COPILOT_HOME') || process.env.COPILOT_HOME || path.join(home(), '.copilot')`
   - `copilotConfigFile()` = `<copilotHome>/config.json`；`copilotSessionDir()` = `<copilotHome>/session-state`
   - `copilotDir()` = `<appDir()>/copilot`；其下 `copilotSlotsDir()`=`slots`、`copilotUsageDir()`=`usage`、`copilotLoginDir()`=`login`、`copilotLockFile()`=`copilot.lock`、`copilotExhaustedFile()`=`exhausted.json`
2. `tests/helpers.ts`：`KEYS` 加 `'SWITCHPILOT_COPILOT_HOME'`；beforeEach 設為 `path.join(root, 'copilot')` 並建立該目錄（比照 CODEX_HOME）。另外在 `useTempEnv` 期間刪除 `process.env.COPILOT_HOME`（存起來、結束時還原），避免真實環境影響。
3. 新檔 `src/core/copilotconfig.ts`（不 import electron、不做網路）：
   - `interface CopilotUser { host: string; login: string }`
   - `interface CopilotConfig { header: string; data: Record<string, unknown> }`
   - `parseCopilotConfig(text: string): CopilotConfig`：開頭連續的空白行與 `//` 開頭行（去掉前導空白後判斷）收進 `header`（含換行，原樣），其餘 `JSON.parse`；結果不是物件就丟錯。
   - `readCopilotConfig(file = paths.copilotConfigFile()): CopilotConfig | null`：檔案不存在回 null；解析失敗丟 `Error(t('err.copilotConfigBroken'))`。
   - `writeCopilotConfig(cfg, file = …)`：`storage.writeFileAtomic(file, cfg.header + JSON.stringify(cfg.data, null, 2) + '\n')`。
   - `currentCopilotUser(data): CopilotUser | null`：`lastLoggedInUser` 有字串 `host`、`login` 就用它；否則取 `loggedInUsers` 陣列第一個合法項；都沒有回 null。
   - `setCopilotUser(data, user): Record<string, unknown>`：回傳新物件（不改原物件）：`lastLoggedInUser = {host, login}`；`loggedInUsers` 中沒有相同（host 相同、login 不分大小寫相同）項目時加入 `{host, login, kind: 'githubDotCom'}`；其他欄位原樣保留。
   - `sameCopilotUser(a, b)`：host 相同且 login 不分大小寫相同。
4. 新檔 `src/core/copilotcred.ts`（不 import electron）：
   - 重用 `agycred.ts` 的 `ExecFn` 型別與執行方式（`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <binDir>/agycred.ps1 -Action read|write -Target <target>`）。可以從 `agycred.ts` export 需要的東西（例如把 `defaultExec` export），但不要改 agycred 的行為。
   - `copilotTargets(host, login)` → `[{target: `${host}:${login}.copilot-cli`, user: `${host}:${login}`}, {target: `${host}:${login}:github.copilot-cli`, user: `${host}:${login}:github`}]`
   - `decodeCredBlob(buf: Buffer): string`：`buf.length > 1 && buf[1] === 0` 用 `utf16le`，否則 `utf-8`；去掉所有 `\u0000` 與前後空白。
   - `encodeCredBlob(token): Buffer`：`Buffer.from(token, 'utf16le')`。
   - `isCopilotToken(s)`：`/^(gho_|ghu_|github_pat_)[A-Za-z0-9_]+$/`。
   - `interface CopilotCredOps { read(host, login): Promise<string | null>; ensure(host, login, token): Promise<void> }`
   - `defaultCopilotCredOps(ps1Path?, exec?)`：
     - `read`：依序讀兩個 target，第一個 exit 0、解碼後 `isCopilotToken` 的值就回傳；exit 3（不存在）跳下一個；都沒有回 null。其他 exit code 丟 `Error(t('err.copilotCredRead', {code}))`。
     - `ensure`：對每個 target 先 read；exit 3 時才 write（stdin 一行 `{"user":…,"blob_b64":…}`，blob 用 `encodeCredBlob`）；已存在的不覆蓋。write 失敗丟 `Error(t('err.copilotCredWrite', {code}))`。
     - 錯誤訊息不得含 token、blob、stdout。
5. 新檔 `src/core/copilotaccounts.ts`（檔頭註解：本模組不取 `copilot.lock`，呼叫端持有；slot 含 token）：
   - `export const COPILOT_LOCK_STALE_MS = 10 * 60 * 1000`
   - `interface CopilotSlot { id; name; host; login; token; plan: string | null; saved_at: number; needs_login?: boolean }`；id 6 位小寫 hex（`ID_RE`），`toSlot` 驗證：`host` 必須是 `https://github.com`、`login` 非空字串、`isCopilotToken(token)`。
   - `listCopilotSlots()`（依 `saved_at`、`id` 排序，壞檔略過）、`readCopilotSlot(id)`、`findCopilotSlot(user)`。
   - `currentCopilotSlotId()`：讀 config（壞檔吞錯誤回 null）→ `currentCopilotUser` → 找 slot。
   - `type CopilotAuthState = 'none' | 'broken' | 'env_override' | 'unsaved' | 'ok'`；`copilotAuthState(env = process.env)`：config 壞掉 → `broken`；`env` 有非空 `COPILOT_GITHUB_TOKEN`／`GH_TOKEN`／`GITHUB_TOKEN` → `env_override`；沒有目前使用者 → `none`；不在 slots → `unsaved`；否則 `ok`。
   - `saveCopilotSlot({host, login, token, plan?}, name?)`：token 不合法丟 `Error(t('err.copilotNoToken'))`；同識別已存在 → 更新 `token`、`plan`（有傳才更新）、`saved_at`，清除 `needs_login`，名稱保留（除非有傳 `name`）；否則 `randomBytes(3)` 新 id，名稱預設 login。回傳 slot。
   - `writeCopilotSlotToken(id, token)`：只換 token、清除 `needs_login`。`setCopilotNeedsLogin(id, v)`、`setCopilotSlotPlan(id, plan)`。
   - `renameCopilot(id, name)`、`deleteCopilot(id)`（刪 slot 檔與 usage 快取檔，不動 config）。
   - `switchCopilotConfig(id)`：
     1. 讀目標 slot，不存在丟 `Error(t('err.copilotSlotMissing'))`。
     2. `readCopilotConfig()`；壞掉讓錯誤往外丟；不存在時用 `{header: '', data: {}}`。
     3. `writeCopilotConfig({header, data: setCopilotUser(data, slot)})`。
     4. 讀回，`currentCopilotUser` 與 slot 不符時：原本存在就寫回原內容，不存在就刪檔；丟 `Error(t('err.copilotSwitchVerify'))`。
   - 寫 slot 一律 `storage.writeJsonAtomic`。
6. 新檔 `src/core/copilotusagecache.ts`（無網路，比照 `codexusagecache.ts`）：
   - `interface CopilotPremium { entitlement: number; remaining: number; used_percent: number; unlimited: boolean; overage_permitted: boolean }`
   - `interface CopilotUsage { ts: number; plan: string | null; sku: string | null; premium: CopilotPremium | null; resets_at: number | null; limit_reached: boolean; error: string | null; error_kind?: 'auth_expired' | 'forbidden' | 'network' | null }`
   - `readCopilotUsage(slotId)`／`writeCopilotUsage(slotId, u)`：id 不符 `/^[0-9a-f]{6}$/` 時 read 回 null、write 丟錯；壞檔回 null。
7. i18n：`src/shared/i18n/main.ts` 的 `mainZh` 與 `mainEn` 都新增：`err.copilotConfigBroken`、`err.copilotCredRead`（參數 `{code}`）、`err.copilotCredWrite`（`{code}`）、`err.copilotNoToken`、`err.copilotSlotMissing`、`err.copilotSwitchVerify`。中文用繁體中文（台灣用語），例如 `err.copilotConfigBroken`：「Copilot 設定檔（~/.copilot/config.json）格式錯誤，未做任何修改」。加鍵前先搜尋，確認沒有重複。
8. 新測試 `tests/copilotaccounts.test.ts`（`useTempEnv()` 隔離，不碰真實 `~/.copilot`、不執行 PowerShell）：
   - config：含 `//` 註解的檔案讀寫後註解與其他欄位不變；壞 JSON 丟錯且檔案不變；`currentCopilotUser` 三種情況；`setCopilotUser` 加入與不重複（大小寫）。
   - cred：用假 `exec`（依 args 中的 `-Action`、`-Target` 回傳）測 `read`（UTF-16 blob、UTF-8 blob、第一個 target 不存在改讀第二個、都沒有回 null、非 token 內容略過、錯誤碼丟錯且訊息不含 token）、`ensure`（只寫不存在的 target，已存在的不寫）。
   - slots：存新帳號、同識別（login 大小寫不同）更新並保留名稱、不合法 token 丟錯、`currentCopilotSlotId`、`copilotAuthState` 五種狀態（`env_override` 用傳入的假 env）、`switchCopilotConfig`（成功且保留註解；壞 config 時丟錯且檔案不變；slot 不存在）、rename、delete、`writeCopilotSlotToken` 清除 needs_login。
   - usage cache：讀寫、不合法 id。
   - 測試用 token 例如 `'gho_' + 'a'.repeat(36)`。

## 規則

- **讀檔、搜尋、列目錄只用檔案工具（read file、list dir、grep 工具），不得用 Bash／shell 指令**（cat、ls、type、Get-Content、dir、findstr 都會被拒絕並使整個任務失敗）。Bash 只能執行下面列出的指令。
- 註解與文字只用繁體中文（台灣用語）或英文。
- 不要 commit，不要改上面以外的檔案。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接；工作目錄已正確：
  - `npx vitest run tests/copilotaccounts.test.ts tests/i18n.test.ts`
  - `npm run typecheck`
- 完成後回報：改了哪些檔案、上面兩個指令的結果行。
