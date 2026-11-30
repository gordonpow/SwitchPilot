# 任務 T-6：Routing 派工支援 Codex（switcher-run、RoutingPanel、DispatchPage＋測試）

專案：`C:\presonal_project\Switching_account\app`（Electron + TypeScript，vitest）。指令在 `app/` 下執行，PATH 需含 `C:\Program Files\nodejs`。

## 必讀

- `C:\presonal_project\Switching_account\CLAUDE.md`：特別是 scripts 的 import 規則、不變條件、測試隔離。
- `docs/work/codex-accounts/2-spec.md`：「Routing 派工」一節為主，「程序判定」「自動切換」兩節說明候選排除與互動 codex 判斷；「審查紀錄」說明設計原因。
- 已完成、直接使用的模組（不要改行為；需要時只能加功能並補測試）：
  - `src/core/codexauth.ts`、`src/core/codexaccounts.ts`（呼叫端持 `codex.lock`）、`src/core/codexprocs.ts`（`classifyCodexProc`、`codexTopLevel`）、`src/core/codexmonitor.ts`（`codexCandidates`、`codexSlotBlocked` 等）、`src/core/paths.ts` 的 `codex*`。
  - `src/core/routing.ts`、`src/core/dispatchlog.ts` 的型別已加 `codex`（`codex_account_email` 已有）。
  - `src/shared/types.ts`：`AppState.codexModels`、`codexAccounts` 已有。
- 要比照的既有 agy 派工：`src/scripts/switcher-run.ts` 的 agy 處理流程（取 `agy.lock`、選帳號、換帳號、`registerRunning`、執行、額度錯誤 `markExhausted` 換下一個、結果 JSON、exit code）；測試 `tests/switcher-run.test.ts` 與 `tests/fixtures/fake-agy.cjs`。

## 要做的

1. `src/scripts/switcher-run.ts` 新增 `handleCodexEntry`，依規格「Routing 派工」6 個步驟。重點：
   - **scripts 不得 import `codexusage`**（含網路）。讀用量快取時直接讀 `paths.codexUsageDir()` 下的 JSON（格式比照 `codexusage.ts` 的 `writeCodexUsage`），或把純讀檔函式拆到不含網路的新 core 模組（若拆，`codexusage.ts` 改為 re-export，行為不變）。
   - 取 `codex.lock`（`core/filelock.ts`）後才讀 slot 與 `auth.json`；持鎖期間換檔、`registerRunning`，然後放鎖再執行。
   - 有互動式 codex（`codexTopLevel` 的 `interactive`）、或有其他 provider codex 的 running 派工、或目前是未儲存的登入 → 不換帳號，略過「需要換帳號」的候選；目前使用中帳號仍可直接用。
   - 不結束任何程序（含 daemon）。
   - 執行指令：`codex exec --no-daemon -m <model> -s workspace-write --skip-git-repo-check -C <cwd> -o <out> -`，提示由 stdin 傳入；codex 執行檔路徑可由環境變數覆寫以便測試（用 `shared/env.ts` 的 `envVar('CODEX_BIN')`，比照 agy 測試怎麼替換 agy 執行檔）。npm 安裝的是 `codex.cmd`，Windows 要能執行。
   - 逾時沿用 agy 的設定；stderr 寫 `<out>.codex.log`。
   - 結果判斷：exit 0 且 out 非空 → ok（即使回覆含 usage limit 字樣）；否則 stderr／log 符合 `/usage_limit_reached|rate_limit_exceeded|UsageLimitReached/` → `markExhausted`（期限：快取中達門檻視窗較晚的 `resets_at`，沒有就現在＋5 小時）並換下一個帳號；其他 → failed。
   - `--allow` 對 codex 無效：結果 JSON 加 `note: "allow ignored for codex"`。
   - dispatch 紀錄寫 `provider: 'codex'`、`codex_account_email`。
2. `tests/fixtures/fake-codex.cjs`（新）：比照 `fake-agy.cjs`，由環境變數控制 exit code、輸出內容（寫到 `-o` 指定檔）、stderr 字樣；並把收到的參數與 stdin 寫到一個紀錄檔供測試檢查。
3. `tests/switcher-run.test.ts` 新增 codex 測試：選帳號、切換（auth.json 被換成目標 slot）、額度錯誤換下一個帳號並 markExhausted、互動 codex 執行中不切換、未儲存登入不切換、模型回覆含 usage limit 字樣仍算 ok、exit code、`note` 欄位、參數含 `--no-daemon` 與 `-o`。
4. `src/renderer/src/components/RoutingPanel.tsx`、`src/renderer/src/lib/routing.ts`（若有 provider 相關邏輯）：provider 下拉加 Codex；模型 datalist 用 `state.codexModels`；帳號範圍選單用 `state.codexAccounts`（比照 agy）。
5. `src/renderer/src/pages/DispatchPage.tsx`：codex 派工的顯示（provider 標籤、帳號）。
6. 新增的介面文字加到 `src/shared/i18n/ui.ts`（`uiZh`／`uiEn` 兩邊），主程序／scripts 用的加到 `main.ts`；加前先搜尋避免重複。

## 規則

- 不要 commit。不要改 `src/main/controller.ts`（T-4 已完成並驗證）。
- 註解與文字只用繁體中文（台灣用語）或英文。token 不得出現在 log、錯誤訊息、結果 JSON。
- 測試不得碰真實 `~/.codex`、`~/.claude*`、`~/.switchpilot`，不發真實網路請求，不啟動真 codex（只用 fake-codex.cjs）。用 `tests/helpers.ts` 的 `useTempEnv`（已含 `SWITCHPILOT_CODEX_HOME`）。
- 完成條件：`npm run typecheck` 無錯誤，`npx vitest run` 全部通過（目前基準 717 個）；全套至少跑 2 次確認沒有不穩定的測試。
- 回報（精簡）：改了哪些檔案、新增測試名稱、typecheck 與測試結果行、與規格不同之處及原因。
