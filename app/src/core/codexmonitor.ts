// Codex automatic switching decision, slot candidacy ranking, and reset estimation.
// Pure functions: no file I/O, no electron imports, no network requests.

import type { CodexSlot } from './codexaccounts'
import { type CodexUsage, isStale } from './codexusagecache'
import type { Thresholds } from './thresholds'

export interface CodexDecisionInput {
  usage: CodexUsage | null
  thresholds: Thresholds
  hasInteractive: boolean
  autoSwitch: boolean
  lastSwitchAt: number | null // unix 秒
  notifiedKey: string | null // 上次通知的 key
  now: number // unix 秒
}

export type CodexDecision =
  | { action: 'none' }
  | { action: 'notify'; key: string }
  | { action: 'switch'; continue: boolean; reason: 'limit' | 'threshold' }

/**
 * 依據用量與門檻決定 Codex 自動切換行為。
 */
export function decideCodex(i: CodexDecisionInput): CodexDecision {
  // 1. 不切換：!autoSwitch、usage 為 null、isStale(usage, now)，或 lastSwitchAt 在 120 秒內
  if (!i.autoSwitch || !i.usage || isStale(i.usage, i.now)) {
    return { action: 'none' }
  }
  if (i.lastSwitchAt !== null && i.now - i.lastSwitchAt < 120) {
    return { action: 'none' }
  }

  // 2. usage.limit_reached -> switch, continue: hasInteractive, reason: 'limit'
  if (i.usage.limit_reached) {
    return {
      action: 'switch',
      continue: i.hasInteractive,
      reason: 'limit'
    }
  }

  // 3. 判斷是否達門檻：five_hour.used_percent >= thresholds.five_hour，或 weekly.used_percent >= thresholds.seven_day
  const fiveReached =
    i.usage.five_hour !== null &&
    i.usage.five_hour.used_percent >= i.thresholds.five_hour
  const weeklyReached =
    i.usage.weekly !== null &&
    i.usage.weekly.used_percent >= i.thresholds.seven_day

  if (fiveReached || weeklyReached) {
    if (!i.hasInteractive) {
      return {
        action: 'switch',
        continue: false,
        reason: 'threshold'
      }
    }

    // 有互動 codex：先算 key = 'th:' + (達門檻視窗中最晚的 resets_at ?? 'none')
    const reachedResets: number[] = []
    if (fiveReached && typeof i.usage.five_hour?.resets_at === 'number') {
      reachedResets.push(i.usage.five_hour.resets_at)
    }
    if (weeklyReached && typeof i.usage.weekly?.resets_at === 'number') {
      reachedResets.push(i.usage.weekly.resets_at)
    }

    const latestReset = reachedResets.length > 0 ? Math.max(...reachedResets) : 'none'
    const key = `th:${latestReset}`

    if (key === i.notifiedKey) {
      return { action: 'none' }
    }
    return { action: 'notify', key }
  }

  // 4. 其他 -> none
  return { action: 'none' }
}

/**
 * 檢查 slot 是否被阻擋（不可用）。
 * 任一條件成立即回傳 true：
 * - slot.needs_login
 * - usage.limit_reached 且（無任何 resets_at 或有 resets_at > now）
 * - 任一視窗達門檻，且該視窗 resets_at 為 null 或大於 now
 */
export function codexSlotBlocked(
  slot: CodexSlot,
  usage: CodexUsage | null,
  th: Thresholds,
  now: number
): boolean {
  if (slot.needs_login) return true
  if (!usage) return false

  if (usage.limit_reached) {
    const resets: number[] = []
    if (typeof usage.five_hour?.resets_at === 'number') {
      resets.push(usage.five_hour.resets_at)
    }
    if (typeof usage.weekly?.resets_at === 'number') {
      resets.push(usage.weekly.resets_at)
    }
    if (resets.length === 0 || resets.some((r) => r > now)) {
      return true
    }
  }

  if (
    usage.five_hour !== null &&
    usage.five_hour.used_percent >= th.five_hour &&
    (usage.five_hour.resets_at === null || usage.five_hour.resets_at > now)
  ) {
    return true
  }

  if (
    usage.weekly !== null &&
    usage.weekly.used_percent >= th.seven_day &&
    (usage.weekly.resets_at === null || usage.weekly.resets_at > now)
  ) {
    return true
  }

  return false
}

/**
 * 評估 usage 解除阻擋的時間戳（epoch 秒）。
 * 被擋時取擋住它的視窗中最晚的 resets_at（沒有就用 now + 5*3600）；沒被擋時回 now。
 */
export function codexAvailableAt(
  usage: CodexUsage | null,
  th: Thresholds,
  now: number
): number {
  if (!usage) return now
  const dummySlot: CodexSlot = {
    id: '',
    name: '',
    email: '',
    user_id: '',
    account_id: '',
    plan: null,
    auth: { auth_mode: 'chatgpt' },
    saved_at: 0
  }
  if (!codexSlotBlocked(dummySlot, usage, th, now)) {
    return now
  }

  const blockingResets: number[] = []

  const fiveBlocked =
    usage?.five_hour !== null &&
    (usage?.five_hour?.used_percent ?? 0) >= th.five_hour &&
    (usage?.five_hour?.resets_at === null || usage.five_hour.resets_at > now)
  if (fiveBlocked && typeof usage?.five_hour?.resets_at === 'number') {
    blockingResets.push(usage.five_hour.resets_at)
  }

  const weeklyBlocked =
    usage?.weekly !== null &&
    (usage?.weekly?.used_percent ?? 0) >= th.seven_day &&
    (usage?.weekly?.resets_at === null || usage.weekly.resets_at > now)
  if (weeklyBlocked && typeof usage?.weekly?.resets_at === 'number') {
    blockingResets.push(usage.weekly.resets_at)
  }

  if (usage?.limit_reached) {
    if (typeof usage.five_hour?.resets_at === 'number' && usage.five_hour.resets_at > now) {
      blockingResets.push(usage.five_hour.resets_at)
    }
    if (typeof usage.weekly?.resets_at === 'number' && usage.weekly.resets_at > now) {
      blockingResets.push(usage.weekly.resets_at)
    }
  }

  if (blockingResets.length > 0) {
    return Math.max(...blockingResets)
  }
  return now + 5 * 3600
}

export interface CodexCandidateOpts {
  excludeId?: string | null
  preferId?: string | null
  extraBlocked?: (s: CodexSlot) => boolean
}

/**
 * 依規則篩選並排序可用的 Codex slots。
 * 排除：excludeId、codexSlotBlocked、extraBlocked。
 * 排序：preferId 最前；其次快取新鮮（!isStale）的在前；再依 five_hour.used_percent 由低到高（null 視為 0）；最後依 slots 原順序。
 */
export function codexCandidates(
  slots: CodexSlot[],
  usageOf: (id: string) => CodexUsage | null,
  th: Thresholds,
  now: number,
  opts: CodexCandidateOpts = {}
): CodexSlot[] {
  const filtered = slots.filter((slot) => {
    if (opts.excludeId && slot.id === opts.excludeId) return false
    const u = usageOf(slot.id)
    if (codexSlotBlocked(slot, u, th, now)) return false
    if (opts.extraBlocked && opts.extraBlocked(slot)) return false
    return true
  })

  const slotIndex = new Map(slots.map((s, idx) => [s.id, idx]))

  return filtered.sort((a, b) => {
    // 1. preferId 最前
    const aPrefer = opts.preferId && a.id === opts.preferId ? 1 : 0
    const bPrefer = opts.preferId && b.id === opts.preferId ? 1 : 0
    if (aPrefer !== bPrefer) return bPrefer - aPrefer

    // 2. 快取新鮮（!isStale）的在前
    const uA = usageOf(a.id)
    const uB = usageOf(b.id)
    const aFresh = !isStale(uA, now) ? 1 : 0
    const bFresh = !isStale(uB, now) ? 1 : 0
    if (aFresh !== bFresh) return bFresh - aFresh

    // 3. five_hour.used_percent 由低到高（null 視為 0）
    const aPercent = uA?.five_hour?.used_percent ?? 0
    const bPercent = uB?.five_hour?.used_percent ?? 0
    if (aPercent !== bPercent) return aPercent - bPercent

    // 4. slots 原順序
    const idxA = slotIndex.get(a.id) ?? 0
    const idxB = slotIndex.get(b.id) ?? 0
    return idxA - idxB
  })
}

/**
 * 挑選下一個可切換的 Codex slot。
 */
export function pickNextCodex(
  slots: CodexSlot[],
  usageOf: (id: string) => CodexUsage | null,
  th: Thresholds,
  now: number,
  currentId?: string | null
): CodexSlot | null {
  return codexCandidates(slots, usageOf, th, now, { excludeId: currentId })[0] ?? null
}

/**
 * 找出所有被擋的 slot 中，最早解除阻擋的時間戳（epoch 秒）。
 * 沒有任何 slot 或沒有任何被擋的 slot 時回傳 null。
 */
export function earliestCodexReset(
  slots: CodexSlot[],
  usageOf: (id: string) => CodexUsage | null,
  th: Thresholds,
  now: number
): number | null {
  if (slots.length === 0) return null
  const blocked = slots.filter((s) => codexSlotBlocked(s, usageOf(s.id), th, now))
  if (blocked.length === 0) return null
  const resets = blocked.map((s) => codexAvailableAt(usageOf(s.id), th, now))
  return Math.min(...resets)
}
