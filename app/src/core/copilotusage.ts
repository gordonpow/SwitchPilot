// GitHub Copilot usage polling and user parsing.
// Pure Node module: no electron imports; fetch is injected via parameter.
import { t } from '../shared/i18n'
import type { FetchLike } from './agyquota'
import type { CopilotPremium, CopilotUsage } from './copilotusagecache'

export const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user'

export type { FetchLike } from './agyquota'
export {
  type CopilotPremium,
  type CopilotUsage,
  readCopilotUsage,
  writeCopilotUsage,
  isStale
} from './copilotusagecache'

export type CopilotFetchResult =
  | { ok: true; usage: CopilotUsage }
  | { ok: false; kind: 'auth' | 'forbidden' | 'network'; status: number | null }

function parseResetDate(utcVal: unknown, localVal: unknown): number | null {
  if (typeof utcVal === 'string' && utcVal.trim()) {
    const ms = Date.parse(utcVal.trim())
    if (Number.isFinite(ms)) {
      return Math.floor(ms / 1000)
    }
  }
  if (typeof localVal === 'string' && localVal.trim()) {
    let s = localVal.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      s = `${s}T00:00:00.000Z`
    }
    const ms = Date.parse(s)
    if (Number.isFinite(ms)) {
      return Math.floor(ms / 1000)
    }
  }
  return null
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Parse Copilot user info from internal API response.
 * Never throws exceptions.
 */
export function parseCopilotUser(
  json: unknown,
  nowSec: number
): Omit<CopilotUsage, 'error' | 'error_kind'> {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return {
      ts: nowSec,
      plan: null,
      sku: null,
      premium: null,
      resets_at: null,
      limit_reached: false
    }
  }

  const obj = json as Record<string, unknown>
  const plan = typeof obj.copilot_plan === 'string' ? obj.copilot_plan : null
  const sku = typeof obj.access_type_sku === 'string' ? obj.access_type_sku : null
  const resets_at = parseResetDate(obj.quota_reset_date_utc, obj.quota_reset_date)

  let premium: CopilotPremium | null = null
  const snapshots = obj.quota_snapshots
  if (snapshots && typeof snapshots === 'object' && !Array.isArray(snapshots)) {
    const pi = (snapshots as Record<string, unknown>).premium_interactions
    if (pi && typeof pi === 'object' && !Array.isArray(pi)) {
      const p = pi as Record<string, unknown>
      const unlimited = p.unlimited === true
      const entitlement =
        typeof p.entitlement === 'number' && Number.isFinite(p.entitlement) ? p.entitlement : 0
      const remaining =
        typeof p.remaining === 'number' && Number.isFinite(p.remaining) ? p.remaining : 0
      const overage_permitted = p.overage_permitted === true

      let used_percent = 0
      if (unlimited) {
        used_percent = 0
      } else if (typeof p.percent_remaining === 'number' && Number.isFinite(p.percent_remaining)) {
        used_percent = clamp(100 - p.percent_remaining, 0, 100)
      } else if (entitlement > 0) {
        used_percent = clamp(((entitlement - remaining) / entitlement) * 100, 0, 100)
      } else {
        used_percent = 0
      }

      premium = {
        entitlement,
        remaining,
        used_percent,
        unlimited,
        overage_permitted
      }
    }
  }

  const limit_reached =
    premium !== null && !premium.unlimited && !premium.overage_permitted && premium.remaining <= 0

  return {
    ts: nowSec,
    plan,
    sku,
    premium,
    resets_at,
    limit_reached
  }
}

/**
 * Fetch Copilot usage for the given token.
 * Never throws exceptions.
 */
export async function fetchCopilotUsage(
  token: string,
  fetchImpl: FetchLike,
  nowSec: number
): Promise<CopilotFetchResult> {
  try {
    const res = await fetchImpl(COPILOT_USER_URL, {
      method: 'GET',
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/json',
        'User-Agent': 'SwitchPilot'
      },
      signal: AbortSignal.timeout(20000)
    })

    if (res.status === 200) {
      try {
        const json = (await res.json()) as unknown
        return {
          ok: true,
          usage: {
            ...parseCopilotUser(json, nowSec),
            error: null,
            error_kind: null
          }
        }
      } catch {
        return { ok: false, kind: 'network', status: res.status }
      }
    }

    if (res.status === 401) {
      return { ok: false, kind: 'auth', status: 401 }
    }

    if (res.status === 403) {
      return { ok: false, kind: 'forbidden', status: 403 }
    }

    return { ok: false, kind: 'network', status: res.status }
  } catch {
    return { ok: false, kind: 'network', status: null }
  }
}

/**
 * Construct CopilotUsage for failed fetch attempts.
 * Preserves previous values when available.
 */
export function failedUsage(
  prev: CopilotUsage | null,
  kind: 'auth' | 'forbidden' | 'network',
  status: number | null,
  nowSec: number
): CopilotUsage {
  const statusStr = status !== null ? String(status) : t('common.unknown')

  let error: string
  let error_kind: CopilotUsage['error_kind']

  if (kind === 'auth') {
    error = t('err.copilotAuthExpired')
    error_kind = 'auth_expired'
  } else if (kind === 'forbidden') {
    error = t('err.copilotForbidden', { status: statusStr })
    error_kind = 'forbidden'
  } else {
    error = t('err.copilotNetwork', { status: statusStr })
    error_kind = 'network'
  }

  return {
    ts: prev?.ts ?? nowSec,
    plan: prev?.plan ?? null,
    sku: prev?.sku ?? null,
    premium: prev?.premium ?? null,
    resets_at: prev?.resets_at ?? null,
    limit_reached: prev?.limit_reached ?? false,
    error,
    error_kind
  }
}
