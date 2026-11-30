// Codex process classification, top-level process identification, and shell resume target detection.
// Pure functions: no file I/O, no electron imports, no network requests.

import * as path from 'node:path'
import { type ProcInfo, type ShellKind, shellKindOf, tokenize } from './sessions'

export type CodexProcKind = 'interactive' | 'noninteractive' | 'daemon' | 'login'

export interface CodexTop {
  proc: ProcInfo
  kind: CodexProcKind
}

export interface CodexShellTarget {
  shell: ProcInfo
  kind: ShellKind
  useLast: boolean
}

const FLAGS_WITH_VALUE = new Set([
  '-c',
  '--config',
  '-m',
  '--model',
  '-p',
  '--profile',
  '-s',
  '--sandbox',
  '-a',
  '--ask-for-approval',
  '-C',
  '--cd',
  '--add-dir',
  '-i',
  '--image',
  '--enable',
  '--disable',
  '--remote',
  '--remote-auth-token-env',
  '--local-provider'
])

const KNOWN_SUBCOMMANDS = new Set([
  'exec',
  'e',
  'review',
  'login',
  'logout',
  'mcp',
  'plugin',
  'app-server',
  'remote-control',
  'app',
  'completion',
  'update',
  'doctor',
  'sandbox',
  'debug',
  'apply',
  'a',
  'resume',
  'queue',
  'archive',
  'delete',
  'migrate-rollouts',
  'migrate-nfs-db',
  'unarchive',
  'fork',
  'cloud',
  'exec-server',
  'features',
  'help',
  'mcp-server'
])

function stripExtendedPrefix(p: string): string {
  if (p.startsWith('\\\\?\\')) return p.slice(4)
  if (p.startsWith('//?/')) return p.slice(4)
  return p
}

function isUnderDir(parentDir: string, targetPath: string): boolean {
  if (!parentDir || !targetPath) return false
  const normParent = path.resolve(stripExtendedPrefix(parentDir)).toLowerCase()
  const normTarget = path.resolve(stripExtendedPrefix(targetPath)).toLowerCase()
  if (normTarget === normParent) return true
  const prefix = normParent.endsWith(path.sep) ? normParent : normParent + path.sep
  return normTarget.startsWith(prefix)
}

/**
 * 分類單一程序是否為 Codex 程序，並判定其類型。
 * 若非 Codex 程序回傳 null。
 */
export function classifyCodexProc(
  p: ProcInfo,
  codexHome: string,
  loginDir: string
): CodexProcKind | null {
  const name = (p.name ?? '').toLowerCase()
  const tokens = tokenize(p.cmdline ?? '')
  if (tokens.length === 0) return null

  let isCodex = false
  let exePath = ''
  let scriptToken: string | null = null

  if (name === 'node.exe') {
    for (const t of tokens) {
      const normalized = t.replace(/\\/g, '/').toLowerCase()
      if (normalized.endsWith('@openai/codex/bin/codex.js')) {
        isCodex = true
        scriptToken = t
        break
      }
    }
    exePath = tokens[0] ?? ''
  } else if (name === 'codex.exe') {
    exePath = stripExtendedPrefix(tokens[0] ?? '')
    const normExe = exePath.replace(/\\/g, '/').toLowerCase()
    if (
      normExe.includes('@openai/codex') ||
      isUnderDir(codexHome, exePath) ||
      isUnderDir(loginDir, exePath)
    ) {
      isCodex = true
    }
  }

  if (!isCodex) return null

  // 2. 路徑在 loginDir 之下 -> login
  if (isUnderDir(loginDir, exePath) || (scriptToken && isUnderDir(loginDir, scriptToken))) {
    return 'login'
  }

  // 3. daemon：路徑在 <codexHome>\packages\app-server-daemon\ 之下，且參數含 app-server -> daemon
  const daemonDir = path.join(codexHome, 'packages', 'app-server-daemon')
  const hasAppServerArg = tokens.slice(1).some((t) => t.toLowerCase() === 'app-server')
  if (isUnderDir(daemonDir, exePath) && hasAppServerArg) {
    return 'daemon'
  }

  // 4. 取執行檔與 codex.js 之後的參數，略過旗標
  let args: string[] = []
  if (name === 'node.exe') {
    let scriptIdx = -1
    for (let i = 0; i < tokens.length; i++) {
      const normalized = tokens[i].replace(/\\/g, '/').toLowerCase()
      if (normalized.endsWith('@openai/codex/bin/codex.js')) {
        scriptIdx = i
        break
      }
    }
    args = scriptIdx >= 0 ? tokens.slice(scriptIdx + 1) : []
  } else {
    args = tokens.slice(1)
  }

  let firstNonFlag: string | null = null
  let i = 0
  while (i < args.length) {
    const arg = args[i]
    if (arg.startsWith('-')) {
      if (arg.includes('=')) {
        i++
      } else if (FLAGS_WITH_VALUE.has(arg)) {
        i += 2
      } else {
        i++
      }
    } else {
      firstNonFlag = arg
      break
    }
  }

  if (firstNonFlag === null) {
    return 'interactive'
  }

  const sub = firstNonFlag.toLowerCase()
  if (sub === 'resume' || sub === 'fork') {
    return 'interactive'
  }
  if (sub === 'login' || sub === 'logout') {
    return 'login'
  }

  if (KNOWN_SUBCOMMANDS.has(sub)) {
    return 'noninteractive'
  }

  // 不在已知子指令清單內的字視為 PROMPT -> interactive
  return 'interactive'
}

/**
 * 找出最上層的 Codex 程序。
 * 父程序同為 Codex 程序者排除（同一個 codex 的 node 與 codex.exe 只算一個，以最上層為準）。
 * 例外：daemon 一律各自回傳。
 */
export function codexTopLevel(
  procs: ProcInfo[],
  codexHome: string,
  loginDir: string
): CodexTop[] {
  const classified: Array<{ proc: ProcInfo; kind: CodexProcKind }> = []
  const codexPids = new Set<number>()

  for (const p of procs) {
    const kind = classifyCodexProc(p, codexHome, loginDir)
    if (kind !== null) {
      classified.push({ proc: p, kind })
      codexPids.add(p.pid)
    }
  }

  const tops: CodexTop[] = []
  for (const item of classified) {
    if (item.kind === 'daemon') {
      tops.push(item)
    } else if (!codexPids.has(item.proc.ppid)) {
      tops.push(item)
    }
  }

  return tops
}

/**
 * 尋找 top level codex 的父 shell。
 * 若父程序是 cmd.exe 且 cmdline 含 codex.cmd（不分大小寫），再往上一層。
 */
export function codexShellOf(top: ProcInfo, byPid: Map<number, ProcInfo>): ProcInfo | null {
  let parent = byPid.get(top.ppid) ?? null
  if (
    parent &&
    parent.name.toLowerCase() === 'cmd.exe' &&
    parent.cmdline.toLowerCase().includes('codex.cmd')
  ) {
    parent = byPid.get(parent.ppid) ?? null
  }
  return parent
}

/**
 * 從頂層程序收集 interactive codex 的接續目標。
 * 依 shell 分組，第一個 shell 的 useLast 為 true，其餘為 false。
 * 無法對應到 cmd/powershell 的計入 orphans。
 */
export function codexResumeTargets(
  tops: CodexTop[],
  byPid: Map<number, ProcInfo>
): { targets: CodexShellTarget[]; orphans: number } {
  const targets: CodexShellTarget[] = []
  const seenShellPids = new Set<number>()
  let orphans = 0

  for (const top of tops) {
    if (top.kind !== 'interactive') continue

    const shell = codexShellOf(top.proc, byPid)
    if (!shell) {
      orphans++
      continue
    }

    const kind = shellKindOf(shell.name)
    if (kind !== 'powershell' && kind !== 'cmd') {
      orphans++
      continue
    }

    if (!seenShellPids.has(shell.pid)) {
      seenShellPids.add(shell.pid)
      targets.push({
        shell,
        kind,
        useLast: targets.length === 0
      })
    }
  }

  return { targets, orphans }
}

/**
 * 產生 codex resume 指令參數陣列。
 * 交給既有的 shellLine 處理引號，這裡不自己加引號。
 */
export function codexResumeCommand(useLast: boolean, prompt: string | null): string[] {
  const cmd = ['codex', 'resume']
  if (useLast) {
    cmd.push('--last')
  }
  if (prompt !== null && prompt.trim() !== '') {
    cmd.push(prompt)
  }
  return cmd
}
