// Copilot automatic switching decision, slot candidacy ranking, and reset estimation.
// Pure functions: no file I/O, no electron imports, no network requests.

import type { CopilotSlot } from './copilotaccounts'
import { type CopilotUsage, isStale } from './copilotusagecache'
import type { Thresholds } from './thresholds'

export interface CopilotDecisionInput {
  usage: CopilotUsage | null
  thresholds: Thresholds
  hasInteractive: boolean
  autoSwitch: boolean
  lastSwitchAt: number | null // unix 秒
  notifiedKey: string | null
  now: number // unix 秒
}

export type CopilotDecision =
  | { action: 'none' }
  | { action: 'notify'; key: string }
  | { action: 'switch'; continue: boolean; reason: 'limit' | 'threshold' }

/** 依用量與門檻決定 Copilot 自動切換行為。 */
export function decideCopilot(i: CopilotDecisionInput): CopilotDecision {
  if (!i.autoSwitch || !i.usage || isStale(i.usage, i.now, 600)) return { action: 'none' }
  if (i.lastSwitchAt !== null && i.now - i.lastSwitchAt < 120) return { action: 'none' }

  if (i.usage.limit_reached) {
    return { action: 'switch', continue: i.hasInteractive, reason: 'limit' }
  }

  const premium = i.usage.premium
  if (!premium || premium.unlimited) return { action: 'none' }

  if (premium.used_percent >= i.thresholds.seven_day) {
    if (!i.hasInteractive) return { action: 'switch', continue: false, reason: 'threshold' }
    const key = `copilot:${i.usage.resets_at ?? 'none'}`
    if (key === i.notifiedKey) return { action: 'none' }
    return { action: 'notify', key }
  }
  return { action: 'none' }
}

/** slot 是否被擋（不可用）。 */
export function copilotSlotBlocked(
  slot: CopilotSlot,
  u: CopilotUsage | null,
  th: Thresholds,
  now: number
): boolean {
  if (slot.needs_login) return true
  if (!u) return false
  const active = u.resets_at === null || u.resets_at > now
  if (u.limit_reached && active) return true
  const p = u.premium
  if (p && !p.unlimited && p.used_percent >= th.seven_day && active) return true
  return false
}

const DUMMY_SLOT: CopilotSlot = {
  id: '',
  name: '',
  host: 'https://github.com',
  login: '',
  token: '',
  plan: null,
  saved_at: 0
}

/** 解除阻擋的時間（epoch 秒）；被擋時回 resets_at（null 時 now + 24 小時），沒被擋回 now。 */
export function copilotAvailableAt(u: CopilotUsage | null, th: Thresholds, now: number): number {
  if (!u) return now
  if (!copilotSlotBlocked(DUMMY_SLOT, u, th, now)) return now
  return u.resets_at ?? now + 24 * 3600
}

export interface CopilotCandidateOpts {
  excludeId?: string | null
  preferId?: string | null
  extraBlocked?: (s: CopilotSlot) => boolean
}

/**
 * 篩選並排序可用的 Copilot slots。
 * 排除：excludeId、被擋、extraBlocked。
 * 排序：preferId 最前；快取新鮮的在前；premium.used_percent 由低到高（null／unlimited 視為 0）；最後依原順序。
 */
export function copilotCandidates(
  slots: CopilotSlot[],
  usageOf: (id: string) => CopilotUsage | null,
  th: Thresholds,
  now: number,
  opts: CopilotCandidateOpts = {}
): CopilotSlot[] {
  const filtered = slots.filter((slot) => {
    if (opts.excludeId && slot.id === opts.excludeId) return false
    if (copilotSlotBlocked(slot, usageOf(slot.id), th, now)) return false
    if (opts.extraBlocked && opts.extraBlocked(slot)) return false
    return true
  })
  const index = new Map(slots.map((s, idx) => [s.id, idx]))
  const percentOf = (u: CopilotUsage | null): number =>
    u?.premium && !u.premium.unlimited ? u.premium.used_percent : 0

  return filtered.sort((a, b) => {
    const aPrefer = opts.preferId && a.id === opts.preferId ? 1 : 0
    const bPrefer = opts.preferId && b.id === opts.preferId ? 1 : 0
    if (aPrefer !== bPrefer) return bPrefer - aPrefer

    const uA = usageOf(a.id)
    const uB = usageOf(b.id)
    const aFresh = !isStale(uA, now, 600) ? 1 : 0
    const bFresh = !isStale(uB, now, 600) ? 1 : 0
    if (aFresh !== bFresh) return bFresh - aFresh

    const pA = percentOf(uA)
    const pB = percentOf(uB)
    if (pA !== pB) return pA - pB

    return (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0)
  })
}

/** 挑選下一個可切換的 Copilot slot。 */
export function pickNextCopilot(
  slots: CopilotSlot[],
  usageOf: (id: string) => CopilotUsage | null,
  th: Thresholds,
  now: number,
  currentId?: string | null
): CopilotSlot | null {
  return copilotCandidates(slots, usageOf, th, now, { excludeId: currentId })[0] ?? null
}

/** 所有被擋 slot 中最早解除阻擋的時間；沒有被擋的回 null。 */
export function earliestCopilotReset(
  slots: CopilotSlot[],
  usageOf: (id: string) => CopilotUsage | null,
  th: Thresholds,
  now: number
): number | null {
  const blocked = slots.filter((s) => copilotSlotBlocked(s, usageOf(s.id), th, now))
  if (blocked.length === 0) return null
  return Math.min(...blocked.map((s) => copilotAvailableAt(usageOf(s.id), th, now)))
}
