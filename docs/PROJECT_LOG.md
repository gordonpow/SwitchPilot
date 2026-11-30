# 專案紀錄：SwitchPilot（原 Claude 帳號切換器）

## 專案介紹

- **名稱**：SwitchPilot（v1.2.0 起；原名 Claude 帳號切換器／Claude Account Switcher）
- **目標**：管理多個 Claude Code 訂閱帳號、一次看到所有帳號用量；一個帳號的 5 小時或每週額度用完時，自動切換到另一個帳號，並以 `claude --continue` 接續原本的對話。
- **技術**：
  - 目前版本 `app/`：Electron 44 + React 19 + Vite 8 + Tailwind CSS 4 + shadcn/ui（TypeScript），Node v26；vitest；electron-builder portable exe。
  - 舊版 `switcher/`：Python 3.13 + tkinter（保留備援）。
- **Repo**：https://github.com/gordonpow/SwitchPilot（2026-11-16 由 Switching_account 改名，舊網址轉址；公開；本機 `C:\presonal_project\Switching_account`）。agy 執行紀錄（`*.agy.log`）與 `img/` 截圖含帳號資訊，列入 `.gitignore`。
- **架構重點**：
  - 帳號 slot 存在 `%USERPROFILE%\.switchpilot\slots\`（v1.2.0 起；舊 `.claude-switcher` 自動搬移並留 junction），切換時替換 `~/.claude/.credentials.json` 與 `~/.claude.json` 的 `oauthAccount`；兩版共用相同檔案格式。
  - 所有帳號用量：以各帳號 token 呼叫未公開的 `api/oauth/usage`；非使用中帳號 token 由程式 refresh，使用中帳號交給 Claude Code。
  - statusline 腳本寫入 `rate_limits`；`Stop`／`StopFailure` hook 寫入回合結束與額度錯誤事件；腳本以系統 node 執行（`~/.switchpilot/bin/*.cjs`）。
  - runner 在 Windows Terminal 中託管 claude，切換時以 `--continue` 重開。
  - 文件：`docs/work/account-switcher/`、`google-login/`（Python 版）、`electron-rewrite/`（目前版本）。

## 新增功能

### 已發布

- **v1.3.0 預覽版**（2026-11-30）：Codex、Copilot 帳號管理與派工、清除前先存紀錄（`docs/handoff/`）。https://github.com/gordonpow/SwitchPilot/releases/tag/v1.3.0 ，commit `dc34dfd`，資產 `SwitchPilot-1.3.0.exe`（SHA-256 `0e445791…a9a7`，與 GitHub `digest` 一致），標為 Latest。
- **v1.2.0 預覽版**（2026-11-16）：改名 SwitchPilot（資料夾搬移、環境變數 `SWITCHPILOT_*`、repo 改名）、5 小時／每週門檻分開設定。https://github.com/gordonpow/SwitchPilot/releases/tag/v1.2.0 ，commit `9d650e8`，資產 `SwitchPilot-1.2.0.exe`（SHA-256 `0b2fd371…8be4`，與 GitHub `digest` 一致）。
- **v1.1.2 預覽版**（2026-11-15）：https://github.com/gordonpow/Switching_account/releases/tag/v1.1.2 ，commit `df7e0ab`，資產 `Claude-Account-Switcher-1.1.2.exe`（SHA-256 `c6e3ead4…26a3`）。舊版用完標記在額度恢復後不清除的修正。
- **v1.1.1 預覽版**（2026-11-15）：https://github.com/gordonpow/Switching_account/releases/tag/v1.1.1 ，commit `58dcd07`，資產 `Claude-Account-Switcher-1.1.1.exe`（SHA-256 `7e00aa4c…ffdb`，與 GitHub `digest` 一致）。額度提前恢復（重置卡）自動解除標記並切換。
- **v1.1.0 預覽版**（2026-11-15）：https://github.com/gordonpow/Switching_account/releases/tag/v1.1.0 ，commit `638eaa9`，資產 `Claude-Account-Switcher-1.1.0.exe`（SHA-256 `0e677bcc…67f2`，與 GitHub `digest` 一致）。自動更新、模型分工設定引導、全部用完換到最早重置帳號、工作列圖示修正。
- **v1.0.0 預覽版**（2026-11-15）：GitHub Release https://github.com/gordonpow/Switching_account/releases/tag/v1.0.0 ，資產 `Claude-Account-Switcher-1.0.0.exe`（SHA-256 `bf99bcf2…cca2`，未簽章）。
初版 `488f0c7`（2026-11-15 推送）包含以下全部功能；之後：多國語言與程式圖示 `27b0ff8`、英文 README 與 model-routing skill `d67d0e7`。

- Python 版帳號切換器 GUI（AC-1～AC-9）：`switcher/`、`tests/`（71 個 unittest 通過）、`啟動切換器.bat`。
- Python 版 GUI 內瀏覽器（Google）登入新增帳號。
- Electron 版重寫（`app/`，AC-1～AC-11）：帳號卡片與所有帳號用量總覽、自動 token refresh、Chrome 無痕／Edge InPrivate／預設瀏覽器登入、託管與自動切換、整合安裝（移除 Python 版項目）、portable exe。135 個 vitest 通過、typecheck／build／package 通過、假資料環境截圖確認。
- 自動偵測並切換所有 Claude CLI（`docs/work/external-cli/`）：列出所有執行中 claude（含非本程式啟動的）、切換時結束並以 `claude --resume` 在原視窗（寫入 console 輸入）或新分頁接續、中斷的回合自動送「繼續」、保留原本選項。214 個測試通過、portable exe 已更新。

### 待辦

- Codex 多帳號管理（`docs/work/codex-accounts/`）：已於 v1.3.0 發布；真實切換、非使用中帳號 refresh、`codex exec --no-daemon` 派工需第二個 ChatGPT 帳號與真 codex 實測。
- 使用者實測外部 CLI 切換：更新整合、重開現有 claude；不重啟模式（換帳號後執行中 claude 用新帳號、rate_limit 停下的自動送「繼續」）；restart 模式的 herdr 原視窗接續。
- 使用者實測 Electron 版：瀏覽器登入新增兩個帳號、用量總覽（含非使用中帳號 refresh）、手動切換、安裝整合、託管 claude、調低門檻觸發自動切換。
- 實作 diff 審查（使用者要求驗證時）。
- Electron 版驗收後移除 Python 版。

## 對話紀錄

### 2026-11-13

- 使用者詢問如何做一個在額度用完時切換 Claude 帳號的程式 → 說明換憑證檔與 `CLAUDE_CONFIG_DIR` 兩種做法，以及偵測方式與條款風險。
- 使用者要求做 GUI → 選定 Python + tkinter、GUI 託管 claude 並自動切換、用 statusline 顯示用量；完成需求文件（AC-1～AC-9，AC-9 加入 Stop／StopFailure hook）與規格文件，送規格審查。
- 規格審查 16 條，採用 14 條、不採用 2 條（見規格「審查紀錄」）。
- 實作 T-0～T-4：帳號核心、整合／statusline／hook／用量、monitor／runner／launcher、GUI 與 README；61 個 unittest 全部通過、compileall 通過。功能面待使用者實測。
- 執行 `/init` 建立 `CLAUDE.md`。
- 使用者詢問能否用 Google 登入 → 可以；說明第二個帳號需用無痕視窗避免授權成已登入的帳號。
- 使用者要求在 GUI 內跳出瀏覽器登入 → 經同意實測 `claude auth login`：遵守 `BROWSER` 環境變數與 `CLAUDE_CONFIG_DIR`。實作「新增帳號（瀏覽器登入）」：暫存設定目錄執行登入、Edge InPrivate 開授權頁、完成後自動存成 slot（不切換）。71 個 unittest 通過，真實登入待使用者實測。
- 使用者詢問能否用 Chrome 登入 → 現有「複製登入網址」貼到 Chrome 無痕即可；提議加入瀏覽器選項（併入 Electron 版）。
- 使用者要求用 `npx ui-skills` 美化介面、一次看多個帳號用量 → 查明 ui-skills 為網頁前端設計指引；實測 `api/oauth/usage` 可用各帳號 token 查用量。使用者選擇自動 refresh token、不用 Python、改用 Electron + React + Vite + Tailwind + shadcn/ui。
- 升級 Node 到 v26.13.1（winget）。完成 `electron-rewrite` 需求（AC-1～AC-11）與規格；規格審查 14 條，採用 11、部分採用 3（R-1～R-12）。
- 實作 T-0～T-6：Electron 骨架、core 移植、oauth／UsagePoller、monitor／launcher／login／scripts、controller／IPC、畫面（ui-skills `baseline-ui`）、打包；135 個測試通過、portable exe 產生並以假資料啟動截圖確認；更新 `README.md`、`CLAUDE.md`。功能面待使用者實測。
- 使用者回報使用中帳號（Team 方案）卡片顯示「用量 API 暫時無法使用」→ 以同一 token 在 Node 重打 API 回 200，判斷為暫時性失敗；原本錯誤只記 `e.name` 無法看出原因。修正 `core/oauth.ts`：暫時性錯誤（網路、5xx、逾時）2 秒後重試一次；錯誤訊息附 HTTP 狀態或網路錯誤原因（遮蔽 token）。新增 3 個測試（共 138 個通過）。`electron-builder.yml` 排除 `dist*` 資料夾（避免舊產物被打包進 exe）；新 exe 輸出到 `app/dist-next/`（原 exe 執行中無法覆蓋）。
- 使用者要求自動偵測目前開著的 claude CLI，額度用滿時每個都切換帳號並接續工作 → 查到 4 個 claude 都在 herdr 的 PowerShell 中。使用者選擇在原視窗接續、只對中斷的回合送「繼續」。實測 `AttachConsole`＋`WriteConsoleInput` 可寫入 conhost 與 Windows Terminal 的 PowerShell（含中文）。完成需求與規格；規格審查 14 條全部採用（R-1～R-12，含實測發現 hook／statusline 的父程序是 bash，改由 statusline 自行查 claude PID）。實作 T-1～T-5：214 個測試通過、typecheck／build／package 通過，假資料截圖確認「Claude CLI」區塊。功能面待使用者實測。
- 使用者詢問 realiti4/claude-swap 能否達成需求 → 它有自動切換與多帳號用量，但不偵測／接續執行中的 CLI；其 README 稱 Claude Code 會重讀憑證檔。
- 使用者要求驗證是否重讀憑證 → 靜態分析 claude 2.1.323：每次 API 請求前的 refresh 檢查會比對 `.credentials.json` 的 mtime，變動就清快取重讀。實測（沙盒 `CLAUDE_CONFIG_DIR`、假 token、`ANTHROPIC_BASE_URL` 指向本機記錄伺服器）：執行中的 claude 換檔後下一個請求即改用新 token；`inject.ps1` 也能直接把文字送進執行中 claude 的輸入框。
- 使用者決定改為不重啟模式並設為預設 → 規格第二版（AC-10～AC-15）：`switch_mode` 預設 `live`，達門檻立即切換、只換憑證；因 rate_limit 停下的 session 自動在 claude 輸入框送出「繼續」；切換後 30 秒內的 stopfailure 視為舊帳號失敗，只送提示不再切換。`restart` 模式保留。228 個測試通過、typecheck／build／package 通過。功能面待使用者實測。
- 使用者要求 diff 審查 → 非 git repo，改以檔案對規格審查（兩位 Sonnet：controller／畫面、core／scripts）。採用 17 項並修正（含 live 模式先換帳號再掃描、切換瞬間舊憑證寫進新 slot 的防護、cmd 後備路徑命令注入、resumeArgs 旗標、statusline 只查祖先鏈、Claude Desktop 誤判、無目標時 60 秒節流）；不採用 6 項（原因記於規格）。241 個測試通過、portable exe 已更新。
- 使用者實測回報：(1) 用量 API「fetch failed：self signed certificate in certificate chain」→ 網路有 TLS 攔截，Node fetch 不信任 Windows 憑證存放區；改由 main 注入 Electron `net.fetch`（實測 Node fetch 重現 `SELF_SIGNED_CERT_IN_CHAIN`，`net.fetch` 正常連線）。(2) CLI 清單多為未知資料夾／帳號 → 閒置 session 不會執行 statusline 而無 pidmap；改讀 Claude Code 自己維護的 `~/.claude/sessions/<pid>.json`（sessionId、cwd、procStart、kind、status，不讀 `.key` 檔），帳號欄一律顯示目前帳號；有此目錄時 statusline 不再查程序。實測本機 4 個 claude 全部正確偵測。251 個測試通過、exe 已更新。
- 使用者要求把實作交給 agy 的 Sonnet → 新增 dev-workflow `scripts/run-agy-impl.sh`（`--mode accept-edits`、只允許完全相同字串的指令），更新 skill、全域 CLAUDE.md 與記憶。
- 使用者要求新增 agy 登入、依階段選模型（需求 Opus、實作 agy Sonnet→額度用完改 Claude Sonnet）、多帳號平行管理與資源調度 → 研究：agy 登入存在 Windows 認證管理員 `gemini:antigravity`（JSON，可備份切換）；額度可用 `daily-cloudcode-pa` 的 `fetchAvailableModels`／`retrieveUserQuota` 查（需 `User-Agent: antigravity/<版本> windows/amd64`），實測 agy 的 Claude 模型只剩約 2.6%（11/18 重置）。完成需求草稿 `docs/work/model-routing/1-requirements.md`，使用者確認先做第一期。取用 agy 內嵌 OAuth client secret 以 refresh 非使用中帳號的嘗試被權限機制拒絕，第一期改為不 refresh。
- 使用者要求新增自動整理上下文（回合結束、有新 prompt、超過門檻才 /compact 或 /clear，可設定）→ 加入需求 AC-12～AC-15；agy token 採方案 1（不 refresh 非使用中帳號）。規格（含審查 18 條，R-1～R-13 全採用）。實作先交 agy Sonnet：讀檔被拒（需 `AGY_ADD_DIRS`）後又遇 agy 額度用完，改由 Claude Sonnet 完成 T-1～T-5：agy 帳號（認證管理員讀寫、切換、新增流程、額度）、模型分工（routing.json＋畫面）、`switcher-run` 派工、自動整理上下文；主導者更新 dev-workflow skill 讀 routing.json（T-6）與 CLAUDE.md。358 個測試通過。功能面待使用者實測。
- 使用者要求「新增帳號」可選擇登入 Claude 或 agy → 卡片加 Claude／agy 切換，agy 模式顯示「登入 agy 帳號」「儲存目前 agy 登入」（沿用原本的 agy 對話框，改由 App 控制）；agy 區塊上方移除「新增 agy 帳號」按鈕。typecheck 通過、358 個測試通過。
- 使用者反映 claude 一直被登出 → 查對話紀錄：全部是 `API Error: 403 Attention Required! | Cloudflare`（17:47–17:53、18:16），憑證本身有效；原因可能是網路（TLS 攔截／共用 IP）或本程式的用量查詢。修改：用量與 token 更新請求帶 `User-Agent: claude-account-switcher/1.0`；收到 403 不重試，所有帳號暫停查詢 15 分鐘；查詢間隔新增 30 分鐘選項。360 個測試通過。

### 2026-11-14

- 使用者要求：可縮到背景（設定可選）、開機自動啟動（設定可選）、畫面改左右排版減少空白、設定用多級選單；補充「帳號不分學校等用途，依公司名稱分類」→ `docs/work/tray-layout/`：系統匣（按 X 縮到系統匣、右鍵開啟／結束、tooltip 顯示目前帳號）、單一實例、開機以 `--hidden` 背景啟動；左側導覽（總覽、帳號、Claude CLI、事件紀錄、設定▸6 個子頁），帳號頁依 Anthropic／Google 分組，「新增帳號」下拉選公司；設定與模型分工改為頁面。規格經 Sonnet 審查（採用 R-1～R-8）。377 個測試通過；系統匣與開機啟動待使用者實測。
- 使用者要求繼續未完成的工作 → 補做 tray-layout 畫面驗證：typecheck 通過，假資料截圖 6 頁×2 尺寸（1280×820、900×640）版面正常；portable exe 已是最新。系統匣與開機啟動仍待使用者實測。
- 使用者詢問換帳號是否需要 /login → 不需要，只有新增帳號或 refresh token 失效時要登入一次。
- 使用者要求參考 blog.ax0x.ai「hot-swapping Claude logins」做優化 → `docs/work/hot-swap-safety/`：自動切換跳過需重新登入的帳號、手動切換到這類帳號時拒絕；切換前目標 token 快到期先 refresh，確定失效不切換（避免把失效 token 寫進 `.credentials.json` 讓所有 claude 被登出）；自動切換成功送系統通知；使用中帳號重新登入的提示改為不需重開。實作由 Claude Sonnet 完成（agy 額度用完），389 個測試通過、typecheck 通過。未做：帳號優先順序、依消耗速度提前切換。
- 使用者詢問「非本程式啟動的 claude 不會切換」→ 為舊版過時提示（已支援外部 CLI，herdr 中的 claude 也會切換），移除該啟動訊息；typecheck 通過、portable exe 已重建，待使用者實測切換。

### 2026-11-15

- 使用者回報兩個帳號都顯示「額度已用完」→ 查明：live 切換後執行中 claude 的 statusline 仍回報切換前帳號（F115112109）的 rate_limits，但被標成新帳號，monitor 誤判 abcz 超過門檻並把它標成用完到 02:10。修正（`docs/work/hot-swap-safety/2b-stale-statusline.md`）：statusline 與用量 API 的 `resets_at` 相差超過 1 小時視為舊帳號資料不採用；總覽警示加「清除用完標記」；總覽帳號摘要顯示 5 小時／7 天下次重置時間。400 個測試通過、typecheck 通過、假資料截圖確認；portable exe 重建中。
- 使用者要求實作改用 agy Flash、驗證用 Claude Sonnet，並做模型分工第二期；追加「依用量跨供應商遞補（Claude 都用完改 agy Sonnet）」與「/compact 後清畫面」→ 實測 `JETSKI_OAUTH_TOKEN` 不會覆蓋 agy 登入，退回同時只用一個 agy 帳號（可同時跑 N 個任務，預設 2）；新增派工頁、Claude 可用性判斷（與自動切換共用）、`routing.json` 跨供應商遞補清單、整理後送 Ctrl+L（不用 /clear 以保留摘要）。規格審查 11 條採用；實作 agy Flash 4 次派工（3 個問題由主導者修正），Sonnet 實作審查 5 條全採用。449 個測試通過。Ctrl+L 清畫面待使用者實測。
- 使用者要求推到 GitHub → 建立 git repo 與根目錄 `.gitignore`（排除建置產物、`__pycache__`、含 email 的 agy log、截圖），掃描確認無 email／token 後 commit `488f0c7` 並推送 `main`。
- 使用者要求：多國語言並自動偵測系統語言、README 改英文、工作列圖示（白紙）改成程式圖示，並詢問模型分工是否需要 skill。
  - 圖示：原為 Electron 範本預設圖；新畫雙人頭像＋切換箭頭（`app/build/icon-src/icon.svg`，以 Electron 轉 PNG、PIL 產生 ico／icns）。白紙原因：Windows 視窗未設 icon，系統匣從 asar 讀圖 → 視窗一律設 icon，打包後改讀 extraResources 的實體檔。
  - README：改寫為英文並更新到目前功能（live 切換、agy、模型分工、派工、自動整理），說明模型分工需由 skill 或 CLAUDE.md 指示 Claude Code 呼叫 `switcher-run`。
  - 多國語言（`docs/work/i18n/`）：繁中＋英文，`auto` 依系統語言（zh-TW／HK／MO／Hant 為繁中，其他英文），設定「一般」頁可指定。規格審查 9 條全採用；T-1 agy Flash 無產出改 Sonnet、T-2 agy Flash（主導者修 2 個問題）、T-3 Sonnet；實作審查（兩位 Sonnet）採用 6 條。464 個測試通過、英文截圖確認。portable exe 重建。
- 使用者確認模型分工需要 skill 才會被 Claude Code 使用 → 新增 `skills/model-routing/SKILL.md`（英文，從 dev-workflow 派工段落整理：讀 routing.json、呼叫 switcher-run、exit code、agy 提示規則、失敗處理），README 說明安裝方式。commit `27b0ff8`、`d67d0e7` 並推送。
- 使用者要求發布 exe → 建立 GitHub Release `v1.0.0`（pre-release），上傳 portable exe，release notes 英文＋繁中（含未簽章 SmartScreen 說明、SHA-256、條款提醒）。
- 使用者回報工作列圖示仍是白紙 → 先試 `setAppDetails`（指定圖示與重新啟動指令）無效；對照實驗（win-unpacked、假資料、截工作列）：設定 AppUserModelID 時白紙、不設定時正確顯示新圖示；另以小腳本確認不設 AppUserModelID 時 Electron 通知仍正常 → Windows 不再設定 AppUserModelID，移除 `setAppDetails`。
- 使用者要求：模型分工 skill 的逐步設定引導（App 內＋README）與功能開關（`docs/work/skill-setup/`）→ 規格審查 10 條採用；agy Flash 做一半後被拒，Sonnet 接手完成。設定「模型分工」頁：啟用開關、6 步設定引導卡片（Node、派工工具、agy、agy 帳號、安裝／更新／移除 skill、範例指令）；關閉時隱藏派工並詢問移除 skill；`switcher-run` 關閉時一律 delegate。487 個測試通過。
- 使用者要求：每 10 分鐘檢查更新、紅點引導、自動下載並替換（`docs/work/auto-update/`）→ 規格審查 9 條採用；T-1A（updater、update.ps1）agy Flash、T-1B（controller、介面）Sonnet；實作審查無高、中 6 條＋低 2 條採用並由 Sonnet 修正。537 個測試通過。版本號提高到 1.1.0。
- 使用者要求：兩個帳號都用完時換到最早重置的帳號（`docs/work/earliest-reset/`）→ Sonnet 實作；實作審查無高，採用 6 條（restart 模式維持原行為、等待期間只暫停 60 秒、失敗還原、resume 前確認可用並順延、只對 rate_limit 停下的 session 送提示、補測試），不採用 1 條（排程只在記憶體，列為已知限制）。設定「帳號切換」頁有開關（預設開）。557 個測試通過。
- 重建 `Claude Account Switcher 1.1.0.exe`（18:02），以假資料啟動實際 portable exe 截工作列，確認顯示新圖示。commit `638eaa9` 並發布 v1.1.0 預覽版（刪除 agy 誤建的根目錄 `package.json`）。
- 使用者回報：中途用重置卡後用完標記不會消失、也不會自動切換（`docs/work/early-reset/`）→ 用量 API 顯示已低於門檻（資料晚於標記 60 秒以上）時自動清除標記；live 模式下目前帳號恢復則送繼續，其他帳號恢復且目前帳號仍被擋則切過去並送繼續（不需事先排程，App 重啟後也有效）。Sonnet 實作、主導者補沒有排程的情境。
- 使用者要求發布 → commit `58dcd07`、發布 v1.1.1 預覽版（1.1.0 使用者可由此實測自動更新）。
- 使用者實測 v1.1.1 用重置卡仍不切換 → 查真實資料：F115112109 的標記為舊版所寫（無 `exhausted_at`、until 為 11/19 的 7 天重置），推算的標記時間在未來導致永不清除。修正後發布 v1.1.2。

### 2026-11-16

- 使用者要求寫 Threads 串文（一篇）→ 提供約 300 字繁中貼文（功能重點＋repo 連結）。
- 使用者要求名稱不綁定 Claude／Gemini，並整理常用 AI 的登入方式與剩餘用量 → Haiku 子代理查資料：Codex CLI（`~/.codex/auth.json`，`/status` 顯示 5 小時／每週）、Copilot CLI（認證管理員 `copilot-cli`，premium requests 每月）、Cursor CLI、Kiro CLI（每月 credits）；Gemini CLI 已被 Antigravity CLI 取代、Qwen OAuth 免費層已關閉。建議下一步支援 Codex 與 Copilot（另案）。
- 使用者選擇「全部改（含 repo 與資料夾）」、名稱 SwitchPilot（`docs/work/rename-switchpilot/`）→ 介面／exe／appId 改名；`~/.claude-switcher` 啟動時搬到 `~/.switchpilot` 並留 junction（失敗沿用舊資料夾、下次再試；殘留舊資料夾改名保留後補 junction）；每次啟動把 settings.json 中舊 bin 路徑改寫；環境變數 `SWITCHPILOT_*`（舊名後備）；移除舊開機啟動登錄值；updater 改新 repo 並接受新舊資產名。規格審查 7 條全採用；Sonnet 實作；實作審查無高、採用 3 條。
- 使用者要求 5 小時與每週門檻分開調整（`docs/work/split-threshold/`）→ 新增 `threshold_weekly`（缺少時沿用 `threshold`；Python 版只讀 `threshold` 不受影響），自動切換、可用性、最早可用、重置卡恢復、switcher-run 全部依視窗門檻；設定頁兩個滑桿、用量條依視窗門檻上色。Sonnet 實作。typecheck 通過、612 個測試通過。
- 使用者同意改 repo 名稱並發布 v1.2.0 → commit `9d650e8` 推送；repo 改名為 `gordonpow/SwitchPilot`（確認舊 API 網址轉址後回傳 v1.2.0）；打包 `SwitchPilot 1.2.0.exe`（假資料截圖確認名稱與兩個門檻滑桿），發布 v1.2.0 預覽版；並提供改名後的 Threads 貼文。
- 使用者詢問可否加入 Codex 與 Copilot 帳號 → 先做 Codex（`docs/work/codex-accounts/`）。範圍：多帳號 slot 與手動切換、額度顯示、自動切換、routing 派工；只支援 ChatGPT 訂閱登入。使用者安裝 codex-cli 0.169.0 並登入後實測：`auth.json` 結構、用量 API `chatgpt.com/backend-api/wham/usage`（5 小時／每週 `used_percent`、`reset_at`）、背景 app-server。需求文件草稿完成，待確認 AC；live 切換與 token refresh 需第二個帳號實測。

### 2026-11-17

- 使用者只有一個 ChatGPT 帳號，選擇「全部做，切換部分未實測」；自動切換選「用完才切，達門檻只通知」。規格經 Sonnet 審查 12 條全採用（白名單程序分類、refresh 整段持跨程序鎖、未儲存登入防護、codexTick 獨立於 Claude tick 等）。
- 實作：T-1～T-3（`codexauth`、`codexaccounts`、`codexusage`、`codexprocs`、`codexmonitor`＋測試）由 agy Flash 完成、主對話查證修正；typecheck 通過、688 個測試通過。T-4（controller／IPC）交給 Sonnet 子代理，暫停時未回報。使用者要休息，交接報告在 `docs/work/codex-accounts/HANDOFF.md`。全部未 commit。
- 下午接續（18:25 起）：T-4 controller 由 Sonnet 子代理接續完成（29 個測試）；T-5 UI 的 `CodexSection`＋介面文字由 agy Flash、頁面接線由主對話，mock 與未安裝兩張截圖確認；T-6 switcher-run codex 派工、RoutingPanel、DispatchPage 由 Sonnet 子代理完成（14 個測試，拆出無網路的 `codexusagecache.ts`）。主對話修正：登入完成／失敗後「關閉」無法回到 idle；agy 的換帳號／登入檢查改為只看 agy 派工（codex 派工不再擋 agy）；dispatch 執行中列表帶 provider、codex 帳號。加入 codex 後全套測試偶發失敗（基準 HEAD 6 次全過）→ `useTempEnv` 的 `rmSync` 加重試、agy restore 測試等待非同步結果，之後連跑多次全過。typecheck 通過、731 個測試通過。T-7：CLAUDE.md 新增 Codex 一節與 scripts import 規則。
- 實作審查（Sonnet）12 條，主對話以真 codex `codex exec --help` 確認最嚴重的一條：`--no-daemon` 不存在（派工每次都會失敗）。Sonnet 子代理修 11 條：移除 `--no-daemon`、登入清理不殺別處的 `codex login`、取鎖後重查派工、換檔失敗仍接續並設重試間隔、codex.lock stale 10 分鐘與輪詢 5 分鐘上限、apikey 登入拒絕切換、登入 pid 存活才殺、`codexHome` 讀 `CODEX_HOME`、壞檔錯誤不帶內容、`markCodexExhausted` 持鎖、測試不跑真 codex（vitest 設 `SWITCHPILOT_TEST=1`）。未改：未知子指令視為互動式（無法和提示文字區分）。typecheck、build 通過，743 個測試連跑 3 次全過；switcher-run.cjs 不含任何網路端點。

### 2026-11-18

- 使用者回報看不到 Codex 帳號登入頁面 → 原因：執行中的是 11/16 打包的 `SwitchPilot 1.2.0.exe`，Codex 功能在之後才實作（尚未 commit）。使用者要求改為 1.3.0 重新打包 → `package.json` 版本改 1.3.0；typecheck 通過、743 個測試通過；產出 `app/dist/SwitchPilot 1.3.0.exe`。未 commit、未發布。
- 使用者要求再加上 Copilot 登入（`docs/work/copilot-accounts/`），範圍比照 Codex 全部做，只有一個帳號、切換標為未實測。實測（使用者同意以真實 token 發一次唯讀請求）：Copilot CLI 1.0.113 在 `%LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe`（不在 PATH）；token `gho_…` 存在認證管理員 `https://github.com:<login>.copilot-cli`（UTF-16LE）；`~/.copilot/config.json` 有 `//` 註解與 `lastLoggedInUser`；額度 API `api.github.com/copilot_internal/user` 回 `premium_interactions`（學生方案 200 次／月，12/1 重置）；`session-state/<id>/inuse.<pid>.lock` 對應 PID 與 session。
- 規格經 Sonnet 審查 10 條全採用（`provider !== 'codex'` 三處會把 copilot 派工算成 agy、copilot 不在 PATH 需絕對路徑、互動判斷改子指令黑名單、不認單獨 429 等）。實作：T-1、T-2、T-5 由 agy Flash（主對話修測試與型別、截圖查證），T-3、T-4、T-6 由 Claude Sonnet 子代理。實作審查（Sonnet）8 條全採用並修正（額度錯誤時重跑同帳號、取消登入競態、雙擊啟動兩個登入、逾時 abort 未接續、新分頁引號、exe 引號、switcher-run 間接打包 copilotcred、刪除後仍寫快取）。typecheck 通過、893 個測試通過；mock 與未安裝兩張截圖確認 GitHub 分組。CLAUDE.md 新增 Copilot 一節。全部未 commit、未打包。
- 使用者反映 GitHub 發布頁只看到 tag → 原因：5 個 release 全是 Pre-release，沒有 Latest，首頁 Releases 區塊不顯示。經同意以 `gh release edit v1.2.0 --prerelease=false --latest` 將 v1.2.0 改為正式版（Latest）。

### 2026-11-29

- 使用者要求：自動整理上下文的清除模式，送 /clear 前先叫 AI 存工作階段、摘要、對話紀錄的 .md，再清除。存放位置選 `docs/handoff/`；清除後是否自動讀檔接續由使用者在設定頁選。
- 實作（M 級，主對話）：`auto_compact` 新增 `save_before_clear`（預設 true）、`resume_after_clear`（預設 false）。controller 新增 `processPendingHandoff` 狀態機：先注入存檔提示（檔名 `docs/handoff/handoff-<YYYYMMDD-HHmmss>.md`），存檔回合 stop 且 idle 後才送 /clear；期間有新輸入、stopfailure、600 秒逾時或 claude 結束就放棄並 log 警告；開啟接續時 /clear 後 3 秒且 idle（以 pid 比對）送讀檔提示。設定頁在清除模式下顯示兩個開關。
- 實作審查（Sonnet）9 條，採用 7 條：存檔期間設定變更就放棄；送 /clear 前確認紀錄檔確實存在（AI 沒寫出就不清除）；接續提示須等 session id 已改變；新 session 已有使用者輸入就不送接續；接續失敗／逾時寫 log；對話被切換時的放棄原因。不採用：`compactInFlight` 時跳過整個 tick（tick 不重入，影響小）、app 重啟後不續做（保守行為）。typecheck 通過、900 個測試通過。未 commit。
- 使用者要求發布，中途改為只打包 → `app/dist/SwitchPilot 1.3.0.exe` 執行中被鎖住，改輸出到 `app/dist-release/SwitchPilot 1.3.0.exe`（含清除前存紀錄功能）。`app/.gitignore` 加入 `*.tsbuildinfo`。未 commit、未發布。

### 2026-11-30

- 使用者問 1.3.0 為何沒推上去、為何是 11/18 的檔案 → `app/dist/` 的 1.3.0 是 11/18 打包的舊檔；11/29 的版本因舊檔被鎖住輸出在 `app/dist-release/`。依使用者要求刪除 `app/dist/SwitchPilot 1.3.0.exe`。
- 發布 v1.3.0：typecheck 通過、900 個測試通過；commit `dc34dfd`（含 Codex、Copilot、清除前存紀錄）、tag `v1.3.0`、GitHub Release 上傳 `dist-release` 的 exe 並標為 Latest。
