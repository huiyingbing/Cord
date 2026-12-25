import type Database from 'better-sqlite3'
import type { CoreDeps } from '../../contracts/core.js'
import type { EngineId, QuotaWindow } from '../../contracts/engine.js'
import type { Translate } from '../../contracts/i18n.js'
import type { EngineContext } from '../../contracts/workspace.js'

type Target = { conversationId: string; title: string; model: string; workspaceSeq: number; position: number }

function percentLeft(window: QuotaWindow) {
  return Math.round(100 - window.usedPercent)
}

function quotaText(t: Translate, context: EngineContext, quota: QuotaWindow, target: Target, now: number) {
  const engine = t('engine.' + context.engine)
  const window = t('quotaWindow.' + quota.kind)
  const pct = Math.min(99, 100 - percentLeft(quota))
  const title = target.title
  const model = context.models.find(option => option.id === target.model)?.label ?? target.model
  if (quota.resetsAt === null) return t('reminder.quotaNoReset', { engine, window, pct, title, model })

  const ms = quota.resetsAt - now
  const hour = 3_600_000
  const reset = ms >= 24 * hour ? t('reset.days', { n: Math.round(ms / (24 * hour)) })
    : ms >= hour ? t('reset.hours', { n: Math.ceil(ms / hour) })
    : t('reset.minutes', { n: Math.max(1, Math.ceil(ms / 60_000)) })
  return t('reminder.quota', { engine, window, pct, reset, title, model })
}

export function createQuotaReminders(db: Database.Database, deps: CoreDeps) {
  const latest = db.prepare<[EngineId], Target>(`
    SELECT c.id AS conversationId, i.title, i.model, w.seq AS workspaceSeq, i.position
    FROM run r JOIN conversation c ON c.id = r.conversationId
    JOIN work_item i ON i.id = c.workItemId JOIN workspace w ON w.id = i.workspaceId
    WHERE r.engine = ? AND i.engine = r.engine AND i.status <> 'done' AND w.status = 'active'
    ORDER BY r.seq DESC LIMIT 1
  `)
  const previous = db.prepare<[EngineId, QuotaWindow['kind']], { resetsAt: number | null }>(
    'SELECT resetsAt FROM quota_notice WHERE engine = ? AND kind = ?'
  )
  const clear = db.prepare('DELETE FROM quota_notice WHERE engine = ? AND kind = ?')
  const mark = db.prepare(`
    INSERT INTO quota_notice (engine, kind, resetsAt) VALUES (?, ?, ?)
    ON CONFLICT (engine, kind) DO UPDATE SET resetsAt = excluded.resetsAt
  `)

  function pending(engine: EngineId, quota: QuotaWindow[], now: number) {
    const windows: QuotaWindow[] = []
    for (const kind of ['weekly', 'five_hour', 'other'] as const) {
      const reported = quota.filter(q => q.kind === kind)
      if (!reported.length) continue
      if (reported.every(q => percentLeft(q) >= 10)) {
        clear.run(engine, kind)
        continue
      }
      const sent = previous.get(engine, kind)
      if (sent && (sent.resetsAt === null || sent.resetsAt > now)) continue
      const window = reported.find(q => q.usedPercent < 100 && percentLeft(q) < 10 &&
        (!sent || q.resetsAt === null || q.resetsAt > now))
      if (window) windows.push(window)
    }
    return windows
  }

  return (now: number, addMessage: (conversationId: string, text: string) => void) => {
    const notices = []
    for (const context of deps.engineContext()) {
      if (!context.available || !context.quota?.length) continue
      const windows = pending(context.engine, context.quota, now)
      if (!windows.length) continue
      const target = latest.get(context.engine)
      if (target) notices.push({ context, target, windows })
    }
    notices.sort((a, b) => a.target.workspaceSeq - b.target.workspaceSeq || a.target.position - b.target.position)
    for (const { context, target, windows } of notices) {
      addMessage(target.conversationId, quotaText(deps.t, context, windows[0]!, target, now))
      for (const window of windows) mark.run(context.engine, window.kind, window.resetsAt)
    }
  }
}
