// Copilot CLI config.json parser, reader, and writer.
// Pure Node module: no electron imports, no network requests.
import * as fs from 'node:fs'
import { t } from '../shared/i18n'
import * as paths from './paths'
import * as storage from './storage'

export interface CopilotUser {
  host: string
  login: string
}

export interface CopilotConfig {
  header: string
  data: Record<string, unknown>
}

function parseUser(val: unknown): CopilotUser | null {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null
  const obj = val as Record<string, unknown>
  if (
    typeof obj.host === 'string' &&
    obj.host.trim() !== '' &&
    typeof obj.login === 'string' &&
    obj.login.trim() !== ''
  ) {
    return { host: obj.host.trim(), login: obj.login.trim() }
  }
  return null
}

/** Compare two Copilot users by identical host and case-insensitive login. */
export function sameCopilotUser(
  a: CopilotUser | null | undefined,
  b: CopilotUser | null | undefined
): boolean {
  if (!a || !b) return false
  return a.host === b.host && a.login.toLowerCase() === b.login.toLowerCase()
}

/** Parse Copilot config text, preserving leading comments and blank lines in header. */
export function parseCopilotConfig(text: string): CopilotConfig {
  let cleanText = text
  if (cleanText.charCodeAt(0) === 0xfeff) {
    cleanText = cleanText.slice(1)
  }

  let index = 0
  while (index < cleanText.length) {
    const nextNewline = cleanText.indexOf('\n', index)
    const lineEnd = nextNewline === -1 ? cleanText.length : nextNewline + 1
    const line = cleanText.slice(index, lineEnd)
    const trimmed = line.trimStart()
    if (trimmed === '' || trimmed.startsWith('//')) {
      index = lineEnd
    } else {
      break
    }
  }

  const header = cleanText.slice(0, index)
  const rest = cleanText.slice(index)

  let data: unknown
  try {
    data = JSON.parse(rest)
  } catch {
    throw new Error(t('err.copilotConfigBroken'))
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(t('err.copilotConfigBroken'))
  }

  return { header, data: data as Record<string, unknown> }
}

/** Read Copilot config file. Returns null if missing, throws error if corrupted. */
export function readCopilotConfig(file = paths.copilotConfigFile()): CopilotConfig | null {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf-8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null
    }
    throw new Error(t('err.copilotConfigBroken'))
  }
  return parseCopilotConfig(text)
}

/** Atomically write Copilot config file with header and formatted JSON. */
export function writeCopilotConfig(cfg: CopilotConfig, file = paths.copilotConfigFile()): void {
  storage.writeFileAtomic(file, cfg.header + JSON.stringify(cfg.data, null, 2) + '\n')
}

/** Extract current Copilot user from config data. */
export function currentCopilotUser(data: Record<string, unknown>): CopilotUser | null {
  const fromLast = parseUser(data.lastLoggedInUser)
  if (fromLast) return fromLast

  if (Array.isArray(data.loggedInUsers)) {
    for (const item of data.loggedInUsers) {
      const u = parseUser(item)
      if (u) return u
    }
  }

  return null
}

/**
 * Return a new config data object with updated lastLoggedInUser and loggedInUsers.
 * Does not mutate original object.
 */
export function setCopilotUser(
  data: Record<string, unknown>,
  user: CopilotUser
): Record<string, unknown> {
  const targetUser: CopilotUser = { host: user.host, login: user.login }
  const existingList = Array.isArray(data.loggedInUsers) ? [...data.loggedInUsers] : []
  const found = existingList.some((item) => {
    const u = parseUser(item)
    return u !== null && sameCopilotUser(u, targetUser)
  })

  const loggedInUsers = found
    ? existingList
    : [...existingList, { host: user.host, login: user.login, kind: 'githubDotCom' }]

  return {
    ...data,
    lastLoggedInUser: targetUser,
    loggedInUsers
  }
}

export function isCopilotToken(s: unknown): boolean {
  if (typeof s !== 'string') return false
  return /^(gho_|ghu_|github_pat_)[A-Za-z0-9_]+$/.test(s)
}
