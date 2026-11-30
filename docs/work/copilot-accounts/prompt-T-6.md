# 任務 T-6：Copilot 派工（routing、dispatchlog、switcher-run、RoutingPanel、DispatchPage＋測試）

專案：`C:\presonal_project\Switching_account\app`。

請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`（scripts 的 import 規則）
- `C:\presonal_project\Switching_account\docs\work\copilot-accounts\2-spec.md` 的「Routing 派工」一節
- `src/scripts/switcher-run.ts`：`handleCodexEntry`（約 `:736`）、`codexBin`／`codexSpawn`／`runCodex`（約 `:604-735`）、`markCodexExhausted`／`exKey`（約 `:549-595`）、主迴圈分派（約 `:930-945`）、結尾總結訊息（約 `:946-965`）、`:440` 與 `:453` 的 `provider !== 'codex'`
- `src/core/routing.ts`（provider 驗證）、`src/core/dispatchlog.ts`、`src/core/copilotaccounts.ts`、`src/core/copilotusagecache.ts`、`src/core/copilotmonitor.ts`
- `tests/switcher-run.test.ts`（codex 的測試寫法）、`tests/fixtures/fake-codex.cjs`
- UI：`src/renderer/src/components/RoutingPanel.tsx`、`src/renderer/src/lib/routing.ts`、`src/renderer/src/pages/DispatchPage.tsx`

## 要做

1. `src/core/routing.ts`：provider 加 `'copilot'`（驗證、預設值不變），model 規則同 codex；`src/shared/i18n/main.ts` 的 `route.providerOnly`（中英）改成包含 copilot。
2. `src/core/dispatchlog.ts`：`RunningRecord`／`DispatchRecord`／`attempts[].provider` 聯集加 `'copilot'`（T-4 若已加就略過），新增選填欄位 `copilot_account_login`。
3. `src/scripts/switcher-run.ts`：
   - `:440`、`:453` 改成 `r.provider === 'agy'`（只算 agy 派工）。
   - `copilotBin()`：`SWITCHPILOT_COPILOT_BIN`（只在 `IS_TEST`）；否則 `%LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe` 存在就用；否則 `whichFirst(['copilot.exe','copilot.cmd'])`；都沒有 → 該項目記 attempt `copilot_missing` 並換下一項。spawn 方式照 `codexSpawn`（`.js` 用 node、`.cmd` 走 cmd）。
   - `handleCopilotEntry(args, entry, attempts)`（規格「Routing 派工」1～4）：
     - `copilotCandidates(listCopilotSlots(), readCopilotUsage, thresholds, now, {extraBlocked: s => exhausted 未到期（exKey(s.id, entry.model)）|| (entry.accounts?.length && !entry.accounts.includes(s.id))})`；**不排除使用中帳號**。
     - 每個候選：同帳號 copilot running 數 ≥ `max_concurrent_per_account` → attempt `account_busy`、下一個。
     - `registerRunning`（provider `copilot`、slot_id、pid），finally 一定 `unregister`。
     - 參數：`['-p', promptArg, '-s', '--no-ask-user', '--no-auto-update', '--model', entry.model, '-C', args.cwd, '--add-dir', args.cwd, '--allow-tool', 'write', ...每個 --allow 的 ['--allow-tool', `shell(${cmd})`]]`；提示超過 8000 字元時 `promptArg` = `Read the file <提示檔絕對路徑> and follow the instructions in it exactly.` 並加 `--add-dir <提示檔目錄>`。
     - env：`{...process.env}`，刪 `GH_TOKEN`、`GITHUB_TOKEN`，設 `COPILOT_GITHUB_TOKEN = slot.token`。stdout 寫 `args.out`，stderr 寫 `<out>.copilot.log`，逾時同 codex。
     - 結果：exit 0 且 out 非空 → ok（`copilot_account_login` 記入結果與 dispatch 紀錄）；否則 stderr 符合 `/premium request(s)? (allowance|limit)|quota[_ ]exceeded|exceeded your .*(allowance|quota)/i` → `markCopilotExhausted(slotId, model)`（持 `copilot.lock`，期限 = 快取 `resets_at`，沒有則現在 + 24 小時；取不到鎖短暫重試後略過）→ attempt `quota_exhausted`、下一個帳號；其他 → failed。
     - token 不得出現在 log、attempts、結果 JSON。
   - 主迴圈：`entry.provider === 'copilot'` 時呼叫 `handleCopilotEntry`；結尾總結訊息補 copilot（例如 `hasCopilot` 時的文字）。
4. 只能 import `copilotaccounts|copilotprocs|copilotmonitor|copilotusagecache`，不得 import `copilotusage`、`copilotcred`。
5. `tests/fixtures/fake-copilot.cjs`：照 `fake-codex.cjs`，讀環境變數決定行為（例如 `FAKE_COPILOT_MODE=ok|quota|fail`），ok 時 stdout 輸出固定回覆並把收到的 argv 與 `COPILOT_GITHUB_TOKEN` 是否存在、`GH_TOKEN` 是否存在寫到 `FAKE_COPILOT_ARGS_FILE`（只寫布林與 token 末 4 碼，不寫完整 token）；quota 時 stderr 輸出 `You have exceeded your premium request allowance` 並 exit 1。
6. `tests/switcher-run.test.ts` 新增 copilot 案例：選帳號（使用中帳號也可被選）、`COPILOT_GITHUB_TOKEN` 有傳且 `GH_TOKEN` 被移除、`--allow "npm test"` 轉成 `--allow-tool shell(npm test)`、長提示改傳檔案路徑、額度錯誤換下一個帳號並寫入 exhausted、全部用完換下一項、模型回覆（stdout）含 exceeded 字樣但 exit 0 仍為 ok、`accounts` 限制、結果 JSON 不含 token。
7. UI：`RoutingPanel.tsx` provider 下拉加 `Copilot`（模型 datalist 用 `state.copilotModels`、帳號選擇用 `state.copilotAccounts`，標示色用 sky 系）；`lib/routing.ts`、`DispatchPage.tsx` 顯示 copilot 與 `copilot_account_login`。需要的 i18n 鍵加到 `ui.ts`（`uiZh`、`uiEn` 都要）。

## 規則

- 註解與文字只用繁體中文（台灣用語）或英文。不要 commit。
- 完成後在 `app/` 執行（PATH 需含 `C:\Program Files\nodejs`）：`npm run typecheck`、`npx vitest run tests/switcher-run.test.ts tests/routing.test.ts tests/dispatchlog.test.ts tests/i18n.test.ts`（不存在的測試檔就去掉）。
- 回報（繁體中文，250 字內）：改了哪些檔案、指令結果行、與規格不同之處。
