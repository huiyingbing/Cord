import type Database from 'better-sqlite3'
import { workspaceNameKey } from '../../contracts/workspace.js'

type Target = { id: string; workspaceId: string | null; status: string; record: string }

export function latestPlan(db: Database.Database, id: string): Target {
  const plan = db.prepare<[string], Target>(`
    WITH RECURSIVE chain(id, replacedBy) AS (
      SELECT id, replacedBy FROM plan WHERE id = ?
      UNION
      SELECT p.id, p.replacedBy FROM plan p JOIN chain c ON p.id = c.replacedBy
    )
    SELECT p.id, p.workspaceId, p.status, p.record FROM plan p
    JOIN chain c ON p.id = c.id WHERE c.replacedBy IS NULL
  `).get(id)
  if (!plan) throw new Error('CORE_PLAN_NOT_FOUND')
  return plan
}

type Card = { id: string; name: string; draftName: string; record: string }

const names = "json_extract(proposed, '$.name') AS name, json_extract(draft, '$.name') AS draftName"

function replace<T extends Card>(db: Database.Database, cards: T[], next: Target) {
  if (!cards.length) return
  const expire = db.prepare("UPDATE plan SET replacedBy = ?, record = '' WHERE id = ?")
  let source: T | undefined
  for (const card of cards) {
    if (card.record) source = card
    expire.run(next.id, card.id)
  }
  if (next.status === 'open' && !next.record && source) {
    db.prepare('UPDATE plan SET record = ? WHERE id = ?').run(source.record, next.id)
    next.record = source.record
    return source
  }
}

export class PlanHasWorkspaceError extends Error {
  constructor(readonly workspaceId: string | null) {
    super('CORE_PLAN_HAS_WORKSPACE')
  }
}

export function replacePendingPlans(
  db: Database.Database, conversationId: string, id: string, name: string, record: string, replaces?: string
) {
  const target = replaces ? latestPlan(db, replaces) : null
  if (target && (target.workspaceId !== null || target.status !== 'open')) throw new PlanHasWorkspaceError(target.workspaceId)
  const key = workspaceNameKey(name)
  const cards = db.prepare<[string, string], Card & { lookupVersion: number }>(`
    SELECT id, ${names}, record, lookupVersion FROM plan
    WHERE conversationId = ? AND workspaceId IS NULL AND status = 'open' AND replacedBy IS NULL AND id <> ?
    ORDER BY seq
  `).all(conversationId, id).filter(card => card.id === target?.id ||
    workspaceNameKey(card.name) === key || workspaceNameKey(card.draftName) === key)
  if (target && !cards.some(card => card.id === target.id)) throw new Error('CORE_PLAN_NOT_FOUND')
  const source = replace(db, cards, { id, status: 'open', workspaceId: null, record })
  return {
    expired: cards.map(card => card.id),
    inherited: source && { key: 'p:' + source.id, version: source.lookupVersion }
  }
}

export function migratePlanReplacements(db: Database.Database) {
  db.exec('ALTER TABLE plan ADD COLUMN replacedBy TEXT REFERENCES plan(id)')
  const rows = db.prepare<[], Card & Target & { conversationId: string }>(`
    SELECT id, conversationId, workspaceId, status, ${names}, record FROM plan
    WHERE (status = 'open' AND workspaceId IS NULL)
       OR (status = 'applied' AND proposedEfforts IS NULL
           AND (proposedCount = json_array_length(proposed, '$.items')
             OR (proposedCount IS NULL AND (workspaceId IS NULL OR (
               appliedAt = (SELECT createdAt FROM workspace WHERE id = plan.workspaceId)
               AND NOT EXISTS (SELECT 1 FROM plan earlier WHERE earlier.workspaceId = plan.workspaceId
                               AND earlier.status = 'applied' AND earlier.seq < plan.seq)
             )))))
    ORDER BY conversationId, seq
  `).all()
  const pending = new Map<string, Set<Card>>()
  let conversationId: string | undefined
  for (const row of rows) {
    if (conversationId !== row.conversationId) {
      pending.clear()
      conversationId = row.conversationId
    }
    const key = workspaceNameKey(row.name)
    const matches = pending.get(key)
    if (matches) {
      replace(db, [...matches], row)
      for (const card of matches) {
        pending.get(workspaceNameKey(card.name))?.delete(card)
        pending.get(workspaceNameKey(card.draftName))?.delete(card)
      }
    }
    if (row.status !== 'open') continue
    for (const alias of [key, workspaceNameKey(row.draftName)]) {
      if (!pending.has(alias)) pending.set(alias, new Set())
      pending.get(alias)!.add(row)
    }
  }
}
