// 主程序控制器：輪詢、切換流程、登入流程、狀態推送。
// 移植自 Python gui.py 的非 UI 邏輯。不 import electron：Notification、clipboard 等由外部注入。
// 任何事件、log、錯誤訊息都不得包含 token。
import { envVar } from '../shared/env'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import * as accounts from '../core/accounts'
import { defaultCredOps, parseBlob, type AgyCred, type AgyCredOps } from '../core/agycred'
import * as agyacc from '../core/agyaccounts'
import { fetchAgyQuota, readAgyQuota, writeAgyQuota, type FetchLike } from '../core/agyquota'
import { acquireFileLock, type FileLock } from '../core/filelock'
import * as routingMod from '../core/routing'
import * as skillsetup from '../core/skillsetup'
import * as config from '../core/config'
import { thresholdsFromConfig } from '../core/thresholds'
import * as integration from '../core/integration'
import type { MigrateResult } from '../core/appdirmigrate'
import * as launcherMod from '../core/launcher'
import { withSlotLock } from '../core/lock'
import * as login from '../core/login'
import { Monitor, type EventRecord, type UsageRecord } from '../core/monitor'
import * as nodebin from '../core/nodebin'
import { exhaustedRecovered, slotAvailableAt, slotBlocked } from '../core/claudeavail'
import { needsRelogin, readUsageApi, UsagePoller, type FetchImpl, type UsageApiRecord } from '../core/oauth'
import * as paths from '../core/paths'
import { pidAlive, killTree, whichFirst } from '../core/procutil'
import * as sessions from '../core/sessions'
import { injectCtrlKey, injectLine, injectSubmit } from '../core/coninject'
import * as storage from '../core/storage'
import * as switchplan from '../core/switchplan'
import * as usage from '../core/usage'
import * as updater from '../core/updater'
import * as dispatchlog from '../core/dispatchlog'
import { codexIdentity, readCodexAuth } from '../core/codexauth'
import * as codexacc from '../core/codexaccounts'
import {
  fetchCodexUsage,
  isStale as codexIsStale,
  readCodexUsage,
  refreshCodexToken,
  writeCodexUsage
} from '../core/codexusage'
import {
  classifyCodexProc,
  codexResumeCommand,
  codexResumeTargets,
  codexTopLevel,
  type CodexTop
} from '../core/codexprocs'
import { decideCodex, earliestCodexReset, pickNextCodex } from '../core/codexmonitor'
import * as copilotacc from '../core/copilotaccounts'
import { currentCopilotUser, readCopilotConfig } from '../core/copilotconfig'
import { defaultCopilotCredOps, type CopilotCredOps } from '../core/copilotcred'
import { decideCopilot, earliestCopilotReset, pickNextCopilot } from '../core/copilotmonitor'
import {
  copilotExeOf,
  copilotResumeArgs,
  copilotResumeLine,
  copilotSessionOf,
  copilotShellOf,
  copilotTabCommand,
  copilotTopLevel
} from '../core/copilotprocs'
import {
  failedUsage as copilotFailedUsage,
  fetchCopilotUsage,
  isStale as copilotIsStale,
  readCopilotUsage,
  writeCopilotUsage
} from '../core/copilotusage'
import {
  getLanguage,
  resolveLanguage,
  setLanguage,
  t
} from '../shared/i18n'
import type {
  AccountView,
  AgyAccountView,
  AgyLoginView,
  CodexAccountView,
  CodexLoginView,
  CopilotAccountView,
  CopilotLoginView,
  Routing,
  RoutingSetupState,
  UpdateView,
  AppConfigPatch,
  AppState,
  CliView,
  DispatchRecentView,
  DispatchRunningView,
  ErrorCode,
  EventItem,
  LoginBrowser,
  LoginView,
  Result,
  RunView,
  UsageWindow
} from '../shared/types'

const TICK_MS = 3000
const CLEANUP_EVERY_S = 600
const API_BLOCK_WINDOW_S = 600
const LOGIN_POLL_MS = 1000
const LOGIN_TIMEOUT_MS = 300_000
const PUSH_THROTTLE_MS = 200
const MAX_EVENTS = 200
const NODE_CACHE_MS = 60_000
/** Codex：安裝偵測間隔、登入檢查間隔與逾時、鎖逾時、token 提前更新時間 */
const CODEX_DETECT_MS = 10 * 60 * 1000
const CODEX_LOGIN_POLL_MS = 2000
const CODEX_LOGIN_TIMEOUT_MS = 10 * 60 * 1000
const CODEX_REFRESH_AHEAD_S = 24 * 3600
const CODEX_RETRY_PAUSE_S = 30
/** Copilot：安裝偵測間隔、登入檢查間隔與逾時、自動切換失敗後的暫停、token 讀取重試次數 */
const COPILOT_DETECT_MS = 10 * 60 * 1000
const COPILOT_LOGIN_POLL_MS = 2000
const COPILOT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000
const COPILOT_RETRY_PAUSE_S = 30
const COPILOT_TOKEN_RETRIES = 5
const COPILOT_HOST = 'https://github.com'
const SCAN_MS = 15_000
/** 不重啟模式：切換後處理舊帳號 stopfailure 的視窗（秒） */
const LIVE_WINDOW_S = 30
/** 切換當下送提示：該 session 最後一次 stopfailure 距今不得超過此秒數 */
const INTERRUPT_MAX_AGE_S = 900
/** 找不到可切換目標後，自動切換暫停的秒數 */
const NO_TARGET_PAUSE_S = 60
/** 自動整理：送出後這段秒數內的 prompt 事件視為整理本身造成，不算新 prompt */
const COMPACT_IGNORE_S = 30
/** agy 額度輪詢間隔 */
const AGY_POLL_MS = 5 * 60 * 1000
/** agy 登入流程：輪詢間隔與逾時 */
const AGY_LOGIN_POLL_MS = 2000
const AGY_LOGIN_TIMEOUT_MS = 10 * 60 * 1000
const AGY_LOCK_STALE_MS = 70 * 60 * 1000
/** access token 剩餘時間低於此值視為過期，不查額度 */
const AGY_TOKEN_MARGIN_MS = 60_000
const AGY_DEFAULT_VERSION = '1.5.8'
const agyBusyMsg = (): string => t('agy.busyDispatch')
/** 更新檢查：啟動後第一次、之後的間隔 */
const UPDATE_FIRST_MS = 30_000
const UPDATE_EVERY_MS = 600_000
/** 下載進度最多每隔這麼久推送一次 */
const UPDATE_PROGRESS_MS = 500
/** checkForUpdate 回傳的 release（型別由 updater 推導）。 */
type UpdateRelease = NonNullable<Awaited<ReturnType<typeof updater.checkForUpdate>>['latest']>
const SAFE_SESSION_RE = /^[0-9A-Za-z-]{1,64}$/

/** 每個 session 的 turn 相關事件時間（unix 秒）；自動整理用。 */
interface SessionEvents {
  lastPromptTs: number
  lastStopTs: number
  lastStopFailureTs: number
  /** 任何 prompt／stop／stopfailure 事件 */
  lastEventTs: number
  lastKind: 'prompt' | 'stop' | 'stopfailure' | null
}

/** 自動整理後清除畫面待處理紀錄（AC-14'、R-7）。 */
interface PendingClear {
  pid: number
  sid: string
  sentAt: number
  sawBusy: boolean
  ctxAtSend: number | null
  cwd?: string | null
}

/**
 * 清除模式「先存工作紀錄再 /clear」待處理紀錄：
 * saving：已送存檔提示，等該回合 stop 後送 /clear；
 * resume：已送 /clear，稍候送接續提示（/clear 後 session id 會變，只比對 pid）。
 */
interface PendingHandoff {
  pid: number
  sid: string
  file: string
  where: string
  stage: 'saving' | 'resume'
  /** claude 的工作資料夾（紀錄檔相對於此） */
  cwd: string | null
  sentAt: number
  /** 進入 resume 階段的時間 */
  clearedAt: number
}

/** 存檔回合最長等候秒數；逾時不清除 */
const HANDOFF_TIMEOUT_S = 600
/** /clear 後多久才送接續提示 */
const RESUME_DELAY_S = 3
/** /clear 後最長等候 idle 秒數；逾時不送接續提示 */
const RESUME_TIMEOUT_S = 60

/** docs/handoff/handoff-YYYYMMDD-HHmmss.md（本地時間；相對於 claude 的工作資料夾）。 */
export function handoffFileName(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  return `docs/handoff/handoff-${stamp}.md`
}

/** 資料夾比對：忽略大小寫、斜線方向與結尾斜線；子資料夾也算。 */
function normFolder(p: string): string {
  return p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

function folderMatches(cwd: string | null, folders: string[]): boolean {
  if (folders.length === 0) return true
  if (!cwd) return false
  const c = normFolder(cwd)
  return folders.some((f) => {
    const n = normFolder(f)
    return n !== '' && (c === n || c.startsWith(n + '\\'))
  })
}

export interface PollerLike {
  pollAll(): Promise<boolean>
  readonly running: boolean
  /** 切換前確保目標帳號 token 有效；沒實作時視為 'ok'。 */
  ensureFresh?(slotId: string): Promise<'ok' | 'dead' | 'error'>
}

export interface LauncherLike {
  launch(
    folder: string,
    cont: boolean,
    opts: {
      node: string
      binDir: string
      resume?: string
      prompt?: string
      extraArgs?: string[]
    }
  ): string
  activeRuns(): launcherMod.RunState[]
  requestRestart(run: launcherMod.RunState): Promise<boolean>
  releaseRestart(run: launcherMod.RunState, opts?: launcherMod.RestartOptions): void
  abortRestart(run: launcherMod.RunState): void
}

/** 外部 CLI 相關的系統操作；測試注入假的。 */
export interface CliOps {
  listProcesses(): Promise<sessions.ProcInfo[]>
  kill(pid: number): Promise<boolean>
  inject(shellPid: number, line: string): Promise<boolean>
  /** 對執行中的 claude 輸入文字並送出（先文字、再單獨送 Enter） */
  injectSubmit(claudePid: number, text: string): Promise<boolean>
  /** 送出 Ctrl+字母到目標 console */
  injectCtrlKey?: (targetPid: number, letter: string) => Promise<boolean>
  /** 只結束單一程序（不含子程序）；Codex 切換時要保留 daemon，不能用 kill（killTree）。 */
  killOne?: (pid: number) => Promise<boolean>
}

/** 只結束單一程序（taskkill 不加 /T）。回傳之後該 pid 是否已不存在。 */
async function killOnly(pid: number): Promise<boolean> {
  await new Promise<void>((resolve) => {
    try {
      execFile(
        'taskkill',
        ['/PID', String(Math.trunc(Number(pid))), '/F'],
        { windowsHide: true, timeout: 15000 },
        () => resolve()
      )
    } catch {
      resolve()
    }
  })
  const deadline = Date.now() + 3000
  while (pidAlive(pid)) {
    if (Date.now() >= deadline) return false
    await sleep(100)
  }
  return true
}

/** 是否有 agy 派工執行中（codex、copilot 派工不影響 agy 的換帳號與登入）。 */
function agyDispatchRunning(): boolean {
  return dispatchlog.listRunning().some((r) => r.provider === 'agy')
}

const defaultCliOps = (): CliOps => {
  const fake = envVar('FAKE_CLIS')
  return {
    // 僅供畫面截圖：SWITCHPILOT_FAKE_CLIS=<ProcInfo[] 的 JSON 檔>，此時 kill／inject 不做任何事
    listProcesses: fake
      ? async () => {
          try {
            return JSON.parse(fs.readFileSync(fake, 'utf-8')) as sessions.ProcInfo[]
          } catch {
            return []
          }
        }
      : sessions.listProcesses,
    kill: fake ? async () => false : killTree,
    inject: fake ? async () => false : (pid, line) => injectLine(pid, line),
    injectSubmit: fake ? async () => false : (pid, text) => injectSubmit(pid, text),
    injectCtrlKey: fake ? async () => false : (pid, letter) => injectCtrlKey(pid, letter),
    killOne: fake ? async () => false : killOnly
  }
}

/** 預設的 Codex 偵測：`where codex`，優先取 .exe／.cmd（npm 全域安裝同時會有無副檔名的 shell 腳本）。 */
function defaultFindCodex(): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('where', ['codex'], { windowsHide: true, timeout: 10000, encoding: 'utf8' }, (err, out) => {
        if (err) return resolve(null)
        const lines = String(out)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
        resolve(lines.find((l) => /\.(exe|cmd)$/i.test(l)) ?? lines[0] ?? null)
      })
    } catch {
      resolve(null)
    }
  })
}

/** 執行 `<codex> --version`，解析 `codex-cli X.Y.Z`。 */
function defaultCodexVersion(bin: string | null): Promise<string | null> {
  return new Promise((resolve) => {
    if (!bin) return resolve(null)
    const cmd = /\.cmd$/i.test(bin)
    try {
      execFile(
        cmd ? 'cmd.exe' : bin,
        cmd ? ['/d', '/s', '/c', `"${bin}" --version`] : ['--version'],
        { windowsHide: true, timeout: 15000, encoding: 'utf8', windowsVerbatimArguments: cmd },
        (err, out) => {
          const m = err ? null : /codex-cli\s+(\d+\.\d+\.\d+\S*)/i.exec(String(out))
          resolve(m ? m[1] : null)
        }
      )
    } catch {
      resolve(null)
    }
  })
}

/** 預設的 Codex 登入：直接 spawn `codex login`（不開視窗），CODEX_HOME 指向暫用資料夾。 */
function defaultLaunchCodexLogin(bin: string | null, home: string): { pid: number } | null {
  if (!bin) return null
  try {
    const env = { ...process.env, CODEX_HOME: home }
    const opts = { env, windowsHide: true, stdio: 'ignore' as const }
    const child = /\.cmd$/i.test(bin)
      ? spawn('cmd.exe', ['/d', '/s', '/c', 'codex', 'login'], opts)
      : spawn(bin, ['login'], opts)
    child.on('error', () => {})
    return child.pid ? { pid: child.pid } : null
  } catch {
    return null
  }
}

/** 預設的 Codex 新分頁接續：wt 新分頁執行 `codex <args>`；找不到 wt 用 cmd start。 */
function defaultLaunchCodexResume(args: string[]): void {
  const local = process.env.LOCALAPPDATA
  const extra = local ? path.join(local, 'Microsoft', 'WindowsApps') : ''
  const wt = whichFirst(['wt.exe'], (process.env.PATH ?? '') + (extra ? ';' + extra : ''))
  const opts = { env: { ...process.env }, detached: true, stdio: 'ignore' as const }
  const child = wt
    ? spawn(wt, ['-w', 'new', '--title', 'Codex', 'cmd.exe', '/k', 'codex', ...args], opts)
    : spawn('cmd.exe', ['/d', '/c', 'start', 'Codex', 'cmd.exe', '/k', 'codex', ...args], opts)
  child.on('error', () => {})
  child.unref()
}

/** 預設的 Copilot 偵測：先找 %LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe，再 `where copilot`（取 .exe／.cmd）。 */
function defaultFindCopilot(): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const local = process.env.LOCALAPPDATA
      if (local) {
        const exe = path.join(local, 'GitHubCopilotCLI', 'copilot.exe')
        if (fs.existsSync(exe)) return resolve(exe)
      }
      execFile('where', ['copilot'], { windowsHide: true, timeout: 10000, encoding: 'utf8' }, (err, out) => {
        if (err) return resolve(null)
        const lines = String(out)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
        resolve(lines.find((l) => /\.(exe|cmd)$/i.test(l)) ?? null)
      })
    } catch {
      resolve(null)
    }
  })
}

/** 執行 `<copilot> --version`，解析 `GitHub Copilot CLI X.Y.Z.`。 */
function defaultCopilotVersion(bin: string | null): Promise<string | null> {
  return new Promise((resolve) => {
    if (!bin) return resolve(null)
    const cmd = /\.cmd$/i.test(bin)
    try {
      execFile(
        cmd ? 'cmd.exe' : bin,
        cmd ? ['/d', '/s', '/c', `"${bin}" --version`] : ['--version'],
        { windowsHide: true, timeout: 15000, encoding: 'utf8', windowsVerbatimArguments: cmd },
        (err, out) => {
          const m = err ? null : /GitHub Copilot CLI\s+(\d+\.\d+\.\d+\S*?)\.?\s/i.exec(String(out) + ' ')
          resolve(m ? m[1] : null)
        }
      )
    } catch {
      resolve(null)
    }
  })
}

/** 預設的 Copilot 登入：spawn `copilot login --web-flow`（不開視窗），COPILOT_HOME 指向暫用資料夾，並移除會覆蓋登入的 token 環境變數。 */
function defaultLaunchCopilotLogin(bin: string | null, home: string): { pid: number } | null {
  if (!bin) return null
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, COPILOT_HOME: home }
    delete env.COPILOT_GITHUB_TOKEN
    delete env.GH_TOKEN
    delete env.GITHUB_TOKEN
    const opts = { env, windowsHide: true, stdio: 'ignore' as const }
    const child = /\.cmd$/i.test(bin)
      ? spawn('cmd.exe', ['/d', '/s', '/c', `"${bin}"`, 'login', '--web-flow'], {
          ...opts,
          windowsVerbatimArguments: true
        })
      : spawn(bin, ['login', '--web-flow'], opts)
    child.on('error', () => {})
    return child.pid ? { pid: child.pid } : null
  } catch {
    return null
  }
}

/** 預設的 Copilot 新分頁接續：wt 新分頁執行 `cmd /k <exe> ...args`；找不到 wt 用 cmd start。 */
function defaultLaunchCopilotResume(exe: string, args: string[]): void {
  const local = process.env.LOCALAPPDATA
  const extra = local ? path.join(local, 'Microsoft', 'WindowsApps') : ''
  const wt = whichFirst(['wt.exe'], (process.env.PATH ?? '') + (extra ? ';' + extra : ''))
  const cmdLine = copilotTabCommand(exe, args)
  if (!cmdLine) throw new Error('unsafe copilot command')
  const opts = {
    env: { ...process.env },
    detached: true,
    stdio: 'ignore' as const,
    windowsVerbatimArguments: true
  }
  const child = wt
    ? spawn(wt, ['-w', 'new', '--title', 'Copilot', 'cmd.exe', '/d', '/s', '/k', cmdLine], opts)
    : spawn('cmd.exe', ['/d', '/s', '/c', 'start', 'Copilot', 'cmd.exe', '/d', '/s', '/k', cmdLine], opts)
  child.on('error', () => {})
  child.unref()
}

const inertCopilotCred: CopilotCredOps = {
  read: async () => null,
  ensure: async () => undefined
}

/** 預設的 agy 版本查詢：執行 `agy --version` 取第一個 x.y.z，失敗用 1.5.8。 */
function defaultAgyVersion(): Promise<string> {
  return new Promise((resolve) => {
    try {
      const bin = whichFirst(['agy.exe']) ?? 'agy'
      execFile(
        bin,
        ['--version'],
        { windowsHide: true, timeout: 10000, encoding: 'utf8' },
        (err, out) => {
          const m = err ? null : /\d+\.\d+\.\d+/.exec(String(out))
          resolve(m ? m[0] : AGY_DEFAULT_VERSION)
        }
      )
    } catch {
      resolve(AGY_DEFAULT_VERSION)
    }
  })
}

/** 預設的 agy 登入：以 wt 開新分頁執行 agy（標題「agy 登入」），找不到 wt 用 cmd /c start。 */
function defaultLaunchAgyLogin(): void {
  const agy = whichFirst(['agy.exe']) ?? 'agy'
  const local = process.env.LOCALAPPDATA
  const extra = local ? path.join(local, 'Microsoft', 'WindowsApps') : ''
  const wt = whichFirst(['wt.exe'], (process.env.PATH ?? '') + (extra ? ';' + extra : ''))
  const opts = { env: { ...process.env }, detached: true, stdio: 'ignore' as const }
  const child = wt
    ? spawn(wt, ['-w', 'new', '--title', t('agy.loginTitle'), agy], opts)
    : spawn('cmd.exe', ['/d', '/c', 'start', t('agy.loginTitle'), agy], opts)
  child.on('error', () => {})
  child.unref()
}

/** 僅供畫面截圖：SWITCHPILOT_FAKE_AGYCRED=<json 檔> 時用檔案當認證管理員；停用輪詢時不碰真的認證管理員。 */
function fileCredOps(file: string): AgyCredOps {
  return {
    async read() {
      const v = storage.readJson(file, null) as Partial<AgyCred> | null
      return v && typeof v.blob === 'string' ? { user: String(v.user ?? ''), blob: v.blob } : null
    },
    async write(c) {
      storage.writeJsonAtomic(file, c)
    },
    async remove() {
      fs.rmSync(file, { force: true })
    }
  }
}

const inertCredOps: AgyCredOps = {
  read: async () => null,
  write: async () => undefined,
  remove: async () => undefined
}

export interface LoginSessionLike {
  startedAt: number
  start(): void
  poll(): login.LoginPoll
  loginUrl(): string | null
  lastLines(n?: number): string[]
  result(): { creds: Record<string, unknown>; account: Record<string, unknown> }
  cancel(): Promise<void>
  cleanup(): void
}

export interface ControllerDeps {
  /** 毫秒。 */
  now?: () => number
  poller?: PollerLike
  launcher?: LauncherLike
  notify?: (title: string, body: string) => void
  findNode?: () => string | null
  scriptsDir?: string
  push?: (state: AppState) => void
  createLogin?: (opts: { node: string; binDir: string; browser: LoginBrowser }) => LoginSessionLike
  copyText?: (text: string) => void
  pidAlive?: (pid: number) => boolean
  cli?: CliOps
  /** 用量 API／token 更新使用的 fetch（main 傳入 Electron net.fetch，以信任系統憑證）。 */
  fetchImpl?: FetchImpl
  /** 讀取 Claude 的 sessions 檔（測試可注入）。 */
  readClaudeSessions?: () => sessions.ClaudeSessionRec[]
  /** inject 前等待毫秒數（預設 800）。 */
  injectDelayMs?: number
  /** 啟動時資料夾搬移的結果（main 傳入），只用來記事件。 */
  appDirMigration?: MigrateResult
  /** 不啟動用量輪詢（亦可用環境變數 SWITCHPILOT_DISABLE_POLL=1）。 */
  disablePoll?: boolean
  /** 等待 claude 結束：檢查間隔與上限（毫秒）。 */
  waitIntervalMs?: number
  waitMaxMs?: number
  /** agy 登入資料（認證管理員）存取；測試注入假的。 */
  agyCred?: AgyCredOps
  /** 取得 agy 版本（額度 API 的 User-Agent 用）。 */
  agyVersion?: () => Promise<string>
  /** agy 額度查詢用的 fetch（main 傳入 net.fetch）。 */
  agyFetch?: FetchLike
  /** Codex 用量與 token 更新用的 fetch（main 傳入 net.fetch）；沒有就用 fetchImpl。 */
  codexFetch?: FetchLike
  /** 尋找 codex 執行檔（預設 where codex；停用輪詢或 SWITCHPILOT_FAKE_CODEX=1 時預設為 null）。 */
  findCodex?: () => Promise<string | null>
  /** 取得 codex 版本（`codex-cli X.Y.Z`）。 */
  codexVersion?: () => Promise<string | null>
  /** 啟動 `codex login`（CODEX_HOME 指向暫用資料夾）；失敗回傳 null。 */
  launchCodexLogin?: (codexHomeDir: string) => { pid: number } | null
  /** 開新分頁執行 `codex <args>`（接續失敗時用）。 */
  launchCodexResume?: (args: string[]) => void
  /** Copilot 用量查詢用的 fetch（main 傳入 net.fetch）；沒有就用 fetchImpl。 */
  copilotFetch?: FetchLike
  /** 尋找 copilot 執行檔（停用輪詢、SWITCHPILOT_FAKE_COPILOT=1 或測試時預設為 null）。 */
  findCopilot?: () => Promise<string | null>
  /** 取得 copilot 版本（`GitHub Copilot CLI X.Y.Z`）。 */
  copilotVersion?: () => Promise<string | null>
  /** 啟動 `copilot login --web-flow`（COPILOT_HOME 指向暫用資料夾）；失敗回傳 null。 */
  launchCopilotLogin?: (bin: string | null, home: string) => { pid: number } | null
  /** Copilot 認證管理員（讀／補寫 token）；測試注入假的。 */
  copilotCred?: CopilotCredOps
  /** 開新分頁執行 `<exe> <args>`（接續失敗時用）。 */
  launchCopilotResume?: (exe: string, args: string[]) => void
  /** 登入後等 token 寫入認證管理員的重試間隔（毫秒，預設 1000）。 */
  copilotTokenRetryMs?: number
  /** 開新分頁執行 agy 讓使用者登入。 */
  launchAgyLogin?: () => void
  /** 套用「開機自動啟動」（main 注入 setLoginItemSettings）；丟例外表示失敗。 */
  applyLoginItem?: (enabled: boolean) => void
  /** 尋找 agy 執行檔（測試可注入）。 */
  findAgy?: () => string | null
  /** 讀取內附的 model-routing skill 檔案內容（測試可注入）。 */
  readBundledSkill?: () => string | null
  /** 檢查／下載更新用的 fetch（main 傳入 net.fetch）；沒有就不檢查更新。 */
  updateFetch?: typeof fetch
  /** 目前版本（main 傳入 app.getVersion()）。 */
  appVersion?: string
  /** portable exe 路徑（PORTABLE_EXECUTABLE_FILE）；沒有就不提供自動替換。 */
  portableExe?: string | null
  /** 啟動脫離父程序的程式（更新腳本）。 */
  spawnDetached?: (file: string, args: string[]) => Promise<boolean> | boolean | void
  /** 結束本程式。 */
  quitApp?: () => void
  /** 用預設瀏覽器開啟網址。 */
  openExternal?: (url: string) => void
}

class ControllerError extends Error {
  constructor(
    message: string,
    public code: ErrorCode
  ) {
    super(message)
    this.name = 'ControllerError'
  }
}

const ok: Result = { ok: true }
const fail = (error: string, code: ErrorCode = 'UNKNOWN'): Result => ({ ok: false, error, code })
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function toWindow(v: unknown): UsageWindow {
  if (!isObj(v)) return null
  const u = Number(v.used_percentage)
  if (v.used_percentage === null || v.used_percentage === undefined || !Number.isFinite(u)) {
    return null
  }
  const r = Number(v.resets_at)
  return { used_percentage: u, resets_at: Number.isFinite(r) ? r : 0 }
}

const idleLogin = (): LoginView => ({
  state: 'idle',
  url: null,
  email: null,
  message: null,
  startedAt: null,
  reloginSlotId: null,
  defaultName: null
})

export class Controller {
  readonly monitor: Monitor
  private cfg: config.Config
  private now: () => number
  private poller: PollerLike
  private launcher: LauncherLike
  private notify: (title: string, body: string) => void
  private findNodeFn: () => string | null
  private appDirMigration: MigrateResult | undefined
  private scriptsDir: string | undefined
  private pushFn: (state: AppState) => void
  private createLogin: NonNullable<ControllerDeps['createLogin']>
  private copyText: ((text: string) => void) | undefined
  private alive: (pid: number) => boolean
  private pollDisabled: boolean
  private cli: CliOps
  private scanEnabled: boolean
  private injectDelayMs: number
  private waitIntervalMs: number
  private waitMaxMs: number
  private agyOps: AgyCredOps
  private agyVersionFn: () => Promise<string>
  private agyVersionCache: string | null = null
  private agyFetchImpl: FetchLike | undefined
  private launchAgyLoginFn: () => void
  private findAgyFn: () => string | null
  private readBundledSkillFn: () => string | null
  private routingSetupCache: Omit<RoutingSetupState, 'agyAccounts'> | null = null
  private agyCur: { email: string | null; slotId: string | null; expiryMs: number | null } | null =
    null
  private agyQuerying = false
  private agyPollTimer: NodeJS.Timeout | null = null
  private agyBusyOp = false
  private agyLoginView: AgyLoginView = { state: 'idle', email: null, message: null }
  private agyLoginCtx: {
    backup: AgyCred | null
    lock: FileLock
    startedMs: number
    sawAgy: boolean
    noAgyCount: number
    detected: { email: string } | null
  } | null = null
  private agyLoginTimer: NodeJS.Timeout | null = null
  private agyLoginBusy = false

  // ---- Codex ----
  private codexFetchImpl: FetchLike | undefined
  private findCodexFn: () => Promise<string | null>
  private codexVersionFn: () => Promise<string | null>
  private launchCodexLoginFn: (home: string) => { pid: number } | null
  private launchCodexResumeFn: (args: string[]) => void
  private codexPath: string | null = null
  private codexVer: string | null = null
  private codexDetectedAt: number | null = null
  private codexQuerying = false
  private codexSwitching = false
  private codexTicking = false
  private codexPollTimer: NodeJS.Timeout | null = null
  private codexLoginTimer: NodeJS.Timeout | null = null
  private codexLoginView: CodexLoginView = { state: 'idle' }
  private codexLoginCtx: { pid: number; startedMs: number } | null = null
  private codexLoginBusy = false
  private codexLastSwitchAt: number | null = null
  private codexNotifiedKey: string | null = null
  private codexExhaustKey: string | null = null
  private codexUnsavedLogged = false
  private codexRetryAt = 0
  // ---- Copilot ----
  private copilotFetchImpl: FetchLike | undefined
  private findCopilotFn: () => Promise<string | null>
  private copilotVersionFn: () => Promise<string | null>
  private launchCopilotLoginFn: (home: string) => { pid: number } | null
  private launchCopilotResumeFn: (exe: string, args: string[]) => void
  private copilotCred: CopilotCredOps
  private copilotTokenRetryMs: number
  private copilotPath: string | null = null
  private copilotVer: string | null = null
  private copilotDetectedAt: number | null = null
  private copilotQuerying = false
  private copilotSwitching = false
  private copilotTicking = false
  private copilotPollTimer: NodeJS.Timeout | null = null
  private copilotLoginTimer: NodeJS.Timeout | null = null
  private copilotLoginView: CopilotLoginView = { state: 'idle' }
  private copilotLoginCtx: { pid: number; startedMs: number } | null = null
  private copilotLoginBusy = false
  private copilotLoginStarting = false
  private copilotLastSwitchAt: number | null = null
  private copilotNotifiedKey: string | null = null
  private copilotExhaustKey: string | null = null
  private copilotRetryAt = 0
  /** 最近一次程序表（doScan 與 codexTick 共用，避免每個 tick 另外掃描） */
  private lastProcs: { at: number; procs: sessions.ProcInfo[] } | null = null

  private events: EventItem[] = []
  private watermark: string | null = null
  private switching = false
  private pendingLogged = false
  private warnedExhaust = false
  /** 本次切換後是否已記錄過「statusline 為舊帳號資料」 */
  private foreignLogged = false
  /** unix 秒：此時間前不再嘗試自動切換（上次找不到目標） */
  private noTargetUntil = 0
  /** 繼續提示因目前帳號仍被擋而順延時只記一次 log */
  private resumeDeferLogged = false
  private warnedMismatch = false
  private lastCleanup = 0
  private lastPollAt: number | null = null
  private ticking = false
  private readSessionsFn: () => sessions.ClaudeSessionRec[]
  private turns = new Map<string, sessions.TurnRec>()
  private sessEv = new Map<string, SessionEvents>()
  /** session → 上次送出整理的時間（unix 秒）；同步存在 compact/<session>.json */
  private lastCompact = new Map<string, number>()
  private compactInFlight = false
  private pendingClear = new Map<string, PendingClear>()
  private pendingHandoff = new Map<string, PendingHandoff>()
  private clis: CliView[] = []
  private clisScannedAt: number | null = null
  private scanP: Promise<sessions.DetectedCli[]> | null = null
  private lastScan: sessions.DetectedCli[] = []
  /** 不重啟模式切換後 30 秒內的接續狀態；done 為本次切換已送過提示的 session */
  private liveContinue: { until: number; done: Set<string> } | null = null
  /** 全部用完後安排的「繼續」時間（unix 秒，= 最早可用時間 + 60）；null 表示沒有安排 */
  private resumeAt: number | null = null
  private scanTimer: NodeJS.Timeout | null = null
  private disposed = false

  private tickTimer: NodeJS.Timeout | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private pushTimer: NodeJS.Timeout | null = null
  private lastPushed = ''

  private nodeCache: { path: string | null; at: number } | null = null

  private loginSession: LoginSessionLike | null = null
  private loginView: LoginView = idleLogin()
  private loginStartedMs = 0
  private loginTimer: NodeJS.Timeout | null = null
  private loginResult: {
    creds: Record<string, unknown>
    account: Record<string, unknown>
  } | null = null

  private applyLoginItemFn: ((enabled: boolean) => void) | undefined

  // ---- 自動更新 ----
  private updateFetch: typeof fetch | null
  private appVersion: string
  private portableExe: string | null
  private spawnDetachedFn: ((file: string, args: string[]) => Promise<boolean> | boolean | void) | null
  private quitAppFn: (() => void) | null
  private openExternalFn: ((url: string) => void) | null
  private updateTimer: NodeJS.Timeout | null = null
  private updateLatest: UpdateRelease | null = null
  private updateAvailable = false
  private updateChecking = false
  private updateCheckedAt: number | null = null
  private updateError: string | null = null
  private updateDl: UpdateView['download'] = { state: 'idle', received: 0, total: 0, error: null }
  private updateFile: string | null = null
  private updateRestoreTried = false
  private updateLastProgressMs = 0

  constructor(deps: ControllerDeps = {}) {
    this.now = deps.now ?? Date.now
    this.cfg = config.load()
    setLanguage(resolveLanguage(this.cfg.language))
    this.monitor = new Monitor(thresholdsFromConfig(this.cfg))
    this.monitor.waitTurnEnd = this.cfg.switch_mode === 'restart'
    this.poller =
      deps.poller ??
      new UsagePoller({
        fetchImpl: deps.fetchImpl,
        now: this.now,
        isPaused: () => this.switching,
        log: (level, text) => this.log(level, text)
      })
    this.launcher = deps.launcher ?? launcherMod
    this.notify = deps.notify ?? (() => undefined)
    this.findNodeFn = deps.findNode ?? nodebin.findNode
    this.appDirMigration = deps.appDirMigration
    this.scriptsDir = deps.scriptsDir
    this.pushFn = deps.push ?? (() => undefined)
    this.createLogin = deps.createLogin ?? ((o) => new login.LoginSession(o))
    this.copyText = deps.copyText
    this.alive = deps.pidAlive ?? pidAlive
    this.pollDisabled = deps.disablePoll ?? envVar('DISABLE_POLL') === '1'
    this.cli = deps.cli ?? defaultCliOps()
    this.readSessionsFn = deps.readClaudeSessions ?? sessions.readClaudeSessions
    this.injectDelayMs = deps.injectDelayMs ?? 800
    this.scanEnabled = !this.pollDisabled || !!envVar('FAKE_CLIS')
    this.waitIntervalMs = deps.waitIntervalMs ?? 500
    this.waitMaxMs = deps.waitMaxMs ?? 10_000
    this.agyOps =
      deps.agyCred ??
      (envVar('FAKE_AGYCRED')
        ? fileCredOps(envVar('FAKE_AGYCRED') as string)
        : this.pollDisabled
          ? inertCredOps
          : defaultCredOps())
    this.agyVersionFn = deps.agyVersion ?? defaultAgyVersion
    this.agyFetchImpl = deps.agyFetch ?? deps.fetchImpl
    this.launchAgyLoginFn = deps.launchAgyLogin ?? defaultLaunchAgyLogin
    this.findAgyFn = deps.findAgy ?? (() => whichFirst(['agy.exe']))
    this.readBundledSkillFn =
      deps.readBundledSkill ??
      (() => {
        try {
          const p = path.join(
            nodebin.scriptsSourceDir(this.scriptsDir),
            'skills',
            'model-routing',
            'SKILL.md'
          )
          return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null
        } catch {
          return null
        }
      })
    this.codexFetchImpl = deps.codexFetch ?? deps.fetchImpl
    const noCodex = this.pollDisabled || envVar('FAKE_CODEX') === '1' || envVar('TEST') === '1'
    this.findCodexFn = deps.findCodex ?? (noCodex ? async () => null : defaultFindCodex)
    this.codexVersionFn = deps.codexVersion ?? (() => defaultCodexVersion(this.codexPath))
    this.launchCodexLoginFn =
      deps.launchCodexLogin ?? ((home) => defaultLaunchCodexLogin(this.codexPath, home))
    this.launchCodexResumeFn = deps.launchCodexResume ?? defaultLaunchCodexResume
    this.copilotFetchImpl = deps.copilotFetch ?? deps.fetchImpl
    const noCopilot = this.pollDisabled || envVar('FAKE_COPILOT') === '1' || envVar('TEST') === '1'
    this.findCopilotFn = deps.findCopilot ?? (noCopilot ? async () => null : defaultFindCopilot)
    this.copilotVersionFn = deps.copilotVersion ?? (() => defaultCopilotVersion(this.copilotPath))
    const launchCopilotLogin = deps.launchCopilotLogin ?? defaultLaunchCopilotLogin
    this.launchCopilotLoginFn = (home) => launchCopilotLogin(this.copilotPath, home)
    this.launchCopilotResumeFn = deps.launchCopilotResume ?? defaultLaunchCopilotResume
    this.copilotCred = deps.copilotCred ?? (noCopilot ? inertCopilotCred : defaultCopilotCredOps())
    this.copilotTokenRetryMs = deps.copilotTokenRetryMs ?? 1000
    this.applyLoginItemFn = deps.applyLoginItem
    this.updateFetch = deps.updateFetch ?? null
    this.appVersion = deps.appVersion ?? '0.0.0'
    this.portableExe = deps.portableExe || null
    this.spawnDetachedFn = deps.spawnDetached ?? null
    this.quitAppFn = deps.quitApp ?? null
    this.openExternalFn = deps.openExternal ?? null
    this.watermark = usage.readNewEvents(null).last
    this.ingestTurns(usage.allEvents())
  }

  private nowSec(): number {
    return this.now() / 1000
  }

  // ---------- 事件與推送 ----------
  log(level: EventItem['level'], text: string): void {
    this.events.push({ ts: Math.floor(this.nowSec()), text, level })
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS)
    this.requestPush()
  }

  /** 節流 200 ms；內容沒變就不推送。 */
  requestPush(): void {
    if (this.disposed || this.pushTimer) return
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      this.flushPush()
    }, PUSH_THROTTLE_MS)
  }

  /** 立即推送（內容有變才送）。 */
  flushPush(): void {
    if (this.disposed) return
    try {
      const state = this.buildState()
      const json = JSON.stringify(state)
      if (json === this.lastPushed) return
      this.lastPushed = json
      this.pushFn(state)
    } catch (e) {
      // 推送失敗不影響主流程
      console.error('推送狀態失敗：' + errMsg(e))
    }
  }

  // ---------- 啟動與結束 ----------
  start(): void {
    try {
      login.cleanupStale()
    } catch {
      /* 忽略 */
    }
    this.watermark = usage.readNewEvents(null).last
    // 記下實際語言給外部腳本（statusline、runner）用：它們的系統語言來源（Intl）可能與 Electron 不同
    if (this.cfg.language_resolved !== getLanguage()) {
      try {
        this.cfg = { ...this.cfg, language_resolved: getLanguage() }
        config.save(this.cfg)
      } catch {
        /* 寫不進去時腳本退回自行判斷 */
      }
    }
    try {
      this.ensureScripts()
    } catch (e) {
      this.log('warn', t('log.scriptsInstallFailed', { error: errMsg(e) }))
    }
    this.logAppDirMigration()
    this.fixLegacySettingsPaths()
    try {
      this.applyLoginItemFn?.(!!this.cfg.launch_at_login)
    } catch (e) {
      this.log('warn', t('log.loginItemApplyFailed', { error: errMsg(e) }))
    }
    this.log('info', t('log.started', { count: accounts.listSlots().length }))
    this.refreshRoutingSetupCache()
    this.cleanupUpdates(null)
    this.scheduleUpdateCheck(UPDATE_FIRST_MS)
    this.scheduleTick(0)
    if (!this.pollDisabled) this.schedulePoll(1000)
    if (this.scanEnabled) this.scheduleScan(1000)
    this.clearCodexLoginDir()
    void this.ensureCodexDetected().then(() => {
      if (!this.pollDisabled) this.scheduleCodexPoll(2000)
    })
    this.clearCopilotLoginDir()
    void this.ensureCopilotDetected().then(() => {
      if (!this.pollDisabled) this.scheduleCopilotPoll(2000)
    })
    void this.restoreAgyLoginBackup().then(() => {
      if (!this.pollDisabled) this.scheduleAgyPoll(3000)
      else void this.refreshAgyCurrent()
    })
  }

  /** 資料夾搬移結果寫入事件。 */
  private logAppDirMigration(): void {
    const m = this.appDirMigration
    if (!m) return
    if (m.status === 'migrated') {
      this.log('info', t(m.junction ? 'log.appDirMigrated' : 'log.appDirMigratedNoJunction'))
    } else if (m.status === 'failed') {
      this.log('warn', t('log.appDirMigrateFailed', { reason: m.reason ?? '' }))
    }
  }

  /** 已在新資料夾、但 settings.json 仍指向舊 bin 路徑時，重寫路徑。失敗只記事件。 */
  private fixLegacySettingsPaths(): void {
    try {
      if (paths.appDir() !== paths.defaultAppDir()) return
      if (!integration.usesLegacyBinDir()) return
      const node = this.findNodeFn()
      if (!node) return
      integration.install({ nodePath: node, binDir: paths.binDir() })
      this.log('info', t('log.settingsPathsFixed'))
    } catch (e) {
      this.log('warn', t('log.settingsPathsFixFailed', { error: errMsg(e) }))
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const t of [
      this.tickTimer,
      this.pollTimer,
      this.pushTimer,
      this.loginTimer,
      this.scanTimer,
      this.agyPollTimer,
      this.agyLoginTimer,
      this.codexPollTimer,
      this.codexLoginTimer,
      this.copilotPollTimer,
      this.copilotLoginTimer,
      this.updateTimer
    ]) {
      if (t) clearTimeout(t)
    }
    this.tickTimer = this.pollTimer = this.pushTimer = this.loginTimer = this.scanTimer = null
    this.agyPollTimer = this.agyLoginTimer = this.updateTimer = null
    this.codexPollTimer = this.codexLoginTimer = null
    this.copilotPollTimer = this.copilotLoginTimer = null
    // 關閉程式時釋放登入流程持有的鎖（backup 檔保留，下次啟動會還原）
    this.agyLoginCtx?.lock.release()
    this.agyLoginCtx = null
    const s = this.loginSession
    this.loginSession = null
    this.loginResult = null
    if (s) {
      try {
        await s.cancel()
      } catch {
        /* 忽略 */
      }
    }
  }

  private scheduleTick(delay: number): void {
    if (this.disposed) return
    this.tickTimer = setTimeout(() => {
      void this.tick().finally(() => this.scheduleTick(TICK_MS))
    }, delay)
  }

  private schedulePoll(delay: number): void {
    if (this.disposed) return
    this.pollTimer = setTimeout(() => {
      void this.pollNow().finally(() =>
        this.schedulePoll(Math.max(30, Number(this.cfg.usage_poll_seconds) || 120) * 1000)
      )
    }, delay)
  }

  // ---------- 外部 CLI 掃描 ----------
  /** 增量更新 turn 狀態：每個 session 取 ts 最新的 prompt／stop／stopfailure。 */
  private ingestTurns(evs: ReadonlyArray<{ [k: string]: unknown }>): void {
    for (const e of evs) {
      const kind = e.kind
      const sid = e.session_id
      const ts = Number(e.ts)
      if (typeof sid !== 'string' || !sid || !Number.isFinite(ts)) continue
      if (kind !== 'prompt' && kind !== 'stop' && kind !== 'stopfailure') continue
      const old = this.turns.get(sid)
      if (!old || ts >= old.ts) {
        this.turns.set(sid, { kind, ts, error: typeof e.error === 'string' ? e.error : null })
      }
      let se = this.sessEv.get(sid)
      if (!se) {
        se = {
          lastPromptTs: 0,
          lastStopTs: 0,
          lastStopFailureTs: 0,
          lastEventTs: 0,
          lastKind: null
        }
        this.sessEv.set(sid, se)
      }
      if (kind === 'prompt') se.lastPromptTs = Math.max(se.lastPromptTs, ts)
      else if (kind === 'stop') se.lastStopTs = Math.max(se.lastStopTs, ts)
      else se.lastStopFailureTs = Math.max(se.lastStopFailureTs, ts)
      if (ts >= se.lastEventTs) {
        se.lastEventTs = ts
        se.lastKind = kind
      }
    }
  }

  // ---------- 自動整理上下文 ----------
  private compactFile(sid: string): string {
    return path.join(paths.compactDir(), `${sid}.json`)
  }

  private getLastCompact(sid: string): number {
    const m = this.lastCompact.get(sid)
    if (m !== undefined) return m
    const rec = storage.readJson(this.compactFile(sid), null)
    const v = isObj(rec) ? Number(rec.last_compact_ts) : 0
    const ts = Number.isFinite(v) && v > 0 ? v : 0
    this.lastCompact.set(sid, ts)
    return ts
  }

  private setLastCompact(sid: string, ts: number): void {
    this.lastCompact.set(sid, ts)
    try {
      storage.writeJsonAtomic(this.compactFile(sid), { session_id: sid, last_compact_ts: ts })
    } catch {
      /* 寫檔失敗仍以記憶體為準 */
    }
  }

  /** 每個 session 最新的 statusline 紀錄（依 ts）。 */
  private latestUsageBySession(): Map<string, usage.UsageFileRecord> {
    const best = new Map<string, usage.UsageFileRecord>()
    for (const r of usage.allUsage()) {
      const sid = r.session_id
      if (typeof sid !== 'string' || typeof r.ts !== 'number') continue
      const old = best.get(sid)
      if (!old || r.ts > old.ts) best.set(sid, r)
    }
    return best
  }

  /**
   * 自動整理：同一次最多處理 1 個 session（多個候選取 lastStopTs 最舊者）。
   * 條件見規格 D 與 R-3；log 只寫資料夾、PID 與上下文百分比。
   */
  private async maybeCompact(nowSec: number): Promise<void> {
    const ac = this.cfg.auto_compact
    if (!ac.enabled || this.compactInFlight || this.disposed) return
    const lc = this.liveContinue
    const usages = this.latestUsageBySession()
    let fresh: sessions.ClaudeSessionRec[] | null = null
    let best: { cli: sessions.DetectedCli; stopTs: number; pct: string } | null = null
    for (const cli of this.lastScan) {
      const sid = cli.sessionId
      if (!sid || !cli.interactive || !SAFE_SESSION_RE.test(sid)) continue
      if (!folderMatches(cli.cwd, ac.folders)) continue
      if (lc && !lc.done.has(sid)) continue
      if (this.pendingHandoff.has(sid)) continue
      const ev = this.sessEv.get(sid)
      if (!ev || ev.lastKind !== 'stop') continue
      if (!(nowSec - ev.lastStopTs >= ac.wait_seconds) || ev.lastEventTs !== ev.lastStopTs) continue
      const last = this.getLastCompact(sid)
      if (!(ev.lastPromptTs > last + COMPACT_IGNORE_S)) continue
      const u = usages.get(sid)
      if (!u || !(u.ts > last) || !isObj(u.context)) continue
      const ctx = u.context
      const used = Number(ctx.used_percentage)
      const tokens = Number(ctx.total_input_tokens)
      const value = ac.threshold_type === 'percent' ? used : tokens
      if (ctx[ac.threshold_type === 'percent' ? 'used_percentage' : 'total_input_tokens'] == null)
        continue
      if (!Number.isFinite(value) || value < ac.threshold) continue
      if (!this.alive(cli.claudePid)) continue
      // 判斷當下重讀 sessions 檔（不用 15 秒前的掃描結果）
      if (fresh === null) {
        try {
          fresh = this.readSessionsFn()
        } catch {
          fresh = []
        }
      }
      const rec = fresh.find((s) => s.pid === cli.claudePid && s.sessionId === sid)
      if (!rec || rec.status !== 'idle') continue
      if (!best || ev.lastStopTs < best.stopTs) {
        const size = Number(ctx.context_window_size)
        const pct =
          Number.isFinite(used) && ctx.used_percentage != null
            ? `${Math.round(used)}%`
            : Number.isFinite(tokens) && size > 0
              ? `${Math.round((tokens / size) * 100)}%`
              : `${Math.round(tokens)} tokens`
        best = { cli, stopTs: ev.lastStopTs, pct }
      }
    }
    if (!best) return
    const { cli, pct } = best
    const sid = cli.sessionId as string
    const cmd = ac.action === 'compact' ? '/compact' : '/clear'
    const where = t('common.where', { cwd: cli.cwd ?? t('common.unknownFolder'), pid: cli.claudePid })
    this.compactInFlight = true
    try {
      // 先設定並寫檔再送出，避免失敗或重啟後每個 tick 重試
      this.setLastCompact(sid, nowSec)
      if (cmd === '/clear' && ac.save_before_clear) {
        // 先請 AI 存工作紀錄；回合結束後由 processPendingHandoff 送 /clear
        const file = handoffFileName(this.now())
        if (await this.cli.injectSubmit(cli.claudePid, t('compact.handoffPrompt', { file }))) {
          this.pendingHandoff.set(sid, {
            pid: cli.claudePid,
            sid,
            file,
            where,
            stage: 'saving',
            cwd: cli.cwd ?? null,
            sentAt: nowSec,
            clearedAt: 0
          })
          this.log('info', t('log.handoffRequested', { where, file }))
        } else {
          this.log('warn', t('log.cmdFailed', { cmd, where }))
        }
        return
      }
      if (await this.cli.injectSubmit(cli.claudePid, cmd)) {
        this.log('info', t('log.cmdRan', { where, cmd, pct }))
        if (cmd === '/compact' && ac.clear_screen_after) {
          const u = usages.get(sid)
          const usedPct =
            isObj(u?.context) && Number.isFinite(Number(u.context.used_percentage))
              ? Number(u.context.used_percentage)
              : null
          this.pendingClear.set(sid, {
            pid: cli.claudePid,
            sid,
            sentAt: nowSec,
            sawBusy: false,
            ctxAtSend: usedPct,
            cwd: cli.cwd
          })
        }
      } else {
        this.log('warn', t('log.cmdFailed', { cmd, where }))
      }
    } catch {
      this.log('warn', t('log.cmdFailed', { cmd, where })) // 錯誤內容可能含命令列，不記錄
    } finally {
      this.compactInFlight = false
    }
  }

  /**
   * 清除模式先存紀錄：saving 階段等存檔回合結束（sentAt 之後的 stop 且 sessions 檔 idle）才送 /clear；
   * 期間有新輸入、回合失敗、逾時或程序結束就放棄，不清除。resume 階段在 /clear 後送接續提示。
   */
  private async processPendingHandoff(nowSec: number): Promise<void> {
    if (this.pendingHandoff.size === 0 || this.disposed) return
    let sessionsList: sessions.ClaudeSessionRec[] | null = null
    const getSessions = (): sessions.ClaudeSessionRec[] => {
      if (sessionsList === null) {
        try {
          sessionsList = this.readSessionsFn()
        } catch {
          sessionsList = []
        }
      }
      return sessionsList
    }
    const lc = this.liveContinue
    const abort = (
      key: string,
      item: PendingHandoff,
      reason:
        | 'log.handoffReasonPrompt'
        | 'log.handoffReasonFailure'
        | 'log.handoffReasonTimeout'
        | 'log.handoffReasonGone'
        | 'log.handoffReasonSettings'
        | 'log.handoffReasonNoFile'
        | 'log.handoffReasonSession'
    ): void => {
      this.pendingHandoff.delete(key)
      this.log('warn', t('log.handoffAborted', { where: item.where, reason: t(reason) }))
    }

    for (const [key, item] of Array.from(this.pendingHandoff.entries())) {
      if (this.compactInFlight) return
      if (!this.alive(item.pid)) {
        if (item.stage === 'saving') abort(key, item, 'log.handoffReasonGone')
        else this.pendingHandoff.delete(key)
        continue
      }

      if (item.stage === 'saving') {
        const ac = this.cfg.auto_compact
        if (!ac.enabled || ac.action !== 'clear' || !ac.save_before_clear) {
          abort(key, item, 'log.handoffReasonSettings')
          continue
        }
        const ev = this.sessEv.get(item.sid)
        if (ev && ev.lastPromptTs > item.sentAt + COMPACT_IGNORE_S) {
          abort(key, item, 'log.handoffReasonPrompt')
          continue
        }
        if (ev && ev.lastStopFailureTs > item.sentAt) {
          abort(key, item, 'log.handoffReasonFailure')
          continue
        }
        if (nowSec - item.sentAt > HANDOFF_TIMEOUT_S) {
          abort(key, item, 'log.handoffReasonTimeout')
          continue
        }
        if (!ev || ev.lastKind !== 'stop' || !(ev.lastStopTs > item.sentAt)) continue
        const byPid = getSessions().find((s) => s.pid === item.pid)
        if (!byPid) {
          abort(key, item, 'log.handoffReasonGone')
          continue
        }
        if (byPid.sessionId !== item.sid) {
          abort(key, item, 'log.handoffReasonSession')
          continue
        }
        const rec = byPid
        if (rec.status !== 'idle') continue
        if (lc && !lc.done.has(item.sid)) continue
        // 確認紀錄檔真的寫出來了才清除；AI 沒寫（權限被拒、回覆做不到）就不清除
        const cwd = rec.cwd || item.cwd
        let exists = false
        try {
          exists = !!cwd && fs.statSync(path.resolve(cwd, item.file)).isFile()
        } catch {
          exists = false
        }
        if (!exists) {
          abort(key, item, 'log.handoffReasonNoFile')
          continue
        }
        this.compactInFlight = true
        try {
          if (await this.cli.injectSubmit(item.pid, '/clear')) {
            this.log('info', t('log.handoffCleared', { where: item.where, file: item.file }))
            if (this.cfg.auto_compact.resume_after_clear) {
              item.stage = 'resume'
              item.clearedAt = nowSec
            } else {
              this.pendingHandoff.delete(key)
            }
          } else {
            this.pendingHandoff.delete(key)
            this.log('warn', t('log.cmdFailed', { cmd: '/clear', where: item.where }))
          }
        } catch {
          this.pendingHandoff.delete(key)
          this.log('warn', t('log.cmdFailed', { cmd: '/clear', where: item.where }))
        } finally {
          this.compactInFlight = false
        }
        continue
      }

      // resume：/clear 後 session id 會變，以 pid 比對且須已換成新的 session id
      if (nowSec - item.clearedAt > RESUME_TIMEOUT_S) {
        this.pendingHandoff.delete(key)
        this.log('warn', t('log.resumeSkipped', { where: item.where }))
        continue
      }
      if (nowSec - item.clearedAt < RESUME_DELAY_S) continue
      const rec = getSessions().find((s) => s.pid === item.pid)
      if (!rec || rec.sessionId === item.sid || rec.status !== 'idle') continue
      // 使用者已在新 session 自己輸入 → 不再送接續提示
      const nev = this.sessEv.get(rec.sessionId)
      if (nev && nev.lastPromptTs > item.clearedAt) {
        this.pendingHandoff.delete(key)
        continue
      }
      if (lc) continue
      this.compactInFlight = true
      try {
        const prompt = t('compact.resumePrompt', { file: item.file })
        if (await this.cli.injectSubmit(item.pid, prompt)) {
          this.log('info', t('log.resumeSent', { where: item.where, file: item.file }))
          // 接續提示會產生新 session 的 prompt 事件；記錄整理時間，避免立刻又被判定要整理
          if (SAFE_SESSION_RE.test(rec.sessionId)) this.setLastCompact(rec.sessionId, nowSec)
        } else {
          this.log('warn', t('log.resumeSkipped', { where: item.where }))
        }
      } catch {
        // 不記錄錯誤內容（可能含命令列）
        this.log('warn', t('log.resumeSkipped', { where: item.where }))
      } finally {
        this.compactInFlight = false
        this.pendingHandoff.delete(key)
      }
    }
  }

  /**
   * 整理後清除畫面（AC-14'、R-7）：
   * 每個 tick 重讀 sessions 檔；雙重比對 pid 與 sid；看到非 idle 記 sawBusy；
   * idle 且（sawBusy 或 context 百分比下降）時送 Ctrl+L，與其他注入串行且不在 liveContinue 中。
   */
  private async processPendingClear(nowSec: number): Promise<void> {
    if (this.pendingClear.size === 0 || this.disposed) return
    let sessionsList: sessions.ClaudeSessionRec[] | null = null
    const getSessions = (): sessions.ClaudeSessionRec[] => {
      if (sessionsList === null) {
        try {
          sessionsList = this.readSessionsFn()
        } catch {
          sessionsList = []
        }
      }
      return sessionsList
    }

    const usages = this.latestUsageBySession()
    const lc = this.liveContinue

    for (const [sid, item] of Array.from(this.pendingClear.entries())) {
      // 該 session 有 ts > sentAt + COMPACT_IGNORE_S 的 prompt 事件 → 移除不送（/compact 本身產生的 prompt 視為整理自身造成）
      const ev = this.sessEv.get(sid)
      if (ev && ev.lastPromptTs > item.sentAt + COMPACT_IGNORE_S) {
        this.pendingClear.delete(sid)
        continue
      }

      // 超過 600 秒 → 移除不送
      if (nowSec - item.sentAt > 600) {
        this.pendingClear.delete(sid)
        continue
      }

      // 每個 tick 重讀 sessions 檔，以 pid 與 sessionId === sid 雙重比對；程序不存在或對不上 → 移除
      if (!this.alive(item.pid)) {
        this.pendingClear.delete(sid)
        continue
      }
      const rec = getSessions().find((s) => s.pid === item.pid && s.sessionId === sid)
      if (!rec) {
        this.pendingClear.delete(sid)
        continue
      }

      // 看到非 idle → sawBusy = true
      if (rec.status !== 'idle') {
        item.sawBusy = true
      }

      // idle 且（sawBusy 或 statusline 的 context.used_percentage 低於 ctxAtSend）
      if (rec.status === 'idle') {
        let ctxDropped = false
        if (item.ctxAtSend !== null) {
          const u = usages.get(sid)
          if (u && isObj(u.context)) {
            const currentPct = Number(u.context.used_percentage)
            if (Number.isFinite(currentPct) && currentPct < item.ctxAtSend) {
              ctxDropped = true
            }
          }
        }

        if (item.sawBusy || ctxDropped) {
          // 送 Ctrl+L 時與其他注入串行（沿用 compactInFlight），且該 session 不在 live 模式「繼續」的處理中
          if (this.compactInFlight) {
            continue
          }
          if (lc && !lc.done.has(sid)) {
            continue
          }

          this.compactInFlight = true
          try {
            const ok = await (this.cli.injectCtrlKey
              ? this.cli.injectCtrlKey(item.pid, 'L')
              : Promise.resolve(false))
            if (ok) {
              const folder = item.cwd ?? rec.cwd ?? t('common.unknownFolder')
              this.log('info', t('log.screenCleared', { folder }))
            }
          } catch {
            // 忽略錯誤，不把命令列往外洩漏
          } finally {
            this.compactInFlight = false
            this.pendingClear.delete(sid)
          }
        }
      }
    }
  }

  private scheduleScan(delay: number): void {
    if (this.disposed) return
    this.scanTimer = setTimeout(() => {
      const next = (): void => this.scheduleScan(SCAN_MS)
      if (this.switching) return next()
      void this.scanNow().then(next, next)
    }, delay)
  }

  /** 掃描一次（不與上一次重疊）：存結果並更新畫面用的 CliView。失敗回傳空陣列。 */
  private async scanNow(): Promise<sessions.DetectedCli[]> {
    while (this.scanP) {
      try {
        await this.scanP
      } catch {
        /* 忽略 */
      }
    }
    const p = this.doScan()
    this.scanP = p
    try {
      return await p
    } finally {
      this.scanP = null
    }
  }

  /** 切換當下是否會對這個 claude 送出繼續提示（只限 live 模式）。 */
  private promptEligible(c: sessions.DetectedCli, maxAgeS: number = INTERRUPT_MAX_AGE_S): boolean {
    if (this.cfg.switch_mode !== 'live') return false
    if (!String(this.cfg.continue_prompt ?? '')) return false
    if (!c.sessionId || !c.interactive || c.turn !== 'interrupted') return false
    if (!c.hosted && !this.cfg.manage_external) return false
    const t = this.turns.get(c.sessionId)
    if (!t || t.kind !== 'stopfailure') return false
    if (this.nowSec() - t.ts > maxAgeS) return false
    // 不限時間（resume）時只接受明確的 rate_limit，避免對很久以前的其他失敗送提示
    if (!Number.isFinite(maxAgeS) && t.error !== 'rate_limit') return false
    return !t.error || t.error === 'rate_limit'
  }

  /** 由掃描結果組出畫面用的 CliView（設定變動時可直接用上次結果重算）。 */
  private buildClis(found: sessions.DetectedCli[]): CliView[] {
    // 所有 claude 共用同一份憑證，一律顯示目前帳號
    let cur: string | null = null
    try {
      const id = accounts.currentSlotId()
      cur = id ? (accounts.getSlot(id)?.name ?? null) : null
    } catch {
      cur = null
    }
    const curName = cur ?? t('tray.unsaved')
    let usages = new Map<string, usage.UsageFileRecord>()
    try {
      usages = this.latestUsageBySession()
    } catch {
      /* 忽略 */
    }
    return found.map((c) => {
      const ctx = c.sessionId ? usages.get(c.sessionId)?.context : null
      const pct = isObj(ctx) && ctx.used_percentage != null ? Number(ctx.used_percentage) : NaN
      return {
        pid: c.claudePid,
        cwd: c.cwd,
        sessionId: c.sessionId,
        slotName: curName,
        turn: c.turn,
        hosted: c.hosted,
        method:
          this.cfg.switch_mode === 'live'
            ? c.interactive
              ? 'live'
              : 'none'
            : sessions.planResume(c, null).method,
        willPrompt: this.promptEligible(c),
        contextPct: Number.isFinite(pct) ? Math.round(pct) : null
      }
    })
  }

  private async doScan(): Promise<sessions.DetectedCli[]> {
    let found: sessions.DetectedCli[] = []
    try {
      const procs = await this.cli.listProcesses()
      let runs: launcherMod.RunState[] = []
      try {
        runs = this.launcher.activeRuns()
      } catch {
        /* 忽略 */
      }
      this.lastProcs = { at: this.now(), procs }
      found = sessions.detect(procs, usage.allPidmaps(), this.turns, runs, this.readSessionsFn())
      this.lastScan = found
      this.clis = this.buildClis(found)
      this.clisScannedAt = Math.floor(this.nowSec())
    } catch (e) {
      this.log('warn', t('log.cliScanFailed', { error: errMsg(e) }))
    }
    this.requestPush()
    return found
  }

  // ---------- Node 與 scripts ----------
  private node(): string | null {
    const t = this.now()
    if (
      !this.nodeCache ||
      (this.nodeCache.path === null && t - this.nodeCache.at > 5000) ||
      t - this.nodeCache.at > NODE_CACHE_MS
    ) {
      this.nodeCache = { path: this.findNodeFn(), at: t }
    }
    return this.nodeCache.path
  }

  private requireNode(): string {
    const n = this.node()
    if (!n) throw new ControllerError(t('err.nodeMissingInstall'), 'NODE_MISSING')
    return n
  }

  private ensureScripts(): void {
    nodebin.installScripts({ sourceDir: this.scriptsDir })
  }

  // ---------- tick ----------
  async tick(): Promise<void> {
    await this.claudeTick()
    // Codex 與 Claude 的 tick 互不影響：各自 try/catch、各自的重入旗標
    await this.codexTick()
    await this.copilotTick()
  }

  private async claudeTick(): Promise<void> {
    if (this.switching || this.ticking || this.disposed) return
    this.ticking = true
    try {
      await this.tickInner()
    } catch (e) {
      this.log('error', t('log.pollFailed', { error: errMsg(e) }))
    } finally {
      this.ticking = false
    }
  }

  private async tickInner(): Promise<void> {
    const nowSec = this.nowSec()
    const cur0 = accounts.currentSlotId()
    if (cur0) await withSlotLock(cur0, () => this.syncCurrent(cur0))
    const current = accounts.currentSlotId()
    const rec = current ? this.monitorUsage(current) : null
    const r = usage.readNewEvents(this.watermark)
    this.watermark = r.last
    this.ingestTurns(r.events as unknown as ReadonlyArray<{ [k: string]: unknown }>)
    // 已因提前恢復而換帳號時，本輪的 current／用量都是舊帳號的，留給下一個 tick
    if (await this.checkEarlyRecovery(nowSec)) {
      this.requestPush()
      return
    }
    await this.handleResume(nowSec)
    await this.handleLiveFailures(nowSec, r.events as unknown as EventRecord[])
    await this.processPendingHandoff(nowSec)
    await this.maybeCompact(nowSec)
    await this.processPendingClear(nowSec)
    const auto = !!this.cfg.auto_switch
    let action = { kind: 'none', reason: '', exhaustedUntil: 0 } as {
      kind: 'none' | 'pending' | 'switch_now'
      reason: string
      exhaustedUntil: number
    }
    if (auto && current) {
      action = this.monitor.tick(nowSec, current, rec, r.events as unknown as EventRecord[])
    }
    if (action.kind === 'pending') {
      if (!this.pendingLogged) {
        this.pendingLogged = true
        this.log('info', t('monitor.thresholdWaiting'))
      }
    } else {
      this.pendingLogged = false
    }
    if (nowSec - this.lastCleanup > CLEANUP_EVERY_S) {
      this.lastCleanup = nowSec
      usage.cleanup(nowSec)
    }
    this.requestPush()
    if (action.kind === 'switch_now' && nowSec >= this.noTargetUntil) {
      await this.runSwitch({
        target: null,
        reason: action.reason,
        exhaustedUntil: action.exhaustedUntil,
        auto: true,
        restartRuns: true
      })
    }
  }

  /**
   * 額度提前恢復（例如重置卡）：用量 API 顯示已低於門檻的帳號，清除其用完標記。
   * 正在等待重置（resumeAt）時：目前帳號恢復就立刻送繼續；其他帳號恢復則切過去再送繼續。
   */
  private async checkEarlyRecovery(nowSec: number): Promise<boolean> {
    const thr = thresholdsFromConfig(this.cfg)
    const cleared: string[] = []
    for (const s of accounts.listSlots()) {
      if ((s.exhausted_until || 0) <= nowSec) continue
      if (!exhaustedRecovered(s, readUsageApi(s.id), thr)) continue
      await withSlotLock(s.id, () => accounts.clearExhausted(s.id))
      this.log('info', t('log.exhaustRecovered', { name: s.name }))
      cleared.push(s.id)
    }
    if (cleared.length === 0) return false
    this.noTargetUntil = 0
    this.warnedExhaust = false
    this.requestPush()
    if (this.cfg.switch_mode !== 'live') return false
    const cur = accounts.currentSlotId()
    if (cur && cleared.includes(cur)) {
      // 目前帳號恢復：對因額度停下的 session 送繼續（即使沒有排程，例如 App 重啟過）
      this.resumeAt = nowSec
      return false
    }
    // 其他帳號恢復：只有目前帳號仍無法使用時才切換過去
    const curSlot = cur ? accounts.getSlot(cur) : null
    if (curSlot && !slotBlocked(curSlot, readUsageApi(curSlot.id), nowSec, thr, API_BLOCK_WINDOW_S)) {
      return false
    }
    const other = cleared[0]
    if (this.switching) return false
    const prev = this.resumeAt
    const r = await this.runSwitch({
      target: other,
      reason: t('log.exhaustRecovered', { name: this.slotName(other) }),
      exhaustedUntil: 0,
      auto: false,
      restartRuns: false,
      resumeStopped: true
    })
    if (!r.ok) this.resumeAt = prev
    return r.ok
  }

  /** 全部用完後安排的時間到了：開啟接續視窗，對因額度停下的 session 送「繼續」（與一般切換後相同路徑）。 */
  private async handleResume(nowSec: number): Promise<void> {
    if (this.resumeAt === null || nowSec < this.resumeAt) return
    this.resumeAt = null
    if (this.cfg.switch_mode !== 'live') return
    // 目前帳號仍被擋（例如重置時間變動）就順延，不送提示
    try {
      const cur = accounts.currentSlotId()
      const slot = cur ? accounts.getSlot(cur) : null
      if (slot) {
        const thr = thresholdsFromConfig(this.cfg)
        const rec = readUsageApi(slot.id)
        if (slotBlocked(slot, rec, nowSec, thr, API_BLOCK_WINDOW_S)) {
          const at = slotAvailableAt(slot, rec, nowSec, thr, API_BLOCK_WINDOW_S)
          this.resumeAt = Math.max(at, nowSec) + 60
          if (!this.resumeDeferLogged) {
            this.resumeDeferLogged = true
            this.log('info', t('log.resumeDeferred', { time: fmtTs(at) }))
          }
          return
        }
      }
    } catch {
      /* 讀不到就照常繼續 */
    }
    this.resumeDeferLogged = false
    this.monitor.ignoreFailuresUntil = nowSec + LIVE_WINDOW_S
    this.liveContinue = { until: nowSec + LIVE_WINDOW_S, done: new Set() }
    this.log('info', t('log.resumeAfterReset'))
    const scan = this.scanEnabled ? await this.scanNow() : []
    for (const c of scan) {
      // 停下的時間可能長達數小時，不套用一般的 15 分鐘上限
      if (this.promptEligible(c, Infinity)) await this.continueSession(c)
    }
  }

  /** 同步目前帳號的憑證回 slot；憑證檔屬於別的帳號時不寫回，並只記一次 warn。須在 slot 鎖內呼叫。 */
  private syncCurrent(slotId: string): void {
    const wrote = accounts.syncCurrentBack()
    let mismatch = false
    if (!wrote) {
      const creds = storage.readJson(paths.credFile(), null)
      mismatch =
        isObj(creds) && 'claudeAiOauth' in creds && accounts.credsBelongToOther(creds, slotId)
    }
    if (mismatch && !this.warnedMismatch) {
      this.log('warn', t('log.credMismatch'))
    }
    this.warnedMismatch = mismatch
  }

  /**
   * 不重啟模式：切換後視窗內的 stopfailure 視為舊帳號造成，對該 session 送提示（每次切換只送一次）。
   * 是否在視窗內以事件的 ts 與 until 比較（與 monitor 的 ignoreFailuresUntil 一致）。
   */
  private async handleLiveFailures(nowSec: number, events: EventRecord[]): Promise<void> {
    const lc = this.liveContinue
    if (!lc) return
    if (this.cfg.switch_mode !== 'live') {
      this.liveContinue = null
      return
    }
    for (const e of events) {
      if (e.kind !== 'stopfailure' || typeof e.session_id !== 'string' || !e.session_id) continue
      if (!(Number(e.ts) < lc.until)) continue
      const sid = e.session_id
      if (lc.done.has(sid)) continue
      let cli = this.lastScan.find((c) => c.sessionId === sid)
      if (!cli && this.scanEnabled) {
        cli = (await this.scanNow()).find((c) => c.sessionId === sid)
      }
      if (cli) await this.continueSession(cli)
    }
    // 牆鐘過了視窗，且本批事件都處理完才清除
    if (nowSec > lc.until && this.liveContinue === lc) this.liveContinue = null
  }

  /** 對一個 claude 送出接續提示（同一次切換同一 session 只送一次）。log 只寫資料夾與 PID。 */
  private async continueSession(cli: sessions.DetectedCli): Promise<void> {
    const prompt = String(this.cfg.continue_prompt ?? '')
    if (!prompt || !cli.sessionId || !cli.interactive) return
    if (!cli.hosted && !this.cfg.manage_external) return
    const lc = this.liveContinue
    if (!lc || lc.done.has(cli.sessionId)) return
    // 與整理／清畫面的注入串行：等它結束（最多 20 秒），不可直接略過，否則該 session 不會再收到「繼續」
    for (let waited = 0; this.compactInFlight && waited < 20000; waited += 250) {
      await new Promise((r) => setTimeout(r, 250))
    }
    if (this.compactInFlight || lc.done.has(cli.sessionId)) return
    lc.done.add(cli.sessionId)
    const where = t('common.where', { cwd: cli.cwd ?? t('common.unknownFolder'), pid: cli.claudePid })
    this.compactInFlight = true
    try {
      if (await this.cli.injectSubmit(cli.claudePid, prompt)) {
        this.log('info', t('log.continueSent', { where }))
      } else {
        this.log('warn', t('log.continueFailed', { where }))
      }
    } catch {
      this.log('warn', t('log.continueFailed', { where })) // 錯誤內容可能含命令列，不記錄
    } finally {
      this.compactInFlight = false
    }
  }

  /** 使用中帳號的用量（statusline 與 usage_api 取 ts 較新者；皆需 ts >= since）。 */
  private monitorUsage(slotId: string): UsageRecord | null {
    const best = this.pickUsage(slotId, true, this.monitor.since)
    if (!best) return null
    return {
      slot_id: slotId,
      ts: best.ts,
      five_hour: best.five_hour,
      seven_day: best.seven_day
    }
  }

  private pickUsage(
    slotId: string,
    active: boolean,
    since: number
  ): {
    ts: number
    five_hour: UsageWindow
    seven_day: UsageWindow
    source: 'api' | 'statusline'
    api: UsageApiRecord | null
  } | null {
    const api = readUsageApi(slotId)
    const apiOk = api && typeof api.ts === 'number' && api.ts >= since
    let sl = active ? usage.latestUsage(slotId, since) : null
    if (sl && api && usage.isForeignStatusline(sl, api, this.nowSec())) {
      sl = null
      if (!this.foreignLogged) {
        this.foreignLogged = true
        this.log('info', t('log.statuslineStale'))
      }
    }
    let best: {
      ts: number
      five_hour: UsageWindow
      seven_day: UsageWindow
      source: 'api' | 'statusline'
    } | null = null
    if (apiOk && api) {
      best = {
        ts: api.ts,
        five_hour: toWindow(api.five_hour),
        seven_day: toWindow(api.seven_day),
        source: 'api'
      }
    }
    if (sl && (best === null || sl.ts > best.ts)) {
      best = {
        ts: sl.ts,
        five_hour: toWindow(sl.five_hour),
        seven_day: toWindow(sl.seven_day),
        source: 'statusline'
      }
    }
    return best ? { ...best, api: api ?? null } : null
  }

  // ---------- 用量輪詢 ----------
  /** 執行一次輪詢；回傳是否有跑完（false：執行中、切換中暫停）。 */
  private async pollNow(): Promise<boolean> {
    if (this.pollDisabled || this.disposed) return false
    const p = this.poller.pollAll()
    this.requestPush() // 此時 poller 已進入執行中
    let ran = false
    try {
      ran = await p
    } catch (e) {
      this.log('error', t('log.usageQueryFailed', { error: errMsg(e) }))
    }
    if (ran) this.lastPollAt = Math.floor(this.nowSec())
    this.requestPush()
    return ran
  }

  /** 清除所有帳號的用完標記，並重設無目標暫停與警示旗標。 */
  async clearExhausted(): Promise<Result> {
    try {
      for (const s of accounts.listSlots()) {
        if ((s.exhausted_until || 0) !== 0) {
          await withSlotLock(s.id, () => accounts.clearExhausted(s.id))
        }
      }
      this.noTargetUntil = 0
      this.warnedExhaust = false
      this.resumeAt = null
      this.log('info', t('log.exhaustedCleared'))
      this.requestPush()
      return ok
    } catch (e) {
      return fail(t('err.clearExhaustedFailed', { error: errMsg(e) }))
    }
  }

  async refreshUsage(): Promise<Result> {
    if (this.pollDisabled) return fail(t('err.pollDisabled'), 'INVALID')
    if (this.poller.running || this.switching)
      return fail(t('err.pollBusy'), 'BUSY')
    const ran = await this.pollNow()
    return ran ? ok : fail(t('err.pollBusy'), 'BUSY')
  }

  // ---------- 切換流程 ----------
  private slotName(id: string | null): string {
    const s = id ? accounts.getSlot(id) : null
    return s?.name || id || t('tray.unsaved')
  }

  private isBlocked(slot: accounts.Slot): boolean {
    const rec = readUsageApi(slot.id)
    const thr = thresholdsFromConfig(this.cfg)
    return slotBlocked(slot, rec, this.nowSec(), thr, API_BLOCK_WINDOW_S)
  }

  private abortRuns(runs: launcherMod.RunState[]): void {
    for (const r of runs) {
      try {
        this.launcher.abortRestart(r)
      } catch (e) {
        this.log('error', t('log.abortRestartFailed', { error: errMsg(e) }))
      }
    }
  }

  /**
   * 全部不可用時改選最早可用的帳號（排除需重新登入與 token 失效者）。
   * 回傳 Result 表示已處理完（已切換或換帳號失敗）；回傳 null 表示維持原本「全部用完」的處理
   * （最早可用的就是目前帳號，或沒有可選）。兩種情況都會安排可用時間後的「繼續」。
   * ensureFresh 不在 withSlotLock 內呼叫。
   */
  private async switchToEarliest(
    slots: accounts.Slot[],
    current: string | null,
    failed: Set<string>,
    nowSec: number
  ): Promise<Result | null> {
    const thr = thresholdsFromConfig(this.cfg)
    let pick: { slot: accounts.Slot; at: number } | null = null
    for (let i = 0; i <= slots.length; i++) {
      pick = switchplan.pickEarliest(
        slots,
        nowSec,
        (s) => slotAvailableAt(s, readUsageApi(s.id), nowSec, thr, API_BLOCK_WINDOW_S),
        (s) => failed.has(s.id) || needsRelogin(s)
      )
      if (!pick || pick.slot.id === current || !this.poller.ensureFresh) break
      if ((await this.poller.ensureFresh(pick.slot.id)) !== 'dead') break
      failed.add(pick.slot.id)
      this.log('warn', t('log.tokenInvalidSkip', { name: this.slotName(pick.slot.id) }))
      pick = null
    }
    if (!pick) return null
    const at = pick.at
    const prevNoTarget = this.noTargetUntil
    const prevResumeAt = this.resumeAt
    // 只暫停 60 秒：可用時間前若出現新的可用帳號，仍可正常切過去
    this.noTargetUntil = Math.max(this.noTargetUntil, nowSec + NO_TARGET_PAUSE_S)
    // 重複收到限流時不把已安排（或已順延）的時間往前改
    this.resumeAt = Math.max(this.resumeAt ?? 0, at + 60)
    if (pick.slot.id === current) return null
    const tid = pick.slot.id
    try {
      await withSlotLock(tid, () =>
        current ? withSlotLock(current, () => accounts.switchTo(tid)) : accounts.switchTo(tid)
      )
    } catch (e) {
      this.noTargetUntil = prevNoTarget
      this.resumeAt = prevResumeAt
      this.log('error', t('log.switchAccountFailed', { error: errMsg(e) }))
      return fail(
        t('log.switchAccountFailed', { error: errMsg(e) }),
        e instanceof accounts.AccountError ? 'INVALID' : 'UNKNOWN'
      )
    }
    this.monitor.reset(this.nowSec())
    this.pendingLogged = false
    this.foreignLogged = false
    const name = this.slotName(tid)
    this.log('warn', t('log.switchedEarliest', { name, time: fmtTs(at) }))
    if (!this.warnedExhaust) {
      this.warnedExhaust = true
      this.notify(
        t('notify.switchedEarliestTitle'),
        t('notify.switchedEarliestBody', { name, time: fmtTs(at) })
      )
    }
    return ok
  }

  private async runSwitch(p: {
    target: string | null
    reason: string
    exhaustedUntil: number
    auto: boolean
    restartRuns: boolean
    /** 切換後對 rate_limit 停下的 session 一律送繼續（不受 15 分鐘限制） */
    resumeStopped?: boolean
  }): Promise<Result> {
    if (this.switching) return fail(t('err.switching'), 'BUSY')
    this.switching = true
    this.requestPush()
    try {
      const nowSec = this.nowSec()
      const current = accounts.currentSlotId()
      let target = p.target
      if (p.auto) {
        if (current && p.exhaustedUntil) {
          const until = p.exhaustedUntil
          await withSlotLock(current, () => accounts.markExhausted(current, until, nowSec))
        }
        const slots = accounts.listSlots()
        // 挑目標；refresh 確定失敗（dead）的帳號加入失敗集合後改挑下一個。
        // ensureFresh 不得在 withSlotLock 內呼叫（refresh 自己會取同一把鎖）。
        const failed = new Set<string>()
        let nxt: accounts.Slot | null | undefined = null
        for (let i = 0; i <= slots.length; i++) {
          nxt = switchplan.pickNext(
            slots,
            current,
            nowSec,
            (s) => failed.has(s.id) || this.isBlocked(s)
          )
          if (!nxt || nxt.id === current || !this.poller.ensureFresh) break
          if ((await this.poller.ensureFresh(nxt.id)) !== 'dead') break
          failed.add(nxt.id)
          this.log('warn', t('log.tokenInvalidSkip', { name: this.slotName(nxt.id) }))
          nxt = null
        }
        // restart 模式換憑證後沒有人接手處理，維持原「全部用完」行為
        if (!nxt && this.cfg.switch_to_earliest && this.cfg.switch_mode === 'live') {
          const r = await this.switchToEarliest(slots, current, failed, nowSec)
          if (r) return r
        }
        if (!nxt) {
          this.noTargetUntil = Math.max(this.resumeAt !== null ? this.noTargetUntil : 0, nowSec + NO_TARGET_PAUSE_S)
          if (!this.warnedExhaust) {
            this.warnedExhaust = true
            this.log('warn', t('log.allExhausted'))
            const er = switchplan.earliestReset(slots, nowSec)
            this.notify(
              t('notify.allExhaustedTitle'),
              t('notify.allExhaustedBody', { time: er ? fmtTs(er) : t('common.unknown') })
            )
          }
          this.monitor.reset(nowSec)
          return fail(t('log.allExhausted'), 'BUSY')
        }
        target = nxt.id
      }
      if (!target) return fail(t('err.noTarget'), 'INVALID')
      const tid = target
      if (!p.auto && tid !== current) {
        const ts = accounts.getSlot(tid)
        if (ts && needsRelogin(ts)) return fail(t('err.needsRelogin'), 'INVALID')
        if (this.poller.ensureFresh && (await this.poller.ensureFresh(tid)) === 'dead') {
          return fail(t('err.needsRelogin'), 'INVALID')
        }
      }
      if (!p.auto) this.resumeAt = null // 手動切換取消已安排的繼續
      const notifyAuto = (): void => {
        if (p.auto) {
          this.notify(
            t('notify.autoSwitchedTitle'),
            t('notify.autoSwitchedBody', { name: this.slotName(tid), reason: p.reason })
          )
        }
      }

      if (this.cfg.switch_mode === 'live') {
        try {
          const lockCur = current && current !== tid ? current : null
          await withSlotLock(tid, () =>
            lockCur ? withSlotLock(lockCur, () => accounts.switchTo(tid)) : accounts.switchTo(tid)
          )
        } catch (e) {
          this.log('error', t('log.switchAccountFailed', { error: errMsg(e) }))
          return fail(
            t('log.switchAccountFailed', { error: errMsg(e) }),
            e instanceof accounts.AccountError ? 'INVALID' : 'UNKNOWN'
          )
        }
        const ts = this.nowSec()
        this.monitor.reset(ts)
        // 切換期間使用者可能改了模式，確認仍是 live 才設定接續視窗
        if (this.cfg.switch_mode === 'live') {
          this.monitor.ignoreFailuresUntil = ts + LIVE_WINDOW_S
          this.liveContinue = { until: ts + LIVE_WINDOW_S, done: new Set() }
        }
        this.pendingLogged = false
        this.warnedExhaust = false
        this.foreignLogged = false
        this.noTargetUntil = 0
        this.resumeAt = null
        this.log('info', t('log.switched', { from: this.slotName(current), to: this.slotName(tid), reason: p.reason }))
        notifyAuto()
        // 換帳號之後才掃描並送提示，掃描不會延遲換帳號
        const scan = this.scanEnabled ? await this.scanNow() : []
        for (const c of scan) {
          if (this.promptEligible(c, p.resumeStopped ? Infinity : INTERRUPT_MAX_AGE_S)) await this.continueSession(c)
        }
        return ok
      }

      const runs = p.restartRuns ? this.launcher.activeRuns() : []
      // 任何 kill／requestRestart 之前先掃描一次，runs 的 session 與 turn 取自這次結果
      const scan = p.restartRuns && this.scanEnabled ? await this.scanNow() : []
      const runPids = new Set(runs.map((r) => Number(r.claude_pid)).filter((n) => n > 0))
      const runInfo = runs.map((r) => {
        const c = scan.find((x) => x.hosted && x.claudePid === r.claude_pid)
        return { run: r, cli: c ?? null, interrupted: !!c && isInterrupted(c.turn) }
      })
      const externals = this.cfg.manage_external
        ? scan
            .filter((c) => c.sessionId && c.interactive && !c.hosted && !runPids.has(c.claudePid))
            .map((c) => ({ cli: c, interrupted: isInterrupted(c.turn) }))
        : []

      const requested: launcherMod.RunState[] = []
      for (const r of runs) {
        requested.push(r) // 失敗前可能已寫入 pending，一併 abort
        try {
          await this.launcher.requestRestart(r)
        } catch (err) {
          // 其他 CLI 尚未動到：中止已要求重啟的託管視窗，不切換
          this.abortRuns(requested)
          this.log('error', t('log.restartRequestFailed', { error: errMsg(err) }))
          return fail(t('log.restartRequestFailed', { error: errMsg(err) }), 'UNKNOWN')
        }
      }
      for (const e of externals) {
        const where = t('common.where', { cwd: e.cli.cwd ?? t('common.unknownFolder'), pid: e.cli.claudePid })
        try {
          if (await this.cli.kill(e.cli.claudePid)) {
            this.log('info', t('log.externalKilled', { where }))
          } else {
            this.log('warn', t('log.killFailed', { where }))
          }
        } catch {
          this.log('warn', t('log.killFailed', { where })) // 錯誤內容可能含命令列，不記錄
        }
      }
      this.requestPush()

      const started = this.now()
      const stillAlive = (): boolean =>
        runs.some((r) => !!r.claude_pid && this.alive(r.claude_pid as number)) ||
        externals.some((e) => this.alive(e.cli.claudePid))
      while (stillAlive() && this.now() - started < this.waitMaxMs) {
        await sleep(this.waitIntervalMs)
      }
      // 已結束的外部 CLI：帳號沒變也要接續
      const resumeDead = async (): Promise<void> => {
        for (const e of externals) {
          if (!this.alive(e.cli.claudePid)) await this.resumeExternal(e.cli, e.interrupted)
        }
      }
      if (stillAlive()) {
        this.abortRuns(runs)
        await resumeDead()
        this.log('error', t('log.switchAborted'))
        return fail(t('err.switchAbortedTimeout'), 'BUSY')
      }

      try {
        // 等目標 slot 的鎖（poller 刷新 token 中）；同時鎖住目前 slot，因 switchTo 會先寫回它
        const lockCur = current && current !== tid ? current : null
        await withSlotLock(tid, () =>
          lockCur ? withSlotLock(lockCur, () => accounts.switchTo(tid)) : accounts.switchTo(tid)
        )
      } catch (e) {
        this.abortRuns(runs)
        await resumeDead()
        this.log('error', t('log.switchAccountFailed', { error: errMsg(e) }))
        return fail(
          t('log.switchAccountFailed', { error: errMsg(e) }),
          e instanceof accounts.AccountError ? 'INVALID' : 'UNKNOWN'
        )
      }
      this.monitor.reset(this.nowSec())
      this.pendingLogged = false
      this.noTargetUntil = 0
      this.resumeAt = null
      for (const ri of runInfo) {
        try {
          const sid = ri.cli?.sessionId
          if (ri.cli && sid) {
            const prompt = this.promptFor(ri.interrupted)
            const plan = sessions.planResume(ri.cli, prompt)
            const extra = extraArgsOf(plan.args)
            this.launcher.releaseRestart(ri.run, {
              resume: sid,
              ...(prompt ? { prompt } : {}),
              ...(extra.length ? { extraArgs: extra } : {})
            })
          } else {
            this.launcher.releaseRestart(ri.run)
          }
        } catch (e) {
          this.log('error', t('log.releaseRestartFailed', { error: errMsg(e) }))
        }
      }
      for (const e of externals) await this.resumeExternal(e.cli, e.interrupted)
      this.warnedExhaust = false
      this.foreignLogged = false
      this.log('info', t('log.switched', { from: this.slotName(current), to: this.slotName(tid), reason: p.reason }))
      notifyAuto()
      return ok
    } catch (e) {
      this.log('error', t('log.switchFailed', { error: errMsg(e) }))
      return fail(t('log.switchFailed', { error: errMsg(e) }))
    } finally {
      this.switching = false
      this.requestPush()
    }
  }

  private promptFor(interrupted: boolean): string | null {
    const t = String(this.cfg.continue_prompt ?? '')
    return interrupted && t ? t : null
  }

  /** 接續一個外部 CLI：優先寫入原視窗，失敗或不可寫入就開新分頁。log 只寫資料夾與 PID。 */
  private async resumeExternal(cli: sessions.DetectedCli, interrupted: boolean): Promise<void> {
    const where = t('common.where', { cwd: cli.cwd ?? t('common.unknownFolder'), pid: cli.claudePid })
    try {
      const plan = sessions.planResume(cli, this.promptFor(interrupted))
      if (plan.method === 'none' || !cli.sessionId) {
        this.log('warn', t('log.resumeFailed', { where }))
        return
      }
      if (plan.method === 'inject' && plan.line && cli.shellPid) {
        await sleep(this.injectDelayMs)
        let okInject = false
        if (this.alive(cli.shellPid)) {
          try {
            okInject = await this.cli.inject(cli.shellPid, plan.line)
          } catch {
            okInject = false // 錯誤內容可能含命令列，不記錄
          }
        }
        if (okInject) {
          this.log('info', t('log.resumedInPlace', { where }))
          return
        }
      }
      if (!cli.cwd) {
        this.log('warn', t('log.resumeWindowFailed', { where }))
        return
      }
      const node = this.node()
      if (!node) {
        this.log('warn', t('log.resumeNoNode', { where }))
        return
      }
      const prompt = this.promptFor(interrupted)
      const extra = extraArgsOf(plan.args)
      this.launcher.launch(cli.cwd, false, {
        node,
        binDir: paths.binDir(),
        resume: cli.sessionId,
        ...(prompt ? { prompt } : {}),
        ...(extra.length ? { extraArgs: extra } : {})
      })
      this.log('info', t('log.resumedNewWindow', { where }))
    } catch (e) {
      this.log('error', t('log.resumeError', { where, error: errMsg(e) }))
    }
  }

  // ---------- Api ----------
  private async guard(fn: () => Promise<Result> | Result): Promise<Result> {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof ControllerError) return fail(e.message, e.code)
      if (e instanceof accounts.AccountError) {
        this.log('error', e.message)
        return fail(e.message, 'INVALID')
      }
      this.log('error', errMsg(e))
      return fail(errMsg(e))
    } finally {
      this.requestPush()
    }
  }

  getState(): AppState {
    return this.buildState()
  }

  saveCurrent(name: string): Promise<Result> {
    return this.guard(async () => {
      const n = String(name ?? '').trim()
      if (!n) return fail(t('err.nameEmpty'), 'INVALID')
      const existing = accounts.matchSlot(accounts.currentAccount())
      const slot = await withSlotLock(existing?.id ?? '__new__', () => accounts.saveCurrent(n))
      this.log('info', t('log.accountSaved', { name: slot.name, email: slot.email }))
      return ok
    })
  }

  switchTo(id: string, restartRuns: boolean): Promise<Result> {
    return this.guard(async () => {
      if (this.switching) return fail(t('err.switching'), 'BUSY')
      if (!accounts.getSlot(id)) return fail(t('err.accountNotFound'), 'INVALID')
      const current = accounts.currentSlotId()
      if (id === current) return fail(t('err.alreadyActive'), 'INVALID')
      return this.runSwitch({
        target: id,
        reason: restartRuns ? t('switch.manualRestart') : t('switch.manual'),
        exhaustedUntil: 0,
        auto: false,
        restartRuns: !!restartRuns
      })
    })
  }

  renameSlot(id: string, name: string): Promise<Result> {
    return this.guard(async () => {
      await withSlotLock(id, () => accounts.renameSlot(id, String(name ?? '')))
      return ok
    })
  }

  deleteSlot(id: string): Promise<Result> {
    return this.guard(async () => {
      const name = this.slotName(id)
      if (id === accounts.currentSlotId()) return fail(t('err.cannotDeleteActive'), 'IN_USE')
      await withSlotLock(id, () => accounts.deleteSlot(id))
      try {
        fs.rmSync(path.join(paths.usageApiDir(), `${id}.json`), { force: true })
      } catch {
        /* 忽略 */
      }
      this.log('info', t('log.accountDeleted', { name }))
      return ok
    })
  }

  async setConfig(patch: AppConfigPatch): Promise<Result> {
    return this.guard(() => {
      const next: config.Config = { ...this.cfg }
      if (patch.threshold !== undefined) {
        const th = Number(patch.threshold)
        if (!Number.isFinite(th)) return fail(t('err.thresholdNaN'), 'INVALID')
        next.threshold = Math.min(100, Math.max(50, th))
      }
      if (patch.threshold_weekly !== undefined) {
        const th = Number(patch.threshold_weekly)
        if (!Number.isFinite(th)) return fail(t('err.thresholdNaN'), 'INVALID')
        next.threshold_weekly = Math.min(100, Math.max(50, th))
      }
      if (patch.auto_switch !== undefined) next.auto_switch = !!patch.auto_switch
      if (patch.last_folder !== undefined) next.last_folder = String(patch.last_folder)
      if (patch.login_browser !== undefined) {
        if (!['chrome', 'edge', 'default'].includes(patch.login_browser)) {
          return fail(t('err.browserUnsupported'), 'INVALID')
        }
        next.login_browser = patch.login_browser
      }
      if (patch.usage_poll_seconds !== undefined) {
        const s = Number(patch.usage_poll_seconds)
        if (!Number.isFinite(s)) return fail(t('err.intervalNaN'), 'INVALID')
        next.usage_poll_seconds = Math.min(3600, Math.max(30, Math.round(s)))
      }
      if (patch.manage_external !== undefined) next.manage_external = !!patch.manage_external
      if (patch.continue_prompt !== undefined) {
        const v = config.validateContinuePrompt(patch.continue_prompt)
        if (v === null) {
          return fail(t('err.promptInvalid'), 'INVALID')
        }
        next.continue_prompt = v
      }
      if (patch.language !== undefined) {
        const l = config.validateLanguage(patch.language)
        if (l === null) return fail(t('err.languageUnsupported'), 'INVALID')
        next.language = l
      }
      if (patch.close_to_tray !== undefined) next.close_to_tray = !!patch.close_to_tray
      if (patch.launch_at_login !== undefined) next.launch_at_login = !!patch.launch_at_login
      if (patch.routing_enabled !== undefined) next.routing_enabled = !!patch.routing_enabled
      if (patch.switch_to_earliest !== undefined) next.switch_to_earliest = !!patch.switch_to_earliest
      if (patch.update_check !== undefined) next.update_check = !!patch.update_check
      if (patch.update_include_prerelease !== undefined)
        next.update_include_prerelease = !!patch.update_include_prerelease
      let modeChanged = false
      if (patch.switch_mode !== undefined) {
        const m = config.validateSwitchMode(patch.switch_mode)
        if (m === null) return fail(t('err.switchModeUnsupported'), 'INVALID')
        modeChanged = m !== next.switch_mode
        next.switch_mode = m
      }
      if (patch.auto_compact !== undefined) {
        const merged = config.mergeAutoCompact(next.auto_compact, patch.auto_compact)
        if (merged === null) {
          return fail(
            t('err.autoCompactInvalid'),
            'INVALID'
          )
        }
        next.auto_compact = merged
      }
      if (next.launch_at_login !== !!this.cfg.launch_at_login) {
        try {
          this.applyLoginItemFn?.(next.launch_at_login)
        } catch (e) {
          return fail(t('err.loginItemFailed', { error: errMsg(e) }), 'UNKNOWN')
        }
      }
      const lang = resolveLanguage(next.language)
      const langChanged = lang !== getLanguage()
      if (langChanged) {
        // 未自訂的接續提示（內建預設之一）跟著換成新語言的預設
        next.continue_prompt = config.localizeContinuePrompt(next.continue_prompt, lang)
      }
      // 外部腳本（statusline、runner）讀這個欄位，確保與主程式使用相同語言
      next.language_resolved = lang
      config.save(next)
      if (langChanged) setLanguage(lang)
      this.cfg = next
      this.monitor.waitTurnEnd = next.switch_mode === 'restart'
      if (next.switch_mode === 'restart') {
        this.monitor.ignoreFailuresUntil = 0
        this.liveContinue = null
        this.resumeAt = null
      }
      // 影響「會送出提示」的欄位有變：直接用上次掃描結果重算，不必重掃
      if (
        patch.switch_mode !== undefined ||
        patch.continue_prompt !== undefined ||
        langChanged ||
        patch.manage_external !== undefined
      ) {
        this.clis = this.buildClis(this.lastScan)
      }
      if (modeChanged && this.scanEnabled) void this.scanNow()
      this.monitor.threshold = thresholdsFromConfig(next)
      if (patch.update_check !== undefined) {
        if (next.update_check) {
          if (!this.updateTimer) this.scheduleUpdateCheck(1000)
        } else if (this.updateTimer) {
          clearTimeout(this.updateTimer)
          this.updateTimer = null
        }
      }
      if (patch.update_include_prerelease !== undefined && this.updateFetch) {
        void this.checkUpdate()
      }
      return ok
    })
  }

  installIntegration(): Promise<Result> {
    return this.guard(() => {
      const node = this.requireNode()
      this.ensureScripts()
      integration.install({ nodePath: node, binDir: paths.binDir() })
      this.log('info', t('log.integrationInstalled'))
      return ok
    })
  }

  uninstallIntegration(): Promise<Result> {
    return this.guard(() => {
      integration.uninstall({ binDir: paths.binDir() })
      this.log('info', t('log.integrationRemoved'))
      return ok
    })
  }

  launch(folder: string, cont: boolean): Promise<Result> {
    return this.guard(async () => {
      const f = String(folder ?? '').trim()
      if (!f) return fail(t('err.chooseFolder'), 'INVALID')
      const node = this.requireNode()
      this.ensureScripts()
      this.launcher.launch(f, !!cont, { node, binDir: paths.binDir() })
      if (this.cfg.last_folder !== f) {
        const next = { ...this.cfg, last_folder: f }
        config.save(next)
        this.cfg = next
      }
      this.log('info', cont ? t('log.claudeLaunchedContinue', { folder: f }) : t('log.claudeLaunched', { folder: f }))
      return ok
    })
  }

  // ---------- 登入流程 ----------
  startLogin(browser?: LoginBrowser, reloginSlotId?: string): Promise<Result> {
    return this.guard(async () => {
      if (this.loginSession || this.loginView.state !== 'idle') {
        return fail(t('err.loginInProgress'), 'BUSY')
      }
      const node = this.requireNode()
      const b: LoginBrowser = browser ?? (this.cfg.login_browser as LoginBrowser)
      if (reloginSlotId && !accounts.getSlot(reloginSlotId)) {
        return fail(t('err.reloginNotFound'), 'INVALID')
      }
      this.ensureScripts()
      const session = this.createLogin({ node, binDir: paths.binDir(), browser: b })
      try {
        session.start()
      } catch (e) {
        try {
          session.cleanup()
        } catch {
          /* 忽略 */
        }
        const msg = errMsg(e)
        return fail(
          msg,
          msg.includes('claude')
            ? 'CLAUDE_MISSING'
            : msg.includes('Node')
              ? 'NODE_MISSING'
              : 'UNKNOWN'
        )
      }
      this.loginSession = session
      this.loginStartedMs = this.now()
      this.loginResult = null
      this.loginView = {
        ...idleLogin(),
        state: 'running',
        startedAt: Math.floor(this.nowSec()),
        reloginSlotId: reloginSlotId ?? null
      }
      this.log('info', reloginSlotId ? t('log.reloginStarted') : t('log.browserLoginStarted'))
      this.scheduleLoginPoll(session)
      return ok
    })
  }

  private scheduleLoginPoll(session: LoginSessionLike): void {
    if (this.loginTimer) clearTimeout(this.loginTimer)
    this.loginTimer = setTimeout(() => {
      void this.loginTick().then(() => {
        if (this.loginSession === session && this.loginView.state === 'running') {
          this.scheduleLoginPoll(session)
        }
      })
    }, LOGIN_POLL_MS)
  }

  /** 登入輪詢一次（每秒由計時器呼叫；測試可直接呼叫）。 */
  async loginTick(): Promise<void> {
    const session = this.loginSession
    if (!session || this.loginView.state !== 'running') return
    try {
      const st = session.poll()
      if (st === 'running') {
        if (this.now() - this.loginStartedMs > LOGIN_TIMEOUT_MS) {
          this.loginSession = null
          await session.cancel()
          this.loginView = {
            ...this.loginView,
            state: 'failed',
            message: t('login.timeout')
          }
          this.log('warn', t('log.loginTimeout'))
        } else {
          const url = session.loginUrl()
          if (url !== this.loginView.url) this.loginView = { ...this.loginView, url }
        }
        return
      }
      if (st === 'failed') {
        const lines = session.lastLines(5)
        this.loginSession = null
        session.cleanup()
        this.loginView = {
          ...this.loginView,
          state: 'failed',
          message: t('login.failed', { detail: lines.length ? lines.join(' / ') : t('common.noOutput') })
        }
        this.log('error', this.loginView.message ?? t('login.failedPlain'))
        return
      }
      // done
      const { creds, account } = session.result()
      this.loginSession = null
      session.cleanup() // 暫存目錄含 token，立刻刪除，結果只留在記憶體
      const email = typeof account.emailAddress === 'string' ? account.emailAddress : ''
      const matched = accounts.matchSlot(account)
      const relogin = this.loginView.reloginSlotId
      if (relogin && (!matched || matched.id !== relogin)) {
        this.log('warn', t('log.loginAccountMismatch'))
      }
      const baseName = relogin ? accounts.getSlot(relogin)?.name : matched?.name
      this.loginResult = { creds, account }
      this.loginView = {
        ...this.loginView,
        state: 'awaiting_name',
        email: email || null,
        defaultName: baseName || email || t('common.newAccount'),
        url: null
      }
    } catch (e) {
      const s = this.loginSession
      this.loginSession = null
      try {
        s?.cleanup()
      } catch {
        /* 忽略 */
      }
      this.loginView = { ...this.loginView, state: 'failed', message: t('login.failed', { detail: errMsg(e) }) }
      this.log('error', this.loginView.message ?? t('login.failedPlain'))
    } finally {
      this.requestPush()
    }
  }

  async cancelLogin(): Promise<Result> {
    const session = this.loginSession
    this.loginSession = null
    if (this.loginTimer) clearTimeout(this.loginTimer)
    this.loginTimer = null
    this.loginResult = null
    try {
      if (session) {
        await session.cancel()
        this.log('info', t('log.browserLoginCancelled'))
      }
    } catch (e) {
      this.log('error', t('log.loginCancelFailed', { error: errMsg(e) }))
    }
    this.loginView = idleLogin()
    this.requestPush()
    return ok
  }

  completeLogin(name: string): Promise<Result> {
    return this.guard(async () => {
      const res = this.loginResult
      if (this.loginView.state !== 'awaiting_name' || !res) {
        return fail(t('err.noPendingName'), 'INVALID')
      }
      const email = typeof res.account.emailAddress === 'string' ? res.account.emailAddress : ''
      const finalName = String(name ?? '').trim() || this.loginView.defaultName || email || t('common.newAccount')
      const matched = accounts.matchSlot(res.account)
      const slot = await withSlotLock(matched?.id ?? '__new__', () =>
        accounts.addSlot(finalName, res.creds, res.account)
      )
      if (slot.id === accounts.currentSlotId()) {
        await withSlotLock(slot.id, () => storage.writeJsonAtomic(paths.credFile(), res.creds))
        this.log('info', t('log.credUpdated'))
      }
      this.log('info', t(matched ? 'log.accountUpdated' : 'log.accountAdded', { name: finalName, email }))
      this.loginResult = null
      this.loginView = idleLogin()
      if (!this.pollDisabled) void this.pollNow()
      return ok
    })
  }

  copyLoginUrl(): Promise<Result> {
    return this.guard(() => {
      const url = this.loginSession?.loginUrl() ?? this.loginView.url
      if (!url) return fail(t('err.loginUrlNotReady'), 'INVALID')
      if (!this.copyText) return fail(t('err.clipboardUnavailable'))
      this.copyText(url)
      this.log('info', t('log.loginUrlCopied'))
      return ok
    })
  }

  // ---------- Codex 帳號 ----------
  private codexLock(): FileLock | null {
    return acquireFileLock(paths.codexLockFile(), { staleMs: codexacc.CODEX_LOCK_STALE_MS })
  }

  private clearCodexLoginDir(): void {
    try {
      fs.rmSync(paths.codexLoginDir(), { recursive: true, force: true })
    } catch {
      /* 忽略 */
    }
  }

  /** 偵測 codex 安裝與版本（結果快取，每 10 分鐘重新偵測；force 時立即重測）。 */
  async ensureCodexDetected(force = false): Promise<void> {
    const n = this.now()
    if (!force && this.codexDetectedAt !== null && n - this.codexDetectedAt < CODEX_DETECT_MS) return
    this.codexDetectedAt = n
    try {
      this.codexPath = await this.findCodexFn()
      this.codexVer = this.codexPath ? await this.codexVersionFn() : null
    } catch {
      this.codexPath = null
      this.codexVer = null
    }
    this.requestPush()
  }

  private scheduleCodexPoll(delay: number): void {
    if (this.disposed) return
    this.codexPollTimer = setTimeout(() => {
      void this.codexPollOnce().finally(() =>
        this.scheduleCodexPoll(Math.max(30, Number(this.cfg.usage_poll_seconds) || 120) * 1000)
      )
    }, delay)
  }

  /** 讀取 slot 的最新 auth 並嘗試 refresh（呼叫端須持有 codex.lock）。回傳 refresh 後的 auth。 */
  private async refreshCodexSlot(id: string): Promise<void> {
    const slot = codexacc.readCodexSlot(id)
    if (!slot || slot.needs_login) return
    const fetchImpl = this.codexFetchImpl ?? (globalThis.fetch as FetchLike)
    const r = await refreshCodexToken(slot.auth, fetchImpl)
    if (r.ok) {
      try {
        codexacc.writeCodexSlotTokens(id, r.tokens, new Date(this.now()).toISOString())
      } catch {
        this.log('error', t('log.codexRefreshWriteFailed', { name: slot.name }))
        try {
          codexacc.setCodexNeedsLogin(id, true)
        } catch {
          /* 忽略 */
        }
      }
    } else if (r.kind === 'invalid') {
      codexacc.setCodexNeedsLogin(id, true)
    }
    // transient：不動，下輪再試
  }

  /**
   * 查詢所有 Codex 帳號的用量一次。整段持有 codex.lock（refresh 必須與 switcher-run 互斥）。
   * 未安裝、正在查詢、取不到鎖時回傳 false。
   */
  async codexPollOnce(): Promise<boolean> {
    if (this.codexQuerying || this.disposed) return false
    await this.ensureCodexDetected()
    if (!this.codexPath) return false
    const lock = this.codexLock()
    if (!lock) return false
    this.codexQuerying = true
    this.requestPush()
    try {
      try {
        codexacc.syncCurrentCodexBack()
      } catch {
        /* 壞掉的 auth.json 由畫面顯示，這裡不處理 */
      }
      const fetchImpl = this.codexFetchImpl ?? (globalThis.fetch as FetchLike)
      const version = this.codexVer ?? '0.0.0'
      let curId: string | null = null
      try {
        curId = codexacc.currentCodexSlotId()
      } catch {
        curId = null
      }
      const pollStart = this.now()
      for (const s0 of codexacc.listCodexSlots()) {
        if (this.now() - pollStart > codexacc.CODEX_POLL_MAX_MS) {
          this.log('warn', t('err.codexUsageFailed', { detail: 'timeout' }))
          break
        }
        try {
          const active = s0.id === curId
          if (!active) {
            const exp = codexIdentity(s0.auth)?.access_exp ?? null
            if (exp !== null && exp - this.nowSec() < CODEX_REFRESH_AHEAD_S) {
              await this.refreshCodexSlot(s0.id)
            }
          }
          const authOf = (): import('../core/codexauth').CodexAuth => {
            if (active) {
              try {
                const a = readCodexAuth()
                if (a) return a
              } catch {
                /* 用 slot 內的 */
              }
            }
            return (codexacc.readCodexSlot(s0.id) ?? s0).auth
          }
          const prev = readCodexUsage(s0.id)
          let u = await fetchCodexUsage(authOf(), version, fetchImpl, prev, active, this.nowSec())
          if (!active && u.error_kind === 'auth_expired') {
            await this.refreshCodexSlot(s0.id)
            u = await fetchCodexUsage(authOf(), version, fetchImpl, prev, active, this.nowSec())
          }
          writeCodexUsage(s0.id, u)
        } catch (e) {
          this.log('warn', t('err.codexUsageFailed', { detail: errMsg(e) }))
        }
      }
      return true
    } catch (e) {
      this.log('error', t('err.codexUsageFailed', { detail: errMsg(e) }))
      return true
    } finally {
      this.codexQuerying = false
      lock.release()
      this.requestPush()
    }
  }

  codexRefreshUsage(): Promise<Result> {
    return this.guard(async () => {
      await this.ensureCodexDetected()
      if (!this.codexPath) return fail(t('err.codexNotInstalled'), 'INVALID')
      if (this.codexQuerying) return fail(t('err.codexBusy'), 'BUSY')
      const ran = await this.codexPollOnce()
      return ran ? ok : fail(t('err.codexBusy'), 'BUSY')
    })
  }

  /** 持有 codex.lock 執行一個手動操作；取不到鎖回 BUSY。 */
  private async withCodexLock(fn: () => Promise<Result> | Result): Promise<Result> {
    const lock = this.codexLock()
    if (!lock) return fail(t('err.codexBusy'), 'BUSY')
    try {
      return await fn()
    } finally {
      lock.release()
    }
  }

  private afterCodexChange(): void {
    this.requestPush()
    if (!this.pollDisabled && this.codexPath) void this.codexPollOnce()
  }

  codexSaveCurrent(name?: string): Promise<Result> {
    return this.guard(() =>
      this.withCodexLock(() => {
        const slot = codexacc.saveCurrentCodex(name ? String(name) : undefined)
        this.codexUnsavedLogged = false
        this.log('info', t('log.codexLoginSaved', { name: slot.name, email: slot.email }))
        this.afterCodexChange()
        return ok
      })
    )
  }

  codexRename(id: string, name: string): Promise<Result> {
    return this.guard(() =>
      this.withCodexLock(() => {
        codexacc.renameCodex(id, String(name ?? ''))
        return ok
      })
    )
  }

  codexDelete(id: string): Promise<Result> {
    return this.guard(() =>
      this.withCodexLock(() => {
        const slot = codexacc.listCodexSlots().find((s) => s.id === id)
        if (!slot) return fail(t('err.codexAccountNotFound'), 'INVALID')
        let cur: string | null = null
        try {
          cur = codexacc.currentCodexSlotId()
        } catch {
          cur = null
        }
        if (cur === id) return fail(t('err.codexDeleteActive'), 'INVALID')
        codexacc.deleteCodex(id)
        try {
          fs.rmSync(path.join(paths.codexUsageDir(), `${id}.json`), { force: true })
        } catch {
          /* 忽略 */
        }
        this.requestPush()
        return ok
      })
    )
  }

  codexSwitch(id: string): Promise<Result> {
    return this.guard(() =>
      this.switchCodexAccount(id, { auto: false, continue: false, reason: t('codex.reasonManual') })
    )
  }

  /** 最近一次程序表；超過 15 秒才重新掃描。 */
  private async codexProcs(): Promise<sessions.ProcInfo[]> {
    const n = this.now()
    if (this.lastProcs && n - this.lastProcs.at < SCAN_MS) return this.lastProcs.procs
    const procs = await this.cli.listProcesses()
    this.lastProcs = { at: n, procs }
    return procs
  }

  /** 從 top 往下收集「非 daemon」後代，依子到父的順序（daemon 與其後代排除）。 */
  private codexKillOrder(top: sessions.ProcInfo, procs: sessions.ProcInfo[]): number[] {
    const kids = new Map<number, sessions.ProcInfo[]>()
    for (const p of procs) {
      const l = kids.get(p.ppid) ?? []
      l.push(p)
      kids.set(p.ppid, l)
    }
    const order: number[] = []
    const seen = new Set<number>()
    const walk = (p: sessions.ProcInfo): void => {
      if (seen.has(p.pid)) return
      seen.add(p.pid)
      if (classifyCodexProc(p, paths.codexHome(), paths.codexLoginDir()) === 'daemon') return
      for (const c of kids.get(p.pid) ?? []) walk(c)
      order.push(p.pid)
    }
    walk(top)
    return order
  }

  private async waitCodexGone(pids: number[]): Promise<boolean> {
    const deadline = Date.now() + this.waitMaxMs
    for (;;) {
      if (pids.every((p) => !this.alive(p))) return true
      if (Date.now() >= deadline) return false
      await sleep(this.waitIntervalMs)
    }
  }

  /**
   * 切換 Codex 帳號（手動與自動共用）。持有 codex.lock 期間：sync back、結束互動式 codex、
   * 處理 daemon、寫 auth.json；放鎖後才接續（注入 codex resume）。
   */
  private async switchCodexAccount(
    id: string,
    o: { auto: boolean; continue: boolean; reason: string }
  ): Promise<Result> {
    if (this.codexSwitching) return fail(t('err.codexBusy'), 'BUSY')
    await this.ensureCodexDetected()
    if (!this.codexPath) return fail(t('err.codexNotInstalled'), 'INVALID')
    const target = codexacc.listCodexSlots().find((s) => s.id === id)
    if (!target) return fail(t('err.codexAccountNotFound'), 'INVALID')
    if (dispatchlog.listRunning().some((r) => r.provider === 'codex')) {
      return fail(t('err.codexDispatchRunning'), 'BUSY')
    }
    const lock = this.codexLock()
    if (!lock) return fail(t('err.codexBusy'), 'BUSY')
    // 取得鎖之後再檢查一次（派工可能在第一次檢查與取鎖之間登記）
    dispatchlog.pruneDeadRunning()
    if (dispatchlog.listRunning().some((r) => r.provider === 'codex')) {
      lock.release()
      return fail(t('err.codexDispatchRunning'), 'BUSY')
    }
    let released = false
    const release = (): void => {
      if (!released) {
        released = true
        lock.release()
      }
    }
    this.codexSwitching = true
    try {
      let resume: ReturnType<typeof codexResumeTargets> = { targets: [], orphans: 0 }
      let fromName = t('tray.unsaved')
      let procs: sessions.ProcInfo[] = []
      let switchErr: string | null = null
      try {
        if (codexacc.isUnsavedCodexLogin()) return fail(t('err.codexUnsavedLogin'), 'INVALID')
        const curId = codexacc.currentCodexSlotId()
        if (curId === id) return fail(t('err.alreadyActive'), 'INVALID')
        codexacc.syncCurrentCodexBack()
        fromName = codexacc.listCodexSlots().find((s) => s.id === curId)?.name ?? fromName

        procs = await this.cli.listProcesses()
        this.lastProcs = { at: this.now(), procs }
        const tops: CodexTop[] = codexTopLevel(procs, paths.codexHome(), paths.codexLoginDir())
        const byPid = new Map(procs.map((p) => [p.pid, p]))
        const interactive = tops.filter((x) => x.kind === 'interactive')
        const hasNonInteractive = tops.some((x) => x.kind === 'noninteractive')
        const daemons = tops.filter((x) => x.kind === 'daemon')
        const killOne = this.cli.killOne ?? this.cli.kill

        if (interactive.length) {
          resume = codexResumeTargets(tops, byPid)
          for (const top of interactive) {
            for (const pid of this.codexKillOrder(top.proc, procs)) {
              try {
                await killOne(pid)
              } catch {
                /* 以存活檢查為準 */
              }
            }
          }
          if (!(await this.waitCodexGone(interactive.map((x) => x.proc.pid)))) {
            this.log('warn', t('log.codexSwitchAborted'))
            return fail(t('log.codexSwitchAborted'), 'BUSY')
          }
        }
        if (daemons.length) {
          if (!hasNonInteractive) {
            for (const d of daemons) {
              try {
                await this.cli.kill(d.proc.pid)
              } catch {
                /* 忽略 */
              }
            }
            await this.waitCodexGone(daemons.map((d) => d.proc.pid))
          } else {
            this.log('info', t('log.codexDaemonKept'))
          }
        }
        try {
          codexacc.switchCodexFile(id)
        } catch (e) {
          switchErr = errMsg(e)
        }
      } finally {
        release()
      }

      if (switchErr !== null) {
        // 互動式 codex 可能已被結束：仍接續原帳號的 session，不讓使用者丟失工作
        this.log('error', switchErr)
        await this.resumeCodex(resume, o.continue)
        this.afterCodexChange()
        return fail(switchErr)
      }

      this.codexLastSwitchAt = Math.floor(this.nowSec())
      this.codexExhaustKey = null
      this.codexNotifiedKey = null
      if (o.auto) {
        this.log('info', t('log.codexAutoSwitched', { from: fromName, to: target.name, reason: o.reason }))
        this.notify(
          t('notify.codexAutoSwitchedTitle'),
          t('notify.codexAutoSwitchedBody', { from: fromName, to: target.name, reason: o.reason })
        )
      } else {
        this.log('info', t('log.codexSwitched', { from: fromName, to: target.name }))
      }
      await this.resumeCodex(resume, o.continue)
      this.afterCodexChange()
      return ok
    } finally {
      this.codexSwitching = false
      release()
    }
  }

  /** 切換後接續被結束的互動式 codex：優先注入原 shell，失敗或找不到 shell 開新分頁（picker）。 */
  private async resumeCodex(
    r: { targets: ReturnType<typeof codexResumeTargets>['targets']; orphans: number },
    withPrompt: boolean
  ): Promise<void> {
    const prompt = withPrompt && String(this.cfg.continue_prompt ?? '') ? String(this.cfg.continue_prompt) : null
    let manual = r.orphans
    let tabs = r.orphans
    for (const tg of r.targets) {
      if (!tg.useLast) manual++
      const where = t('common.where', { cwd: t('common.unknownFolder'), pid: tg.shell.pid })
      let line = sessions.shellLine(tg.kind as 'cmd' | 'powershell', codexResumeCommand(tg.useLast, prompt).slice(1))
      if (!line && prompt) line = sessions.shellLine(tg.kind as 'cmd' | 'powershell', codexResumeCommand(tg.useLast, null).slice(1))
      let okInject = false
      if (line && this.alive(tg.shell.pid)) {
        await sleep(this.injectDelayMs)
        try {
          okInject = await this.cli.inject(tg.shell.pid, 'codex' + line.slice('claude'.length))
        } catch {
          okInject = false
        }
      }
      if (okInject) this.log('info', t('log.codexResumedInPlace', { where }))
      else {
        this.log('warn', t('log.codexResumeFailed', { where }))
        if (tg.useLast) manual++
        tabs++
      }
    }
    for (let i = 0; i < tabs; i++) {
      try {
        this.launchCodexResumeFn(['resume'])
        this.log('info', t('log.codexResumedNewWindow', { where: 'codex resume' }))
      } catch {
        /* 開不了分頁就只通知 */
      }
    }
    if (manual > 0) {
      this.notify(t('notify.codexResumeManualTitle'), t('notify.codexResumeManualBody', { count: manual }))
    }
  }

  /** Codex 自動切換判斷（掛在 tick() 外層；自己的 try/catch 與重入旗標）。 */
  async codexTick(): Promise<void> {
    if (this.codexTicking || this.codexSwitching || this.disposed) return
    this.codexTicking = true
    try {
      await this.codexTickInner()
    } catch (e) {
      this.log('error', t('log.pollFailed', { error: errMsg(e) }))
    } finally {
      this.codexTicking = false
    }
  }

  private async codexTickInner(): Promise<void> {
    if (!this.codexPath || !this.cfg.auto_switch) return
    const nowSec = this.nowSec()
    if (nowSec < this.codexRetryAt) return
    if (codexacc.isUnsavedCodexLogin()) {
      if (!this.codexUnsavedLogged) {
        this.codexUnsavedLogged = true
        this.log('info', t('log.codexUnsavedSkip'))
      }
      return
    }
    this.codexUnsavedLogged = false
    const curId = codexacc.currentCodexSlotId()
    if (!curId) return
    const th = thresholdsFromConfig(this.cfg)
    const procs = await this.codexProcs()
    const tops = codexTopLevel(procs, paths.codexHome(), paths.codexLoginDir())
    const d = decideCodex({
      usage: readCodexUsage(curId),
      thresholds: th,
      hasInteractive: tops.some((x) => x.kind === 'interactive'),
      autoSwitch: !!this.cfg.auto_switch,
      lastSwitchAt: this.codexLastSwitchAt,
      notifiedKey: this.codexNotifiedKey,
      now: nowSec
    })
    if (d.action === 'none') return
    const slots = codexacc.listCodexSlots()
    if (d.action === 'notify') {
      this.codexNotifiedKey = d.key
      const name = slots.find((s) => s.id === curId)?.name ?? ''
      this.notify(t('notify.codexThresholdTitle'), t('notify.codexThresholdBody', { name }))
      return
    }
    const next = pickNextCodex(slots, readCodexUsage, th, nowSec, curId)
    if (!next) {
      const reset = earliestCodexReset(slots, readCodexUsage, th, nowSec)
      const key = String(reset ?? 'none')
      if (key !== this.codexExhaustKey) {
        this.codexExhaustKey = key
        this.notify(
          t('notify.codexAllExhaustedTitle'),
          t('notify.codexAllExhaustedBody', { time: reset ? fmtTs(reset) : '-' })
        )
      }
      return
    }
    const reason = d.reason === 'limit' ? t('codex.reasonLimit') : t('codex.reasonThreshold')
    let res: Result
    try {
      res = await this.switchCodexAccount(next.id, { auto: true, continue: d.continue, reason })
    } catch (e) {
      res = fail(errMsg(e))
    }
    if (!res.ok) {
      this.codexRetryAt = nowSec + CODEX_RETRY_PAUSE_S
      this.log('warn', res.error)
    }
  }

  // ---- 新增 Codex 帳號流程 ----
  private setCodexLogin(v: CodexLoginView): void {
    this.codexLoginView = v
    this.requestPush()
  }

  codexStartLogin(): Promise<Result> {
    return this.guard(async () => {
      if (this.codexLoginCtx) return fail(t('err.codexLoginInProgress'), 'BUSY')
      await this.ensureCodexDetected()
      if (!this.codexPath) return fail(t('err.codexNotInstalled'), 'INVALID')
      this.clearCodexLoginDir()
      fs.mkdirSync(paths.codexLoginDir(), { recursive: true })
      const h = this.launchCodexLoginFn(paths.codexLoginDir())
      if (!h) {
        this.clearCodexLoginDir()
        return fail(t('err.codexLoginFailed'))
      }
      this.codexLoginCtx = { pid: h.pid, startedMs: this.now() }
      this.setCodexLogin({ state: 'waiting' })
      this.scheduleCodexLoginPoll()
      return ok
    })
  }

  private scheduleCodexLoginPoll(): void {
    if (this.codexLoginTimer) clearTimeout(this.codexLoginTimer)
    if (this.disposed) return
    this.codexLoginTimer = setTimeout(() => {
      void this.codexLoginTick().then(() => {
        if (this.codexLoginCtx) this.scheduleCodexLoginPoll()
      })
    }, CODEX_LOGIN_POLL_MS)
  }

  /** 結束登入流程：結束子程序樹與 login/ 下的 codex 程序，清空 login/。 */
  private async endCodexLogin(view: CodexLoginView): Promise<void> {
    const ctx = this.codexLoginCtx
    this.codexLoginCtx = null
    if (this.codexLoginTimer) clearTimeout(this.codexLoginTimer)
    this.codexLoginTimer = null
    if (ctx) {
      if (this.alive(ctx.pid)) {
        try {
          await this.cli.kill(ctx.pid)
        } catch {
          /* 忽略 */
        }
      }
      try {
        // 只殺實際位於 login 資料夾下的程序，不誤殺使用者在別處執行的 codex login
        const loginDir = paths.codexLoginDir().toLowerCase()
        const normDir = loginDir.replace(/\\/g, '/')
        for (const p of await this.cli.listProcesses()) {
          if (p.pid === ctx.pid) continue
          // cmdline 含執行檔路徑與參數，涵蓋「執行檔在 login 下」與「CODEX_HOME 參數在 login 下」
          const inDir = String(p.cmdline ?? '').toLowerCase().replace(/\\/g, '/').includes(normDir)
          if (inDir) await this.cli.kill(p.pid)
        }
      } catch {
        /* 忽略 */
      }
    }
    this.clearCodexLoginDir()
    this.setCodexLogin(view)
  }

  codexCancelLogin(): Promise<Result> {
    return this.guard(async () => {
      // 流程已結束（done／failed）時，「關閉」只把狀態清回 idle
      if (!this.codexLoginCtx) {
        if (this.codexLoginView.state !== 'idle') this.setCodexLogin({ state: 'idle' })
        return ok
      }
      await this.endCodexLogin({ state: 'idle' })
      return ok
    })
  }

  /** 登入流程檢查一次（每 2 秒；測試可直接呼叫）。 */
  async codexLoginTick(): Promise<void> {
    const ctx = this.codexLoginCtx
    if (!ctx || this.codexLoginBusy) return
    this.codexLoginBusy = true
    try {
      if (this.now() - ctx.startedMs > CODEX_LOGIN_TIMEOUT_MS) {
        await this.endCodexLogin({ state: 'failed', message: t('err.codexLoginTimeout') })
        return
      }
      const file = path.join(paths.codexLoginDir(), 'auth.json')
      const readAuth = (): Record<string, unknown> | null => {
        if (!fs.existsSync(file)) return null
        try {
          const j = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown
          return isObj(j) ? j : null
        } catch {
          return null // 可能還在寫入，下次再試
        }
      }
      let auth = readAuth()
      if (!auth && !this.alive(ctx.pid)) auth = readAuth() // 子程序結束前最後一次寫入
      if (auth) {
        if (!codexIdentity(auth)) {
          await this.endCodexLogin({ state: 'failed', message: t('err.codexLoginFailed') })
          return
        }
        const lock = this.codexLock()
        if (!lock) return // 下次再試
        let slot: codexacc.CodexSlot
        try {
          slot = codexacc.saveCodexAuthAsSlot(auth as import('../core/codexauth').CodexAuth)
        } catch (e) {
          lock.release()
          await this.endCodexLogin({ state: 'failed', message: errMsg(e) })
          return
        }
        lock.release()
        this.log('info', t('log.codexLoginSaved', { name: slot.name, email: slot.email }))
        await this.endCodexLogin({
          state: 'done',
          message: t('log.codexLoginSaved', { name: slot.name, email: slot.email })
        })
        this.afterCodexChange()
        return
      }
      if (!this.alive(ctx.pid)) {
        await this.endCodexLogin({ state: 'failed', message: t('err.codexLoginFailed') })
      }
    } finally {
      this.codexLoginBusy = false
    }
  }

  private buildCodexState(): Pick<
    AppState,
    | 'codexInstalled'
    | 'codexAuthState'
    | 'codexAccounts'
    | 'codexLogin'
    | 'codexCurrent'
    | 'codexQuerying'
    | 'codexModels'
  > {
    const nowSec = this.nowSec()
    let cur: string | null = null
    let authState: AppState['codexAuthState'] = 'none'
    try {
      const a = readCodexAuth()
      if (!a) authState = 'none'
      else if (a.auth_mode !== 'chatgpt') authState = 'not_chatgpt'
      else if (codexacc.isUnsavedCodexLogin()) authState = 'unsaved'
      else authState = 'ok'
      cur = codexacc.currentCodexSlotId()
    } catch {
      authState = 'broken'
    }
    let slots: codexacc.CodexSlot[] = []
    try {
      slots = codexacc.listCodexSlots()
    } catch {
      slots = []
    }
    const accountsView: CodexAccountView[] = slots.map((s) => {
      const u = readCodexUsage(s.id)
      return {
        id: s.id,
        name: s.name,
        email: s.email,
        plan: s.plan,
        active: s.id === cur,
        needs_login: !!s.needs_login,
        usage: u
          ? {
              ts: u.ts,
              fiveHour: u.five_hour
                ? { usedPercent: u.five_hour.used_percent, resetsAt: u.five_hour.resets_at }
                : null,
              weekly: u.weekly
                ? { usedPercent: u.weekly.used_percent, resetsAt: u.weekly.resets_at }
                : null,
              limitReached: u.limit_reached
            }
          : null,
        error: u?.error ?? null,
        error_kind: u?.error_kind ?? null,
        stale: codexIsStale(u, nowSec)
      }
    })
    const models: string[] = []
    try {
      const j = storage.readJson(paths.codexModelsCacheFile(), null)
      const list = isObj(j) && Array.isArray(j.models) ? j.models : []
      for (const m of list) {
        if (isObj(m) && m.visibility === 'list' && typeof m.slug === 'string') models.push(m.slug)
      }
    } catch {
      /* 讀不到就空 */
    }
    return {
      codexInstalled: this.codexPath !== null,
      codexAuthState: authState,
      codexAccounts: accountsView,
      codexLogin: { ...this.codexLoginView },
      codexCurrent: cur,
      codexQuerying: this.codexQuerying,
      codexModels: models
    }
  }

  // ---------- Copilot 帳號 ----------
  private copilotLock(): FileLock | null {
    return acquireFileLock(paths.copilotLockFile(), { staleMs: copilotacc.COPILOT_LOCK_STALE_MS })
  }

  private clearCopilotLoginDir(): void {
    try {
      fs.rmSync(paths.copilotLoginDir(), { recursive: true, force: true })
    } catch {
      /* 忽略 */
    }
  }

  /** 偵測 copilot 安裝與版本（結果快取，每 10 分鐘重新偵測；force 時立即重測）。 */
  async ensureCopilotDetected(force = false): Promise<void> {
    const n = this.now()
    if (!force && this.copilotDetectedAt !== null && n - this.copilotDetectedAt < COPILOT_DETECT_MS) return
    this.copilotDetectedAt = n
    try {
      this.copilotPath = await this.findCopilotFn()
      this.copilotVer = this.copilotPath ? await this.copilotVersionFn() : null
    } catch {
      this.copilotPath = null
      this.copilotVer = null
    }
    this.requestPush()
  }

  private scheduleCopilotPoll(delay: number): void {
    if (this.disposed) return
    this.copilotPollTimer = setTimeout(() => {
      void this.copilotPollOnce().finally(() =>
        this.scheduleCopilotPoll(Math.max(30, Number(this.cfg.usage_poll_seconds) || 120) * 1000)
      )
    }, delay)
  }

  /** 持鎖短暫執行同步寫入；取不到鎖回 false（略過該次寫入）。 */
  private withCopilotLockSync(fn: () => void): boolean {
    const lock = this.copilotLock()
    if (!lock) return false
    try {
      fn()
      return true
    } finally {
      lock.release()
    }
  }

  /** 查詢單一 Copilot slot 的額度並寫快取；401 時改用認證管理員的 token 重查。 */
  private async copilotQuerySlot(s0: copilotacc.CopilotSlot): Promise<void> {
    const fetchImpl = this.copilotFetchImpl ?? (globalThis.fetch as FetchLike)
    const prev = readCopilotUsage(s0.id)
    let r = await fetchCopilotUsage(s0.token, fetchImpl, this.nowSec())
    if (!r.ok && r.kind === 'auth') {
      let credToken: string | null = null
      try {
        credToken = await this.copilotCred.read(s0.host, s0.login)
      } catch {
        credToken = null // 讀不到就當作沒有 token
      }
      if (credToken && credToken !== s0.token) {
        const r2 = await fetchCopilotUsage(credToken, fetchImpl, this.nowSec())
        if (r2.ok) {
          const newToken = credToken
          // 持鎖後重讀 slot，slot 已被刪除就不寫
          this.withCopilotLockSync(() => {
            if (copilotacc.readCopilotSlot(s0.id)) copilotacc.writeCopilotSlotToken(s0.id, newToken)
          })
        }
        r = r2
      }
    }
    // 查詢期間 slot 可能被刪除：不再寫快取或 slot
    if (!copilotacc.readCopilotSlot(s0.id)) return
    if (r.ok) {
      writeCopilotUsage(s0.id, r.usage)
      const cur = copilotacc.readCopilotSlot(s0.id) ?? s0
      const planChanged = r.usage.plan !== null && r.usage.plan !== cur.plan
      if (cur.needs_login || planChanged) {
        this.withCopilotLockSync(() => {
          if (!copilotacc.readCopilotSlot(s0.id)) return
          if (cur.needs_login) copilotacc.setCopilotNeedsLogin(s0.id, false)
          if (planChanged) copilotacc.setCopilotSlotPlan(s0.id, r.usage.plan)
        })
      }
      return
    }
    if (r.kind === 'auth') {
      this.withCopilotLockSync(() => {
        if (copilotacc.readCopilotSlot(s0.id)) copilotacc.setCopilotNeedsLogin(s0.id, true)
      })
    }
    writeCopilotUsage(s0.id, copilotFailedUsage(prev, r.kind, r.status, this.nowSec()))
  }

  /** 查詢所有 Copilot 帳號的額度一次。未安裝或正在查詢時回傳 false。 */
  async copilotPollOnce(): Promise<boolean> {
    if (this.copilotQuerying || this.disposed) return false
    await this.ensureCopilotDetected()
    if (!this.copilotPath) return false
    this.copilotQuerying = true
    this.requestPush()
    try {
      for (const s0 of copilotacc.listCopilotSlots()) {
        if (this.disposed) break
        try {
          await this.copilotQuerySlot(s0)
        } catch (e) {
          this.log('warn', t('err.copilotUsageFailed', { detail: errMsg(e) }))
        }
      }
      return true
    } catch (e) {
      this.log('error', t('err.copilotUsageFailed', { detail: errMsg(e) }))
      return true
    } finally {
      this.copilotQuerying = false
      this.requestPush()
    }
  }

  copilotRefreshUsage(): Promise<Result> {
    return this.guard(async () => {
      await this.ensureCopilotDetected()
      if (!this.copilotPath) return fail(t('err.copilotNotInstalled'), 'INVALID')
      if (this.copilotQuerying) return ok
      await this.copilotPollOnce()
      return ok
    })
  }

  /** 持有 copilot.lock 執行一個手動操作；取不到鎖回 BUSY。 */
  private async withCopilotLock(fn: () => Promise<Result> | Result): Promise<Result> {
    const lock = this.copilotLock()
    if (!lock) return fail(t('err.copilotBusy'), 'BUSY')
    try {
      return await fn()
    } finally {
      lock.release()
    }
  }

  private afterCopilotChange(): void {
    this.requestPush()
    if (!this.pollDisabled && this.copilotPath) void this.copilotPollOnce()
  }

  copilotSaveCurrent(name?: string): Promise<Result> {
    return this.guard(async () => {
      const r = await this.withCopilotLock(async () => {
        let cfg: ReturnType<typeof readCopilotConfig>
        try {
          cfg = readCopilotConfig()
        } catch {
          return fail(t('err.copilotConfigBroken'), 'INVALID')
        }
        const user = cfg ? currentCopilotUser(cfg.data) : null
        if (!user) return fail(t('err.copilotNoLogin'), 'INVALID')
        if (user.host !== COPILOT_HOST) return fail(t('err.copilotHostUnsupported'), 'INVALID')
        let token: string | null = null
        try {
          token = await this.copilotCred.read(user.host, user.login)
        } catch {
          token = null
        }
        if (!token) return fail(t('err.copilotNoToken'), 'INVALID')
        const slot = copilotacc.saveCopilotSlot(
          { host: user.host, login: user.login, token },
          name ? String(name) : undefined
        )
        this.log('info', t('log.copilotLoginSaved', { name: slot.name, login: slot.login }))
        return ok
      })
      if (r.ok) this.afterCopilotChange()
      return r
    })
  }

  copilotRename(id: string, name: string): Promise<Result> {
    return this.guard(() =>
      this.withCopilotLock(() => {
        copilotacc.renameCopilot(id, String(name ?? ''))
        return ok
      })
    )
  }

  copilotDelete(id: string): Promise<Result> {
    return this.guard(() =>
      this.withCopilotLock(() => {
        const slot = copilotacc.listCopilotSlots().find((s) => s.id === id)
        if (!slot) return fail(t('err.copilotSlotMissing'), 'INVALID')
        if (copilotacc.currentCopilotSlotId() === id) return fail(t('err.copilotDeleteActive'), 'INVALID')
        copilotacc.deleteCopilot(id)
        this.requestPush()
        return ok
      })
    )
  }

  copilotSwitch(id: string): Promise<Result> {
    return this.guard(() => this.switchCopilotAccount(id, { auto: false, reason: 'manual' }))
  }

  /**
   * 切換 Copilot 帳號（手動與自動共用）。持有 copilot.lock 期間：結束互動式 copilot、
   * 補寫認證管理員、改 config.json；放鎖後才接續（注入 copilot --resume）。
   */
  private async switchCopilotAccount(
    id: string,
    o: { auto: boolean; reason: 'limit' | 'threshold' | 'manual' }
  ): Promise<Result> {
    if (this.copilotSwitching) return fail(t('err.copilotBusy'), 'BUSY')
    await this.ensureCopilotDetected()
    if (!this.copilotPath) return fail(t('err.copilotNotInstalled'), 'INVALID')
    const target = copilotacc.listCopilotSlots().find((s) => s.id === id)
    if (!target) return fail(t('err.copilotSlotMissing'), 'INVALID')
    const lock = this.copilotLock()
    if (!lock) return fail(t('err.copilotBusy'), 'BUSY')
    let released = false
    const release = (): void => {
      if (!released) {
        released = true
        lock.release()
      }
    }
    this.copilotSwitching = true
    try {
      let resume: Array<{
        pid: number
        shell: sessions.ProcInfo | null
        kind: sessions.ShellKind
        sessionId: string | null
        exe: string
      }> = []
      let abortResume: typeof resume = []
      let aborted = false
      let fromName = t('tray.unsaved')
      let switchErr: string | null = null
      try {
        try {
          readCopilotConfig()
        } catch {
          return fail(t('err.copilotConfigBroken'), 'INVALID')
        }
        const curId = copilotacc.currentCopilotSlotId()
        if (curId === id) return fail(t('err.alreadyActive'), 'INVALID')
        fromName = copilotacc.listCopilotSlots().find((s) => s.id === curId)?.name ?? fromName

        const procs = await this.cli.listProcesses()
        this.lastProcs = { at: this.now(), procs }
        const byPid = new Map(procs.map((p) => [p.pid, p]))
        const interactive = copilotTopLevel(procs).filter((x) => x.kind === 'interactive')
        resume = interactive.map((top) => {
          const shell = copilotShellOf(top.proc, byPid)
          return {
            pid: top.proc.pid,
            shell,
            kind: sessions.shellKindOf(shell?.name),
            sessionId: copilotSessionOf(top.pids),
            exe: copilotExeOf(top.proc) ?? (this.copilotPath as string)
          }
        })
        for (const top of interactive) {
          try {
            await this.cli.kill(top.proc.pid)
          } catch {
            /* 以存活檢查為準 */
          }
        }
        if (interactive.length && !(await this.waitCodexGone(interactive.map((x) => x.proc.pid)))) {
          this.log('warn', t('log.copilotSwitchAborted'))
          // 已確認結束的 copilot 用原帳號接續；仍存活的不處理
          abortResume = resume.filter((r) => !this.alive(r.pid))
          aborted = true
        } else {
          try {
            await this.copilotCred.ensure(target.host, target.login, target.token)
            copilotacc.switchCopilotConfig(id)
          } catch (e) {
            switchErr = errMsg(e)
          }
        }
      } finally {
        release()
      }

      const prompt =
        o.auto && o.reason === 'limit' && String(this.cfg.continue_prompt ?? '').trim()
          ? String(this.cfg.continue_prompt)
          : null

      if (aborted) {
        await this.resumeCopilot(abortResume, prompt)
        return fail(t('log.copilotSwitchAborted'), 'BUSY')
      }
      if (switchErr !== null) {
        // 互動式 copilot 可能已被結束：仍接續原帳號的 session，不讓使用者丟失工作
        this.log('error', switchErr)
        await this.resumeCopilot(resume, prompt)
        this.afterCopilotChange()
        return fail(switchErr)
      }

      this.copilotLastSwitchAt = Math.floor(this.nowSec())
      this.copilotExhaustKey = null
      this.copilotNotifiedKey = null
      const reasonText =
        o.reason === 'limit'
          ? t('copilot.reasonLimit')
          : o.reason === 'threshold'
            ? t('copilot.reasonThreshold')
            : t('copilot.reasonManual')
      if (o.auto) {
        this.log('info', t('log.copilotAutoSwitched', { from: fromName, to: target.name, reason: reasonText }))
        this.notify(
          t('notify.copilotAutoSwitchedTitle'),
          t('notify.copilotAutoSwitchedBody', { from: fromName, to: target.name, reason: reasonText })
        )
      } else {
        this.log('info', t('log.copilotSwitched', { from: fromName, to: target.name }))
      }
      await this.resumeCopilot(resume, prompt)
      this.afterCopilotChange()
      return ok
    } finally {
      this.copilotSwitching = false
      release()
    }
  }

  /** 切換後接續被結束的互動式 copilot：每個 shell 一次，優先注入原 shell，失敗或不能注入時開新分頁。 */
  private async resumeCopilot(
    targets: Array<{
      pid: number
      shell: sessions.ProcInfo | null
      kind: sessions.ShellKind
      sessionId: string | null
      exe: string
    }>,
    prompt: string | null
  ): Promise<void> {
    const seen = new Set<number>()
    for (const tg of targets) {
      if (tg.shell) {
        if (seen.has(tg.shell.pid)) continue
        seen.add(tg.shell.pid)
      }
      const where = t('common.where', { cwd: t('common.unknownFolder'), pid: tg.shell?.pid ?? tg.pid })
      let okInject = false
      if (tg.shell && (tg.kind === 'powershell' || tg.kind === 'cmd') && this.alive(tg.shell.pid)) {
        let line = copilotResumeLine(tg.exe, tg.kind, tg.sessionId, prompt)
        if (!line && prompt) line = copilotResumeLine(tg.exe, tg.kind, tg.sessionId, null)
        if (line) {
          await sleep(this.injectDelayMs)
          try {
            okInject = await this.cli.inject(tg.shell.pid, line)
          } catch {
            okInject = false
          }
          if (!okInject) this.log('warn', t('log.copilotResumeFailed', { where }))
        }
      }
      if (okInject) {
        this.log('info', t('log.copilotResumedInPlace', { where }))
        continue
      }
      try {
        this.launchCopilotResumeFn(tg.exe, copilotResumeArgs(tg.sessionId, prompt))
        this.log('info', t('log.copilotResumedNewWindow', { where }))
      } catch {
        /* 開不了分頁就只記 log */
      }
    }
  }

  /** Copilot 自動切換判斷（掛在 tick() 外層；自己的 try/catch 與重入旗標）。 */
  async copilotTick(): Promise<void> {
    if (this.copilotTicking || this.copilotSwitching || this.disposed) return
    this.copilotTicking = true
    try {
      await this.copilotTickInner()
    } catch (e) {
      this.log('error', t('log.pollFailed', { error: errMsg(e) }))
    } finally {
      this.copilotTicking = false
    }
  }

  private async copilotTickInner(): Promise<void> {
    if (!this.copilotPath || !this.cfg.auto_switch) return
    const nowSec = this.nowSec()
    if (nowSec < this.copilotRetryAt) return
    const curId = copilotacc.currentCopilotSlotId()
    if (!curId) return
    const th = thresholdsFromConfig(this.cfg)
    const procs = await this.codexProcs()
    const tops = copilotTopLevel(procs)
    const d = decideCopilot({
      usage: readCopilotUsage(curId),
      thresholds: th,
      hasInteractive: tops.some((x) => x.kind === 'interactive'),
      autoSwitch: !!this.cfg.auto_switch,
      lastSwitchAt: this.copilotLastSwitchAt,
      notifiedKey: this.copilotNotifiedKey,
      now: nowSec
    })
    if (d.action === 'none') return
    const slots = copilotacc.listCopilotSlots()
    if (d.action === 'notify') {
      this.copilotNotifiedKey = d.key
      const name = slots.find((s) => s.id === curId)?.name ?? ''
      this.notify(t('notify.copilotThresholdTitle'), t('notify.copilotThresholdBody', { name }))
      return
    }
    const next = pickNextCopilot(slots, readCopilotUsage, th, nowSec, curId)
    if (!next) {
      const reset = earliestCopilotReset(slots, readCopilotUsage, th, nowSec)
      const key = String(reset ?? 'none')
      if (key !== this.copilotExhaustKey) {
        this.copilotExhaustKey = key
        this.notify(
          t('notify.copilotAllExhaustedTitle'),
          t('notify.copilotAllExhaustedBody', { time: reset ? fmtTs(reset) : '-' })
        )
      }
      return
    }
    let res: Result
    try {
      res = await this.switchCopilotAccount(next.id, { auto: true, reason: d.reason })
    } catch (e) {
      res = fail(errMsg(e))
    }
    if (!res.ok) {
      this.copilotRetryAt = nowSec + COPILOT_RETRY_PAUSE_S
      this.log('warn', res.error)
    }
  }

  // ---- 新增 Copilot 帳號流程 ----
  private setCopilotLogin(v: CopilotLoginView): void {
    this.copilotLoginView = v
    this.requestPush()
  }

  copilotStartLogin(): Promise<Result> {
    return this.guard(async () => {
      if (this.copilotLoginCtx || this.copilotLoginStarting) {
        return fail(t('err.copilotLoginInProgress'), 'BUSY')
      }
      this.copilotLoginStarting = true // 同步設起來，避免第一個 await 期間重複啟動
      try {
        await this.ensureCopilotDetected()
        if (!this.copilotPath) return fail(t('err.copilotNotInstalled'), 'INVALID')
        this.clearCopilotLoginDir()
        fs.mkdirSync(paths.copilotLoginDir(), { recursive: true })
        const h = this.launchCopilotLoginFn(paths.copilotLoginDir())
        if (!h) {
          this.clearCopilotLoginDir()
          return fail(t('err.copilotLoginFailed'))
        }
        this.copilotLoginCtx = { pid: h.pid, startedMs: this.now() }
        this.setCopilotLogin({ state: 'waiting' })
        this.scheduleCopilotLoginPoll()
        return ok
      } finally {
        this.copilotLoginStarting = false
      }
    })
  }

  private scheduleCopilotLoginPoll(): void {
    if (this.copilotLoginTimer) clearTimeout(this.copilotLoginTimer)
    if (this.disposed) return
    this.copilotLoginTimer = setTimeout(() => {
      void this.copilotLoginTick().then(() => {
        if (this.copilotLoginCtx) this.scheduleCopilotLoginPoll()
      })
    }, COPILOT_LOGIN_POLL_MS)
  }

  /** 結束登入流程：pid 存活才結束子程序樹，清空 login/。 */
  private async endCopilotLogin(view: CopilotLoginView): Promise<void> {
    const ctx = this.copilotLoginCtx
    this.copilotLoginCtx = null
    if (this.copilotLoginTimer) clearTimeout(this.copilotLoginTimer)
    this.copilotLoginTimer = null
    if (ctx && this.alive(ctx.pid)) {
      try {
        await this.cli.kill(ctx.pid)
      } catch {
        /* 忽略 */
      }
    }
    this.clearCopilotLoginDir()
    this.setCopilotLogin(view)
  }

  copilotCancelLogin(): Promise<Result> {
    return this.guard(async () => {
      // 流程已結束（done／failed）時，「關閉」只把狀態清回 idle
      if (!this.copilotLoginCtx) {
        if (this.copilotLoginView.state !== 'idle') this.setCopilotLogin({ state: 'idle' })
        return ok
      }
      await this.endCopilotLogin({ state: 'idle' })
      return ok
    })
  }

  /** 登入流程檢查一次（每 2 秒；測試可直接呼叫）。 */
  async copilotLoginTick(): Promise<void> {
    const ctx = this.copilotLoginCtx
    if (!ctx || this.copilotLoginBusy) return
    this.copilotLoginBusy = true
    try {
      if (this.now() - ctx.startedMs > COPILOT_LOGIN_TIMEOUT_MS) {
        await this.endCopilotLogin({ state: 'failed', message: t('err.copilotLoginTimeout') })
        return
      }
      const file = path.join(paths.copilotLoginDir(), 'config.json')
      const readUser = (): { host: string; login: string } | null => {
        try {
          const cfg = readCopilotConfig(file)
          return cfg ? currentCopilotUser(cfg.data) : null
        } catch {
          return null // 壞檔視為尚未完成（可能還在寫入）
        }
      }
      let user = readUser()
      if (!user && !this.alive(ctx.pid)) user = readUser() // 子程序結束前最後一次寫入
      if (user) {
        if (user.host !== COPILOT_HOST) {
          await this.endCopilotLogin({ state: 'failed', message: t('err.copilotHostUnsupported') })
          return
        }
        // config 可能先於 token 寫入認證管理員：每次間隔重試，最多 5 次
        let token: string | null = null
        for (let i = 0; i <= COPILOT_TOKEN_RETRIES && !token; i++) {
          try {
            token = await this.copilotCred.read(user.host, user.login)
          } catch {
            token = null
          }
          if (this.copilotLoginCtx !== ctx) return // 已取消：不存檔、不改狀態
          if (!token && i < COPILOT_TOKEN_RETRIES) await sleep(this.copilotTokenRetryMs)
          if (this.copilotLoginCtx !== ctx) return
        }
        if (this.copilotLoginCtx !== ctx) return
        if (!token) {
          await this.endCopilotLogin({ state: 'failed', message: t('err.copilotLoginFailed') })
          return
        }
        const lock = this.copilotLock()
        if (!lock) return // 下次再試
        if (this.copilotLoginCtx !== ctx) {
          lock.release()
          return
        }
        let slot: copilotacc.CopilotSlot
        try {
          slot = copilotacc.saveCopilotSlot({ host: user.host, login: user.login, token })
        } catch (e) {
          lock.release()
          await this.endCopilotLogin({ state: 'failed', message: errMsg(e) })
          return
        }
        lock.release()
        try {
          await this.copilotQuerySlot(slot)
        } catch {
          /* 額度之後由輪詢補上 */
        }
        if (this.copilotLoginCtx !== ctx) return
        const msg = t('log.copilotLoginSaved', { name: slot.name, login: slot.login })
        this.log('info', msg)
        await this.endCopilotLogin({ state: 'done', message: msg })
        return
      }
      if (!this.alive(ctx.pid)) {
        await this.endCopilotLogin({ state: 'failed', message: t('err.copilotLoginFailed') })
      }
    } finally {
      this.copilotLoginBusy = false
    }
  }

  private buildCopilotState(): Pick<
    AppState,
    | 'copilotInstalled'
    | 'copilotVersion'
    | 'copilotAuthState'
    | 'copilotAccounts'
    | 'copilotLogin'
    | 'copilotCurrent'
    | 'copilotQuerying'
    | 'copilotModels'
  > {
    const nowSec = this.nowSec()
    let cur: string | null = null
    let authState: AppState['copilotAuthState'] = 'none'
    try {
      authState = copilotacc.copilotAuthState()
      cur = copilotacc.currentCopilotSlotId()
    } catch {
      authState = 'broken'
    }
    let slots: copilotacc.CopilotSlot[] = []
    try {
      slots = copilotacc.listCopilotSlots()
    } catch {
      slots = []
    }
    const accountsView: CopilotAccountView[] = slots.map((s) => {
      const u = readCopilotUsage(s.id)
      return {
        id: s.id,
        name: s.name,
        login: s.login,
        plan: u?.plan ?? s.plan,
        active: s.id === cur,
        needs_login: !!s.needs_login,
        usage: u
          ? {
              ts: u.ts,
              plan: u.plan,
              sku: u.sku,
              premium: u.premium
                ? {
                    entitlement: u.premium.entitlement,
                    remaining: u.premium.remaining,
                    usedPercent: u.premium.used_percent,
                    unlimited: u.premium.unlimited,
                    overagePermitted: u.premium.overage_permitted
                  }
                : null,
              resetsAt: u.resets_at,
              limitReached: u.limit_reached,
              error: u.error,
              errorKind: u.error_kind ?? null
            }
          : null,
        stale: copilotIsStale(u, nowSec),
        error: u?.error ?? null,
        error_kind: u?.error_kind ?? null
      }
    })
    return {
      copilotInstalled: this.copilotPath !== null,
      copilotVersion: this.copilotVer,
      copilotAuthState: authState,
      copilotAccounts: accountsView,
      copilotLogin: { ...this.copilotLoginView },
      copilotCurrent: cur,
      copilotQuerying: this.copilotQuerying,
      copilotModels: ['auto']
    }
  }

  // ---------- agy 帳號 ----------
  private agyLock(): FileLock | null {
    return acquireFileLock(paths.agyLockFile(), { staleMs: AGY_LOCK_STALE_MS })
  }

  private async isAgyRunning(): Promise<boolean> {
    const procs = await this.cli.listProcesses()
    return procs.some((p) => /^agy(\.exe)?$/i.test(String(p.name)))
  }

  /** 讀取目前 agy 登入並更新快取（email、對應 slot、token 到期）。讀取失敗保留舊值。 */
  private async refreshAgyCurrent(): Promise<AgyCred | null> {
    let cur: AgyCred | null = null
    try {
      cur = await this.agyOps.read()
    } catch (e) {
      this.log('warn', t('log.agyReadFailed', { error: errMsg(e) }))
      return null
    }
    if (!cur) {
      this.agyCur = { email: null, slotId: null, expiryMs: null }
    } else {
      const p = parseBlob(cur.blob)
      const slot = p.email ? agyacc.listAgySlots().find((x) => x.email === p.email) : undefined
      this.agyCur = { email: p.email, slotId: slot?.id ?? null, expiryMs: p.expiryMs }
    }
    this.requestPush()
    return cur
  }

  /** 啟動時：若上次新增帳號流程中途結束留下 login-backup，認證管理員為空就還原，否則只刪檔。 */
  async restoreAgyLoginBackup(): Promise<void> {
    const file = paths.agyLoginBackupFile()
    if (!fs.existsSync(file)) return
    if (agyDispatchRunning()) return
    const lock = this.agyLock()
    if (!lock) return // 派工或另一個程序使用中，下次再處理
    if (agyDispatchRunning()) {
      lock.release()
      this.log('warn', t('log.agyDispatchSkipRestore'))
      return
    }
    try {
      const rec = storage.readJson(file, null)
      const valid = isObj(rec) && typeof rec.blob === 'string' && rec.blob !== ''
      let cur: AgyCred | null
      try {
        cur = await this.agyOps.read()
      } catch (e) {
        this.log('warn', t('log.agyReadFailedNoRestore', { error: errMsg(e) }))
        return
      }
      if (isObj(rec) && valid && !cur) {
        await this.agyOps.write({
          user: typeof rec.user === 'string' ? rec.user : '',
          blob: rec.blob as string
        })
        this.log('info', t('log.agyRestored'))
      } else {
        this.log('info', t('log.agyBackupExpired'))
      }
      fs.rmSync(file, { force: true })
    } catch (e) {
      this.log('error', t('log.agyRestoreBackupFailed', { error: errMsg(e) }))
    } finally {
      lock.release()
      await this.refreshAgyCurrent()
    }
  }

  private scheduleAgyPoll(delay: number): void {
    if (this.disposed) return
    this.agyPollTimer = setTimeout(() => {
      void this.agyPollOnce().finally(() => this.scheduleAgyPoll(AGY_POLL_MS))
    }, delay)
  }

  private async agyVersion(): Promise<string> {
    if (!this.agyVersionCache) {
      try {
        this.agyVersionCache = (await this.agyVersionFn()) || AGY_DEFAULT_VERSION
      } catch {
        this.agyVersionCache = AGY_DEFAULT_VERSION
      }
    }
    return this.agyVersionCache
  }

  /**
   * 查詢所有 agy 帳號的額度一次。不 refresh token；token 過期者不查（保留舊快取）。
   * 查詢前在持有 agy 鎖時 syncCurrentAgyBack；取不到鎖就跳過 syncBack，仍查額度。回傳是否有執行。
   */
  async agyPollOnce(): Promise<boolean> {
    if (this.agyQuerying || this.disposed) return false
    this.agyQuerying = true
    this.requestPush()
    try {
      if (!this.agyLoginCtx) {
        const lock = this.agyLock()
        if (lock) {
          try {
            await agyacc.syncCurrentAgyBack(this.agyOps)
          } catch (e) {
            this.log('warn', t('log.agySyncFailed', { error: errMsg(e) }))
          } finally {
            lock.release()
          }
        }
      }
      const cur = await this.refreshAgyCurrent()
      const fetchImpl = this.agyFetchImpl ?? (globalThis.fetch as FetchLike)
      const version = await this.agyVersion()
      for (const slot of agyacc.listAgySlots()) {
        const active = !!cur && this.agyCur?.slotId === slot.id
        const blob = active && cur ? cur.blob : slot.blob
        const p = parseBlob(blob)
        if (!p.accessToken || p.expiryMs === null || p.expiryMs <= this.now() + AGY_TOKEN_MARGIN_MS)
          continue
        const q = await fetchAgyQuota(p.accessToken, version, fetchImpl)
        try {
          if (q.error) {
            // 失敗時保留舊的額度資料與時間，只更新錯誤訊息
            const old = readAgyQuota(slot.id)
            writeAgyQuota(slot.id, old ? { ...old, error: q.error } : q)
          } else {
            writeAgyQuota(slot.id, q)
          }
        } catch (e) {
          this.log('warn', t('log.agyQuotaSaveFailed', { error: errMsg(e) }))
        }
      }
      return true
    } catch (e) {
      this.log('error', t('log.agyQuotaQueryFailed', { error: errMsg(e) }))
      return true
    } finally {
      this.agyQuerying = false
      this.requestPush()
    }
  }

  agyRefreshQuota(): Promise<Result> {
    return this.guard(async () => {
      if (this.pollDisabled) return fail(t('err.agyQuotaDisabled'), 'INVALID')
      if (this.agyQuerying) return fail(t('err.agyQuotaBusy'), 'BUSY')
      await this.agyPollOnce()
      return ok
    })
  }

  /** 在持有 agy 鎖時執行一個 agy 帳號操作。 */
  private async withAgyLock(fn: () => Promise<Result>): Promise<Result> {
    if (this.agyLoginCtx) return fail(t('err.agyAddInProgress'), 'BUSY')
    if (this.agyBusyOp) return fail(t('err.agyOpBusy'), 'BUSY')
    const lock = this.agyLock()
    if (!lock) return fail(agyBusyMsg(), 'BUSY')
    this.agyBusyOp = true
    try {
      return await fn()
    } finally {
      this.agyBusyOp = false
      lock.release()
    }
  }

  private afterAgyChange(): void {
    this.refreshRoutingSetupCache()
    void this.refreshAgyCurrent().then(() => {
      if (!this.pollDisabled) void this.agyPollOnce()
    })
  }

  agySaveCurrent(name: string): Promise<Result> {
    return this.guard(() =>
      this.withAgyLock(async () => {
        const slot = await agyacc.saveCurrentAgy(this.agyOps, String(name ?? ''))
        this.log('info', t('log.agySaved', { name: slot.name, email: slot.email }))
        this.afterAgyChange()
        return ok
      })
    )
  }

  agySwitch(id: string): Promise<Result> {
    return this.guard(() =>
      this.withAgyLock(async () => {
        const target = agyacc.listAgySlots().find((s) => s.id === id)
        if (!target) return fail(t('err.agyAccountNotFound'), 'INVALID')
        if (agyDispatchRunning()) {
          return fail(t('err.agyDispatchBusy'), 'BUSY')
        }
        try {
          await agyacc.switchAgy(this.agyOps, id, () => this.isAgyRunning())
        } catch (e) {
          if (e instanceof agyacc.AgyBusyError) return fail(t('err.agyCloseBeforeSwitch'), 'BUSY')
          throw e
        }
        this.log('info', t('log.agySwitched', { name: target.name }))
        this.afterAgyChange()
        return ok
      })
    )
  }

  agyRename(id: string, name: string): Promise<Result> {
    return this.guard(async () => {
      await agyacc.renameAgy(id, String(name ?? ''))
      return ok
    })
  }

  agyDelete(id: string): Promise<Result> {
    return this.guard(async () => {
      const slot = agyacc.listAgySlots().find((s) => s.id === id)
      if (!slot) return fail(t('err.agyAccountNotFound'), 'INVALID')
      await agyacc.deleteAgy(id)
      try {
        fs.rmSync(path.join(paths.agyQuotaDir(), `${id}.json`), { force: true })
      } catch {
        /* 忽略 */
      }
      this.log('info', t('log.agyDeleted', { name: slot.name }))
      this.refreshRoutingSetupCache()
      await this.refreshAgyCurrent()
      return ok
    })
  }

  // ---- 新增 agy 帳號流程（規格 A 與 R-1） ----
  private setAgyLogin(v: AgyLoginView): void {
    this.agyLoginView = v
    this.requestPush()
  }

  /** 正常結束或取消：清計時器、刪 backup 檔、放鎖。 */
  private endAgyLogin(): void {
    const ctx = this.agyLoginCtx
    this.agyLoginCtx = null
    if (this.agyLoginTimer) clearTimeout(this.agyLoginTimer)
    this.agyLoginTimer = null
    try {
      fs.rmSync(paths.agyLoginBackupFile(), { force: true })
    } catch {
      /* 忽略 */
    }
    ctx?.lock.release()
  }

  agyStartLogin(): Promise<Result> {
    return this.guard(async () => {
      if (this.agyLoginCtx || this.agyBusyOp) return fail(t('err.agyLoginInProgress'), 'BUSY')
      if (agyDispatchRunning()) return fail(t('err.agyDispatchBusy'), 'BUSY')
      if (await this.isAgyRunning()) return fail(t('err.agyCloseAll'), 'BUSY')
      const lock = this.agyLock()
      if (!lock) return fail(agyBusyMsg(), 'BUSY')
      if (agyDispatchRunning()) {
        lock.release()
        return fail(t('err.agyDispatchBusy'), 'BUSY')
      }
      let backup: AgyCred | null = null
      try {
        backup = await this.agyOps.read()
        if (backup) {
          const email = parseBlob(backup.blob).email
          if (email) {
            if (agyacc.listAgySlots().some((s) => s.email === email)) {
              await agyacc.syncCurrentAgyBack(this.agyOps)
            } else {
              await agyacc.saveCurrentAgy(this.agyOps, email.split('@')[0])
            }
          }
          storage.writeJsonAtomic(paths.agyLoginBackupFile(), {
            user: backup.user,
            blob: backup.blob,
            started_at: Math.floor(this.nowSec())
          })
        }
        await this.agyOps.remove()
        this.launchAgyLoginFn()
      } catch (e) {
        // 可能已移除登入但無法開啟 agy：還原
        let restoreFailed = false
        try {
          if (backup && !(await this.agyOps.read())) await this.agyOps.write(backup)
        } catch {
          restoreFailed = true
        }
        if (!restoreFailed) {
          try {
            fs.rmSync(paths.agyLoginBackupFile(), { force: true })
          } catch {
            /* 忽略 */
          }
        }
        lock.release()
        const msg = t(restoreFailed ? 'agy.startAddFailedBackup' : 'agy.startAddFailed', { error: errMsg(e) })
        this.setAgyLogin({ state: 'error', email: null, message: msg })
        await this.refreshAgyCurrent()
        return fail(msg)
      }
      this.agyLoginCtx = {
        backup,
        lock,
        startedMs: this.now(),
        sawAgy: false,
        noAgyCount: 0,
        detected: null
      }
      this.agyCur = { email: null, slotId: null, expiryMs: null }
      this.setAgyLogin({ state: 'waiting', email: null, message: t('agy.loginPrompt') })
      this.log('info', t('log.agyAddStarted'))
      this.scheduleAgyLoginPoll()
      return ok
    })
  }

  private scheduleAgyLoginPoll(): void {
    if (this.agyLoginTimer) clearTimeout(this.agyLoginTimer)
    if (this.disposed) return
    this.agyLoginTimer = setTimeout(() => {
      void this.agyLoginTick().then(() => {
        if (this.agyLoginCtx) this.scheduleAgyLoginPoll()
      })
    }, AGY_LOGIN_POLL_MS)
  }

  /** 登入流程輪詢一次（每 2 秒由計時器呼叫；測試可直接呼叫）。 */
  async agyLoginTick(): Promise<void> {
    const ctx = this.agyLoginCtx
    if (!ctx || this.agyLoginBusy) return
    this.agyLoginBusy = true
    try {
      if (this.now() - ctx.startedMs > AGY_LOGIN_TIMEOUT_MS) {
        await this.abortAgyLogin(t('agy.loginTimeout'))
        return
      }
      let running = false
      try {
        running = await this.isAgyRunning()
      } catch {
        return
      }
      if (running) {
        ctx.sawAgy = true
        ctx.noAgyCount = 0
      } else if (ctx.sawAgy) {
        ctx.noAgyCount++
      }
      let cur: AgyCred | null = null
      try {
        cur = await this.agyOps.read()
      } catch {
        return // 暫時讀不到，下次再試
      }
      const email = cur ? parseBlob(cur.blob).email : null
      if (email && (!ctx.detected || ctx.detected.email !== email)) {
        ctx.detected = { email }
        this.setAgyLogin({
          state: 'signed_in',
          email,
          message: t('agy.loggedIn', { email })
        })
      }
      if (ctx.sawAgy && ctx.noAgyCount >= 2) await this.finishAgyLogin()
    } finally {
      this.agyLoginBusy = false
    }
  }

  /** 結束流程：有新登入就先存成 slot，確認存檔成功才還原 backup；沒有新登入則只還原。 */
  private async finishAgyLogin(): Promise<Result> {
    const ctx = this.agyLoginCtx
    if (!ctx) return fail(t('err.agyNoLoginInProgress'), 'INVALID')
    let cur: AgyCred | null = null
    try {
      cur = await this.agyOps.read()
    } catch (e) {
      this.log('warn', t('log.agyReadFailed', { error: errMsg(e) }))
      return fail(t('err.agyReadRetry'))
    }
    const email = cur ? parseBlob(cur.blob).email : null
    if (!email) {
      await this.abortAgyLogin(t('agy.notDetectedAborted'))
      return fail(t('err.agyNotDetected'), 'INVALID')
    }
    let slot: agyacc.AgySlot
    try {
      slot = await agyacc.saveCurrentAgy(this.agyOps, email.split('@')[0])
    } catch (e) {
      this.setAgyLogin({
        state: 'error',
        email,
        message: t('agy.saveNewFailedMsg', { error: errMsg(e) })
      })
      this.log('error', t('log.agySaveNewFailed', { error: errMsg(e) }))
      this.endAgyLogin()
      return fail(t('err.agySaveNewFailed', { error: errMsg(e) }))
    }
    let restored = ''
    if (ctx.backup) {
      try {
        await this.agyOps.write(ctx.backup)
        restored = t('agy.noteRestoredSuffix')
      } catch (e) {
        restored = t('agy.noteRestoreFailedSuffix')
        this.log('error', t('log.agyRestoreLoginFailed', { error: errMsg(e) }))
      }
    }
    this.endAgyLogin()
    this.setAgyLogin({
      state: 'done',
      email,
      message: t('agy.added', { name: slot.name, email, note: restored })
    })
    this.log('info', t('log.agyAdded', { name: slot.name, email, note: restored }))
    this.afterAgyChange()
    return ok
  }

  /** 登入失敗、逾時或取消：認證管理員為空（或內容無法辨識）且有 backup 時還原。 */
  private async abortAgyLogin(message: string): Promise<void> {
    const ctx = this.agyLoginCtx
    if (!ctx) return
    let note = message
    let keepBackup = false
    if (ctx.backup) {
      try {
        const cur = await this.agyOps.read()
        if (!cur || !parseBlob(cur.blob).email) {
          await this.agyOps.write(ctx.backup)
          note += t('agy.noteRestored')
        }
      } catch (e) {
        keepBackup = true
        note += t('agy.noteRestoreFailed')
        this.log('error', t('log.agyRestoreLoginFailed', { error: errMsg(e) }))
      }
    }
    if (keepBackup) {
      this.agyLoginCtx = null
      if (this.agyLoginTimer) clearTimeout(this.agyLoginTimer)
      this.agyLoginTimer = null
      ctx.lock.release()
    } else {
      this.endAgyLogin()
    }
    this.setAgyLogin({ state: 'error', email: null, message: note })
    this.log('warn', note)
    this.afterAgyChange()
  }

  agyCancelLogin(): Promise<Result> {
    return this.guard(async () => {
      if (this.agyLoginCtx) await this.abortAgyLogin(t('agy.addCancelled'))
      this.setAgyLogin({ state: 'idle', email: null, message: null })
      return ok
    })
  }

  /** 使用者按「完成」：已偵測到新登入時不等 agy 視窗關閉。 */
  agyFinishLogin(): Promise<Result> {
    return this.guard(async () => {
      if (!this.agyLoginCtx?.detected) return fail(t('err.agyNotYetDetected'), 'INVALID')
      return this.finishAgyLogin()
    })
  }

  // ---------- 模型分工 ----------
  private refreshRoutingSetupCache(): void {
    const nodeFound = this.findNodeFn() !== null
    const dispatcherInstalled = fs.existsSync(path.join(paths.binDir(), 'switcher-run.cjs'))
    const agyInstalled = this.findAgyFn() !== null
    const bundled = this.readBundledSkillFn()
    const skill = skillsetup.skillStatus(bundled)
    const skillPath = skillsetup.skillTargetPath()
    this.routingSetupCache = {
      nodeFound,
      dispatcherInstalled,
      agyInstalled,
      skill,
      skillPath
    }
  }

  private getRoutingSetup(agyAccountsCount: number): RoutingSetupState {
    if (!this.routingSetupCache) {
      this.refreshRoutingSetupCache()
    }
    return {
      ...this.routingSetupCache!,
      agyAccounts: agyAccountsCount
    }
  }

  checkRoutingSetup(): Promise<Result> {
    return this.guard(() => {
      this.nodeCache = null
      try {
        this.ensureScripts()
      } catch (e) {
        this.log('warn', t('log.scriptsInstallFailed', { error: errMsg(e) }))
      }
      this.refreshRoutingSetupCache()
      this.requestPush()
      return ok
    })
  }

  installSkill(overwrite: boolean): Promise<Result> {
    return this.guard(() => {
      const bundled = this.readBundledSkillFn()
      if (bundled === null) {
        return fail(t('err.skillUnavailable'), 'UNAVAILABLE')
      }
      const res = skillsetup.installSkill(bundled, overwrite)
      if (res === 'exists') {
        return fail(t('err.skillExists'), 'EXISTS')
      }
      this.log('info', t('log.skillInstalled', { path: skillsetup.skillTargetPath() }))
      this.refreshRoutingSetupCache()
      return ok
    })
  }

  uninstallSkill(): Promise<Result> {
    return this.guard(() => {
      skillsetup.uninstallSkill()
      this.log('info', t('log.skillRemoved'))
      this.refreshRoutingSetupCache()
      return ok
    })
  }

  setRouting(r: Routing): Promise<Result> {
    return this.guard(() => {
      try {
        routingMod.saveRouting(r)
      } catch (e) {
        if (e instanceof routingMod.RoutingError) return fail(e.message, 'INVALID')
        throw e
      }
      this.log('info', t('log.routingSaved'))
      return ok
    })
  }

  // ---------- 自動更新 ----------
  /** 是否該排程檢查：有注入 fetch、設定開啟、未停用輪詢、非截圖模式。 */
  private canScheduleUpdate(): boolean {
    return (
      !this.disposed &&
      !!this.updateFetch &&
      !!this.cfg.update_check &&
      !this.pollDisabled &&
      !envVar('SCREENSHOT')
    )
  }

  private scheduleUpdateCheck(delay: number): void {
    if (this.updateTimer) {
      clearTimeout(this.updateTimer)
      this.updateTimer = null
    }
    if (!this.canScheduleUpdate()) return
    this.updateTimer = setTimeout(() => {
      this.updateTimer = null
      if (!this.canScheduleUpdate()) return
      void this.checkUpdate().finally(() => this.scheduleUpdateCheck(UPDATE_EVERY_MS))
    }, delay)
  }

  private buildUpdateView(): UpdateView {
    const l = this.updateLatest
    return {
      current: this.appVersion,
      latest: l
        ? {
            version: l.version,
            tag: l.tag,
            htmlUrl: l.htmlUrl,
            notes: l.notes,
            publishedAt: l.publishedAt,
            assetName: l.asset.name,
            size: l.asset.size,
            hasHash: !!l.asset.sha256
          }
        : null,
      available: this.updateAvailable,
      checking: this.updateChecking,
      checkedAt: this.updateCheckedAt,
      error: this.updateError,
      download: { ...this.updateDl },
      canApply: !!this.portableExe
    }
  }

  /** 清理 updates/：一律刪 *.part；keepName 不是 null 時，也刪不是它的 exe（R-5）。 */
  private cleanupUpdates(keepName: string | null): void {
    try {
      const dir = paths.updatesDir()
      for (const name of fs.readdirSync(dir)) {
        const lower = name.toLowerCase()
        const isPart = lower.endsWith('.part')
        const isExe = lower.endsWith('.exe')
        if (!isPart && !(isExe && keepName !== null && name !== keepName)) continue
        try {
          fs.rmSync(path.join(dir, name), { force: true })
        } catch {
          /* 被占用時下次再刪 */
        }
      }
    } catch {
      /* 目錄不存在 */
    }
  }

  /** 已存在的更新檔是否與資產相符：大小、MZ 檔頭，有雜湊時再驗 SHA-256。 */
  private async updateFileMatches(file: string, asset: UpdateRelease['asset']): Promise<boolean> {
    try {
      const st = fs.statSync(file)
      if (!st.isFile() || st.size !== asset.size) return false
      const fd = fs.openSync(file, 'r')
      try {
        const head = Buffer.alloc(2)
        fs.readSync(fd, head, 0, 2, 0)
        if (head.toString('latin1') !== 'MZ') return false
      } finally {
        fs.closeSync(fd)
      }
      if (!asset.sha256) return true
      const h = crypto.createHash('sha256')
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(file)
        rs.on('data', (c) => h.update(c))
        rs.on('error', reject)
        rs.on('end', () => resolve())
      })
      return h.digest('hex') === asset.sha256.toLowerCase()
    } catch {
      return false
    }
  }

  checkUpdate(): Promise<Result> {
    return this.guard(async () => {
      if (!this.updateFetch) return fail(t('update.unavailable'), 'UNAVAILABLE')
      if (this.updateChecking) return fail(t('update.checkBusy'), 'BUSY')
      this.updateChecking = true
      this.requestPush()
      try {
        const r = await updater.checkForUpdate(
          this.updateFetch,
          this.appVersion,
          !!this.cfg.update_include_prerelease
        )
        this.updateLatest = r.latest
        this.updateAvailable = r.available
        this.updateError = null
        await this.afterUpdateCheck()
      } catch (e) {
        this.updateError = errMsg(e)
        this.log('warn', t('log.updateCheckFailed', { error: errMsg(e) }))
      } finally {
        this.updateChecking = false
        this.updateCheckedAt = Math.floor(this.nowSec())
      }
      return ok
    })
  }

  /** 檢查成功後：通知（每版一次）、清理、還原 ready、狀態機（R-5、R-8）。 */
  private async afterUpdateCheck(): Promise<void> {
    const latest = this.updateLatest
    const avail = this.updateAvailable && !!latest
    if (avail && latest && latest.version !== this.cfg.update_notified_version) {
      this.log('info', t('log.updateFound', { version: latest.version }))
      try {
        this.notify(t('update.notifyTitle'), t('update.notifyBody', { version: latest.version }))
      } catch {
        /* 通知失敗不影響流程 */
      }
      try {
        const next = { ...this.cfg, update_notified_version: latest.version }
        config.save(next)
        this.cfg = next
      } catch {
        /* 寫不進去下次再通知 */
      }
    }
    // 下載中不動（完成後再用新的 latest 重新比對）
    if (this.updateDl.state === 'downloading') return
    const keep = avail && latest ? latest.asset.name : null
    // ready 的檔案若不是目前 latest 的資產 → 回到 idle
    if (
      this.updateDl.state === 'ready' &&
      (!this.updateFile || path.basename(this.updateFile) !== keep)
    ) {
      this.updateDl = { state: 'idle', received: 0, total: 0, error: null }
      this.updateFile = null
    }
    this.cleanupUpdates(keep)
    // 啟動後第一次檢查：updates/ 已有完整的檔案就直接視為已下載
    if (!this.updateRestoreTried) {
      this.updateRestoreTried = true
      if (avail && latest && this.updateDl.state === 'idle') {
        const file = path.join(paths.updatesDir(), latest.asset.name)
        if (fs.existsSync(file) && (await this.updateFileMatches(file, latest.asset))) {
          this.updateFile = file
          this.updateDl = {
            state: 'ready',
            received: latest.asset.size,
            total: latest.asset.size,
            error: null
          }
        }
      }
    }
  }

  downloadUpdate(): Promise<Result> {
    return this.guard(async () => {
      const release = this.updateLatest
      if (!this.updateFetch) return fail(t('update.unavailable'), 'UNAVAILABLE')
      if (!release || !this.updateAvailable) return fail(t('update.noUpdate'), 'INVALID')
      if (this.updateDl.state === 'downloading') return fail(t('update.downloadBusy'), 'BUSY')
      if (this.updateDl.state === 'ready') return ok
      this.cleanupUpdates(release.asset.name)
      this.updateDl = { state: 'downloading', received: 0, total: release.asset.size, error: null }
      this.updateLastProgressMs = 0
      this.log('info', t('log.updateDownloadStarted', { name: release.asset.name }))
      this.requestPush()
      try {
        const file = await updater.downloadAsset(
          this.updateFetch,
          release.asset,
          paths.updatesDir(),
          (received: number, total: number) => {
            this.updateDl = {
              ...this.updateDl,
              received,
              total: total > 0 ? total : this.updateDl.total
            }
            const nowMs = this.now()
            if (nowMs - this.updateLastProgressMs >= UPDATE_PROGRESS_MS) {
              this.updateLastProgressMs = nowMs
              this.requestPush()
            }
          }
        )
        const cur = this.updateLatest
        if (!cur || !this.updateAvailable || cur.asset.name !== release.asset.name) {
          // 下載期間出現更新的版本：這個檔案不再適用
          this.updateDl = { state: 'idle', received: 0, total: 0, error: null }
          this.updateFile = null
          this.log('warn', t('log.updateStale'))
          this.cleanupUpdates(cur && this.updateAvailable ? cur.asset.name : null)
          return ok
        }
        this.updateFile = file
        this.updateDl = {
          state: 'ready',
          received: release.asset.size,
          total: release.asset.size,
          error: null
        }
        this.log('info', t('log.updateDownloaded', { name: release.asset.name }))
        return ok
      } catch (e) {
        this.updateFile = null
        this.updateDl = { state: 'error', received: 0, total: 0, error: errMsg(e) }
        this.log('warn', t('log.updateDownloadFailed', { error: errMsg(e) }))
        return fail(errMsg(e))
      }
    })
  }

  applyUpdate(): Promise<Result> {
    return this.guard(async () => {
      const latest = this.updateLatest
      if (!this.portableExe) return fail(t('update.cannotApply'), 'UNAVAILABLE')
      if (this.updateDl.state === 'downloading') return fail(t('update.downloadBusy'), 'BUSY')
      if (this.updateDl.state !== 'ready' || !this.updateFile || !latest) {
        return fail(t('update.notReady'), 'INVALID')
      }
      if (this.switching) return fail(t('update.busySwitching'), 'BUSY')
      if (!this.spawnDetachedFn || !this.quitAppFn) {
        return fail(t('update.unavailable'), 'UNAVAILABLE')
      }
      if (!fs.existsSync(this.updateFile)) {
        this.updateDl = { state: 'idle', received: 0, total: 0, error: null }
        this.updateFile = null
        return fail(t('update.fileMissing'), 'INVALID')
      }
      this.ensureScripts()
      const script = path.join(paths.binDir(), 'update.ps1')
      if (!fs.existsSync(script)) return fail(t('update.scriptMissing'), 'UNAVAILABLE')
      const logFile = path.join(paths.updatesDir(), 'update.log')
      try {
        fs.mkdirSync(paths.updatesDir(), { recursive: true })
        fs.appendFileSync(
          logFile,
          `[${new Date(this.now()).toISOString()}] ` +
            t('log.updateApplyLine', {
              from: this.appVersion,
              to: latest.version,
              target: path.basename(this.portableExe),
              file: path.basename(this.updateFile)
            }) +
            '\n'
        )
      } catch {
        /* log 寫不進去不阻擋更新 */
      }
      const waitPids = [...new Set([process.pid, process.ppid])].filter(
        (n) => Number.isInteger(n) && n > 0
      )
      try {
        // 等子程序確實啟動（spawn 事件）才結束本程式；失敗就保留程式
        const started = await this.spawnDetachedFn(
          'powershell.exe',
          updater.buildApplyArgs({
            scriptPath: script,
            waitPids,
            target: this.portableExe,
            newFile: this.updateFile,
            logFile
          })
        )
        if (started === false) {
          return fail(t('update.applyFailed', { error: 'spawn returned false' }))
        }
      } catch (e) {
        return fail(t('update.applyFailed', { error: errMsg(e) }))
      }
      this.log(
        'info',
        t('log.updateApplying', {
          from: this.appVersion,
          to: latest.version,
          name: path.basename(this.updateFile)
        })
      )
      this.quitAppFn()
      return ok
    })
  }

  /** 只開最新 release 的頁面；網址必須是 https://github.com/<repo>/ 底下（R-7）。 */
  openReleasePage(): Promise<Result> {
    return this.guard(() => {
      const l = this.updateLatest
      if (!l) return fail(t('update.noUpdate'), 'INVALID')
      let valid = false
      try {
        const u = new URL(l.htmlUrl)
        valid =
          u.protocol === 'https:' &&
          u.hostname === 'github.com' &&
          u.pathname.startsWith(`/${updater.UPDATE_REPO}/`)
      } catch {
        valid = false
      }
      if (!valid) return fail(t('update.badUrl'), 'INVALID')
      if (!this.openExternalFn) return fail(t('update.unavailable'), 'UNAVAILABLE')
      this.openExternalFn(l.htmlUrl)
      return ok
    })
  }

  // ---------- 狀態 ----------
  buildState(): AppState {
    const nowSec = this.nowSec()
    const slots = accounts.listSlots()
    const currentId = accounts.currentSlotId()
    const acct = accounts.currentAccount()
    const pollSec = Number(this.cfg.usage_poll_seconds) || 120
    const staleAfter = Math.max(600, 3 * pollSec)

    const views: AccountView[] = slots.map((s) => {
      const active = s.id === currentId
      const best = this.pickUsage(s.id, active, 0)
      const api = best?.api ?? readUsageApi(s.id)
      const needsRelogin = !!api && !!api.needs_relogin && api.saved_at === s.saved_at
      let error: string | null = null
      if (api && api.error) {
        error =
          api.error === 'token_expired_active'
            ? t('err.tokenExpiredActive')
            : api.error
      }
      if (needsRelogin && !error) error = t('err.tokenExpired')
      const oauth = isObj(s.credentials) ? s.credentials.claudeAiOauth : null
      const sub =
        isObj(oauth) && typeof oauth.subscriptionType === 'string' ? oauth.subscriptionType : null
      return {
        id: s.id,
        name: s.name,
        email: s.email,
        active,
        exhaustedUntil: s.exhausted_until || 0,
        savedAt: s.saved_at || 0,
        subscriptionType: sub,
        usage: {
          five_hour: best ? best.five_hour : null,
          seven_day: best ? best.seven_day : null,
          updatedAt: best ? best.ts : null,
          source: best ? best.source : null,
          stale: best ? nowSec - best.ts > staleAfter : false
        },
        needsRelogin,
        error
      }
    })

    const runs: RunView[] = []
    try {
      for (const r of this.launcher.activeRuns()) {
        runs.push({
          runId: r.run_id,
          cwd: typeof r.cwd === 'string' ? r.cwd : '',
          state: r.state === 'waiting' ? 'waiting' : 'running'
        })
      }
    } catch {
      /* 忽略 */
    }

    const allExhausted = slots.length > 0 && slots.every((s) => (s.exhausted_until || 0) > nowSec)
    let installed = false
    let needsUpdate = false
    try {
      needsUpdate = integration.needsUpdate()
      installed = integration.isInstalled()
    } catch {
      /* 忽略 */
    }

    const agySlots = agyacc.listAgySlots()
    const agyViews: AgyAccountView[] = agySlots.map((s) => {
      const active = !!this.agyCur && this.agyCur.slotId === s.id
      const expiry = active && this.agyCur ? this.agyCur.expiryMs : parseBlob(s.blob).expiryMs
      const q = readAgyQuota(s.id)
      return {
        id: s.id,
        name: s.name,
        email: s.email,
        active,
        quota: q
          ? {
              ts: q.ts,
              tier: q.tier,
              models: Object.entries(q.models).map(([id, m]) => ({
                id,
                remaining: m.remaining,
                resetAt: m.resetAt
              })),
              error: q.error
            }
          : null,
        tokenExpired: expiry === null || expiry <= this.now() + AGY_TOKEN_MARGIN_MS
      }
    })
    const routing = routingMod.loadRouting()
    const modelSet = new Set<string>()
    for (const v of agyViews) for (const m of v.quota?.models ?? []) modelSet.add(m.id)
    for (const list of Object.values(routing.roles)) {
      for (const e of list) if (e.provider === 'agy') modelSet.add(e.model)
    }

    let runningViews: DispatchRunningView[] = []
    try {
      runningViews = dispatchlog.listRunning().map((r) => ({
        id: r.id,
        role: r.role,
        provider: r.provider,
        model: r.model,
        account: r.account,
        cwd: r.cwd,
        startedAt: r.started_at
      }))
    } catch {
      runningViews = []
    }

    let recentViews: DispatchRecentView[] = []
    try {
      recentViews = dispatchlog.listRecent(20).map((r) => ({
        id: r.id,
        role: r.role,
        status: r.status,
        provider: r.provider,
        model: r.model,
        account: r.agy_account_email ??
          r.codex_account_email ??
          r.copilot_account_login ?? r.attempts?.find((a) => a.account)?.account ?? null,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        message: r.message
      }))
    } catch {
      recentViews = []
    }

    return {
      language: getLanguage(),
      agyAccounts: agyViews,
      agyLogin: { ...this.agyLoginView },
      agyCurrent: this.agyCur
        ? { email: this.agyCur.email, unsaved: !!this.agyCur.email && this.agyCur.slotId === null }
        : null,
      agyQuerying: this.agyQuerying,
      routing,
      agyModels: [...modelSet].sort(),
      ...this.buildCodexState(),
      ...this.buildCopilotState(),
      dispatch: {
        running: runningViews,
        recent: recentViews,
        maxConcurrent: routingMod.maxConcurrent(routing)
      },
      accounts: views,
      current: {
        slotId: currentId,
        email: acct && typeof acct.emailAddress === 'string' ? acct.emailAddress : null,
        unsaved: !!acct && currentId === null
      },
      runs,
      switching: this.switching,
      pending: !!this.cfg.auto_switch && this.monitor.pending,
      usagePolling: this.poller.running,
      lastPollAt: this.lastPollAt,
      resumeAt: this.resumeAt,
      earliestReset: allExhausted ? switchplan.earliestReset(slots, nowSec) : null,
      config: {
        threshold: Number(this.cfg.threshold),
        threshold_weekly: thresholdsFromConfig(this.cfg).seven_day,
        auto_switch: !!this.cfg.auto_switch,
        last_folder: String(this.cfg.last_folder ?? ''),
        login_browser: this.cfg.login_browser,
        usage_poll_seconds: Number(this.cfg.usage_poll_seconds),
        manage_external: !!this.cfg.manage_external,
        continue_prompt: String(this.cfg.continue_prompt ?? ''),
        switch_mode: this.cfg.switch_mode === 'restart' ? 'restart' : 'live',
        close_to_tray: !!this.cfg.close_to_tray,
        launch_at_login: !!this.cfg.launch_at_login,
        language: config.validateLanguage(this.cfg.language) ?? 'auto',
        switch_to_earliest: !!this.cfg.switch_to_earliest,
        routing_enabled: !!this.cfg.routing_enabled,
        update_check: !!this.cfg.update_check,
        update_include_prerelease: !!this.cfg.update_include_prerelease,
        auto_compact: {
          ...this.cfg.auto_compact,
          folders: [...this.cfg.auto_compact.folders]
        }
      },
      integration: { installed, needsUpdate, nodeFound: this.node() !== null },
      routingSetup: this.getRoutingSetup(agyViews.length),
      update: this.buildUpdateView(),
      clis: this.clis,
      clisScannedAt: this.clisScannedAt,
      login: { ...this.loginView },
      events: this.events.slice(-MAX_EVENTS)
    }
  }
}

const isInterrupted = (t: sessions.TurnState): boolean => t === 'busy' || t === 'interrupted'

/** planResume 的 args 中 --resume 之前的部分（原本的選項）。 */
function extraArgsOf(args: string[]): string[] {
  const i = args.indexOf('--resume')
  return i < 0 ? [] : args.slice(0, i)
}

function fmtTs(ts: number): string {
  const d = new Date(ts * 1000)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
