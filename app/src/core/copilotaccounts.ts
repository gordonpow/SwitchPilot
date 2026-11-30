// Copilot account slot management: ~/.switchpilot/copilot/slots/<id>.json <-> ~/.copilot/config.json.
// Pure Node module: no electron imports, no network requests.
//
// NOTE: This module does NOT acquire copilot.lock (core/filelock, paths.copilotLockFile).
// Callers must acquire copilot.lock before calling slot modification or switching functions.
// Slot files contain sensitive tokens and inherit standard user file permissions.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { t } from '../shared/i18n'
import {
  type CopilotConfig,
  currentCopilotUser,
  isCopilotToken,
  readCopilotConfig,
  sameCopilotUser,
  setCopilotUser,
  writeCopilotConfig
} from './copilotconfig'
import * as paths from './paths'
import * as storage from './storage'

/** Stale threshold for copilot.lock (10 minutes, same as CODEX_LOCK_STALE_MS). */
export const COPILOT_LOCK_STALE_MS = 10 * 60 * 1000

export interface CopilotSlot {
  id: string
  name: string
  host: string
  login: string
  token: string
  plan: string | null
  saved_at: number
  needs_login?: boolean
}

const ID_RE = /^[0-9a-f]{6}$/
const slotFile = (id: string): string => path.join(paths.copilotSlotsDir(), `${id}.json`)

function toSlot(raw: unknown): CopilotSlot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return null
  if (r.host !== 'https://github.com') return null
  if (typeof r.login !== 'string' || !r.login.trim()) return null
  if (!isCopilotToken(r.token)) return null

  const trimmedLogin = r.login.trim()
  const slot: CopilotSlot = {
    id: r.id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : trimmedLogin,
    host: r.host,
    login: trimmedLogin,
    token: r.token as string,
    plan: typeof r.plan === 'string' ? r.plan : null,
    saved_at: typeof r.saved_at === 'number' ? r.saved_at : 0
  }
  if (r.needs_login === true) {
    slot.needs_login = true
  }
  return slot
}

/** List all Copilot slots, sorted by saved_at ascending, then id. Skips corrupted files. */
export function listCopilotSlots(): CopilotSlot[] {
  let names: string[]
  try {
    names = fs.readdirSync(paths.copilotSlotsDir())
  } catch {
    return []
  }
  const out: CopilotSlot[] = []
  for (const n of names) {
    if (!n.endsWith('.json')) continue
    const s = toSlot(storage.readJson(path.join(paths.copilotSlotsDir(), n)))
    if (s) out.push(s)
  }
  return out.sort((a, b) => a.saved_at - b.saved_at || a.id.localeCompare(b.id))
}

/** Read a single slot by 6-char hex id. Returns null if invalid or missing. */
export function readCopilotSlot(id: string): CopilotSlot | null {
  if (!ID_RE.test(id)) return null
  return toSlot(storage.readJson(slotFile(id)))
}

/** Find a slot matching the given user identity (host and login, case-insensitive). */
export function findCopilotSlot(
  user: { host: string; login: string } | null | undefined
): CopilotSlot | null {
  if (!user) return null
  return listCopilotSlots().find((s) => sameCopilotUser(s, user)) ?? null
}

/**
 * Return the slot id matching current config.json login.
 * Returns null if config.json is missing, corrupted, or has no matching slot.
 */
export function currentCopilotSlotId(): string | null {
  try {
    const cfg = readCopilotConfig()
    if (!cfg) return null
    const user = currentCopilotUser(cfg.data)
    if (!user) return null
    return findCopilotSlot(user)?.id ?? null
  } catch {
    return null
  }
}

export type CopilotAuthState = 'none' | 'broken' | 'env_override' | 'unsaved' | 'ok'

/**
 * Determine the authentication state of Copilot CLI.
 * Checks for corrupted config -> broken, env override -> env_override,
 * no active user -> none, active user not saved -> unsaved, else ok.
 */
export function copilotAuthState(env: NodeJS.ProcessEnv = process.env): CopilotAuthState {
  let cfg: CopilotConfig | null
  try {
    cfg = readCopilotConfig()
  } catch {
    return 'broken'
  }

  const hasEnv =
    (typeof env.COPILOT_GITHUB_TOKEN === 'string' && env.COPILOT_GITHUB_TOKEN.trim() !== '') ||
    (typeof env.GH_TOKEN === 'string' && env.GH_TOKEN.trim() !== '') ||
    (typeof env.GITHUB_TOKEN === 'string' && env.GITHUB_TOKEN.trim() !== '')
  if (hasEnv) {
    return 'env_override'
  }

  if (!cfg) return 'none'
  const user = currentCopilotUser(cfg.data)
  if (!user) return 'none'

  const slot = findCopilotSlot(user)
  if (!slot) return 'unsaved'

  return 'ok'
}

/**
 * Save the given credentials as a Copilot slot.
 * If an existing slot matches host and login, updates it and retains its name (unless name is provided).
 * Clears needs_login flag.
 */
export function saveCopilotSlot(
  data: { host: string; login: string; token: string; plan?: string | null },
  name?: string
): CopilotSlot {
  if (!isCopilotToken(data.token)) {
    throw new Error(t('err.copilotNoToken'))
  }
  const trimmedLogin = data.login.trim()
  if (!trimmedLogin) {
    throw new Error(t('err.copilotNoToken'))
  }

  const existing = findCopilotSlot({ host: data.host, login: trimmedLogin })
  const id = existing?.id ?? randomBytes(3).toString('hex')
  const trimmedName = name?.trim()
  const slotName = trimmedName ? trimmedName : existing ? existing.name : trimmedLogin
  const plan = data.plan !== undefined ? data.plan : existing ? existing.plan : null

  const slot: CopilotSlot = {
    id,
    name: slotName,
    host: data.host,
    login: trimmedLogin,
    token: data.token,
    plan,
    saved_at: Math.floor(Date.now() / 1000)
  }

  storage.writeJsonAtomic(slotFile(id), slot)
  return slot
}

/** Replace only the token in a slot and clear needs_login. */
export function writeCopilotSlotToken(id: string, token: string): void {
  if (!isCopilotToken(token)) {
    throw new Error(t('err.copilotNoToken'))
  }
  const slot = readCopilotSlot(id)
  if (!slot) {
    throw new Error(t('err.copilotSlotMissing'))
  }
  const updated: CopilotSlot = { ...slot, token }
  delete updated.needs_login
  storage.writeJsonAtomic(slotFile(id), updated)
}

/** Set or clear the needs_login flag on a slot. */
export function setCopilotNeedsLogin(id: string, v: boolean): void {
  const slot = readCopilotSlot(id)
  if (!slot) {
    throw new Error(t('err.copilotSlotMissing'))
  }
  const updated: CopilotSlot = { ...slot }
  if (v) {
    updated.needs_login = true
  } else {
    delete updated.needs_login
  }
  storage.writeJsonAtomic(slotFile(id), updated)
}

/** Update the plan on a slot. */
export function setCopilotSlotPlan(id: string, plan: string | null): void {
  const slot = readCopilotSlot(id)
  if (!slot) {
    throw new Error(t('err.copilotSlotMissing'))
  }
  const updated: CopilotSlot = { ...slot, plan }
  storage.writeJsonAtomic(slotFile(id), updated)
}

/** Rename a Copilot slot. */
export function renameCopilot(id: string, name: string): void {
  const slot = readCopilotSlot(id)
  if (!slot) {
    throw new Error(t('err.copilotSlotMissing'))
  }
  const n = name.trim()
  if (!n) {
    throw new Error(t('err.nameEmpty'))
  }
  storage.writeJsonAtomic(slotFile(id), { ...slot, name: n })
}

/** Delete a Copilot slot file and its usage cache without modifying config.json. */
export function deleteCopilot(id: string): void {
  if (!ID_RE.test(id)) {
    throw new Error(t('err.copilotSlotMissing'))
  }
  fs.rmSync(slotFile(id), { force: true })
  fs.rmSync(path.join(paths.copilotUsageDir(), `${id}.json`), { force: true })
}

/**
 * Switch Copilot config.json to target slot user.
 * 1. Read target slot (throws if missing).
 * 2. Read existing config.json (throws if broken, fallback to empty if missing).
 * 3. Write target user into config.json.
 * 4. Verify written user; on mismatch, restore original config.json and throw.
 */
export function switchCopilotConfig(id: string): void {
  const slot = readCopilotSlot(id)
  if (!slot) {
    throw new Error(t('err.copilotSlotMissing'))
  }

  const origCfg = readCopilotConfig()
  const header = origCfg?.header ?? ''
  const data = origCfg?.data ?? {}

  const updatedData = setCopilotUser(data, slot)
  writeCopilotConfig({ header, data: updatedData })

  let writtenCfg: CopilotConfig | null = null
  try {
    writtenCfg = readCopilotConfig()
  } catch {
    // Reading written config failed
  }

  const writtenUser = writtenCfg ? currentCopilotUser(writtenCfg.data) : null
  if (!sameCopilotUser(writtenUser, slot)) {
    if (origCfg === null) {
      fs.rmSync(paths.copilotConfigFile(), { force: true })
    } else {
      writeCopilotConfig(origCfg)
    }
    throw new Error(t('err.copilotSwitchVerify'))
  }
}
