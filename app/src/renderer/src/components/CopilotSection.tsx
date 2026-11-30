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
import type { AppState, CopilotAccountView } from '../../../shared/types'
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

export type CopilotDialog = null | 'save' | 'add' | { kind: 'rename' | 'delete'; id: string }

interface CardProps {
  account: CopilotAccountView
  thresholdWeekly: number
  now: number
  busy: boolean
  onRename: () => void
  onDelete: () => void
  onSwitch: () => void
}

function CopilotCard({
  account: a,
  thresholdWeekly,
  busy,
  onRename,
  onDelete,
  onSwitch
}: CardProps): React.JSX.Element {
  const t = useT()
  const u = a.usage

  return (
    <Card className={cn('gap-4 py-4', a.active && 'ring-1 ring-primary/60')}>
      <CardContent className="space-y-4 px-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-semibold">{a.name}</span>
              {a.active && <Badge>{t('accounts.active')}</Badge>}
              <Badge variant="secondary" className="text-[10px]">
                GitHub
              </Badge>
              {a.plan && (
                <Badge variant="outline" className="uppercase">
                  {a.plan}
                </Badge>
              )}
            </div>
            <p className="truncate text-xs text-muted-foreground">@{a.login}</p>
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
                <Trash2 /> {a.active ? t('accounts.deleteActiveDisabled') : t('copilot.deleteMenuItem')}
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
            <span>{t('copilot.needsLogin')}</span>
          </div>
        )}
        {!a.needs_login && (a.error_kind === 'forbidden' || a.error_kind === 'network') && a.error && (
          <p className="text-xs text-pretty text-amber-300" role="status">
            {a.error}
          </p>
        )}

        {u?.premium ? (
          <div className={cn('space-y-1.5 transition-opacity', a.stale && 'opacity-60')}>
            {u.premium.unlimited ? (
              <div className="text-xs">
                <span className="text-muted-foreground">{t('copilot.premiumLabel')}：</span>
                <span className="font-medium">{t('copilot.unlimited')}</span>
              </div>
            ) : u.premium.entitlement === 0 ? (
              <p className="text-xs text-muted-foreground">{t('copilot.noPremium')}</p>
            ) : (
              <>
                <UsageBar
                  label={t('copilot.premiumLabel')}
                  window={{
                    used_percentage: u.premium.usedPercent,
                    resets_at: u.resetsAt ?? 0
                  }}
                  threshold={thresholdWeekly}
                />
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  {t('copilot.premiumCount', {
                    used: u.premium.entitlement - u.premium.remaining,
                    total: u.premium.entitlement
                  })}
                </p>
              </>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('copilot.noQuotaData')}</p>
        )}

        {u &&
          (a.stale ? (
            <p className="flex items-start gap-1.5 text-xs text-pretty text-amber-300" role="status">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="tabular-nums">
                {t('copilot.staleDesc', { time: formatDateTime(u.ts) })}
              </span>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground tabular-nums">
              {t('copilot.lastUpdated', { time: formatDateTime(u.ts) })}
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

function CopilotLoginStatus({ login }: { login: AppState['copilotLogin'] }): React.JSX.Element | null {
  const t = useT()
  if (login.state === 'idle') return null
  const base = 'flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm'
  if (login.state === 'waiting') {
    return (
      <div role="status" className={cn(base, 'border-sky-500/40 bg-sky-500/10 text-sky-200')}>
        <Loader2 className="size-4 shrink-0 animate-spin" />
        <span className="min-w-0 flex-1 text-pretty">{t('copilot.waitingLogin')}</span>
        <Button size="xs" variant="outline" onClick={() => void act(window.api.copilotCancelLogin())}>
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
          {login.message ?? t('copilot.loginFailedDefault')}
        </span>
        <Button size="xs" variant="outline" onClick={() => void act(window.api.copilotCancelLogin())}>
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
          {login.message ?? t('copilot.accountSaved')}
        </span>
        <Button size="xs" variant="outline" onClick={() => void act(window.api.copilotCancelLogin())}>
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
  dialog: CopilotDialog
  onDialogChange: (d: CopilotDialog) => void
}

export function CopilotSection({ state, now, dialog, onDialogChange }: Props): React.JSX.Element {
  const t = useT()
  const { copilotAccounts, copilotLogin, copilotAuthState, copilotInstalled, copilotQuerying } = state
  const savingCurrent = dialog === 'save'
  const confirmAdd = dialog === 'add'
  const renamingAccount =
    dialog && typeof dialog === 'object' && dialog.kind === 'rename'
      ? (copilotAccounts.find((a) => a.id === dialog.id) ?? null)
      : null
  const deletingAccount =
    dialog && typeof dialog === 'object' && dialog.kind === 'delete'
      ? (copilotAccounts.find((a) => a.id === dialog.id) ?? null)
      : null

  const flowing = copilotLogin.state === 'waiting'
  const lastQuery = copilotAccounts.reduce<number | null>(
    (m, a) => (a.usage && (m === null || a.usage.ts > m) ? a.usage.ts : m),
    null
  )

  return (
    <section aria-label="GitHub" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-sm font-semibold">{t('accounts.githubGroup')}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t('common.countItems', { count: copilotAccounts.length })}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {copilotQuerying
            ? t('copilot.queryingUsage')
            : lastQuery
              ? t('copilot.usageUpdated', { time: formatRelative(lastQuery, now) })
              : ''}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('copilot.refreshUsage')}
                disabled={copilotQuerying || !copilotInstalled}
                onClick={() => void act(window.api.copilotRefreshUsage())}
              >
                <RefreshCw className={copilotQuerying ? 'animate-spin' : undefined} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('copilot.refreshUsage')}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {!copilotInstalled ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-300"
        >
          <AlertTriangle className="size-4 shrink-0" />
          <span>{t('copilot.notInstalled')}</span>
        </div>
      ) : (
        <>
          <CopilotLoginStatus login={copilotLogin} />

          {copilotAuthState === 'none' && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-md border border-muted bg-muted/30 p-2.5 text-xs text-muted-foreground"
            >
              <AlertTriangle className="size-4 shrink-0 text-amber-400" />
              <span>{t('copilot.noAuth')}</span>
            </div>
          )}
          {copilotAuthState === 'broken' && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-300"
            >
              <AlertTriangle className="size-4 shrink-0" />
              <span>{t('copilot.configBroken')}</span>
            </div>
          )}
          {copilotAuthState === 'env_override' && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-300"
            >
              <AlertTriangle className="size-4 shrink-0" />
              <span>{t('copilot.envOverride')}</span>
            </div>
          )}
          {copilotAuthState === 'unsaved' && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-300"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-4 shrink-0" />
                <span>{t('copilot.unsaved')}</span>
              </div>
              <Button
                size="xs"
                variant="outline"
                className="border-amber-500/50 text-amber-300 hover:bg-amber-500/20"
                disabled={flowing}
                onClick={() => onDialogChange('save')}
              >
                <Save /> {t('accounts.saveCurrentCopilot')}
              </Button>
            </div>
          )}

          {copilotAccounts.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-sm text-pretty text-muted-foreground">
              {t('copilot.emptyAccounts')}
            </p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
              {copilotAccounts.map((a) => (
                <CopilotCard
                  key={a.id}
                  account={a}
                  thresholdWeekly={state.config.threshold_weekly}
                  now={now}
                  busy={flowing || state.switching}
                  onRename={() => onDialogChange({ kind: 'rename', id: a.id })}
                  onDelete={() => onDialogChange({ kind: 'delete', id: a.id })}
                  onSwitch={() => void act(window.api.copilotSwitch(a.id), t('copilot.switchedTo', { name: a.name }))}
                />
              ))}
            </div>
          )}
        </>
      )}

      <NameDialog
        open={renamingAccount !== null}
        title={t('copilot.renameTitle')}
        initialName={renamingAccount?.name ?? ''}
        submitLabel={t('common.save')}
        onClose={() => onDialogChange(null)}
        onSubmit={async (name) => {
          if (renamingAccount && (await act(window.api.copilotRename(renamingAccount.id, name), t('dialog.renamed')))) {
            onDialogChange(null)
          }
        }}
      />

      <NameDialog
        open={savingCurrent}
        title={t('copilot.saveCurrentTitle')}
        initialName=""
        submitLabel={t('common.save')}
        onClose={() => onDialogChange(null)}
        onSubmit={async (name) => {
          if (await act(window.api.copilotSaveCurrent(name), t('copilot.accountSaved'))) {
            onDialogChange(null)
          }
        }}
      />

      <AlertDialog open={deletingAccount !== null} onOpenChange={(o) => !o && onDialogChange(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('copilot.deleteConfirmTitle', { name: deletingAccount?.name ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {t('copilot.deleteConfirmDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deletingAccount) {
                  void act(window.api.copilotDelete(deletingAccount.id), t('copilot.accountDeleted'))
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
            <AlertDialogTitle>{t('copilot.addTitle')}</AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {t('copilot.addConfirmDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                onDialogChange(null)
                void act(window.api.copilotStartLogin())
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
