import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  classifyCopilotProc,
  copilotExeOf,
  copilotResumeArgs,
  copilotResumeLine,
  copilotSessionOf,
  copilotShellOf,
  copilotTabCommand,
  copilotTopLevel
} from '../src/core/copilotprocs'
import type { ProcInfo } from '../src/core/sessions'

const EXE = 'C:\\Users\\x\\AppData\\Local\\GitHubCopilotCLI\\copilot.exe'
const NODE_JS = 'C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\@github\\copilot\\index.js'

const P = (pid: number, ppid: number, name: string, cmdline: string): ProcInfo => ({
  pid,
  ppid,
  name,
  cmdline,
  created: pid * 10
})

const exe = (args = ''): ProcInfo => P(1, 0, 'copilot.exe', `${EXE}${args ? ' ' + args : ''}`)
const node = (args = ''): ProcInfo =>
  P(2, 0, 'node.exe', `"C:\\Program Files\\nodejs\\node.exe" ${NODE_JS}${args ? ' ' + args : ''}`)

describe('classifyCopilotProc', () => {
  it('無參數 -> interactive', () => {
    expect(classifyCopilotProc(exe())).toBe('interactive')
  })
  it('--resume／--resume id -i prompt -> interactive', () => {
    expect(classifyCopilotProc(exe('--resume'))).toBe('interactive')
    expect(classifyCopilotProc(exe('--resume abc-123 -i "continue"'))).toBe('interactive')
  })
  it('--continue -i login 依規則視為 -i 的值 -> interactive（與任務文字不同，見回報）', () => {
    expect(classifyCopilotProc(exe('--continue -i login'))).toBe('interactive')
  })
  it('-p／--prompt=／--acp -> noninteractive', () => {
    expect(classifyCopilotProc(exe('-p x'))).toBe('noninteractive')
    expect(classifyCopilotProc(exe('--prompt=x'))).toBe('noninteractive')
    expect(classifyCopilotProc(exe('--acp'))).toBe('noninteractive')
  })
  it('login 子指令 -> login', () => {
    expect(classifyCopilotProc(exe('login'))).toBe('login')
    expect(classifyCopilotProc(exe('login --web-flow'))).toBe('login')
  })
  it('其他子指令 -> noninteractive', () => {
    expect(classifyCopilotProc(exe('mcp list'))).toBe('noninteractive')
  })
  it('旗標值不算子指令', () => {
    expect(classifyCopilotProc(exe('--model gpt-5 --continue'))).toBe('interactive')
    expect(classifyCopilotProc(exe('--model help'))).toBe('interactive')
  })
  it('執行檔路徑含 -p 不影響', () => {
    expect(classifyCopilotProc(P(1, 0, 'copilot.exe', 'C:\\my-p\\copilot.exe'))).toBe('interactive')
  })
  it('node 啟動器', () => {
    expect(classifyCopilotProc(node())).toBe('interactive')
    expect(classifyCopilotProc(node('-p x'))).toBe('noninteractive')
  })
  it('非 copilot -> null', () => {
    expect(classifyCopilotProc(P(3, 0, 'node.exe', 'node other.js'))).toBeNull()
    expect(classifyCopilotProc(P(4, 0, 'notepad.exe', 'notepad.exe'))).toBeNull()
  })
})

describe('copilotTopLevel', () => {
  it('node 啟動器加 copilot.exe 子程序只算一個，pids 含兩者', () => {
    const procs = [
      P(100, 50, 'node.exe', `node ${NODE_JS}`),
      P(101, 100, 'copilot.exe', EXE),
      P(102, 101, 'conhost.exe', 'conhost.exe'),
      P(50, 1, 'pwsh.exe', 'pwsh.exe')
    ]
    const tops = copilotTopLevel(procs)
    expect(tops).toHaveLength(1)
    expect(tops[0].proc.pid).toBe(100)
    expect(tops[0].kind).toBe('interactive')
    expect(tops[0].pids).toEqual(expect.arrayContaining([100, 101, 102]))
  })
})

describe('copilotShellOf', () => {
  it('跳過 copilot.cmd 的 cmd.exe', () => {
    const shell = P(10, 1, 'pwsh.exe', 'pwsh.exe')
    const cmd = P(11, 10, 'cmd.exe', 'cmd.exe /c copilot.CMD')
    const top = P(12, 11, 'node.exe', `node ${NODE_JS}`)
    const byPid = new Map([shell, cmd, top].map((p) => [p.pid, p]))
    expect(copilotShellOf(top, byPid)?.pid).toBe(10)
    expect(copilotShellOf(cmd, byPid)?.pid).toBe(10)
  })
})

describe('copilotSessionOf', () => {
  let root = ''
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cop-'))
  })
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })
  const UUID = '0b1c2d3e-1111-2222-3333-444455556666'

  it('找到持有 lock 的目錄', () => {
    fs.mkdirSync(path.join(root, UUID))
    fs.writeFileSync(path.join(root, UUID, 'inuse.123.lock'), '')
    expect(copilotSessionOf([999, 123], root)).toBe(UUID)
  })
  it('沒有符合 pid -> null', () => {
    fs.mkdirSync(path.join(root, UUID))
    fs.writeFileSync(path.join(root, UUID, 'inuse.123.lock'), '')
    expect(copilotSessionOf([999], root)).toBeNull()
  })
  it('目錄不存在 -> null', () => {
    expect(copilotSessionOf([123], path.join(root, 'nope'))).toBeNull()
  })
  it('名稱不合法的目錄忽略', () => {
    fs.mkdirSync(path.join(root, 'not_valid!'))
    fs.writeFileSync(path.join(root, 'not_valid!', 'inuse.123.lock'), '')
    expect(copilotSessionOf([123], root)).toBeNull()
  })
})

describe('copilotExeOf', () => {
  it('取 copilot.exe 絕對路徑', () => {
    expect(copilotExeOf(exe())).toBe(EXE)
    expect(copilotExeOf(node())).toBeNull()
    expect(copilotExeOf(P(1, 0, 'copilot.exe', 'copilot.exe'))).toBeNull()
  })
})

describe('copilotResumeArgs／copilotResumeLine', () => {
  it('args', () => {
    expect(copilotResumeArgs('abc', null)).toEqual(['--resume', 'abc'])
    expect(copilotResumeArgs(null, '  ')).toEqual(['--continue'])
    expect(copilotResumeArgs(null, 'go')).toEqual(['--continue', '-i', 'go'])
  })
  it('powershell', () => {
    expect(copilotResumeLine('C:\\bin\\copilot.exe', 'powershell', 'abc', null)).toBe(
      "& 'C:\\bin\\copilot.exe' '--resume' 'abc'"
    )
    expect(copilotResumeLine('C:\\bin\\copilot.exe', 'powershell', null, "it's")).toBe(
      "& 'C:\\bin\\copilot.exe' '--continue' '-i' 'it''s'"
    )
    expect(copilotResumeLine("C:\\o'k\\copilot.exe", 'powershell', null, null)).toBe(
      "& 'C:\\o''k\\copilot.exe' '--continue'"
    )
  })
  it('cmd', () => {
    expect(copilotResumeLine('C:\\bin\\copilot.exe', 'cmd', 'abc', 'go')).toBe(
      '"C:\\bin\\copilot.exe" "--resume" "abc" "-i" "go"'
    )
  })
  it('exe 含空白', () => {
    expect(copilotResumeLine('C:\\a b\\copilot.exe', 'powershell', null, null)).toBe(
      "& 'C:\\a b\\copilot.exe' '--continue'"
    )
    expect(copilotResumeLine('C:\\a b\\copilot.exe', 'cmd', null, null)).toBe(
      '"C:\\a b\\copilot.exe" "--continue"'
    )
  })
  it('不合法字元 -> null', () => {
    for (const ch of ['"', '%', '^', '&', '|', '<', '>', '\n']) {
      expect(copilotResumeLine(`C:\\a${ch}b\\copilot.exe`, 'cmd', null, null)).toBeNull()
      expect(copilotResumeLine(`C:\\a${ch}b\\copilot.exe`, 'powershell', null, null)).toBeNull()
    }
    expect(copilotResumeLine('C:\\bin\\copilot.exe', 'cmd', null, 'a&b')).toBeNull()
    expect(copilotResumeLine('C:\\bin\\copilot.exe', 'powershell', null, 'a\nb')).toBeNull()
    expect(copilotResumeLine('C:\\bin\\copilot.exe', 'cmd', null, 'x\\')).toBeNull()
  })
  it('copilotTabCommand：外層加引號；prompt 不安全時不帶 -i；exe 不安全回 null', () => {
    expect(copilotTabCommand('C:\\a b\\copilot.exe', ['--resume', 'abc', '-i', 'go'])).toBe(
      '""C:\\a b\\copilot.exe" "--resume" "abc" "-i" "go""'
    )
    expect(copilotTabCommand('C:\\bin\\copilot.exe', ['--continue', '-i', 'a&b'])).toBe(
      '""C:\\bin\\copilot.exe" "--continue""'
    )
    expect(copilotTabCommand('C:\\a&b\\copilot.exe', ['--continue'])).toBeNull()
  })
})
