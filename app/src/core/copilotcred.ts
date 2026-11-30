// Access Windows Credential Manager for GitHub Copilot CLI tokens via agycred.ps1.
// Pure Node module: no electron imports, no network requests.
// Error messages must never contain credentials, blobs, or stdout.
import * as path from 'node:path'
import { t } from '../shared/i18n'
import { type ExecFn, defaultExec } from './agycred'
export type { ExecFn } from './agycred'
import * as paths from './paths'
import { isCopilotToken } from './copilotconfig'
export { isCopilotToken } from './copilotconfig'

export interface CopilotTarget {
  target: string
  user: string
}

export interface CopilotCredOps {
  read(host: string, login: string): Promise<string | null>
  ensure(host: string, login: string, token: string): Promise<void>
}

/** Generate primary and secondary credential manager targets for Copilot CLI. */
export function copilotTargets(host: string, login: string): CopilotTarget[] {
  return [
    { target: `${host}:${login}.copilot-cli`, user: `${host}:${login}` },
    { target: `${host}:${login}:github.copilot-cli`, user: `${host}:${login}:github` }
  ]
}

/** Decode credential blob: UTF-16LE if second byte is 0, otherwise UTF-8; trim nulls & whitespace. */
export function decodeCredBlob(buf: Buffer): string {
  const encoding = buf.length > 1 && buf[1] === 0 ? 'utf16le' : 'utf-8'
  return buf.toString(encoding).replace(/\u0000/g, '').trim()
}

/** Encode credential token into UTF-16LE buffer. */
export function encodeCredBlob(token: string): Buffer {
  return Buffer.from(token, 'utf16le')
}

/** Validate whether a string is a valid GitHub Copilot / PAT token format. */

const TIMEOUT_MS = 15000

export function defaultCopilotCredOps(
  ps1Path?: string,
  exec: ExecFn = defaultExec
): CopilotCredOps {
  const run = (action: string, target: string, input?: string): ReturnType<ExecFn> =>
    exec(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        ps1Path ?? path.join(paths.binDir(), 'agycred.ps1'),
        '-Action',
        action,
        '-Target',
        target
      ],
      { windowsHide: true, timeout: TIMEOUT_MS },
      input
    )

  return {
    async read(host: string, login: string): Promise<string | null> {
      const targets = copilotTargets(host, login)
      for (const { target } of targets) {
        const r = await run('read', target)
        if (r.code === 3) {
          continue
        }
        if (r.code !== 0) {
          throw new Error(t('err.copilotCredRead', { code: r.code ?? t('common.timeout') }))
        }
        try {
          const j = JSON.parse(r.stdout.trim()) as { user?: unknown; blob_b64?: unknown }
          if (typeof j.blob_b64 === 'string') {
            const decoded = decodeCredBlob(Buffer.from(j.blob_b64, 'base64'))
            if (isCopilotToken(decoded)) {
              return decoded
            }
          }
        } catch {
          // Skip invalid JSON or corrupted payload and try the next target
        }
      }
      return null
    },

    async ensure(host: string, login: string, token: string): Promise<void> {
      const targets = copilotTargets(host, login)
      for (const { target, user } of targets) {
        const r = await run('read', target)
        if (r.code === 0) {
          // Already exists, do not overwrite
          continue
        }
        if (r.code === 3) {
          // Target does not exist, write it
          const line = JSON.stringify({
            user,
            blob_b64: encodeCredBlob(token).toString('base64')
          })
          const w = await run('write', target, line + '\n')
          if (w.code !== 0) {
            throw new Error(t('err.copilotCredWrite', { code: w.code ?? t('common.timeout') }))
          }
          continue
        }
        throw new Error(t('err.copilotCredRead', { code: r.code ?? t('common.timeout') }))
      }
    }
  }
}
