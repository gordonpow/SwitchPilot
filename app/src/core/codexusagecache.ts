// Codex usage cache types and file I/O (codex/usage/<slotId>.json).
// No network code, so scripts may import it. Re-exported by codexusage.ts.
import * as path from 'node:path'
import { t } from '../shared/i18n'
import * as paths from './paths'
import * as storage from './storage'

export interface CodexWindow {
  used_percent: number
  resets_at: number | null // epoch seconds
}

export interface CodexUsage {
  /** 最後一次查詢成功的時間（unix 秒）；失敗時沿用舊值，以免舊數值被當成新資料 */
  ts: number
  plan: string | null
  five_hour: CodexWindow | null
  weekly: CodexWindow | null
  limit_reached: boolean
  error: string | null
  error_kind?: 'auth_expired' | 'active_expired' | 'network' | null
}

// ---- Cache: codex/usage/<slotId>.json ----

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

function usageFile(slotId: string): string {
  return path.join(paths.codexUsageDir(), `${slotId}.json`)
}

function isValidWindow(w: unknown): w is CodexWindow {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return false
  const obj = w as Record<string, unknown>
  if (typeof obj.used_percent !== 'number') return false
  if (obj.resets_at !== null && typeof obj.resets_at !== 'number') return false
  return true
}

export function readCodexUsage(slotId: string): CodexUsage | null {
  if (!SAFE_ID.test(slotId)) return null
  const j = storage.readJson(usageFile(slotId))
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null
  const obj = j as Record<string, unknown>

  if (typeof obj.ts !== 'number') return null
  if (obj.plan !== null && typeof obj.plan !== 'string') return null
  if (obj.five_hour !== null && !isValidWindow(obj.five_hour)) return null
  if (obj.weekly !== null && !isValidWindow(obj.weekly)) return null
  if (typeof obj.limit_reached !== 'boolean') return null
  if (obj.error !== null && typeof obj.error !== 'string') return null

  const validKinds = ['auth_expired', 'active_expired', 'network', null, undefined]
  if (!validKinds.includes(obj.error_kind as string | null | undefined)) return null

  return {
    ts: obj.ts,
    plan: (obj.plan as string | null) ?? null,
    five_hour: (obj.five_hour as CodexWindow | null) ?? null,
    weekly: (obj.weekly as CodexWindow | null) ?? null,
    limit_reached: obj.limit_reached,
    error: (obj.error as string | null) ?? null,
    error_kind: (obj.error_kind as CodexUsage['error_kind']) ?? null
  }
}

export function writeCodexUsage(slotId: string, u: CodexUsage): void {
  if (!SAFE_ID.test(slotId)) throw new Error(t('err.slotIdInvalid'))
  storage.writeJsonAtomic(usageFile(slotId), u)
}

export function isStale(u: CodexUsage | null, nowSec: number, maxAgeSec = 600): boolean {
  if (!u) return true
  return nowSec - u.ts >= maxAgeSec
}
