import type Database from 'better-sqlite3'
import type { CoreChange, CoreDeps } from '../../contracts/core.js'
import { Reminder, type WorkspaceView } from '../../contracts/workspace.js'
import { localDate } from '../assistant/instructions.js'
import { dayDifference } from '../data/dates.js'
import { activeDays, insertUsage } from '../data/usage.js'
import { assistantId } from '../db/conversations.js'
import { insertActivity, insertAssistantMessage } from '../db/entries.js'
import { shortDate } from '../db/work-item.js'
import { getWorkspace } from '../db/workspace-data.js'

type Candidate = {
  workspaceId: string
  name: string
  workItemId: string | null
  title: string
  due: string | null
  ready: number
}

export function createMainReminders(db: Database.Database, deps: CoreDeps) {
  const candidates = db.prepare<[string, string, number, number], Candidate>(`
    WITH todo AS (
      SELECT w.seq, w.id AS workspaceId, w.name, i.position, i.id AS workItemId, i.title,
        CASE WHEN i.due IN (?, ?) AND NOT EXISTS (
          SELECT 1 FROM reminder WHERE workItemId = i.id AND kind = 'due' AND createdAt >= ? AND createdAt < ?
        ) THEN i.due END AS due,
        i.status = 'todo' AND i.introducedAt IS NULL AND EXISTS (SELECT 1 FROM dependency WHERE itemId = i.id)
          AND NOT EXISTS (
            SELECT 1 FROM dependency d JOIN work_item p ON p.id = d.dependsOn
            WHERE d.itemId = i.id AND p.status <> 'done'
          ) AND NOT EXISTS (SELECT 1 FROM reminder WHERE workItemId = i.id AND coversNext = 1) AS ready
      FROM workspace w JOIN work_item i ON i.workspaceId = w.id
      WHERE w.status = 'active' AND i.status IN ('todo', 'in_progress')
    )
    SELECT * FROM todo WHERE due IS NOT NULL OR ready
    UNION ALL
    SELECT w.seq, w.id, w.name, 0, NULL, NULL, NULL, 0 FROM workspace w
    WHERE w.status = 'active'
      AND EXISTS (SELECT 1 FROM work_item WHERE workspaceId = w.id)
      AND NOT EXISTS (SELECT 1 FROM work_item WHERE workspaceId = w.id AND status <> 'done')
      AND NOT EXISTS (SELECT 1 FROM reminder WHERE workspaceId = w.id AND kind = 'deliver')
    ORDER BY seq, position
  `)
  const insert = db.prepare(`
    INSERT INTO reminder (id, workspaceId, workItemId, messageId, kind, due, coversNext, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)

  function scan(changes: CoreChange[]) {
    const conversationId = assistantId(db)
    if (!conversationId) return
    const now = deps.now()
    const today = new Date(now)
    today.setHours(0, 0, 0, 0)
    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)
    const day = localDate(today)
    const rows = candidates.all(day, localDate(tomorrow), today.getTime(), tomorrow.getTime())
    for (const { workspaceId, name, workItemId, title, due, ready } of rows) {
      const kind = workItemId === null ? 'deliver' : due ? 'due' : 'next'
      const text = workItemId === null ? deps.t('reminder.deliver', { name })
        : due ? deps.t(due === day ? 'reminder.dueToday' : 'reminder.dueTomorrow', { title, date: shortDate(due, deps.t) })
        : deps.t('reminder.next', { title })
      const message = insertAssistantMessage(db, deps, conversationId, text, now)
      const id = deps.newId()
      insert.run(id, workspaceId, workItemId, message.id, kind, due, ready, now)
      changes.push(message, { entity: 'reminder', id })
    }
  }

  function markActed(changes: CoreChange[], id: string) {
    const row = db.prepare('SELECT * FROM reminder WHERE id = ?').get(id)
    if (!row) throw new Error('CORE_REMINDER_NOT_FOUND')
    const reminder = Reminder.parse(row)
    if (reminder.actedAt === null) {
      reminder.actedAt = deps.now()
      db.prepare('UPDATE reminder SET actedAt = ? WHERE id = ?').run(reminder.actedAt, id)
      changes.push({ entity: 'reminder', id })
      changes.push(insertUsage(db, deps, reminder.actedAt, {
        event: 'reminder_action', kind: reminder.kind
      }, reminder.workspaceId, reminder.workItemId))
    }
    return reminder
  }

  function deliver(changes: CoreChange[], id: string): WorkspaceView {
    const view = getWorkspace(db, id)
    if (view.workspace.status === 'delivered') return view
    const now = deps.now()
    db.prepare("UPDATE workspace SET status = 'delivered', deliveredAt = ? WHERE id = ?").run(now, id)
    changes.push({ entity: 'workspace', id }, insertActivity(db, deps, id, 'user', deps.t('activity.delivered'), now))
    changes.push(insertUsage(db, deps, now, {
      event: 'workspace_delivered', items: view.items.length,
      days: Math.max(0, dayDifference(view.workspace.createdAt, now)), activeDays: activeDays(db, id, now)
    }, id))
    const main = assistantId(db)
    if (main) {
      const text = deps.t('assistant.delivered', { name: view.workspace.name })
      changes.push(insertAssistantMessage(db, deps, main, text, now))
    }
    return getWorkspace(db, id)
  }

  return { scan, markActed, deliver }
}
