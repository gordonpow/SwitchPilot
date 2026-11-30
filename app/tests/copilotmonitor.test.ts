import { describe, expect, it } from 'vitest'
import type { CopilotSlot } from '../src/core/copilotaccounts'
import {
  copilotAvailableAt,
  copilotCandidates,
  copilotSlotBlocked,
  decideCopilot,
  earliestCopilotReset,
  pickNextCopilot,
  type CopilotDecisionInput
} from '../src/core/copilotmonitor'
import type { CopilotUsage } from '../src/core/copilotusagecache'

const NOW = 1_000_000
const TH = { five_hour: 95, seven_day: 90 }

const usage = (over: Partial<CopilotUsage> = {}): CopilotUsage => ({
  ts: NOW - 10,
  plan: null,
  sku: null,
  premium: { entitlement: 300, remaining: 150, used_percent: 50, unlimited: false, overage_permitted: false },
  resets_at: NOW + 1000,
  limit_reached: false,
  error: null,
  ...over
})
const withPct = (pct: number, over: Partial<CopilotUsage> = {}): CopilotUsage =>
  usage({
    premium: { entitlement: 300, remaining: 0, used_percent: pct, unlimited: false, overage_permitted: false },
    ...over
  })

const slot = (id: string, over: Partial<CopilotSlot> = {}): CopilotSlot => ({
  id,
  name: id,
  host: 'https://github.com',
  login: id,
  token: 'gho_x',
  plan: null,
  saved_at: 0,
  ...over
})

const input = (over: Partial<CopilotDecisionInput> = {}): CopilotDecisionInput => ({
  usage: withPct(95),
  thresholds: TH,
  hasInteractive: false,
  autoSwitch: true,
  lastSwitchAt: null,
  notifiedKey: null,
  now: NOW,
  ...over
})

describe('decideCopilot', () => {
  it('不切換的前置條件', () => {
    expect(decideCopilot(input({ autoSwitch: false }))).toEqual({ action: 'none' })
    expect(decideCopilot(input({ usage: null }))).toEqual({ action: 'none' })
    expect(decideCopilot(input({ usage: withPct(99, { ts: NOW - 601 }) }))).toEqual({ action: 'none' })
    expect(decideCopilot(input({ lastSwitchAt: NOW - 119 }))).toEqual({ action: 'none' })
    expect(decideCopilot(input({ lastSwitchAt: NOW - 120 })).action).toBe('switch')
  })
  it('limit_reached -> switch，continue 依互動', () => {
    expect(decideCopilot(input({ usage: usage({ limit_reached: true }), hasInteractive: true }))).toEqual({
      action: 'switch',
      continue: true,
      reason: 'limit'
    })
    expect(decideCopilot(input({ usage: usage({ limit_reached: true }) }))).toEqual({
      action: 'switch',
      continue: false,
      reason: 'limit'
    })
  })
  it('premium null 或 unlimited -> none', () => {
    expect(decideCopilot(input({ usage: usage({ premium: null }) }))).toEqual({ action: 'none' })
    expect(
      decideCopilot(
        input({
          usage: usage({
            premium: { entitlement: 0, remaining: 0, used_percent: 100, unlimited: true, overage_permitted: false }
          })
        })
      )
    ).toEqual({ action: 'none' })
  })
  it('達門檻：無互動 switch', () => {
    expect(decideCopilot(input({ usage: withPct(90) }))).toEqual({
      action: 'switch',
      continue: false,
      reason: 'threshold'
    })
  })
  it('達門檻：有互動只通知一次', () => {
    const i = input({ hasInteractive: true })
    const key = `copilot:${NOW + 1000}`
    expect(decideCopilot(i)).toEqual({ action: 'notify', key })
    expect(decideCopilot({ ...i, notifiedKey: key })).toEqual({ action: 'none' })
    expect(decideCopilot({ ...i, usage: withPct(95, { resets_at: null }) })).toEqual({
      action: 'notify',
      key: 'copilot:none'
    })
  })
  it('未達門檻 -> none', () => {
    expect(decideCopilot(input({ usage: withPct(89) }))).toEqual({ action: 'none' })
  })
})

describe('copilotSlotBlocked／copilotAvailableAt', () => {
  it('needs_login 與 null 用量', () => {
    expect(copilotSlotBlocked(slot('a', { needs_login: true }), null, TH, NOW)).toBe(true)
    expect(copilotSlotBlocked(slot('a'), null, TH, NOW)).toBe(false)
  })
  it('limit_reached', () => {
    expect(copilotSlotBlocked(slot('a'), usage({ limit_reached: true }), TH, NOW)).toBe(true)
    expect(copilotSlotBlocked(slot('a'), usage({ limit_reached: true, resets_at: null }), TH, NOW)).toBe(true)
    expect(copilotSlotBlocked(slot('a'), usage({ limit_reached: true, resets_at: NOW - 1 }), TH, NOW)).toBe(false)
  })
  it('門檻', () => {
    expect(copilotSlotBlocked(slot('a'), withPct(90), TH, NOW)).toBe(true)
    expect(copilotSlotBlocked(slot('a'), withPct(89), TH, NOW)).toBe(false)
    expect(copilotSlotBlocked(slot('a'), withPct(99, { resets_at: NOW - 1 }), TH, NOW)).toBe(false)
    expect(
      copilotSlotBlocked(
        slot('a'),
        usage({ premium: { entitlement: 0, remaining: 0, used_percent: 100, unlimited: true, overage_permitted: false } }),
        TH,
        NOW
      )
    ).toBe(false)
  })
  it('availableAt', () => {
    expect(copilotAvailableAt(null, TH, NOW)).toBe(NOW)
    expect(copilotAvailableAt(withPct(10), TH, NOW)).toBe(NOW)
    expect(copilotAvailableAt(withPct(95), TH, NOW)).toBe(NOW + 1000)
    expect(copilotAvailableAt(withPct(95, { resets_at: null }), TH, NOW)).toBe(NOW + 24 * 3600)
  })
})

describe('copilotCandidates／pickNext／earliestReset', () => {
  const slots = [slot('a'), slot('b'), slot('c'), slot('d')]
  const map: Record<string, CopilotUsage | null> = {
    a: withPct(60),
    b: withPct(20),
    c: withPct(95),
    d: null
  }
  const usageOf = (id: string): CopilotUsage | null => map[id] ?? null

  it('排除被擋與 excludeId，新鮮且低用量在前，null 排在新鮮之後', () => {
    expect(copilotCandidates(slots, usageOf, TH, NOW).map((s) => s.id)).toEqual(['b', 'a', 'd'])
    expect(copilotCandidates(slots, usageOf, TH, NOW, { excludeId: 'b' }).map((s) => s.id)).toEqual(['a', 'd'])
  })
  it('preferId 最前、extraBlocked 排除', () => {
    expect(copilotCandidates(slots, usageOf, TH, NOW, { preferId: 'd' }).map((s) => s.id)).toEqual(['d', 'b', 'a'])
    expect(copilotCandidates(slots, usageOf, TH, NOW, { extraBlocked: (s) => s.id === 'b' }).map((s) => s.id)).toEqual(
      ['a', 'd']
    )
  })
  it('過舊的排在新鮮之後', () => {
    const m2 = { ...map, b: withPct(20, { ts: NOW - 700 }) }
    expect(copilotCandidates(slots, (id) => m2[id] ?? null, TH, NOW).map((s) => s.id)).toEqual(['a', 'd', 'b'])
  })
  it('pickNext', () => {
    expect(pickNextCopilot(slots, usageOf, TH, NOW, 'b')?.id).toBe('a')
    expect(pickNextCopilot([slot('c')], usageOf, TH, NOW)).toBeNull()
  })
  it('earliestReset', () => {
    expect(earliestCopilotReset(slots, usageOf, TH, NOW)).toBe(NOW + 1000)
    expect(earliestCopilotReset([slot('a'), slot('b')], usageOf, TH, NOW)).toBeNull()
    expect(earliestCopilotReset([], usageOf, TH, NOW)).toBeNull()
  })
})
