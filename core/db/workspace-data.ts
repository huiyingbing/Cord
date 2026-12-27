import type Database from 'better-sqlite3'
import type { CoreDeps } from '../../contracts/core.js'
import { Activity, Plan, WorkItem, Workspace, type PlanConfig, type WorkspaceView } from '../../contracts/workspace.js'
import { nextItemId } from '../reminders/next.js'
import { dependenciesChanged } from './plan-config.js'
import { getWorkModelContext, workItemEffort } from './settings.js'

type PlanRow = { replacedBy: string | null; proposed: string; draft: string; proposedCount: number | null; proposedEfforts: string | null }

function parsePlan(db: Database.Database, row: PlanRow, cache: Map<string, WorkspaceView>): Plan {
  const plan = Plan.parse({ ...row, proposed: JSON.parse(row.proposed), draft: JSON.parse(row.draft) })
  if (row.replacedBy !== null) plan.status = 'expired'
  const { workspaceId, proposed } = plan
  if (!workspaceId || plan.status !== 'open') return plan
  const current = cache.get(workspaceId) ?? getWorkspace(db, workspaceId)
  cache.set(workspaceId, current)
  const efforts: (string | null)[] | null = row.proposedEfforts === null ? null : JSON.parse(row.proposedEfforts)
  if (current.workspace.name !== proposed.name || current.workspace.folder !== proposed.folder ||
      current.items.length !== proposed.items.length - (row.proposedCount ?? 0) ||
      current.items.some((item, index) => {
        const old = proposed.items[index]!
        return item.id !== old.key || item.title !== old.title || item.engine !== old.engine ||
          item.model !== old.model || (efforts !== null && item.effort !== efforts[index]) ||
          item.start !== old.start || item.due !== old.due ||
          dependenciesChanged(item.dependsOn, old.dependsOn)
      })) plan.status = 'expired'
  return plan
}

export function listPlans(db: Database.Database, conversationId: string): Plan[] {
  const cache = new Map<string, WorkspaceView>()
  return db.prepare<[string], PlanRow>('SELECT * FROM plan WHERE conversationId = ? ORDER BY seq')
    .all(conversationId).map(row => parsePlan(db, row, cache))
}

export function getPlan(db: Database.Database, id: string): Plan {
  const row = db.prepare<[string], PlanRow>('SELECT * FROM plan WHERE id = ?').get(id)
  if (!row) throw new Error('CORE_PLAN_NOT_FOUND')
  const plan = parsePlan(db, row, new Map())
  if (plan.status === 'expired') throw new Error('CORE_PLAN_EXPIRED')
  return plan
}

export function listActivity(db: Database.Database, workspaceId: string): Activity[] {
  return Activity.array().parse(db.prepare(`
    SELECT * FROM activity WHERE workspaceId = ? ORDER BY createdAt DESC, seq DESC
  `).all(workspaceId))
}

export function readWorkspaces(db: Database.Database, id?: string): WorkspaceView[] {
  const args = id === undefined ? [] : [id]
  const rows = db.prepare<string[], { pinned: number; hidden: number }>(`
    SELECT *, (SELECT max(due) FROM work_item WHERE workspaceId = workspace.id) AS deadline
    FROM workspace ${args.length ? 'WHERE id = ?' : ''} ORDER BY pinned DESC, position DESC, seq DESC
  `).all(...args)
  const items = db.prepare<string[], { dependsOn: string }>(`
    SELECT w.*, (SELECT json_group_array(dependsOn ORDER BY position) FROM dependency WHERE itemId = w.id) AS dependsOn
    FROM work_item w ${args.length ? 'WHERE workspaceId = ?' : ''} ORDER BY workspaceId, position
  `).all(...args)
  const grouped = new Map<string, WorkItem[]>()
  for (const row of items) {
    const item = WorkItem.parse({ ...row, dependsOn: JSON.parse(row.dependsOn) })
    if (!grouped.has(item.workspaceId)) grouped.set(item.workspaceId, [])
    grouped.get(item.workspaceId)!.push(item)
  }
  return rows.map(row => {
    const workspace = Workspace.parse({ ...row, pinned: !!row.pinned, hidden: !!row.hidden })
    const ordered = grouped.get(workspace.id) ?? []
    return { workspace, items: ordered, nextItemId: nextItemId(workspace, ordered) }
  })
}

export function getWorkspace(db: Database.Database, id: string): WorkspaceView {
  const view = readWorkspaces(db, id)[0]
  if (!view) throw new Error('CORE_WORKSPACE_NOT_FOUND')
  return view
}

export function workspaceOf(db: Database.Database, workItemId: string): string {
  const row = db.prepare<[string], { workspaceId: string }>('SELECT workspaceId FROM work_item WHERE id = ?').get(workItemId)
  if (!row) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
  return row.workspaceId
}

export function getWorkItemFolder(db: Database.Database, workItemId: string): string {
  const row = db.prepare<[string], { folder: string }>(`
    SELECT w.folder FROM workspace w JOIN work_item i ON i.workspaceId = w.id WHERE i.id = ?
  `).get(workItemId)
  if (!row) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
  return row.folder
}

export function writeConfig(
  db: Database.Database, deps: CoreDeps, before: WorkspaceView | null, config: PlanConfig, now: number
): string {
  const workspaceId = before?.workspace.id ?? deps.newId()
  const { name, folder, goal, deliverTo, format, items } = config
  if (before) {
    db.prepare('UPDATE workspace SET name = ?, folder = ? WHERE id = ?').run(name, folder, workspaceId)
  } else {
    db.prepare(`
      INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt, position)
      SELECT ?, ?, ?, ?, ?, ?, ?, coalesce(max(position), 0) + 1 FROM workspace
    `).run(workspaceId, name, folder, goal, deliverTo, format, now)
  }

  const existing = new Map(before?.items.map(item => [item.id, item]))
  const ids = new Map(items.map(item => [item.key, existing.has(item.key) ? item.key : deps.newId()]))
  const remove = db.prepare('DELETE FROM work_item WHERE id = ? AND workspaceId = ?')
  for (const id of existing.keys()) {
    if (!ids.has(id)) remove.run(id, workspaceId)
  }
  const insert = db.prepare(`
    INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, effort, approvalMode, start, due, priority, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const update = db.prepare(`
    UPDATE work_item SET title = ?, position = ?, engine = ?, model = ?, effort = ?, approvalMode = coalesce(?, approvalMode), start = ?, due = ?
    WHERE id = ? AND workspaceId = ?
  `)
  const { defaults } = getWorkModelContext(db, deps.engineContext())
  items.forEach(({ key, title, description, engine, model, start, due, priority }, position) => {
    const previous = existing.get(key)
    const sameEngine = previous?.engine === engine
    const effort = sameEngine ? previous.effort : workItemEffort(defaults[engine], model)
    const mode = sameEngine ? null : defaults[engine].approvalMode ?? 'default'
    if (previous) update.run(title, position, engine, model, effort, mode, start, due, key, workspaceId)
    else insert.run(ids.get(key), workspaceId, title, description, position, engine, model, effort, mode, start, due, priority, now)
  })

  db.prepare('DELETE FROM dependency WHERE itemId IN (SELECT id FROM work_item WHERE workspaceId = ?)').run(workspaceId)
  const link = db.prepare('INSERT INTO dependency (itemId, dependsOn, position) VALUES (?, ?, ?)')
  for (const item of items) {
    item.dependsOn.forEach((key, index) => link.run(ids.get(item.key), ids.get(key), index))
  }
  return workspaceId
}
