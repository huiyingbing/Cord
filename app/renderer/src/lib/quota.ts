import type { EngineId, QuotaWindow } from '../../../../contracts/engine.js'
import type { EngineState } from '../../../shared/ipc.js'
import type { T } from './store.js'

type Windows = QuotaWindow[] | null | 'loading' | undefined

export function mainWindow(windows: QuotaWindow[]): QuotaWindow | null {
  return windows.find((w) => w.kind === 'weekly') ?? windows.find((w) => w.kind === 'five_hour') ?? windows[0] ?? null
}

export function percentUsed(w: QuotaWindow): number {
  const used = Math.min(100, 100 - Math.round(100 - w.usedPercent))
  return Math.max(0, w.usedPercent < 100 ? Math.min(99, used) : 100)
}

export function limits(windows: QuotaWindow[]): QuotaWindow[] {
  const known = (['five_hour', 'weekly'] as const).flatMap((kind) => windows.find((w) => w.kind === kind) ?? [])
  return known.length ? known : windows.slice(0, 1)
}

export function quotaStale(quota: Partial<Record<EngineId, Windows>>, now: number): boolean {
  return Object.values(quota).some((windows) => Array.isArray(windows) && windows.some((w) => w.resetsAt !== null && w.resetsAt <= now))
}

export function resetText(t: T, resetsAt: number | null, style: 'short' | 'full', now = Date.now()): string | null {
  if (resetsAt === null || resetsAt <= now) return null
  const minutes = Math.ceil((resetsAt - now) / 60_000)
  if (minutes >= 24 * 60) {
    const n = Math.round(minutes / (24 * 60))
    return n === 1 ? t('quota.reset.day') : t('quota.reset.days', { n })
  }
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return t(`quota.reset.${style}.m`, { m })
  return m === 0 ? t(`quota.reset.${style}.h`, { h }) : t(`quota.reset.${style}.hm`, { h, m })
}

export function planLabel(plan: string | null): string | null {
  if (!plan || plan === 'unknown') return null
  return plan
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

export function quotaNote(t: T, state: EngineState | undefined, windows: Windows): string | null {
  if (state && !state.installed) return t('quota.notInstalled')
  if (state && !state.loggedIn) return t('quota.notLoggedIn')
  if (!state || windows === 'loading' || windows === undefined) return t('quota.loading')
  return windows?.length ? null : t('quota.unavailable')
}

export interface QuotaRow {
  plan: string | null
  reset: string | null
  bars: { kind: QuotaWindow['kind']; pct: number }[]
  note: string | null
}

export function quotaRow(t: T, state: EngineState | undefined, windows: Windows, now = Date.now()): QuotaRow {
  const plan = state?.installed && state.loggedIn ? planLabel(state.plan) : null
  const note = quotaNote(t, state, windows)
  if (note !== null || !Array.isArray(windows)) return { plan, reset: null, bars: [], note }
  const list = limits(windows)
  const usedUp = list.find((w) => w.kind === 'weekly' && w.usedPercent >= 100)
  return {
    plan,
    reset: resetText(t, (usedUp ?? list[0])!.resetsAt, 'short', now),
    bars: list.map((w) => ({ kind: w.kind, pct: percentUsed(w) })),
    note: null
  }
}

export function quotaShort(t: T, state: EngineState | undefined, windows: Windows): string {
  const w = Array.isArray(windows) ? mainWindow(windows) : null
  return quotaNote(t, state, windows) ?? t('quota.used', { pct: percentUsed(w!) })
}

export function planName(engine: EngineId, plan: string | null): string {
  return [engine === 'codex' ? 'ChatGPT' : 'Claude', planLabel(plan)].filter(Boolean).join(' ')
}
