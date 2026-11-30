# 交接：Codex 多帳號管理（2026-11-17 凌晨暫停，同日下午接續）

## 目前狀態

- 階段：dev-workflow 第 3 階段（實作），共 7 個任務，T-1～T-7 與實作審查修正全部完成（743 測試），待 commit 與真實環境實測。
- 全部改動**尚未 commit**（分支 `main`）。
- 文件：
  - 需求 [1-requirements.md](1-requirements.md)（已確認）
  - 規格 [2-spec.md](2-spec.md)（Sonnet 審查 12 條全採用，已更新）
- 使用者只有一個 ChatGPT 帳號：切換、自動切換、非使用中帳號 refresh 只能用假資料測試，真實環境未驗證。

## 已確認的使用者決定

- 第一期全部做：多帳號 slot 與手動切換、額度顯示、自動切換、routing 派工；只支援 ChatGPT 訂閱登入。
- 切換一律走 restart：結束 codex 後在原 shell 注入 `codex resume --last`。live 模式等有第二個帳號實測後再評估。
- 自動切換「用完才切，達門檻只通知」：
  - 用量 API 回 `limit_reached` 時切換，並附 `continue_prompt`；
  - 達門檻時，沒有互動 codex 就直接換檔，有的話只通知一次。

## 任務進度

| ID | 內容 | 狀態 | 執行者 |
|---|---|---|---|
| T-1 | paths、`codexauth.ts`、`codexaccounts.ts`＋測試 | ✅ 完成並查證 | agy Flash（第 2 次成功）＋主對話修 2 個未使用 import |
| T-2 | `codexusage.ts`（用量 API、token refresh、快取）＋測試 | ✅ 完成並查證 | agy Flash＋主對話修正：查詢失敗時 `ts` 沿用舊值 |
| T-3 | `codexprocs.ts`、`codexmonitor.ts`＋測試 | ✅ 完成並查證 | agy Flash＋主對話修 null 型別錯誤 |
| T-4 | controller 全部 codex 流程、types／IPC／preload／mock、routing／dispatchlog 型別、i18n | ✅ 完成並查證（2026-11-17） | Claude Sonnet 子代理接續；主對話修：登入完成／失敗後「關閉」無法回到 idle |
| T-5 | UI：`CodexSection.tsx`、AccountsPage、Overview、App、i18n | ✅ 完成並查證（2026-11-17） | `CodexSection`＋`ui.ts` 由 agy Flash；頁面接線由主對話；截圖：已安裝（mock）與未安裝兩張 |
| T-6 | `switcher-run` 的 `handleCodexEntry`、RoutingPanel、DispatchPage＋測試 | ✅ 完成並查證（Claude Sonnet 子代理） | 規格「Routing 派工」一節 |
| T-7 | CLAUDE.md（架構、scripts import 規則）、PROJECT_LOG | ✅ 完成 | — |

T-3 完成時的驗證：`npm run typecheck` 無錯誤，`npm test` 為 49 個檔案、688 個測試全部通過（基準 612）。

## T-4 停止時的狀態

- 已改：`types.ts`、`routing.ts`、`dispatchlog.ts`、`main/index.ts`、`preload/index.ts`、`mock-api.ts`、`i18n/main.ts`。
- **`controller.ts` 尚未改**，`tests/controller-codex.test.ts` 也還沒建立。
- typecheck 與測試在停止後都沒有重跑，現在可能無法通過。

## 下次開始時先做

1. `git status`、`git diff --stat`，確認 T-4 子代理是否已完成或只做了一半。子代理的對話不會跨 session 保留，回報看不到，只能看檔案。
2. 在 `app/` 下執行 `npm run typecheck` 與 `npm test`（PATH 需含 `C:\Program Files\nodejs`）。
3. 依 T-4 的狀態處理：
   - 若已完成且測試通過：對照 [prompt-T-4.md](prompt-T-4.md) 的「要做的」逐項抽查。重點：
     - `codexTick` 掛在 `tick()` 外層，與 `tickInner` 各自 try/catch；
     - 結束 codex 時不用 killTree，略過 daemon；
     - refresh 整段持 `codex.lock`；
     - token 不入 log。
   - 若只做一半：開新的 Claude Sonnet 子代理，提示為「依 prompt-T-4.md，從目前的 git diff 接續」。
4. T-4 完成後，T-5（agy Flash，限 UI 單一區塊）與 T-6 可平行。T-6 涉及鎖與換帳號，建議交給 Sonnet。
5. T-6 完成後，依規格的「審查的風險判斷」做實作 diff 審查（token、結束程序、持久化 → 要開 Sonnet 審查）。

## 實測得到的事實（codex-cli 0.169.0）

- **登入檔** `~/.codex/auth.json`：
  - `auth_mode: "chatgpt"`
  - `tokens{id_token, access_token, refresh_token, account_id, oauth_provenance{issuer, client_id}, login_owner_id}`
  - `last_refresh`
  - access token 有效 10 天。
- **用量 API** `GET https://chatgpt.com/backend-api/wham/usage`：標頭 `Authorization: Bearer`、`ChatGPT-Account-Id`，回 200。`rate_limit.primary_window`（18000 秒）與 `secondary_window`（604800 秒）各有 `used_percent`、`reset_at`；另有 `limit_reached`。
- **refresh 端點**：`https://auth.openai.com/oauth/token`（執行檔字串）。refresh 尚未實測。
- **程序結構**：
  - `node …@openai/codex/bin/codex.js` → `codex.exe`（TUI）
  - TUI 底下有子程序 `~/.codex/packages/app-server-daemon/…/codex.exe app-server` 與 `pid-update-loop`。
  - **daemon 是 TUI 的子程序**，所以用 killTree 結束 TUI 會連 daemon 一起結束。
- 額度錯誤字樣：`usage_limit_reached`、`rate_limit_exceeded`、`UsageLimitReached`。
- `codex exec` 支援 `-o <file>`、`-s workspace-write`、`--no-daemon`、`-`（從 stdin 讀提示）。
- `codex login` 會依 `CODEX_HOME` 決定寫入位置。

## agy 派工注意事項（這次踩到的）

- 提示中必須寫「讀檔只用檔案工具，不得用 Bash」。否則 Flash 用 `cat` 讀檔會被權限擋下，整個任務失敗（T-1 第一次就是這樣）。
- agy 的 `npm run typecheck` 曾在 repo 根目錄執行而失敗。Flash 回報的檢查結果一律由主對話自己重跑。
- 派工指令：
  ```
  AGY_ADD_DIRS='C:\presonal_project\Switching_account\app;C:\presonal_project\Switching_account' node ~/.switchpilot/bin/switcher-run.cjs --role implement --prompt <提示檔> --out <結果檔> --cwd 'C:\presonal_project\Switching_account\app' --allow "<指令>" ...
  ```

## 檔案清單（未 commit）

- 修改：
  - `app/src/core/paths.ts`
  - `app/src/shared/i18n/main.ts`
  - `app/tests/helpers.ts`
  - `docs/PROJECT_LOG.md`
- 新增（core）：
  - `app/src/core/codexauth.ts`
  - `app/src/core/codexaccounts.ts`
  - `app/src/core/codexusage.ts`
  - `app/src/core/codexprocs.ts`
  - `app/src/core/codexmonitor.ts`
- 新增（測試）：
  - `app/tests/codexaccounts.test.ts`
  - `app/tests/codexusage.test.ts`
  - `app/tests/codexprocs.test.ts`
  - `app/tests/codexmonitor.test.ts`
- 新增（文件）：
  - `docs/work/codex-accounts/`：需求、規格、`prompt-T-1～4.md`、`result-T-*.md`、agy log
- T-4 子代理可能還會修改以下檔案：
  - `controller.ts`
  - `types.ts`
  - `routing.ts`
  - `dispatchlog.ts`
  - `index.ts`
  - `preload`
  - `mock-api.ts`
  - `main.ts`
  - `tests/controller-codex.test.ts`

## 2026-11-17 下午補充

- 測試不穩定：加入 codex 後全套偶發失敗（每次不同檔案）。基準 HEAD 跑 6 次全過，確認是這次改動帶進來的。原因與修正：
  - `useTempEnv` 清暫存資料夾時，controller 的非同步讀寫仍持有檔案 → Windows `EPERM`。`rmSync` 加 `maxRetries: 10, retryDelay: 50`。
  - `controller-agy`「啟動時 login-backup 還原」：建構子自己也會非同步呼叫一次 restore，兩次互搶鎖。改用 `vi.waitFor` 等結果。
  - 修正後全套連跑 8 次全過。
