import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  classifyCodexProc,
  codexResumeCommand,
  codexResumeTargets,
  codexShellOf,
  codexTopLevel,
  type CodexTop
} from '../src/core/codexprocs'
import type { ProcInfo } from '../src/core/sessions'

const CODEX_HOME = 'C:\\Users\\u\\.codex'
const LOGIN_DIR = 'C:\\Users\\u\\.switchpilot\\codex\\login'

const P = (
  pid: number,
  ppid: number,
  name: string,
  cmdline: string,
  created = pid * 10
): ProcInfo => ({
  pid,
  ppid,
  name,
  cmdline,
  created
})

describe('codexprocs', () => {
  describe('真實程序表 fixture 與 codexTopLevel', () => {
    const realProcs: ProcInfo[] = [
      P(
        35300,
        18448,
        'node.exe',
        '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\u\\AppData\\Roaming\\npm/node_modules/@openai/codex/bin/codex.js'
      ),
      P(
        33436,
        35300,
        'codex.exe',
        'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe'
      ),
      P(
        13216,
        33436,
        'codex.exe',
        '"\\\\?\\C:\\Users\\u\\.codex\\packages\\app-server-daemon\\releases\\0.169.0-x86_64-pc-windows-msvc\\bin\\codex.exe" app-server --listen unix:// --analytics-default-enabled'
      ),
      P(
        29336,
        33436,
        'codex.exe',
        '"\\\\?\\C:\\Users\\u\\.codex\\packages\\app-server-daemon\\releases\\0.169.0-x86_64-pc-windows-msvc\\bin\\codex.exe" app-server daemon pid-update-loop'
      ),
      P(18448, 1, 'powershell.exe', 'powershell.exe')
    ]

    it('node 啟動器為 interactive top；codex.exe 子程序不重複回傳；兩個 daemon 各自回傳', () => {
      const tops = codexTopLevel(realProcs, CODEX_HOME, LOGIN_DIR)
      expect(tops).toHaveLength(3)

      expect(tops[0]).toEqual({
        proc: realProcs[0],
        kind: 'interactive'
      })
      expect(tops[1]).toEqual({
        proc: realProcs[2],
        kind: 'daemon'
      })
      expect(tops[2]).toEqual({
        proc: realProcs[3],
        kind: 'daemon'
      })
    })
  })

  describe('classifyCodexProc 分類', () => {
    const codexVendorBin =
      'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe'

    it('非互動式：codex exec ...、codex e、codex review、codex mcp-server', () => {
      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" exec -s workspace-write -`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('noninteractive')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" e "task"`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('noninteractive')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" review -C C:\\repo`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('noninteractive')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" mcp-server`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('noninteractive')
    })

    it('登入：codex login、codex logout', () => {
      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" login`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('login')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" logout`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('login')
    })

    it('互動式：codex resume --last、codex -m gpt-x "fix bug"、codex -c a=b、codex "hello"', () => {
      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" resume --last`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('interactive')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" fork`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('interactive')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" -m gpt-x "fix bug"`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('interactive')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" -c a=b`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('interactive')

      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}" "hello"`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('interactive')

      // 無額外參數
      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', `"${codexVendorBin}"`),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('interactive')
    })

    it('loginDir 下的 daemon 為 login', () => {
      const loginDaemonExe = path.join(
        LOGIN_DIR,
        'packages',
        'app-server-daemon',
        'releases',
        '0.169.0',
        'bin',
        'codex.exe'
      )
      expect(
        classifyCodexProc(
          P(
            1,
            0,
            'codex.exe',
            `"${loginDaemonExe}" app-server --listen unix:// --analytics-default-enabled`
          ),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBe('login')
    })

    it('不相關的 node／codex 程序回 null', () => {
      // 不相關 node.exe
      expect(
        classifyCodexProc(
          P(1, 0, 'node.exe', 'node.exe C:\\server\\main.js'),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBeNull()

      // 非 codex.exe / node.exe
      expect(
        classifyCodexProc(
          P(1, 0, 'bash.exe', 'codex resume'),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBeNull()

      // codex.exe 但不在 npm @openai/codex，也不在 codexHome 或 loginDir 之下
      expect(
        classifyCodexProc(
          P(1, 0, 'codex.exe', 'C:\\Windows\\System32\\codex.exe resume'),
          CODEX_HOME,
          LOGIN_DIR
        )
      ).toBeNull()
    })
  })

  describe('shell 判定與接續目標', () => {
    it('cmd 經由 codex.cmd 啟動的 shell 往上跳一層', () => {
      const ps = P(10, 1, 'powershell.exe', 'powershell.exe')
      const cmd = P(20, 10, 'cmd.exe', 'cmd.exe /c "C:\\Users\\u\\AppData\\Roaming\\npm\\codex.cmd"')
      const node = P(
        30,
        20,
        'node.exe',
        'node.exe C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'
      )

      const byPid = new Map<number, ProcInfo>([
        [10, ps],
        [20, cmd],
        [30, node]
      ])

      const shell = codexShellOf(node, byPid)
      expect(shell).toEqual(ps)
    })

    it('同一個 shell 兩個 codex 只產生一個 target', () => {
      const ps = P(10, 1, 'powershell.exe', 'powershell.exe')
      const codex1 = P(20, 10, 'codex.exe', 'codex.exe')
      const codex2 = P(30, 10, 'codex.exe', 'codex.exe')

      const byPid = new Map<number, ProcInfo>([
        [10, ps],
        [20, codex1],
        [30, codex2]
      ])

      const tops: CodexTop[] = [
        { proc: codex1, kind: 'interactive' },
        { proc: codex2, kind: 'interactive' }
      ]

      const res = codexResumeTargets(tops, byPid)
      expect(res.targets).toHaveLength(1)
      expect(res.targets[0]).toEqual({
        shell: ps,
        kind: 'powershell',
        useLast: true
      })
      expect(res.orphans).toBe(0)
    })

    it('不同 shell 只有第一個 useLast', () => {
      const ps = P(10, 1, 'powershell.exe', 'powershell.exe')
      const cmd = P(40, 1, 'cmd.exe', 'cmd.exe')
      const codex1 = P(20, 10, 'codex.exe', 'codex.exe')
      const codex2 = P(50, 40, 'codex.exe', 'codex.exe')

      const byPid = new Map<number, ProcInfo>([
        [10, ps],
        [40, cmd],
        [20, codex1],
        [50, codex2]
      ])

      const tops: CodexTop[] = [
        { proc: codex1, kind: 'interactive' },
        { proc: codex2, kind: 'interactive' }
      ]

      const res = codexResumeTargets(tops, byPid)
      expect(res.targets).toHaveLength(2)
      expect(res.targets[0]).toEqual({
        shell: ps,
        kind: 'powershell',
        useLast: true
      })
      expect(res.targets[1]).toEqual({
        shell: cmd,
        kind: 'cmd',
        useLast: false
      })
      expect(res.orphans).toBe(0)
    })

    it('父程序為 explorer 時計入 orphans；找不到父程序也計入 orphans', () => {
      const explorer = P(5, 1, 'explorer.exe', 'explorer.exe')
      const codex1 = P(20, 5, 'codex.exe', 'codex.exe')
      const codex2 = P(30, 999, 'codex.exe', 'codex.exe') // ppid 999 不存在

      const byPid = new Map<number, ProcInfo>([
        [5, explorer],
        [20, codex1],
        [30, codex2]
      ])

      const tops: CodexTop[] = [
        { proc: codex1, kind: 'interactive' },
        { proc: codex2, kind: 'interactive' }
      ]

      const res = codexResumeTargets(tops, byPid)
      expect(res.targets).toHaveLength(0)
      expect(res.orphans).toBe(2)
    })

    it('codexResumeTargets 忽略非 interactive top', () => {
      const ps = P(10, 1, 'powershell.exe', 'powershell.exe')
      const daemon = P(20, 10, 'codex.exe', 'codex.exe app-server')
      const byPid = new Map([[10, ps], [20, daemon]])

      const tops: CodexTop[] = [
        { proc: daemon, kind: 'daemon' }
      ]
      const res = codexResumeTargets(tops, byPid)
      expect(res.targets).toHaveLength(0)
      expect(res.orphans).toBe(0)
    })
  })

  describe('codexResumeCommand', () => {
    it('產出參數清單', () => {
      expect(codexResumeCommand(true, null)).toEqual(['codex', 'resume', '--last'])
      expect(codexResumeCommand(false, null)).toEqual(['codex', 'resume'])
      expect(codexResumeCommand(true, 'hello world')).toEqual([
        'codex',
        'resume',
        '--last',
        'hello world'
      ])
      expect(codexResumeCommand(false, 'fix bug')).toEqual(['codex', 'resume', 'fix bug'])
      expect(codexResumeCommand(true, '')).toEqual(['codex', 'resume', '--last'])
    })
  })
})
