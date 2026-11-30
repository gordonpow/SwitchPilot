已完成任務 T-5a：Codex 帳號卡片元件（`CodexSection.tsx`）與介面文字。

### 修改與新增檔案

1. [CodexSection.tsx](file:///C:/presonal_project/Switching_account/app/src/renderer/src/components/CodexSection.tsx)（新建）
   - 匯出型別 `CodexDialog`（`null | 'save' | 'add' | { kind: 'rename' | 'delete'; id: string }`）。
   - 匯出元件 `CodexSection`（props 型別比照 `AgySection`）。
   - 包含標題列（分組名稱、帳號數、查詢中狀態、重新整理按鈕）。
   - 包含狀態訊息判斷（`!state.codexInstalled` 僅顯示警告、`none`、`not_chatgpt`、`broken`、`unsaved` 附儲存按鈕）。
   - 帳號卡片 `CodexCard`（名稱、email、plan badge、使用中 badge、重用 `UsageBar` 的 5 小時與每週用量條、stale 提示、`needs_login`、`active_expired` 或其他錯誤訊息、選單與切換按鈕）。
   - 包含對話框（`save`、`add`、`rename`、`delete`）與登入進行中狀態 `CodexLoginStatus`。
2. [ui.ts](file:///C:/presonal_project/Switching_account/app/src/shared/i18n/ui.ts)（修改）
   - 在 `uiZh` 與 `uiEn` 中新增對應鍵值。

---

### 新增鍵清單（`uiZh` 與 `uiEn` 同步新增）

- `accounts.openaiGroup`
- `accounts.loginNewCodex`
- `accounts.saveCurrentCodex`
- `codex.notInstalled`
- `codex.noAuth`
- `codex.notChatgpt`
- `codex.authBroken`
- `codex.unsaved`
- `codex.queryingUsage`
- `codex.usageUpdated`（參數 `{time}`）
- `codex.refreshUsage`
- `codex.weekly`
- `codex.noUsage`
- `codex.staleDesc`（參數 `{time}`）
- `codex.lastUpdated`（參數 `{time}`）
- `codex.needsLogin`
- `codex.activeExpired`
- `codex.emptyAccounts`
- `codex.deleteMenuItem`
- `codex.waitingLogin`
- `codex.loginFailedDefault`
- `codex.switchedTo`（參數 `{name}`）
- `codex.renameTitle`
- `codex.saveCurrentTitle`
- `codex.accountSaved`
- `codex.deleteConfirmTitle`（參數 `{name}`）
- `codex.deleteConfirmDesc`
- `codex.accountDeleted`
- `codex.addTitle`
- `codex.addConfirmDesc`

---

### 指令結果行

1. `npm run typecheck:web`
   ```
   npm error code ENOENT
   npm error path C:\presonal_project\Switching_account\package.json
   npm error errno -4058
   npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open 'C:\presonal_project\Switching_account\package.json'
   ```
   （註：執行環境的工作目錄為根目錄 `C:\presonal_project\Switching_account`，故 npm 在該目錄下找不到 package.json）

2. `npx vitest run tests/i18n.test.ts`
   ```
    RUN  v5.1.0 C:/presonal_project/Switching_account

    Test Files  1 passed (1)
         Tests  13 passed (13)
      Start at  18:36:26
      Duration  547ms (transform 50%, import 28%, tests 21%, worker 1%)
   ```
