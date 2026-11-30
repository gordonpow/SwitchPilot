# 任務 T-3：Codex 程序分類與自動切換判斷（codexprocs.ts、codexmonitor.ts＋測試）

專案：`C:\presonal_project\Switching_account\app`（TypeScript，vitest）。兩個模組都是**純函式**，不讀寫檔案（`codexIdleSince` 除外，本任務不做它）、不 import electron、不做網路。

請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`
- `C:\presonal_project\Switching_account\docs\work\codex-accounts\2-spec.md` 的「程序判定」「自動切換」「切換」三節與 T-3 列
- 參考：`src/core/sessions.ts`（`ProcInfo` :10、`tokenize` :324、`shellOf` :278、`shellKindOf` :291）、`src/core/thresholds.ts`（`Thresholds`：`five_hour`、`seven_day`）、`src/core/codexusage.ts`（`CodexUsage`、`isStale`）、`src/core/codexaccounts.ts`（`CodexSlot`）

## 實測過的真實程序表（codex-cli 0.169.0，npm 全域安裝，從 PowerShell 啟動）

```
pid 35300 ppid 18448(powershell.exe)  node.exe   "C:\Program Files\nodejs\node.exe" C:\Users\u\AppData\Roaming\npm/node_modules/@openai/codex/bin/codex.js
pid 33436 ppid 35300  codex.exe  C:\Users\u\AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe
pid 13216 ppid 33436  codex.exe  "\\?\C:\Users\u\.codex\packages\app-server-daemon\releases\0.169.0-x86_64-pc-windows-msvc\bin\codex.exe" app-server --listen unix:// --analytics-default-enabled
pid 29336 ppid 33436  codex.exe  "\\?\C:\Users\u\.codex\packages\app-server-daemon\releases\0.169.0-x86_64-pc-windows-msvc\bin\codex.exe" app-server daemon pid-update-loop
```

從 cmd 啟動時，中間會多一層 `cmd.exe /c ...\npm\codex.cmd`（比照 `shellOf` 對 claude.cmd 的處理，往上再跳一層）。

## 只做這些

1. 新檔 `src/core/codexprocs.ts`：
   - `export type CodexProcKind = 'interactive' | 'noninteractive' | 'daemon' | 'login'`
   - `classifyCodexProc(p: ProcInfo, codexHome: string, loginDir: string): CodexProcKind | null`，依序判斷：
     1. **是否為 codex 程序**，以下兩種之一：
        - `node.exe`，且 cmdline 中某個 token 以 `@openai/codex/bin/codex.js` 結尾（`/`、`\` 都要接受，不分大小寫）。
        - `codex.exe`，且執行檔路徑（cmdline 第一個 token，去掉 `\\?\` 前綴）含 `@openai\codex`（或 `/`），或位於 `codexHome` 或 `loginDir` 之下。
        - 其他程序一律回 null。
     2. **路徑在 `loginDir` 之下** → `login`。
     3. **daemon**：路徑在 `<codexHome>\packages\app-server-daemon\` 之下，且參數含 `app-server` → `daemon`。
     4. 取執行檔與 `codex.js` 之後的參數，略過旗標。帶值的旗標要連值一起略過：`-c`、`--config`、`-m`、`--model`、`-p`、`--profile`、`-s`、`--sandbox`、`-a`、`--ask-for-approval`、`-C`、`--cd`、`--add-dir`、`-i`、`--image`、`--enable`、`--disable`、`--remote`、`--remote-auth-token-env`、`--local-provider`；`--x=y` 形式不帶額外值。
        - 第一個非旗標參數不存在，或是 `resume`、`fork` → `interactive`。
        - 是 `login` 或 `logout` → `login`。
        - 其他（`exec`、`e`、`review`、`mcp-server`、`mcp`、`app-server`、`cloud`、`apply`、`a`、`sandbox`、`debug`……），或是不認得的字（可能是位置參數 PROMPT）：
          - 不認得、且不在已知子指令清單內的字 → 視為 PROMPT → `interactive`。
          - 已知子指令清單：`exec e review login logout mcp plugin app-server remote-control app completion update doctor sandbox debug apply a resume queue archive delete migrate-rollouts migrate-nfs-db unarchive fork cloud exec-server features help mcp-server`；其中 `resume`、`fork` 已在上面處理。
   - `interface CodexTop { proc: ProcInfo; kind: CodexProcKind }`
   - `codexTopLevel(procs: ProcInfo[], codexHome: string, loginDir: string): CodexTop[]`：
     - 回傳所有被分類的程序中，父程序不是 codex 程序的那些（同一個 codex 的 node 與 codex.exe 只算一個，以最上層為準）。
     - 例外：daemon 一律各自回傳（即使父程序是 codex），kind 為 `daemon`。
   - `codexShellOf(top: ProcInfo, byPid: Map<number, ProcInfo>): ProcInfo | null`：
     - 回傳父程序。
     - 父程序是 `cmd.exe` 且 cmdline 含 `codex.cmd`（不分大小寫）時，再往上一層。
   - `interface CodexShellTarget { shell: ProcInfo; kind: ShellKind; useLast: boolean }`
   - `codexResumeTargets(tops: CodexTop[], byPid: Map<number, ProcInfo>): { targets: CodexShellTarget[]; orphans: number }`：
     - 只看 `interactive`。
     - 依 shell 分組，每個 shell 只出現一次。第一個 shell 的 `useLast` 為 true，其餘為 false。
     - 找不到 shell 或 shell 不是 powershell／cmd 的，計入 `orphans`。
   - `codexResumeCommand(useLast: boolean, prompt: string | null): string[]`：
     - 回傳 `['codex', 'resume']`；`useLast` 時加 `'--last'`；有 prompt 時再加 prompt。
     - 交給既有的 `shellLine` 處理引號，這裡不自己加引號。
2. 新檔 `src/core/codexmonitor.ts`：
   - 型別：
     ```ts
     interface CodexDecisionInput {
       usage: CodexUsage | null
       thresholds: Thresholds
       hasInteractive: boolean
       autoSwitch: boolean
       lastSwitchAt: number | null   // unix 秒
       notifiedKey: string | null    // 上次通知的 key
       now: number                   // unix 秒
     }
     type CodexDecision =
       | { action: 'none' }
       | { action: 'notify'; key: string }
       | { action: 'switch'; continue: boolean; reason: 'limit' | 'threshold' }
     ```
   - `decideCodex(i)` 依序判斷：
     1. 不切換，回 `none`：`!autoSwitch`、`usage` 為 null、`isStale(usage, now)`，或 `lastSwitchAt` 在 120 秒內。
     2. `usage.limit_reached` → `switch`，`continue: hasInteractive`，`reason: 'limit'`。
     3. 判斷是否達門檻：`five_hour.used_percent >= thresholds.five_hour`，或 `weekly.used_percent >= thresholds.seven_day`。
        - 沒有互動 codex → `switch`，`continue: false`，`reason: 'threshold'`。
        - 有互動 codex：先算 `key = 'th:' + (達門檻視窗中最晚的 resets_at ?? 'none')`；`key` 等於 `notifiedKey` 時回 `none`，否則回 `notify`。
     4. 其他 → `none`。
   - `codexSlotBlocked(slot: CodexSlot, usage: CodexUsage | null, th: Thresholds, now: number): boolean`，以下任一成立就回 true：
     - `slot.needs_login`。
     - `usage.limit_reached`，且沒有任何 `resets_at`，或有 `resets_at` 大於 now。
     - 任一視窗達門檻，且該視窗 `resets_at` 為 null 或大於 now。
   - `codexAvailableAt(usage, th, now): number`：被擋時取擋住它的視窗中最晚的 `resets_at`（沒有就用 `now + 5*3600`）；沒被擋時回 now。
   - `codexCandidates(slots, usageOf: (id) => CodexUsage | null, th, now, opts: { excludeId?: string | null; preferId?: string | null; extraBlocked?: (s) => boolean }): CodexSlot[]`：
     - 排除：`excludeId`、`codexSlotBlocked`、`extraBlocked`。
     - 排序：`preferId` 最前；其次快取新鮮（`!isStale`）的在前；再依 `five_hour.used_percent` 由低到高（null 視為 0）；最後依 `slots` 原順序。
   - `pickNextCodex(slots, usageOf, th, now, currentId)` = `codexCandidates(..., { excludeId: currentId })[0] ?? null`
   - `earliestCodexReset(slots, usageOf, th, now): number | null`：所有被擋的 slot 中 `codexAvailableAt` 的最小值；沒有任何 slot 時回 null。
3. 測試：
   - `tests/codexprocs.test.ts`：
     - 用上面的真實程序表當 fixture：node 啟動器為 interactive top；codex.exe 子程序不重複回傳；兩個 daemon 各自回傳。
     - 分類：`codex exec ...`、`codex e`、`codex review`、`codex mcp-server`、`codex login` 都不是 interactive；`codex resume --last`、`codex -m gpt-x "fix bug"`、`codex -c a=b`、`codex "hello"` 是 interactive；`loginDir` 下的 daemon 為 `login`；不相關的 node／codex 程序回 null。
     - cmd 經由 `codex.cmd` 啟動的 shell 往上跳一層；同一個 shell 兩個 codex 只產生一個 target；不同 shell 只有第一個 `useLast`；父程序為 explorer 時計入 orphans。
     - `codexResumeCommand`。
   - `tests/codexmonitor.test.ts`：`decideCodex` 每個分支、通知 key 去重、防抖；`codexSlotBlocked`（重置時間已過就不擋）；`codexCandidates` 的排序與排除；`earliestCodexReset`。

## 規則

- **讀檔、搜尋、列目錄只用檔案工具，不得用 Bash／shell 指令**（cat、ls、Get-Content 等都會被拒絕，並使整個任務失敗）。Bash 只能執行下面列出的指令。
- 註解只用繁體中文（台灣用語）或英文。不要 commit，不要改上面以外的檔案。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接：
  - `npx vitest run tests/codexprocs.test.ts tests/codexmonitor.test.ts`
  - `npm run typecheck`
- 完成後回報：改了哪些檔案、指令的結果行。
