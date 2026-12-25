import type Database from 'better-sqlite3'
import type { CoreChange, CoreDeps } from '../../contracts/core.js'
import type { Translate } from '../../contracts/i18n.js'
import { WorkItemStatus } from '../../contracts/status.js'
import type { UsageEntry } from '../../contracts/usage.js'
import { WorkItemPatch, type Activity, type WorkItem } from '../../contracts/workspace.js'
import { changedFields, insertUsage } from '../data/usage.js'
import { ensureItemSession, syncItemSession } from './conversations.js'
import { toConfig, validateConfig } from './plan-config.js'
import { getWorkModelContext, workItemEffort } from './settings.js'
import { getWorkspace } from './workspace-data.js'

export function shortDate(value: string, t: Translate) {
  const day = new Date(value)
  return t('date.short', { m: day.getUTCMonth() + 1, d: day.getUTCDate(), w: t(`week.${day.getUTCDay()}`) })
}

function describeEdit(before: WorkItem, after: WorkItem, titles: Map<string, string>, deps: CoreDeps) {
  const { t } = deps
  function date(value: string | null) {
    return value ? shortDate(value, t) : t('edit.none')
  }
  const edits: string[] = []
  if (before.title !== after.title) edits.push(t('edit.title', { title: after.title }))
  if (before.description !== after.description) edits.push(t('edit.description'))
  if (before.engine !== after.engine || before.model !== after.model) {
    const engines = deps.engineContext()
    const label = ({ engine, model }: WorkItem) => engines.find(e => e.engine === engine)
      ?.models.find(option => option.id === model)?.label ?? model
    edits.push(t('edit.model', { from: label(before), to: label(after) }))
  }
  if (before.priority !== after.priority) {
    edits.push(t('edit.priority', { from: t(`priority.${before.priority}`), to: t(`priority.${after.priority}`) }))
  }
  if (before.start !== after.start) edits.push(t('edit.start', { from: date(before.start), to: date(after.start) }))
  if (before.due !== after.due) edits.push(t('edit.due', { from: date(before.due), to: date(after.due) }))
  if (before.dependsOn.length !== after.dependsOn.length || before.dependsOn.some((id, i) => id !== after.dependsOn[i])) {
    const to = after.dependsOn.length
      ? after.dependsOn.map(id => titles.get(id)).join(t('cfg.listSep'))
      : t('edit.noDeps')
    edits.push(t('edit.dependsOn', { to }))
  }
  return edits
}

function loadItem(db: Database.Database, id: string) {
  const workspaceId = db.prepare('SELECT workspaceId FROM work_item WHERE id = ?').pluck().get(id) as string | undefined
  if (!workspaceId) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
  const view = getWorkspace(db, workspaceId)
  return { view, before: view.items.find(item => item.id === id)! }
}

export function recordItemActivity(
  db: Database.Database, deps: CoreDeps, item: Pick<WorkItem, 'id' | 'workspaceId'>,
  actor: Activity['actor'], text: string, now: number
): CoreChange {
  const id = deps.newId()
  db.prepare(`
    INSERT INTO activity (id, workspaceId, workItemId, actor, text, createdAt) VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, item.workspaceId, item.id, actor, text, now)
  return { entity: 'activity', id }
}

export function setWorkItemStatus(
  db: Database.Database, deps: CoreDeps, changes: CoreChange[], id: string, input: WorkItemStatus, entry?: UsageEntry['status']
): WorkItem {
  const status = WorkItemStatus.parse(input)
  const { before } = loadItem(db, id)
  if (before.status === status) return before
  db.prepare('UPDATE work_item SET status = ? WHERE id = ?').run(status, id)
  const text = deps.t('activity.statusChanged', { title: before.title, status: deps.t(`status.${status}`) })
  const now = deps.now()
  changes.push({ entity: 'work_item', id }, recordItemActivity(db, deps, before, 'user', text, now))
  changes.push(insertUsage(db, deps, now, {
    event: 'work_item_status_changed', from: before.status, to: status, entry: entry ?? null
  }, before.workspaceId, id))
  return { ...before, status }
}

export function editWorkItem(
  db: Database.Database, deps: CoreDeps, changes: CoreChange[], id: string, input: WorkItemPatch, entry?: UsageEntry['edit']
): WorkItem {
  const { view, before } = loadItem(db, id)
  const titles = new Map(view.items.map(item => [item.id, item.title]))
  const patch = WorkItemPatch.parse(input)
  if (patch.dependsOn?.some(key => key === id || !titles.has(key))) throw new Error('CORE_INVALID_DEPENDENCY')
  const config = toConfig(view)
  const row = config.items.find(item => item.key === id)!
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) Object.assign(row, { [key]: value })
  }
  const valid = validateConfig(config).items.find(item => item.key === id)!
  const { key, ...fields } = valid
  const after = { ...before, ...fields }
  let mode: string | null = null
  if (after.engine !== before.engine) {
    const choice = getWorkModelContext(db, deps.engineContext()).defaults[after.engine]
    mode = choice.approvalMode ?? 'default'
    after.model = patch.model ?? choice.model
    after.effort = workItemEffort(choice, after.model)
  }
  const edits = describeEdit(before, after, titles, deps)
  if (!edits.length) return before

  db.prepare(`
    UPDATE work_item SET title = @title, description = @description, engine = @engine, model = @model, effort = @effort,
      approvalMode = coalesce(@mode, approvalMode),
      priority = @priority, start = @start, due = @due WHERE id = @id
  `).run({ ...after, mode })
  db.prepare('DELETE FROM dependency WHERE itemId = ?').run(id)
  const link = db.prepare('INSERT INTO dependency (itemId, dependsOn, position) VALUES (?, ?, ?)')
  after.dependsOn.forEach((target, position) => link.run(id, target, position))
  const conversationId = syncItemSession(db, changes, before, after) ?? ensureItemSession(db, deps, id, changes)
  const now = deps.now()
  const summary = edits.join(deps.t('activity.separator'))
  const text = deps.t('activity.workItemEdited', { title: after.title, changes: summary })
  const activity = recordItemActivity(db, deps, after, 'user', text, now)
  const noteId = deps.newId()
  db.prepare(`
    INSERT INTO message (id, conversationId, author, kind, text, createdAt) VALUES (?, ?, 'note', 'event', ?, ?)
  `).run(noteId, conversationId, deps.t('session.workItemEdited', { changes: summary }), now)
  changes.push({ entity: 'work_item', id }, activity, { entity: 'message', id: noteId }, { entity: 'plan', id: null })
  changes.push(insertUsage(db, deps, now, {
    event: 'work_item_edited', fields: changedFields(before, after), entry: entry ?? null
  }, before.workspaceId, id))
  return after
}

export function changeDueDate(
  db: Database.Database, deps: CoreDeps, changes: CoreChange[], id: string, due: string | null,
  scope: string | null, actor: 'assistant' | WorkItem['engine']
) {
  const { before } = loadItem(db, id)
  if (scope !== null && scope !== before.workspaceId) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
  if (due === before.due) return { changed: false }
  if (due && before.start && due < before.start) return { changed: false, start: before.start }

  const now = deps.now()
  const { t } = deps
  const title = before.title
  const who = t(actor === 'assistant' ? 'left.assistant' : `engine.${actor}`)
  const date = due && shortDate(due, t)
  const activity = date ? t('activity.dueChanged', { title, date }) : t('activity.dueCleared', { title })
  const note = date ? t('session.dueChanged', { who, date }) : t('session.dueCleared', { who })
  db.prepare('UPDATE work_item SET due = ? WHERE id = ?').run(due, id)
  const conversationId = ensureItemSession(db, deps, id, changes)
  const noteId = deps.newId()
  db.prepare(`
    INSERT INTO message (id, conversationId, author, kind, text, createdAt) VALUES (?, ?, 'note', 'event', ?, ?)
  `).run(noteId, conversationId, note, now)
  changes.push({ entity: 'work_item', id }, recordItemActivity(db, deps, before, actor, activity, now),
    { entity: 'message', id: noteId })
  return { changed: true }
}
