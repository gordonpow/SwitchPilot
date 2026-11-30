// Codex usage polling and token refresh.
// Pure Node module: no electron imports; fetch is injected via parameter.
import { t } from '../shared/i18n'
import type { FetchLike } from './agyquota'
import type { CodexAuth } from './codexauth'

export const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
export const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'

export type { FetchLike } from './agyquota'
export {
  type CodexWindow,
  type CodexUsage,
  readCodexUsage,
  writeCodexUsage,
  isStale
} from './codexusagecache'
import type { CodexWindow, CodexUsage } from './codexusagecache'

export type RefreshResult =
  | {
      ok: true
      tokens: {
        id_token: string
        access_token: string
        refresh_token: string
      }
    }
  | {
      ok: false
      kind: 'invalid' | 'transient'
    }

function parseUsageWindow(
  win: unknown,
  nowSec: number
): { kind: 'five_hour' | 'weekly'; window: CodexWindow } | null {
  if (!win || typeof win !== 'object' || Array.isArray(win)) return null
  const w = win as Record<string, unknown>
  const limitWindowSeconds =
    typeof w.limit_window_seconds === 'number' ? w.limit_window_seconds : null
  if (limitWindowSeconds === null) return null

  let kind: 'five_hour' | 'weekly' | null = null
  if (limitWindowSeconds <= 18000) {
    kind = 'five_hour'
  } else if (limitWindowSeconds >= 86400) {
    kind = 'weekly'
  } else {
    return null
  }

  const used_percent = typeof w.used_percent === 'number' ? w.used_percent : 0

  let resets_at: number | null = null
  if (typeof w.reset_at === 'number' && Number.isFinite(w.reset_at)) {
    resets_at = w.reset_at
  } else if (
    typeof w.reset_after_seconds === 'number' &&
    Number.isFinite(w.reset_after_seconds)
  ) {
    resets_at = nowSec + w.reset_after_seconds
  }

  return {
    kind,
    window: { used_percent, resets_at }
  }
}

/**
 * Fetch Codex usage for the given auth and version.
 * Never throws exceptions.
 */
export async function fetchCodexUsage(
  auth: CodexAuth,
  version: string,
  fetchImpl: FetchLike,
  prev: CodexUsage | null,
  active: boolean,
  nowSec: number
): Promise<CodexUsage> {
  const accessToken = auth?.tokens?.access_token
  const accountId = auth?.tokens?.account_id

  if (
    typeof accessToken !== 'string' ||
    accessToken.length === 0 ||
    typeof accountId !== 'string' ||
    accountId.length === 0
  ) {
    return {
      ts: prev?.ts ?? nowSec,
      plan: prev?.plan ?? null,
      five_hour: prev?.five_hour ?? null,
      weekly: prev?.weekly ?? null,
      limit_reached: prev?.limit_reached ?? false,
      error: t('err.codexAuthExpired'),
      error_kind: 'auth_expired'
    }
  }

  try {
    const res = await fetchImpl(CODEX_USAGE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'ChatGPT-Account-Id': accountId,
        'User-Agent': `codex_cli_rs/${version}`
      },
      signal: AbortSignal.timeout(20000)
    })

    if (res.status === 200) {
      const j = (await res.json()) as unknown
      if (!j || typeof j !== 'object' || Array.isArray(j)) {
        return {
          ts: prev?.ts ?? nowSec,
          plan: prev?.plan ?? null,
          five_hour: prev?.five_hour ?? null,
          weekly: prev?.weekly ?? null,
          limit_reached: prev?.limit_reached ?? false,
          error: t('err.codexUsageFailed', { detail: 'Invalid JSON' }),
          error_kind: 'network'
        }
      }

      const body = j as Record<string, unknown>
      const plan = typeof body.plan_type === 'string' ? body.plan_type : null

      let limit_reached = false
      let five_hour: CodexWindow | null = null
      let weekly: CodexWindow | null = null

      const rateLimit = body.rate_limit
      if (rateLimit && typeof rateLimit === 'object' && !Array.isArray(rateLimit)) {
        const rl = rateLimit as Record<string, unknown>
        if (rl.limit_reached === true || rl.allowed === false) {
          limit_reached = true
        }

        const pw = parseUsageWindow(rl.primary_window, nowSec)
        if (pw) {
          if (pw.kind === 'five_hour') five_hour = pw.window
          else if (pw.kind === 'weekly') weekly = pw.window
        }

        const sw = parseUsageWindow(rl.secondary_window, nowSec)
        if (sw) {
          if (sw.kind === 'five_hour') five_hour = sw.window
          else if (sw.kind === 'weekly') weekly = sw.window
        }
      }

      return {
        ts: nowSec,
        plan,
        five_hour,
        weekly,
        limit_reached,
        error: null,
        error_kind: null
      }
    }

    if (res.status === 401 || res.status === 403) {
      const error = active ? t('err.codexActiveExpired') : t('err.codexAuthExpired')
      const error_kind = active ? 'active_expired' : 'auth_expired'
      return {
        ts: prev?.ts ?? nowSec,
        plan: prev?.plan ?? null,
        five_hour: prev?.five_hour ?? null,
        weekly: prev?.weekly ?? null,
        limit_reached: prev?.limit_reached ?? false,
        error,
        error_kind
      }
    }

    return {
      ts: prev?.ts ?? nowSec,
      plan: prev?.plan ?? null,
      five_hour: prev?.five_hour ?? null,
      weekly: prev?.weekly ?? null,
      limit_reached: prev?.limit_reached ?? false,
      error: t('err.codexUsageFailed', { detail: `HTTP ${res.status}` }),
      error_kind: 'network'
    }
  } catch (e) {
    const detail = e instanceof Error && e.name ? e.name : 'Error'
    return {
      ts: prev?.ts ?? nowSec,
      plan: prev?.plan ?? null,
      five_hour: prev?.five_hour ?? null,
      weekly: prev?.weekly ?? null,
      limit_reached: prev?.limit_reached ?? false,
      error: t('err.codexUsageFailed', { detail }),
      error_kind: 'network'
    }
  }
}

/**
 * Refresh Codex token.
 * Never throws exceptions.
 */
export async function refreshCodexToken(
  auth: CodexAuth,
  fetchImpl: FetchLike
): Promise<RefreshResult> {
  const clientId = auth?.tokens?.oauth_provenance?.client_id
  const refreshToken = auth?.tokens?.refresh_token

  if (
    typeof clientId !== 'string' ||
    clientId.length === 0 ||
    typeof refreshToken !== 'string' ||
    refreshToken.length === 0
  ) {
    return { ok: false, kind: 'invalid' }
  }

  try {
    const res = await fetchImpl(CODEX_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        scope: 'openid profile email'
      }),
      signal: AbortSignal.timeout(20000)
    })

    if (res.status === 200) {
      const j = (await res.json()) as unknown
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        const body = j as Record<string, unknown>
        if (typeof body.access_token === 'string' && body.access_token.length > 0) {
          const id_token =
            typeof body.id_token === 'string' && body.id_token.length > 0
              ? body.id_token
              : typeof auth.tokens?.id_token === 'string'
                ? auth.tokens.id_token
                : ''
          const refresh_token =
            typeof body.refresh_token === 'string' && body.refresh_token.length > 0
              ? body.refresh_token
              : refreshToken

          return {
            ok: true,
            tokens: {
              id_token,
              access_token: body.access_token,
              refresh_token
            }
          }
        }
      }
      return { ok: false, kind: 'transient' }
    }

    if (res.status === 400 || res.status === 401) {
      let body: Record<string, unknown> | null = null
      try {
        const j = (await res.json()) as unknown
        if (j && typeof j === 'object' && !Array.isArray(j)) {
          body = j as Record<string, unknown>
        }
      } catch {
        // Fall back to transient on JSON parse failure
      }

      if (body) {
        const errVal = body.error
        let errStr = ''
        if (typeof errVal === 'string') {
          errStr = errVal
        } else if (errVal && typeof errVal === 'object' && !Array.isArray(errVal)) {
          const code = (errVal as Record<string, unknown>).code
          if (typeof code === 'string') {
            errStr = code
          }
        }

        if (errStr === 'invalid_grant') {
          return { ok: false, kind: 'invalid' }
        }

        const invalidTokens = [
          'refresh_token_expired',
          'refresh_token_reused',
          'refresh_token_invalidated'
        ]
        if (invalidTokens.some((tok) => errStr.includes(tok))) {
          return { ok: false, kind: 'invalid' }
        }
      }

      return { ok: false, kind: 'transient' }
    }

    return { ok: false, kind: 'transient' }
  } catch {
    return { ok: false, kind: 'transient' }
  }
}
