import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Run } from '../../contracts/conversation.js'
import { assistantRules, record, workItemRules } from '../assistant/instructions.js'

export type LookupTarget = { workspaceId: string } | { planId: string }
export type ReadVersions = Map<string, number>
export type Version = { key: string; version: number }

function rules(cordRules: string) {
  return { cordRules, rulesHash: createHash('sha256').update(cordRules).digest('hex') }
}
const main = rules(assistantRules)
const item = rules(workItemRules)

export function sessionContext(db: Database.Database, run: Run, sessionId: string | null, assistant: boolean) {
  const current = assistant ? main : item
  const previous = sessionId === null ? undefined : db.prepare<[string, string, string], { rulesHash: string | null; reads: string }>(`
    SELECT rulesHash, reads FROM engine_session WHERE conversationId = ? AND engine = ? AND sessionId = ?
  `).get(run.conversationId, run.engine, sessionId)
  const reads: ReadVersions = new Map(previous && JSON.parse(previous.reads))
  return { ...current, sessionId, rulesUpdated: sessionId !== null && previous?.rulesHash !== current.rulesHash, reads }
}

export type SessionContext = ReturnType<typeof sessionContext>

export function saveSessionContext(db: Database.Database, run: Run, { sessionId, rulesHash, reads }: SessionContext) {
  if (sessionId === null) return
  db.prepare(`
    UPDATE engine_session SET rulesHash = ?, reads = ? WHERE conversationId = ? AND engine = ? AND sessionId = ?
  `).run(rulesHash, JSON.stringify([...reads]), run.conversationId, run.engine, sessionId)
}

export function lookupVersion(db: Database.Database, target: LookupTarget): Version {
  const card = 'planId' in target
  const id = card ? target.planId : target.workspaceId
  const row = db.prepare<[string], { lookupVersion: number }>(
    `SELECT lookupVersion FROM ${card ? 'plan' : 'workspace'} WHERE id = ?`
  ).get(id)
  if (!row) throw new Error(card ? 'CORE_PLAN_NOT_FOUND' : 'CORE_WORKSPACE_NOT_FOUND')
  return { key: (card ? 'p:' : 'w:') + id, version: row.lookupVersion }
}

export function ownEdit<T>(db: Database.Database, target: LookupTarget | null, edit: () => T) {
  if (!target) return { result: edit(), change: undefined }
  const before = lookupVersion(db, target)
  const result = edit()
  return { result, change: { ...lookupVersion(db, target), before: before.version } }
}

export function advanceRead(reads: ReadVersions, change: (Version & { before: number }) | undefined) {
  if (change && reads.get(change.key) === change.before) reads.set(change.key, change.version)
}

type WorkspaceRow = {
  id: string; name: string; folder: string; hidden: number; status: string
  deadline: string | null; unfinished: number; lookupVersion: number
}
type CardRow = { planId: string; name: string; lookupVersion: number }

export function workspaceDirectory(db: Database.Database, reads: ReadVersions, defaultFolder: string | null) {
  const folders = new Set<string>()
  if (defaultFolder) folders.add(defaultFolder)
  const lines: string[] = []
  let heading = ''
  const stale = new Set(reads.keys())
  function append(group: string, entry: object, key: string, version: number) {
    stale.delete(key)
    const seen = reads.get(key)
    const read = seen === undefined ? 'no' : seen === version ? 'yes' : 'changed'
    if (group !== heading) {
      heading = group
      lines.push(heading)
    }
    lines.push(record({ ...entry, read }))
  }
  const workspaces = db.prepare<[], WorkspaceRow>(`
    SELECT w.id, w.name, w.folder, w.hidden, w.status, w.lookupVersion, max(i.due) AS deadline,
      count(i.id) FILTER (WHERE i.status <> 'done') AS unfinished
    FROM workspace w LEFT JOIN work_item i ON i.workspaceId = w.id
    GROUP BY w.seq ORDER BY w.pinned DESC, w.position DESC, w.seq DESC
  `)
  for (const { id, name, folder, hidden, status, deadline, unfinished, lookupVersion } of workspaces.iterate()) {
    if (defaultFolder) folders.add(folder)
    if (!hidden && status === 'active') {
      append('Active', { id, name, deadline: deadline ?? undefined, unfinished }, 'w:' + id, lookupVersion)
    } else {
      const group = !hidden ? 'Delivered' : status === 'delivered' ? 'Hidden and delivered' : 'Hidden'
      append(group, { id, name }, 'w:' + id, lookupVersion)
    }
  }
  if (!lines.length) lines.push('There are no Workspaces yet.')
  const plans = db.prepare<[], CardRow>(`
    SELECT id AS planId, json_extract(draft, '$.name') AS name, lookupVersion
    FROM plan WHERE workspaceId IS NULL AND status = 'open' AND replacedBy IS NULL ORDER BY seq
  `)
  for (const { planId, name, lookupVersion } of plans.iterate()) {
    append('Pending cards', { planId, name }, 'p:' + planId, lookupVersion)
  }
  for (const key of stale) reads.delete(key)
  return { directory: lines.join('\n'), folders: [...folders] }
}
