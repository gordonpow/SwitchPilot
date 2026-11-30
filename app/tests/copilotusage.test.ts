import { describe, expect, it, vi } from 'vitest'
import {
  COPILOT_USER_URL,
  type CopilotUsage,
  type FetchLike,
  failedUsage,
  fetchCopilotUsage,
  parseCopilotUser
} from '../src/core/copilotusage'
import { setLanguage, t } from '../src/shared/i18n'

describe('copilotusage', () => {
  const nowSec = 1730000000

  describe('parseCopilotUser', () => {
    it('解析實測回應（去識別化）', () => {
      const sample = {
        login: 'someone',
        copilot_plan: 'individual',
        access_type_sku: 'free_educational_quota',
        quota_reset_date: '2026-12-01',
        quota_reset_date_utc: '2026-12-01T00:00:00.000Z',
        token_based_billing: true,
        quota_snapshots: {
          chat: {
            entitlement: 0,
            remaining: 0,
            percent_remaining: 100.0,
            unlimited: true,
            overage_permitted: false,
            quota_id: 'chat'
          },
          completions: {
            entitlement: 0,
            remaining: 0,
            percent_remaining: 100.0,
            unlimited: true,
            overage_permitted: false,
            quota_id: 'completions'
          },
          premium_interactions: {
            entitlement: 200,
            remaining: 200,
            percent_remaining: 100.0,
            unlimited: false,
            overage_permitted: false,
            quota_id: 'premium_interactions',
            quota_remaining: 200.0
          }
        }
      }

      const parsed = parseCopilotUser(sample, nowSec)

      expect(parsed).toEqual({
        ts: nowSec,
        plan: 'individual',
        sku: 'free_educational_quota',
        resets_at: Date.UTC(2026, 11, 1) / 1000,
        premium: {
          entitlement: 200,
          remaining: 200,
          used_percent: 0,
          unlimited: false,
          overage_permitted: false
        },
        limit_reached: false
      })
    })

    it('用掉 150（remaining: 50, percent_remaining: 25 -> 75%）', () => {
      const data = {
        copilot_plan: 'business',
        access_type_sku: 'business_sku',
        quota_snapshots: {
          premium_interactions: {
            entitlement: 200,
            remaining: 50,
            percent_remaining: 25.0,
            unlimited: false,
            overage_permitted: false
          }
        }
      }

      const parsed = parseCopilotUser(data, nowSec)
      expect(parsed.premium?.used_percent).toBe(75)
      expect(parsed.premium?.remaining).toBe(50)
      expect(parsed.limit_reached).toBe(false)
    })

    it('remaining: 0 -> limit_reached', () => {
      const data = {
        quota_snapshots: {
          premium_interactions: {
            entitlement: 200,
            remaining: 0,
            percent_remaining: 0,
            unlimited: false,
            overage_permitted: false
          }
        }
      }

      const parsed = parseCopilotUser(data, nowSec)
      expect(parsed.premium?.remaining).toBe(0)
      expect(parsed.premium?.used_percent).toBe(100)
      expect(parsed.limit_reached).toBe(true)
    })

    it('overage_permitted: true 且 remaining: 0 -> 不算 limit_reached', () => {
      const data = {
        quota_snapshots: {
          premium_interactions: {
            entitlement: 200,
            remaining: 0,
            percent_remaining: 0,
            unlimited: false,
            overage_permitted: true
          }
        }
      }

      const parsed = parseCopilotUser(data, nowSec)
      expect(parsed.premium?.overage_permitted).toBe(true)
      expect(parsed.limit_reached).toBe(false)
    })

    it('unlimited 時 used_percent 為 0 且不算 limit_reached', () => {
      const data = {
        quota_snapshots: {
          premium_interactions: {
            entitlement: 0,
            remaining: 0,
            percent_remaining: 0,
            unlimited: true,
            overage_permitted: false
          }
        }
      }

      const parsed = parseCopilotUser(data, nowSec)
      expect(parsed.premium?.unlimited).toBe(true)
      expect(parsed.premium?.used_percent).toBe(0)
      expect(parsed.limit_reached).toBe(false)
    })

    it('缺 premium_interactions -> premium 為 null 且 limit_reached 為 false', () => {
      const data = {
        copilot_plan: 'individual',
        quota_snapshots: {
          chat: { entitlement: 0 }
        }
      }

      const parsed = parseCopilotUser(data, nowSec)
      expect(parsed.premium).toBeNull()
      expect(parsed.limit_reached).toBe(false)

      const noSnapshots = parseCopilotUser({}, nowSec)
      expect(noSnapshots.premium).toBeNull()
      expect(noSnapshots.limit_reached).toBe(false)
    })

    it('entitlement: 0 非 unlimited -> limit_reached', () => {
      const data = {
        quota_snapshots: {
          premium_interactions: {
            entitlement: 0,
            remaining: 0,
            unlimited: false,
            overage_permitted: false
          }
        }
      }

      const parsed = parseCopilotUser(data, nowSec)
      expect(parsed.premium?.entitlement).toBe(0)
      expect(parsed.premium?.unlimited).toBe(false)
      expect(parsed.limit_reached).toBe(true)
    })

    it('只有 quota_reset_date 時以 UTC 00:00 解析', () => {
      const data = {
        quota_reset_date: '2026-12-01'
      }

      const parsed = parseCopilotUser(data, nowSec)
      expect(parsed.resets_at).toBe(Date.UTC(2026, 11, 1) / 1000)
    })

    it('沒有 percent_remaining 時用 entitlement 計算 used_percent', () => {
      const data = {
        quota_snapshots: {
          premium_interactions: {
            entitlement: 200,
            remaining: 50,
            unlimited: false,
            overage_permitted: false
          }
        }
      }

      const parsed = parseCopilotUser(data, nowSec)
      // (200 - 50) / 200 * 100 = 75
      expect(parsed.premium?.used_percent).toBe(75)
    })

    it('無效輸入或損壞資料不丟例外', () => {
      expect(parseCopilotUser(null, nowSec)).toEqual({
        ts: nowSec,
        plan: null,
        sku: null,
        premium: null,
        resets_at: null,
        limit_reached: false
      })

      expect(parseCopilotUser('not-json', nowSec)).toEqual({
        ts: nowSec,
        plan: null,
        sku: null,
        premium: null,
        resets_at: null,
        limit_reached: false
      })

      expect(parseCopilotUser({ quota_reset_date_utc: 'invalid-date' }, nowSec).resets_at).toBeNull()
    })
  })

  describe('fetchCopilotUsage', () => {
    it('正確發送請求標頭與 URL', async () => {
      let capturedUrl = ''
      let capturedInit: RequestInit | undefined

      const mockFetch: FetchLike = vi.fn().mockImplementation(async (url, init) => {
        capturedUrl = url
        capturedInit = init
        return new Response(JSON.stringify({ copilot_plan: 'individual' }), { status: 200 })
      })

      const res = await fetchCopilotUsage('test-token-123', mockFetch, nowSec)

      expect(res.ok).toBe(true)
      expect(capturedUrl).toBe(COPILOT_USER_URL)
      expect(capturedInit?.method).toBe('GET')
      const headers = capturedInit?.headers as Record<string, string>
      expect(headers['Authorization']).toBe('token test-token-123')
      expect(headers['Accept']).toBe('application/json')
      expect(headers['User-Agent']).toBe('SwitchPilot')
    })

    it('200 成功解析回傳 usage', async () => {
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            copilot_plan: 'enterprise',
            access_type_sku: 'enterprise_sku',
            quota_snapshots: {
              premium_interactions: {
                entitlement: 500,
                remaining: 400,
                percent_remaining: 80,
                unlimited: false,
                overage_permitted: false
              }
            }
          }),
          { status: 200 }
        )
      )

      const res = await fetchCopilotUsage('my-token', mockFetch, nowSec)

      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.usage.plan).toBe('enterprise')
        expect(res.usage.sku).toBe('enterprise_sku')
        expect(res.usage.premium?.remaining).toBe(400)
        expect(res.usage.premium?.used_percent).toBe(20)
        expect(res.usage.error).toBeNull()
        expect(res.usage.error_kind).toBeNull()
      }
    })

    it('401 回傳 auth', async () => {
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(new Response('', { status: 401 }))
      const res = await fetchCopilotUsage('bad-token', mockFetch, nowSec)
      expect(res).toEqual({ ok: false, kind: 'auth', status: 401 })
    })

    it('403 回傳 forbidden', async () => {
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(new Response('', { status: 403 }))
      const res = await fetchCopilotUsage('my-token', mockFetch, nowSec)
      expect(res).toEqual({ ok: false, kind: 'forbidden', status: 403 })
    })

    it('500 回傳 network 並帶 status 500', async () => {
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(new Response('Server Error', { status: 500 }))
      const res = await fetchCopilotUsage('my-token', mockFetch, nowSec)
      expect(res).toEqual({ ok: false, kind: 'network', status: 500 })
    })

    it('JSON 壞掉回傳 network 並帶 status 200', async () => {
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(new Response('not a json', { status: 200 }))
      const res = await fetchCopilotUsage('my-token', mockFetch, nowSec)
      expect(res).toEqual({ ok: false, kind: 'network', status: 200 })
    })

    it('fetch 丟例外回傳 network 且 status 為 null', async () => {
      const mockFetch: FetchLike = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
      const res = await fetchCopilotUsage('my-token', mockFetch, nowSec)
      expect(res).toEqual({ ok: false, kind: 'network', status: null })
    })
  })

  describe('failedUsage', () => {
    it('保留 prev 舊值', () => {
      const prev: CopilotUsage = {
        ts: nowSec - 60,
        plan: 'individual',
        sku: 'free_quota',
        premium: {
          entitlement: 200,
          remaining: 120,
          used_percent: 40,
          unlimited: false,
          overage_permitted: false
        },
        resets_at: 1735000000,
        limit_reached: false,
        error: null,
        error_kind: null
      }

      const res = failedUsage(prev, 'network', 503, nowSec)

      expect(res.ts).toBe(prev.ts)
      expect(res.plan).toBe('individual')
      expect(res.sku).toBe('free_quota')
      expect(res.premium).toEqual(prev.premium)
      expect(res.resets_at).toBe(1735000000)
      expect(res.limit_reached).toBe(false)
      expect(res.error_kind).toBe('network')
      expect(res.error).toContain('503')
    })

    it('沒有 prev 時使用預設值', () => {
      const res = failedUsage(null, 'auth', 401, nowSec)

      expect(res.ts).toBe(nowSec)
      expect(res.plan).toBeNull()
      expect(res.sku).toBeNull()
      expect(res.premium).toBeNull()
      expect(res.resets_at).toBeNull()
      expect(res.limit_reached).toBe(false)
      expect(res.error_kind).toBe('auth_expired')
      expect(res.error).toBe(t('err.copilotAuthExpired'))
    })

    it('forbidden 錯誤訊息包含 status 且 error_kind 為 forbidden', () => {
      const res = failedUsage(null, 'forbidden', 403, nowSec)
      expect(res.error_kind).toBe('forbidden')
      expect(res.error).toContain('403')
    })

    it('status 為 null 時錯誤訊息包含未知標籤', () => {
      setLanguage('zh-TW')
      const res = failedUsage(null, 'network', null, nowSec)
      expect(res.error_kind).toBe('network')
      expect(res.error).toContain(t('common.unknown'))
      expect(res.error).not.toContain('null')
    })

    it('錯誤訊息絕不含 token 或回應內容', () => {
      const fakeToken = 'gho_secret_leaked_token_xyz987'
      const res = failedUsage(null, 'network', 500, nowSec)
      expect(res.error).not.toContain(fakeToken)
      expect(res.error).not.toContain('secret')
    })
  })
})
