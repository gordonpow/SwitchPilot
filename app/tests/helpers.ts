import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import * as paths from '../src/core/paths'
import * as storage from '../src/core/storage'

const KEYS = [
  'SWITCHPILOT_HOME',
  'SWITCHPILOT_CLAUDE_HOME',
  'SWITCHPILOT_CLAUDE_JSON',
  'SWITCHPILOT_CODEX_HOME',
  'SWITCHPILOT_COPILOT_HOME'
]

/** 每個測試使用暫存目錄與環境變數，結束後還原。回傳 root 的取得函式。 */
export function useTempEnv(): () => string {
  let root = ''
  let saved: Record<string, string | undefined> = {}
  let savedCopilotHome: string | undefined
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
    savedCopilotHome = process.env.COPILOT_HOME
    delete process.env.COPILOT_HOME
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-test-'))
    process.env.SWITCHPILOT_HOME = path.join(root, 'app')
    process.env.SWITCHPILOT_CLAUDE_HOME = path.join(root, 'claude')
    process.env.SWITCHPILOT_CLAUDE_JSON = path.join(root, 'claude.json')
    process.env.SWITCHPILOT_CODEX_HOME = path.join(root, 'codex')
    process.env.SWITCHPILOT_COPILOT_HOME = path.join(root, 'copilot')
    fs.mkdirSync(path.join(root, 'claude'), { recursive: true })
    fs.mkdirSync(path.join(root, 'codex'), { recursive: true })
    fs.mkdirSync(path.join(root, 'copilot'), { recursive: true })
  })
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    if (savedCopilotHome === undefined) delete process.env.COPILOT_HOME
    else process.env.COPILOT_HOME = savedCopilotHome
    // Windows 上若還有非同步的讀寫（controller 計時器、buildState）持有檔案，rmSync 會 EPERM，重試幾次
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })
  return () => root
}

export const creds = (token: string): Record<string, unknown> => ({
  claudeAiOauth: { accessToken: token, refreshToken: 'r-' + token }
})
export const acct = (uuid: string, email: string): Record<string, unknown> => ({
  accountUuid: uuid,
  emailAddress: email
})

export function login(
  token: string,
  uuid: string,
  email: string,
  extra: Record<string, unknown> = {}
): void {
  storage.writeJsonAtomic(paths.credFile(), creds(token))
  storage.writeJsonAtomic(paths.claudeJson(), { oauthAccount: acct(uuid, email), ...extra })
}
