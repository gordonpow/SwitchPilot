import {
  AlertTriangle,
  ArrowRightLeft,
  CircleCheck,
  Loader2,
  MoreVertical,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  X
} from 'lucide-react'
import type { AppState, CodexAccountView, UsageWindow } from '../../../shared/types'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime, formatRelative } from '@/lib/format'
import { act } from '@/lib/use-app-state'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { NameDialog } from './NameDialog'
import { UsageBar } from './UsageBar'

export type CodexDialog = null | 'save' | 'add' | { kind: 'rename' | 'delete'; id: string }

interface CardProps {
  account: CodexAccountView
  threshold: number
  thresholdWeekly: number
  now: number
  busy: boolean
  onRename: () => void
  onDelete: () => void
  onSwitch: () => void
}

function CodexCard({
  account: a,
  threshold,
  thresholdWeekly,
  busy,
  onRename,
  onDelete,
  onSwitch
}: CardProps): React.JSX.Element {
  const t = useT()
  const u = a.usage
  const fiveHourWindow: UsageWindow = u?.fiveHour
    ? { used_percentage: u.fiveHour.usedPercent, resets_at: u.fiveHour.resetsAt ?? 0 }
    : null
  const weeklyWindow: UsageWindow = u?.weekly
    ? { used_percentage: u.weekly.usedPercent, resets_at: u.weekly.resetsAt ?? 0 }
    : null

  return (
    <Card className={cn('gap-4 py-4', a.active && 'ring-1 ring-primary/60')}>
      <CardContent className="space-y-4 px-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-semibold">{a.name}</span>
              {a.active && <Badge>{t('accounts.active')}</Badge>}
              <Badge variant="secondary" className="text-[10px]">
                OpenAI
              </Badge>
              {a.plan && (
                <Badge variant="outline" className="uppercase">
                  {a.plan}
                </Badge>
              )}
            </div>
            <p className="truncate text-xs text-muted-foreground">{a.email || t('accounts.unknownEmail')}</p>
          </div>
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label={t('accounts.moreActionsAria', { name: a.name })}>
                    <MoreVertical />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{t('accounts.moreActions')}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={a.active || busy} onSelect={onSwitch}>
                <ArrowRightLeft /> {t('accounts.switchTo')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onRename}>
                <Pencil /> {t('common.rename')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={a.active} onSelect={onDelete}>
                <Trash2 /> {a.active ? t('accounts.deleteActiveDisabled') : t('codex.deleteMenuItem')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {a.needs_login && (
          <div
            role="alert"
            className="flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300"
          >
            <AlertTriangle className="size-3.5 shrink-0" />
            <span>{t('codex.needsLogin')}</span>
          </div>
        )}
        {!a.needs_login && a.error_kind === 'active_expired' && (
          <p className="flex items-start gap-1.5 text-xs text-pretty text-amber-300" role="status">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span>{t('codex.activeExpired')}</span>
          </p>
        )}
        {!a.needs_login && a.error_kind !== 'active_expired' && a.error && (
          <p className="text-xs text-pretty text-amber-300" role="status">
            {a.error}
          </p>
        )}

        {u ? (
          <div className={cn('space-y-3 transition-opacity', a.stale && 'opacity-60')}>
            <UsageBar label={t('usage.fiveHour')} window={fiveHourWindow} threshold={threshold} />
            <UsageBar label={t('usage.sevenDay')} window={weeklyWindow} threshold={thresholdWeekly} />
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('codex.noUsage')}</p>
        )}

        {u &&
          (a.stale ? (
            <p className="flex items-start gap-1.5 text-xs text-pretty text-amber-300" role="status">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="tabular-nums">
                {t('codex.staleDesc', { time: formatDateTime(u.ts) })}
              </span>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground tabular-nums">
              {t('codex.lastUpdated', { time: formatDateTime(u.ts) })}
            </p>
          ))}

        <Button
          className="w-full"
          size="sm"
          variant={a.active ? 'secondary' : 'default'}
          disabled={a.active || busy}
          onClick={onSwitch}
        >
          <ArrowRightLeft /> {a.active ? t('accounts.currentlyActive') : t('accounts.switchTo')}
        </Button>
      </CardContent>
    </Card>
  )
}

function CodexLoginStatus({ login }: { login: AppState['codexLogin'] }): React.JSX.Element | null {
  const t = useT()
  if (login.state === 'idle') return null
  const base = 'flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm'
  if (login.state === 'waiting') {
    return (
      <div role="status" className={cn(base, 'border-sky-500/40 bg-sky-500/10 text-sky-200')}>
        <Loader2 className="size-4 shrink-0 animate-spin" />
        <span className="min-w-0 flex-1 text-pretty">{t('codex.waitingLogin')}</span>
        <Button size="xs" variant="outline" onClick={() => void act(window.api.codexCancelLogin())}>
          <X /> {t('common.cancel')}
        </Button>
      </div>
    )
  }
  if (login.state === 'failed') {
    return (
      <div role="alert" className={cn(base, 'border-red-500/40 bg-red-500/10 text-red-300')}>
        <AlertTriangle className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 text-pretty">
          {login.message ?? t('codex.loginFailedDefault')}
        </span>
        <Button size="xs" variant="outline" onClick={() => void act(window.api.codexCancelLogin())}>
          {t('common.close')}
        </Button>
      </div>
    )
  }
  if (login.state === 'done') {
    return (
      <div role="status" className={cn(base, 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200')}>
        <CircleCheck className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 text-pretty">
          {login.message ?? t('codex.accountSaved')}
        </span>
        <Button size="xs" variant="outline" onClick={() => void act(window.api.codexCancelLogin())}>
          {t('common.close')}
        </Button>
      </div>
    )
  }
  return null
}

interface Props {
  state: AppState
  now: number
  dialog: CodexDialog
  onDialogChange: (d: CodexDialog) => void
}

export function CodexSection({ state, now, dialog, onDialogChange }: Props): React.JSX.Element {
  const t = useT()
  const { codexAccounts, codexLogin, codexAuthState, codexInstalled, codexQuerying } = state
  const savingCurrent = dialog === 'save'
  const confirmAdd = dialog === 'add'
  const renamingAccount =
    dialog && typeof dialog === 'object' && dialog.kind === 'rename'
      ? (codexAccounts.find((a) => a.id === dialog.id) ?? null)
      : null
  const deletingAccount =
    dialog && typeof dialog === 'object' && dialog.kind === 'delete'
      ? (codexAccounts.find((a) => a.id === dialog.id) ?? null)
      : null

  const flowing = codexLogin.state === 'waiting'
  const lastQuery = codexAccounts.reduce<number | null>(
    (m, a) => (a.usage && (m === null || a.usage.ts > m) ? a.usage.ts : m),
    null
  )

  return (
    <section aria-label="OpenAI" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-sm font-semibold">{t('accounts.openaiGroup')}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t('common.countItems', { count: codexAccounts.length })}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {codexQuerying
            ? t('codex.queryingUsage')
            : lastQuery
              ? t('codex.usageUpdated', { time: formatRelative(lastQuery, now) })
              : ''}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('codex.refreshUsage')}
                disabled={codexQuerying || !codexInstalled}
                onClick={() => void act(window.api.codexRefreshUsage())}
              >
                <RefreshCw className={codexQuerying ? 'animate-spin' : undefined} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('codex.refreshUsage')}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {!codexInstalled ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-300"
        >
          <AlertTriangle className="size-4 shrink-0" />
          <span>{t('codex.notInstalled')}</span>
        </div>
      ) : (
        <>
          <CodexLoginStatus login={codexLogin} />

          {codexAuthState === 'none' && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-md border border-muted bg-muted/30 p-2.5 text-xs text-muted-foreground"
            >
              <AlertTriangle className="size-4 shrink-0 text-amber-400" />
              <span>{t('codex.noAuth')}</span>
            </div>
          )}
          {codexAuthState === 'not_chatgpt' && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-300"
            >
              <AlertTriangle className="size-4 shrink-0" />
              <span>{t('codex.notChatgpt')}</span>
            </div>
          )}
          {codexAuthState === 'broken' && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-300"
            >
              <AlertTriangle className="size-4 shrink-0" />
              <span>{t('codex.authBroken')}</span>
            </div>
          )}
          {codexAuthState === 'unsaved' && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-300"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-4 shrink-0" />
                <span>{t('codex.unsaved')}</span>
              </div>
              <Button
                size="xs"
                variant="outline"
                className="border-amber-500/50 text-amber-300 hover:bg-amber-500/20"
                disabled={flowing}
                onClick={() => onDialogChange('save')}
              >
                <Save /> {t('accounts.saveCurrentCodex')}
              </Button>
            </div>
          )}

          {codexAccounts.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-sm text-pretty text-muted-foreground">
              {t('codex.emptyAccounts')}
            </p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
              {codexAccounts.map((a) => (
                <CodexCard
                  key={a.id}
                  account={a}
                  threshold={state.config.threshold}
                  thresholdWeekly={state.config.threshold_weekly}
                  now={now}
                  busy={flowing || state.switching}
                  onRename={() => onDialogChange({ kind: 'rename', id: a.id })}
                  onDelete={() => onDialogChange({ kind: 'delete', id: a.id })}
                  onSwitch={() => void act(window.api.codexSwitch(a.id), t('codex.switchedTo', { name: a.name }))}
                />
              ))}
            </div>
          )}
        </>
      )}

      <NameDialog
        open={renamingAccount !== null}
        title={t('codex.renameTitle')}
        initialName={renamingAccount?.name ?? ''}
        submitLabel={t('common.save')}
        onClose={() => onDialogChange(null)}
        onSubmit={async (name) => {
          if (renamingAccount && (await act(window.api.codexRename(renamingAccount.id, name), t('dialog.renamed')))) {
            onDialogChange(null)
          }
        }}
      />

      <NameDialog
        open={savingCurrent}
        title={t('codex.saveCurrentTitle')}
        initialName=""
        submitLabel={t('common.save')}
        onClose={() => onDialogChange(null)}
        onSubmit={async (name) => {
          if (await act(window.api.codexSaveCurrent(name), t('codex.accountSaved'))) {
            onDialogChange(null)
          }
        }}
      />

      <AlertDialog open={deletingAccount !== null} onOpenChange={(o) => !o && onDialogChange(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('codex.deleteConfirmTitle', { name: deletingAccount?.name ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {t('codex.deleteConfirmDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deletingAccount) {
                  void act(window.api.codexDelete(deletingAccount.id), t('codex.accountDeleted'))
                  onDialogChange(null)
                }
              }}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmAdd} onOpenChange={(o) => onDialogChange(o ? 'add' : null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('codex.addTitle')}</AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {t('codex.addConfirmDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                onDialogChange(null)
                void act(window.api.codexStartLogin())
              }}
            >
              {t('common.start')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
