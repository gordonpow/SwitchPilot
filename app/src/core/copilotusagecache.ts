// Copilot usage cache types and file I/O (copilot/usage/<slotId>.json).
// Pure Node module: no electron imports, no network requests.
import * as path from 'node:path'
import { t } from '../shared/i18n'
import * as paths from './paths'
import * as storage from './storage'

export interface CopilotPremium {
  entitlement: number
  remaining: number
  used_percent: number
  unlimited: boolean
  overage_permitted: boolean
}

export interface CopilotUsage {
  ts: number
  plan: string | null
  sku: string | null
  premium: CopilotPremium | null
  resets_at: number | null
  limit_reached: boolean
  error: string | null
  error_kind?: 'auth_expired' | 'forbidden' | 'network' | null
}

const ID_RE = /^[0-9a-f]{6}$/

function usageFile(slotId: string): string {
  return path.join(paths.copilotUsageDir(), `${slotId}.json`)
}

function isValidPremium(p: unknown): p is CopilotPremium {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false
  const obj = p as Record<string, unknown>
  return (
    typeof obj.entitlement === 'number' &&
    typeof obj.remaining === 'number' &&
    typeof obj.used_percent === 'number' &&
    typeof obj.unlimited === 'boolean' &&
    typeof obj.overage_permitted === 'boolean'
  )
}

/** Read Copilot usage cache file. Returns null if invalid id or corrupted. */
export function readCopilotUsage(slotId: string): CopilotUsage | null {
  if (!ID_RE.test(slotId)) return null
  const j = storage.readJson(usageFile(slotId))
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null
  const obj = j as Record<string, unknown>

  if (typeof obj.ts !== 'number') return null
  if (obj.plan !== null && typeof obj.plan !== 'string') return null
  if (obj.sku !== null && typeof obj.sku !== 'string') return null
  if (obj.premium !== null && !isValidPremium(obj.premium)) return null
  if (obj.resets_at !== null && typeof obj.resets_at !== 'number') return null
  if (typeof obj.limit_reached !== 'boolean') return null
  if (obj.error !== null && typeof obj.error !== 'string') return null

  const validKinds = ['auth_expired', 'forbidden', 'network', null, undefined]
  if (!validKinds.includes(obj.error_kind as string | null | undefined)) return null

  return {
    ts: obj.ts,
    plan: (obj.plan as string | null) ?? null,
    sku: (obj.sku as string | null) ?? null,
    premium: (obj.premium as CopilotPremium | null) ?? null,
    resets_at: (obj.resets_at as number | null) ?? null,
    limit_reached: obj.limit_reached,
    error: (obj.error as string | null) ?? null,
    error_kind: (obj.error_kind as CopilotUsage['error_kind']) ?? null
  }
}

/** Atomically write Copilot usage cache file. Throws on invalid id. */
export function writeCopilotUsage(slotId: string, u: CopilotUsage): void {
  if (!ID_RE.test(slotId)) throw new Error(t('err.slotIdInvalid'))
  storage.writeJsonAtomic(usageFile(slotId), u)
}

/** Check whether a usage cache entry is older than maxAgeSec. */
export function isStale(u: CopilotUsage | null, nowSec: number, maxAgeSec = 600): boolean {
  if (!u) return true
  return nowSec - u.ts >= maxAgeSec
}
