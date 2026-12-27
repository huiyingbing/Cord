import type Database from 'better-sqlite3'
import type { Message } from '../../contracts/conversation.js'
import type { CoreDeps } from '../../contracts/core.js'
import type { EngineId } from '../../contracts/engine.js'
import type { Activity, WorkItem } from '../../contracts/workspace.js'

export function insertNote(
  db: Database.Database, deps: CoreDeps, conversationId: string, text: string, now: number,
  kind: Extract<Message, { author: 'note' }>['kind'] = 'event'
) {
  const id = deps.newId()
  db.prepare(`
    INSERT INTO message (id, conversationId, author, kind, text, createdAt) VALUES (?, ?, 'note', ?, ?, ?)
  `).run(id, conversationId, kind, text, now)
  return { entity: 'message', id, conversationId } as const
}

export function insertAssistantMessage(
  db: Database.Database, deps: CoreDeps, conversationId: string, text: string, now: number, signedOut: EngineId | null = null
) {
  const id = deps.newId()
  db.prepare(`
    INSERT INTO message (id, conversationId, author, text, createdAt, signedOut) VALUES (?, ?, 'assistant', ?, ?, ?)
  `).run(id, conversationId, text, now, signedOut)
  return { entity: 'message', id, conversationId } as const
}

export function insertActivity(
  db: Database.Database, deps: CoreDeps, target: string | Pick<WorkItem, 'id' | 'workspaceId'>,
  actor: Activity['actor'], text: string, now: number
) {
  const workspaceId = typeof target === 'string' ? target : target.workspaceId
  const workItemId = typeof target === 'string' ? null : target.id
  const id = deps.newId()
  db.prepare(`
    INSERT INTO activity (id, workspaceId, workItemId, actor, text, createdAt) VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, workspaceId, workItemId, actor, text, now)
  return { entity: 'activity', id } as const
}
