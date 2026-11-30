// controller 的 Copilot 流程：輪詢、手動操作、切換、自動切換、新增帳號、未安裝。
// 全部使用假 fetch、假程序表、假認證管理員、假 kill／inject／launch，不碰真實 ~/.copilot、認證管理員與網路。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  currentCopilotSlotId,
  listCopilotSlots,
  readCopilotSlot,
  saveCopilotSlot
} from '../src/core/copilotaccounts'
import { currentCopilotUser, readCopilotConfig, writeCopilotConfig } from '../src/core/copilotconfig'
import type { CopilotCredOps } from '../src/core/copilotcred'
import { readCopilotUsage, writeCopilotUsage, type CopilotUsage } from '../src/core/copilotusagecache'
import { acquireFileLock } from '../src/core/filelock'
import * as paths from '../src/core/paths'
import { registerRunning, unregisterRunning } from '../src/core/dispatchlog'
import type { ProcInfo } from '../src/core/sessions'
import { Controller, type ControllerDeps } from '../src/main/controller'
import { useTempEnv } from './helpers'

const HOST = 'https://github.com'
const TOK = {
  a: 'gho_aaaaaaaaaaaaaaaa',
  b: 'gho_bbbbbbbbbbbbbbbb',
  c: 'gho_cccccccccccccccc',
  aNew: 'gho_aaaaNEWNEWNEWnew'
}
const SESSION = '11111111-2222-3333-4444-555555555555'

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const nowSecNum = (): number => Math.floor(Date.now() / 1000)

/** 模擬 copilot_internal/user 的回應。 */
const userBody = (usedPercent: number): Record<string, unknown> => ({
  copilot_plan: 'individual',
  access_type_sku: 'free_limited_copilot',
  quota_reset_date_utc: new Date((nowSecNum() + 86400) * 1000).toISOString(),
  quota_snapshots: {
    premium_interactions: {
      entitlement: 300,
      remaining: Math.round(300 - (300 * usedPercent) / 100),
      percent_remaining: 100 - usedPercent,
      unlimited: false,
      overage_permitted: false
    }
  }
})

const mkUsage = (over: Partial<CopilotUsage> = {}): CopilotUsage => ({
  ts: nowSecNum(),
  plan: 'individual',
  sku: null,
  premium: {
    entitlement: 300,
    remaining: 270,
    used_percent: 10,
    unlimited: false,
    overage_permitted: false
  },
  resets_at: nowSecNum() + 86400,
  limit_reached: false,
  error: null,
  error_kind: null,
  ...over
})

describe('Controller copilot', () => {
  useTempEnv()
  const ctls: Controller[] = []
  afterEach(async () => {
    for (const c of ctls.splice(0)) await c.dispose()
    vi.restoreAllMocks()
  })
  beforeEach(() => {
    credStore = {}
    ensureFail = false
    usageFor = () => json(200, userBody(10))
  })

  let procs: ProcInfo[] = []
  let alive = new Set<number>()
  let treeKilled: number[] = []
  let injected: { pid: number; line: string }[] = []
  let tabs: { exe: string; args: string[] }[] = []
  let notes: { title: string; body: string }[] = []
  let fetchLog: { url: string; auth: string }[] = []
  let usageFor: (token: string) => Response = () => json(200, userBody(10))
  let installed = true
  let launchRet: { pid: number } | null = { pid: 9001 }
  let launchHome = ''
  let launchBin: string | null = null
  let credStore: Record<string, string | null> = {}
  let ensureCalls: { login: string; token: string }[] = []
  let ensureFail = false

  const cred: CopilotCredOps = {
    read: async (_host, login) => credStore[login] ?? null,
    ensure: async (_host, login, token) => {
      if (ensureFail) throw new Error('ensure failed')
      ensureCalls.push({ login, token })
    }
  }

  function make(extra: ControllerDeps = {}): Controller {
    procs = []
    alive = new Set()
    treeKilled = []
    injected = []
    tabs = []
    notes = []
    fetchLog = []
    installed = true
    launchRet = { pid: 9001 }
    launchHome = ''
    launchBin = null
    ensureCalls = []
    const c = new Controller({
      disablePoll: true,
      findCopilot: async () => (installed ? 'C:\\fake\\copilot.exe' : null),
      copilotVersion: async () => '1.0.113',
      copilotFetch: (async (url: string, init?: RequestInit) => {
        const h = (init?.headers ?? {}) as Record<string, string>
        fetchLog.push({ url: String(url), auth: h.Authorization ?? '' })
        return usageFor((h.Authorization ?? '').replace('token ', ''))
      }) as unknown as ControllerDeps['copilotFetch'],
      copilotCred: cred,
      copilotTokenRetryMs: 0,
      notify: (title, body) => notes.push({ title, body }),
      pidAlive: (pid) => alive.has(pid),
      waitMaxMs: 300,
      waitIntervalMs: 10,
      injectDelayMs: 0,
      launchCopilotLogin: (bin, home) => {
        launchBin = bin
        launchHome = home
        if (launchRet) {
          fs.mkdirSync(home, { recursive: true })
          alive.add(launchRet.pid)
        }
        return launchRet
      },
      launchCopilotResume: (exe, args) => tabs.push({ exe, args }),
      cli: {
        listProcesses: async () => procs,
        kill: async (pid) => {
          treeKilled.push(pid)
          alive.delete(pid)
          return true
        },
        inject: async (pid, line) => {
          injected.push({ pid, line })
          return true
        },
        injectSubmit: async () => false
      },
      ...extra
    })
    ctls.push(c)
    return c
  }

  const lockFree = (): boolean => {
    const l = acquireFileLock(paths.copilotLockFile(), { staleMs: 1000 })
    l?.release()
    return !!l
  }

  const writeConfig = (login: string): void => {
    writeCopilotConfig({
      header: '// User settings belong in settings.json.\n',
      data: {
        lastLoggedInUser: { host: HOST, login },
        loggedInUsers: [{ host: HOST, login, kind: 'githubDotCom' }]
      }
    })
  }

  /** 存兩個帳號：A（使用中，config.json）與 B；認證管理員各有自己的 token。 */
  function setup2(): { a: string; b: string } {
    const a = saveCopilotSlot({ host: HOST, login: 'alice', token: TOK.a }, 'A').id
    const b = saveCopilotSlot({ host: HOST, login: 'bob', token: TOK.b }, 'B').id
    writeConfig('alice')
    credStore = { alice: TOK.a, bob: TOK.b }
    return { a, b }
  }

  const shell: ProcInfo = { pid: 100, ppid: 1, name: 'powershell.exe', cmdline: 'powershell.exe', created: 1 }
  const COPILOT_EXE = 'C:\\Users\\u\\AppData\\Local\\GitHubCopilotCLI\\copilot.exe'
  const interactive = (pid: number, ppid = 100, exe = COPILOT_EXE): ProcInfo => ({
    pid,
    ppid,
    name: 'copilot.exe',
    cmdline: exe.includes(' ') ? `"${exe}"` : exe,
    created: 1
  })
  const nonInteractive = (pid: number): ProcInfo => ({
    pid,
    ppid: 1,
    name: 'copilot.exe',
    cmdline: `${COPILOT_EXE} -p hello`,
    created: 1
  })
  const setProcs = (list: ProcInfo[]): void => {
    procs = list
    alive = new Set(list.map((p) => p.pid))
  }
  const lockSession = (pid: number): void => {
    const dir = path.join(paths.copilotSessionDir(), SESSION)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `inuse.${pid}.lock`), '')
  }
  const currentLogin = (): string | undefined => {
    const cfg = readCopilotConfig()
    return cfg ? currentCopilotUser(cfg.data)?.login : undefined
  }

  describe('輪詢', () => {
    it('寫入各帳號額度快取', async () => {
      const { a, b } = setup2()
      const c = make()
      expect(await c.copilotPollOnce()).toBe(true)
      expect(readCopilotUsage(a)?.premium?.used_percent).toBe(10)
      expect(readCopilotUsage(b)?.premium?.entitlement).toBe(300)
      expect(fetchLog.every((f) => f.url === 'https://api.github.com/copilot_internal/user')).toBe(true)
      expect(readCopilotSlot(a)?.plan).toBe('individual')
      const view = c.getState().copilotAccounts.find((x) => x.id === a)
      expect(view?.usage?.premium?.usedPercent).toBe(10)
      expect(view?.active).toBe(true)
      expect(lockFree()).toBe(true)
    })

    it('401：改用認證管理員的 token 重查，成功就寫回 slot', async () => {
      const { a } = setup2()
      credStore.alice = TOK.aNew
      usageFor = (tok) => (tok === TOK.aNew ? json(200, userBody(20)) : new Response('', { status: 401 }))
      const c = make()
      await c.copilotPollOnce()
      expect(readCopilotSlot(a)?.token).toBe(TOK.aNew)
      expect(readCopilotSlot(a)?.needs_login).toBeUndefined()
      expect(readCopilotUsage(a)?.premium?.used_percent).toBe(20)
      expect(lockFree()).toBe(true)
    })

    it('401 且認證管理員沒有新 token：標 needs_login，之後成功會清除', async () => {
      const { a } = setup2()
      credStore.alice = null
      let bad = true
      usageFor = (tok) =>
        tok === TOK.a && bad ? new Response('', { status: 401 }) : json(200, userBody(10))
      const c = make()
      await c.copilotPollOnce()
      expect(readCopilotSlot(a)?.needs_login).toBe(true)
      expect(readCopilotUsage(a)?.error_kind).toBe('auth_expired')
      expect(c.getState().copilotAccounts.find((x) => x.id === a)?.needs_login).toBe(true)
      bad = false
      await c.copilotPollOnce()
      expect(readCopilotSlot(a)?.needs_login).toBeUndefined()
      expect(readCopilotUsage(a)?.error).toBeNull()
    })

    it('401 且認證管理員讀取丟錯：當作沒有 token，標 needs_login', async () => {
      const { a } = setup2()
      const c = make({
        copilotCred: {
          read: async () => {
            throw new Error('boom')
          },
          ensure: async () => undefined
        }
      })
      usageFor = () => new Response('', { status: 401 })
      await c.copilotPollOnce()
      expect(readCopilotSlot(a)?.needs_login).toBe(true)
    })

    it('403：保留舊數值，不標 needs_login', async () => {
      const { a } = setup2()
      writeCopilotUsage(a, mkUsage({ premium: { entitlement: 300, remaining: 150, used_percent: 50, unlimited: false, overage_permitted: false } }))
      usageFor = () => new Response('', { status: 403 })
      const c = make()
      await c.copilotPollOnce()
      const u = readCopilotUsage(a)
      expect(u?.error_kind).toBe('forbidden')
      expect(u?.premium?.used_percent).toBe(50)
      expect(readCopilotSlot(a)?.needs_login).toBeUndefined()
    })

    it('取不到 copilot.lock：略過寫 slot，但仍寫額度快取', async () => {
      const { a } = setup2()
      credStore.alice = TOK.aNew
      usageFor = (tok) => (tok === TOK.aNew ? json(200, userBody(20)) : new Response('', { status: 401 }))
      const c = make()
      const l = acquireFileLock(paths.copilotLockFile(), { staleMs: 60_000 })
      await c.copilotPollOnce()
      l?.release()
      expect(readCopilotSlot(a)?.token).toBe(TOK.a)
      expect(readCopilotUsage(a)?.premium?.used_percent).toBe(20)
    })

    it('查詢期間 slot 被刪除：不寫快取也不寫 slot', async () => {
      const { a } = setup2()
      const { deleteCopilot } = await import('../src/core/copilotaccounts')
      usageFor = () => {
        deleteCopilot(a)
        return json(200, userBody(10))
      }
      const c = make()
      await c.copilotPollOnce()
      expect(readCopilotSlot(a)).toBeNull()
      expect(readCopilotUsage(a)).toBeNull()
    })

    it('輪詢中再按重新整理：直接回 ok、不重複執行', async () => {
      setup2()
      const c = make()
      await c.ensureCopilotDetected()
      ;(c as unknown as { copilotQuerying: boolean }).copilotQuerying = true
      const r = await c.copilotRefreshUsage()
      expect(r.ok).toBe(true)
      expect(fetchLog.length).toBe(0)
    })
  })

  describe('未安裝', () => {
    it('copilotInstalled=false；輪詢不呼叫 fetch；copilotRefreshUsage 回錯誤', async () => {
      setup2()
      const c = make({ findCopilot: async () => null })
      const r = await c.copilotRefreshUsage()
      expect(r.ok).toBe(false)
      expect(await c.copilotPollOnce()).toBe(false)
      expect(fetchLog.length).toBe(0)
      expect(c.getState().copilotInstalled).toBe(false)
      expect((await c.copilotSwitch('abcdef')).ok).toBe(false)
      expect((await c.copilotStartLogin()).ok).toBe(false)
    })

    it('已安裝：回報版本與固定的 copilotModels', async () => {
      const c = make()
      await c.ensureCopilotDetected()
      const s = c.getState()
      expect(s.copilotInstalled).toBe(true)
      expect(s.copilotVersion).toBe('1.0.113')
      expect(s.copilotModels).toEqual(['auto'])
    })
  })

  describe('手動操作', () => {
    it('儲存目前登入：有 token 成功，立即可在狀態看到', async () => {
      writeConfig('carol')
      credStore = { carol: TOK.c }
      const c = make()
      expect(c.getState().copilotAuthState).toBe('unsaved')
      const r = await c.copilotSaveCurrent('Carol')
      expect(r.ok).toBe(true)
      const slot = listCopilotSlots().find((s) => s.login === 'carol')
      expect(slot?.name).toBe('Carol')
      expect(slot?.token).toBe(TOK.c)
      expect(c.getState().copilotAuthState).toBe('ok')
      expect(lockFree()).toBe(true)
    })

    it('儲存目前登入：認證管理員沒有 token 回錯誤；沒有登入、壞檔也回錯誤', async () => {
      writeConfig('carol')
      credStore = {}
      const c = make()
      const r = await c.copilotSaveCurrent()
      expect(r.ok).toBe(false)
      expect(listCopilotSlots().length).toBe(0)

      fs.writeFileSync(paths.copilotConfigFile(), '{broken')
      expect((await c.copilotSaveCurrent()).ok).toBe(false)
      fs.rmSync(paths.copilotConfigFile())
      expect((await c.copilotSaveCurrent()).ok).toBe(false)
      expect(lockFree()).toBe(true)
    })

    it('重新命名；刪除使用中帳號被拒，刪除其他帳號成功', async () => {
      const { a, b } = setup2()
      const c = make()
      expect((await c.copilotRename(b, '備用')).ok).toBe(true)
      expect(readCopilotSlot(b)?.name).toBe('備用')
      const r = await c.copilotDelete(a)
      expect(r.ok).toBe(false)
      expect(readCopilotSlot(a)).not.toBeNull()
      expect((await c.copilotDelete(b)).ok).toBe(true)
      expect(readCopilotSlot(b)).toBeNull()
    })
  })

  describe('手動切換', () => {
    it('成功：結束互動式 copilot、改 config.json、注入 --resume <session>（exe 用絕對路徑）', async () => {
      const { b } = setup2()
      const c = make()
      setProcs([shell, interactive(200)])
      lockSession(200)
      const r = await c.copilotSwitch(b)
      expect(r.ok).toBe(true)
      expect(treeKilled).toContain(200)
      expect(currentLogin()).toBe('bob')
      expect(ensureCalls).toEqual([{ login: 'bob', token: TOK.b }])
      expect(injected.length).toBe(1)
      expect(injected[0].pid).toBe(100)
      expect(injected[0].line).toBe(`& '${COPILOT_EXE}' '--resume' '${SESSION}'`)
      expect(tabs.length).toBe(0)
      expect(c.getState().copilotCurrent).toBe(b)
      expect(lockFree()).toBe(true)
    })

    it('exe 路徑含空白：PowerShell 用單引號包住路徑', async () => {
      const { b } = setup2()
      const c = make()
      const exe = 'C:\\Program Files\\GH\\copilot.exe'
      setProcs([shell, interactive(200, 100, exe)])
      lockSession(200)
      expect((await c.copilotSwitch(b)).ok).toBe(true)
      expect(injected[0].line).toBe(`& '${exe}' '--resume' '${SESSION}'`)
    })

    it('找不到 session：用 --continue；非 PowerShell／cmd 的父程序開 wt 新分頁', async () => {
      const { b } = setup2()
      const c = make()
      const bash: ProcInfo = { pid: 100, ppid: 1, name: 'bash.exe', cmdline: 'bash.exe', created: 1 }
      setProcs([bash, interactive(200)])
      expect((await c.copilotSwitch(b)).ok).toBe(true)
      expect(injected.length).toBe(0)
      expect(tabs).toEqual([{ exe: COPILOT_EXE, args: ['--continue'] }])
    })

    it('注入失敗：改開新分頁', async () => {
      const { b } = setup2()
      const c = make({
        cli: {
          listProcesses: async () => procs,
          kill: async (pid) => {
            alive.delete(pid)
            return true
          },
          inject: async () => false,
          injectSubmit: async () => false
        }
      })
      setProcs([shell, interactive(200)])
      lockSession(200)
      expect((await c.copilotSwitch(b)).ok).toBe(true)
      expect(tabs).toEqual([{ exe: COPILOT_EXE, args: ['--resume', SESSION] }])
    })

    it('非互動 copilot 不被結束；同一個 shell 只注入一次', async () => {
      const { b } = setup2()
      const c = make()
      setProcs([shell, interactive(200, 100), interactive(210, 100), nonInteractive(400)])
      expect((await c.copilotSwitch(b)).ok).toBe(true)
      expect(treeKilled).toEqual(expect.arrayContaining([200, 210]))
      expect(treeKilled).not.toContain(400)
      expect(injected.length).toBe(1)
    })

    it('沒有互動 copilot：只改 config，不注入', async () => {
      const { b } = setup2()
      const c = make()
      setProcs([shell])
      expect((await c.copilotSwitch(b)).ok).toBe(true)
      expect(currentLogin()).toBe('bob')
      expect(injected.length).toBe(0)
      expect(tabs.length).toBe(0)
    })

    it('拿不到鎖：回 BUSY，config 不變', async () => {
      const { b } = setup2()
      const c = make()
      const l = acquireFileLock(paths.copilotLockFile(), { staleMs: 60_000 })
      const r = await c.copilotSwitch(b)
      l?.release()
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('BUSY')
      expect(currentLogin()).toBe('alice')
    })

    it('等 copilot 結束逾時：abort，不切換、放鎖', async () => {
      const { b } = setup2()
      const c = make({
        pidAlive: () => true,
        cli: {
          listProcesses: async () => procs,
          kill: async () => false,
          inject: async () => true,
          injectSubmit: async () => false
        }
      })
      setProcs([shell, interactive(200)])
      const r = await c.copilotSwitch(b)
      expect(r.ok).toBe(false)
      expect(currentLogin()).toBe('alice')
      expect(ensureCalls.length).toBe(0)
      expect(lockFree()).toBe(true)
    })

    it('等待逾時 abort：已結束的 copilot 用原帳號接續，仍存活的不處理，回 BUSY', async () => {
      const { b } = setup2()
      const shell2: ProcInfo = { ...shell, pid: 110 }
      const c = make({
        cli: {
          listProcesses: async () => procs,
          kill: async (pid) => {
            if (pid === 200) alive.delete(pid)
            return pid === 200
          },
          inject: async (pid, line) => {
            injected.push({ pid, line })
            return true
          },
          injectSubmit: async () => false
        }
      })
      setProcs([shell, shell2, interactive(200, 100), interactive(210, 110)])
      lockSession(200)
      const r = await c.copilotSwitch(b)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('BUSY')
      expect(currentLogin()).toBe('alice')
      expect(ensureCalls.length).toBe(0)
      expect(injected.map((i) => i.pid)).toEqual([100])
      expect(injected[0].line).toContain(`'--resume' '${SESSION}'`)
      expect(lockFree()).toBe(true)
    })

    it('ensure 失敗：不改 config，仍接續原帳號的 session', async () => {
      const { b } = setup2()
      const c = make()
      ensureFail = true
      setProcs([shell, interactive(200)])
      lockSession(200)
      const r = await c.copilotSwitch(b)
      expect(r.ok).toBe(false)
      expect(currentLogin()).toBe('alice')
      expect(injected.length).toBe(1)
      expect(injected[0].line).toContain(`'--resume' '${SESSION}'`)
      expect(lockFree()).toBe(true)
    })

    it('config.json 壞檔：拒絕且不結束 copilot', async () => {
      const { b } = setup2()
      const c = make()
      fs.writeFileSync(paths.copilotConfigFile(), '{broken')
      setProcs([shell, interactive(200)])
      const r = await c.copilotSwitch(b)
      expect(r.ok).toBe(false)
      expect(treeKilled.length).toBe(0)
      expect(lockFree()).toBe(true)
    })

    it('切換到使用中帳號：拒絕', async () => {
      const { a } = setup2()
      const c = make()
      expect((await c.copilotSwitch(a)).ok).toBe(false)
    })
  })

  describe('copilotTick', () => {
    it('limit_reached：自動切換並附 continue_prompt（-i）', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCopilotUsage(a, mkUsage({ limit_reached: true }))
      writeCopilotUsage(b, mkUsage())
      setProcs([shell, interactive(200)])
      lockSession(200)
      await c.ensureCopilotDetected()
      await c.copilotTick()
      expect(currentLogin()).toBe('bob')
      expect(injected.length).toBe(1)
      expect(injected[0].line).toContain(`'--resume' '${SESSION}'`)
      expect(injected[0].line).toContain("'-i'")
      expect(injected[0].line).toContain('繼續')
      expect(notes.some((n) => n.body.includes('A'))).toBe(true)
    })

    it('達門檻但有互動 copilot：只通知一次，不切換', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCopilotUsage(
        a,
        mkUsage({
          premium: { entitlement: 300, remaining: 3, used_percent: 99, unlimited: false, overage_permitted: false }
        })
      )
      writeCopilotUsage(b, mkUsage())
      setProcs([shell, interactive(200)])
      await c.ensureCopilotDetected()
      await c.copilotTick()
      await c.copilotTick()
      expect(notes.length).toBe(1)
      expect(currentLogin()).toBe('alice')
    })

    it('沒有可用帳號：通知全部用完（同一重置時間只通知一次）', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCopilotUsage(a, mkUsage({ limit_reached: true }))
      writeCopilotUsage(b, mkUsage({ limit_reached: true }))
      setProcs([shell, interactive(200)])
      await c.ensureCopilotDetected()
      await c.copilotTick()
      await c.copilotTick()
      expect(notes.length).toBe(1)
      expect(currentLogin()).toBe('alice')
    })

    it('auto_switch 關閉：不動作', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCopilotUsage(a, mkUsage({ limit_reached: true }))
      writeCopilotUsage(b, mkUsage())
      await c.ensureCopilotDetected()
      ;(c as unknown as { cfg: { auto_switch: boolean } }).cfg.auto_switch = false
      await c.copilotTick()
      expect(currentLogin()).toBe('alice')
    })

    it('自動切換失敗：暫停重試，第二次 tick 不再結束 copilot', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCopilotUsage(a, mkUsage({ limit_reached: true }))
      writeCopilotUsage(b, mkUsage())
      ensureFail = true
      setProcs([shell, interactive(200)])
      await c.ensureCopilotDetected()
      await c.copilotTick()
      const n = treeKilled.length
      expect(n).toBeGreaterThan(0)
      setProcs([shell, interactive(201)])
      await c.copilotTick()
      expect(treeKilled.length).toBe(n)
    })

    it('copilotTick 丟例外時，Claude 的 tick 與 codexTick 仍執行，tick() 不丟例外', async () => {
      setup2()
      const c = make()
      await c.ensureCopilotDetected()
      const spy = vi
        .spyOn(c as unknown as { copilotTickInner: () => Promise<void> }, 'copilotTickInner')
        .mockRejectedValue(new Error('boom'))
      const claude = vi.spyOn(c as unknown as { tickInner: () => Promise<void> }, 'tickInner')
      const codex = vi.spyOn(c as unknown as { codexTickInner: () => Promise<void> }, 'codexTickInner')
      await expect(c.tick()).resolves.toBeUndefined()
      expect(spy).toHaveBeenCalled()
      expect(claude).toHaveBeenCalled()
      expect(codex).toHaveBeenCalled()
      expect(c.getState().events.some((e) => e.level === 'error')).toBe(true)
    })

    it('Claude 與 codex 的 tick 丟例外時，copilotTick 仍執行', async () => {
      setup2()
      const c = make()
      await c.ensureCopilotDetected()
      vi.spyOn(c as unknown as { tickInner: () => Promise<void> }, 'tickInner').mockRejectedValue(
        new Error('boom')
      )
      vi.spyOn(c as unknown as { codexTickInner: () => Promise<void> }, 'codexTickInner').mockRejectedValue(
        new Error('boom')
      )
      const copilot = vi.spyOn(
        c as unknown as { copilotTickInner: () => Promise<void> },
        'copilotTickInner'
      )
      await c.tick()
      expect(copilot).toHaveBeenCalled()
    })
  })

  describe('新增帳號', () => {
    const writeLoginConfig = (login: string): void => {
      fs.writeFileSync(
        path.join(paths.copilotLoginDir(), 'config.json'),
        `// header comment\n${JSON.stringify({ lastLoggedInUser: { host: HOST, login } })}`
      )
    }

    it('完成時存成 slot，目前的 config.json 不變；login/ 被清空', async () => {
      setup2()
      const before = fs.readFileSync(paths.copilotConfigFile(), 'utf-8')
      const c = make()
      await c.ensureCopilotDetected()
      const r = await c.copilotStartLogin()
      expect(r.ok).toBe(true)
      expect(launchHome).toBe(paths.copilotLoginDir())
      expect(launchBin).toBe('C:\\fake\\copilot.exe')
      expect(c.getState().copilotLogin.state).toBe('waiting')
      credStore.dave = TOK.c
      writeLoginConfig('dave')
      await c.copilotLoginTick()
      expect(c.getState().copilotLogin.state).toBe('done')
      const slot = listCopilotSlots().find((s) => s.login === 'dave')
      expect(slot?.token).toBe(TOK.c)
      expect(readCopilotUsage(slot?.id as string)?.premium?.used_percent).toBe(10)
      expect(fs.readFileSync(paths.copilotConfigFile(), 'utf-8')).toBe(before)
      expect(fs.existsSync(paths.copilotLoginDir())).toBe(false)
      expect(treeKilled).toContain(9001)
      expect(lockFree()).toBe(true)
    })

    it('登入已存在的帳號：只更新 token，名稱沿用', async () => {
      const { a } = setup2()
      const c = make()
      await c.copilotStartLogin()
      credStore.ALICE = TOK.aNew
      writeLoginConfig('ALICE')
      await c.copilotLoginTick()
      expect(c.getState().copilotLogin.state).toBe('done')
      expect(listCopilotSlots().length).toBe(2)
      expect(readCopilotSlot(a)?.token).toBe(TOK.aNew)
      expect(readCopilotSlot(a)?.name).toBe('A')
    })

    it('config 先寫、token 晚一點才出現：重試後成功', async () => {
      setup2()
      const c = make()
      await c.copilotStartLogin()
      writeLoginConfig('erin')
      let n = 0
      const orig = cred.read
      vi.spyOn(cred, 'read').mockImplementation(async (h, l) => (++n >= 3 ? TOK.c : orig(h, l)))
      await c.copilotLoginTick()
      expect(c.getState().copilotLogin.state).toBe('done')
      expect(listCopilotSlots().some((s) => s.login === 'erin')).toBe(true)
    })

    it('cred.read 重試中取消：不建立 slot、狀態維持 idle', async () => {
      setup2()
      const c = make()
      await c.copilotStartLogin()
      writeLoginConfig('gina')
      let n = 0
      vi.spyOn(cred, 'read').mockImplementation(async () => {
        if (++n === 2) await c.copilotCancelLogin()
        return n >= 3 ? TOK.c : null
      })
      await c.copilotLoginTick()
      expect(listCopilotSlots().some((s) => s.login === 'gina')).toBe(false)
      expect(c.getState().copilotLogin.state).toBe('idle')
    })

    it('同時啟動兩次：第二次回 err.copilotLoginInProgress，只啟動一個程序', async () => {
      setup2()
      let launches = 0
      const c = make({
        launchCopilotLogin: () => {
          launches++
          return { pid: 9001 }
        }
      })
      const [r1, r2] = await Promise.all([c.copilotStartLogin(), c.copilotStartLogin()])
      expect([r1.ok, r2.ok].filter(Boolean).length).toBe(1)
      const bad = r1.ok ? r2 : r1
      if (!bad.ok) expect(bad.code).toBe('BUSY')
      expect(launches).toBe(1)
    })

    it('有使用者但始終沒有 token：failed', async () => {
      setup2()
      const c = make()
      await c.copilotStartLogin()
      writeLoginConfig('frank')
      await c.copilotLoginTick()
      expect(c.getState().copilotLogin.state).toBe('failed')
      expect(fs.existsSync(paths.copilotLoginDir())).toBe(false)
    })

    it('子程序結束但沒有結果：failed', async () => {
      setup2()
      const c = make()
      await c.copilotStartLogin()
      alive.delete(9001)
      await c.copilotLoginTick()
      expect(c.getState().copilotLogin.state).toBe('failed')
      expect(treeKilled).not.toContain(9001)
      expect(fs.existsSync(paths.copilotLoginDir())).toBe(false)
    })

    it('逾時：failed 並清掉 login/', async () => {
      setup2()
      let clock = Date.now()
      const c = make({ now: () => clock })
      await c.copilotStartLogin()
      fs.writeFileSync(path.join(paths.copilotLoginDir(), 'junk.txt'), 'x')
      clock += 11 * 60 * 1000
      await c.copilotLoginTick()
      expect(c.getState().copilotLogin.state).toBe('failed')
      expect(fs.existsSync(paths.copilotLoginDir())).toBe(false)
      expect(treeKilled).toContain(9001)
    })

    it('取消：回到 idle 並清掉 login/', async () => {
      setup2()
      const c = make()
      await c.copilotStartLogin()
      fs.writeFileSync(path.join(paths.copilotLoginDir(), 'config.json'), '{"partial":')
      const r = await c.copilotCancelLogin()
      expect(r.ok).toBe(true)
      expect(c.getState().copilotLogin.state).toBe('idle')
      expect(fs.existsSync(paths.copilotLoginDir())).toBe(false)
      expect(treeKilled).toContain(9001)
    })

    it('啟動失敗：failed 回錯誤，login/ 被清掉；已有流程進行中回 BUSY', async () => {
      setup2()
      const c = make()
      launchRet = null
      expect((await c.copilotStartLogin()).ok).toBe(false)
      expect(fs.existsSync(paths.copilotLoginDir())).toBe(false)
      launchRet = { pid: 9001 }
      expect((await c.copilotStartLogin()).ok).toBe(true)
      const r = await c.copilotStartLogin()
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('BUSY')
    })
  })

  describe('狀態與其他 provider', () => {
    it('copilotAuthState：沒有登入 none、壞檔 broken、未儲存 unsaved、已儲存 ok', () => {
      const c = make()
      expect(c.getState().copilotAuthState).toBe('none')
      fs.writeFileSync(paths.copilotConfigFile(), '{broken')
      expect(c.getState().copilotAuthState).toBe('broken')
      writeConfig('zed')
      expect(c.getState().copilotAuthState).toBe('unsaved')
      saveCopilotSlot({ host: HOST, login: 'zed', token: TOK.c })
      expect(c.getState().copilotAuthState).toBe('ok')
      expect(currentCopilotSlotId()).not.toBeNull()
    })

    it('stale：快取超過 10 分鐘；沒有快取為 stale', async () => {
      const { a, b } = setup2()
      writeCopilotUsage(a, mkUsage({ ts: nowSecNum() - 700 }))
      writeCopilotUsage(b, mkUsage())
      const s = make().getState()
      expect(s.copilotAccounts.find((x) => x.id === a)?.stale).toBe(true)
      expect(s.copilotAccounts.find((x) => x.id === b)?.stale).toBe(false)
    })

    it('copilot 派工不算 agy 派工：agy 新增帳號不被擋；agy 派工仍會擋', async () => {
      const agyOps = {
        read: async () => null,
        write: async () => undefined,
        remove: async () => undefined
      }
      const rec = (id: string, provider: 'agy' | 'copilot') => ({
        id,
        pid: process.pid,
        role: 'implement' as const,
        provider,
        model: 'm',
        slot_id: 'aaaaaa',
        account: 'x',
        cwd: 'C:\\x',
        out: 'o',
        started_at: Date.now()
      })
      const c = make({ agyCred: agyOps as never, launchAgyLogin: () => undefined })
      registerRunning(rec('rc1', 'copilot'))
      const r1 = await c.agyStartLogin()
      unregisterRunning('rc1')
      expect(r1.ok).toBe(true)
      await c.agyCancelLogin?.()

      const c2 = make({ agyCred: agyOps as never, launchAgyLogin: () => undefined })
      registerRunning(rec('ra1', 'agy'))
      const r2 = await c2.agyStartLogin()
      unregisterRunning('ra1')
      expect(r2.ok).toBe(false)
      if (!r2.ok) expect(r2.code).toBe('BUSY')
    })
  })
})
