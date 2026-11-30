# 任務 T-5：Copilot 帳號 UI（CopilotSection、帳號頁、總覽、App、i18n）

專案：`C:\presonal_project\Switching_account\app`（Electron + React + Tailwind v4 + shadcn/ui，TypeScript）。

請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`
- `C:\presonal_project\Switching_account\docs\work\copilot-accounts\1-requirements.md` 的 AC-1、AC-2、AC-9
- `src/shared/types.ts` 中 `CopilotUsageView`、`CopilotAccountView`、`CopilotLoginView`、`AppState.copilot*`、`Api.copilot*`（T-4 已完成）
- **照這個檔案的結構寫**：`src/renderer/src/components/CodexSection.tsx`
- `src/renderer/src/pages/AccountsPage.tsx`、`src/renderer/src/pages/OverviewPage.tsx`（約 `:195-240` 的 OpenAI 區塊）、`src/renderer/src/App.tsx`（`codexDialog` 的用法）、`src/renderer/src/components/UsageBar.tsx`、`src/shared/i18n/ui.ts`（`codex.*`、`accounts.openaiGroup` 等鍵）

## 只做這些（不要改其他檔案）

1. 新檔 `src/renderer/src/components/CopilotSection.tsx`，結構照 `CodexSection.tsx`：
   - `export type CopilotDialog = null | 'save' | 'add' | { kind: 'rename' | 'delete'; id: string }`
   - 卡片 `CopilotCard`：名稱、使用中 badge、`GitHub` badge、plan badge（`plan` 有值時）、副標題 `@login`；`needs_login` 警告（`copilot.needsLogin`）；`error_kind === 'forbidden'`／`network` 時顯示 `error`；
     - 用量：`usage.premium` 為 null → `copilot.noQuotaData`；`unlimited` → 一行「`copilot.premiumLabel`：`copilot.unlimited`」；否則 `UsageBar`，label 為 `copilot.premiumLabel`，`window = { used_percent: usedPercent, resets_at: resetsAt ?? 0 }`，`threshold = state.config.threshold_weekly`；下方一行小字 `copilot.premiumCount`（`{used}/{total}`，used = entitlement - remaining）。`entitlement === 0` 且非 unlimited → `copilot.noPremium`。
     - 更新時間（`codex.lastUpdated` 的 copilot 版 `copilot.lastUpdated`／`copilot.staleDesc`，stale 時半透明）。
     - 下拉選單：切換（使用中或 busy 停用）、重新命名、刪除（使用中停用，文字用 `accounts.deleteActiveDisabled`）。
     - 底部切換按鈕。
   - `CopilotLoginStatus`：照 `CodexLoginStatus`（`copilot.waitingLogin` 文案要提到「請在瀏覽器完成 GitHub 授權」）。
   - `CopilotSection`：標題 `accounts.githubGroup`、數量、查詢中／更新時間、重新整理按鈕（`window.api.copilotRefreshUsage()`）。
     - `!copilotInstalled` → `copilot.notInstalled`（說明預設安裝位置 `%LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe`）。
     - `copilotAuthState`：`none` → `copilot.noAuth`；`broken` → `copilot.configBroken`；`env_override` → `copilot.envOverride`（文案：「SwitchPilot 偵測到 GH_TOKEN／GITHUB_TOKEN／COPILOT_GITHUB_TOKEN 環境變數；Copilot CLI 會優先使用它，切換帳號可能無效」）；`unsaved` → `copilot.unsaved`＋儲存按鈕。
     - 空清單 → `copilot.emptyAccounts`。
     - 對話框：重新命名、儲存目前登入（`NameDialog`）、刪除確認、新增確認（`copilot.addTitle`、`copilot.addConfirmDesc`：說明會開瀏覽器登入 GitHub，目前 Copilot CLI 的登入不受影響）。呼叫 `window.api.copilot*`，成功訊息 `copilot.switchedTo`、`copilot.accountSaved`、`copilot.accountDeleted`、`dialog.renamed`。
2. `AccountsPage.tsx`：props 加 `copilotDialog`、`onCopilotDialog`；新增選單在 OpenAI 群組後加分隔線與 GitHub 群組：`accounts.loginNewCopilot`（`!copilotInstalled` 或登入中停用）、`accounts.saveCurrentCopilot`（再加 `copilotAuthState !== 'unsaved'` 停用）；頁面最後加 `<CopilotSection …/>`。
3. `App.tsx`：`copilotDialog` 狀態並傳入；帳號總數加 `state.copilotAccounts.length`。
4. `OverviewPage.tsx`：照 OpenAI 區塊加 GitHub 區塊（`state.copilotInstalled` 時顯示），每列名稱與 premium 用量（unlimited 顯示無限）。
5. i18n `src/shared/i18n/ui.ts`：`uiZh`、`uiEn` 兩個字典都加入上面用到的所有新鍵（鍵與參數兩邊一致）。中文用繁體中文（台灣用語），新增前先搜尋避免重複。不要寫死中文。

## 規則

- **讀檔、搜尋、列目錄只用檔案工具（read file、list dir、grep 工具），不得用 Bash／shell 指令**（cat、ls、type、Get-Content、dir、findstr 都會被拒絕並使整個任務失敗）。Bash 只能執行下面列出的指令。
- 註解與文字只用繁體中文（台灣用語）或英文。shadcn 元件只用 `src/renderer/src/components/ui/` 下已有的。
- 不要 commit，不要改上面以外的檔案。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接；工作目錄已正確：
  - `npx vitest run tests/i18n.test.ts`
  - `npm run typecheck`
- 完成後回報：改了哪些檔案、上面兩個指令的結果行。
