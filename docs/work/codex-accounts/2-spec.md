# 規格：Codex（OpenAI Codex CLI）多帳號管理

對應需求：[1-requirements.md](1-requirements.md)

## 設計

Codex 做成第三個 provider，結構比照 agy（slot 目錄、用量快取、跨程序檔案鎖、GUI 輪詢、switcher-run 派工）。自動切換用 Codex 自己的判斷函式：Claude 的 `Monitor` 依賴 statusline 與 hook 事件，Codex 沒有這些事件，所以不共用。

### 資料與檔案

- **Codex 登入檔**：`paths.codexHome()` = `envVar('CODEX_HOME')`（即 `SWITCHPILOT_CODEX_HOME`，不讀 Codex 自己的 `CODEX_HOME`），預設 `~/.codex`。登入檔 `paths.codexAuthFile()` = `<codexHome>/auth.json`。
- **App 資料** `paths.codexDir()` = `<appDir>/codex/`：
  - `slots/<id>.json`：`{id, name, email, user_id, account_id, plan, auth, saved_at, needs_login?}`。`auth` 是完整的 `auth.json` 物件，原樣保存，切換時原樣寫回。
  - `usage/<id>.json`：`CodexUsage {ts, plan, five_hour:{used_percent, resets_at}|null, weekly:{…}|null, limit_reached, error, error_kind?}`。`resets_at` 為 epoch 秒；`error_kind` 為 `auth_expired`、`active_expired` 或 `network`。
  - `exhausted.json`：switcher-run 的用完標記，鍵為 slot id。
  - `codex.lock`：跨程序檔案鎖（`core/filelock.ts`）。**凡是讀寫 slot 的 token 或 `auth.json` 的路徑，都持有這把鎖**：存 slot、sync back、refresh（讀 slot → HTTP → 寫回整段）、切換、派工換帳號。
    - 鎖逾時 `staleMs` = 2 分鐘。
    - GUI 拿不到鎖時，手動操作回傳 `err.codexBusy`，不重試；輪詢與自動切換略過本輪。
  - `login/`：新增帳號時暫用的 `CODEX_HOME`。App 啟動、取消、逾時、完成時都清空。
- **帳號識別**：解 `id_token`（只做 base64 解碼，不驗簽），取 `https://api.openai.com/auth.chatgpt_user_id` 加 `tokens.account_id`。兩者相同視為同一帳號；email 只做顯示。
- **目前帳號**：讀 `auth.json` 的識別，和 slots 比對（`currentCodexSlotId`）。
  - `auth.json` 不存在（例如 `config.toml` 設成 keyring 儲存）、`auth_mode` 不是 `chatgpt`、或解析失敗，都視為「無可管理的登入」。帳號區顯示對應訊息（`codex.noAuthFile`／`codex.notChatgpt`）。
- **未儲存的登入**：`auth.json` 有可管理的登入，但識別不在任何 slot 時（比照 agy 的 `unsavedLogin`，`switcher-run.ts:393-394`）：
  - 手動切換、自動切換、派工換帳號一律拒絕，避免覆蓋使用者的登入。
  - 手動切換顯示 `err.codexUnsavedLogin`（提示先儲存）；自動切換只寫一次 log；派工只用目前帳號，或換下一項。

### 用量與 token

- **用量**：`GET https://chatgpt.com/backend-api/wham/usage`。
  - 標頭：`Authorization: Bearer`、`ChatGPT-Account-Id`、`User-Agent: codex_cli_rs/<版本>`。
  - 視窗依 `limit_window_seconds` 對應：18000 → `five_hour`，604800 → `weekly`，不靠欄位名。
  - 網路錯誤：保留舊數值，只更新 `error`／`error_kind=network`。
- **401 處理**：
  - 非使用中帳號：先嘗試 refresh，失敗才依下方規則處理。
  - 使用中帳號：本程式不 refresh，`error_kind=active_expired`，顯示「token 已過期，開啟 codex 後會自動更新」，不寫 `needs_login`。
- **輪詢**：GUI 依現有用量輪詢間隔（沒有設定時 2 分鐘），用注入的 `net.fetch` 查所有 slot。
  - 使用中帳號用 `auth.json` 的最新 token，其他用 slot 內的 token。
  - 每輪開頭在 `codex.lock` 內執行 `syncCurrentCodexBack`：`auth.json` 識別等於某 slot，且 `last_refresh` 比 slot 新或 tokens 不同時，把整個 `auth.json` 寫回該 slot。這樣使用者在外部登入或 codex 自己 refresh 後，slot 不會留著已作廢的 refresh token。
- **token refresh**（只限非使用中帳號，整段持有 `codex.lock`）：
  - 觸發：access token 的 `exp` 在 24 小時內，或用量查詢回 401。
  - 持鎖後重新讀 slot，再 `POST https://auth.openai.com/oauth/token`，JSON body 為 `{client_id, grant_type:"refresh_token", refresh_token, scope:"openid profile email"}`，`client_id` 取自 `tokens.oauth_provenance.client_id`。
  - 成功：立刻只替換 slot 的 `auth.tokens.{id_token, access_token, refresh_token}` 與 `last_refresh`。寫回失敗時記 `log.codexRefreshWriteFailed`（舊 token 已作廢）並標 `needs_login`。
  - 失敗：
    - 回應 `error` 為 `invalid_grant`，或含 `refresh_token_expired`／`refresh_token_reused`／`refresh_token_invalidated` → 標 `needs_login`。
    - 其他狀態碼或網路錯誤 → 不標記，下輪再試。
  - **未實測**（只有一個帳號）。
- **Codex 版本與安裝偵測**：`findCodex()` 用 `where codex` 找 `codex.cmd`（npm 全域安裝）或 `codex.exe`。`codexVersion()` 執行 `codex --version`，取 `codex-cli X.Y.Z`。兩者都在啟動時做一次並快取，之後每 10 分鐘重新偵測。找不到時 `codexInstalled=false`，不輪詢。

### 程序判定（白名單，`core/codexprocs.ts`）

- **互動式 codex**：符合以下其一，且第一個非旗標參數為空、`resume` 或 `fork`：
  - `codex.exe`，路徑在 npm 的 `@openai/codex…/vendor/` 下；
  - `node …@openai/codex/bin/codex.js`。
  - 其他子指令一律不算互動式：`exec`、`e`、`review`、`login`、`mcp-server`、`mcp`、`app-server`、`cloud`、`apply` 等。
  - 啟動器（node）與它的 codex.exe 子程序算同一個 codex，以最上層的啟動器為準。
- **非互動 codex**：上述程序中，第一個非旗標參數是 `exec`、`e`、`review`、`mcp-server`、`app-server`（不在 `packages/app-server-daemon/` 下的）或其他子指令。
- **daemon**：`codex.exe app-server`，路徑在 `<codexHome>/packages/app-server-daemon/` 下（含 `pid-update-loop`）。
- 掃描節流：沿用 controller 15 秒一次的程序表掃描（`sessions` 掃描的同一份 `listProcesses` 結果），不另外掃。

### 切換（手動與自動共用 `switchCodexAccount`）

1. 取 `codex.lock`，拿不到時回傳 BUSY。有 provider codex 的派工在執行（`dispatchlog.listRunning`）時拒絕。
2. `syncCurrentCodexBack`。目前是未儲存的登入時拒絕（見上）。
3. 立即掃描一次程序表，找出互動式 codex、非互動 codex、daemon。
4. 有互動式 codex 時：
   - 記錄每個 codex 的祖先 shell（沿用 `sessions` 的祖先查找，判定函式改用 codex 版）。
   - `killTree` 最上層程序，最多等 10 秒；逾時就 abort，不切換，記 log。
5. **daemon**：
   - 沒有任何非互動 codex 存活時，結束 daemon 並等它結束（它可能持有舊登入，下次啟動 codex 會自動再開）。
   - 有非互動 codex（手動 exec、MCP）時，不結束 daemon，只換檔，記 `log.codexDaemonKept`。
6. 用 `writeJsonAtomic` 把目標 slot 的 `auth` 寫入 `auth.json`，再讀回確認識別相符。不符時把原本的 `auth.json` 寫回，並回報錯誤。
7. 放鎖，然後接續步驟 4 結束的 codex：
   - 依祖先 shell 分組：每個 shell 用 `coninject.injectSubmit` 輸入 `codex resume --last`（自動切換因 `limit_reached` 觸發時，附上 `"<continue_prompt>"`）。`resume --last` 預設只找該 shell 目前目錄的 session。
   - **同一個 cwd 有多個互動式 codex** 時，無法得知 cwd，所以 `ProcInfo` 改以「同一個父 shell」判斷：
     - 每個 shell 只注入一次。
     - 若多個 shell 的 codex 在步驟 4 前都在執行，只有第一個用 `--last`，其餘注入 `codex resume`（picker），並通知 `notify.codexResumeManual`。
   - 父程序不是 PowerShell／cmd，或注入失敗時，開 wt 新分頁執行 `codex resume`（picker，因為無法得知 cwd），並記 log。
8. 寫事件紀錄（`log.codexSwitched`／`log.codexAutoSwitched`），發通知。

`switch_mode` 對 Codex 一律視為 `restart`；live 模式要等有第二個帳號實測後才評估。

### 自動切換（`core/codexmonitor.ts`，純函式；使用者 2026-11-17 決定「用完才切，達門檻只通知」）

`decideCodex({usage, thresholds, hasInteractive, notifiedKey, lastSwitchAt, now})` 回傳 `{action: 'none'|'notify'|'switch', continue: boolean}`：

- `usage.limit_reached` 為 true → `switch`（`continue: hasInteractive`）。此時 codex 已停下，不會中斷回合。
- 任一視窗達門檻（`five_hour ≥ threshold` 或 `weekly ≥ threshold_weekly`）：
  - 沒有互動式 codex → `switch`（`continue: false`），只換檔。
  - 有互動式 codex → `notify`，同一個 `resets_at` 只通知一次（`notify.codexThreshold*`）。
- 用量快取超過 10 分鐘 → `none`，等下一次輪詢更新後再判斷。
- 切換後 2 分鐘內一律 `none`（防抖，避免用量快取還沒更新就再切）。
- 只在設定 `auto_switch` 開啟時執行（沿用 Claude 的開關）。

**選下一個帳號** `pickNextCodex`：
- 排除：使用中帳號、`needs_login`、`limit_reached`，以及任一視窗達門檻且 `resets_at` 未到的帳號。
- 排序：用量快取較新的優先（超過 10 分鐘的排後面，不直接排除），再依 5 小時用量由低到高。
- switcher-run 的 `pickCodexCandidates` 用同一個排除與排序函式，另外再排除 `exhausted.json` 未到期的帳號。

都不可用時不切換，通知 `notify.codexAllExhausted*`，並顯示最早的 `resets_at`；同一個重置時間只通知一次。

**掛載位置**：在 controller 的 `tick()` 外層，與 `tickInner` 分開呼叫 `codexTick()`：
- 各自 try/catch，互不影響。
- 有自己的重入防護 `codexBusy`。
- 不受 `tickInner` 早退影響。

### 新增帳號（瀏覽器登入）

1. 清空 `login/`。由 main 直接 `spawn` 執行 `codex login`（不開 wt 視窗；npm 的 `codex.cmd` 以 `cmd /c` 執行），環境變數 `CODEX_HOME=<codexDir>/login`，並保存 pid。`codex login` 會自己開瀏覽器。
2. 每 2 秒檢查 `login/auth.json`，10 分鐘逾時。
   - 出現且 `auth_mode = chatgpt` 時，持 `codex.lock` 存成 slot：識別已存在就更新該 slot 的 `auth` 與 email、plan，名稱沿用；新帳號的預設名稱用 email。
   - 子程序結束但沒有 `auth.json` 時，回報 `err.codexLoginFailed`（包含 keyring 儲存的情況）。
3. 完成、取消、逾時時：
   - `killTree` 該 pid。
   - 結束 cmdline 路徑在 `<codexDir>/login/` 下的 codex 程序（`login/packages/` 的 daemon）。
   - 清空 `login/`。
   - 目前的 `~/.codex/auth.json` 全程不讀寫。
4. 未實測：`codex login` 在別的 `CODEX_HOME` 下是否會啟動 daemon。測試用假 launch 模擬。

### Routing 派工

- `RouteEntry.provider` 增加 `'codex'`（`core/routing.ts:53` 與 `shared/types.ts:140` 兩處）。
  - model 規則：`/^[a-z0-9][a-z0-9._-]*$/i`。
  - `route.providerOnly` 文字改為「claude、agy 或 codex」。
- `switcher-run` 新增 `handleCodexEntry`：
  1. 取 `codex.lock`，持鎖後才讀 slot 與 `auth.json`。
  2. 用 `pickCodexCandidates` 選帳號（見上）。
  3. 目標不是使用中帳號時：
     - 目前是未儲存的登入 → 不切換，略過該帳號。
     - 有互動式 codex，或其他 codex 派工在執行 → 不切換，略過該帳號。
     - 否則 sync back 後替換 `auth.json`。daemon 不結束（不能在派工裡殺使用者的 daemon）。`codex exec` 預設是否經由 daemon 未實測；實測 codex-cli 0.169.0 的 `codex exec` 沒有 `--no-daemon` 旗標，不加。
  4. 登記為執行中（`registerRunning`，provider 為 `codex`），然後放鎖。
  5. 執行 `codex exec -m <model> -s workspace-write --skip-git-repo-check -C <cwd> -o <out> -`，提示由 stdin 傳入，逾時沿用 agy 的設定，stderr 寫入 `<out>.codex.log`。
  6. 判斷結果（與 CLAUDE.md「exit 0 且有輸出一律成功」一致）：
     1. exit 0 且 `--out` 非空 → ok。
     2. 否則若 stderr／log 符合 `/usage_limit_reached|rate_limit_exceeded|UsageLimitReached/` → `markExhausted`，換下一個帳號。只比對 stderr／log，不比對模型回覆。
        - 期限：用量快取中達門檻視窗的較晚 `resets_at`；沒有快取時用現在加 5 小時。
     3. 其他 → failed。
- `--allow` 對 codex 項目不適用：codex 用 `workspace-write` 沙箱，可在 `--cwd` 內執行指令。結果 JSON 加 `note: "allow ignored for codex"`。
- `dispatchlog`：以下 provider 聯集都加 `'codex'`：
  - `RunningRecord.provider`（`dispatchlog.ts:13`，目前是 `'agy'`）
  - `DispatchRecord.provider`
  - `attempts[].provider`
  - 另新增 `codex_account_email`。
- CLAUDE.md 的 scripts 規則：`switcher-run` 可 import `codexauth|codexaccounts|codexprocs|codexmonitor`，不得 import `codexusage`（含網路）。
- UI：
  - `RoutingPanel` 的 provider 下拉加 Codex。
  - 模型輸入的 datalist 由 main 經 AppState 提供 `codexModels`：讀 `<codexHome>/models_cache.json` 的 `models[]`，取 `visibility === 'list'` 的 `slug`，檔案不存在時為空陣列。

### 要改的檔案

| 檔案 | 改什麼 |
|---|---|
| `app/src/core/paths.ts` | `codexHome`、`codexAuthFile`、`codexModelsCacheFile`、`codexDir`、`codexSlotsDir`、`codexUsageDir`、`codexLockFile`、`codexLoginDir`、`codexExhaustedFile` |
| `app/src/core/codexauth.ts`（新） | `CodexAuth` 型別、`readCodexAuth`（strict；不存在回 null）、`writeCodexAuth`、`decodeJwt`、`codexIdentity(auth)` → `{user_id, account_id, email, plan, access_exp}`（不丟例外，缺欄位回 null） |
| `app/src/core/codexaccounts.ts`（新） | `listCodexSlots`、`currentCodexSlotId`、`isUnsavedCodexLogin`、`saveCodexAuthAsSlot(auth, name?)`、`saveCurrentCodex`、`syncCurrentCodexBack`、`writeCodexSlotTokens`、`switchCodexFile(id)`（只做 sync back、寫檔、讀回確認與失敗還原，不碰程序）、`renameCodex`、`deleteCodex`、`setCodexNeedsLogin`。呼叫端持有 `codex.lock`（檔頭註解寫明） |
| `app/src/core/codexusage.ts`（新） | `fetchCodexUsage(auth, version, fetch)`、`refreshCodexToken(auth, fetch)` → `{ok, tokens}`／`{ok:false, kind:'invalid'\|'transient'}`、`readCodexUsage`／`writeCodexUsage`（`SAFE_ID` 檢查） |
| `app/src/core/codexprocs.ts`（新） | `classifyCodexProc`（`interactive`／`noninteractive`／`daemon`／`login`／null）、`codexTopLevel(procs)`、`codexShells(procs)`、`codexResumeCommand(last, prompt\|null)` |
| `app/src/core/codexmonitor.ts`（新） | `decideCodex`、`codexCandidates`（共用排除與排序）、`pickNextCodex`、`earliestCodexReset` |
| `app/src/core/routing.ts` | provider 加 `codex`、model 驗證 |
| `app/src/core/dispatchlog.ts` | provider 聯集三處、`codex_account_email` |
| `app/src/scripts/switcher-run.ts` | `handleCodexEntry`、`pickCodexCandidates`、`runCodex`；測試環境的 `--codex <fake>`，`SWITCHPILOT_FAKE_PROCS` 沿用 |
| `app/src/main/controller.ts` | deps：`codexFetch`、`findCodex`、`codexVersion`、`launchCodexLogin`；輪詢（含 sync back）、refresh、手動操作、新增帳號流程、切換流程、`codexTick`（掛在 `tick()` 外層）、`buildState` 的 codex 欄位 |
| `app/src/shared/types.ts` | `CodexUsageView`、`CodexAccountView`、`CodexLoginView`；`AppState.codexInstalled/codexAuthState/codexAccounts/codexLogin/codexCurrent/codexQuerying/codexModels`；`Api.codexSaveCurrent/codexSwitch/codexRename/codexDelete/codexStartLogin/codexCancelLogin/codexRefreshUsage`；IPC `codex:*`；`RouteEntry.provider`；`DispatchRecentView.provider` |
| `app/src/main/index.ts`、`app/src/preload/index.ts`、`app/src/renderer/src/lib/mock-api.ts` | IPC handler、preload、mock |
| `app/src/renderer/src/components/CodexSection.tsx`（新） | OpenAI 分組的卡片：名稱、email、plan badge、使用中、5 小時與每週兩條進度條（沿用 `AccountCard` 的用量條元件與門檻上色）。操作：儲存目前登入、新增（登入中狀態與取消）、重新命名、刪除、切換。狀態訊息：需要重新登入、使用中 token 過期、未偵測到 Codex CLI、無 auth.json、未儲存的登入 |
| `app/src/renderer/src/pages/AccountsPage.tsx`、`OverviewPage.tsx`、`App.tsx` | OpenAI 分組與新增選單項目、總覽列表、帳號總數 |
| `app/src/renderer/src/components/RoutingPanel.tsx`、`lib/routing.ts`、`pages/DispatchPage.tsx` | provider Codex、datalist、codex 派工顯示 |
| `app/src/shared/i18n/ui.ts`、`main.ts` | `accounts.openaiGroup`、`codex.*`、`err.codex*`、`log.codex*`、`notify.codex*`、`route.providerOnly` |
| `app/tests/helpers.ts` | `KEYS` 加 `SWITCHPILOT_CODEX_HOME` 並建目錄 |
| `app/tests/codex*.test.ts`（新）、`tests/fixtures/fake-codex.cjs`（新） | 單元測試、controller 測試、switcher-run 測試 |
| `CLAUDE.md` | 架構段加 Codex；scripts import 規則 |

### 介面與設定

- 新環境變數：`SWITCHPILOT_CODEX_HOME`（測試與截圖用）。
- 新設定鍵：無。沿用 `threshold`、`threshold_weekly`、`auto_switch`、`continue_prompt`、輪詢間隔。
- routing 範例：`{provider:"codex", model:"gpt-6.1-sol", accounts?:[slotId]}`。

## 任務

| ID | 任務 | 相依 | 完成條件 |
|---|---|---|---|
| T-1 | paths、`tests/helpers.ts`、`codexauth.ts`、`codexaccounts.ts`＋測試 | — | `codexaccounts.test.ts` 通過，涵蓋：存目前登入（新增、同識別更新）、目前帳號偵測、未儲存登入、sync back（新舊判斷）、切換寫檔與讀回、不符時還原、rename、delete、壞掉或不存在的 auth.json 不覆寫 |
| T-2 | `codexusage.ts`＋測試 | T-1 | 假 fetch 測：視窗依秒數對應、401、網路錯誤保留舊值、refresh 只換 tokens、invalid_grant 與暫時錯誤的區分、token 不出現在 error |
| T-3 | `codexprocs.ts`、`codexmonitor.ts`＋測試 | T-1 | 程序分類（TUI、resume、node 啟動器、exec、review、mcp-server、login、daemon、無關程序）、頂層與祖先 shell、decide 各分支（limit_reached、門檻有無互動 codex、只通知一次、快取過舊、防抖）、候選排除與排序、最早重置 |
| T-4 | controller 全部 codex 流程；types、IPC、preload、mock（含 `RouteEntry`／dispatch 型別） | T-1～T-3 | `controller-codex.test.ts` 通過（假 fetch、假程序表、假 launchLogin），涵蓋：切換時非互動 codex 存活不殺 daemon、BUSY、codexTick 例外不影響 Claude tick、未安裝；`npm run typecheck` 通過 |
| T-5 | UI：CodexSection、AccountsPage、Overview、App、i18n | T-4 | typecheck 通過；`i18n.test.ts` 通過；假資料截圖（帳號頁有 OpenAI 分組與兩條用量；另一張 `codexInstalled=false`） |
| T-6 | routing、dispatchlog、switcher-run、RoutingPanel、DispatchPage＋測試 | T-1～T-3、T-4 的型別 | `switcher-run.test.ts` 新增：選帳號、切換、額度錯誤換帳號、互動 codex 執行中不切換、未儲存登入不切換、模型回覆含 usage limit 字樣仍算 ok、exit code |
| T-7 | CLAUDE.md、PROJECT_LOG | T-1～T-6 | 文件更新 |

T-5 與 T-6 可在 T-4 完成後平行。

## 驗證計畫

| AC | 驗證方式 | 證據 |
|---|---|---|
| AC-1 | 假資料截圖（帳號頁） | 截圖 png |
| AC-2 | `codexaccounts.test.ts`、`controller-codex.test.ts`（假 launch 寫 `login/auth.json`）；真實：使用者按「儲存目前登入」 | 測試名稱；使用者確認 |
| AC-3 | `codexusage.test.ts`、controller 輪詢測試；真實：使用者帳號顯示用量 | 測試名稱；使用者確認 |
| AC-4 | controller 切換測試 | 測試名稱；**真實未驗證** |
| AC-5 | controller 測試（假程序表：kill、daemon 處理、inject `codex resume --last`、多 shell） | 測試名稱；**真實未驗證** |
| AC-6、AC-7 | `codexmonitor.test.ts`、controller 自動切換測試 | 測試名稱；**真實未驗證** |
| AC-8 | `switcher-run.test.ts`（fake-codex） | 測試名稱；真實可由使用者用單一帳號試派工 |
| AC-9 | 既有測試全部通過；controller 測試確認 codex 例外不影響 Claude tick；`codexInstalled=false` 截圖 | `npm test` 結果行、截圖 |

## 邊界情況與風險

- **未公開介面**：`wham/usage`、`oauth/token` 可能變動。失敗只影響 Codex 區塊，顯示錯誤字樣，不丟例外。
- **daemon 持有登入**：切換時沒有非互動 codex 才結束 daemon。有的話只換檔，可能要等 daemon 重啟才生效，記 log。Codex Desktop 若共用 daemon 也會被結束（需求不做 Desktop，記為已知限制）。
- **`resume --last` 依 cwd**：使用者在 codex 內換過目錄可能接錯；新分頁只能開 picker。記為已知限制。
- **跨程序競態**：refresh、sync back、切換、派工全部持 `codex.lock`，且持鎖後才讀 slot。
- **refresh token 輪替**：未實測。只 refresh 非使用中帳號，每輪先 sync back。
- **`auth.json` 壞掉或不存在**：不覆寫、不切換，顯示對應訊息。
- **`login/` 殘留 token**：啟動、取消、逾時、完成時都清空。
- **token 不入 log**：錯誤訊息只用 i18n 鍵加 HTTP 狀態碼。
- **回退方式**：Codex 功能集中在新檔案與 controller 的 `codex*` 方法。出問題時讓 `codexTick` 與輪詢早退，或 revert commit。`~/.codex/auth.json` 切換前已同步回 slot，可手動還原。

## 審查紀錄

| 來源 | 意見 | 處理 |
|---|---|---|
| Claude Sonnet 子代理 | 1. 程序判定用黑名單，會誤殺 exec／mcp-server，也會殺共用 daemon | 採用：改白名單分類；有非互動 codex 時不殺 daemon；補測試 |
| 同上 | 2. 登入程序無法由 cmdline 辨識；`login/` 殘留 token；keyring 儲存時沒有 auth.json | 採用：main 直接 spawn 並保存 pid；依路徑清 daemon；各時機清空 `login/`；`err.codexLoginFailed` |
| 同上 | 3. refresh 只持程序內的鎖，和 switcher-run 有競態 | 採用：refresh 整段持 `codex.lock`、持鎖後重讀；寫回失敗記 log；區分 invalid_grant 與暫時錯誤 |
| 同上 | 4. 缺少未儲存登入的防護 | 採用：手動、自動、派工三條路徑都拒絕 |
| 同上 | 5. idle 啟發式不穩，逾時強切會中斷回合 | 採用（使用者決定）：達門檻只通知，`limit_reached` 或沒有 codex 時才切 |
| 同上 | 6. 掛在 `tickInner` 末端會被早退（`controller.ts:1082-1085`）或例外跳過 | 採用：在 `tick()` 外層獨立 try/catch 與重入防護 |
| 同上 | 7. 結果判斷順序和 CLAUDE.md 矛盾；`/usage limit/i` 太寬；5 小時期限在每週用完時太短 | 採用 |
| 同上 | 8. 只在切換時 sync back 不夠 | 採用：每輪輪詢都 sync back |
| 同上 | 9. 使用中帳號 401 會誤報需要重新登入 | 採用：`active_expired` 獨立訊息 |
| 同上 | 10. 同 cwd 多個 codex 都會接到同一個 session | 採用：每個 shell 注入一次，只有第一個用 `--last`，其餘開 picker 並通知 |
| 同上 | 11. findCodex／版本、未安裝驗證、T-6 相依、scripts import 規則、dispatchlog 三處聯集 | 採用 |
| 同上 | 12. 快取過舊就排除，網路持續失敗時選不到帳號；鎖逾時 | 採用：過舊只降排序；`staleMs` 2 分鐘，拿不到鎖回 BUSY |

## 實作偏差

- 派工指令不使用 `--no-daemon`：codex-cli 0.169.0 的 `codex exec --help` 沒有此旗標（會 `unexpected argument`），已移除。
