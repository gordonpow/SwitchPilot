# 任務 T-5a：Codex 帳號卡片元件（CodexSection.tsx）與介面文字

專案：`C:\presonal_project\Switching_account\app`（Electron + React + Tailwind v4 + shadcn/ui，TypeScript）。

請先讀（只用檔案工具）：
- `C:\presonal_project\Switching_account\CLAUDE.md`（i18n 規則：新增介面文字一律加鍵，不得寫死中文）
- `C:\presonal_project\Switching_account\docs\work\codex-accounts\2-spec.md` 中 `CodexSection.tsx` 那一列
- `src/shared/types.ts`：`CodexAccountView`、`CodexUsageView`、`CodexLoginView`、`AppState` 的 `codex*` 欄位、`Api` 的 `codex*` 方法（已完成，不要改）
- 範本：`src/renderer/src/components/AgySection.tsx`（結構、對話框、選單、`act(...)` 呼叫、toast 寫法全部比照它）
- 用量條：`src/renderer/src/components/UsageBar.tsx`、`AccountCard.tsx`（看 Claude 帳號的 5 小時／每週兩條用量怎麼畫、門檻上色怎麼做，直接重用該元件）
- `src/shared/i18n/ui.ts`（`uiZh`／`uiEn` 兩個字典）

## 只做這些

1. 新檔 `src/renderer/src/components/CodexSection.tsx`，匯出：
   - `export type CodexDialog = null | 'save' | 'add' | { kind: 'rename' | 'delete'; id: string }`
   - `export function CodexSection({ state, now, dialog, onDialogChange })`，props 型別比照 `AgySection`。
   - 標題列：分組名稱（`accounts.openaiGroup`，顯示 "OpenAI"）、查詢中狀態（`state.codexQuerying`）、重新整理按鈕（`api.codexRefreshUsage`）。
   - 狀態訊息（卡片上方，依 `state` 判斷，各一行）：
     - `!state.codexInstalled` → `codex.notInstalled`（只顯示這一行，不顯示卡片與操作）
     - `codexAuthState === 'none'` → `codex.noAuth`
     - `'not_chatgpt'` → `codex.notChatgpt`
     - `'broken'` → `codex.authBroken`
     - `'unsaved'` → `codex.unsaved`，旁邊放「儲存目前登入」按鈕（開 `'save'` 對話框）
   - 每個帳號一張卡片：名稱、email、plan badge（有 plan 才顯示）、使用中 badge、5 小時與每週兩條用量（`usage.fiveHour`／`usage.weekly` 的 `usedPercent`，重置時間 `resetsAt` 為 epoch 秒），`usage` 為 null 時顯示 `codex.noUsage`；`stale` 時顯示最後更新時間（`usage.ts`）提示；`needs_login` → `codex.needsLogin`；`error_kind === 'active_expired'` → `codex.activeExpired`；其他 `error` 顯示該字串。
   - 卡片選單：切換（非使用中才可，`api.codexSwitch`）、重新命名、刪除（使用中不可刪）。
   - 對話框：`'save'`（NameDialog → `api.codexSaveCurrent(name)`）、`'add'`（AlertDialog 說明 → `api.codexStartLogin()`）、rename（NameDialog → `api.codexRename`）、delete（AlertDialog → `api.codexDelete`）。
   - 新增流程中（`state.codexLogin.state === 'waiting'`）顯示 `codex.waitingLogin` 與取消按鈕（`api.codexCancelLogin`）；`failed` 時顯示 `message`。
   - 沒有帳號時顯示 `codex.emptyAccounts`。
2. `src/shared/i18n/ui.ts`：`uiZh` 與 `uiEn` **兩邊都要加**同樣的鍵與相同的 `{參數}`。加之前先搜尋，已有的鍵不要重複加。至少：`accounts.openaiGroup`、`accounts.loginNewCodex`、`accounts.saveCurrentCodex`，以及上面用到的所有 `codex.*`（含 toast、對話框標題與說明）。中文用繁體中文（台灣用語）。

**不要**改 AccountsPage、OverviewPage、App.tsx（主對話會接）。不要改 `src/shared/types.ts`、`src/main/`、`src/core/`。

## 規則

- **讀檔、搜尋、列目錄只用檔案工具，不得用 Bash／shell 指令**（cat、ls、Get-Content 等都會被拒絕，並使整個任務失敗）。Bash 只能執行下面列出的指令。
- 註解只用繁體中文（台灣用語）或英文。不要 commit，不要改上面以外的檔案。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接：
  - `npm run typecheck:web`
  - `npx vitest run tests/i18n.test.ts`
- 完成後回報：改了哪些檔案、新增哪些鍵、指令的結果行。
