import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as paths from '../src/core/paths'
import * as storage from '../src/core/storage'
import {
  type CopilotConfig,
  currentCopilotUser,
  parseCopilotConfig,
  readCopilotConfig,
  sameCopilotUser,
  setCopilotUser,
  writeCopilotConfig
} from '../src/core/copilotconfig'
import {
  type ExecFn,
  copilotTargets,
  decodeCredBlob,
  defaultCopilotCredOps,
  encodeCredBlob,
  isCopilotToken
} from '../src/core/copilotcred'
import {
  COPILOT_LOCK_STALE_MS,
  copilotAuthState,
  currentCopilotSlotId,
  deleteCopilot,
  listCopilotSlots,
  readCopilotSlot,
  renameCopilot,
  saveCopilotSlot,
  setCopilotNeedsLogin,
  setCopilotSlotPlan,
  switchCopilotConfig,
  writeCopilotSlotToken
} from '../src/core/copilotaccounts'
import {
  type CopilotUsage,
  readCopilotUsage,
  writeCopilotUsage
} from '../src/core/copilotusagecache'
import { useTempEnv } from './helpers'

const TEST_TOKEN_1 = 'gho_' + 'a'.repeat(36)
const TEST_TOKEN_2 = 'gho_' + 'b'.repeat(36)
const TEST_PAT = 'github_pat_' + '11ABCDEF_'.repeat(5)

describe('copilotconfig', () => {
  useTempEnv()

  it('parseCopilotConfig: preserves comments and leading blank lines in header', () => {
    const raw = `// This is a comment line
// Another comment line

{
  "lastLoggedInUser": {
    "host": "https://github.com",
    "login": "octocat"
  },
  "otherSettings": {
    "telemetry": false
  }
}
`
    const parsed = parseCopilotConfig(raw)
    expect(parsed.header).toBe('// This is a comment line\n// Another comment line\n\n')
    expect(parsed.data.lastLoggedInUser).toEqual({
      host: 'https://github.com',
      login: 'octocat'
    })
    expect(parsed.data.otherSettings).toEqual({ telemetry: false })
  })

  it('parseCopilotConfig: throws err.copilotConfigBroken on broken JSON or non-object', () => {
    expect(() => parseCopilotConfig('// comment\n{ broken')).toThrow(
      'Copilot 設定檔（~/.copilot/config.json）格式錯誤，未做任何修改'
    )
    expect(() => parseCopilotConfig('// comment\n[1, 2, 3]')).toThrow()
    expect(() => parseCopilotConfig('// comment\n"just a string"')).toThrow()
    expect(() => parseCopilotConfig('')).toThrow()
  })

  it('readCopilotConfig & writeCopilotConfig: read/write roundtrip preserves header and extra fields', () => {
    expect(readCopilotConfig()).toBeNull()

    const initialContent = `// Copilot CLI configuration
{
  "lastLoggedInUser": {
    "host": "https://github.com",
    "login": "testuser"
  },
  "customField": 42
}
`
    fs.writeFileSync(paths.copilotConfigFile(), initialContent)
    const read = readCopilotConfig()
    expect(read).not.toBeNull()
    expect(read!.header).toBe('// Copilot CLI configuration\n')
    expect(read!.data.customField).toBe(42)

    // Write back and verify
    writeCopilotConfig(read!)
    const content = fs.readFileSync(paths.copilotConfigFile(), 'utf-8')
    expect(content.startsWith('// Copilot CLI configuration\n')).toBe(true)
    expect(JSON.parse(content.slice('// Copilot CLI configuration\n'.length))).toEqual({
      lastLoggedInUser: { host: 'https://github.com', login: 'testuser' },
      customField: 42
    })
  })

  it('readCopilotConfig: throws on broken file and leaves content unchanged', () => {
    const broken = '// comment\n{ corrupted json'
    fs.writeFileSync(paths.copilotConfigFile(), broken)
    expect(() => readCopilotConfig()).toThrow()
    expect(fs.readFileSync(paths.copilotConfigFile(), 'utf-8')).toBe(broken)
  })

  describe('currentCopilotUser', () => {
    it('case 1: uses lastLoggedInUser when host and login are valid strings', () => {
      const data = {
        lastLoggedInUser: { host: 'https://github.com', login: 'alice' },
        loggedInUsers: [{ host: 'https://github.com', login: 'bob' }]
      }
      expect(currentCopilotUser(data)).toEqual({ host: 'https://github.com', login: 'alice' })
    })

    it('case 2: uses first valid item in loggedInUsers when lastLoggedInUser is missing or invalid', () => {
      const data = {
        lastLoggedInUser: null,
        loggedInUsers: [
          { host: '', login: '' },
          { host: 'https://github.com', login: 'bob', kind: 'githubDotCom' }
        ]
      }
      expect(currentCopilotUser(data)).toEqual({ host: 'https://github.com', login: 'bob' })
    })

    it('case 3: returns null when neither source provides a valid user', () => {
      expect(currentCopilotUser({})).toBeNull()
      expect(currentCopilotUser({ lastLoggedInUser: 'invalid', loggedInUsers: [] })).toBeNull()
    })
  })

  describe('setCopilotUser & sameCopilotUser', () => {
    it('sameCopilotUser: matches identical host and case-insensitive login', () => {
      expect(
        sameCopilotUser(
          { host: 'https://github.com', login: 'Alice' },
          { host: 'https://github.com', login: 'alice' }
        )
      ).toBe(true)
      expect(
        sameCopilotUser(
          { host: 'https://github.com', login: 'alice' },
          { host: 'https://github.enterprise.com', login: 'alice' }
        )
      ).toBe(false)
      expect(sameCopilotUser(null, { host: 'https://github.com', login: 'alice' })).toBe(false)
    })

    it('setCopilotUser: adds user to loggedInUsers without modifying original object', () => {
      const orig: Record<string, unknown> = {
        lastLoggedInUser: { host: 'https://github.com', login: 'bob' },
        loggedInUsers: [{ host: 'https://github.com', login: 'bob', kind: 'githubDotCom' }],
        preserveMe: 'yes'
      }
      const updated = setCopilotUser(orig, { host: 'https://github.com', login: 'alice' })
      expect(orig.lastLoggedInUser).toEqual({ host: 'https://github.com', login: 'bob' })
      expect((orig.loggedInUsers as unknown[]).length).toBe(1)

      expect(updated.lastLoggedInUser).toEqual({ host: 'https://github.com', login: 'alice' })
      expect(updated.loggedInUsers).toEqual([
        { host: 'https://github.com', login: 'bob', kind: 'githubDotCom' },
        { host: 'https://github.com', login: 'alice', kind: 'githubDotCom' }
      ])
      expect(updated.preserveMe).toBe('yes')
    })

    it('setCopilotUser: does not duplicate user in loggedInUsers (case-insensitive login)', () => {
      const orig = {
        lastLoggedInUser: { host: 'https://github.com', login: 'ALICE' },
        loggedInUsers: [{ host: 'https://github.com', login: 'alice', kind: 'githubDotCom' }]
      }
      const updated = setCopilotUser(orig, { host: 'https://github.com', login: 'Alice' })
      expect(updated.loggedInUsers).toHaveLength(1)
      expect(updated.lastLoggedInUser).toEqual({ host: 'https://github.com', login: 'Alice' })
    })
  })
})

describe('copilotcred', () => {
  it('isCopilotToken validates various GitHub token formats', () => {
    expect(isCopilotToken(TEST_TOKEN_1)).toBe(true)
    expect(isCopilotToken('ghu_' + '1'.repeat(36))).toBe(true)
    expect(isCopilotToken(TEST_PAT)).toBe(true)
    expect(isCopilotToken('')).toBe(false)
    expect(isCopilotToken('sk-12345')).toBe(false)
    expect(isCopilotToken('gho_invalid token')).toBe(false)
    expect(isCopilotToken(null)).toBe(false)
    expect(isCopilotToken(12345)).toBe(false)
  })

  it('decodeCredBlob: decodes UTF-16LE and UTF-8 blobs properly', () => {
    // UTF-16LE blob (typical Windows Credential Manager payload)
    const utf16Buf = Buffer.from('gho_token_12345\0', 'utf16le')
    expect(decodeCredBlob(utf16Buf)).toBe('gho_token_12345')

    // UTF-8 blob
    const utf8Buf = Buffer.from('gho_token_12345\0\n', 'utf-8')
    expect(decodeCredBlob(utf8Buf)).toBe('gho_token_12345')
  })

  it('copilotTargets returns primary and secondary targets', () => {
    const targets = copilotTargets('https://github.com', 'octocat')
    expect(targets).toEqual([
      {
        target: 'https://github.com:octocat.copilot-cli',
        user: 'https://github.com:octocat'
      },
      {
        target: 'https://github.com:octocat:github.copilot-cli',
        user: 'https://github.com:octocat:github'
      }
    ])
  })

  describe('defaultCopilotCredOps with mock exec', () => {
    it('read: returns token from primary target if valid (UTF-16LE)', async () => {
      const mockExec: ExecFn = async (_file, args) => {
        const target = args[args.indexOf('-Target') + 1]
        if (target === 'https://github.com:user1.copilot-cli') {
          const b64 = encodeCredBlob(TEST_TOKEN_1).toString('base64')
          return {
            code: 0,
            stdout: JSON.stringify({ user: 'https://github.com:user1', blob_b64: b64 })
          }
        }
        return { code: 3, stdout: '' }
      }

      const ops = defaultCopilotCredOps('fake.ps1', mockExec)
      const token = await ops.read('https://github.com', 'user1')
      expect(token).toBe(TEST_TOKEN_1)
    })

    it('read: returns token from primary target if valid (UTF-8)', async () => {
      const mockExec: ExecFn = async (_file, args) => {
        const target = args[args.indexOf('-Target') + 1]
        if (target === 'https://github.com:user1.copilot-cli') {
          const b64 = Buffer.from(TEST_TOKEN_1, 'utf-8').toString('base64')
          return {
            code: 0,
            stdout: JSON.stringify({ user: 'https://github.com:user1', blob_b64: b64 })
          }
        }
        return { code: 3, stdout: '' }
      }

      const ops = defaultCopilotCredOps('fake.ps1', mockExec)
      const token = await ops.read('https://github.com', 'user1')
      expect(token).toBe(TEST_TOKEN_1)
    })

    it('read: falls back to secondary target when primary does not exist (exit 3)', async () => {
      const mockExec: ExecFn = async (_file, args) => {
        const target = args[args.indexOf('-Target') + 1]
        if (target === 'https://github.com:user2.copilot-cli') {
          return { code: 3, stdout: '' }
        }
        if (target === 'https://github.com:user2:github.copilot-cli') {
          const b64 = encodeCredBlob(TEST_TOKEN_2).toString('base64')
          return {
            code: 0,
            stdout: JSON.stringify({ user: 'https://github.com:user2:github', blob_b64: b64 })
          }
        }
        return { code: 3, stdout: '' }
      }

      const ops = defaultCopilotCredOps('fake.ps1', mockExec)
      const token = await ops.read('https://github.com', 'user2')
      expect(token).toBe(TEST_TOKEN_2)
    })

    it('read: returns null when neither target exists', async () => {
      const mockExec: ExecFn = async () => ({ code: 3, stdout: '' })
      const ops = defaultCopilotCredOps('fake.ps1', mockExec)
      expect(await ops.read('https://github.com', 'missing')).toBeNull()
    })

    it('read: skips non-token payload and proceeds to next target', async () => {
      const mockExec: ExecFn = async (_file, args) => {
        const target = args[args.indexOf('-Target') + 1]
        if (target === 'https://github.com:user3.copilot-cli') {
          const b64 = encodeCredBlob('not_a_valid_token').toString('base64')
          return { code: 0, stdout: JSON.stringify({ blob_b64: b64 }) }
        }
        if (target === 'https://github.com:user3:github.copilot-cli') {
          const b64 = encodeCredBlob(TEST_TOKEN_1).toString('base64')
          return { code: 0, stdout: JSON.stringify({ blob_b64: b64 }) }
        }
        return { code: 3, stdout: '' }
      }

      const ops = defaultCopilotCredOps('fake.ps1', mockExec)
      expect(await ops.read('https://github.com', 'user3')).toBe(TEST_TOKEN_1)
    })

    it('read: throws error on failure code and never leaks token or stdout in error message', async () => {
      const mockExec: ExecFn = async () => ({
        code: 4,
        stdout: `SECRET_TOKEN_${TEST_TOKEN_1}`
      })
      const ops = defaultCopilotCredOps('fake.ps1', mockExec)
      let err: Error | null = null
      try {
        await ops.read('https://github.com', 'user_err')
      } catch (e) {
        err = e as Error
      }
      expect(err).not.toBeNull()
      expect(err!.message).toContain('讀取 Copilot 登入憑證失敗（exit 4）')
      expect(err!.message).not.toContain(TEST_TOKEN_1)
      expect(err!.message).not.toContain('SECRET_TOKEN')
    })

    it('ensure: writes only missing targets (exit 3) and preserves existing targets', async () => {
      const written: Array<{ target: string; user: string; blob: string }> = []
      const mockExec: ExecFn = async (_file, args, _opts, input) => {
        const action = args[args.indexOf('-Action') + 1]
        const target = args[args.indexOf('-Target') + 1]

        if (action === 'read') {
          // Primary target already exists, secondary target missing
          if (target === 'https://github.com:u1.copilot-cli') {
            return { code: 0, stdout: JSON.stringify({ blob_b64: 'abc' }) }
          }
          return { code: 3, stdout: '' }
        }

        if (action === 'write') {
          const body = JSON.parse(input?.trim() ?? '{}')
          written.push({ target, user: body.user, blob: body.blob_b64 })
          return { code: 0, stdout: '' }
        }

        return { code: 0, stdout: '' }
      }

      const ops = defaultCopilotCredOps('fake.ps1', mockExec)
      await ops.ensure('https://github.com', 'u1', TEST_TOKEN_1)

      expect(written).toHaveLength(1)
      expect(written[0].target).toBe('https://github.com:u1:github.copilot-cli')
      expect(written[0].user).toBe('https://github.com:u1:github')
      expect(decodeCredBlob(Buffer.from(written[0].blob, 'base64'))).toBe(TEST_TOKEN_1)
    })
  })
})

describe('copilotaccounts', () => {
  useTempEnv()

  it('saveCopilotSlot: creates new slot with default name as login', () => {
    const slot = saveCopilotSlot({
      host: 'https://github.com',
      login: 'octocat',
      token: TEST_TOKEN_1,
      plan: 'individual'
    })

    expect(slot.id).toMatch(/^[0-9a-f]{6}$/)
    expect(slot.name).toBe('octocat')
    expect(slot.host).toBe('https://github.com')
    expect(slot.login).toBe('octocat')
    expect(slot.token).toBe(TEST_TOKEN_1)
    expect(slot.plan).toBe('individual')
    expect(slot.saved_at).toBeGreaterThan(0)

    const read = readCopilotSlot(slot.id)
    expect(read).toEqual(slot)
    expect(listCopilotSlots()).toHaveLength(1)
  })

  it('saveCopilotSlot: updates existing slot by case-insensitive login and preserves name unless given', () => {
    const s1 = saveCopilotSlot(
      {
        host: 'https://github.com',
        login: 'octocat',
        token: TEST_TOKEN_1,
        plan: 'individual'
      },
      'My Copilot'
    )
    expect(s1.name).toBe('My Copilot')

    setCopilotNeedsLogin(s1.id, true)
    expect(readCopilotSlot(s1.id)?.needs_login).toBe(true)

    // Update with uppercase login 'OCTOCAT' and new token, no name -> preserves 'My Copilot' and clears needs_login
    const s2 = saveCopilotSlot({
      host: 'https://github.com',
      login: 'OCTOCAT',
      token: TEST_TOKEN_2,
      plan: 'business'
    })

    expect(s2.id).toBe(s1.id)
    expect(s2.name).toBe('My Copilot')
    expect(s2.token).toBe(TEST_TOKEN_2)
    expect(s2.plan).toBe('business')
    expect(s2.needs_login).toBeUndefined()
    expect(readCopilotSlot(s1.id)?.needs_login).toBeUndefined()
    expect(listCopilotSlots()).toHaveLength(1)

    // Update with explicit new name
    const s3 = saveCopilotSlot(
      {
        host: 'https://github.com',
        login: 'octocat',
        token: TEST_TOKEN_2
      },
      'Renamed Slot'
    )
    expect(s3.id).toBe(s1.id)
    expect(s3.name).toBe('Renamed Slot')
  })

  it('saveCopilotSlot: throws err.copilotNoToken on invalid token', () => {
    expect(() =>
      saveCopilotSlot({
        host: 'https://github.com',
        login: 'user',
        token: 'invalid_token'
      })
    ).toThrow('未取得有效的 GitHub Copilot token')
  })

  it('currentCopilotSlotId: identifies slot or returns null on missing/broken config', () => {
    expect(currentCopilotSlotId()).toBeNull()

    const slot = saveCopilotSlot({
      host: 'https://github.com',
      login: 'user1',
      token: TEST_TOKEN_1
    })

    // Write config pointing to user1
    writeCopilotConfig({
      header: '',
      data: { lastLoggedInUser: { host: 'https://github.com', login: 'USER1' } }
    })
    expect(currentCopilotSlotId()).toBe(slot.id)

    // Config with unknown user
    writeCopilotConfig({
      header: '',
      data: { lastLoggedInUser: { host: 'https://github.com', login: 'unknown' } }
    })
    expect(currentCopilotSlotId()).toBeNull()

    // Broken config file
    fs.writeFileSync(paths.copilotConfigFile(), '{ broken')
    expect(currentCopilotSlotId()).toBeNull()
  })

  it('copilotAuthState: covers all 5 states', () => {
    // 1. none: no config file
    expect(copilotAuthState({})).toBe('none')

    // 2. broken: corrupted config
    fs.writeFileSync(paths.copilotConfigFile(), '{ corrupted')
    expect(copilotAuthState({})).toBe('broken')

    // 3. env_override: config 有效時，環境變數覆蓋（壞檔仍優先回 broken）
    expect(copilotAuthState({ GH_TOKEN: 'gho_override' })).toBe('broken')
    writeCopilotConfig({ header: '', data: {} })
    expect(copilotAuthState({ COPILOT_GITHUB_TOKEN: 'gho_override' })).toBe('env_override')
    expect(copilotAuthState({ GH_TOKEN: 'gho_override' })).toBe('env_override')
    expect(copilotAuthState({ GITHUB_TOKEN: 'gho_override' })).toBe('env_override')

    // 4. unsaved: active user not saved to slots
    writeCopilotConfig({
      header: '',
      data: { lastLoggedInUser: { host: 'https://github.com', login: 'unsaved_user' } }
    })
    expect(copilotAuthState({})).toBe('unsaved')

    // 5. ok: active user present in slots
    saveCopilotSlot({
      host: 'https://github.com',
      login: 'unsaved_user',
      token: TEST_TOKEN_1
    })
    expect(copilotAuthState({})).toBe('ok')
  })

  it('switchCopilotConfig: switches config while preserving header comments', () => {
    const slot = saveCopilotSlot({
      host: 'https://github.com',
      login: 'newuser',
      token: TEST_TOKEN_1
    })

    const initialHeader = '// Copilot config header\n// second comment\n\n'
    writeCopilotConfig({
      header: initialHeader,
      data: {
        lastLoggedInUser: { host: 'https://github.com', login: 'olduser' },
        otherField: 'keep_me'
      }
    })

    switchCopilotConfig(slot.id)

    const updated = readCopilotConfig()!
    expect(updated.header).toBe(initialHeader)
    expect(updated.data.lastLoggedInUser).toEqual({
      host: 'https://github.com',
      login: 'newuser'
    })
    expect(updated.data.otherField).toBe('keep_me')
    expect(currentCopilotSlotId()).toBe(slot.id)
  })

  it('switchCopilotConfig: throws on missing slot or broken config without modifying file', () => {
    // Missing slot
    expect(() => switchCopilotConfig('123456')).toThrow('找不到指定的 Copilot 帳號')

    // Broken config file
    const slot = saveCopilotSlot({
      host: 'https://github.com',
      login: 'test',
      token: TEST_TOKEN_1
    })
    const broken = '// comment\n{ broken'
    fs.writeFileSync(paths.copilotConfigFile(), broken)
    expect(() => switchCopilotConfig(slot.id)).toThrow()
    expect(fs.readFileSync(paths.copilotConfigFile(), 'utf-8')).toBe(broken)
  })

  it('switchCopilotConfig: restores original config on verification failure', () => {
    const slot = saveCopilotSlot({
      host: 'https://github.com',
      login: 'target_user',
      token: TEST_TOKEN_1
    })

    const origCfg: CopilotConfig = {
      header: '// original\n',
      data: { lastLoggedInUser: { host: 'https://github.com', login: 'orig_user' } }
    }
    writeCopilotConfig(origCfg)

    // Spy on writeCopilotConfig to simulate tampering
    let first = true
    const spy = vi.spyOn(storage, 'writeFileAtomic').mockImplementation((file, data) => {
      if (first) {
        first = false
        // Write tampered data that does not match target slot
        fs.writeFileSync(file, '// tampered\n{"lastLoggedInUser":{"host":"https://github.com","login":"tampered"}}\n')
      } else {
        fs.writeFileSync(file, data)
      }
    })

    try {
      expect(() => switchCopilotConfig(slot.id)).toThrow('切換後驗證失敗：config.json 內容與帳號不一致')
      const restored = readCopilotConfig()
      expect(restored?.data.lastLoggedInUser).toEqual({
        host: 'https://github.com',
        login: 'orig_user'
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('writeCopilotSlotToken, setCopilotNeedsLogin, setCopilotSlotPlan', () => {
    const slot = saveCopilotSlot({
      host: 'https://github.com',
      login: 'u1',
      token: TEST_TOKEN_1
    })

    setCopilotNeedsLogin(slot.id, true)
    expect(readCopilotSlot(slot.id)?.needs_login).toBe(true)

    writeCopilotSlotToken(slot.id, TEST_TOKEN_2)
    const afterToken = readCopilotSlot(slot.id)!
    expect(afterToken.token).toBe(TEST_TOKEN_2)
    expect(afterToken.needs_login).toBeUndefined()

    setCopilotSlotPlan(slot.id, 'enterprise')
    expect(readCopilotSlot(slot.id)?.plan).toBe('enterprise')
  })

  it('renameCopilot & deleteCopilot', () => {
    const slot = saveCopilotSlot({
      host: 'https://github.com',
      login: 'del_user',
      token: TEST_TOKEN_1
    })

    renameCopilot(slot.id, 'Brand New Name')
    expect(readCopilotSlot(slot.id)?.name).toBe('Brand New Name')
    expect(() => renameCopilot(slot.id, '   ')).toThrow('名稱不可為空')

    // Create a usage cache file
    writeCopilotUsage(slot.id, {
      ts: 12345,
      plan: 'pro',
      sku: 'sku1',
      premium: null,
      resets_at: null,
      limit_reached: false,
      error: null
    })
    expect(readCopilotUsage(slot.id)).not.toBeNull()

    // Delete slot
    deleteCopilot(slot.id)
    expect(readCopilotSlot(slot.id)).toBeNull()
    expect(readCopilotUsage(slot.id)).toBeNull()
  })

  it('listCopilotSlots: skips corrupt files and sorts by saved_at then id', () => {
    fs.mkdirSync(paths.copilotSlotsDir(), { recursive: true })
    fs.writeFileSync(path.join(paths.copilotSlotsDir(), 'broken.json'), '{ broken')
    fs.writeFileSync(
      path.join(paths.copilotSlotsDir(), 'invalid.json'),
      JSON.stringify({ id: 'inv', host: 'bad' })
    )

    const s1 = saveCopilotSlot({ host: 'https://github.com', login: 'u1', token: TEST_TOKEN_1 })
    const s2 = saveCopilotSlot({ host: 'https://github.com', login: 'u2', token: TEST_TOKEN_2 })

    // Adjust saved_at manually
    storage.writeJsonAtomic(path.join(paths.copilotSlotsDir(), `${s1.id}.json`), {
      ...s1,
      saved_at: 200
    })
    storage.writeJsonAtomic(path.join(paths.copilotSlotsDir(), `${s2.id}.json`), {
      ...s2,
      saved_at: 100
    })

    const list = listCopilotSlots()
    expect(list).toHaveLength(2)
    expect(list[0].id).toBe(s2.id)
    expect(list[1].id).toBe(s1.id)
  })

  it('constants: COPILOT_LOCK_STALE_MS is 10 minutes', () => {
    expect(COPILOT_LOCK_STALE_MS).toBe(10 * 60 * 1000)
  })
})

describe('copilotusagecache', () => {
  useTempEnv()

  it('readCopilotUsage & writeCopilotUsage: roundtrip and field validation', () => {
    const validUsage: CopilotUsage = {
      ts: 1700000000,
      plan: 'business',
      sku: 'copilot_for_business',
      premium: {
        entitlement: 300,
        remaining: 150,
        used_percent: 50,
        unlimited: false,
        overage_permitted: true
      },
      resets_at: 1702500000,
      limit_reached: false,
      error: null,
      error_kind: null
    }

    const slotId = '123abc'
    writeCopilotUsage(slotId, validUsage)
    const read = readCopilotUsage(slotId)
    expect(read).toEqual(validUsage)
  })

  it('validates slot id and corrupted files', () => {
    expect(readCopilotUsage('invalid-id')).toBeNull()
    expect(() =>
      writeCopilotUsage('invalid-id', {
        ts: 1,
        plan: null,
        sku: null,
        premium: null,
        resets_at: null,
        limit_reached: false,
        error: null
      })
    ).toThrow('slot id 不合法')

    const slotId = 'abcdef'
    const file = path.join(paths.copilotUsageDir(), `${slotId}.json`)
    fs.mkdirSync(paths.copilotUsageDir(), { recursive: true })
    fs.writeFileSync(file, '{ broken json')
    expect(readCopilotUsage(slotId)).toBeNull()

    // Invalid schema
    fs.writeFileSync(file, JSON.stringify({ ts: 'not-a-number' }))
    expect(readCopilotUsage(slotId)).toBeNull()
  })
})
