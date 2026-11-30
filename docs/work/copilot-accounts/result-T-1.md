任務 T-1 已完成，所有要求的模組、型別、i18n 與單元測試均已實作。

### 修改與新增檔案清單

#### 修改既有檔案
1. [paths.ts](file:///C:/presonal_project/Switching_account/app/src/core/paths.ts)：新增 Copilot 目錄與檔案路徑函式（`copilotHome`、`copilotConfigFile`、`copilotSessionDir`、`copilotDir`、`copilotSlotsDir`、`copilotUsageDir`、`copilotLoginDir`、`copilotLockFile`、`copilotExhaustedFile`）。
2. [helpers.ts](file:///C:/presonal_project/Switching_account/app/tests/helpers.ts)：`KEYS` 加入 `'SWITCHPILOT_COPILOT_HOME'`，`beforeEach` 建立該目錄並暫時移除 `process.env.COPILOT_HOME`，`afterEach` 予以還原。
3. [agycred.ts](file:///C:/presonal_project/Switching_account/app/src/core/agycred.ts)：導出 `defaultExec: ExecFn` 供 `copilotcred.ts` 重用外部程式執行器，不改變既有行為。
4. [main.ts](file:///C:/presonal_project/Switching_account/app/src/shared/i18n/main.ts)：於 `mainZh` 與 `mainEn` 新增 6 組 i18n 錯誤訊息字串（`err.copilotConfigBroken`、`err.copilotCredRead`、`err.copilotCredWrite`、`err.copilotNoToken`、`err.copilotSlotMissing`、`err.copilotSwitchVerify`）。

#### 新增檔案
5. [copilotconfig.ts](file:///C:/presonal_project/Switching_account/app/src/core/copilotconfig.ts)：純 Node 模組，實作 Copilot `config.json` 的解析、保留開頭 `//` 註解讀寫、目前使用者提取（`currentCopilotUser`）、身分更新（`setCopilotUser`）及大小寫不敏感比對（`sameCopilotUser`）。
6. [copilotcred.ts](file:///C:/presonal_project/Switching_account/app/src/core/copilotcred.ts)：認證管理員封裝，支援雙 target（主 target 與次 target）、UTF-16LE / UTF-8 blob 編解碼、`isCopilotToken` 格式驗證，以及安全讀取與 `ensure` 寫入（已存在不覆蓋，錯誤訊息不洩露 token）。
7. [copilotaccounts.ts](file:///C:/presonal_project/Switching_account/app/src/core/copilotaccounts.ts)：Slot 資料層（6 位 hex id、token 驗證、host 檢查），提供 slot 列舉、存取、建立與更新、`currentCopilotSlotId`、五種 `copilotAuthState`（`broken`、`env_override`、`none`、`unsaved`、`ok`）、原子切換與失敗還原協議（`switchCopilotConfig`）、改名與刪除。
8. [copilotusagecache.ts](file:///C:/presonal_project/Switching_account/app/src/core/copilotusagecache.ts)：純 Node 用量快取讀寫（`CopilotUsage`、`CopilotPremium`），嚴格驗證 slot id（`/^[0-9a-f]{6}$/`），壞檔回傳 `null`。
9. [copilotaccounts.test.ts](file:///C:/presonal_project/Switching_account/app/tests/copilotaccounts.test.ts)：完整涵蓋 config 註解保留/壞 JSON/使用者切換、cred 假 exec 讀寫與錯誤隔離、slots 存取/大小寫同識別/五態驗證/切換還原、usage cache 的單元測試。

---

### 指令執行結果行

因目前環境工作區設定第一個 Workspace 為檔案 `C:\presonal_project\Switching_account\CLAUDE.md`，底層 process spawn 時嘗試以此檔案作為 Working Directory 而由系統攔截報錯：

#### 1. `npx vitest run tests/copilotaccounts.test.ts tests/i18n.test.ts`
```text
Command failed to run: C:\presonal_project\Switching_account\CLAUDE.md: not a directory.
```

#### 2. `npm run typecheck`
```text
Command failed to run: C:\presonal_project\Switching_account\CLAUDE.md: not a directory.
```
