// controller 的 Codex 流程：輪詢、手動切換、自動切換、新增帳號、未安裝。
// 全部使用假 fetch、假程序表、假 kill／inject／launch，不碰真實 ~/.codex 與網路。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type CodexAuth, readCodexAuth, writeCodexAuth, codexIdentity } from '../src/core/codexauth'
import {
  listCodexSlots,
  readCodexSlot,
  saveCodexAuthAsSlot
} from '../src/core/codexaccounts'
import { readCodexUsage, writeCodexUsage, type CodexUsage } from '../src/core/codexusage'
import { acquireFileLock } from '../src/core/filelock'
import * as paths from '../src/core/paths'
import * as dispatchlog from '../src/core/dispatchlog'
import * as codexacc from '../src/core/codexaccounts'
import { registerRunning, unregisterRunning } from '../src/core/dispatchlog'
import type { ProcInfo } from '../src/core/sessions'
import { Controller, type ControllerDeps } from '../src/main/controller'
import { useTempEnv } from './helpers'

const mkJwt = (claims: Record<string, unknown>): string =>
  'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y'

const mkAuth = (userId: string, email: string, expInSec = 7 * 24 * 3600): CodexAuth => ({
  auth_mode: 'chatgpt',
  tokens: {
    id_token: mkJwt({
      sub: 'sub_' + userId,
      email,
      'https://api.openai.com/auth': { chatgpt_user_id: userId, chatgpt_plan_type: 'pro' }
    }),
    access_token: mkJwt({ exp: Math.floor(Date.now() / 1000) + expInSec, who: userId }),
    refresh_token: 'ref_' + userId,
    account_id: 'acct_' + userId,
    oauth_provenance: { client_id: 'client_x' }
  },
  last_refresh: '2026-11-17T00:00:00Z'
})

const usageBody = (five: number, weekly: number): Record<string, unknown> => ({
  plan_type: 'pro',
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: {
      used_percent: five,
      limit_window_seconds: 18000,
      reset_at: Math.floor(Date.now() / 1000) + 3600
    },
    secondary_window: {
      used_percent: weekly,
      limit_window_seconds: 604800,
      reset_at: Math.floor(Date.now() / 1000) + 86400
    }
  }
})

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const nowSecNum = (): number => Math.floor(Date.now() / 1000)
const mkUsage = (over: Partial<CodexUsage> = {}): CodexUsage => ({
  ts: nowSecNum(),
  plan: 'pro',
  five_hour: { used_percent: 10, resets_at: nowSecNum() + 3600 },
  weekly: { used_percent: 10, resets_at: nowSecNum() + 86400 },
  limit_reached: false,
  error: null,
  error_kind: null,
  ...over
})

describe('Controller codex', () => {
  useTempEnv()
  const ctls: Controller[] = []
  afterEach(async () => {
    for (const c of ctls.splice(0)) await c.dispose()
    vi.restoreAllMocks()
  })

  let procs: ProcInfo[] = []
  let alive = new Set<number>()
  let killed: number[] = []
  let treeKilled: number[] = []
  let injected: { pid: number; line: string }[] = []
  let tabs: string[][] = []
  let notes: { title: string; body: string }[] = []
  let fetchLog: { url: string; auth: string }[] = []
  let usageFor: (token: string) => Response = () => json(200, usageBody(10, 10))
  let refreshResp: () => Response = () => json(400, { error: 'invalid_grant' })
  let installed = true
  let launchRet: { pid: number } | null = { pid: 9001 }
  let launchHome = ''

  function make(extra: ControllerDeps = {}): Controller {
    procs = []
    alive = new Set()
    killed = []
    treeKilled = []
    injected = []
    tabs = []
    notes = []
    fetchLog = []
    installed = true
    launchRet = { pid: 9001 }
    launchHome = ''
    usageFor = () => json(200, usageBody(10, 10))
    refreshResp = () => json(400, { error: 'invalid_grant' })
    const c = new Controller({
      disablePoll: true,
      findCodex: async () => (installed ? 'C:\\fake\\codex.cmd' : null),
      codexVersion: async () => '0.1.0',
      codexFetch: (async (url: string, init?: RequestInit) => {
        const h = (init?.headers ?? {}) as Record<string, string>
        fetchLog.push({ url: String(url), auth: h.Authorization ?? '' })
        if (String(url).includes('oauth/token')) return refreshResp()
        return usageFor((h.Authorization ?? '').replace('Bearer ', ''))
      }) as unknown as ControllerDeps['codexFetch'],
      notify: (title, body) => notes.push({ title, body }),
      pidAlive: (pid) => alive.has(pid),
      waitMaxMs: 300,
      waitIntervalMs: 10,
      injectDelayMs: 0,
      launchCodexLogin: (home) => {
        launchHome = home
        if (launchRet) {
          fs.mkdirSync(home, { recursive: true })
          alive.add(launchRet.pid)
        }
        return launchRet
      },
      launchCodexResume: (args) => tabs.push(args),
      cli: {
        listProcesses: async () => procs,
        kill: async (pid) => {
          treeKilled.push(pid)
          alive.delete(pid)
          return true
        },
        killOne: async (pid) => {
          killed.push(pid)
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

  const codexHome = (): string => process.env.SWITCHPILOT_CODEX_HOME as string
  const lockFree = (): boolean => {
    const l = acquireFileLock(paths.codexLockFile(), { staleMs: 1000 })
    l?.release()
    return !!l
  }

  /** 存兩個帳號：A（使用中，auth.json）與 B。回傳 slot id。 */
  function setup2(aExp = 7 * 24 * 3600, bExp = 7 * 24 * 3600): { a: string; b: string } {
    const authA = mkAuth('ua', 'a@x.com', aExp)
    const authB = mkAuth('ub', 'b@x.com', bExp)
    const a = saveCodexAuthAsSlot(authA, 'A').id
    const b = saveCodexAuthAsSlot(authB, 'B').id
    writeCodexAuth(authA)
    return { a, b }
  }

  const shell: ProcInfo = { pid: 100, ppid: 1, name: 'powershell.exe', cmdline: 'powershell.exe', created: 1 }
  const interactive = (pid: number, ppid = 100): ProcInfo => ({
    pid,
    ppid,
    name: 'codex.exe',
    cmdline: 'C:\\n\\node_modules\\@openai\\codex\\vendor\\codex.exe',
    created: 1
  })
  const mcpChild = (pid: number, ppid: number): ProcInfo => ({
    pid,
    ppid,
    name: 'node.exe',
    cmdline: 'node.exe mcp.js',
    created: 1
  })
  const daemon = (pid: number, ppid: number): ProcInfo => ({
    pid,
    ppid,
    name: 'codex.exe',
    cmdline: path.join(codexHome(), 'packages', 'app-server-daemon', 'codex.exe') + ' app-server',
    created: 1
  })
  const exec = (pid: number): ProcInfo => ({
    pid,
    ppid: 1,
    name: 'codex.exe',
    cmdline: 'C:\\n\\node_modules\\@openai\\codex\\vendor\\codex.exe exec hello',
    created: 1
  })
  const setProcs = (list: ProcInfo[]): void => {
    procs = list
    alive = new Set(list.map((p) => p.pid))
  }

  describe('輪詢', () => {
    it('寫入各帳號用量；使用中帳號用 auth.json 的 token 且不 refresh', async () => {
      const { a, b } = setup2()
      const c = make()
      expect(await c.codexPollOnce()).toBe(true)
      expect(readCodexUsage(a)?.five_hour?.used_percent).toBe(10)
      expect(readCodexUsage(b)?.weekly?.used_percent).toBe(10)
      expect(fetchLog.some((f) => f.url.includes('oauth/token'))).toBe(false)
      const tokA = readCodexAuth()?.tokens?.access_token
      expect(fetchLog.some((f) => f.auth === `Bearer ${tokA}`)).toBe(true)
      expect(lockFree()).toBe(true)
    })

    it('使用中帳號 401：active_expired，不 refresh、不標 needs_login', async () => {
      const { a } = setup2(60)
      const c = make()
      const tokA = readCodexAuth()?.tokens?.access_token
      usageFor = (tok) => (tok === tokA ? new Response('', { status: 401 }) : json(200, usageBody(10, 10)))
      await c.codexPollOnce()
      expect(readCodexUsage(a)?.error_kind).toBe('active_expired')
      expect(fetchLog.some((f) => f.url.includes('oauth/token'))).toBe(false)
      expect(readCodexSlot(a)?.needs_login).toBeUndefined()
    })

    it('非使用中帳號 token 快過期：refresh 成功並寫回 slot', async () => {
      const { b } = setup2(7 * 24 * 3600, 3600)
      const c = make()
      const newAccess = mkJwt({ exp: nowSecNum() + 86400 * 30, who: 'ub-new' })
      refreshResp = () => json(200, { access_token: newAccess, refresh_token: 'ref_ub_new' })
      await c.codexPollOnce()
      const slot = readCodexSlot(b)
      expect(slot?.auth.tokens?.access_token).toBe(newAccess)
      expect(slot?.auth.tokens?.refresh_token).toBe('ref_ub_new')
      expect(fetchLog.some((f) => f.auth === `Bearer ${newAccess}`)).toBe(true)
    })

    it('非使用中帳號 refresh 回 invalid_grant：標 needs_login', async () => {
      const { b } = setup2(7 * 24 * 3600, 3600)
      const c = make()
      await c.codexPollOnce()
      expect(readCodexSlot(b)?.needs_login).toBe(true)
      expect(c.getState().codexAccounts.find((x) => x.id === b)?.needs_login).toBe(true)
    })

    it('refresh 暫時失敗：不標記', async () => {
      const { b } = setup2(7 * 24 * 3600, 3600)
      const c = make()
      refreshResp = () => new Response('', { status: 500 })
      await c.codexPollOnce()
      expect(readCodexSlot(b)?.needs_login).toBeUndefined()
    })

    it('sync back：auth.json 被 codex 更新後，輪詢把新 token 寫回 slot', async () => {
      const { a } = setup2()
      const c = make()
      const cur = readCodexAuth() as CodexAuth
      const newer: CodexAuth = {
        ...cur,
        tokens: { ...cur.tokens, refresh_token: 'ref_ua_rotated' },
        last_refresh: '2026-11-18T00:00:00Z'
      }
      writeCodexAuth(newer)
      await c.codexPollOnce()
      expect(readCodexSlot(a)?.auth.tokens?.refresh_token).toBe('ref_ua_rotated')
    })

    it('取不到 codex.lock 時略過本輪', async () => {
      setup2()
      const c = make()
      const l = acquireFileLock(paths.codexLockFile(), { staleMs: 60_000 })
      expect(await c.codexPollOnce()).toBe(false)
      expect(fetchLog.length).toBe(0)
      l?.release()
    })
  })

  describe('未安裝', () => {
    it('codexInstalled=false，輪詢不呼叫 fetch', async () => {
      setup2()
      const c = make({ findCodex: async () => null })
      expect(await c.codexPollOnce()).toBe(false)
      expect(fetchLog.length).toBe(0)
      expect(c.getState().codexInstalled).toBe(false)
      const r = await c.codexSwitch('abcdef')
      expect(r.ok).toBe(false)
    })
  })

  describe('手動切換', () => {
    it('成功：auth.json 換成目標帳號，並注入 codex resume --last', async () => {
      const { b } = setup2()
      const c = make()
      setProcs([shell, interactive(200)])
      const r = await c.codexSwitch(b)
      expect(r.ok).toBe(true)
      expect(codexIdentity(readCodexAuth())?.email).toBe('b@x.com')
      expect(killed).toContain(200)
      expect(injected.length).toBe(1)
      expect(injected[0].pid).toBe(100)
      expect(injected[0].line.startsWith('codex')).toBe(true)
      expect(injected[0].line).toContain('resume')
      expect(injected[0].line).toContain('--last')
      expect(c.getState().codexCurrent).toBe(b)
      expect(lockFree()).toBe(true)
    })

    it('未儲存的登入：拒絕且不改 auth.json', async () => {
      const { b } = setup2()
      const c = make()
      const stranger = mkAuth('uz', 'z@x.com')
      writeCodexAuth(stranger)
      const r = await c.codexSwitch(b)
      expect(r.ok).toBe(false)
      expect(codexIdentity(readCodexAuth())?.email).toBe('z@x.com')
      expect(lockFree()).toBe(true)
    })

    it('有 codex 派工在執行：拒絕', async () => {
      const { b } = setup2()
      const c = make()
      registerRunning({
        id: 'r1',
        pid: process.pid,
        role: 'implement' as never,
        provider: 'codex',
        model: 'm',
        slot_id: b,
        account: 'b@x.com',
        cwd: 'C:\\x',
        out: 'o',
        started_at: Date.now()
      })
      const r = await c.codexSwitch(b)
      unregisterRunning('r1')
      expect(r.ok).toBe(false)
      expect(codexIdentity(readCodexAuth())?.email).toBe('a@x.com')
    })

    it('拿不到鎖：回 BUSY', async () => {
      const { b } = setup2()
      const c = make()
      const l = acquireFileLock(paths.codexLockFile(), { staleMs: 60_000 })
      const r = await c.codexSwitch(b)
      l?.release()
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('BUSY')
      expect(codexIdentity(readCodexAuth())?.email).toBe('a@x.com')
    })

    it('互動式 codex 被結束；有 noninteractive 存活時 daemon 不被 kill', async () => {
      const { b } = setup2()
      const c = make()
      setProcs([shell, interactive(200), mcpChild(201, 200), daemon(300, 200), exec(400)])
      const r = await c.codexSwitch(b)
      expect(r.ok).toBe(true)
      expect(killed).toEqual(expect.arrayContaining([200, 201]))
      // 子到父
      expect(killed.indexOf(201)).toBeLessThan(killed.indexOf(200))
      expect(killed).not.toContain(300)
      expect(treeKilled).not.toContain(300)
      expect(killed).not.toContain(400)
      expect(codexIdentity(readCodexAuth())?.email).toBe('b@x.com')
    })

    it('沒有 noninteractive 時 daemon 被結束', async () => {
      const { b } = setup2()
      const c = make()
      setProcs([shell, interactive(200), daemon(300, 200)])
      const r = await c.codexSwitch(b)
      expect(r.ok).toBe(true)
      expect(killed).toContain(200)
      expect(killed).not.toContain(300) // 單獨結束互動式，不連 daemon
      expect(treeKilled).toContain(300) // daemon 在確認沒有 noninteractive 後才另外結束
    })

    it('等 codex 結束逾時：abort，不切換', async () => {
      const { b } = setup2()
      const c2 = make({
        pidAlive: () => true,
        cli: {
          listProcesses: async () => procs,
          kill: async () => false,
          killOne: async () => false,
          inject: async () => true,
          injectSubmit: async () => false
        }
      })
      setProcs([shell, interactive(200)])
      const r = await c2.codexSwitch(b)
      expect(r.ok).toBe(false)
      expect(codexIdentity(readCodexAuth())?.email).toBe('a@x.com')
      expect(lockFree()).toBe(true)
    })

    it('多個 shell：只有第一個用 --last，其餘開 picker 並通知', async () => {
      const { b } = setup2()
      const c = make()
      const shell2: ProcInfo = { ...shell, pid: 110 }
      setProcs([shell, shell2, interactive(200, 100), interactive(210, 110)])
      const r = await c.codexSwitch(b)
      expect(r.ok).toBe(true)
      expect(injected.length).toBe(2)
      expect(injected.filter((i) => i.line.includes('--last')).length).toBe(1)
      expect(notes.some((n) => n.title.length > 0)).toBe(true)
    })
  })

  describe('codexTick', () => {
    it('limit_reached：自動切換並附 continue_prompt', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCodexUsage(a, mkUsage({ limit_reached: true }))
      writeCodexUsage(b, mkUsage())
      setProcs([shell, interactive(200)])
      await c.ensureCodexDetected()
      await c.codexTick()
      expect(codexIdentity(readCodexAuth())?.email).toBe('b@x.com')
      expect(injected.length).toBe(1)
      expect(injected[0].line).toContain('繼續')
      expect(notes.some((n) => n.body.includes('A'))).toBe(true)
    })

    it('達門檻但有互動 codex：只通知一次，不切換', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCodexUsage(
        a,
        mkUsage({ five_hour: { used_percent: 99, resets_at: nowSecNum() + 3600 } })
      )
      writeCodexUsage(b, mkUsage())
      setProcs([shell, interactive(200)])
      await c.ensureCodexDetected()
      await c.codexTick()
      await c.codexTick()
      expect(notes.length).toBe(1)
      expect(codexIdentity(readCodexAuth())?.email).toBe('a@x.com')
    })

    it('沒有可用帳號：通知全部用完（同一重置時間只通知一次）', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCodexUsage(a, mkUsage({ limit_reached: true }))
      writeCodexUsage(b, mkUsage({ limit_reached: true }))
      setProcs([shell, interactive(200)])
      await c.ensureCodexDetected()
      await c.codexTick()
      await c.codexTick()
      expect(notes.length).toBe(1)
      expect(codexIdentity(readCodexAuth())?.email).toBe('a@x.com')
    })

    it('未儲存的登入：不切換', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCodexUsage(a, mkUsage({ limit_reached: true }))
      writeCodexUsage(b, mkUsage())
      writeCodexAuth(mkAuth('uz', 'z@x.com'))
      await c.ensureCodexDetected()
      await c.codexTick()
      expect(codexIdentity(readCodexAuth())?.email).toBe('z@x.com')
    })

    it('codexTick 丟例外時，Claude 的 tick 仍正常執行且 tick() 不丟例外', async () => {
      setup2()
      const c = make()
      await c.ensureCodexDetected()
      const spy = vi
        .spyOn(c as unknown as { codexTickInner: () => Promise<void> }, 'codexTickInner')
        .mockRejectedValue(new Error('boom'))
      const claude = vi.spyOn(c as unknown as { tickInner: () => Promise<void> }, 'tickInner')
      await expect(c.tick()).resolves.toBeUndefined()
      expect(spy).toHaveBeenCalled()
      expect(claude).toHaveBeenCalled()
      expect(c.getState().events.some((e) => e.level === 'error')).toBe(true)
    })

    it('Claude 的 tickInner 丟例外時，codexTick 仍執行', async () => {
      setup2()
      const c = make()
      await c.ensureCodexDetected()
      vi.spyOn(c as unknown as { tickInner: () => Promise<void> }, 'tickInner').mockRejectedValue(
        new Error('boom')
      )
      const codex = vi.spyOn(
        c as unknown as { codexTickInner: () => Promise<void> },
        'codexTickInner'
      )
      await c.tick()
      expect(codex).toHaveBeenCalled()
    })
  })

  describe('新增帳號', () => {
    it('完成時存成 slot，且目前的 auth.json 不變；login/ 被清空', async () => {
      setup2()
      const before = JSON.stringify(readCodexAuth())
      const c = make()
      const r = await c.codexStartLogin()
      expect(r.ok).toBe(true)
      expect(launchHome).toBe(paths.codexLoginDir())
      expect(c.getState().codexLogin.state).toBe('waiting')
      const newAuth = mkAuth('uc', 'c@x.com')
      fs.writeFileSync(path.join(paths.codexLoginDir(), 'auth.json'), JSON.stringify(newAuth))
      await c.codexLoginTick()
      expect(c.getState().codexLogin.state).toBe('done')
      expect(listCodexSlots().some((s) => s.email === 'c@x.com')).toBe(true)
      expect(JSON.stringify(readCodexAuth())).toBe(before)
      expect(fs.existsSync(path.join(paths.codexLoginDir(), 'auth.json'))).toBe(false)
      expect(treeKilled).toContain(9001)
      expect(lockFree()).toBe(true)
    })

    it('逾時：failed 並清掉 login/', async () => {
      setup2()
      let clock = Date.now()
      const c = make({ now: () => clock })
      await c.codexStartLogin()
      fs.writeFileSync(path.join(paths.codexLoginDir(), 'junk.txt'), 'x')
      clock += 11 * 60 * 1000
      await c.codexLoginTick()
      expect(c.getState().codexLogin.state).toBe('failed')
      expect(fs.existsSync(paths.codexLoginDir())).toBe(false)
      expect(treeKilled).toContain(9001)
    })

    it('取消：回到 idle 並清掉 login/', async () => {
      setup2()
      const c = make()
      await c.codexStartLogin()
      fs.writeFileSync(path.join(paths.codexLoginDir(), 'auth.json'), '{"partial":')
      const r = await c.codexCancelLogin()
      expect(r.ok).toBe(true)
      expect(c.getState().codexLogin.state).toBe('idle')
      expect(fs.existsSync(paths.codexLoginDir())).toBe(false)
      expect(treeKilled).toContain(9001)
    })

    it('子程序結束但沒有 auth.json：failed', async () => {
      setup2()
      const c = make()
      await c.codexStartLogin()
      alive.delete(9001)
      await c.codexLoginTick()
      expect(c.getState().codexLogin.state).toBe('failed')
    })
  })

  describe('其他手動操作', () => {
    it('儲存目前登入、重新命名、刪除（使用中不可刪）', async () => {
      const authA = mkAuth('ua', 'a@x.com')
      writeCodexAuth(authA)
      const c = make()
      expect((await c.codexSaveCurrent('Main')).ok).toBe(true)
      const [slot] = listCodexSlots()
      expect(slot.name).toBe('Main')
      expect((await c.codexRename(slot.id, 'Renamed')).ok).toBe(true)
      expect(readCodexSlot(slot.id)?.name).toBe('Renamed')
      const del = await c.codexDelete(slot.id)
      expect(del.ok).toBe(false)
      expect(readCodexSlot(slot.id)).not.toBeNull()
      writeCodexAuth(mkAuth('ub', 'b@x.com'))
      expect((await c.codexDelete(slot.id)).ok).toBe(true)
      expect(readCodexSlot(slot.id)).toBeNull()
    })

    it('codexModels 讀 models_cache.json 中 visibility 為 list 的 slug', () => {
      fs.writeFileSync(
        paths.codexModelsCacheFile(),
        JSON.stringify({
          models: [
            { slug: 'gpt-a', visibility: 'list' },
            { slug: 'gpt-hidden', visibility: 'hide' }
          ]
        })
      )
      const c = make()
      expect(c.getState().codexModels).toEqual(['gpt-a'])
    })

    it('codexAuthState：不存在 none、非 chatgpt、未儲存 unsaved、已儲存 ok', () => {
      const c = make()
      expect(c.getState().codexAuthState).toBe('none')
      fs.writeFileSync(paths.codexAuthFile(), JSON.stringify({ auth_mode: 'apikey' }))
      expect(c.getState().codexAuthState).toBe('not_chatgpt')
      writeCodexAuth(mkAuth('uz', 'z@x.com'))
      expect(c.getState().codexAuthState).toBe('unsaved')
      saveCodexAuthAsSlot(mkAuth('uz', 'z@x.com'))
      expect(c.getState().codexAuthState).toBe('ok')
      fs.writeFileSync(paths.codexAuthFile(), '{broken')
      expect(c.getState().codexAuthState).toBe('broken')
    })
  })

  describe('審查修正', () => {
    it('取得鎖之後再檢查一次派工：有 codex 派工就放鎖回 BUSY', async () => {
      const { b } = setup2()
      const c = make()
      const rec = {
        id: 'r2',
        pid: process.pid,
        role: 'implement' as never,
        provider: 'codex' as const,
        model: 'm',
        slot_id: b,
        account: 'b@x.com',
        cwd: 'C:\\x',
        out: 'o',
        started_at: Date.now()
      }
      // 第一次檢查看不到派工，取鎖後的第二次才看到
      let calls = 0
      vi.spyOn(dispatchlog, 'listRunning').mockImplementation(() => (++calls >= 2 ? [rec] : []))
      const r = await c.codexSwitch(b)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('BUSY')
      expect(calls).toBe(2)
      expect(codexIdentity(readCodexAuth())?.email).toBe('a@x.com')
      expect(lockFree()).toBe(true)
    })

    it('switchCodexFile 丟例外：已結束的 codex 仍接續原帳號、回 fail、放鎖', async () => {
      const { b } = setup2()
      const c = make()
      setProcs([shell, interactive(200)])
      vi.spyOn(codexacc, 'switchCodexFile').mockImplementation(() => {
        throw new Error('boom')
      })
      const r = await c.codexSwitch(b)
      expect(r.ok).toBe(false)
      expect(killed).toContain(200)
      expect(injected.length).toBe(1)
      expect(injected[0].line).toContain('resume')
      expect(codexIdentity(readCodexAuth())?.email).toBe('a@x.com')
      expect(lockFree()).toBe(true)
    })

    it('自動切換失敗（例外）：設定重試暫停，第二次 tick 不再結束 codex', async () => {
      const { a, b } = setup2()
      const c = make()
      writeCodexUsage(a, mkUsage({ limit_reached: true }))
      writeCodexUsage(b, mkUsage())
      setProcs([shell, interactive(200)])
      vi.spyOn(codexacc, 'switchCodexFile').mockImplementation(() => {
        throw new Error('boom')
      })
      await c.ensureCodexDetected()
      await c.codexTick()
      const n = killed.length
      expect(n).toBeGreaterThan(0)
      setProcs([shell, interactive(201)])
      await c.codexTick()
      expect(killed.length).toBe(n)
    })

    it('codexPollOnce 超過總時間上限就停止處理剩下的 slot', async () => {
      setup2()
      let clock = Date.now()
      const c = make({ now: () => clock })
      usageFor = () => {
        clock += 6 * 60 * 1000
        return json(200, usageBody(10, 10))
      }
      await c.codexPollOnce()
      expect(fetchLog.filter((x) => x.url.includes('usage')).length).toBe(1)
    })

    it('codex.lock 過期時間為 10 分鐘', () => {
      expect(codexacc.CODEX_LOCK_STALE_MS).toBe(10 * 60 * 1000)
    })

    it('結束登入流程：只殺 ctx.pid 與 login/ 下的程序，不殺別處的 codex login', async () => {
      setup2()
      const c = make()
      await c.codexStartLogin()
      const mine: ProcInfo = {
        pid: 9100,
        ppid: 9001,
        name: 'codex.exe',
        cmdline: 'C:\\x\\codex.exe login --home ' + paths.codexLoginDir(),
        created: 1
      }
      const theirs: ProcInfo = {
        pid: 9200,
        ppid: 1,
        name: 'codex.exe',
        cmdline: 'C:\\n\\node_modules\\@openai\\codex\\vendor\\codex.exe login',
        created: 1
      }
      procs = [mine, theirs]
      await c.codexCancelLogin()
      expect(treeKilled).toContain(9001)
      expect(treeKilled).toContain(9100)
      expect(treeKilled).not.toContain(9200)
    })

    it('結束登入流程：ctx.pid 已不存活就不 kill', async () => {
      setup2()
      const c = make()
      await c.codexStartLogin()
      alive.delete(9001)
      await c.codexCancelLogin()
      expect(treeKilled).not.toContain(9001)
    })
  })
})
