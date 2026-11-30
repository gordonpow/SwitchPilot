# 任務 T-4：Controller 的 Codex 流程與 IPC

專案：`C:\presonal_project\Switching_account\app`（Electron + TypeScript，vitest）。工作目錄是 `app/`；指令要在 `app/` 下執行（PATH 需含 `C:\Program Files\nodejs`）。

## 必讀

- `C:\presonal_project\Switching_account\CLAUDE.md`：不變條件，特別是 token 不入 log、`writeJsonAtomic`、測試隔離。
- `docs/work/codex-accounts/2-spec.md`：完整規格，以這份為準。「審查紀錄」說明了各項設計的原因。
- 已完成、可直接使用的模組（不要改動它們的行為；真的需要時只能加功能，並補測試）：
  - `src/core/codexauth.ts`：`readCodexAuth`（壞檔會丟出錯誤）、`writeCodexAuth`、`codexIdentity`、`sameIdentity`、`decodeJwt`
  - `src/core/codexaccounts.ts`：slot 的 CRUD、`switchCodexFile`、`syncCurrentCodexBack`、`writeCodexSlotTokens`、`setCodexNeedsLogin`、`isUnsavedCodexLogin`、`currentCodexSlotId`。**本模組不取 `codex.lock`，呼叫端要持有。**
  - `src/core/codexusage.ts`：`fetchCodexUsage`、`refreshCodexToken`、`readCodexUsage`／`writeCodexUsage`、`isStale`。`ts` 只在查詢成功時更新。
  - `src/core/codexprocs.ts`：`classifyCodexProc`、`codexTopLevel`、`codexShellOf`、`codexResumeTargets`、`codexResumeCommand`
  - `src/core/codexmonitor.ts`：`decideCodex`、`codexCandidates`、`pickNextCodex`、`earliestCodexReset`、`codexSlotBlocked`
  - `src/core/paths.ts`：`codexHome`、`codexAuthFile`、`codexModelsCacheFile`、`codexDir`、`codexSlotsDir`、`codexUsageDir`、`codexLockFile`、`codexLoginDir`、`codexExhaustedFile`
- 要比照的既有 agy 實作（行號為約略位置）：
  - `src/main/controller.ts`：
    - 常數 :80-89
    - deps :283-294，constructor :497-507
    - `start()` :605
    - `agyPollOnce` :2231、`withAgyLock` :2290、`afterAgyChange` :2304
    - `agySaveCurrent`／`agySwitch`／`agyRename`／`agyDelete` :2311-2360
    - 登入流程 :2387-2605
    - `buildState` :3076-3148
  - 結束程序與接續（Claude 的 restart 流程）：
    - `controller.ts` :1576-1700：`cli.kill`、`resumeExternal` :1695
    - `CliOps` :160、`defaultCliOps` :170
    - `src/core/sessions.ts` 的 `listProcesses`、`shellLine`
    - `src/core/coninject.ts` 的 `injectSubmit`
  - 鎖：`src/core/filelock.ts`（`acquireFileLock(file, {staleMs})`，拿不到回 null）。
  - 通知：`notify` dep（index.ts:218），用法如 `notify.allExhaustedTitle`（controller :1506-1518）。
  - 自動切換開關與 `continue_prompt`：`this.cfg.auto_switch`、`this.cfg.continue_prompt`（見 Claude 流程中的用法）。門檻用 `thresholdsFromConfig(this.cfg)`。
  - 測試寫法：`tests/controller-agy.test.ts`（注入方式 :69-78）、`tests/controller-cli.test.ts`（假程序表、假 kill／inject）。

## 要做的

1. **`src/shared/types.ts`**：
   - 新增 `CodexUsageView`、`CodexAccountView`（id、name、email、plan、active、needs_login、usage 檢視、error、error_kind、stale）、`CodexLoginView`（`{state: 'idle'|'waiting'|'done'|'failed', message?: string}`）。
   - `AppState` 新增：`codexInstalled: boolean`、`codexAuthState: 'ok'|'none'|'not_chatgpt'|'broken'|'unsaved'`、`codexAccounts`、`codexLogin`、`codexCurrent: string|null`、`codexQuerying: boolean`、`codexModels: string[]`。
   - `Api` 新增：`codexSaveCurrent(name?)`、`codexSwitch(id)`、`codexRename(id,name)`、`codexDelete(id)`、`codexStartLogin()`、`codexCancelLogin()`、`codexRefreshUsage()`。回傳型別比照 agy 對應的方法。
   - IPC channel 常數 `codex:*`。
   - `RouteEntry.provider` 改為 `'claude'|'agy'|'codex'`；`DispatchRecentView.provider` 同步加上 `codex`。
   - 同步修改 `src/core/routing.ts:53` 的 `provider` 聯集，並在 `entryError` 加入 codex 的 model 驗證：`/^[a-z0-9][a-z0-9._-]*$/i`。
   - `src/core/dispatchlog.ts` 的 `RunningRecord.provider`（:13）、`DispatchRecord.provider`、`attempts[].provider` 都加 `'codex'`，並新增選填欄位 `codex_account_email`。
2. **`src/main/controller.ts`**：
   - **deps**（全部可注入；預設實作放在 controller 或新的 core 模組，不得 import electron）：
     - `codexFetch`：預設用 `deps.fetchImpl`。
     - `findCodex(): Promise<string|null>`：預設用 `where codex`，取第一行。
     - `codexVersion(): Promise<string|null>`：預設執行 `codex --version`，解析 `codex-cli X.Y.Z`。
     - `launchCodexLogin(codexHomeDir): {pid:number}|null`：預設以 `child_process.spawn` 執行；npm 安裝的 `codex.cmd` 改用 `cmd.exe /d /s /c codex login`，`windowsHide: true`，`env` 加上 `CODEX_HOME=<codexHomeDir>`（這是 Codex 自己的變數）。
     - 測試替身：`SWITCHPILOT_FAKE_CODEX=1` 或 `pollDisabled` 時，`findCodex` 回 null，不做任何 codex 動作。
   - **啟動**：清空 `codexLoginDir()`。`findCodex` 與 `codexVersion` 啟動時做一次，之後每 10 分鐘一次，結果快取。
   - **輪詢 `codexPollOnce()`**：間隔用 Claude 用量輪詢的同一個設定；沒有設定時用 2 分鐘。
     1. 未安裝時略過。
     2. 取 `codex.lock`（`staleMs` 2 分鐘）；取不到就略過本輪。
     3. 持鎖期間：
        - `syncCurrentCodexBack()`。
        - 對每個 slot：使用中用 `auth.json`，其他用 slot.auth。
        - 非使用中且 `access_exp` 在 24 小時內 → `refreshCodexToken`：
          - 成功 → `writeCodexSlotTokens`（寫入失敗時記 `log.codexRefreshWriteFailed` 並 `setCodexNeedsLogin(id,true)`）。
          - `invalid` → `setCodexNeedsLogin(id,true)`。
          - `transient` → 不動。
        - 查用量；非使用中且回 `auth_expired` 時，先 refresh 一次再查。
        - `writeCodexUsage`。
     4. 放鎖。
     - HTTP 請求要在持鎖期間做，因為 refresh 必須整段持鎖。總請求數少，可以接受。
   - **手動操作**：
     - `codexSaveCurrent`、`codexRename`、`codexDelete`（使用中帳號不可刪）、`codexRefreshUsage`。
     - 全部持 `codex.lock`；取不到時丟 `Error(t('err.codexBusy'))`。
   - **`switchCodexAccount(id, {auto, continue})`**：依規格「切換」一節的 8 個步驟實作。重點：
     - 有 provider codex 的 running 派工（`dispatchlog.listRunning`）時拒絕。
     - 用 `isUnsavedCodexLogin()` 時拒絕。
     - 掃程序表時，用 `codexTopLevel(procs, paths.codexHome(), paths.codexLoginDir())`。
     - **重要（已實測）**：daemon（`codex.exe app-server`）是互動式 `codex.exe` 的**子程序**。`killTree(啟動器)` 會一起結束 daemon。
       - 因此結束互動式 codex 時，要逐一結束該 codex 樹中「非 daemon」的程序，不要用 killTree。
       - 做法：從 top 往下收集後代，排除 kind 為 daemon 的程序與其後代，依子到父的順序 kill。
       - 只有在沒有任何 `noninteractive` codex 時，才另外結束 daemon。
     - 等 codex 結束，最多 10 秒；逾時就 abort 並記 log，不切換。
     - `switchCodexFile(id)`。
     - 放鎖後接續：用 `codexResumeTargets` 取得目標，`codexResumeCommand(useLast, continue ? continue_prompt : null)`，再用 `shellLine` 轉成指令字串，透過注入的 cli inject 函式（比照 `resumeExternal`）送出。
       - `useLast` 為 false 的目標與 orphans 要通知 `notify.codexResumeManual`。
       - 注入失敗或 orphans 時開 wt 新分頁執行 `codex resume`，比照 Claude 的新分頁做法。
     - 寫 `log.codexSwitched`／`log.codexAutoSwitched`，並發通知。
     - `codexSwitch(id)`（手動）呼叫它，`auto=false`。
   - **`codexTick()`**：
     - 掛在 `tick()` 外層：與 `tickInner` 分開 try/catch，並有自己的重入旗標。codex 的任何例外都不得影響 Claude 的 tick，反之亦然。
     - 程序表：用 controller 既有 15 秒一次的程序掃描結果（找出 `listProcesses` 的呼叫處與快取），不要每個 tick 另外掃描。
     - 呼叫 `decideCodex`：
       - `notify` → 發 `notify.codexThreshold*` 並記住 key。
       - `switch` → 用 `pickNextCodex` 選帳號：
         - 沒有可用帳號 → `notify.codexAllExhausted*`，帶 `earliestCodexReset`；同一個重置時間只通知一次。
         - 有可用帳號 → `switchCodexAccount(next, {auto:true, continue})`。
       - 未儲存的登入 → 不切換，記一次 log。
   - **新增帳號**：`codexStartLogin`／`codexCancelLogin` 與 2 秒一次的 tick，依規格「新增帳號」一節：
     - 10 分鐘逾時。
     - 完成時持鎖執行 `saveCodexAuthAsSlot(readJson(login/auth.json))`。
     - 子程序結束但沒有 `auth.json` → `failed`（`err.codexLoginFailed`）。
     - 完成、取消或逾時時：kill 該 pid 的樹、kill 路徑在 `loginDir` 下的 codex 程序、清空 `login/`。
     - 目前的 `~/.codex/auth.json` 全程不讀寫。
   - **`buildState`**：
     - 填入新欄位。
     - `codexModels` 讀 `codexModelsCacheFile()` 的 `models[]`，取 `visibility === 'list'` 的 `slug`；讀不到時為 `[]`。
     - `codexAuthState`：`readCodexAuth` 丟錯 → `broken`；檔案不存在 → `none`；`auth_mode !== 'chatgpt'` → `not_chatgpt`；未儲存 → `unsaved`；其他 → `ok`。
     - `CodexAccountView.stale`：`isStale(usage, now)`。
3. **`src/main/index.ts`**：IPC handler，並注入 `codexFetch: net.fetch`（比照 agy :192）。
   **`src/preload/index.ts`**：preload。
   **`src/renderer/src/lib/mock-api.ts`**：mock，要讓 typecheck 通過。mock 給 2 個假帳號，其中 1 個使用中，含 5 小時與每週用量。
4. **i18n**：`src/shared/i18n/main.ts` 的 `mainZh`／`mainEn` 兩邊都要加，加之前先搜尋避免重複。需要的鍵：
   - `err.codexBusy`、`err.codexLoginFailed`、`err.codexNotInstalled`、`err.codexDispatchRunning`
   - `log.codexSwitched`、`log.codexAutoSwitched`、`log.codexSwitchAborted`、`log.codexDaemonKept`、`log.codexRefreshWriteFailed`、`log.codexUnsavedSkip`、`log.codexLoginSaved`
   - `notify.codexThresholdTitle/Body`、`notify.codexAllExhaustedTitle/Body`、`notify.codexAutoSwitchedTitle/Body`、`notify.codexResumeManualTitle/Body`
   - `route.providerOnly` 的文字改為包含 codex。
   - 中文用繁體中文（台灣用語）。
5. **測試**：新增 `tests/controller-codex.test.ts`，比照 `controller-agy.test.ts`／`controller-cli.test.ts` 的注入方式，用假 fetch、假程序表、假 kill／inject、假 launchCodexLogin。涵蓋：
   - 輪詢寫入用量；使用中帳號不 refresh；非使用中帳號 refresh 成功與 invalid；sync back。
   - 手動切換：
     - 成功；
     - 未儲存的登入時拒絕；
     - 有 codex 派工時拒絕；
     - 拿不到鎖時回 BUSY；
     - 互動式 codex 被結束時 daemon 不被 kill（有 noninteractive 存活時）；
     - 沒有 noninteractive 時 daemon 被 kill；
     - 結束後注入 `codex resume --last`。
   - `codexTick`：
     - `limit_reached` 時自動切換並附 `continue_prompt`；
     - 達門檻但有互動 codex 時只通知一次；
     - 沒有可用帳號時通知全部用完；
     - codexTick 丟例外時 Claude 的 tick 仍正常。
   - 新增帳號：
     - 完成時存 slot，且 `auth.json` 不變；
     - 逾時與取消時清掉 `login/`。
   - 未安裝時：AppState 為 `codexInstalled=false`，也不會呼叫 fetch。

## 規則

- 不要 commit。不要改 renderer 的畫面元件，那是 T-5；只改 `mock-api.ts`。不要改 `switcher-run.ts`，那是 T-6。
- 註解與文字只用繁體中文（台灣用語）或英文。token 不得出現在 log、錯誤訊息、事件紀錄。
- 測試不得碰真實 `~/.codex`、`~/.claude*`、`~/.switchpilot`，不得發真實網路請求，也不得啟動真實 codex／wt。
- 完成條件：在 `app/` 下 `npm run typecheck` 無錯誤，`npm test` 全部通過（目前基準為 688 個）。
- 回報：改了哪些檔案、新增哪些測試、typecheck 與測試的結果行，以及和規格不同的地方與原因。
