# 規格：GitHub Copilot CLI 多帳號管理

對應需求：[1-requirements.md](1-requirements.md)

## 設計

Copilot 是第四個 provider，結構比照 Codex（`docs/work/codex-accounts/2-spec.md`）：slot 目錄、額度快取、跨程序檔案鎖、GUI 輪詢、`copilotTick`、switcher-run 派工。和 Codex 的差別：

- token（`gho_…`）不會過期、沒有 refresh；CLI 把每個帳號的 token 分開存在認證管理員（target 含 login），切換不會覆蓋其他帳號的 token。所以**不需要 sync back、refresh，也不需要「未儲存登入時拒絕切換」**（只顯示儲存提示）。
- 額度只有一個每月視窗（premium requests）。
- 派工用 `COPILOT_GITHUB_TOKEN` 環境變數指定帳號，不改使用者的登入。

### 資料與檔案

- **Copilot 設定資料夾**：`paths.copilotHome()` = `envVar('COPILOT_HOME')`（`SWITCHPILOT_COPILOT_HOME`）→ `process.env.COPILOT_HOME` → `~/.copilot`。`paths.copilotConfigFile()` = `<copilotHome>/config.json`、`paths.copilotSessionDir()` = `<copilotHome>/session-state`。
- **config.json 格式**：開頭可能有 `//` 註解行，之後是 JSON。讀取：去掉 `{` 之前的所有 `//` 行再 `JSON.parse`；解析失敗視為壞檔（不得覆寫）。寫入：原樣保留原本的註解行，其後接 `JSON.stringify(obj, null, 2)`，用既有的 `storage.writeFileAtomic`（`storage.ts:44`）。只改 `lastLoggedInUser` 與 `loggedInUsers`，其他欄位原樣保留。
- **App 資料** `paths.copilotDir()` = `<appDir>/copilot/`：
  - `slots/<id>.json`：`{id, name, host, login, token, plan, saved_at, needs_login?}`。id 沿用 Codex 的 6 位十六進位（`ID_RE`，`codexaccounts.ts:39`），快取讀寫也用同一個檢查。`host` 目前只接受 `https://github.com`。識別 = `host`＋`login`（login 比對不分大小寫）。
  - `usage/<id>.json`：`CopilotUsage {ts, plan, sku, premium:{entitlement, remaining, used_percent, unlimited, overage_permitted}|null, resets_at, limit_reached, error, error_kind?}`。`resets_at` 為 epoch 秒（取 `quota_reset_date_utc`）；`used_percent = 100 - percent_remaining`；`limit_reached = !unlimited && !overage_permitted && remaining <= 0`；`error_kind` 為 `auth_expired`、`forbidden` 或 `network`。API 回應缺 `premium_interactions` 時 `premium=null`、`limit_reached=false`（視為無資料：不切換、不擋候選、卡片顯示「無額度資料」）。`entitlement=0` 且非 unlimited 的帳號 `limit_reached=true`，卡片顯示「沒有 premium 額度」，不列為候選。
  - `exhausted.json`：switcher-run 的用完標記，鍵為 `exKey(slotId, model)`（同 Codex，`switcher-run.ts:592`；0x 倍率模型在額度用完後仍可用）。
  - `copilot.lock`：跨程序檔案鎖（`core/filelock.ts`，`staleMs` 10 分鐘，同 `CODEX_LOCK_STALE_MS`，`codexaccounts.ts:15`）。寫 slot、寫 `config.json`、寫認證管理員、寫 `exhausted.json` 時持有。GUI 拿不到鎖時手動操作回 `err.copilotBusy`；輪詢與自動切換略過本輪。
  - `login/`：新增帳號時暫用的 `COPILOT_HOME`。App 啟動、取消、逾時、完成時都清空。
- **認證管理員**（`core/copilotcred.ts`）：沿用 `agycred.ps1`（已支援 `-Target`，blob 以 base64 進出），不改 ps1。
  - 主要 target：`<host>:<login>.copilot-cli`，user `<host>:<login>`；次要 target：`<host>:<login>:github.copilot-cli`，user `<host>:<login>:github`（實測兩筆內容相同，CLI 讀哪一筆未知）。
  - blob 編碼：讀取時若第 2 個 byte 為 0 用 UTF-16LE 解碼，否則 UTF-8，去掉結尾 `\0` 與空白；寫入一律 UTF-16LE（同實測）。
  - `readCopilotToken(host, login)`：先讀主要、再讀次要，取第一個 `gho_`／`ghu_`／`github_pat_` 開頭的值；都沒有回 null。
  - `ensureCopilotToken(host, login, token)`：兩個 target 中**不存在**的才寫入 slot 的 token；已存在的不覆蓋（可能是 CLI 較新的登入）。
  - 錯誤訊息不得含 token、blob、stdout。
- **目前帳號**：`config.json` 的 `lastLoggedInUser`（沒有時取 `loggedInUsers[0]`），和 slots 以識別比對（`currentCopilotSlotId`）。`copilotAuthState`：
  - `none`：config 不存在或沒有登入帳號；
  - `broken`：config 解析失敗；
  - `env_override`：GUI 程序的環境有（文案寫「SwitchPilot 偵測到環境變數…，你的終端機可能也有」） `COPILOT_GITHUB_TOKEN`／`GH_TOKEN`／`GITHUB_TOKEN`（只提示，不影響其他功能）；
  - `unsaved`：目前帳號不在 slots；
  - `ok`。

### 額度

- `GET https://api.github.com/copilot_internal/user`，標頭 `Authorization: token <token>`、`Accept: application/json`、`User-Agent: SwitchPilot`，由 main 注入的 `net.fetch` 執行。
- 解析 `quota_snapshots.premium_interactions`、`copilot_plan`、`access_type_sku`、`quota_reset_date_utc`；欄位缺少時對應值為 null，不丟例外。
- 401：
  1. 讀認證管理員中該 login 的 token；和 slot 的不同時，用它重查一次，成功就把 slot 的 `token` 換成它（持鎖、持鎖後重讀 slot）。
  2. 仍失敗 → `error_kind=auth_expired`，slot 標 `needs_login`。之後成功查到時清除 `needs_login`。
- 403（可能是限流或沒有 Copilot 授權）：保留舊數值，`error_kind=forbidden`，不標 `needs_login`。
- 網路錯誤或其他狀態碼：保留舊數值，只更新 `error`／`error_kind=network`。
- 輪詢：沿用現有用量輪詢間隔（最少 30 秒），GUI 查所有 slot；手動重新整理立即查。輪詢中再按重新整理不重複執行（同 `codexRefreshUsage`，`controller.ts:2451-2457`）；未安裝時回 `err.copilotNotInstalled`。輪詢只在寫 slot（換 token、標 needs_login）時短暫持鎖，拿不到鎖就略過該次寫入。
- **安裝偵測** `findCopilot()`：依序 `%LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe`、`where copilot`（取 `.exe`／`.cmd`）。`copilotVersion()` 執行 `<bin> --version`，取 `GitHub Copilot CLI X.Y.Z`。啟動時偵測、每 10 分鐘重測。找不到時 `copilotInstalled=false`，不輪詢。截圖模式（`DISABLE_POLL`）與 `SWITCHPILOT_FAKE_COPILOT=1` 時不偵測。

### 程序判定（`core/copilotprocs.ts`）

- **Copilot 程序**：`ProcInfo.name` 為 `copilot.exe`，或 node 且 cmdline 含 `@github/copilot`（npm 安裝）。
- cmdline 先切成 token（處理引號），比對一律以 token 為單位，`--x=value` 形式取 `=` 前的部分。
- **非互動**：任何 token 為 `-p`、`--prompt`、`--acp`、`--server`、`--connect`；或子指令黑名單中的字（`login`、`help`、`init`、`config`、`update`、`version`、`workflow`、`sessions`、`memories`、`plugin`、`mcp`、`skill`、`instruction`、`lsp`、`sandbox`、`completion`、`app`）出現在第一個 token（執行檔）之後、且前一個 token 不是旗標的位置。
- **login 程序**：上述子指令為 `login`。
- **互動式**：其他 Copilot 程序（含 `--resume`、`--resume <id>`、`--continue`、`-i "<prompt>"`、`--model x`）。用子指令黑名單判斷，不需要知道哪些旗標帶值。
  - node 啟動器與其 copilot 子程序算同一個，以最上層為準。
  - 測試案例須含：`copilot`、`copilot --resume`、`copilot --resume <id> -i "continue"`、`copilot --continue -i login`（`-i` 的值恰為子指令名稱，判為非互動，記為已知限制）、`copilot -p x`、`copilot --prompt=x`、`copilot login`、路徑含 `-p` 字樣的 exe。
- **非互動**：其他 Copilot 程序（`-p`、`--acp` 等）。切換時不結束。
- **session 對應**：`<copilotSessionDir>/<id>/inuse.<pid>.lock` 存在 → pid 對應 session `<id>`（實測）。`copilotSessionOf(pids)` 接收最上層程序與其所有後代的 pid，掃描目錄，找不到回 null。實測（1.0.113）：鎖檔 pid 即最上層 `copilot.exe`（父程序為 PowerShell）。
- 掃描沿用 controller 15 秒一次的程序表，不另外掃。

### 切換（手動與自動共用 `switchCopilotAccount`）

`switch_mode` 對 Copilot 一律視為 `restart`；live 待實測。

1. 取 `copilot.lock`，拿不到回 BUSY。`config.json` 壞檔時拒絕（`err.copilotConfigBroken`）。
2. 立即掃描程序表，找出互動式 copilot（最上層）與各自的祖先 shell（沿用 codex 的祖先查找）、session id。
3. 有互動式 copilot：`killTree` 最上層程序，最多等 10 秒；逾時 abort，不切換，記 log。
4. `ensureCopilotToken(目標)`；再改 `config.json`：`lastLoggedInUser = {host, login}`，`loggedInUsers` 沒有該帳號時加入 `{host, login, kind:"githubDotCom"}`。寫完讀回確認 `lastLoggedInUser` 相符，不符就寫回原內容並回報錯誤。
5. 放鎖，接續步驟 3 結束的 copilot：每個祖先 shell 注入一次（`coninject.injectSubmit`）：
   - 執行檔用絕對路徑（copilot 不在 PATH）：取被結束程序的 exe 路徑（`ProcInfo` 的執行檔路徑或 cmdline 第一個 token），沒有就用 `findCopilot()` 的結果。路徑含空白時 PowerShell 用 `& "<路徑>"`、cmd 用 `"<路徑>"`；不含空白直接用。wt 新分頁同樣用絕對路徑。
   - 有 session id → `<copilot> --resume <id>`；沒有 → `<copilot> --continue`。
   - 自動切換因 `limit_reached` 觸發且 `continue_prompt` 非空時，接著加 `-i "<continue_prompt>"`（1.0.113 的 `--help` 已確認 `-i, --interactive <prompt>` 存在）。
   - 父程序不是 PowerShell／cmd，或注入失敗：開 wt 新分頁執行同一指令，記 log。
6. 寫事件紀錄（`log.copilotSwitched`／`log.copilotAutoSwitched`），發通知。

### 自動切換（`core/copilotmonitor.ts`，純函式）

`decideCopilot({usage, thresholds, hasInteractive, notifiedKey, lastSwitchAt, now})` → `{action:'none'|'notify'|'switch', continue:boolean, key?}`：

- 使用中帳號沒有快取、快取超過 10 分鐘、切換後 2 分鐘內 → `none`。
- `limit_reached` → `switch`（`continue: hasInteractive`）。
- `premium` 為 null → `none`。
- `premium.unlimited` 為 false 且 `used_percent ≥ thresholds.seven_day`（型別 `Thresholds`，同 Codex 的簽名）：沒有互動 copilot → `switch`（`continue:false`）；有 → `notify`，同一個 `resets_at` 只通知一次。
- 只在 `auto_switch` 開啟時執行。

`copilotCandidates(slots, usages, thresholds, now)`：排除使用中、`needs_login`、`limit_reached` 且 `resets_at` 未到、`used_percent ≥ thresholds.seven_day` 且 `resets_at` 未到；排序：快取新（10 分鐘內）優先，再依 `used_percent` 低到高；unlimited 視為 0%。`pickNextCopilot` 取第一個。都不可用時通知 `notify.copilotAllExhausted`（含最早 `resets_at`），同一個重置時間只通知一次。switcher-run 另外排除 `exhausted.json` 未到期的帳號。

掛載：controller `tick()` 外層，與 `tickInner`、`codexTick` 各自 try/catch，重入防護 `copilotBusy`。

### 新增帳號

1. 清空 `login/`。main `spawn` `<copilot> login --web-flow`（強制瀏覽器流程，避免退回看不到驗證碼的 device code；不開視窗，`stdio: 'ignore'`，`windowsHide`；`.cmd` 以 `cmd /d /s /c` 執行，同 `defaultLaunchCodexLogin`，`controller.ts:285-291`），環境變數 `COPILOT_HOME=<copilotDir>/login`，並移除 `COPILOT_GITHUB_TOKEN`／`GH_TOKEN`／`GITHUB_TOKEN`；保存 pid。CLI 會自己開瀏覽器。
2. 每 2 秒讀 `login/config.json`，10 分鐘逾時。出現 `lastLoggedInUser`（或 `loggedInUsers[0]`）時：讀該 login 的認證管理員 token（讀不到時每 1 秒重試，最多 5 秒，因為 config 可能先於 token 寫入）；有 token 就持鎖存成 slot（識別已存在則只更新 token，名稱沿用；新帳號預設名稱為 login），並立刻查一次額度。沒有 token → `err.copilotLoginFailed`（例如認證管理員無法使用、CLI 改存明文 config；**未實測**暫用 `COPILOT_HOME` 時 token 是否仍存進認證管理員）。
   - 登入的是已存在的 login 時，CLI 會覆寫該帳號在認證管理員的 token；舊 token 在 GitHub 端仍有效，執行中的 CLI 已載入 token 不受影響，記為已知行為。
3. 子程序結束但沒有登入結果 → `err.copilotLoginFailed`。
4. 完成、取消、逾時：pid 存活才 `killTree`；清空 `login/`。真實 `~/.copilot/config.json` 全程不讀寫。新帳號的認證管理員項目保留（切換需要）。
5. 「儲存目前登入」：讀 `config.json` 的目前帳號＋認證管理員 token 存成 slot；沒有 token 時回 `err.copilotNoToken`。

### Routing 派工

- `RouteEntry.provider` 加 `'copilot'`（`core/routing.ts`、`shared/types.ts`、`switcher-run.ts` 的型別），model 規則同 codex，`route.providerOnly` 文字加 copilot。
- `dispatchlog`：`RunningRecord`／`DispatchRecord`／`attempts[].provider` 加 `'copilot'`，新增 `copilot_account_login`。
- switcher-run `handleCopilotEntry`：
  1. 讀 slots、額度快取（`copilotusagecache.ts`，無網路）、`exhausted.json`；用 `copilotCandidates`（**不排除使用中帳號**：派工不換使用者的登入）挑帳號；`accounts` 有設定時只用清單中的。
  2. 不需要鎖、不切換、不檢查互動 copilot。套用 `max_concurrent_per_account`：`running.filter(r => r.provider === 'copilot' && r.slot_id === slot.id)` 達上限時記 `account_busy` 換下一個帳號（同 Codex，`switcher-run.ts:824`）。登記 `registerRunning`（provider `copilot`）。
  3. 執行 `<copilot> -p <提示> -s --no-ask-user --no-auto-update --model <model> -C <cwd> --add-dir <cwd>`；每個 `--allow "<cmd>"` 轉成 `--allow-tool "shell(<cmd>)"`，並一律加 `--allow-tool write`。環境變數：複製 `process.env`，刪除 `GH_TOKEN`／`GITHUB_TOKEN`，設 `COPILOT_GITHUB_TOKEN=<slot token>`。
     - 提示超過 8000 字元時，`-p` 改傳 `Read the file <提示檔絕對路徑> and follow the instructions in it exactly.`，並加 `--add-dir <提示檔目錄>`。
     - stdout 寫入 `--out`；stderr 寫入 `<out>.copilot.log`；逾時沿用 agy 設定。
  4. 判斷：exit 0 且 `--out` 非空 → ok；否則 stderr 符合 `/premium request(s)? (allowance|limit)|quota[_ ]exceeded|exceeded your .*(allowance|quota)/i`（不認單獨的 429：可能只是短暫限流） → `markCopilotExhausted`（期限：快取的 `resets_at`，沒有則現在＋24 小時，持 `copilot.lock`），換下一個帳號；其他 → failed。只比對 stderr。
- 測試：`SWITCHPILOT_COPILOT_BIN`（僅 `SWITCHPILOT_TEST=1`）指向 `tests/fixtures/fake-copilot.cjs`。
- **既有判斷要改**：`controller.ts:221` 的 `agyDispatchRunning`、`switcher-run.ts:440` 與 `:453` 目前是 `provider !== 'codex'`，copilot 派工會被當成 agy → 一律改成 `provider === 'agy'`。`switcher-run` 結尾的總結訊息（約 `:946`）補 copilot 分支。
- CLAUDE.md scripts 規則：`switcher-run` 可 import `copilotaccounts|copilotprocs|copilotmonitor|copilotusagecache`，不得 import `copilotusage`（網路）與 `copilotcred`（不需要）。
- UI：`RoutingPanel` provider 下拉加 Copilot；模型 datalist 由 AppState `copilotModels` 提供（固定清單為空陣列即可，使用者自行輸入；`auto` 為建議值）。

### 要改的檔案

| 檔案 | 改什麼 |
|---|---|
| `app/src/core/paths.ts` | `copilotHome`、`copilotConfigFile`、`copilotSessionDir`、`copilotDir`、`copilotSlotsDir`、`copilotUsageDir`、`copilotLoginDir`、`copilotLockFile`、`copilotExhaustedFile` |
| `app/src/core/copilotconfig.ts`（新） | `readCopilotConfig(file)` → `{header, data}`／null（不存在）／throw（壞檔）、`writeCopilotConfig`、`currentCopilotUser(data)`、`setCopilotUser(data, host, login)` |
| `app/src/core/copilotcred.ts`（新） | `CopilotCredOps {read(host,login), ensure(host,login,token)}`、`defaultCopilotCredOps(ps1Path?, exec?)`（用 agycred.ps1 `-Target`）、blob 編解碼 |
| `app/src/core/copilotaccounts.ts`（新） | `listCopilotSlots`、`currentCopilotSlotId`、`copilotAuthState`、`saveCopilotSlot({host,login,token,plan?}, name?)`、`writeCopilotSlotToken`、`setCopilotNeedsLogin`、`renameCopilot`、`deleteCopilot`、`switchCopilotConfig(id)`（只改 config.json＋讀回確認＋失敗還原）。呼叫端持鎖 |
| `app/src/core/copilotusage.ts`（新） | `fetchCopilotUsage(token, fetch)` → `{ok, usage}`／`{ok:false, kind:'auth'\|'network', status?}`、`parseCopilotUser(json)` |
| `app/src/core/copilotusagecache.ts`（新） | `readCopilotUsage`／`writeCopilotUsage`（id 檢查同 `ID_RE`），無網路 |
| `app/src/core/copilotprocs.ts`（新） | `classifyCopilotProc`、`copilotTopLevel`、`copilotSessionOf(pids)`、`copilotResumeCommand(exe, shellKind, sessionId\|null, prompt\|null)` |
| `app/src/core/copilotmonitor.ts`（新） | `decideCopilot`、`copilotCandidates`、`pickNextCopilot`、`earliestCopilotReset`、`copilotAvailableAt` |
| `app/src/core/routing.ts`、`dispatchlog.ts` | provider 加 `copilot`、`copilot_account_login` |
| `app/src/scripts/switcher-run.ts` | `handleCopilotEntry`、`markCopilotExhausted`、`copilotBin`；`:440`、`:453` 改 `provider === 'agy'`；總結訊息 copilot 分支 |
| `app/src/main/controller.ts` | `:221` `agyDispatchRunning` 改 `provider === 'agy'`；deps：`copilotFetch`（同 codexFetch 的 net.fetch）、`findCopilot`、`copilotVersion`、`launchCopilotLogin`、`copilotCred`；輪詢、手動操作（刪除使用中帳號拒絕，同 `controller.ts:2509`）、新增帳號、切換、`copilotTick`、`buildState`（每張卡片含 `usage.ts` 更新時間） |
| `app/src/shared/types.ts` | `CopilotUsageView`、`CopilotAccountView`、`CopilotLoginView`；`AppState.copilotInstalled/copilotVersion/copilotAuthState/copilotAccounts/copilotLogin/copilotQuerying/copilotModels`；`Api.copilotSaveCurrent/copilotSwitch/copilotRename/copilotDelete/copilotStartLogin/copilotCancelLogin/copilotRefreshUsage`；IPC `copilot:*`；provider 聯集 |
| `app/src/main/index.ts`、`preload/index.ts`、`renderer/src/lib/mock-api.ts` | IPC、preload、mock（mock 給 2 個帳號：一個 40%、一個 unlimited） |
| `app/src/renderer/src/components/CopilotSection.tsx`（新） | GitHub 分組：卡片（名稱、login、plan badge、使用中、資料更新時間、刪除選單在使用中時停用、一條「每月 premium requests」用量條：`已用/總額`、百分比、重置日，用 `UsageBar` 與 `threshold_weekly` 上色；unlimited 顯示「無限」）。狀態訊息：未偵測到、無登入、config 壞檔、環境變數覆蓋、未儲存登入（附儲存按鈕）、需要重新登入、登入中／失敗／完成 |
| `app/src/renderer/src/pages/AccountsPage.tsx`、`OverviewPage.tsx`、`App.tsx` | GitHub 分組、新增選單兩項、總覽、對話框狀態 |
| `app/src/renderer/src/components/RoutingPanel.tsx`、`lib/routing.ts`、`pages/DispatchPage.tsx` | provider Copilot、派工顯示 login |
| `app/src/shared/i18n/ui.ts`、`main.ts` | `accounts.githubGroup`、`accounts.loginNewCopilot`、`accounts.saveCurrentCopilot`、`copilot.*`、`err.copilot*`、`log.copilot*`、`notify.copilot*`、`route.providerOnly` |
| `app/tests/helpers.ts` | `KEYS` 加 `SWITCHPILOT_COPILOT_HOME` 並建目錄 |
| `app/tests/copilot*.test.ts`、`tests/fixtures/fake-copilot.cjs`（新） | 單元、controller、switcher-run 測試 |
| `CLAUDE.md` | 加 Copilot 一節、scripts import 規則 |

### 介面與設定

- 新環境變數：`SWITCHPILOT_COPILOT_HOME`、`SWITCHPILOT_COPILOT_BIN`（測試）、`SWITCHPILOT_FAKE_COPILOT`。
- 新設定鍵：無。沿用 `threshold_weekly`、`auto_switch`、`continue_prompt`、輪詢間隔。
- routing 範例：`{provider:"copilot", model:"auto", accounts?:[slotId]}`。

## 任務

| ID | 任務 | 相依 | 完成條件 |
|---|---|---|---|
| T-1 | paths、storage、helpers、`copilotconfig`、`copilotcred`、`copilotaccounts`、`copilotusagecache`＋測試 | — | `copilotaccounts.test.ts`：config 讀寫保留註解與其他欄位、壞檔不覆寫、目前帳號、authState 各狀態、存 slot（新增、同識別更新、login 大小寫）、切換寫回確認與失敗還原、rename、delete；cred blob UTF-16／UTF-8 解碼、ensure 不覆蓋已存在項目（假 exec） |
| T-2 | `copilotusage`＋測試 | T-1 | 假 fetch：解析實測回應（見需求）、unlimited、缺欄位、401、網路錯誤、token 不出現在 error |
| T-3 | `copilotprocs`、`copilotmonitor`＋測試 | T-1 | 分類（互動、帶旗標、`-p`、`--acp`、login、子指令、node 啟動器、無關程序）、session 對應（假 session-state）、resume 指令、decide 各分支、候選排除與排序、最早重置 |
| T-4 | controller、types、IPC、preload、mock | T-1～T-3 | `controller-copilot.test.ts`：輪詢與 401 改用認證管理員 token、新增帳號（假 launch 寫 `login/config.json`）、切換（kill、改 config、inject `--resume <id>`）、BUSY、`copilotTick` 例外不影響 Claude／Codex tick、未安裝；typecheck 通過 |
| T-5 | UI＋i18n | T-4 | typecheck、`i18n.test.ts` 通過；假資料截圖（GitHub 分組；另一張 `copilotInstalled=false`） |
| T-6 | routing、dispatchlog、switcher-run、RoutingPanel、DispatchPage＋測試 | T-1～T-3、T-4 型別 | `switcher-run.test.ts`：選帳號（含使用中）、`COPILOT_GITHUB_TOKEN` 傳給子程序且移除 `GH_TOKEN`、`--allow` 轉 `--allow-tool`、長提示改傳檔案、額度錯誤換帳號、回覆含字樣仍算 ok |
| T-7 | CLAUDE.md、PROJECT_LOG | 全部 | 文件更新 |

T-2、T-3 可在 T-1 後平行；T-5、T-6 可在 T-4 後平行。

## 驗證計畫

| AC | 驗證方式 | 證據 |
|---|---|---|
| AC-1 | 假資料截圖 | png |
| AC-2 | 單元與 controller 測試；真實：使用者按「儲存目前登入」 | 測試名稱；使用者確認 |
| AC-3 | `copilotusage.test.ts`、controller 輪詢測試；真實：卡片顯示 200 次額度 | 測試名稱；使用者確認 |
| AC-4、AC-5 | controller 切換測試 | 測試名稱；**真實未驗證** |
| AC-6、AC-7 | `copilotmonitor.test.ts`、controller 自動切換測試 | 測試名稱；**真實未驗證** |
| AC-8 | `switcher-run.test.ts`（fake-copilot）；真實可用單一帳號試派工 | 測試名稱 |
| AC-9 | 全套測試通過；controller 例外隔離測試；未安裝截圖 | `npm test` 結果行、截圖 |

## 邊界情況與風險

- **未公開介面**：`copilot_internal/user` 可能變動；失敗只影響 GitHub 區塊。
- **`lastLoggedInUser` 未必決定帳號**：切換後若 CLI 仍用舊帳號，屬未實測風險；回退方式為使用者在 CLI 內 `/user switch`。記為已知限制。
- **執行中的 copilot 改寫 config.json**：切換前已結束互動式 copilot；非互動 copilot 可能在結束時寫回，記為已知限制。
- **環境變數覆蓋**：使用者環境有 `GH_TOKEN` 等時，CLI 一律用它，切換無效 → 顯示 `env_override` 提示。
- **token 存 slot 明文**：同 Claude／Codex slot 的做法（`~/.switchpilot` 使用者目錄）。
- **派工不排除使用中帳號**：派工與使用者互動同帳號會一起消耗額度，符合「不改使用者登入」的設計。
- **回退**：功能集中在新檔與 controller 的 `copilot*` 方法；出問題讓 `copilotTick` 與輪詢早退，或 revert。

## 審查紀錄

| 來源 | 意見 | 處理 |
|---|---|---|
| Claude Sonnet 子代理 | 1. `provider !== 'codex'` 三處會把 copilot 派工當 agy；未說明並行上限 | 採用（已查證 `controller.ts:221`、`switcher-run.ts:440/453`）：改 `=== 'agy'`；套用 `max_concurrent_per_account` |
| 同上 | 2. copilot 不在 PATH，注入 `copilot` 會找不到 | 採用：絕對路徑，依 shell 加引號 |
| 同上 | 3. 互動判斷用「第一個非旗標」會被 `-i "<prompt>"` 誤判；`-p` 字串比對 | 採用：token 化、改子指令黑名單，補測試案例 |
| 同上 | 4. 鎖檔 pid 可能是子程序 | 部分採用：實測鎖檔 pid 就是最上層 `copilot.exe`；仍傳整棵樹的 pid |
| 同上 | 5. `429` 太寬；exhausted 應以帳號＋模型為鍵 | 採用 |
| 同上 | 6. 登入看不到 device code；config 先於 token；暫用 HOME 時 token 位置未驗證；`.cmd` spawn | 採用：`--web-flow`、重試 5 秒、標未實測、寫明 `.cmd` 執行方式與覆寫 token 的影響 |
| 同上 | 7. premium null、403、entitlement 0 | 採用 |
| 同上 | 8. AC-1 更新時間與使用中不可刪；手動重新整理 BUSY | 採用 |
| 同上 | 9. 已有 `writeFileAtomic`；沿用 `ID_RE` | 採用（已查證 `storage.ts:44`） |
| 同上 | 10. 用 `Thresholds` 型別；鎖逾時與 Codex 一致；env_override 文案 | 採用 |

## 實作偏差

- T-3：`copilot --continue -i login` 依「前一個 token 以 `-` 開頭視為旗標值」的規則判為互動式（規格原寫非互動、已知限制）；這是正確結果，採用。
- T-3：`sessions.ts` 抽出 export `quoteShellArgs`，`shellLine` 輸出不變。
- T-1：`copilotcred.ts` re-export `ExecFn`；`agycred.ts` export `defaultExec`（行為不變）。
- T-4：接續用 `cli.inject(shellPid, line)`（寫入 shell，同 codex resume），不是 `injectSubmit`；`switchCopilotAccount` 選項為 `{auto, reason}`；等待沿用 `waitCodexGone`；新增 dep `copilotTokenRetryMs`（測試用）；新增 `err.copilotHostUnsupported`、`err.copilotUsageFailed`；`copilotRefreshUsage` 查詢中回 ok；登入結束只 `killTree` 登入 pid（`COPILOT_HOME` 不在 cmdline，無法依路徑找程序）。
- T-6：`.cmd` 啟動且提示含 `"`、`%`、換行時改傳提示檔路徑；stderr 寫 log 前把 token 換成 `***`；copilot 標示色與 agy 同為 sky 系（文字標籤不同）；新增 `route.copilotModel`。

## 實作審查紀錄（Claude Sonnet 子代理，2026-11-18）

| 意見 | 處理 |
|---|---|
| 1. 額度錯誤時 exhausted 寫不進去會一直重跑同一帳號 | 採用：本次執行的 `skipIds` |
| 2. 取消登入與 `copilotLoginTick` 競態，取消後仍存檔 | 採用：每個 await 後檢查 ctx |
| 3. 雙擊新增帳號啟動兩個 login 程序 | 採用：同步旗標 |
| 4. 切換逾時 abort 時已結束的 copilot 未接續 | 採用：已不存活的用原帳號接續 |
| 5. 新分頁接續在路徑含空白＋提示含引號時會壞 | 採用：`cmd /d /s /k` 自組字串 |
| 6. 注入行的 exe 引號不完整 | 採用：PowerShell 單引號、cmd 拒絕特殊字元 |
| 7. switcher-run 經 copilotaccounts 間接打包 copilotcred | 採用：`isCopilotToken` 移出 |
| 8. slot 刪除後輪詢仍寫快取 | 採用 |
