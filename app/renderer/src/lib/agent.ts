import type { Run } from '../../../../contracts/conversation.js'
import type { EngineErrorKind, EngineId, QuotaWindow } from '../../../../contracts/engine.js'
import type { EngineState } from '../../../shared/ipc.js'

export type StopKind = EngineErrorKind | 'interrupted'
export type StopCard = StopKind | 'connected'

export interface AgentFacts {
  state: EngineState | undefined
  windows: QuotaWindow[] | null | 'loading' | undefined
  checkedAt: number
  loginAt: number
  quotaAt: number
  openedAt: number
}

export function signedBack({ state, loginAt, openedAt }: Pick<AgentFacts, 'state' | 'loginAt' | 'openedAt'>, since: number): boolean {
  return !!state?.loggedIn && (loginAt > since || openedAt > since)
}

export function signedOutAt(runs: Run[], engine: EngineId): number {
  const last = runs.filter((r) => r.engine === engine).at(-1)
  return last?.status === 'failed' && last.errorKind === 'not_logged_in' ? (last.endedAt ?? last.startedAt) : 0
}

export function usedUp(windows: AgentFacts['windows'], now: number): boolean {
  return Array.isArray(windows) && windows.some((w) => w.usedPercent >= 100 && (w.resetsAt === null || w.resetsAt > now))
}

export function stopKind(run: Run): StopKind | null {
  if (run.status === 'interrupted') return 'interrupted'
  return run.status === 'failed' ? (run.errorKind ?? 'crashed') : null
}

export function stopCard(run: Run, current: EngineId, facts: AgentFacts, now: number, lost = 0): StopCard | null {
  const kind = stopKind(run)
  if (kind === null || kind === 'context_too_long') return kind
  const { state, windows, checkedAt, quotaAt, openedAt } = facts
  if (current !== run.engine) {
    if (!state) return kind
    if (!state.installed) return 'not_installed'
    if (!state.loggedIn || (lost > 0 && !signedBack(facts, lost))) return 'not_logged_in'
    return usedUp(windows, now) ? 'quota_exhausted' : 'connected'
  }
  const ended = run.endedAt ?? run.startedAt
  if (state && checkedAt > run.startedAt) {
    if (!state.installed) return 'not_installed'
    if (!state.loggedIn) return 'not_logged_in'
  }
  if (kind === 'not_installed') return state?.installed && checkedAt > ended ? 'connected' : kind
  if (kind === 'not_logged_in') return signedBack(facts, ended) ? 'connected' : kind
  if (kind === 'quota_exhausted')
    return Array.isArray(windows) && windows.length > 0 && !usedUp(windows, now) && (quotaAt > ended || openedAt > ended) ? 'connected' : kind
  return kind
}
