import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as paths from '../src/core/paths'
import * as storage from '../src/core/storage'
import * as codexauth from '../src/core/codexauth'
import {
  type CodexAuth,
  codexIdentity,
  decodeJwt,
  readCodexAuth,
  sameIdentity,
  writeCodexAuth
} from '../src/core/codexauth'
import {
  currentCodexSlotId,
  deleteCodex,
  isUnsavedCodexLogin,
  listCodexSlots,
  readCodexSlot,
  renameCodex,
  saveCodexAuthAsSlot,
  saveCurrentCodex,
  setCodexNeedsLogin,
  switchCodexFile,
  syncCurrentCodexBack,
  writeCodexSlotTokens
} from '../src/core/codexaccounts'
import { useTempEnv } from './helpers'

const mkJwt = (claims: Record<string, unknown>): string =>
  'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y'

const mkIdClaims = (
  userId = 'usr_123',
  email = 'test@example.com',
  plan: string | null = 'pro'
): Record<string, unknown> => ({
  sub: 'sub_' + userId,
  email,
  ...(plan !== null || userId
    ? {
        'https://api.openai.com/auth': {
          chatgpt_user_id: userId,
          ...(plan !== null ? { chatgpt_plan_type: plan } : {})
        }
      }
    : {})
})

const mkAuth = (opts: {
  userId?: string
  accountId?: string
  email?: string
  plan?: string | null
  exp?: number
  lastRefresh?: string
} = {}): CodexAuth => {
  const userId = opts.userId ?? 'usr_123'
  const accountId = opts.accountId ?? 'acct_456'
  const email = opts.email ?? 'Test@Example.com'
  const plan = opts.plan !== undefined ? opts.plan : 'pro'
  const exp = opts.exp ?? 1800000000

  return {
    auth_mode: 'chatgpt',
    tokens: {
      id_token: mkJwt(mkIdClaims(userId, email, plan)),
      access_token: mkJwt({ exp }),
      refresh_token: 'ref_' + userId,
      account_id: accountId,
      oauth_provenance: {
        issuer: 'https://auth.openai.com',
        client_id: 'client_xyz'
      }
    },
    last_refresh: opts.lastRefresh ?? '2026-11-17T00:00:00Z'
  }
}

describe('codexauth', () => {
  describe('decodeJwt', () => {
    it('正常 JWT 解碼 payload', () => {
      const payload = { sub: 'abc', role: 'admin' }
      const token = mkJwt(payload)
      expect(decodeJwt(token)).toEqual(payload)
    })

    it('壞輸入回傳 null', () => {
      expect(decodeJwt('')).toBeNull()
      expect(decodeJwt('invalid')).toBeNull()
      expect(decodeJwt('a.b')).toBeNull() // invalid base64url or non-json
      expect(decodeJwt(null as unknown as string)).toBeNull()
      expect(decodeJwt(123 as unknown as string)).toBeNull()

      // 有效 base64url 但不是 JSON
      const notJson = 'x.' + Buffer.from('not json').toString('base64url') + '.y'
      expect(decodeJwt(notJson)).toBeNull()

      // 有效 JSON 但為陣列或純數字
      const arrayJson = 'x.' + Buffer.from(JSON.stringify([1, 2])).toString('base64url') + '.y'
      expect(decodeJwt(arrayJson)).toBeNull()

      const numJson = 'x.' + Buffer.from(JSON.stringify(123)).toString('base64url') + '.y'
      expect(decodeJwt(numJson)).toBeNull()
    })
  })

  describe('codexIdentity', () => {
    it('解析完整的 ChatGPT 登入身分', () => {
      const auth = mkAuth({
        userId: 'u1',
        accountId: 'a1',
        email: 'USER@DOMAIN.COM',
        plan: 'team',
        exp: 1700000000
      })
      const ident = codexIdentity(auth)
      expect(ident).toEqual({
        user_id: 'u1',
        account_id: 'a1',
        email: 'user@domain.com',
        plan: 'team',
        access_exp: 1700000000
      })
    })

    it('缺 chatgpt_user_id 時以 sub 為備援', () => {
      const idClaims = {
        sub: 'sub_fallback_user',
        email: 'fallback@example.com'
      }
      const auth: CodexAuth = {
        auth_mode: 'chatgpt',
        tokens: {
          id_token: mkJwt(idClaims),
          account_id: 'a1'
        }
      }
      const ident = codexIdentity(auth)
      expect(ident?.user_id).toBe('sub_fallback_user')
      expect(ident?.email).toBe('fallback@example.com')
      expect(ident?.plan).toBeNull()
      expect(ident?.access_exp).toBeNull()
    })

    it('非 chatgpt、缺少必要欄位或 claims 損毀時回傳 null 且不拋錯', () => {
      expect(codexIdentity(null)).toBeNull()
      expect(codexIdentity({})).toBeNull()
      expect(codexIdentity({ auth_mode: 'apikey' })).toBeNull()

      // 缺 tokens
      expect(codexIdentity({ auth_mode: 'chatgpt' })).toBeNull()

      // 缺 id_token
      expect(codexIdentity({ auth_mode: 'chatgpt', tokens: { account_id: 'a' } })).toBeNull()

      // 缺 account_id
      expect(codexIdentity({ auth_mode: 'chatgpt', tokens: { id_token: 'xxx' } })).toBeNull()

      // id_token 不是合法的 JWT
      expect(
        codexIdentity({ auth_mode: 'chatgpt', tokens: { id_token: 'bad', account_id: 'a' } })
      ).toBeNull()

      // 無 chatgpt_user_id 也無 sub
      const emptyClaims = { email: 'x@x.com' }
      expect(
        codexIdentity({
          auth_mode: 'chatgpt',
          tokens: { id_token: mkJwt(emptyClaims), account_id: 'a' }
        })
      ).toBeNull()
    })
  })

  describe('sameIdentity', () => {
    it('比對 user_id 與 account_id', () => {
      expect(
        sameIdentity({ user_id: 'u1', account_id: 'a1' }, { user_id: 'u1', account_id: 'a1' })
      ).toBe(true)
      expect(
        sameIdentity({ user_id: 'u1', account_id: 'a1' }, { user_id: 'u1', account_id: 'a2' })
      ).toBe(false)
      expect(
        sameIdentity({ user_id: 'u1', account_id: 'a1' }, { user_id: 'u2', account_id: 'a1' })
      ).toBe(false)
      expect(sameIdentity(null, { user_id: 'u1', account_id: 'a1' })).toBe(false)
    })
  })

  describe('readCodexAuth & writeCodexAuth', () => {
    useTempEnv()

    it('檔案不存在回傳 null', () => {
      expect(readCodexAuth()).toBeNull()
    })

    it('成功寫入與讀回', () => {
      const auth = mkAuth({ userId: 'u_rw' })
      writeCodexAuth(auth)
      expect(readCodexAuth()).toEqual(auth)
    })

    it('檔案存在但 JSON 損毀時丟出例外', () => {
      fs.writeFileSync(paths.codexAuthFile(), '{ corrupted json')
      expect(() => readCodexAuth()).toThrow()
    })
  })
})

describe('codexaccounts', () => {
  useTempEnv()

  it('saveCurrentCodex：建立新 slot，email 小寫，預設名稱為 email', () => {
    const auth = mkAuth({ userId: 'u1', accountId: 'a1', email: 'User1@Example.com' })
    writeCodexAuth(auth)

    const slot = saveCurrentCodex()
    expect(slot.id).toMatch(/^[0-9a-f]{6}$/)
    expect(slot.email).toBe('user1@example.com')
    expect(slot.name).toBe('user1@example.com')
    expect(slot.user_id).toBe('u1')
    expect(slot.account_id).toBe('a1')
    expect(slot.plan).toBe('pro')
    expect(fs.existsSync(path.join(paths.codexSlotsDir(), `${slot.id}.json`))).toBe(true)

    expect(listCodexSlots()).toHaveLength(1)
    expect(currentCodexSlotId()).toBe(slot.id)
    expect(isUnsavedCodexLogin()).toBe(false)
  })

  it('saveCurrentCodex：指定自訂名稱', () => {
    const auth = mkAuth({ userId: 'u1', accountId: 'a1', email: 'User1@Example.com' })
    writeCodexAuth(auth)

    const slot = saveCurrentCodex('主要帳號')
    expect(slot.name).toBe('主要帳號')
    expect(readCodexSlot(slot.id)?.name).toBe('主要帳號')
  })

  it('saveCurrentCodex：同識別更新時保留原名稱（除非明確傳入新名稱）', () => {
    const auth1 = mkAuth({ userId: 'u1', accountId: 'a1', plan: 'free' })
    writeCodexAuth(auth1)
    const slot1 = saveCurrentCodex('帳號一')
    expect(slot1.name).toBe('帳號一')
    expect(slot1.plan).toBe('free')

    // 更新 token 與 plan，不給新名稱 -> 保留「帳號一」
    const auth2 = mkAuth({ userId: 'u1', accountId: 'a1', plan: 'plus', exp: 1900000000 })
    writeCodexAuth(auth2)
    const slot2 = saveCurrentCodex()
    expect(slot2.id).toBe(slot1.id)
    expect(slot2.name).toBe('帳號一')
    expect(slot2.plan).toBe('plus')

    // 再次更新並給予新名稱 -> 更新為新名稱
    const auth3 = mkAuth({ userId: 'u1', accountId: 'a1', plan: 'pro' })
    writeCodexAuth(auth3)
    const slot3 = saveCurrentCodex('新自訂名稱')
    expect(slot3.id).toBe(slot1.id)
    expect(slot3.name).toBe('新自訂名稱')
    expect(listCodexSlots()).toHaveLength(1)
  })

  it('saveCurrentCodex：沒有登入時丟出 err.codexNoLogin', () => {
    expect(() => saveCurrentCodex()).toThrow('目前沒有可管理的 Codex（ChatGPT）登入')

    // 損毀的 auth 也是丟錯
    writeCodexAuth({ auth_mode: 'apikey' })
    expect(() => saveCurrentCodex()).toThrow('目前沒有可管理的 Codex（ChatGPT）登入')
  })

  it('currentCodexSlotId & isUnsavedCodexLogin', () => {
    // 尚未有 auth.json
    expect(currentCodexSlotId()).toBeNull()
    expect(isUnsavedCodexLogin()).toBe(false)

    // auth.json 損毀
    fs.writeFileSync(paths.codexAuthFile(), '{ corrupted')
    expect(currentCodexSlotId()).toBeNull()
    expect(isUnsavedCodexLogin()).toBe(false)

    // 寫入有效但未儲存的登入
    const auth = mkAuth({ userId: 'u_unsaved', accountId: 'a_unsaved' })
    writeCodexAuth(auth)
    expect(currentCodexSlotId()).toBeNull()
    expect(isUnsavedCodexLogin()).toBe(true)

    // 儲存為 slot
    const slot = saveCurrentCodex()
    expect(currentCodexSlotId()).toBe(slot.id)
    expect(isUnsavedCodexLogin()).toBe(false)
  })

  it('syncCurrentCodexBack：tokens 或 last_refresh 有變才寫，清除 needs_login', () => {
    const auth = mkAuth({ userId: 'u1', accountId: 'a1', lastRefresh: 'time1' })
    writeCodexAuth(auth)
    const slot = saveCurrentCodex()
    setCodexNeedsLogin(slot.id, true)
    expect(readCodexSlot(slot.id)?.needs_login).toBe(true)

    // 內容相同 -> 回傳 false，不更動
    expect(syncCurrentCodexBack()).toBe(false)
    expect(readCodexSlot(slot.id)?.needs_login).toBe(true)

    // last_refresh 改變 -> 寫回並清除 needs_login
    const authUpdated = mkAuth({ userId: 'u1', accountId: 'a1', lastRefresh: 'time2' })
    writeCodexAuth(authUpdated)
    expect(syncCurrentCodexBack()).toBe(true)
    const refreshedSlot = readCodexSlot(slot.id)
    expect(refreshedSlot?.auth.last_refresh).toBe('time2')
    expect(refreshedSlot?.needs_login).toBeUndefined()

    // 再次 sync，無變化 -> 回傳 false
    expect(syncCurrentCodexBack()).toBe(false)

    // auth.json 不存在或無 slot 時回傳 false
    fs.rmSync(paths.codexAuthFile(), { force: true })
    expect(syncCurrentCodexBack()).toBe(false)
  })

  it('writeCodexSlotTokens：只更換 tokens 與 last_refresh 並清除 needs_login，保留其他欄位', () => {
    const auth = mkAuth({ userId: 'u1', accountId: 'a1' })
    const slot = saveCodexAuthAsSlot(auth, '測試帳號')
    setCodexNeedsLogin(slot.id, true)

    const newIdToken = mkJwt(mkIdClaims('u1', 'test@example.com', 'enterprise'))
    writeCodexSlotTokens(
      slot.id,
      {
        id_token: newIdToken,
        access_token: 'new_access',
        refresh_token: 'new_refresh'
      },
      '2026-11-17T12:00:00Z'
    )

    const updated = readCodexSlot(slot.id)!
    expect(updated.needs_login).toBeUndefined()
    expect(updated.auth.last_refresh).toBe('2026-11-17T12:00:00Z')
    expect(updated.auth.tokens?.id_token).toBe(newIdToken)
    expect(updated.auth.tokens?.access_token).toBe('new_access')
    expect(updated.auth.tokens?.refresh_token).toBe('new_refresh')
    // 原有欄位保留
    expect(updated.auth.tokens?.account_id).toBe('a1')
    expect(updated.auth.tokens?.oauth_provenance).toEqual({
      issuer: 'https://auth.openai.com',
      client_id: 'client_xyz'
    })
    expect(updated.plan).toBe('enterprise')
    expect(updated.name).toBe('測試帳號')
  })

  it('switchCodexFile：成功切換並在切換前 sync back', () => {
    // 建立 slot 1 與 slot 2
    const auth1 = mkAuth({ userId: 'u1', accountId: 'a1', lastRefresh: 't1' })
    const s1 = saveCodexAuthAsSlot(auth1, 'Slot 1')

    const auth2 = mkAuth({ userId: 'u2', accountId: 'a2', lastRefresh: 't2' })
    const s2 = saveCodexAuthAsSlot(auth2, 'Slot 2')

    // 目前使用 slot 1，但在外部被更新了 last_refresh
    const auth1Updated = mkAuth({ userId: 'u1', accountId: 'a1', lastRefresh: 't1_refreshed' })
    writeCodexAuth(auth1Updated)

    // 切換到 slot 2
    switchCodexFile(s2.id)

    // 檢查 slot 1 是否被 sync back
    expect(readCodexSlot(s1.id)?.auth.last_refresh).toBe('t1_refreshed')

    // 檢查 auth.json 是否已成為 slot 2
    expect(currentCodexSlotId()).toBe(s2.id)
    expect(readCodexAuth()?.tokens?.account_id).toBe('a2')
  })

  it('switchCodexFile：未儲存登入時拒絕覆寫', () => {
    const s1 = saveCodexAuthAsSlot(mkAuth({ userId: 'u1', accountId: 'a1' }))

    // 寫入另一個全新且未儲存的登入到 auth.json
    writeCodexAuth(mkAuth({ userId: 'u_new', accountId: 'a_new' }))
    expect(isUnsavedCodexLogin()).toBe(true)

    expect(() => switchCodexFile(s1.id)).toThrow(
      '目前的 Codex 登入尚未儲存，請先按「儲存目前登入」，以免被覆蓋'
    )
    // 確認未被覆寫
    expect(codexIdentity(readCodexAuth())?.user_id).toBe('u_new')
  })

  it('switchCodexFile：auth.json 損毀時拒絕切換，錯誤向外丟，內容不被覆寫', () => {
    const s1 = saveCodexAuthAsSlot(mkAuth({ userId: 'u1', accountId: 'a1' }))

    const brokenContent = '{ this is broken json'
    fs.writeFileSync(paths.codexAuthFile(), brokenContent)

    expect(() => switchCodexFile(s1.id)).toThrow()
    expect(fs.readFileSync(paths.codexAuthFile(), 'utf-8')).toBe(brokenContent)
  })

  it('switchCodexFile：寫入後驗證失敗會還原原內容並丟出 err.codexSwitchVerify', () => {
    const origAuth = mkAuth({ userId: 'u_orig', accountId: 'a_orig' })
    saveCodexAuthAsSlot(origAuth, '原帳號')
    writeCodexAuth(origAuth)

    const targetSlot = saveCodexAuthAsSlot(
      mkAuth({ userId: 'u_target', accountId: 'a_target' }),
      '目標帳號'
    )

    // 情境 1：原檔案存在，切換寫入後驗證失敗，還原成原檔案內容
    let tampered = true
    const spy = vi.spyOn(codexauth, 'writeCodexAuth').mockImplementation((auth) => {
      if (tampered) {
        tampered = false
        storage.writeJsonAtomic(
          paths.codexAuthFile(),
          mkAuth({ userId: 'tampered', accountId: 'tampered' })
        )
      } else {
        storage.writeJsonAtomic(paths.codexAuthFile(), auth)
      }
    })

    try {
      expect(() => switchCodexFile(targetSlot.id)).toThrow(
        '切換後驗證失敗：auth.json 內容與帳號不一致'
      )
      expect(readCodexAuth()).toEqual(origAuth)
    } finally {
      spy.mockRestore()
    }

    // 情境 2：原本無 auth.json，切換寫入後驗證失敗，刪除檔案
    fs.rmSync(paths.codexAuthFile(), { force: true })
    const spy2 = vi.spyOn(codexauth, 'writeCodexAuth').mockImplementation(() => {
      storage.writeJsonAtomic(
        paths.codexAuthFile(),
        mkAuth({ userId: 'tampered2', accountId: 'tampered2' })
      )
    })

    try {
      expect(() => switchCodexFile(targetSlot.id)).toThrow(
        '切換後驗證失敗：auth.json 內容與帳號不一致'
      )
      expect(readCodexAuth()).toBeNull()
    } finally {
      spy2.mockRestore()
    }
  })

  it('renameCodex & deleteCodex', () => {
    const s1 = saveCodexAuthAsSlot(mkAuth({ userId: 'u1', accountId: 'a1' }), '舊名')
    expect(readCodexSlot(s1.id)?.name).toBe('舊名')

    renameCodex(s1.id, '新名稱')
    expect(readCodexSlot(s1.id)?.name).toBe('新名稱')

    expect(() => renameCodex(s1.id, '   ')).toThrow('名稱不可為空')
    expect(() => renameCodex('badid', '名稱')).toThrow('找不到指定的 Codex 帳號')

    // 建立 usage 快取檔
    const usageFile = path.join(paths.codexUsageDir(), `${s1.id}.json`)
    fs.mkdirSync(paths.codexUsageDir(), { recursive: true })
    fs.writeFileSync(usageFile, JSON.stringify({ ts: 12345 }))
    expect(fs.existsSync(usageFile)).toBe(true)

    // 刪除 slot
    deleteCodex(s1.id)
    expect(readCodexSlot(s1.id)).toBeNull()
    expect(fs.existsSync(usageFile)).toBe(false)
    expect(listCodexSlots()).toHaveLength(0)
  })

  it('listCodexSlots：忽略壞檔，並依 saved_at 與 id 排序', () => {
    fs.mkdirSync(paths.codexSlotsDir(), { recursive: true })
    fs.writeFileSync(path.join(paths.codexSlotsDir(), 'bad1.json'), '{ broken')
    fs.writeFileSync(
      path.join(paths.codexSlotsDir(), 'bad2.json'),
      JSON.stringify({ id: 'bad2', auth: {} })
    )

    const a1 = mkAuth({ userId: 'u1', accountId: 'a1' })
    const a2 = mkAuth({ userId: 'u2', accountId: 'a2' })

    const s1 = saveCodexAuthAsSlot(a1, '第一個')
    const s2 = saveCodexAuthAsSlot(a2, '第二個')

    // 手動微調 saved_at
    const slot1File = path.join(paths.codexSlotsDir(), `${s1.id}.json`)
    const slot2File = path.join(paths.codexSlotsDir(), `${s2.id}.json`)
    storage.writeJsonAtomic(slot1File, { ...s1, saved_at: 200 })
    storage.writeJsonAtomic(slot2File, { ...s2, saved_at: 100 })

    const list = listCodexSlots()
    expect(list).toHaveLength(2)
    expect(list[0].id).toBe(s2.id)
    expect(list[1].id).toBe(s1.id)
  })
})

describe('審查修正（core）', () => {
  useTempEnv()

  it('目前 auth.json 是 apikey：switchCodexFile 拒絕且不覆寫', () => {
    const auth = {
      auth_mode: 'chatgpt',
      tokens: {
        id_token: mkJwt(mkIdClaims('u1', 'a@x.com')),
        account_id: 'acc1',
        access_token: 'at',
        refresh_token: 'rt'
      }
    } as CodexAuth
    const slot = saveCodexAuthAsSlot(auth, 'A')
    const apikey = { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-SECRET' }
    fs.writeFileSync(paths.codexAuthFile(), JSON.stringify(apikey))
    expect(() => switchCodexFile(slot.id)).toThrow(/ChatGPT|API/)
    expect(JSON.parse(fs.readFileSync(paths.codexAuthFile(), 'utf-8'))).toEqual(apikey)
  })

  it('auth.json 損壞：readCodexAuth 的錯誤訊息不帶檔案內容', () => {
    fs.writeFileSync(paths.codexAuthFile(), '{"refresh_token":"SECRET-TOKEN-XYZ" oops')
    let msg = ''
    try {
      readCodexAuth()
    } catch (e) {
      msg = (e as Error).message
    }
    expect(msg).not.toBe('')
    expect(msg).not.toContain('SECRET')
  })

  it('codexHome 順序：SWITCHPILOT_CODEX_HOME → CODEX_HOME → ~/.codex', () => {
    const saved = { a: process.env.SWITCHPILOT_CODEX_HOME, b: process.env.CODEX_HOME }
    try {
      process.env.CODEX_HOME = 'C:\\other-codex'
      expect(paths.codexHome()).toBe(process.env.SWITCHPILOT_CODEX_HOME)
      delete process.env.SWITCHPILOT_CODEX_HOME
      expect(paths.codexHome()).toBe('C:\\other-codex')
      delete process.env.CODEX_HOME
      expect(paths.codexHome().endsWith('.codex')).toBe(true)
    } finally {
      if (saved.a === undefined) delete process.env.SWITCHPILOT_CODEX_HOME
      else process.env.SWITCHPILOT_CODEX_HOME = saved.a
      if (saved.b === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = saved.b
    }
  })
})
