import type Database from 'better-sqlite3'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import { AppUsageEvent, UsageRecord, type UsageEvent } from '../../contracts/usage.js'
import type { Plan, PlanConfig, PlanItem, WorkItem } from '../../contracts/workspace.js'
import { localDate } from '../assistant/instructions.js'
import { localTime, usageCutoff } from './dates.js'

type UsageApi = Pick<CoreApi, 'recordUsage' | 'listUsage' | 'exportUsageCsv' | 'clearUsage'>

function prune(db: Database.Database, at: number) {
  return db.prepare('DELETE FROM usage_record WHERE at < ?').run(usageCutoff(at)).changes
}

export function insertUsage(
  db: Database.Database, deps: CoreDeps, at: number, data: UsageEvent,
  workspaceId: string | null = null, workItemId: string | null = null
): CoreChange {
  const removed = prune(db, at)
  let installId = db.prepare('SELECT usageInstallId FROM app_settings').pluck().get() as string | null
  if (installId === null) {
    installId = deps.newId()
    db.prepare('UPDATE app_settings SET usageInstallId = ?').run(installId)
  }
  const record = UsageRecord.parse({
    id: deps.newId(), at, installId, appVersion: deps.appVersion, workspaceId, workItemId, data
  })
  db.prepare(`
    INSERT INTO usage_record (id, at, installId, appVersion, workspaceId, workItemId, data)
    VALUES (@id, @at, @installId, @appVersion, @workspaceId, @workItemId, @data)
  `).run({ ...record, data: JSON.stringify(record.data) })
  return { entity: 'usage', id: removed ? null : record.id }
}

const editable = ['title', 'description', 'engine', 'model', 'start', 'due', 'priority', 'dependsOn'] as const

export function changedFields(before: PlanItem | WorkItem, after: PlanItem | WorkItem) {
  return editable.filter(key => key === 'dependsOn'
    ? before.dependsOn.length !== after.dependsOn.length || before.dependsOn.some((id, i) => id !== after.dependsOn[i])
    : before[key] !== after[key])
}

export function planConfirmed(db: Database.Database, plan: Plan, config: PlanConfig): UsageEvent {
  const original = new Map(plan.proposed.items.map(item => [item.key, item]))
  let added = 0
  let changed = 0
  for (const item of config.items) {
    const before = original.get(item.key)
    if (!before) added++
    else if (changedFields(before, item).length) changed++
    original.delete(item.key)
  }
  const proposed = db.prepare('SELECT proposedCount FROM plan WHERE id = ?').pluck().get(plan.id) as number
  return { event: 'plan_confirmed', planId: plan.id, proposed, added, removed: original.size, changed }
}

export function activeDays(db: Database.Database, workspaceId: string, now: number) {
  const rows = db.prepare<[string, string, number], { at: number }>(`
    SELECT m.createdAt AS at FROM work_item i JOIN conversation c ON c.workItemId = i.id
    JOIN message m ON m.conversationId = c.id WHERE i.workspaceId = ? AND m.author = 'user'
    UNION ALL
    SELECT at FROM usage_record WHERE event = 'work_item_status_changed' AND workspaceId = ? AND at >= ?
  `).iterate(workspaceId, workspaceId, usageCutoff(now))
  const days = new Set<string>()
  for (const { at } of rows) days.add(localDate(new Date(at)))
  return days.size
}

function csvCell(value: string | null) {
  if (value === null) return ''
  return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
}

function csvRow({ at, data, workspaceId, workItemId, appVersion, installId }: UsageRecord) {
  const { event, ...rest } = data
  const details = Object.entries(rest).map(([key, value]) =>
    key + '=' + (Array.isArray(value) ? value.join('|') : value ?? '')
  ).join('; ')
  return [localTime(at), event, workspaceId, workItemId, details, appVersion, installId].map(csvCell).join(',') + '\r\n'
}

export function createUsageApi(db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void): UsageApi {
  prune(db, deps.now())
  const read = db.prepare<[number], { data: string }>(`
    SELECT id, at, installId, appVersion, workspaceId, workItemId, data
    FROM usage_record WHERE at >= ? ORDER BY at DESC, seq DESC
  `)
  function listUsage() {
    return read.all(usageCutoff(deps.now())).map(row => UsageRecord.parse({ ...row, data: JSON.parse(row.data) }))
  }

  const save = db.transaction((input: AppUsageEvent) => {
    const data = AppUsageEvent.parse(input)
    const at = deps.now()
    if (data.event !== 'app_open') return insertUsage(db, deps, at, data)
    const last = db.prepare(`
      SELECT at FROM usage_record WHERE event = 'app_open' AND at >= ? ORDER BY seq DESC LIMIT 1
    `).pluck().get(usageCutoff(at)) as number | undefined
    const hoursSinceLast = last === undefined ? null : Math.max(0, Math.round((at - last) / 360_000) / 10)
    return insertUsage(db, deps, at, { event: 'app_open', hoursSinceLast })
  })
  const clear = db.transaction(() => {
    db.exec('DELETE FROM usage_record')
    db.prepare('UPDATE app_settings SET usageInstallId = ?').run(deps.newId())
  })
  return {
    recordUsage(event) {
      notify(save.immediate(event))
    },
    listUsage,
    exportUsageCsv() {
      return 'time,event,workspaceId,workItemId,details,appVersion,installId\r\n' +
        listUsage().reverse().map(csvRow).join('')
    },
    clearUsage() {
      clear.immediate()
      notify({ entity: 'usage', id: null })
    }
  }
}
