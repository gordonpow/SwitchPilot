import type {
  AccountView,
  AgyAccountView,
  Api,
  AppState,
  CodexAccountView,
  CopilotAccountView,
  Result,
  Routing
} from '../../../shared/types'

// 純瀏覽器預覽用的假 API：window.api 不存在時由 main.tsx 安裝。
const now = (): number => Math.floor(Date.now() / 1000)
const ok: Result = { ok: true }

const defaultRouting = (): Routing => ({
  version: 1,
  max_concurrent_per_account: 2,
  roles: {
    requirements: [{ provider: 'claude', model: 'opus' }],
    spec: [{ provider: 'claude', model: 'opus' }],
    spec_review: [{ provider: 'claude', model: 'sonnet' }],
    implement: [
      { provider: 'agy', model: 'claude-sonnet-4-6', accounts: ['g1'] },
      { provider: 'claude', model: 'sonnet' }
    ],
    impl_review: [{ provider: 'claude', model: 'sonnet' }],
    research: [{ provider: 'claude', model: 'haiku' }],
    docs: [{ provider: 'claude', model: 'haiku' }]
  }
})

function copilotInitial(t: number): CopilotAccountView[] {
  const d = new Date(t * 1000)
  // 下個月 1 日 00:00 UTC
  const nextMonth = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000)
  return [
    {
      id: 'g1',
      name: '主要 Copilot',
      login: 'octocat',
      plan: 'individual',
      active: true,
      needs_login: false,
      usage: {
        ts: t,
        plan: 'individual',
        sku: 'free_limited_copilot',
        premium: {
          entitlement: 300,
          remaining: 180,
          usedPercent: 40,
          unlimited: false,
          overagePermitted: false
        },
        resetsAt: nextMonth,
        limitReached: false,
        error: null,
        errorKind: null
      },
      stale: false,
      error: null,
      error_kind: null
    },
    {
      id: 'g2',
      name: '公司 Copilot',
      login: 'octo-work',
      plan: 'business',
      active: false,
      needs_login: false,
      usage: {
        ts: t,
        plan: 'business',
        sku: 'copilot_for_business_seat',
        premium: {
          entitlement: 0,
          remaining: 0,
          usedPercent: 0,
          unlimited: true,
          overagePermitted: false
        },
        resetsAt: nextMonth,
        limitReached: false,
        error: null,
        errorKind: null
      },
      stale: false,
      error: null,
      error_kind: null
    }
  ]
}

function codexInitial(t: number): CodexAccountView[] {
  return [
    {
      id: 'c1',
      name: '主要 Codex',
      email: 'main@example.com',
      plan: 'plus',
      active: true,
      needs_login: false,
      usage: {
        ts: t,
        fiveHour: { usedPercent: 42, resetsAt: t + 3 * 3600 },
        weekly: { usedPercent: 18, resetsAt: t + 4 * 86400 },
        limitReached: false
      },
      error: null,
      error_kind: null,
      stale: false
    },
    {
      id: 'c2',
      name: '備用 Codex',
      email: 'spare-codex@example.com',
      plan: 'pro',
      active: false,
      needs_login: false,
      usage: {
        ts: t,
        fiveHour: { usedPercent: 5, resetsAt: t + 4 * 3600 },
        weekly: { usedPercent: 60, resetsAt: t + 2 * 86400 },
        limitReached: false
      },
      error: null,
      error_kind: null,
      stale: false
    }
  ]
}

function agyInitial(t: number): AgyAccountView[] {
  return [
    {
      id: 'g1',
      name: '主要 agy',
      email: 'work@example.com',
      active: true,
      tokenExpired: false,
      quota: {
        ts: t - 200,
        tier: 'standard-tier',
        models: [
          { id: 'claude-sonnet-4-6', remaining: 0.72, resetAt: t + 3 * 3600 },
          { id: 'claude-opus-4-6-thinking', remaining: 0.08, resetAt: t + 5 * 3600 },
          { id: 'gemini-3.8-flash-tiered', remaining: 1, resetAt: null },
          { id: 'gemini-3.5-pro-high', remaining: 0.35, resetAt: t + 2 * 3600 }
        ],
        error: null
      }
    },
    {
      id: 'g2',
      name: '備用 agy',
      email: 'spare@example.com',
      active: false,
      tokenExpired: true,
      quota: {
        ts: t - 5 * 3600,
        tier: 'free-tier',
        models: [
          { id: 'claude-sonnet-4-6', remaining: 0.4, resetAt: t - 3600 },
          { id: 'gemini-3.8-flash-tiered', remaining: 0.9, resetAt: null }
        ],
        error: null
      }
    }
  ]
}

function initial(): AppState {
  const t = now()
  const accounts: AccountView[] = [
    {
      id: 'a1',
      name: '工作帳號',
      email: 'work@example.com',
      active: true,
      exhaustedUntil: 0,
      savedAt: t - 86400,
      subscriptionType: 'max',
      usage: {
        five_hour: { used_percentage: 42, resets_at: t + 3 * 3600 },
        seven_day: { used_percentage: 10, resets_at: t + 4 * 86400 },
        updatedAt: t - 120,
        source: 'statusline',
        stale: false
      },
      needsRelogin: false,
      error: null
    },
    {
      id: 'a2',
      name: '個人帳號',
      email: 'me@example.com',
      active: false,
      exhaustedUntil: 0,
      savedAt: t - 3 * 86400,
      subscriptionType: 'pro',
      usage: {
        five_hour: { used_percentage: 5, resets_at: t + 4 * 3600 },
        seven_day: { used_percentage: 60, resets_at: t + 2 * 86400 },
        updatedAt: t - 90,
        source: 'api',
        stale: false
      },
      needsRelogin: false,
      error: null
    },
    {
      id: 'a3',
      name: '備用帳號',
      email: 'spare@example.com',
      active: false,
      exhaustedUntil: 0,
      savedAt: t - 9 * 86400,
      subscriptionType: null,
      usage: { five_hour: null, seven_day: null, updatedAt: t - 7200, source: 'api', stale: true },
      needsRelogin: true,
      error: 'token 已過期，需要重新登入'
    }
  ]
  const agyAccounts = agyInitial(t)
  return {
    codexInstalled: true,
    codexAuthState: 'ok',
    codexAccounts: codexInitial(t),
    codexLogin: { state: 'idle' },
    codexCurrent: 'c1',
    codexQuerying: false,
    codexModels: ['gpt-6.1-sol', 'gpt-6.1-mini'],
    copilotInstalled: true,
    copilotVersion: '1.0.113',
    copilotAuthState: 'ok',
    copilotAccounts: copilotInitial(t),
    copilotLogin: { state: 'idle' },
    copilotCurrent: 'g1',
    copilotQuerying: false,
    copilotModels: ['auto'],
    agyAccounts,
    agyLogin: { state: 'idle', email: null, message: null },
    agyCurrent: { email: 'work@example.com', unsaved: false },
    agyQuerying: false,
    routing: defaultRouting(),
    agyModels: ['claude-opus-4-6-thinking', 'claude-sonnet-4-6', 'gemini-3.5-pro-high', 'gemini-3.8-flash-tiered'],
    dispatch: {
      running: [
        {
          id: 'run-mock-1',
          role: 'implement',
          model: 'gemini-3.8-flash-tiered',
          account: 'work@example.com',
          cwd: 'C:\\presonal_project\\Switching_account',
          startedAt: (t - 45) * 1000
        }
      ],
      recent: [
        {
          id: 'recent-mock-1',
          role: 'spec',
          status: 'delegate',
          provider: 'claude',
          model: 'opus',
          account: null,
          startedAt: (t - 600) * 1000,
          endedAt: (t - 598) * 1000,
          message: '請改用 Claude 子代理（model: opus）執行'
        },
        {
          id: 'recent-mock-2',
          role: 'implement',
          status: 'ok',
          provider: 'agy',
          model: 'claude-sonnet-4-6',
          account: 'work@example.com',
          startedAt: (t - 1200) * 1000,
          endedAt: (t - 1140) * 1000,
          message: '執行成功'
        }
      ],
      maxConcurrent: 2
    },
    accounts,
    current: { slotId: 'a1', email: 'work@example.com', unsaved: false },
    runs: [
      { runId: 'r1', cwd: 'C:\\presonal_project\\Switching_account', state: 'running' },
      { runId: 'r2', cwd: 'C:\\work\\demo', state: 'waiting' }
    ],
    language: 'zh-TW',
    switching: false,
    pending: false,
    usagePolling: false,
    lastPollAt: t - 60,
    resumeAt: null,
    earliestReset: null,
    config: {
      threshold: 95,
      threshold_weekly: 95,
      auto_switch: true,
      last_folder: 'C:\\presonal_project',
      login_browser: 'chrome',
      usage_poll_seconds: 120,
      manage_external: true,
      continue_prompt: '繼續',
      switch_mode: 'live',
      switch_to_earliest: true,
      auto_compact: {
        enabled: false,
        threshold_type: 'percent',
        threshold: 60,
        action: 'compact',
        wait_seconds: 20,
        folders: [],
        clear_screen_after: true,
        save_before_clear: true,
        resume_after_clear: false
      },
      close_to_tray: false,
      launch_at_login: false,
      language: 'auto',
      routing_enabled: true,
      update_check: true,
      update_include_prerelease: true
    },
    integration: { installed: true, needsUpdate: false, nodeFound: true },
    routingSetup: {
      nodeFound: true,
      dispatcherInstalled: true,
      agyInstalled: true,
      agyAccounts: 2,
      skill: 'installed',
      skillPath: 'C:\\Users\\user\\.claude\\skills\\model-routing\\SKILL.md'
    },
    update: {
      current: '0.4.0',
      latest: {
        version: '0.5.0',
        tag: 'v0.5.0',
        htmlUrl: 'https://github.com/gordonpow/SwitchPilot/releases/tag/v0.5.0',
        notes: '- 新增自動檢查更新\n- 修正若干問題',
        publishedAt: '2026-11-15T08:00:00Z',
        assetName: 'SwitchPilot-0.5.0.exe',
        size: 84_000_000,
        hasHash: true
      },
      available: true,
      checking: false,
      checkedAt: t - 120,
      error: null,
      download: { state: 'idle', received: 0, total: 0, error: null },
      canApply: true
    },
    clis: [
      { pid: 4242, cwd: 'C:\\presonal_project\\Switching_account', sessionId: 'a', slotName: '工作帳號', turn: 'busy', hosted: true, method: 'runner', willPrompt: false, contextPct: 42 },
      { pid: 5120, cwd: 'C:\\work\\demo', sessionId: 'b', slotName: '工作帳號', turn: 'idle', hosted: false, method: 'inject', willPrompt: false, contextPct: 71 },
      { pid: 6388, cwd: 'C:\\work\\a-very-long-folder-name\\that\\keeps\\going\\and\\going\\project', sessionId: 'c', slotName: '備用帳號', turn: 'interrupted', hosted: false, method: 'newtab', willPrompt: false, contextPct: null },
      { pid: 7001, cwd: null, sessionId: null, slotName: null, turn: 'unknown', hosted: false, method: 'none', willPrompt: false, contextPct: null }
    ],
    clisScannedAt: t - 5,
    login: {
      state: 'idle',
      url: null,
      email: null,
      message: null,
      startedAt: null,
      reloginSlotId: null,
      defaultName: null
    },
    events: [
      { ts: t - 900, text: '已啟動，載入 3 個帳號', level: 'info' },
      { ts: t - 600, text: '「備用帳號」token 已過期，需要重新登入', level: 'warn' },
      { ts: t - 300, text: '用量 API 暫時無法使用，改用 statusline 資料', level: 'warn' },
      { ts: t - 120, text: '已更新 2 個帳號的用量', level: 'info' },
      { ts: t - 30, text: '切換帳號失敗：憑證檔被占用', level: 'error' }
    ]
  }
}

export function installMockApi(): void {
  let state = initial()
  const subs = new Set<(s: AppState) => void>()
  const push = (patch: Partial<AppState>): void => {
    state = { ...state, ...patch }
    subs.forEach((cb) => cb(state))
  }
  const done = async (text: string): Promise<Result> => {
    push({ events: [...state.events, { ts: now(), text, level: 'info' }] })
    return ok
  }

  const api: Api = {
    getState: async () => state,
    onState: (cb) => {
      subs.add(cb)
      return () => {
        subs.delete(cb)
      }
    },
    saveCurrent: (name) => done(`已儲存目前帳號為「${name}」`),
    switchTo: async (id) => {
      push({
        accounts: state.accounts.map((a) => ({ ...a, active: a.id === id })),
        current: { ...state.current, slotId: id }
      })
      return done('已切換帳號')
    },
    renameSlot: async (id, name) => {
      push({ accounts: state.accounts.map((a) => (a.id === id ? { ...a, name } : a)) })
      return ok
    },
    deleteSlot: async (id) => {
      push({ accounts: state.accounts.filter((a) => a.id !== id) })
      return ok
    },
    refreshUsage: async () => {
      push({ usagePolling: true })
      setTimeout(() => push({ usagePolling: false, lastPollAt: now() }), 1000)
      return ok
    },
    clearExhausted: async () => ok,
    startLogin: async (_b, reloginSlotId) => {
      push({
        login: {
          ...state.login,
          state: 'running',
          url: 'https://claude.ai/oauth/authorize?mock=1',
          startedAt: now(),
          reloginSlotId: reloginSlotId ?? null
        }
      })
      setTimeout(
        () =>
          push({
            login: {
              ...state.login,
              state: 'awaiting_name',
              email: 'new@example.com',
              defaultName: 'new@example.com'
            }
          }),
        2500
      )
      return ok
    },
    cancelLogin: async () => {
      push({ login: { ...state.login, state: 'idle' } })
      return ok
    },
    completeLogin: async () => {
      push({ login: { ...state.login, state: 'idle' } })
      return ok
    },
    copyLoginUrl: async () => ok,
    pickFolder: async () => 'C:\\work\\picked',
    launch: (folder) => done(`已啟動 claude：${folder}`),
    setConfig: async (patch) => {
      push({
        config: {
          ...state.config,
          ...patch,
          auto_compact: { ...state.config.auto_compact, ...patch.auto_compact }
        }
      })
      return ok
    },
    installIntegration: async () => {
      push({ integration: { ...state.integration, installed: true } })
      return ok
    },
    uninstallIntegration: async () => {
      push({ integration: { ...state.integration, installed: false } })
      return ok
    },
    checkRoutingSetup: async () => {
      return ok
    },
    installSkill: async () => {
      push({ routingSetup: { ...state.routingSetup, skill: 'installed' } })
      return done('已安裝 model-routing skill')
    },
    uninstallSkill: async () => {
      push({ routingSetup: { ...state.routingSetup, skill: 'missing' } })
      return done('已移除 model-routing skill')
    },
    agySaveCurrent: (name) => done(`已儲存 agy 帳號「${name}」`),
    agySwitch: async (id) => {
      push({ agyAccounts: state.agyAccounts.map((a) => ({ ...a, active: a.id === id })) })
      return done('已切換 agy 帳號')
    },
    agyRename: async (id, name) => {
      push({ agyAccounts: state.agyAccounts.map((a) => (a.id === id ? { ...a, name } : a)) })
      return ok
    },
    agyDelete: async (id) => {
      push({ agyAccounts: state.agyAccounts.filter((a) => a.id !== id) })
      return ok
    },
    agyStartLogin: async () => {
      push({ agyLogin: { state: 'waiting', email: null, message: '請在開啟的視窗完成 agy 登入' } })
      setTimeout(
        () =>
          push({
            agyLogin: {
              state: 'signed_in',
              email: 'new@example.com',
              message: '已登入 new@example.com，請關閉 agy 視窗以完成'
            }
          }),
        2500
      )
      return ok
    },
    agyCancelLogin: async () => {
      push({ agyLogin: { state: 'idle', email: null, message: null } })
      return ok
    },
    agyFinishLogin: async () => {
      push({ agyLogin: { state: 'done', email: 'new@example.com', message: '已新增 new（new@example.com），已還原原本的登入' } })
      return ok
    },
    agyRefreshQuota: async () => {
      push({ agyQuerying: true })
      setTimeout(() => push({ agyQuerying: false }), 1000)
      return ok
    },
    codexSaveCurrent: (name) => done(`已儲存 Codex 帳號「${name ?? ''}」`),
    codexSwitch: async (id) => {
      push({
        codexAccounts: state.codexAccounts.map((a) => ({ ...a, active: a.id === id })),
        codexCurrent: id
      })
      return done('已切換 Codex 帳號')
    },
    codexRename: async (id, name) => {
      push({ codexAccounts: state.codexAccounts.map((a) => (a.id === id ? { ...a, name } : a)) })
      return ok
    },
    codexDelete: async (id) => {
      push({ codexAccounts: state.codexAccounts.filter((a) => a.id !== id) })
      return ok
    },
    codexStartLogin: async () => {
      push({ codexLogin: { state: 'waiting', message: '請在瀏覽器完成 Codex 登入' } })
      setTimeout(() => push({ codexLogin: { state: 'done', message: '已新增 new@example.com' } }), 2500)
      return ok
    },
    codexCancelLogin: async () => {
      push({ codexLogin: { state: 'idle' } })
      return ok
    },
    codexRefreshUsage: async () => {
      push({ codexQuerying: true })
      setTimeout(() => push({ codexQuerying: false }), 1000)
      return ok
    },
    copilotSaveCurrent: (name) => done(`已儲存 Copilot 帳號「${name ?? ''}」`),
    copilotSwitch: async (id) => {
      push({
        copilotAccounts: state.copilotAccounts.map((a) => ({ ...a, active: a.id === id })),
        copilotCurrent: id
      })
      return done('已切換 Copilot 帳號')
    },
    copilotRename: async (id, name) => {
      push({ copilotAccounts: state.copilotAccounts.map((a) => (a.id === id ? { ...a, name } : a)) })
      return ok
    },
    copilotDelete: async (id) => {
      push({ copilotAccounts: state.copilotAccounts.filter((a) => a.id !== id) })
      return ok
    },
    copilotStartLogin: async () => {
      push({ copilotLogin: { state: 'waiting', message: '請在瀏覽器完成 GitHub 登入' } })
      setTimeout(() => push({ copilotLogin: { state: 'done', message: '已新增 new-user' } }), 2500)
      return ok
    },
    copilotCancelLogin: async () => {
      push({ copilotLogin: { state: 'idle' } })
      return ok
    },
    copilotRefreshUsage: async () => {
      push({ copilotQuerying: true })
      setTimeout(() => push({ copilotQuerying: false }), 1000)
      return ok
    },
    setRouting: async (r) => {
      push({ routing: r })
      return ok
    },
    checkUpdate: async () => {
      push({ update: { ...state.update, checking: true } })
      setTimeout(() => push({ update: { ...state.update, checking: false, checkedAt: now() } }), 600)
      return ok
    },
    downloadUpdate: async () => {
      const total = 84_000_000
      for (let i = 1; i <= 5; i++) {
        push({ update: { ...state.update, download: { state: 'downloading', received: (total / 5) * i, total, error: null } } })
        await new Promise((r) => setTimeout(r, 300))
      }
      push({ update: { ...state.update, download: { state: 'ready', received: total, total, error: null } } })
      return ok
    },
    applyUpdate: () => done('準備更新'),
    openReleasePage: async () => ok
  }
  window.api = api
}
