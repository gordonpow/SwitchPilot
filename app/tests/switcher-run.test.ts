import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { acquireFileLock } from '../src/core/filelock'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  codexAuthFile,
  codexExhaustedFile,
  codexLockFile,
  codexSlotsDir,
  codexUsageDir,
  copilotConfigFile,
  copilotExhaustedFile,
  copilotLockFile,
  copilotSlotsDir,
  agyExhaustedFile,
  agyLockFile,
  agyQuotaDir,
  configFile,
  agySlotsDir,
  dispatchDir,
  dispatchRunningDir,
  routingFile,
  slotsDir,
  usageApiDir
} from '../src/core/paths'
import { readJson, writeJsonAtomic } from '../src/core/storage'
import { useTempEnv } from './helpers'

const ROOT = path.resolve(__dirname, '..')
const SCRIPT = path.join(ROOT, 'resources', 'scripts', 'switcher-run.cjs')
const FAKE_AGY = path.join(__dirname, 'fixtures', 'fake-agy.cjs')
const FAKE_CODEX = path.join(__dirname, 'fixtures', 'fake-codex.cjs')
const FAKE_COPILOT = path.join(__dirname, 'fixtures', 'fake-copilot.cjs')
const MODEL = 'gemini-3.8-flash-high'
const CMODEL = 'gpt-6.1-sol'

interface RunOut {
  code: number
  stdout: string
  stderr: string
  result: Record<string, unknown> & { attempts: Record<string, unknown>[] }
}

const blob = (email: string): string =>
  JSON.stringify({
    id_token_email: email,
    token: {
      access_token: 'SECRET-ACCESS-' + email,
      refresh_token: 'SECRET-REFRESH',
      expiry: '2099-01-01T00:00:00Z'
    }
  })

describe('switcher-run.cjs', () => {
  const root = useTempEnv()
  const f = (n: string): string => path.join(root(), n)
  const credFile = (): string => f('fake-cred.json')
  const agyLog = (): string => f('agy.log.jsonl')
  const promptFile = (): string => f('prompt.txt')
  const outFile = (): string => f('out.txt')

  function addSlot(id: string, email: string): void {
    writeJsonAtomic(path.join(agySlotsDir(), `${id}.json`), {
      id,
      name: email.split('@')[0],
      email,
      user: 'u-' + id,
      blob: blob(email),
      saved_at: 1000 + Number.parseInt(id, 16)
    })
  }
  function setActive(email: string | null): void {
    if (email === null) fs.rmSync(credFile(), { force: true })
    else writeJsonAtomic(credFile(), { user: 'u', blob: blob(email) })
  }
  function addClaudeSlot(id: string, email: string): void {
    writeJsonAtomic(path.join(slotsDir(), `${id}.json`), {
      id,
      name: email.split('@')[0],
      email,
      saved_at: 1000
    })
  }
  const activeEmail = (): string | null => {
    const v = readJson(credFile(), null) as { blob: string } | null
    return v ? (JSON.parse(v.blob) as { id_token_email: string }).id_token_email : null
  }
  const calls = (): { argv: string[]; email: string | null; mode: string }[] =>
    fs.existsSync(agyLog())
      ? fs
          .readFileSync(agyLog(), 'utf-8')
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { argv: string[]; email: string | null; mode: string })
      : []

  function run(
    extra: string[] = [],
    env: Record<string, string | undefined> = {},
    opts: { prompt?: string; role?: string; promptPath?: string } = {}
  ): Promise<RunOut> {
    fs.writeFileSync(promptFile(), opts.prompt ?? '請實作功能 X')
    const args = [
      SCRIPT,
      '--role',
      opts.role ?? 'implement',
      '--prompt',
      opts.promptPath ?? promptFile(),
      '--out',
      outFile(),
      '--cwd',
      root(),
      '--agy',
      FAKE_AGY,
      ...extra
    ]
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        env: {
          ...process.env,
          SWITCHPILOT_TEST: '1',
          SWITCHPILOT_FAKE_AGYCRED: credFile(),
          SWITCHPILOT_FAKE_PROCS: f('procs.json'),
          FAKE_AGY_LOG: agyLog(),
          FAKE_AGY_COUNTER: f('agy.counter'),
          ...env
        },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf-8')))
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString('utf-8')))
      child.on('error', reject)
      child.on('close', (code) => {
        const last = stdout.trim().split(/\r?\n/).pop() ?? ''
        let result = {} as RunOut['result']
        try {
          result = JSON.parse(last) as RunOut['result']
        } catch {
          /* 參數錯誤時沒有 JSON */
        }
        resolve({ code: code ?? -1, stdout, stderr, result })
      })
    })
  }

  const quotaOf = (rem: number, reset: number): unknown => ({
    ts: 1,
    tier: null,
    error: null,
    models: { [MODEL]: { remaining: rem, resetAt: reset } }
  })
  const future = (sec: number): number => Math.floor(Date.now() / 1000) + sec

  it('成功：用目前帳號執行、寫 out、傳正確參數、寫 dispatch、釋放鎖且刪除登記檔', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    const r = await run(['--allow', 'npm test'], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.status).toBe('ok')
    expect(r.result.provider).toBe('agy')
    expect(r.result.model).toBe(MODEL)
    expect(r.result.agy_account_email).toBe('a@x.com')
    expect(fs.readFileSync(outFile(), 'utf-8')).toContain('實作完成')
    const [c] = calls()
    expect(c.argv.slice(0, 4)).toEqual(['--mode', 'accept-edits', '--model', MODEL])
    expect(c.argv[c.argv.indexOf('-p') + 1]).toBe('請實作功能 X')
    expect(c.argv[c.argv.indexOf('--log-file') + 1]).toBe(outFile() + '.agy.log')
    expect(fs.existsSync(agyLockFile())).toBe(false)
    const files = fs.readdirSync(dispatchDir()).filter((f) => f.endsWith('.json'))
    expect(files).toHaveLength(1)
    const d = fs.readFileSync(path.join(dispatchDir(), files[0]), 'utf-8')
    expect(d).not.toContain('請實作功能 X')
    expect(d).not.toContain('SECRET')
    expect(JSON.parse(d)).toMatchObject({ role: 'implement', status: 'ok' })
    expect(r.stdout + r.stderr).not.toContain('SECRET')

    // 驗證執行完成後 running 登記已刪除
    const runningFiles = fs.existsSync(dispatchRunningDir())
      ? fs.readdirSync(dispatchRunningDir())
      : []
    expect(runningFiles).toHaveLength(0)
  })

  it('執行前 dead pid 被清除', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    fs.mkdirSync(dispatchRunningDir(), { recursive: true })
    writeJsonAtomic(path.join(dispatchRunningDir(), 'dead.json'), {
      id: 'dead',
      pid: 99999999, // 不存活 PID
      role: 'implement',
      provider: 'agy',
      model: MODEL,
      slot_id: 'aaaaaa',
      account: 'a@x.com',
      cwd: root(),
      out: outFile(),
      started_at: 1000
    })

    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(fs.existsSync(path.join(dispatchRunningDir(), 'dead.json'))).toBe(false)
  })

  it('N 上限：達上限時記 account_busy 並換清單下一項委派 Claude', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    // 設定 N=1
    writeJsonAtomic(routingFile(), {
      version: 1,
      max_concurrent_per_account: 1,
      roles: {
        implement: [
          { provider: 'agy', model: MODEL },
          { provider: 'claude', model: 'sonnet' }
        ]
      }
    })
    // 登記 1 筆正在執行的任務（PID 用自身存活 PID）
    writeJsonAtomic(path.join(dispatchRunningDir(), 'busy1.json'), {
      id: 'busy1',
      pid: process.pid,
      role: 'implement',
      provider: 'agy',
      model: MODEL,
      slot_id: 'aaaaaa',
      account: 'a@x.com',
      cwd: root(),
      out: outFile(),
      started_at: Date.now()
    })

    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    // 因 N=1 且已有 1 筆，記 account_busy，改委派 Claude sonnet（exit 10）
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('account_busy')
    expect(r.result.status).toBe('delegate')
    expect(calls()).toHaveLength(0)
  })

  it('無 Claude 備援且 account_busy 時的失敗訊息', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    writeJsonAtomic(routingFile(), {
      version: 1,
      max_concurrent_per_account: 1,
      roles: {
        implement: [{ provider: 'agy', model: MODEL }]
      }
    })
    writeJsonAtomic(path.join(dispatchRunningDir(), 'busy1.json'), {
      id: 'busy1',
      pid: process.pid,
      role: 'implement',
      provider: 'agy',
      model: MODEL,
      slot_id: 'aaaaaa',
      account: 'a@x.com',
      cwd: root(),
      out: outFile(),
      started_at: Date.now()
    })

    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(1)
    expect(r.result.status).toBe('failed')
    expect(r.result.message).toBe('agy 帳號同時執行的任務已達上限，且沒有 Claude 備援')
  })

  it('R-3 測試：N=1 時兩個子程序同時進入，第二個得到 account_busy', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    writeJsonAtomic(routingFile(), {
      version: 1,
      max_concurrent_per_account: 1,
      roles: {
        implement: [
          { provider: 'agy', model: MODEL },
          { provider: 'claude', model: 'sonnet' }
        ]
      }
    })

    const out1 = f('out1.txt')
    const out2 = f('out2.txt')
    fs.writeFileSync(promptFile(), 'test prompt')

    // 第一個程序使用 fake-agy 睡 1200ms
    const p1 = run(['--out', out1], { FAKE_AGY_MODE: 'sleep', FAKE_AGY_SLEEP_MS: '1200' })
    // 等待 300ms 確保第一個子程序已取得鎖、完成登記並進入執行
    await new Promise((r) => setTimeout(r, 300))

    // 第二個程序進入
    const p2 = run(['--out', out2], { FAKE_AGY_MODE: 'ok' })

    const [r1, r2] = await Promise.all([p1, p2])

    // 第一個程序成功完成
    expect(r1.code).toBe(0)
    expect(r1.result.status).toBe('ok')

    // 第二個程序因 N=1 得到 account_busy，改委派 Claude（exit 10）
    expect(r2.code).toBe(10)
    expect(r2.result.status).toBe('delegate')
    expect(r2.result.attempts[0].outcome).toBe('account_busy')
  }, 25000)

  it('exit 0 且輸出含 quota／429 字樣仍算成功（R-4）', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    const r = await run([], { FAKE_AGY_MODE: 'quota_text_ok' })
    expect(r.code).toBe(0)
    expect(r.result.status).toBe('ok')
    expect(calls()).toHaveLength(1)
    expect(fs.existsSync(agyExhaustedFile())).toBe(false)
  })

  it('額度錯誤：標記 exhausted（用快取 resetAt）、切換到下一個帳號重跑（R-2: 先 unregister 再取鎖換帳號）', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    const reset = future(7200)
    writeJsonAtomic(path.join(agyQuotaDir(), 'aaaaaa.json'), quotaOf(0.5, reset))
    const r = await run([], { FAKE_AGY_SEQ: 'quota_stderr,ok' })
    expect(r.code).toBe(0)
    expect(r.result.agy_account_email).toBe('b@x.com')
    expect(r.result.attempts.map((a) => a.outcome)).toEqual(['quota_exhausted', 'ok'])
    expect(calls().map((c) => c.email)).toEqual(['a@x.com', 'b@x.com'])
    expect(activeEmail()).toBe('b@x.com')
    const ex = readJson(agyExhaustedFile()) as Record<string, number>
    expect(ex[`aaaaaa|${MODEL}`]).toBe(reset)
    // 結束時無殘留登記
    const runningFiles = fs.existsSync(dispatchRunningDir())
      ? fs.readdirSync(dispatchRunningDir())
      : []
    expect(runningFiles).toHaveLength(0)
  })

  it('log 中的結構化額度字樣（exit 1）也換帳號；無快取時 until 為 now+5h', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    const r = await run([], { FAKE_AGY_SEQ: 'quota_log,ok' })
    expect(r.code).toBe(0)
    const ex = readJson(agyExhaustedFile()) as Record<string, number>
    const until = ex[`aaaaaa|${MODEL}`]
    const now = Math.floor(Date.now() / 1000)
    expect(until).toBeGreaterThan(now + 5 * 3600 - 120)
    expect(until).toBeLessThanOrEqual(now + 5 * 3600 + 5)
  })

  it('快取顯示額度見底的帳號被排除，剩餘多者優先', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    addSlot('cccccc', 'c@x.com')
    setActive(null)
    const reset = future(3600)
    writeJsonAtomic(path.join(agyQuotaDir(), 'aaaaaa.json'), quotaOf(0, reset))
    writeJsonAtomic(path.join(agyQuotaDir(), 'bbbbbb.json'), quotaOf(0.3, reset))
    writeJsonAtomic(path.join(agyQuotaDir(), 'cccccc.json'), quotaOf(0.9, reset))
    const r = await run(['--dry-run'])
    expect(r.result.agy_account_email).toBe('c@x.com')
  })

  it('全部 agy 帳號用完：回 delegate（exit 10）指出 claude 模型', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    const r = await run([], { FAKE_AGY_MODE: 'quota_stderr' })
    expect(r.code).toBe(10)
    expect(r.result).toMatchObject({ status: 'delegate', provider: 'claude', model: 'sonnet' })
    expect(r.result.attempts.map((a) => a.outcome)).toEqual([
      'quota_exhausted',
      'quota_exhausted',
      'delegate'
    ])
    expect(calls()).toHaveLength(2)
    // 再跑一次：兩個帳號都已標記，不再呼叫 agy
    const r2 = await run([], { FAKE_AGY_MODE: 'quota_stderr' })
    expect(r2.code).toBe(10)
    expect(calls()).toHaveLength(2)
  })

  it('權限被拒：回 failed，不換帳號', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    const r = await run([], { FAKE_AGY_MODE: 'noout' })
    expect(r.code).toBe(1)
    expect(r.result.status).toBe('failed')
    expect(r.result.message).toContain('允許清單')
    expect(calls()).toHaveLength(1)
    expect(fs.existsSync(agyExhaustedFile())).toBe(false)
  })

  it('其他失敗：不換帳號，改清單下一項（delegate）', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    const r = await run([], { FAKE_AGY_MODE: 'fail' })
    expect(r.code).toBe(10)
    expect(calls()).toHaveLength(1)
    expect(r.result.attempts[0].outcome).toBe('failed_exit_3')
  })

  it('dry-run：不執行、不切換、不寫 dispatch', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    writeJsonAtomic(agyExhaustedFile(), { [`aaaaaa|${MODEL}`]: future(3600) })
    const r = await run(['--dry-run'])
    expect(r.code).toBe(0)
    expect(r.result.agy_account_email).toBe('b@x.com')
    expect(calls()).toHaveLength(0)
    expect(activeEmail()).toBe('a@x.com')
    expect(fs.existsSync(dispatchDir())).toBe(false)
    expect(fs.existsSync(agyLockFile())).toBe(false)
  })

  it('agy 執行中：不切換到其他帳號', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    writeJsonAtomic(agyExhaustedFile(), { [`aaaaaa|${MODEL}`]: future(3600) })
    writeJsonAtomic(f('procs.json'), [{ pid: 99, ppid: 1, name: 'agy.exe', cmdline: 'agy', created: 0 }])
    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('skipped_agy_running')
    expect(calls()).toHaveLength(0)
    expect(activeEmail()).toBe('a@x.com')
  })

  it('執行中登記（running）存在時也不切換到其他帳號', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    writeJsonAtomic(agyExhaustedFile(), { [`aaaaaa|${MODEL}`]: future(3600) })
    // a@x.com 額度已用完，候選是 b@x.com；但已有 running 任務
    writeJsonAtomic(path.join(dispatchRunningDir(), 'active-run.json'), {
      id: 'active-run',
      pid: process.pid,
      role: 'implement',
      provider: 'agy',
      model: MODEL,
      slot_id: 'aaaaaa',
      account: 'a@x.com',
      cwd: root(),
      out: outFile(),
      started_at: Date.now()
    })
    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('skipped_agy_running')
    expect(calls()).toHaveLength(0)
    expect(activeEmail()).toBe('a@x.com')
  })

  it('鎖被他人持有：不執行 agy、不切換，改清單下一項，且不刪他人的鎖', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    writeJsonAtomic(agyLockFile(), { pid: process.pid, ts: Date.now() })
    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('agy_busy')
    expect(calls()).toHaveLength(0)
    expect(fs.existsSync(agyLockFile())).toBe(true)
  })

  it('持有者已不存活的鎖會被接手並在結束時釋放', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    writeJsonAtomic(agyLockFile(), { pid: 2147483000, ts: Date.now() })
    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(fs.existsSync(agyLockFile())).toBe(false)
  })

  it.each([['a"b'], ['npm *'], ['x?y'], ['a\nb'], ['x'.repeat(201)], ['']])(
    '--allow 不合法（%j）exit 2',
    async (bad) => {
      addSlot('aaaaaa', 'a@x.com')
      setActive('a@x.com')
      const r = await run(['--allow', bad])
      expect(r.code).toBe(2)
      expect(calls()).toHaveLength(0)
    }
  )

  it('無效 role、缺少提示檔、非測試環境用 --agy 都是 exit 2', async () => {
    expect((await run([], {}, { role: 'nope' })).code).toBe(2)
    expect((await run([], {}, { promptPath: f('missing.txt') })).code).toBe(2)
    const r = await run([], { SWITCHPILOT_TEST: '' })
    expect(r.code).toBe(2)
    expect(calls()).toHaveLength(0)
  })

  it('claude 項目：若 Claude 帳號可用，回 delegate（exit 10）', async () => {
    addClaudeSlot('c1', 'claude@x.com')
    const r = await run([], {}, { role: 'spec_review' })
    expect(r.code).toBe(10)
    expect(r.result).toMatchObject({ status: 'delegate', provider: 'claude', model: 'sonnet' })
  })

  it('AC-13 遞補：全部 Claude 帳號不可用時，改用清單下一個 agy 項目（exit 0）', async () => {
    // spec 預設為 Claude Opus -> agy claude-opus-4-6-thinking
    addClaudeSlot('c1', 'claude@x.com')
    // 標記 c1 額度滿
    writeJsonAtomic(path.join(usageApiDir(), 'c1.json'), {
      slot_id: 'c1',
      ts: Math.floor(Date.now() / 1000) - 10,
      saved_at: 1000,
      five_hour: { used_percentage: 100, resets_at: Math.floor(Date.now() / 1000) + 3600 }
    })

    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')

    const r = await run([], { FAKE_AGY_MODE: 'ok' }, { role: 'spec' })
    expect(r.code).toBe(0)
    expect(r.result.status).toBe('ok')
    expect(r.result.provider).toBe('agy')
    expect(r.result.model).toBe('claude-opus-4-6-thinking')
    expect(r.result.attempts[0]).toMatchObject({
      provider: 'claude',
      model: 'opus',
      outcome: 'claude_exhausted'
    })
    expect(r.result.attempts[1]).toMatchObject({
      provider: 'agy',
      model: 'claude-opus-4-6-thinking',
      outcome: 'ok'
    })
  })

  it('R-9 失敗訊息：Claude 帳號額度用完且 agy 項目無法執行', async () => {
    addClaudeSlot('c1', 'claude@x.com')
    writeJsonAtomic(path.join(usageApiDir(), 'c1.json'), {
      slot_id: 'c1',
      ts: Math.floor(Date.now() / 1000) - 10,
      saved_at: 1000,
      five_hour: { used_percentage: 100, resets_at: Math.floor(Date.now() / 1000) + 3600 }
    })

    // 沒有任何 agy 帳號
    const r = await run([], {}, { role: 'spec' })
    expect(r.code).toBe(1)
    expect(r.result.status).toBe('failed')
    expect(r.result.message).toBe('Claude 帳號額度都已用完，且 agy 項目都無法執行')
  })

  it('長提示改傳檔案路徑（不截斷）', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    const r = await run([], { FAKE_AGY_MODE: 'ok' }, { prompt: '長'.repeat(20001) })
    expect(r.code).toBe(0)
    const argv = calls()[0].argv
    expect(argv[argv.indexOf('-p') + 1]).toBe(`請完整讀取並照做檔案 ${promptFile()} 中的指示。`)
    expect(fs.readFileSync(promptFile(), 'utf-8')).toHaveLength(20001)
  })

  it('settings 為正確 JSON（跳脫反斜線），未指定時用預設允許清單', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    await run(['--allow', 'node C:\\x\\a.js', '--allow', 'npm test'], { FAKE_AGY_MODE: 'ok' })
    let argv = calls()[0].argv
    expect(JSON.parse(argv[argv.indexOf('--settings') + 1])).toEqual({
      permissions: { allow: ['command(node C:\\x\\a.js)', 'command(npm test)'] }
    })
    fs.rmSync(agyLog())
    await run([], { FAKE_AGY_MODE: 'ok' })
    argv = calls()[0].argv
    expect(JSON.parse(argv[argv.indexOf('--settings') + 1]).permissions.allow).toEqual([
      'command(npm test)',
      'command(npm run typecheck)',
      'command(npm run build)'
    ])
  })

  it('逾時：結束 agy 程序樹，不換帳號並釋放鎖', async () => {
    addSlot('aaaaaa', 'a@x.com')
    addSlot('bbbbbb', 'b@x.com')
    setActive('a@x.com')
    const r = await run([], { FAKE_AGY_MODE: 'sleep', SWITCHPILOT_RUN_TIMEOUT_MS: '800' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('timeout')
    expect(calls()).toHaveLength(1)
    expect(fs.existsSync(agyLockFile())).toBe(false)
  }, 20000)

  it('routing_enabled 為 false：直接 delegate 第一個 Claude 項目，不執行 agy', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    writeJsonAtomic(configFile(), { routing_enabled: false })
    writeJsonAtomic(routingFile(), {
      version: 1,
      roles: {
        implement: [
          { provider: 'agy', model: MODEL },
          { provider: 'claude', model: 'haiku' },
          { provider: 'claude', model: 'opus' }
        ]
      }
    })
    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.status).toBe('delegate')
    expect(r.result.provider).toBe('claude')
    expect(r.result.model).toBe('haiku')
    expect(r.result.message).toContain('disabled in SwitchPilot')
    expect(r.result.attempts).toEqual([])
    expect(calls()).toHaveLength(0)
  })

  it('routing_enabled 為 false 且清單沒有 Claude 項目：model 用 sonnet', async () => {
    writeJsonAtomic(configFile(), { routing_enabled: false })
    writeJsonAtomic(routingFile(), {
      version: 1,
      roles: { implement: [{ provider: 'agy', model: MODEL }] }
    })
    const r = await run([], { FAKE_AGY_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.model).toBe('sonnet')
    expect(calls()).toHaveLength(0)
  })

  it('dispatch 只保留最近 200 筆', async () => {
    addSlot('aaaaaa', 'a@x.com')
    setActive('a@x.com')
    for (let i = 0; i < 205; i++)
      writeJsonAtomic(path.join(dispatchDir(), `${String(1000 + i).padStart(19, '0')}.json`), {})
    await run([], { FAKE_AGY_MODE: 'ok' })
    const names = fs.readdirSync(dispatchDir()).filter((f) => f.endsWith('.json'))
    expect(names).toHaveLength(200)
    expect(names).not.toContain(`${String(1000).padStart(19, '0')}.json`)
  })

  // ---- codex ----
  const codexLog = (): string => f('codex.log.jsonl')
  const mkJwt = (claims: Record<string, unknown>): string =>
    'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y'
  const codexAuthOf = (id: string, email: string): Record<string, unknown> => ({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: mkJwt({
        sub: 's-' + id,
        email,
        'https://api.openai.com/auth': { chatgpt_user_id: 'u-' + id, chatgpt_plan_type: 'pro' }
      }),
      access_token: mkJwt({ exp: 4102444800 }),
      refresh_token: 'SECRET-CODEX-REFRESH-' + id,
      account_id: 'acct-' + id
    },
    last_refresh: '2026-11-17T00:00:00Z'
  })
  function addCodexSlot(id: string, email: string): void {
    writeJsonAtomic(path.join(codexSlotsDir(), `${id}.json`), {
      id,
      name: email.split('@')[0],
      auth: codexAuthOf(id, email),
      saved_at: 1000 + Number.parseInt(id, 16)
    })
  }
  function setCodexActive(id: string, email: string): void {
    writeJsonAtomic(codexAuthFile(), codexAuthOf(id, email))
  }
  const codexActiveEmail = (): string | null => {
    const v = readJson(codexAuthFile(), null) as { tokens: { id_token: string } } | null
    if (!v) return null
    return (
      JSON.parse(Buffer.from(v.tokens.id_token.split('.')[1], 'base64url').toString()) as {
        email: string
      }
    ).email
  }
  const codexCalls = (): { argv: string[]; stdin: string; email: string | null; mode: string }[] =>
    fs.existsSync(codexLog())
      ? fs
          .readFileSync(codexLog(), 'utf-8')
          .split(/\r?\n/)
          .filter(Boolean)
          .map(
            (l) =>
              JSON.parse(l) as { argv: string[]; stdin: string; email: string | null; mode: string }
          )
      : []
  function useCodexRouting(accounts?: string[]): void {
    writeJsonAtomic(routingFile(), {
      version: 1,
      roles: {
        implement: [
          { provider: 'codex', model: CMODEL, ...(accounts ? { accounts } : {}) },
          { provider: 'claude', model: 'sonnet' }
        ]
      }
    })
  }
  const crun = (
    extra: string[] = [],
    env: Record<string, string | undefined> = {}
  ): Promise<RunOut> =>
    run(extra, {
      SWITCHPILOT_CODEX_BIN: FAKE_CODEX,
      FAKE_CODEX_LOG: codexLog(),
      FAKE_CODEX_COUNTER: f('codex.counter'),
      ...env
    })
  const codexUsage = (five: number, reset: number | null): unknown => ({
    ts: Math.floor(Date.now() / 1000),
    plan: 'pro',
    five_hour: { used_percent: five, resets_at: reset },
    weekly: null,
    limit_reached: false,
    error: null
  })

  it('codex 成功：用目前帳號、參數含 -o 且不含 --no-daemon、提示由 stdin 傳入、寫 dispatch、釋放鎖', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.provider).toBe('codex')
    expect(r.result.model).toBe(CMODEL)
    expect(r.result.codex_account_email).toBe('a@x.com')
    expect(r.result.note).toBeUndefined()
    expect(fs.readFileSync(outFile(), 'utf-8')).toContain('codex 實作完成')
    const [c] = codexCalls()
    expect(c.argv).toEqual([
      'exec',
      '-m',
      CMODEL,
      '-s',
      'workspace-write',
      '--skip-git-repo-check',
      '-C',
      root(),
      '-o',
      outFile(),
      '-'
    ])
    expect(c.stdin).toBe('請實作功能 X')
    expect(fs.existsSync(codexLockFile())).toBe(false)
    const files = fs.readdirSync(dispatchDir()).filter((n) => n.endsWith('.json'))
    const d = fs.readFileSync(path.join(dispatchDir(), files[0]), 'utf-8')
    expect(JSON.parse(d)).toMatchObject({ provider: 'codex', codex_account_email: 'a@x.com' })
    expect(d).not.toContain('SECRET')
    expect(r.stdout + r.stderr).not.toContain('SECRET')
    const running = fs.existsSync(dispatchRunningDir()) ? fs.readdirSync(dispatchRunningDir()) : []
    expect(running).toHaveLength(0)
  })

  it('codex：--allow 被忽略並在結果加 note', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    const r = await crun(['--allow', 'npm test'], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.note).toBe('allow ignored for codex')
    expect(codexCalls()[0].argv.join(' ')).not.toContain('npm test')
  })

  it('codex 切換：目前帳號已標記用完時 auth.json 換成目標 slot', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    writeJsonAtomic(codexExhaustedFile(), { [`aaaaaa|${CMODEL}`]: future(3600) })
    useCodexRouting()
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.codex_account_email).toBe('b@x.com')
    expect(codexCalls()[0].email).toBe('b@x.com')
    expect(codexActiveEmail()).toBe('b@x.com')
  })

  it('codex 額度錯誤：標記 exhausted（無達門檻視窗時為 now+5h）、換下一個帳號重跑', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    writeJsonAtomic(path.join(codexUsageDir(), 'aaaaaa.json'), codexUsage(10, future(7200)))
    useCodexRouting()
    const before = future(0)
    const r = await crun([], { FAKE_CODEX_SEQ: 'quota_stderr,ok' })
    expect(r.code).toBe(0)
    expect(r.result.codex_account_email).toBe('b@x.com')
    expect(r.result.attempts.map((a) => a.outcome)).toEqual(['quota_exhausted', 'ok'])
    expect(codexCalls().map((c) => c.email)).toEqual(['a@x.com', 'b@x.com'])
    expect(codexActiveEmail()).toBe('b@x.com')
    const ex = readJson(codexExhaustedFile()) as Record<string, number>
    expect(ex[`aaaaaa|${CMODEL}`]).toBeGreaterThanOrEqual(before + 5 * 3600 - 5)
    expect(ex[`aaaaaa|${CMODEL}`]).toBeLessThanOrEqual(before + 5 * 3600 + 60)
    const running = fs.existsSync(dispatchRunningDir()) ? fs.readdirSync(dispatchRunningDir()) : []
    expect(running).toHaveLength(0)
  })

  it('codex：全部帳號用完則改清單下一項（delegate，exit 10）', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    const r = await crun([], { FAKE_CODEX_MODE: 'quota_stderr' })
    expect(r.code).toBe(10)
    expect(r.result.provider).toBe('claude')
    expect(r.result.attempts.map((a) => a.outcome)).toEqual(['quota_exhausted', 'delegate'])
  })

  it('codex 互動式程序執行中：不切換，目前帳號不可用時改清單下一項', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    writeJsonAtomic(codexExhaustedFile(), { [`aaaaaa|${CMODEL}`]: future(3600) })
    useCodexRouting()
    writeJsonAtomic(f('procs.json'), [
      { pid: 99, ppid: 1, name: 'codex.exe', cmdline: 'C:/npm/node_modules/@openai/codex/vendor/codex.exe', created: 0 }
    ])
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('skipped_codex_running')
    expect(codexCalls()).toHaveLength(0)
    expect(codexActiveEmail()).toBe('a@x.com')
  })

  it('codex 目前 auth.json 是 apikey：不切換、不覆寫，outcome 為 switch_failed', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    writeJsonAtomic(codexAuthFile(), { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-SECRET' })
    useCodexRouting()
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts.some((a) => a.outcome === 'switch_failed')).toBe(true)
    expect(codexCalls()).toHaveLength(0)
    expect((readJson(codexAuthFile()) as { auth_mode: string }).auth_mode).toBe('apikey')
  })

  it('codex 額度錯誤後 exhausted 檔寫入且 codex.lock 已釋放', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    await crun([], { FAKE_CODEX_MODE: 'quota_stderr' })
    const ex = readJson(codexExhaustedFile()) as Record<string, number>
    expect(ex[`aaaaaa|${CMODEL}`]).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(path.dirname(codexExhaustedFile()), 'codex.lock'))).toBe(false)
  })

  it('codex 互動式程序執行中：目前使用中的帳號仍可直接用', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    writeJsonAtomic(f('procs.json'), [
      { pid: 99, ppid: 1, name: 'codex.exe', cmdline: 'C:/npm/node_modules/@openai/codex/vendor/codex.exe', created: 0 }
    ])
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.codex_account_email).toBe('a@x.com')
  })

  it('codex 其他派工執行中：不切換到其他帳號', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    writeJsonAtomic(codexExhaustedFile(), { [`aaaaaa|${CMODEL}`]: future(3600) })
    useCodexRouting()
    writeJsonAtomic(path.join(dispatchRunningDir(), 'other.json'), {
      id: 'other',
      pid: process.pid,
      role: 'implement',
      provider: 'codex',
      model: CMODEL,
      slot_id: 'aaaaaa',
      account: 'a@x.com',
      cwd: root(),
      out: outFile(),
      started_at: Date.now()
    })
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('skipped_codex_running')
    expect(codexActiveEmail()).toBe('a@x.com')
  })

  it('codex 未儲存的登入：不切換（不覆蓋）', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    setCodexActive('cccccc', 'unsaved@x.com')
    useCodexRouting()
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('skipped_unsaved_login')
    expect(codexCalls()).toHaveLength(0)
    expect(codexActiveEmail()).toBe('unsaved@x.com')
  })

  it('codex：exit 0 且回覆含 usage limit 字樣仍算成功，不標記 exhausted', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    const r = await crun([], { FAKE_CODEX_MODE: 'quota_text_ok' })
    expect(r.code).toBe(0)
    expect(r.result.status).toBe('ok')
    expect(fs.existsSync(codexExhaustedFile())).toBe(false)
  })

  it('codex 其他失敗：不換帳號、不標記 exhausted，改清單下一項；exit 0 無輸出也算失敗', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    let r = await crun([], { FAKE_CODEX_MODE: 'fail' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('failed_exit_3')
    expect(codexCalls()).toHaveLength(1)
    expect(fs.existsSync(codexExhaustedFile())).toBe(false)
    r = await crun([], { FAKE_CODEX_MODE: 'empty' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('empty_output')
  })

  it('codex 帳號範圍（accounts）：只用指定帳號', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting(['bbbbbb'])
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.codex_account_email).toBe('b@x.com')
    expect(codexActiveEmail()).toBe('b@x.com')
  })

  it('codex 鎖被他人持有：不執行、不切換、不刪他人的鎖', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    fs.mkdirSync(path.dirname(codexLockFile()), { recursive: true })
    fs.writeFileSync(codexLockFile(), JSON.stringify({ pid: process.pid, ts: Date.now() }))
    const r = await crun([], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('codex_busy')
    expect(codexCalls()).toHaveLength(0)
    expect(fs.existsSync(codexLockFile())).toBe(true)
  })

  it('codex dry-run：不執行、不切換、不寫 dispatch', async () => {
    addCodexSlot('aaaaaa', 'a@x.com')
    addCodexSlot('bbbbbb', 'b@x.com')
    setCodexActive('aaaaaa', 'a@x.com')
    useCodexRouting()
    const r = await crun(['--dry-run'], { FAKE_CODEX_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.codex_account_email).toBe('a@x.com')
    expect(codexCalls()).toHaveLength(0)
    expect(fs.existsSync(dispatchDir())).toBe(false)
  })

  // ---- copilot ----
  const copilotLog = (): string => f('copilot.log.jsonl')
  const ctoken = (id: string): string => `gho_SECRETCOPILOT${id}`
  function addCopilotSlot(id: string, login: string): void {
    writeJsonAtomic(path.join(copilotSlotsDir(), `${id}.json`), {
      id,
      name: login,
      host: 'https://github.com',
      login,
      token: ctoken(id),
      plan: 'pro',
      saved_at: 1000 + Number.parseInt(id, 16)
    })
  }
  function setCopilotActive(login: string): void {
    writeJsonAtomic(copilotConfigFile(), {
      lastLoggedInUser: { host: 'https://github.com', login },
      loggedInUsers: [{ host: 'https://github.com', login }]
    })
  }
  interface CopilotCall {
    argv: string[]
    mode: string
    hasToken: boolean
    tokenTail: string | null
    hasGhToken: boolean
    hasGithubToken: boolean
  }
  const copilotCalls = (): CopilotCall[] =>
    fs.existsSync(copilotLog())
      ? fs
          .readFileSync(copilotLog(), 'utf-8')
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => JSON.parse(l) as CopilotCall)
      : []
  function useCopilotRouting(accounts?: string[]): void {
    writeJsonAtomic(routingFile(), {
      version: 1,
      roles: {
        implement: [
          { provider: 'copilot', model: 'auto', ...(accounts ? { accounts } : {}) },
          { provider: 'claude', model: 'sonnet' }
        ]
      }
    })
  }
  const prun = (
    extra: string[] = [],
    env: Record<string, string | undefined> = {},
    opts: { prompt?: string } = {}
  ): Promise<RunOut> =>
    run(
      extra,
      {
        SWITCHPILOT_COPILOT_BIN: FAKE_COPILOT,
        FAKE_COPILOT_LOG: copilotLog(),
        FAKE_COPILOT_COUNTER: f('copilot.counter'),
        ...env
      },
      opts
    )

  it('copilot 成功：使用中帳號可被選、token 傳入且 GH_TOKEN 被移除、參數正確、結果不含 token', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    setCopilotActive('alice')
    useCopilotRouting()
    const r = await prun(['--allow', 'npm test'], {
      FAKE_COPILOT_MODE: 'ok',
      GH_TOKEN: 'ghp_ENVSECRET',
      GITHUB_TOKEN: 'ghp_ENVSECRET2'
    })
    expect(r.code).toBe(0)
    expect(r.result.provider).toBe('copilot')
    expect(r.result.copilot_account_login).toBe('alice')
    expect(fs.readFileSync(outFile(), 'utf-8')).toContain('copilot 實作完成')
    const [c] = copilotCalls()
    expect(c.hasToken).toBe(true)
    expect(c.tokenTail).toBe('aaaa')
    expect(c.hasGhToken).toBe(false)
    expect(c.hasGithubToken).toBe(false)
    expect(c.argv).toEqual([
      '-p',
      '請實作功能 X',
      '-s',
      '--no-ask-user',
      '--no-auto-update',
      '--model',
      'auto',
      '-C',
      root(),
      '--add-dir',
      root(),
      '--allow-tool',
      'write',
      '--allow-tool',
      'shell(npm test)'
    ])
    const files = fs.readdirSync(dispatchDir()).filter((n) => n.endsWith('.json'))
    const d = fs.readFileSync(path.join(dispatchDir(), files[0]), 'utf-8')
    expect(JSON.parse(d)).toMatchObject({ provider: 'copilot', copilot_account_login: 'alice' })
    expect(d).not.toContain('SECRET')
    expect(r.stdout + r.stderr).not.toContain('SECRET')
    const running = fs.existsSync(dispatchRunningDir()) ? fs.readdirSync(dispatchRunningDir()) : []
    expect(running).toHaveLength(0)
  })

  it('copilot 長提示：-p 改傳檔案路徑並加 --add-dir 提示檔目錄', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    useCopilotRouting()
    const r = await prun([], { FAKE_COPILOT_MODE: 'ok' }, { prompt: 'x'.repeat(9000) })
    expect(r.code).toBe(0)
    const [c] = copilotCalls()
    expect(c.argv[1]).toBe(
      `Read the file ${promptFile()} and follow the instructions in it exactly.`
    )
    expect(c.argv.slice(-2)).toEqual(['--add-dir', path.dirname(promptFile())])
  })

  it('copilot 額度錯誤：標記 exhausted（24 小時）、換下一個帳號；第一個帳號之後被排除', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    addCopilotSlot('bbbbbb', 'bob')
    useCopilotRouting()
    const r = await prun([], { FAKE_COPILOT_SEQ: 'quota,ok' })
    expect(r.code).toBe(0)
    expect(r.result.copilot_account_login).toBe('bob')
    expect(r.result.attempts.map((a) => a.outcome)).toEqual(['quota_exhausted', 'ok'])
    expect(copilotCalls().map((c) => c.tokenTail)).toEqual(['aaaa', 'bbbb'])
    const ex = readJson(copilotExhaustedFile()) as Record<string, number>
    const until = ex['aaaaaa|auto']
    expect(until).toBeGreaterThan(future(23 * 3600))
    expect(until).toBeLessThan(future(25 * 3600))
    expect(fs.existsSync(copilotLockFile())).toBe(false)
    expect(fs.readFileSync(outFile() + '.copilot.log', 'utf-8')).toBeDefined()
  })

  it('copilot 額度錯誤但 copilot.lock 被佔用：exhausted 寫不進去，仍不會重跑同一帳號', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    addCopilotSlot('bbbbbb', 'bob')
    useCopilotRouting()
    const lock = acquireFileLock(copilotLockFile(), { staleMs: 600_000 })
    try {
      const r = await prun([], { FAKE_COPILOT_SEQ: 'quota,ok' })
      expect(r.code).toBe(0)
      expect(r.result.attempts.map((a) => a.outcome)).toEqual(['quota_exhausted', 'ok'])
      expect(copilotCalls().map((c) => c.tokenTail)).toEqual(['aaaa', 'bbbb'])
    } finally {
      lock?.release()
    }
  })

  it('copilot：全部帳號用完則改清單下一項（delegate，exit 10）', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    useCopilotRouting()
    const r = await prun([], { FAKE_COPILOT_MODE: 'quota' })
    expect(r.code).toBe(10)
    expect(r.result.provider).toBe('claude')
    expect(r.result.attempts.map((a) => a.outcome)).toEqual(['quota_exhausted', 'delegate'])
  })

  it('copilot：模型回覆（stdout）含額度字樣但 exit 0 仍為 ok', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    useCopilotRouting()
    const r = await prun([], { FAKE_COPILOT_MODE: 'quota_text_ok' })
    expect(r.code).toBe(0)
    expect(r.result.attempts.map((a) => a.outcome)).toEqual(['ok'])
    expect(fs.existsSync(copilotExhaustedFile())).toBe(false)
  })

  it('copilot：其他失敗為 failed_exit，不標記 exhausted，改清單下一項', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    useCopilotRouting()
    const r = await prun([], { FAKE_COPILOT_MODE: 'fail' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('failed_exit_3')
    expect(fs.existsSync(copilotExhaustedFile())).toBe(false)
  })

  it('copilot accounts 限制：只用清單中的帳號', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    addCopilotSlot('bbbbbb', 'bob')
    setCopilotActive('alice')
    useCopilotRouting(['bbbbbb'])
    const r = await prun([], { FAKE_COPILOT_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.copilot_account_login).toBe('bob')
    expect(copilotCalls().map((c) => c.tokenTail)).toEqual(['bbbb'])
  })

  it('copilot 同帳號執行數達上限：account_busy', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    useCopilotRouting()
    writeJsonAtomic(routingFile(), {
      version: 1,
      max_concurrent_per_account: 1,
      roles: {
        implement: [
          { provider: 'copilot', model: 'auto' },
          { provider: 'claude', model: 'sonnet' }
        ]
      }
    })
    fs.mkdirSync(dispatchRunningDir(), { recursive: true })
    writeJsonAtomic(path.join(dispatchRunningDir(), 'other.json'), {
      id: 'other',
      pid: process.pid,
      role: 'implement',
      provider: 'copilot',
      model: 'auto',
      slot_id: 'aaaaaa',
      account: 'alice',
      cwd: root(),
      out: 'x',
      started_at: Date.now()
    })
    const r = await prun([], { FAKE_COPILOT_MODE: 'ok' })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('account_busy')
    expect(copilotCalls()).toHaveLength(0)
  })

  it('copilot 找不到執行檔：copilot_missing 並換下一項', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    useCopilotRouting()
    const r = await prun([], {
      SWITCHPILOT_COPILOT_BIN: '',
      LOCALAPPDATA: root(),
      PATH: path.join(root(), 'nope')
    })
    expect(r.code).toBe(10)
    expect(r.result.attempts[0].outcome).toBe('copilot_missing')
  })

  it('copilot dry-run：不執行、不寫 dispatch', async () => {
    addCopilotSlot('aaaaaa', 'alice')
    useCopilotRouting()
    const r = await prun(['--dry-run'], { FAKE_COPILOT_MODE: 'ok' })
    expect(r.code).toBe(0)
    expect(r.result.copilot_account_login).toBe('alice')
    expect(copilotCalls()).toHaveLength(0)
    expect(fs.existsSync(dispatchDir())).toBe(false)
  })
})
