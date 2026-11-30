import { describe, expect, it } from 'vitest'
import type { CodexSlot } from '../src/core/codexaccounts'
import {
  codexAvailableAt,
  codexCandidates,
  codexSlotBlocked,
  decideCodex,
  earliestCodexReset,
  pickNextCodex,
  type CodexDecisionInput
} from '../src/core/codexmonitor'
import type { CodexUsage } from '../src/core/codexusage'
import type { Thresholds } from '../src/core/thresholds'

const NOW = 10000

const TH: Thresholds = {
  five_hour: 95,
  seven_day: 95
}

function makeUsage(o: Partial<CodexUsage> = {}): CodexUsage {
  return {
    ts: NOW,
    plan: 'pro',
    five_hour: { used_percent: 50, resets_at: NOW + 3600 },
    weekly: { used_percent: 40, resets_at: NOW + 86400 },
    limit_reached: false,
    error: null,
    error_kind: null,
    ...o
  }
}

function makeSlot(id: string, o: Partial<CodexSlot> = {}): CodexSlot {
  return {
    id,
    name: `User ${id}`,
    email: `user${id}@example.com`,
    user_id: `user-${id}`,
    account_id: `acct-${id}`,
    plan: 'pro',
    auth: { auth_mode: 'chatgpt' },
    saved_at: NOW,
    ...o
  }
}

describe('codexmonitor', () => {
  describe('decideCodex', () => {
    const baseInput: CodexDecisionInput = {
      usage: makeUsage(),
      thresholds: TH,
      hasInteractive: true,
      autoSwitch: true,
      lastSwitchAt: null,
      notifiedKey: null,
      now: NOW
    }

    it('autoSwitch 為 false 時回 none', () => {
      const res = decideCodex({ ...baseInput, autoSwitch: false })
      expect(res).toEqual({ action: 'none' })
    })

    it('usage 為 null 時回 none', () => {
      const res = decideCodex({ ...baseInput, usage: null })
      expect(res).toEqual({ action: 'none' })
    })

    it('usage 過期（isStale）時回 none', () => {
      const staleUsage = makeUsage({ ts: NOW - 601 }) // > 600 秒
      const res = decideCodex({ ...baseInput, usage: staleUsage })
      expect(res).toEqual({ action: 'none' })
    })

    it('lastSwitchAt 在 120 秒內時防抖回 none', () => {
      const res = decideCodex({ ...baseInput, lastSwitchAt: NOW - 100 })
      expect(res).toEqual({ action: 'none' })

      const resEdge = decideCodex({ ...baseInput, lastSwitchAt: NOW - 119 })
      expect(resEdge).toEqual({ action: 'none' })
    })

    it('usage.limit_reached 觸發 switch；依 hasInteractive 決定 continue', () => {
      const limitUsage = makeUsage({ limit_reached: true })

      // 有互動 codex -> continue: true
      const resWithInter = decideCodex({
        ...baseInput,
        usage: limitUsage,
        hasInteractive: true
      })
      expect(resWithInter).toEqual({
        action: 'switch',
        continue: true,
        reason: 'limit'
      })

      // 無互動 codex -> continue: false
      const resNoInter = decideCodex({
        ...baseInput,
        usage: limitUsage,
        hasInteractive: false
      })
      expect(resNoInter).toEqual({
        action: 'switch',
        continue: false,
        reason: 'limit'
      })
    })

    it('達門檻且沒有互動 codex 時觸發 switch，continue 為 false，reason 為 threshold', () => {
      const thUsage = makeUsage({
        five_hour: { used_percent: 96, resets_at: NOW + 1000 }
      })
      const res = decideCodex({
        ...baseInput,
        usage: thUsage,
        hasInteractive: false
      })
      expect(res).toEqual({
        action: 'switch',
        continue: false,
        reason: 'threshold'
      })
    })

    it('達門檻且有互動 codex 時發出 notify；同一個 resets_at 去重回 none', () => {
      const r5 = NOW + 2000
      const r7 = NOW + 5000
      const thUsage = makeUsage({
        five_hour: { used_percent: 96, resets_at: r5 },
        weekly: { used_percent: 98, resets_at: r7 }
      })

      // 最晚的 resets_at 為 r7
      const expectedKey = `th:${r7}`
      const resNotify = decideCodex({
        ...baseInput,
        usage: thUsage,
        hasInteractive: true,
        notifiedKey: null
      })
      expect(resNotify).toEqual({
        action: 'notify',
        key: expectedKey
      })

      // notifiedKey 相符時去重回 none
      const resDedupe = decideCodex({
        ...baseInput,
        usage: thUsage,
        hasInteractive: true,
        notifiedKey: expectedKey
      })
      expect(resDedupe).toEqual({ action: 'none' })
    })

    it('達門檻但無 resets_at 時通知 key 為 th:none', () => {
      const thUsage = makeUsage({
        five_hour: { used_percent: 96, resets_at: null },
        weekly: null
      })
      const res = decideCodex({
        ...baseInput,
        usage: thUsage,
        hasInteractive: true,
        notifiedKey: null
      })
      expect(res).toEqual({
        action: 'notify',
        key: 'th:none'
      })
    })

    it('低於門檻且無 limit_reached 時回 none', () => {
      const normalUsage = makeUsage({
        five_hour: { used_percent: 50, resets_at: NOW + 1000 },
        weekly: { used_percent: 60, resets_at: NOW + 2000 }
      })
      const res = decideCodex({
        ...baseInput,
        usage: normalUsage
      })
      expect(res).toEqual({ action: 'none' })
    })
  })

  describe('codexSlotBlocked', () => {
    it('slot.needs_login 為 true 時擋住', () => {
      const slot = makeSlot('a', { needs_login: true })
      expect(codexSlotBlocked(slot, null, TH, NOW)).toBe(true)
      expect(codexSlotBlocked(slot, makeUsage(), TH, NOW)).toBe(true)
    })

    it('usage 為 null 且 needs_login 為 false 時不擋', () => {
      const slot = makeSlot('a')
      expect(codexSlotBlocked(slot, null, TH, NOW)).toBe(false)
    })

    it('limit_reached 判定：重置時間已過就不擋', () => {
      const slot = makeSlot('a')

      // 沒有任何 resets_at -> 擋住
      const noResets = makeUsage({
        limit_reached: true,
        five_hour: { used_percent: 10, resets_at: null },
        weekly: null
      })
      expect(codexSlotBlocked(slot, noResets, TH, NOW)).toBe(true)

      // 有 resets_at > now -> 擋住
      const futureReset = makeUsage({
        limit_reached: true,
        five_hour: { used_percent: 10, resets_at: NOW + 100 }
      })
      expect(codexSlotBlocked(slot, futureReset, TH, NOW)).toBe(true)

      // 所有 resets_at <= now（重置時間已過）-> 不擋
      const pastReset = makeUsage({
        limit_reached: true,
        five_hour: { used_percent: 10, resets_at: NOW - 50 },
        weekly: { used_percent: 10, resets_at: NOW - 10 }
      })
      expect(codexSlotBlocked(slot, pastReset, TH, NOW)).toBe(false)
    })

    it('視窗達門檻判定：重置時間已過就不擋', () => {
      const slot = makeSlot('a')

      // resets_at 為 null -> 擋住
      const nullReset = makeUsage({
        five_hour: { used_percent: 96, resets_at: null }
      })
      expect(codexSlotBlocked(slot, nullReset, TH, NOW)).toBe(true)

      // resets_at > now -> 擋住
      const futureReset = makeUsage({
        five_hour: { used_percent: 96, resets_at: NOW + 100 }
      })
      expect(codexSlotBlocked(slot, futureReset, TH, NOW)).toBe(true)

      // resets_at <= now -> 不擋
      const pastReset = makeUsage({
        five_hour: { used_percent: 96, resets_at: NOW - 100 },
        weekly: { used_percent: 50, resets_at: NOW + 1000 }
      })
      expect(codexSlotBlocked(slot, pastReset, TH, NOW)).toBe(false)
    })
  })

  describe('codexAvailableAt', () => {
    it('沒被擋時回傳 now', () => {
      const u = makeUsage({ five_hour: { used_percent: 50, resets_at: NOW + 100 } })
      expect(codexAvailableAt(u, TH, NOW)).toBe(NOW)
    })

    it('被擋時取擋住它的視窗中最晚的 resets_at', () => {
      const u = makeUsage({
        five_hour: { used_percent: 96, resets_at: NOW + 500 },
        weekly: { used_percent: 97, resets_at: NOW + 1500 }
      })
      expect(codexAvailableAt(u, TH, NOW)).toBe(NOW + 1500)
    })

    it('被擋但無 resets_at 時回傳 now + 5*3600', () => {
      const u = makeUsage({
        five_hour: { used_percent: 96, resets_at: null },
        weekly: null
      })
      expect(codexAvailableAt(u, TH, NOW)).toBe(NOW + 5 * 3600)
    })
  })

  describe('codexCandidates', () => {
    const slots = [
      makeSlot('s1'),
      makeSlot('s2'),
      makeSlot('s3'),
      makeSlot('s4')
    ]

    it('排除 excludeId、codexSlotBlocked、extraBlocked', () => {
      const usages: Record<string, CodexUsage | null> = {
        s1: makeUsage({ five_hour: { used_percent: 20, resets_at: NOW + 100 } }),
        s2: makeUsage({ five_hour: { used_percent: 96, resets_at: NOW + 100 } }), // blocked
        s3: makeUsage({ five_hour: { used_percent: 30, resets_at: NOW + 100 } }),
        s4: makeUsage({ five_hour: { used_percent: 40, resets_at: NOW + 100 } })
      }

      const res = codexCandidates(
        slots,
        (id) => usages[id],
        TH,
        NOW,
        {
          excludeId: 's1',
          extraBlocked: (s) => s.id === 's4'
        }
      )

      expect(res.map((s) => s.id)).toEqual(['s3'])
    })

    it('排序：preferId 最前，其次快取新鮮，再依 5 小時用量由低到高，最後依原順序', () => {
      // s1: 新鮮，five: 80
      // s2: 新鮮，five: 20
      // s3: stale (ts: NOW - 700)，five: 10
      // s4: 新鮮，five: 50 -> preferId
      const usages: Record<string, CodexUsage | null> = {
        s1: makeUsage({ ts: NOW, five_hour: { used_percent: 80, resets_at: NOW + 100 } }),
        s2: makeUsage({ ts: NOW, five_hour: { used_percent: 20, resets_at: NOW + 100 } }),
        s3: makeUsage({ ts: NOW - 700, five_hour: { used_percent: 10, resets_at: NOW + 100 } }),
        s4: makeUsage({ ts: NOW, five_hour: { used_percent: 50, resets_at: NOW + 100 } })
      }

      const res = codexCandidates(
        slots,
        (id) => usages[id],
        TH,
        NOW,
        {
          preferId: 's4'
        }
      )

      // s4 被 prefer -> 第一個
      // 接著新鮮的有 s2 (20%) 與 s1 (80%) -> s2 在前，s1 在後
      // 最後過期的 s3 (雖然 10% 但 stale 排在新鮮後面)
      expect(res.map((s) => s.id)).toEqual(['s4', 's2', 's1', 's3'])
    })
  })

  describe('pickNextCodex', () => {
    it('排除 currentId 並挑選第一個候選', () => {
      const slots = [makeSlot('s1'), makeSlot('s2')]
      const usages: Record<string, CodexUsage | null> = {
        s1: makeUsage({ five_hour: { used_percent: 10, resets_at: NOW + 100 } }),
        s2: makeUsage({ five_hour: { used_percent: 30, resets_at: NOW + 100 } })
      }

      const next = pickNextCodex(slots, (id) => usages[id], TH, NOW, 's1')
      expect(next?.id).toBe('s2')

      const none = pickNextCodex(slots, (id) => usages[id], TH, NOW, null)
      expect(none?.id).toBe('s1')
    })
  })

  describe('earliestCodexReset', () => {
    it('空 slots 回傳 null', () => {
      expect(earliestCodexReset([], () => null, TH, NOW)).toBeNull()
    })

    it('沒有任何 slot 被擋時回傳 null', () => {
      const slots = [makeSlot('s1'), makeSlot('s2')]
      const usages: Record<string, CodexUsage | null> = {
        s1: makeUsage({ five_hour: { used_percent: 20, resets_at: NOW + 100 } }),
        s2: makeUsage({ five_hour: { used_percent: 30, resets_at: NOW + 100 } })
      }
      expect(earliestCodexReset(slots, (id) => usages[id], TH, NOW)).toBeNull()
    })

    it('回傳所有被擋 slot 中最小的 codexAvailableAt', () => {
      const slots = [makeSlot('s1'), makeSlot('s2'), makeSlot('s3')]
      const usages: Record<string, CodexUsage | null> = {
        s1: makeUsage({ five_hour: { used_percent: 96, resets_at: NOW + 3000 } }), // 擋住，reset NOW + 3000
        s2: makeUsage({ five_hour: { used_percent: 97, resets_at: NOW + 1000 } }), // 擋住，reset NOW + 1000
        s3: makeUsage({ five_hour: { used_percent: 20, resets_at: NOW + 500 } })  // 未擋住
      }
      expect(earliestCodexReset(slots, (id) => usages[id], TH, NOW)).toBe(NOW + 1000)
    })
  })
})
