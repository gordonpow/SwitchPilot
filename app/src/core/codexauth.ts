// Codex authentication management (auth.json reading, writing, and JWT parsing).
// Pure Node module: no electron imports, no network requests.
import * as fs from 'node:fs'
import * as paths from './paths'
import * as storage from './storage'
import { t } from '../shared/i18n'

export interface CodexAuth {
  auth_mode?: string
  OPENAI_API_KEY?: unknown
  tokens?: {
    id_token?: string
    access_token?: string
    refresh_token?: string
    account_id?: string
    oauth_provenance?: {
      issuer?: string
      client_id?: string
    }
    [k: string]: unknown
  }
  last_refresh?: string
  [k: string]: unknown
}

/** Decode JWT payload without signature verification. Returns null on any error. */
export function decodeJwt(token: string): Record<string, unknown> | null {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length < 2) return null
  try {
    const payload = Buffer.from(parts[1], 'base64url').toString('utf-8')
    const parsed = JSON.parse(payload)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

export interface CodexIdentity {
  user_id: string
  account_id: string
  email: string
  plan: string | null
  access_exp: number | null
}

/**
 * Extract identity information from Codex auth.
 * Returns null if auth_mode is not 'chatgpt' or required fields are missing.
 * Never throws exceptions.
 */
export function codexIdentity(auth: unknown): CodexIdentity | null {
  try {
    if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return null
    const a = auth as CodexAuth
    if (a.auth_mode !== 'chatgpt') return null
    if (!a.tokens || typeof a.tokens !== 'object' || Array.isArray(a.tokens)) return null
    const { id_token, account_id, access_token } = a.tokens
    if (typeof id_token !== 'string' || typeof account_id !== 'string') return null
    if (!account_id) return null

    const claims = decodeJwt(id_token)
    if (!claims) return null

    const openaiAuth = claims['https://api.openai.com/auth']
    let userId: string | null = null
    if (openaiAuth && typeof openaiAuth === 'object' && !Array.isArray(openaiAuth)) {
      const chatgptUserId = (openaiAuth as Record<string, unknown>).chatgpt_user_id
      if (typeof chatgptUserId === 'string' && chatgptUserId.trim().length > 0) {
        userId = chatgptUserId.trim()
      }
    }
    if (!userId && typeof claims.sub === 'string' && claims.sub.trim().length > 0) {
      userId = claims.sub.trim()
    }
    if (!userId) return null

    const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : ''

    let plan: string | null = null
    if (openaiAuth && typeof openaiAuth === 'object' && !Array.isArray(openaiAuth)) {
      const planType = (openaiAuth as Record<string, unknown>).chatgpt_plan_type
      if (typeof planType === 'string' && planType.trim().length > 0) {
        plan = planType.trim()
      }
    }

    let accessExp: number | null = null
    if (typeof access_token === 'string') {
      const accessClaims = decodeJwt(access_token)
      if (
        accessClaims &&
        typeof accessClaims.exp === 'number' &&
        Number.isFinite(accessClaims.exp)
      ) {
        accessExp = accessClaims.exp
      }
    }

    return {
      user_id: userId,
      account_id,
      email,
      plan,
      access_exp: accessExp
    }
  } catch {
    return null
  }
}

/** Compare two identities for matching user_id and account_id. */
export function sameIdentity(
  a: { user_id: string; account_id: string } | null | undefined,
  b: { user_id: string; account_id: string } | null | undefined
): boolean {
  if (!a || !b) return false
  return a.user_id === b.user_id && a.account_id === b.account_id
}

/**
 * Read Codex auth from paths.codexAuthFile().
 * Returns null if the file does not exist.
 * Throws an error if the file exists but contains corrupted JSON.
 */
export function readCodexAuth(): CodexAuth | null {
  const file = paths.codexAuthFile()
  if (!fs.existsSync(file)) return null
  try {
    return storage.readJsonStrict(file) as CodexAuth
  } catch {
    // 不帶原始錯誤：SyntaxError 訊息可能夾帶檔案片段（token）
    throw new Error(t('err.codexAuthBroken'))
  }
}

/** Atomically write Codex auth to paths.codexAuthFile(). */
export function writeCodexAuth(auth: CodexAuth): void {
  storage.writeJsonAtomic(paths.codexAuthFile(), auth)
}
