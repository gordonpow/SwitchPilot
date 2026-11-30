// Codex account slot management: ~/.switchpilot/codex/slots/<id>.json <-> ~/.codex/auth.json.
// Pure Node module: no electron imports, no network requests.
//
// NOTE: This module does NOT acquire codex.lock (core/filelock, paths.codexLockFile).
// Callers must acquire codex.lock before calling slot modification or switching functions.
// Slot files contain sensitive tokens and inherit standard user file permissions.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { t } from '../shared/i18n'
import * as paths from './paths'

/** codex.lock 的過期時間：controller 與 switcher-run 共用（codexPollOnce 整段持鎖，可能很久）。 */
export const CODEX_LOCK_STALE_MS = 10 * 60 * 1000
/** codexPollOnce 單次最長處理時間，超過就停止處理剩下的 slot。 */
export const CODEX_POLL_MAX_MS = 5 * 60 * 1000
import * as storage from './storage'
import {
  type CodexAuth,
  codexIdentity,
  readCodexAuth,
  sameIdentity,
  writeCodexAuth
} from './codexauth'

export interface CodexSlot {
  id: string
  name: string
  email: string
  user_id: string
  account_id: string
  plan: string | null
  auth: CodexAuth
  saved_at: number
  needs_login?: boolean
}

const ID_RE = /^[0-9a-f]{6}$/
const slotFile = (id: string): string => path.join(paths.codexSlotsDir(), `${id}.json`)

function toSlot(raw: unknown): CodexSlot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return null
  const ident = codexIdentity(r.auth)
  if (!ident) return null

  const slot: CodexSlot = {
    id: r.id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : ident.email,
    email: ident.email,
    user_id: ident.user_id,
    account_id: ident.account_id,
    plan: ident.plan,
    auth: r.auth as CodexAuth,
    saved_at: typeof r.saved_at === 'number' ? r.saved_at : 0
  }
  if (r.needs_login === true) {
    slot.needs_login = true
  }
  return slot
}

/** List all Codex slots, sorted by saved_at ascending, then id. Skips corrupted files. */
export function listCodexSlots(): CodexSlot[] {
  let names: string[]
  try {
    names = fs.readdirSync(paths.codexSlotsDir())
  } catch {
    return []
  }
  const out: CodexSlot[] = []
  for (const n of names) {
    if (!n.endsWith('.json')) continue
    const s = toSlot(storage.readJson(path.join(paths.codexSlotsDir(), n)))
    if (s) out.push(s)
  }
  return out.sort((a, b) => a.saved_at - b.saved_at || a.id.localeCompare(b.id))
}

/** Read a single slot by 6-char hex id. Returns null if invalid or missing. */
export function readCodexSlot(id: string): CodexSlot | null {
  if (!ID_RE.test(id)) return null
  return toSlot(storage.readJson(slotFile(id)))
}

/** Find a slot matching the given identity (user_id and account_id). */
export function findCodexSlot(
  identity: { user_id: string; account_id: string } | null | undefined
): CodexSlot | null {
  if (!identity) return null
  return listCodexSlots().find((s) => sameIdentity(s, identity)) ?? null
}

/**
 * Return the slot id matching current auth.json login.
 * Returns null if auth.json is missing, corrupted, or has no matching slot.
 */
export function currentCodexSlotId(): string | null {
  try {
    const auth = readCodexAuth()
    if (!auth) return null
    const ident = codexIdentity(auth)
    if (!ident) return null
    return findCodexSlot(ident)?.id ?? null
  } catch {
    return null
  }
}

/**
 * Check whether auth.json contains a valid identity that has not been saved to any slot.
 * Returns false if auth.json is missing or corrupted.
 */
export function isUnsavedCodexLogin(): boolean {
  try {
    const auth = readCodexAuth()
    if (!auth) return false
    const ident = codexIdentity(auth)
    if (!ident) return false
    return findCodexSlot(ident) === null
  } catch {
    return false
  }
}

/**
 * Save the given CodexAuth as a slot.
 * If an existing slot matches the identity, updates it and retains its name (unless name is provided).
 * Clears needs_login.
 */
export function saveCodexAuthAsSlot(auth: CodexAuth, name?: string): CodexSlot {
  const ident = codexIdentity(auth)
  if (!ident) throw new Error(t('err.codexNoLogin'))

  const existing = findCodexSlot(ident)
  const id = existing?.id ?? randomBytes(3).toString('hex')
  const trimmedName = name?.trim()
  const slotName = trimmedName ? trimmedName : existing ? existing.name : ident.email

  const slot: CodexSlot = {
    id,
    name: slotName,
    email: ident.email,
    user_id: ident.user_id,
    account_id: ident.account_id,
    plan: ident.plan,
    auth,
    saved_at: Math.floor(Date.now() / 1000)
  }

  storage.writeJsonAtomic(slotFile(id), slot)
  return slot
}

/**
 * Save current auth.json as a slot.
 * Throws err.codexNoLogin if auth.json does not exist or has no valid identity.
 */
export function saveCurrentCodex(name?: string): CodexSlot {
  const auth = readCodexAuth()
  if (!auth) throw new Error(t('err.codexNoLogin'))
  return saveCodexAuthAsSlot(auth, name)
}

/**
 * Synchronize current auth.json back to its corresponding slot if tokens or last_refresh changed.
 * Clears needs_login upon successful sync.
 * Returns true if the slot was updated, false otherwise.
 */
export function syncCurrentCodexBack(): boolean {
  let auth: CodexAuth | null
  try {
    auth = readCodexAuth()
  } catch {
    return false
  }
  if (!auth) return false
  const ident = codexIdentity(auth)
  if (!ident) return false
  const slot = findCodexSlot(ident)
  if (!slot) return false

  const tokensChanged = JSON.stringify(slot.auth.tokens) !== JSON.stringify(auth.tokens)
  const refreshChanged = slot.auth.last_refresh !== auth.last_refresh
  if (!tokensChanged && !refreshChanged) return false

  const updated: CodexSlot = {
    ...slot,
    auth,
    email: ident.email,
    plan: ident.plan,
    saved_at: Math.floor(Date.now() / 1000)
  }
  delete updated.needs_login
  storage.writeJsonAtomic(slotFile(slot.id), updated)
  return true
}

/**
 * Replace only id_token, access_token, refresh_token in slot.auth.tokens and last_refresh.
 * Clears needs_login and preserves all other fields.
 */
export function writeCodexSlotTokens(
  id: string,
  tokens: { id_token?: string; access_token?: string; refresh_token?: string },
  lastRefresh: string
): void {
  const slot = readCodexSlot(id)
  if (!slot) throw new Error(t('err.codexSlotMissing'))

  const newTokens = {
    ...(slot.auth.tokens ?? {}),
    ...(tokens.id_token !== undefined ? { id_token: tokens.id_token } : {}),
    ...(tokens.access_token !== undefined ? { access_token: tokens.access_token } : {}),
    ...(tokens.refresh_token !== undefined ? { refresh_token: tokens.refresh_token } : {})
  }

  const newAuth: CodexAuth = {
    ...slot.auth,
    tokens: newTokens,
    last_refresh: lastRefresh
  }

  const ident = codexIdentity(newAuth)
  const updated: CodexSlot = {
    ...slot,
    auth: newAuth,
    ...(ident
      ? {
          email: ident.email,
          user_id: ident.user_id,
          account_id: ident.account_id,
          plan: ident.plan
        }
      : {})
  }
  delete updated.needs_login
  storage.writeJsonAtomic(slotFile(id), updated)
}

/** Set or clear the needs_login flag on a slot. */
export function setCodexNeedsLogin(id: string, v: boolean): void {
  const slot = readCodexSlot(id)
  if (!slot) throw new Error(t('err.codexSlotMissing'))
  const updated: CodexSlot = { ...slot }
  if (v) {
    updated.needs_login = true
  } else {
    delete updated.needs_login
  }
  storage.writeJsonAtomic(slotFile(id), updated)
}

/**
 * Switch Codex auth.json to target slot credentials.
 * Follows 6-step atomic switch protocol:
 * 1. Read target slot.
 * 2. Read existing auth.json (throws if corrupted, never overwriting).
 * 3. Reject if current login is unsaved.
 * 4. Sync current auth back.
 * 5. Write target auth to auth.json.
 * 6. Verify written identity; on mismatch, restore original auth.json and throw.
 */
export function switchCodexFile(id: string): void {
  const slot = readCodexSlot(id)
  if (!slot) throw new Error(t('err.codexSlotMissing'))

  const origAuth = readCodexAuth()

  // 有 auth.json 但不是可管理的 ChatGPT 登入（例如 apikey）：拒絕，避免覆寫
  if (origAuth !== null && codexIdentity(origAuth) === null) {
    throw new Error(t('err.codexAuthNotChatgpt'))
  }

  if (isUnsavedCodexLogin()) {
    throw new Error(t('err.codexUnsavedLogin'))
  }

  syncCurrentCodexBack()

  const freshTarget = readCodexSlot(id) ?? slot
  writeCodexAuth(freshTarget.auth)

  let writtenAuth: CodexAuth | null = null
  try {
    writtenAuth = readCodexAuth()
  } catch {
    // reading written file failed
  }

  const targetIdent = codexIdentity(freshTarget.auth)
  const writtenIdent = writtenAuth ? codexIdentity(writtenAuth) : null

  if (!sameIdentity(targetIdent, writtenIdent)) {
    if (origAuth === null) {
      fs.rmSync(paths.codexAuthFile(), { force: true })
    } else {
      writeCodexAuth(origAuth)
    }
    throw new Error(t('err.codexSwitchVerify'))
  }
}

/** Rename a Codex slot. */
export function renameCodex(id: string, name: string): void {
  const slot = readCodexSlot(id)
  if (!slot) throw new Error(t('err.codexSlotMissing'))
  const n = name.trim()
  if (!n) throw new Error(t('err.nameEmpty'))
  storage.writeJsonAtomic(slotFile(id), { ...slot, name: n })
}

/** Delete a Codex slot file and its usage cache without modifying auth.json. */
export function deleteCodex(id: string): void {
  if (!ID_RE.test(id)) throw new Error(t('err.codexSlotMissing'))
  fs.rmSync(slotFile(id), { force: true })
  fs.rmSync(path.join(paths.codexUsageDir(), `${id}.json`), { force: true })
}
