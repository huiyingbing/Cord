import type Database from 'better-sqlite3'
import type { CoreChange, CoreDeps } from '../../contracts/core.js'
import type { EngineId } from '../../contracts/engine.js'
import type { Translate } from '../../contracts/i18n.js'
import type { WorkspaceRecord } from '../../contracts/workspace.js'
import { authorNames, recordDate } from '../data/signatures.js'
import { keepAdded } from './note-text.js'
import { latestPlan } from './plan-replacement.js'
import { ownEdit, type LookupTarget } from './session-context.js'

type Author = EngineId | 'assistant'

export function signature(t: Translate, author: Author, title: string | null, at: number) {
  const date = recordDate(at)
  const who = authorNames[author]
  return title === null ? t('record.signatureNoItem', { who, date }) : t('record.signature', { who, title, date })
}

export function finishRecordMigration(db: Database.Database, t: Translate) {
  type Entry = { text: string; author: EngineId | 'user'; title: string | null; createdAt: number }
  db.transaction(() => {
    const pending = db.prepare<[], { workspaceId: string; pendingSignatures: string }>(
      'SELECT workspaceId, pendingSignatures FROM workspace_record WHERE pendingSignatures IS NOT NULL'
    )
    const save = db.prepare('UPDATE workspace_record SET text = ?, pendingSignatures = NULL WHERE workspaceId = ?')
    for (const row of pending.all()) {
      const entries: Entry[] = JSON.parse(row.pendingSignatures)
      const text = entries.map(({ text, author, title, createdAt }) =>
        author === 'user' ? text : text + signature(t, author, title, createdAt)).join('\n')
      save.run(text, row.workspaceId)
    }
  }).immediate()
}

export function getWorkspaceRecord(db: Database.Database, id: string): WorkspaceRecord {
  const row = db.prepare<[string], WorkspaceRecord>(`
    SELECT w.id AS workspaceId, coalesce(r.text, '') AS text, r.updatedAt
    FROM workspace w LEFT JOIN workspace_record r ON r.workspaceId = w.id WHERE w.id = ?
  `).get(id)
  if (!row) throw new Error('CORE_WORKSPACE_NOT_FOUND')
  return row
}

export function saveWorkspaceRecord(db: Database.Database, workspaceId: string, text: string, updatedAt: number) {
  const row = db.prepare<[string, number, string], WorkspaceRecord>(`
    INSERT INTO workspace_record (text, updatedAt, workspaceId)
    SELECT ?, ?, id FROM workspace WHERE id = ?
    ON CONFLICT(workspaceId) DO UPDATE SET text = excluded.text, updatedAt = excluded.updatedAt
    RETURNING workspaceId, text, updatedAt
  `).get(text, updatedAt, workspaceId)
  if (!row) throw new Error('CORE_WORKSPACE_NOT_FOUND')
  return row
}

export function createRecordStore(db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void) {
  function add(target: LookupTarget, text: string, author: Author, itemId: string | null) {
    const changed = db.transaction(() => {
      let workspaceId: string
      const now = deps.now()
      if ('planId' in target) {
        const plan = latestPlan(db, target.planId)
        if (plan.workspaceId === null && plan.status !== 'open') throw new Error('CORE_PLAN_NOT_FOUND')
        if (plan.workspaceId === null) {
          return ownEdit(db, { planId: plan.id }, () => {
            db.prepare('UPDATE plan SET record = ? WHERE id = ?').run(append(plan.record, null), plan.id)
            return null
          })
        }
        workspaceId = plan.workspaceId
      } else {
        workspaceId = target.workspaceId
      }
      function append(previous: string, title: string | null) {
        return (previous ? previous + '\n' : '') + text + signature(deps.t, author, title, now)
      }
      const previous = getWorkspaceRecord(db, workspaceId).text
      const title = itemId === null ? null : db.prepare(
        'SELECT title FROM work_item WHERE id = ? AND workspaceId = ?'
      ).pluck().get(itemId, workspaceId) as string | undefined
      if (title === undefined) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
      return ownEdit(db, author === 'assistant' ? { workspaceId } : null, () => {
        saveWorkspaceRecord(db, workspaceId, append(previous, title), now)
        return workspaceId
      })
    }).immediate()
    if (changed.result !== null) notify({ entity: 'workspace_record', id: changed.result })
    return changed.change
  }

  const api = {
    getWorkspaceRecord: (id: string) => getWorkspaceRecord(db, id),
    setWorkspaceRecord(id: string, text: string, base?: string) {
      const row = db.transaction(() => {
        const merged = keepAdded(text, base, getWorkspaceRecord(db, id).text)
        return saveWorkspaceRecord(db, id, merged, deps.now())
      }).immediate()
      notify({ entity: 'workspace_record', id })
      return row
    }
  }
  return { api, add }
}
