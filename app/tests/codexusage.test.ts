import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { CodexAuth } from '../src/core/codexauth'
import * as paths from '../src/core/paths'
import {
  CODEX_USAGE_URL,
  type CodexUsage,
  type FetchLike,
  fetchCodexUsage,
  isStale,
  readCodexUsage,
  refreshCodexToken,
  writeCodexUsage
} from '../src/core/codexusage'
import { useTempEnv } from './helpers'

useTempEnv()

const mkAuth = (opts: {
  accessToken?: string
  accountId?: string
  refreshToken?: string
  clientId?: string
  idToken?: string
} = {}): CodexAuth => ({
  auth_mode: 'chatgpt',
  tokens: {
    access_token: opts.accessToken !== undefined ? opts.accessToken : 'secret-access-token-123',
    account_id: opts.accountId !== undefined ? opts.accountId : 'acct_openai_456',
    refresh_token: opts.refreshToken !== undefined ? opts.refreshToken : 'secret-refresh-token-789',
    id_token: opts.idToken !== undefined ? opts.idToken : 'header.payload-id.sig',
    oauth_provenance: {
      client_id: opts.clientId !== undefined ? opts.clientId : 'client-id-abc'
    }
  }
})

describe('codexusage', () => {
  describe('fetchCodexUsage', () => {
    it('視窗依秒數對應（primary 為 604800 時對應到 weekly）', async () => {
      const auth = mkAuth()
      const nowSec = 1730000000
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            plan_type: 'team',
            rate_limit: {
              allowed: true,
              limit_reached: false,
              primary_window: {
                limit_window_seconds: 604800,
                used_percent: 25.5,
                reset_at: 1730604800
              },
              secondary_window: {
                limit_window_seconds: 18000,
                used_percent: 10.0,
                reset_at: 1730018000
              }
            }
          }),
          { status: 200 }
        )
      )

      const usage = await fetchCodexUsage(auth, '1.2.3', mockFetch, null, false, nowSec)

      expect(usage.error).toBeNull()
      expect(usage.error_kind).toBeNull()
      expect(usage.plan).toBe('team')
      expect(usage.limit_reached).toBe(false)
      expect(usage.ts).toBe(nowSec)
      // primary_window should map to weekly because limit_window_seconds is 604800
      expect(usage.weekly).toEqual({
        used_percent: 25.5,
        resets_at: 1730604800
      })
      // secondary_window should map to five_hour because limit_window_seconds is 18000
      expect(usage.five_hour).toEqual({
        used_percent: 10.0,
        resets_at: 1730018000
      })
    })

    it('reset_after_seconds 後備（沒有 reset_at 時）', async () => {
      const auth = mkAuth()
      const nowSec = 1730000000
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            rate_limit: {
              allowed: true,
              primary_window: {
                limit_window_seconds: 18000,
                used_percent: 50,
                reset_after_seconds: 7200
              },
              secondary_window: {
                limit_window_seconds: 604800,
                used_percent: 80
                // neither reset_at nor reset_after_seconds
              }
            }
          }),
          { status: 200 }
        )
      )

      const usage = await fetchCodexUsage(auth, '1.2.3', mockFetch, null, false, nowSec)

      expect(usage.five_hour).toEqual({
        used_percent: 50,
        resets_at: nowSec + 7200
      })
      expect(usage.weekly).toEqual({
        used_percent: 80,
        resets_at: null
      })
    })

    it('limit_reached 為 true 或 allowed 為 false 時 limit_reached 均為 true', async () => {
      const auth = mkAuth()
      const nowSec = 1730000000

      // Case 1: limit_reached = true
      const fetch1: FetchLike = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            rate_limit: {
              allowed: true,
              limit_reached: true
            }
          }),
          { status: 200 }
        )
      )
      const u1 = await fetchCodexUsage(auth, '1.0', fetch1, null, false, nowSec)
      expect(u1.limit_reached).toBe(true)

      // Case 2: allowed = false
      const fetch2: FetchLike = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            rate_limit: {
              allowed: false,
              limit_reached: false
            }
          }),
          { status: 200 }
        )
      )
      const u2 = await fetchCodexUsage(auth, '1.0', fetch2, null, false, nowSec)
      expect(u2.limit_reached).toBe(true)

      // Case 3: allowed = true, limit_reached = false
      const fetch3: FetchLike = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            rate_limit: {
              allowed: true,
              limit_reached: false
            }
          }),
          { status: 200 }
        )
      )
      const u3 = await fetchCodexUsage(auth, '1.0', fetch3, null, false, nowSec)
      expect(u3.limit_reached).toBe(false)
    })

    it('401 時區分 active 與非 active 兩種情況', async () => {
      const auth = mkAuth()
      const nowSec = 1730000000
      const prevUsage: CodexUsage = {
        ts: nowSec - 100,
        plan: 'plus',
        five_hour: { used_percent: 30, resets_at: 1730005000 },
        weekly: { used_percent: 60, resets_at: 1730500000 },
        limit_reached: false,
        error: null
      }

      // active = true: active_expired
      const fetchActive: FetchLike = vi.fn().mockResolvedValue(new Response('', { status: 401 }))
      const activeRes = await fetchCodexUsage(auth, '1.0', fetchActive, prevUsage, true, nowSec)
      expect(activeRes.error_kind).toBe('active_expired')
      expect(activeRes.error).toBeTruthy()
      expect(activeRes.plan).toBe('plus')
      expect(activeRes.five_hour).toEqual(prevUsage.five_hour)
      expect(activeRes.weekly).toEqual(prevUsage.weekly)

      // active = false: auth_expired
      const fetchInactive: FetchLike = vi.fn().mockResolvedValue(new Response('', { status: 401 }))
      const inactiveRes = await fetchCodexUsage(auth, '1.0', fetchInactive, prevUsage, false, nowSec)
      expect(inactiveRes.error_kind).toBe('auth_expired')
      expect(inactiveRes.error).toBeTruthy()
      expect(inactiveRes.plan).toBe('plus')

      // 403 active = false without prev: fields default to null/false
      const fetch403: FetchLike = vi.fn().mockResolvedValue(new Response('', { status: 403 }))
      const noPrevRes = await fetchCodexUsage(auth, '1.0', fetch403, null, false, nowSec)
      expect(noPrevRes.error_kind).toBe('auth_expired')
      expect(noPrevRes.plan).toBeNull()
      expect(noPrevRes.five_hour).toBeNull()
      expect(noPrevRes.weekly).toBeNull()
      expect(noPrevRes.limit_reached).toBe(false)
    })

    it('500 與網路例外保留 prev', async () => {
      const auth = mkAuth()
      const nowSec = 1730000000
      const prevUsage: CodexUsage = {
        ts: nowSec - 50,
        plan: 'pro',
        five_hour: { used_percent: 15, resets_at: 1730010000 },
        weekly: { used_percent: 45, resets_at: 1730600000 },
        limit_reached: false,
        error: null
      }

      // HTTP 500
      const fetch500: FetchLike = vi.fn().mockResolvedValue(new Response('Server Error', { status: 500 }))
      const res500 = await fetchCodexUsage(auth, '1.0', fetch500, prevUsage, false, nowSec)
      expect(res500.error_kind).toBe('network')
      expect(res500.error).toContain('HTTP 500')
      expect(res500.plan).toBe('pro')
      expect(res500.five_hour).toEqual(prevUsage.five_hour)
      expect(res500.weekly).toEqual(prevUsage.weekly)

      // Network exception (TypeError)
      const fetchNetwork: FetchLike = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
      const resNetwork = await fetchCodexUsage(auth, '1.0', fetchNetwork, prevUsage, false, nowSec)
      expect(resNetwork.error_kind).toBe('network')
      expect(resNetwork.error).toContain('TypeError')
      expect(resNetwork.plan).toBe('pro')
      expect(resNetwork.five_hour).toEqual(prevUsage.five_hour)
    })

    it('error 內容絕不含 token 或 response body', async () => {
      const secretToken = 'super-secret-access-token-999'
      const auth = mkAuth({ accessToken: secretToken })
      const nowSec = 1730000000

      const secretBody = '{"error": "sensitive leaked text secret-body-xyz"}'
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(new Response(secretBody, { status: 500 }))

      const usage = await fetchCodexUsage(auth, '1.0', mockFetch, null, false, nowSec)
      expect(usage.error).not.toContain(secretToken)
      expect(usage.error).not.toContain('secret-body-xyz')
      expect(usage.error).not.toContain('sensitive')
    })

    it('請求 headers 與 URL 正確', async () => {
      const auth = mkAuth({ accessToken: 'my-tok', accountId: 'my-acc' })
      let capturedUrl = ''
      let capturedInit: RequestInit | undefined
      const mockFetch: FetchLike = vi.fn().mockImplementation(async (url, init) => {
        capturedUrl = url
        capturedInit = init
        return new Response(JSON.stringify({ plan_type: 'free' }), { status: 200 })
      })

      await fetchCodexUsage(auth, '2.0.1', mockFetch, null, false, 1730000000)

      expect(capturedUrl).toBe(CODEX_USAGE_URL)
      expect(capturedInit?.method).toBe('GET')
      const headers = capturedInit?.headers as Record<string, string>
      expect(headers['Authorization']).toBe('Bearer my-tok')
      expect(headers['ChatGPT-Account-Id']).toBe('my-acc')
      expect(headers['User-Agent']).toBe('codex_cli_rs/2.0.1')
    })

    it('缺 access_token 或 account_id 時不發請求，回傳 auth_expired', async () => {
      const mockFetch: FetchLike = vi.fn()

      // 缺 access_token
      const auth1 = mkAuth({ accessToken: '' })
      const u1 = await fetchCodexUsage(auth1, '1.0', mockFetch, null, false, 1730000000)
      expect(mockFetch).not.toHaveBeenCalled()
      expect(u1.error_kind).toBe('auth_expired')

      // 缺 account_id
      const auth2 = mkAuth({ accountId: '' })
      const u2 = await fetchCodexUsage(auth2, '1.0', mockFetch, null, false, 1730000000)
      expect(mockFetch).not.toHaveBeenCalled()
      expect(u2.error_kind).toBe('auth_expired')
    })
  })

  describe('refreshCodexToken', () => {
    it('成功更新 token', async () => {
      const auth = mkAuth({
        clientId: 'client-1',
        refreshToken: 'old-refresh',
        idToken: 'old-id'
      })
      let capturedBody = ''
      const mockFetch: FetchLike = vi.fn().mockImplementation(async (_url, init) => {
        capturedBody = init.body as string
        return new Response(
          JSON.stringify({
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            id_token: 'new-id'
          }),
          { status: 200 }
        )
      })

      const res = await refreshCodexToken(auth, mockFetch)

      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.tokens.access_token).toBe('new-access')
        expect(res.tokens.refresh_token).toBe('new-refresh')
        expect(res.tokens.id_token).toBe('new-id')
      }
      expect(JSON.parse(capturedBody)).toEqual({
        client_id: 'client-1',
        grant_type: 'refresh_token',
        refresh_token: 'old-refresh',
        scope: 'openid profile email'
      })
    })

    it('回應缺 refresh_token 或 id_token 時沿用原值', async () => {
      const auth = mkAuth({
        refreshToken: 'orig-refresh-token',
        idToken: 'orig-id-token'
      })
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: 'new-access'
            // refresh_token and id_token are omitted
          }),
          { status: 200 }
        )
      )

      const res = await refreshCodexToken(auth, mockFetch)

      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.tokens.access_token).toBe('new-access')
        expect(res.tokens.refresh_token).toBe('orig-refresh-token')
        expect(res.tokens.id_token).toBe('orig-id-token')
      }
    })

    it('400/401 invalid_grant 回傳 invalid', async () => {
      const auth = mkAuth()
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
      )

      const res = await refreshCodexToken(auth, mockFetch)
      expect(res).toEqual({ ok: false, kind: 'invalid' })
    })

    it('400/401 refresh_token_reused／expired／invalidated 回傳 invalid', async () => {
      const auth = mkAuth()

      // String error with refresh_token_reused
      const fetch1: FetchLike = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'refresh_token_reused' }), { status: 400 })
      )
      const res1 = await refreshCodexToken(auth, fetch1)
      expect(res1).toEqual({ ok: false, kind: 'invalid' })

      // Object error with code: refresh_token_expired
      const fetch2: FetchLike = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { code: 'refresh_token_expired' } }), { status: 401 })
      )
      const res2 = await refreshCodexToken(auth, fetch2)
      expect(res2).toEqual({ ok: false, kind: 'invalid' })

      // String error with refresh_token_invalidated
      const fetch3: FetchLike = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'refresh_token_invalidated' }), { status: 401 })
      )
      const res3 = await refreshCodexToken(auth, fetch3)
      expect(res3).toEqual({ ok: false, kind: 'invalid' })
    })

    it('400/401 其他錯誤回傳 transient', async () => {
      const auth = mkAuth()
      const mockFetch: FetchLike = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'slow_down' }), { status: 400 })
      )

      const res = await refreshCodexToken(auth, mockFetch)
      expect(res).toEqual({ ok: false, kind: 'transient' })
    })

    it('500 與網路錯誤回傳 transient', async () => {
      const auth = mkAuth()

      // HTTP 500
      const fetch500: FetchLike = vi.fn().mockResolvedValue(new Response('', { status: 500 }))
      const res500 = await refreshCodexToken(auth, fetch500)
      expect(res500).toEqual({ ok: false, kind: 'transient' })

      // Network error
      const fetchNet: FetchLike = vi.fn().mockRejectedValue(new Error('Network offline'))
      const resNet = await refreshCodexToken(auth, fetchNet)
      expect(resNet).toEqual({ ok: false, kind: 'transient' })
    })

    it('缺 client_id 或 refresh_token 時不發請求回傳 invalid', async () => {
      const mockFetch: FetchLike = vi.fn()

      // Missing client_id
      const authNoClient = mkAuth({ clientId: '' })
      const res1 = await refreshCodexToken(authNoClient, mockFetch)
      expect(mockFetch).not.toHaveBeenCalled()
      expect(res1).toEqual({ ok: false, kind: 'invalid' })

      // Missing refresh_token
      const authNoRefresh = mkAuth({ refreshToken: '' })
      const res2 = await refreshCodexToken(authNoRefresh, mockFetch)
      expect(mockFetch).not.toHaveBeenCalled()
      expect(res2).toEqual({ ok: false, kind: 'invalid' })
    })
  })

  describe('快取與 SAFE_ID', () => {
    it('readCodexUsage 與 writeCodexUsage 正常讀寫', () => {
      const usage: CodexUsage = {
        ts: 1730000000,
        plan: 'pro',
        five_hour: { used_percent: 20, resets_at: 1730018000 },
        weekly: { used_percent: 50, resets_at: 1730604800 },
        limit_reached: false,
        error: null,
        error_kind: null
      }

      writeCodexUsage('slot_1', usage)
      const readBack = readCodexUsage('slot_1')
      expect(readBack).toEqual(usage)
    })

    it('不存在或損壞的快取回傳 null', () => {
      expect(readCodexUsage('non_existent')).toBeNull()

      const slotFile = path.join(paths.codexUsageDir(), 'corrupt.json')
      fs.mkdirSync(path.dirname(slotFile), { recursive: true })

      // Corrupt JSON
      fs.writeFileSync(slotFile, 'not json')
      expect(readCodexUsage('corrupt')).toBeNull()

      // Missing ts field
      fs.writeFileSync(slotFile, JSON.stringify({ plan: 'pro', limit_reached: false }))
      expect(readCodexUsage('corrupt')).toBeNull()

      // Invalid window field type
      fs.writeFileSync(
        slotFile,
        JSON.stringify({
          ts: 1730000000,
          limit_reached: false,
          five_hour: { used_percent: 'twenty' }
        })
      )
      expect(readCodexUsage('corrupt')).toBeNull()

      // Invalid limit_reached type
      fs.writeFileSync(
        slotFile,
        JSON.stringify({
          ts: 1730000000,
          limit_reached: 'yes'
        })
      )
      expect(readCodexUsage('corrupt')).toBeNull()
    })

    it('SAFE_ID 驗證：不合法 ID 讀取回 null，寫入丟出例外', () => {
      const usage: CodexUsage = {
        ts: 1730000000,
        plan: null,
        five_hour: null,
        weekly: null,
        limit_reached: false,
        error: null
      }

      const badIds = ['../bad', 'a/b', 'a\\b', '', 'slot!@#', 'a'.repeat(65)]
      for (const bad of badIds) {
        expect(readCodexUsage(bad)).toBeNull()
        expect(() => writeCodexUsage(bad, usage)).toThrow()
      }
    })
  })

  describe('isStale', () => {
    it('null 快取視為過期', () => {
      expect(isStale(null, 1000)).toBe(true)
    })

    it('未達 maxAgeSec 視為不過期，達門檻或超過視為過期', () => {
      const usage: CodexUsage = {
        ts: 1000,
        plan: null,
        five_hour: null,
        weekly: null,
        limit_reached: false,
        error: null
      }

      // nowSec - ts = 500 < 600
      expect(isStale(usage, 1500, 600)).toBe(false)
      // nowSec - ts = 600 >= 600
      expect(isStale(usage, 1600, 600)).toBe(true)
      // nowSec - ts = 700 >= 600
      expect(isStale(usage, 1700, 600)).toBe(true)
    })
  })
})
