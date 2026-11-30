# 任務 T-3：Copilot 程序判定與自動切換判斷（copilotprocs.ts、copilotmonitor.ts＋測試）

專案：`C:\presonal_project\Switching_account\app`（Electron + TypeScript，vitest）。
請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`
- `C:\presonal_project\Switching_account\docs\work\copilot-accounts\2-spec.md` 的「程序判定」「切換」第 5 步、「自動切換」三節
- `src/core/copilotaccounts.ts`、`src/core/copilotusagecache.ts`（T-1 已完成）
- 參考寫法：`src/core/codexprocs.ts`、`src/core/codexmonitor.ts`、`src/core/codexusagecache.ts`（`isStale`）、`src/core/sessions.ts`（`ProcInfo`、`tokenize`、`shellKindOf`）、`src/core/thresholds.ts`（`Thresholds`）、`tests/codexprocs.test.ts`、`tests/codexmonitor.test.ts`

## 只做這些（不要改其他檔案）

1. 新檔 `src/core/copilotprocs.ts`（不 import electron、不做網路；只有 `copilotSessionOf` 讀檔）：
   - `type CopilotProcKind = 'interactive' | 'noninteractive' | 'login'`
   - `isCopilotProc(p: ProcInfo)`：`p.name` 不分大小寫等於 `copilot.exe`；或 name 為 `node.exe`／`node` 且 cmdline（不分大小寫、`\` 換成 `/`）含 `@github/copilot`。
   - `classifyCopilotProc(p): CopilotProcKind | null`（非 copilot 回 null）：
     - 用 `sessions.tokenize(p.cmdline)` 切 token；第一個 token 是執行檔。node 啟動器時，從含 `@github/copilot` 的 token 之後才開始看參數。
     - 每個參數取 `=` 前的部分比對（只對 `-` 開頭的 token）。
     - 任一參數為 `-p`、`--prompt`、`--acp`、`--server`、`--connect` → `noninteractive`。
     - 子指令黑名單 `login help init config update version workflow sessions memories plugin mcp skill instruction lsp sandbox completion app`：某個參數（不以 `-` 開頭）等於其中之一，且前一個 token 是執行檔本身或不以 `-` 開頭 → `login` 為 `login`，其他為 `noninteractive`。（前一個 token 以 `-` 開頭時視為該旗標的值，不算子指令。）
     - 其他 → `interactive`。
   - `interface CopilotTop { proc: ProcInfo; kind: CopilotProcKind; pids: number[] }`：`pids` 為該程序與其所有後代（用傳入的程序表遞迴找子程序）。
   - `copilotTopLevel(procs): CopilotTop[]`：父程序也是 copilot 程序的不算頂層（同 `codexTopLevel`）。
   - `copilotShellOf(top: ProcInfo, byPid)`：父程序；若父程序是 `cmd.exe` 且 cmdline 含 `copilot.cmd`（不分大小寫）再往上一層。
   - `copilotSessionOf(pids: number[], sessionDir = paths.copilotSessionDir()): string | null`：列出 `sessionDir` 下的子目錄，找含 `inuse.<pid>.lock` 檔（pid 屬於 pids）的目錄，回傳目錄名；目錄名須符合 `/^[0-9a-f-]{8,64}$/i`；目錄不存在或讀取失敗回 null。
   - `copilotExeOf(proc: ProcInfo): string | null`：`copilot.exe` 程序取 cmdline 第一個 token（需以 `.exe` 結尾且為絕對路徑）；其他回 null。
   - `copilotResumeLine(exe: string, kind: 'powershell' | 'cmd', sessionId: string | null, prompt: string | null): string | null`：
     - 參數：有 sessionId → `['--resume', sessionId]`，否則 `['--continue']`；prompt 非空白時加 `['-i', prompt]`。
     - exe 含空白：powershell 用 `& "<exe>"`，cmd 用 `"<exe>"`；不含空白直接用。exe 含 `"` 或控制字元時回 null。
     - 參數引號規則照 `sessions.shellLine` 的檢查與加引號方式（powershell 單引號、cmd 雙引號；不合法字元回 null），但開頭換成上面的 exe，不是 `claude`。可以把 `shellLine` 的參數處理抽成共用函式 export，但不得改變 `shellLine` 的輸出。
   - `copilotResumeArgs(sessionId, prompt): string[]`（給 wt 新分頁用，不加引號）。
2. 新檔 `src/core/copilotmonitor.ts`（純函式，不讀檔）：
   - 新鮮度：用 `copilotusagecache` 的 `ts`，超過 10 分鐘（600 秒）視為過舊（在 `copilotusagecache.ts` 沒有 `isStale` 時，在本檔自己寫 `isCopilotStale(u, now)`，不要改 T-1 的檔案）。
   - `interface CopilotDecisionInput { usage: CopilotUsage | null; thresholds: Thresholds; hasInteractive: boolean; autoSwitch: boolean; lastSwitchAt: number | null; notifiedKey: string | null; now: number }`（秒）
   - `type CopilotDecision = { action: 'none' } | { action: 'notify'; key: string } | { action: 'switch'; continue: boolean; reason: 'limit' | 'threshold' }`
   - `decideCopilot(i)`：
     1. `!autoSwitch`、usage null、過舊、`lastSwitchAt` 在 120 秒內 → none。
     2. `usage.limit_reached` → switch（`continue: hasInteractive`、reason `limit`）。
     3. `premium` null 或 unlimited → none。
     4. `premium.used_percent >= thresholds.seven_day`：沒有互動 → switch（`continue:false`、`threshold`）；有互動 → key = `copilot:${resets_at ?? 'none'}`，等於 `notifiedKey` 時 none，否則 notify。
     5. 其他 none。
   - `copilotSlotBlocked(slot, u, th, now)`：`slot.needs_login` → true；u 為 null → false；`u.limit_reached` 且（`resets_at` 為 null 或 > now）→ true；premium 非 null、非 unlimited、`used_percent >= th.seven_day` 且（`resets_at` null 或 > now）→ true；否則 false。
   - `copilotAvailableAt(u, th, now)`：被擋時回 `resets_at`（null 時 `now + 24*3600`）；沒被擋回 now。
   - `copilotCandidates(slots, usageOf, th, now, opts: {excludeId?, preferId?, extraBlocked?})`：同 `codexCandidates` 的排除與排序，只是用量排序改用 `premium?.used_percent ?? 0`（unlimited 為 0）。
   - `pickNextCopilot(slots, usageOf, th, now, currentId?)`、`earliestCopilotReset(slots, usageOf, th, now)`：同 codex 版。
3. 新測試 `tests/copilotprocs.test.ts`、`tests/copilotmonitor.test.ts`：
   - procs 分類案例：`C:\Users\x\AppData\Local\GitHubCopilotCLI\copilot.exe`（無參數）→ interactive；`--resume`；`--resume abc-123 -i "continue"`；`--continue -i login`（→ noninteractive，已知限制）；`-p x`；`--prompt=x`；`--acp`；`login`；`login --web-flow` → login；`mcp list` → noninteractive；`--model gpt-5 --continue` → interactive；`--model help`（help 是 --model 的值）→ interactive；路徑 `C:\my-p\copilot.exe` → interactive；`node C:\…\node_modules\@github\copilot\index.js` → interactive、加 `-p x` → noninteractive；`node other.js` → null；`notepad.exe` → null。
   - 頂層：node 啟動器＋copilot.exe 子程序只算一個，`pids` 含兩者。
   - `copilotSessionOf`：在 temp 目錄建 `session-state/<uuid>/inuse.123.lock`，pids `[999, 123]` → uuid；沒有 → null；目錄不存在 → null；名稱不合法的目錄忽略。用 `useTempEnv()` 或 `fs.mkdtempSync`，不碰真實 `~/.copilot`。
   - `copilotResumeLine`：powershell／cmd、有無 session、有無 prompt、exe 含空白、不合法字元回 null。
   - monitor：decide 各分支（含 premium null、unlimited、只通知一次、防抖、過舊）、blocked、availableAt、candidates 排序與排除、pickNext、earliestReset。

## 規則

- **讀檔、搜尋、列目錄只用檔案工具（read file、list dir、grep 工具），不得用 Bash／shell 指令**（cat、ls、type、Get-Content、dir、findstr 都會被拒絕並使整個任務失敗）。Bash 只能執行下面列出的指令。
- 註解與文字只用繁體中文（台灣用語）或英文。
- 不要 commit，不要改上面以外的檔案（`sessions.ts` 只能做上面說的抽出共用函式）。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接；工作目錄已正確：
  - `npx vitest run tests/copilotprocs.test.ts tests/copilotmonitor.test.ts tests/sessions.test.ts`
  - `npm run typecheck`
- 完成後回報：改了哪些檔案、上面兩個指令的結果行。
