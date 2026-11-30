# 任務 T-4：Copilot 的 controller 流程、型別、IPC、preload、mock

專案：`C:\presonal_project\Switching_account\app`（Electron + TypeScript，vitest）。

請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`（不變條件，特別是 token 不入 log、寫檔用 atomic、測試隔離）
- `C:\presonal_project\Switching_account\docs\work\copilot-accounts\2-spec.md` 全文（以規格為準）
- 已完成的 core 模組（只用、不改，除非發現 bug，改了要回報）：`src/core/copilotconfig.ts`、`copilotcred.ts`、`copilotaccounts.ts`、`copilotusagecache.ts`、`copilotusage.ts`、`copilotprocs.ts`、`copilotmonitor.ts`、`paths.ts`（`copilot*`）
- **照 Codex 的寫法做**（同一個檔案中的對應段落）：`src/main/controller.ts`
  - deps 定義約 `:405-430`（`codexFetch`、`findCodex`、`codexVersion`、`launchCodexLogin`）、預設實作 `:245-311`（`defaultFindCodex`、`defaultCodexVersion`、`defaultLaunchCodexLogin`、`defaultLaunchCodexResume`）
  - 欄位 `:530-552`、建構子中 deps 套用（約 `:680-690`，含 `noCodex` 的判斷）、啟動偵測與輪詢排程 `:771-772`、`tick()` 中呼叫 `codexTick()` 的位置 `:1236`
  - `codexLock` `:2319`、`ensureCodexDetected` `:2332`、`scheduleCodexPoll` `:2346`、`codexPollOnce` `:2382`、`codexRefreshUsage` `:2451`、`codexSaveCurrent`／`codexRename`／`codexDelete`／`codexSwitch` `:2477-2528`、`codexProcs`／`codexKillOrder` `:2529-2560`、切換流程（約 `:2580-2730`）、`codexTick`／`codexTickInner` `:2731-2800`、登入 `codexStartLogin`／`codexCancelLogin`／`codexLoginTick` `:2809-2950`、`buildState` 的 codex 欄位（約 `:2940-3010`）、`dispose` 中的計時器清理
  - `src/main/index.ts:193`（`codexFetch` 注入 `net.fetch`）、`:259-265`（IPC）；`src/preload/index.ts:41-47`；`src/shared/types.ts`（`CodexUsageView`、`CodexAccountView`、`CodexLoginView`、`AppState.codex*`、`Api.codex*`、`IPC.codex*`）；`src/renderer/src/lib/mock-api.ts`（codex 的假資料與函式）
  - 測試參考：`tests/controller-codex.test.ts`

## 要做

1. `src/shared/types.ts`：
   - `CopilotUsageView { ts; plan; sku; premium: {entitlement; remaining; usedPercent; unlimited; overagePermitted} | null; resetsAt: number | null; limitReached: boolean; error: string | null; errorKind: 'auth_expired' | 'forbidden' | 'network' | null }`
   - `CopilotAccountView { id; name; login; plan: string | null; active: boolean; needs_login: boolean; usage: CopilotUsageView | null; stale: boolean; error: string | null; error_kind: … | null }`（命名風格照 `CodexAccountView`）
   - `CopilotLoginView`：同 `CodexLoginView`。
   - `AppState` 加 `copilotInstalled: boolean`、`copilotVersion: string | null`、`copilotAuthState: 'ok' | 'none' | 'broken' | 'env_override' | 'unsaved'`、`copilotAccounts`、`copilotLogin`、`copilotCurrent: string | null`、`copilotQuerying: boolean`、`copilotModels: string[]`（固定 `['auto']`）。
   - `Api` 加 `copilotSaveCurrent(name?)`、`copilotSwitch(id)`、`copilotRename(id, name)`、`copilotDelete(id)`、`copilotStartLogin()`、`copilotCancelLogin()`、`copilotRefreshUsage()`；`IPC` 加對應 `copilot:*`。
   - 只改型別裡的 provider 聯集時，也把 `'copilot'` 加進 `RouteEntry.provider`、dispatch 相關型別（`:168`、`:185`、`:195` 一帶）。
2. `src/main/controller.ts`：
   - **先改既有判斷**：`agyDispatchRunning`（`:221`）改成 `provider === 'agy'`。
   - deps：`copilotFetch?: FetchLike`、`findCopilot?: () => Promise<string | null>`、`copilotVersion?: () => Promise<string | null>`、`launchCopilotLogin?: (bin: string | null, home: string) => { pid: number } | null`、`copilotCred?: CopilotCredOps`、`launchCopilotResume?: (exe: string, args: string[]) => void`。截圖模式（`pollDisabled`）或 `envVar('FAKE_COPILOT') === '1'` 時 `findCopilot` 回 null。
   - 預設實作：
     - `defaultFindCopilot`：`%LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe` 存在就用；否則 `where copilot`，取 `.exe`／`.cmd`。
     - `defaultCopilotVersion(bin)`：`<bin> --version`，regex `/GitHub Copilot CLI\s+(\d+\.\d+\.\d+\S*?)\.?\s/i`（輸出例：`GitHub Copilot CLI 1.0.113.`）。`.cmd` 用 `cmd /d /s /c`。
     - `defaultLaunchCopilotLogin(bin, home)`：`spawn(bin, ['login', '--web-flow'], {env, windowsHide: true, stdio: 'ignore'})`；`.cmd` 用 `cmd.exe /d /s /c` 包；`env` 複製 `process.env`，設 `COPILOT_HOME=home`，刪除 `COPILOT_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN`。
     - `defaultLaunchCopilotResume(exe, args)`：照 `defaultLaunchCodexResume`，wt 新分頁執行 `cmd.exe /k <exe> ...args`（找不到 wt 用 `cmd /c start`）。
   - 輪詢 `copilotPollOnce()`（規格「額度」）：每個 slot 用 slot token 查；401 時 `copilotCred.read(host, login)` 取得認證管理員的 token，和 slot 不同就重查，成功則持 `copilot.lock` 寫回 slot（持鎖後重讀 slot）；仍 401 → `setCopilotNeedsLogin(true)`＋`failedUsage(...,'auth')`；成功時若有 `needs_login` 就清除、並更新 slot 的 plan；403／network → `failedUsage` 保留舊值。拿不到鎖就略過該次寫 slot。cred 讀取丟錯時當作沒有 token。
   - 手動操作（每個都回 `Result`，失敗訊息用 i18n 鍵、不含 token）：
     - `copilotRefreshUsage`：未安裝 → `err.copilotNotInstalled`；查詢中 → 直接回 ok 不重複執行。
     - `copilotSaveCurrent(name?)`：持鎖；讀 config 目前帳號（沒有 → `err.copilotNoLogin`、壞 → `err.copilotConfigBroken`）＋`copilotCred.read` 的 token（沒有 → `err.copilotNoToken`）→ `saveCopilotSlot`，之後立即查一次額度。
     - `copilotRename`、`copilotDelete`（使用中帳號拒絕 `err.copilotDeleteActive`）。
     - `copilotSwitch(id)` → `switchCopilotAccount(id, {auto:false})`。
   - `switchCopilotAccount(id, {auto, reason, continuePrompt})`（規格「切換」1～6）：
     - 重入防護 `copilotSwitching`；取鎖（拿不到 → `err.copilotBusy`）。
     - 掃描程序表（沿用 `codexProcs()` 的取得方式）→ `copilotTopLevel` 篩 `interactive`；每個記下 shell（`copilotShellOf`）、`shellKindOf`、`copilotSessionOf(top.pids)`、`copilotExeOf(top.proc) ?? this.copilotPath`。
     - kill：照 `codexKillOrder` 與等待邏輯（10 秒逾時 → 放鎖、記 `log.copilotSwitchAborted`、回錯誤，不切換）。
     - `await copilotCred.ensure(slot.host, slot.login, slot.token)`（失敗 → 回錯誤，不改 config）→ `switchCopilotConfig(id)`。
     - 放鎖後接續：每個 shell 一次，`copilotResumeLine(exe, kind, sessionId, prompt)`；可以注入（powershell／cmd 且 line 非 null）就用 `coninject.injectSubmit`（照 codex 的注入呼叫方式與 deps），失敗或 shell 不是 powershell／cmd → `launchCopilotResume(exe, copilotResumeArgs(sessionId, prompt))`。prompt 只在 `auto && reason === 'limit'` 且 `continue_prompt` 非空時帶入。
     - 事件紀錄 `log.copilotSwitched`／`log.copilotAutoSwitched`（`{from, to, reason}`），通知照 codex。
   - `copilotTick()`：掛在 `tick()` 中 `codexTick()` 之後，自己 try/catch、重入防護 `copilotTicking`；未安裝、`auto_switch` 關閉時早退。取使用中 slot 的快取 → `decideCopilot`（`thresholds` 用與 codex 相同的來源；`hasInteractive` 用 15 秒程序表掃描結果，照 codex 取得方式）：
     - `notify` → 通知 `notify.copilotThreshold*`、記下 key。
     - `switch` → `pickNextCopilot`；沒有 → 通知 `notify.copilotAllExhausted*`（含 `earliestCopilotReset`，同一個重置時間只通知一次）；有 → `switchCopilotAccount(target.id, {auto:true, reason, …})`，記 `lastSwitchAt`。
   - 新增帳號（規格「新增帳號」）：`copilotStartLogin`／`copilotCancelLogin`／`copilotLoginTick`（2 秒間隔、10 分鐘逾時），讀 `paths.copilotLoginDir()/config.json`（`readCopilotConfig(file)`、壞檔視為尚未完成）→ `currentCopilotUser` → `copilotCred.read`（每秒重試最多 5 秒）→ 持鎖 `saveCopilotSlot`（識別已存在只更新 token）→ 查額度 → `copilotLoginView = done`。子程序結束且沒有結果 → `failed`（`err.copilotLoginFailed`）。完成／取消／逾時：pid 存活才 `killTree`，清空 `login/`；App 啟動時也清空 `login/`。
   - 偵測與排程：照 codex（啟動偵測、`scheduleCopilotPoll(2000)`、每 10 分鐘重偵測、`dispose` 清計時器）。
   - `buildState`：`copilotAuthState()`（`copilotaccounts` 的函式）、帳號清單（`active` 依 `currentCopilotSlotId()`；`stale` 用快取 ts 超過 10 分鐘）、其他欄位。
3. `src/main/index.ts`：`copilotFetch` 注入 `net.fetch`（同 codexFetch）；IPC handler。`src/preload/index.ts`：對應函式。`src/renderer/src/lib/mock-api.ts`：假資料兩個帳號（一個 `individual` 用掉 40%、`resetsAt` 為下個月 1 日；一個 unlimited），`copilotInstalled: true`、`copilotVersion: '1.0.113'`，函式回 ok。
4. i18n（`src/shared/i18n/main.ts` 的 `mainZh`、`mainEn`）：新增你用到但還不存在的鍵（`err.copilotNotInstalled`、`err.copilotNoLogin`、`err.copilotBusy`、`err.copilotDeleteActive`、`err.copilotLoginFailed`、`err.copilotLoginInProgress`、`err.copilotLoginTimeout`、`log.copilot*`、`notify.copilot*`、`copilot.reason*` 等）。先搜尋，不得重複；中文用繁體中文（台灣用語）。
5. 新測試 `tests/controller-copilot.test.ts`（照 `controller-codex.test.ts` 的建構方式；假 fetch、假程序表、假 `copilotCred`、假 `launchCopilotLogin`／`launchCopilotResume`、假 inject；不碰真實 `~/.copilot`、不執行 PowerShell、不對真實 API 發請求）。至少涵蓋：
   - 輪詢寫入快取；401 時改用認證管理員 token 並寫回 slot；仍 401 標 `needs_login`；403 不標。
   - 儲存目前登入（有／沒有 token）；刪除使用中帳號被拒。
   - 新增帳號：假 launch 後在 `login/config.json` 寫入使用者、假 cred 回 token → slot 建立、`login/` 被清空；子程序結束沒結果 → failed。
   - 手動切換：有互動 copilot（假程序表，含 `session-state/<id>/inuse.<pid>.lock`）→ kill、config 的 `lastLoggedInUser` 改變、注入的指令含 `--resume <id>` 與 exe 絕對路徑；`ensure` 被呼叫；拿不到鎖回 BUSY。
   - `copilotTick`：`limit_reached` 時切換；全部用完只通知一次；`copilotTick` 丟例外時 Claude 的 tick 與 `codexTick` 仍執行。
   - 未安裝：`copilotInstalled=false`、`copilotRefreshUsage` 回錯誤。
   - `agyDispatchRunning` 不把 copilot 派工算進去（在 dispatchlog 登記一筆 provider `copilot` 的 running，agy 新增帳號不被擋）——若這需要 T-6 的 dispatchlog 型別，先把 `dispatchlog.ts` 的 provider 聯集加上 `'copilot'`（只改型別）。

## 規則

- 註解與文字只用繁體中文（台灣用語）或英文；介面文字一律 i18n 鍵。
- 不要 commit。不要改 renderer 的元件與頁面（T-5 會做），`mock-api.ts` 除外。
- 完成後執行（在 `app/`，PATH 需含 `C:\Program Files\nodejs`）：`npm run typecheck`、`npx vitest run tests/controller-copilot.test.ts tests/controller-codex.test.ts tests/controller-agy.test.ts tests/i18n.test.ts`，然後 `npm test`（全套）。
- 回報（繁體中文，300 字內）：改了哪些檔案、三個指令的結果行、與規格不同之處。
