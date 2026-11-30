# 任務 T-2：Copilot 額度查詢（copilotusage.ts＋測試）

專案：`C:\presonal_project\Switching_account\app`（Electron + TypeScript，vitest）。
請先讀：
- `C:\presonal_project\Switching_account\CLAUDE.md`
- `C:\presonal_project\Switching_account\docs\work\copilot-accounts\2-spec.md` 的「額度」一節與「資料與檔案」中 `usage/<id>.json` 的說明
- `src/core/copilotusagecache.ts`（T-1 已完成：`CopilotUsage`、`CopilotPremium` 型別）
- 參考寫法：`src/core/codexusage.ts`、`src/core/agyquota.ts`（`FetchLike`）、`tests/codexusage.test.ts`

## 只做這些（不要改其他檔案）

1. 新檔 `src/core/copilotusage.ts`（不 import electron；網路只經由傳入的 `fetchImpl`）：
   - `export const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user'`
   - re-export `FetchLike`（同 codexusage 的做法）與 `copilotusagecache` 的型別與函式。
   - `parseCopilotUser(json: unknown, nowSec: number): Omit<CopilotUsage, 'error' | 'error_kind'>`：
     - `plan` = `copilot_plan`（字串或 null）、`sku` = `access_type_sku`（字串或 null）。
     - `resets_at` = `Date.parse(quota_reset_date_utc)` 秒數；沒有或無效時試 `quota_reset_date`（`YYYY-MM-DD` 視為 UTC 00:00）；都沒有 null。
     - `premium` 取 `quota_snapshots.premium_interactions`：不存在或不是物件 → null。存在時：`unlimited = x.unlimited === true`；`entitlement`、`remaining` 取數字（非數字視為 0）；`used_percent`：`percent_remaining` 是數字時 `clamp(100 - percent_remaining, 0, 100)`，否則 `entitlement > 0 ? clamp((entitlement - remaining) / entitlement * 100) : 0`；unlimited 時 `used_percent = 0`；`overage_permitted = x.overage_permitted === true`。
     - `limit_reached = premium !== null && !premium.unlimited && !premium.overage_permitted && premium.remaining <= 0`。
     - `ts = nowSec`。任何欄位缺少都不丟例外。
   - `type CopilotFetchResult = { ok: true; usage: CopilotUsage } | { ok: false; kind: 'auth' | 'forbidden' | 'network'; status: number | null }`
   - `fetchCopilotUsage(token: string, fetchImpl: FetchLike, nowSec: number): Promise<CopilotFetchResult>`（絕不丟例外）：
     - `GET COPILOT_USER_URL`，標頭 `Authorization: token <token>`、`Accept: application/json`、`User-Agent: SwitchPilot`。
     - 200 且 JSON 可解析 → `{ok:true, usage: {...parseCopilotUser(json, nowSec), error: null, error_kind: null}}`。
     - 401 → `{ok:false, kind:'auth', status:401}`；403 → `forbidden`；其他狀態碼、JSON 錯誤、fetch 丟例外 → `network`（status 為狀態碼或 null）。
   - `failedUsage(prev: CopilotUsage | null, kind: 'auth' | 'forbidden' | 'network', status: number | null, nowSec: number): CopilotUsage`：保留 `prev` 的數值（`ts` 用 `prev?.ts ?? nowSec`；沒有 prev 時 premium=null、limit_reached=false），`error` 為 i18n 訊息（`err.copilotAuthExpired`／`err.copilotForbidden`／`err.copilotNetwork`，後兩者帶 `{status}`，status 為 null 時用 `t('common.unknownLabel')` 或既有的等價鍵——先搜尋 `main.ts` 有哪些可用），`error_kind` 對應 `auth_expired`／`forbidden`／`network`。
   - 錯誤訊息不得包含 token 或回應內容。
2. i18n：`src/shared/i18n/main.ts` 的 `mainZh` 與 `mainEn` 都新增 `err.copilotAuthExpired`（例：「GitHub 登入已失效，請重新登入」）、`err.copilotForbidden`（`{status}`，例：「GitHub 拒絕額度查詢（HTTP {status}），可能是限流或帳號沒有 Copilot」）、`err.copilotNetwork`（`{status}`）。先搜尋確認沒有重複。
3. 新測試 `tests/copilotusage.test.ts`（假 fetch，不對真實 API 發請求）：
   - 用下列實測回應（已去識別）測 `parseCopilotUser`：plan `individual`、sku `free_educational_quota`、`resets_at` = `Date.UTC(2026, 11, 1) / 1000`、premium `{entitlement:200, remaining:200, used_percent:0, unlimited:false, overage_permitted:false}`、`limit_reached:false`。
     ```json
     {"login":"someone","copilot_plan":"individual","access_type_sku":"free_educational_quota","quota_reset_date":"2026-12-01","quota_reset_date_utc":"2026-12-01T00:00:00.000Z","token_based_billing":true,
      "quota_snapshots":{"chat":{"entitlement":0,"remaining":0,"percent_remaining":100.0,"unlimited":true,"overage_permitted":false,"quota_id":"chat"},
       "completions":{"entitlement":0,"remaining":0,"percent_remaining":100.0,"unlimited":true,"overage_permitted":false,"quota_id":"completions"},
       "premium_interactions":{"entitlement":200,"remaining":200,"percent_remaining":100.0,"unlimited":false,"overage_permitted":false,"quota_id":"premium_interactions","quota_remaining":200.0}}}
     ```
   - 其他案例：用掉 150（`remaining:50, percent_remaining:25` → 75%）、`remaining:0` → limit_reached、`overage_permitted:true` 且 remaining 0 → 不算 limit_reached、unlimited、缺 `premium_interactions` → premium null、`entitlement:0` 非 unlimited → limit_reached、只有 `quota_reset_date`、沒有 percent_remaining 時用 entitlement 計算。
   - `fetchCopilotUsage`：檢查送出的 URL 與 `Authorization: token …` 標頭；200、401、403、500、JSON 壞掉、fetch 丟例外。
   - `failedUsage`：保留舊值、沒有 prev、錯誤訊息不含 token（用假 token 字串比對）。

## 規則

- **讀檔、搜尋、列目錄只用檔案工具（read file、list dir、grep 工具），不得用 Bash／shell 指令**（cat、ls、type、Get-Content、dir、findstr 都會被拒絕並使整個任務失敗）。Bash 只能執行下面列出的指令。
- 註解與文字只用繁體中文（台灣用語）或英文。
- 不要 commit，不要改上面以外的檔案。
- 只執行以下指令，字串完全相同；不加 cd、參數、管線、`2>&1`，也不要串接；工作目錄已正確：
  - `npx vitest run tests/copilotusage.test.ts tests/i18n.test.ts`
  - `npm run typecheck`
- 完成後回報：改了哪些檔案、上面兩個指令的結果行。
