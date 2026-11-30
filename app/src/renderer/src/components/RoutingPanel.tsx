import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { AgyAccountView, AppState, RoleId, RouteEntry, Routing } from '../../../shared/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/PageHeader'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CLAUDE_MODELS, MAX_ENTRIES, ROLE_IDS, ROLE_LABELS, entryLabel } from '@/lib/routing'
import { act } from '@/lib/use-app-state'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

interface Props {
  state: AppState
}

const clone = (r: Routing): Routing => JSON.parse(JSON.stringify(r)) as Routing

/** 勾選帳號；全部不勾代表所有帳號。 */
function AccountPicker({
  accounts,
  value,
  onChange,
  emptyKey = 'routing.scopeAllNoAccounts'
}: {
  accounts: Pick<AgyAccountView, 'id' | 'name' | 'email'>[]
  value: string[]
  onChange: (v: string[]) => void
  emptyKey?:
    | 'routing.scopeAllNoAccounts'
    | 'routing.scopeAllNoCodexAccounts'
    | 'routing.scopeAllNoCopilotAccounts'
}): React.JSX.Element {
  const t = useT()
  if (accounts.length === 0) {
    return <p className="text-xs text-muted-foreground">{t(emptyKey)}</p>
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="text-muted-foreground">
        {value.length === 0
          ? t('routing.scope', { count: t('common.all') })
          : t('routing.scopeCount', { count: value.length })}
      </span>
      {accounts.map((a) => (
        <label key={a.id} className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            className="size-3.5 accent-primary"
            checked={value.includes(a.id)}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, a.id] : value.filter((x) => x !== a.id))
            }
          />
          <span className="max-w-32 truncate" title={a.email}>
            {a.name}
          </span>
        </label>
      ))}
    </div>
  )
}

type NonClaudeProvider = 'agy' | 'codex' | 'copilot'

const SCOPE_EMPTY_KEY = {
  agy: 'routing.scopeAllNoAccounts',
  codex: 'routing.scopeAllNoCodexAccounts',
  copilot: 'routing.scopeAllNoCopilotAccounts'
} as const

/** 依供應商取可選帳號；Copilot 以 login 顯示在 email 位置。 */
function accountsOf(
  state: AppState,
  p: NonClaudeProvider
): Pick<AgyAccountView, 'id' | 'name' | 'email'>[] {
  if (p === 'codex') return state.codexAccounts
  if (p === 'copilot')
    return state.copilotAccounts.map((a) => ({ id: a.id, name: a.name, email: a.login }))
  return state.agyAccounts
}

function modelsOf(state: AppState, p: NonClaudeProvider): string[] {
  return p === 'codex' ? state.codexModels : p === 'copilot' ? state.copilotModels : state.agyModels
}

interface AddForm {
  provider: 'claude' | 'agy' | 'codex' | 'copilot'
  model: string
  accounts: string[]
}

export function RoutingPanel({ state }: Props): React.JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState<Routing>(() => clone(state.routing))
  const [adding, setAdding] = useState<RoleId | null>(null)
  const [form, setForm] = useState<AddForm>({ provider: 'claude', model: 'sonnet', accounts: [] })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirtyRef = useRef(false)

  // 進入頁面時以目前儲存的設定為準（元件隨頁面掛載）；未編輯時跟著外部更新
  useEffect(() => {
    if (!dirtyRef.current) setDraft(clone(state.routing))
  }, [state.routing])

  const dirty = JSON.stringify(draft) !== JSON.stringify(state.routing)
  dirtyRef.current = dirty

  const setList = (role: RoleId, list: RouteEntry[]): void => {
    setDraft((d) => ({ ...d, roles: { ...d.roles, [role]: list } }))
    setError(null)
  }
  const move = (role: RoleId, i: number, delta: number): void => {
    const list = [...draft.roles[role]]
    const j = i + delta
    if (j < 0 || j >= list.length) return
    ;[list[i], list[j]] = [list[j], list[i]]
    setList(role, list)
  }
  const startAdd = (role: RoleId): void => {
    setAdding(role)
    setForm({ provider: 'claude', model: 'sonnet', accounts: [] })
  }
  const confirmAdd = (role: RoleId): void => {
    const model = form.model.trim()
    if (!model) return
    const entry: RouteEntry =
      form.provider !== 'claude' && form.accounts.length > 0
        ? { provider: form.provider, model, accounts: form.accounts }
        : { provider: form.provider, model }
    setList(role, [...draft.roles[role], entry])
    setAdding(null)
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      const r = await window.api.setRouting(draft)
      if (r.ok) {
        await act(Promise.resolve(r), t('routing.saved'))
      } else {
        setError(r.error)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.unknownErrorLong'))
    }
    setSaving(false)
  }

  return (
    <div className="max-w-3xl">
      <PageHeader
        title={t('routing.title')}
        description={t('routing.description')}
      />

      <div className="mb-4 rounded-md border p-3">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5">
            <Label htmlFor="max-concurrent" className="text-sm font-medium">
              {t('routing.maxConcurrent')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t('routing.maxConcurrentDesc')}
            </p>
          </div>
          <Input
            id="max-concurrent"
            aria-label={t('routing.maxConcurrent')}
            type="number"
            min={1}
            max={8}
            className="w-24 text-right"
            value={draft.max_concurrent_per_account ?? 2}
            onChange={(e) => {
              const val = parseInt(e.target.value, 10)
              setDraft((d) => ({
                ...d,
                max_concurrent_per_account: Number.isNaN(val) ? undefined : val
              }))
              setError(null)
            }}
          />
        </div>
      </div>

      <ul className="space-y-3" aria-label={t('routing.listAria')}>
          {ROLE_IDS.map((role) => {
            const list = draft.roles[role]
            return (
              <li key={role} className="space-y-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{ROLE_LABELS[role]}</span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={list.length >= MAX_ENTRIES || adding === role}
                    onClick={() => startAdd(role)}
                  >
                    <Plus /> {t('common.add')}
                  </Button>
                </div>

                <ol className="space-y-2">
                  {list.map((e, i) => (
                    <li
                      key={`${e.provider}-${e.model}-${i}`}
                      className="space-y-1.5 rounded-md bg-muted/40 p-2"
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-4 text-center text-xs text-muted-foreground tabular-nums">
                          {i + 1}
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            'min-w-0 max-w-full truncate',
                            e.provider === 'agy' && 'border-sky-500/40 text-sky-300',
                            e.provider === 'codex' && 'border-emerald-500/40 text-emerald-300',
                            e.provider === 'copilot' && 'border-sky-500/40 text-sky-300'
                          )}
                        >
                          {entryLabel(e)}
                        </Badge>
                        <div className="ml-auto flex items-center gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('routing.moveUp')}
                            disabled={i === 0}
                            onClick={() => move(role, i, -1)}
                          >
                            <ArrowUp />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('routing.moveDown')}
                            disabled={i === list.length - 1}
                            onClick={() => move(role, i, 1)}
                          >
                            <ArrowDown />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('common.delete')}
                            disabled={list.length <= 1}
                            onClick={() =>
                              setList(
                                role,
                                list.filter((_, k) => k !== i)
                              )
                            }
                          >
                            <Trash2 />
                          </Button>
                        </div>
                      </div>
                      {e.provider !== 'claude' ? (
                        <div className="pl-6">
                          <AccountPicker
                            accounts={accountsOf(state, e.provider)}
                            emptyKey={SCOPE_EMPTY_KEY[e.provider]}
                            value={e.accounts ?? []}
                            onChange={(v) =>
                              setList(
                                role,
                                list.map((x, k) =>
                                   k === i
                                    ? v.length > 0
                                      ? { ...x, accounts: v }
                                      : { provider: x.provider, model: x.model }
                                    : x
                                )
                              )
                            }
                          />
                        </div>
                      ) : (
                        <p className="pl-6 text-xs text-muted-foreground">
                          {t('routing.claudeScopeNotice')}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>

                {adding === role && (
                  <div className="space-y-2 rounded-md border border-dashed p-2">
                    <div className="flex flex-wrap items-end gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">{t('routing.provider')}</Label>
                        <Select
                          value={form.provider}
                          onValueChange={(v) =>
                            setForm({
                              provider: v as AddForm['provider'],
                              model:
                                v === 'claude'
                                  ? 'sonnet'
                                  : (modelsOf(state, v as NonClaudeProvider)[0] ?? ''),
                              accounts: []
                            })
                          }
                        >
                          <SelectTrigger className="w-32" aria-label={t('routing.provider')}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="claude">Claude</SelectItem>
                            <SelectItem value="agy">agy</SelectItem>
                            <SelectItem value="codex">Codex</SelectItem>
                            <SelectItem value="copilot">Copilot</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <Label className="text-xs">{t('routing.model')}</Label>
                        {form.provider === 'claude' ? (
                          <Select value={form.model} onValueChange={(v) => setForm({ ...form, model: v })}>
                            <SelectTrigger className="w-full" aria-label={t('routing.model')}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {CLAUDE_MODELS.map((m) => (
                                <SelectItem key={m} value={m}>
                                  {m}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <>
                            <Input
                              aria-label={
                                form.provider === 'codex'
                                  ? t('routing.codexModel')
                                  : form.provider === 'copilot'
                                    ? t('routing.copilotModel')
                                    : t('routing.agyModel')
                              }
                              list={`${form.provider}-model-options`}
                              value={form.model}
                              placeholder={
                                form.provider === 'codex'
                                  ? t('routing.codexModelPlaceholder')
                                  : form.provider === 'copilot'
                                    ? t('routing.copilotModelPlaceholder')
                                    : t('routing.modelPlaceholder')
                              }
                              onChange={(e) => setForm({ ...form, model: e.target.value })}
                            />
                            <datalist id={`${form.provider}-model-options`}>
                              {modelsOf(state, form.provider).map((m) => (
                                <option key={m} value={m} />
                              ))}
                            </datalist>
                          </>
                        )}
                      </div>
                    </div>
                    {form.provider !== 'claude' && (
                      <AccountPicker
                        accounts={accountsOf(state, form.provider)}
                        emptyKey={SCOPE_EMPTY_KEY[form.provider]}
                        value={form.accounts}
                        onChange={(v) => setForm({ ...form, accounts: v })}
                      />
                    )}
                    <div className="flex justify-end gap-2">
                      <Button size="xs" variant="outline" onClick={() => setAdding(null)}>
                        {t('common.cancel')}
                      </Button>
                      <Button size="xs" disabled={!form.model.trim()} onClick={() => confirmAdd(role)}>
                        {t('routing.addEntry')}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>

        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={!dirty || saving}
            onClick={() => {
              setDraft(clone(state.routing))
              setAdding(null)
              setError(null)
            }}
          >
            {t('common.revert')}
          </Button>
          <Button disabled={!dirty || saving} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </div>
    </div>
  )
}
