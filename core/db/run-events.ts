import type Database from 'better-sqlite3'
import type { Run } from '../../contracts/conversation.js'
import type { CoreChange } from '../../contracts/core.js'
import type { EngineEvent } from '../../contracts/engine.js'
import type { SessionContext } from './session-context.js'
import { createFileChangeWriter } from './file-changes.js'

type OutputEvent = Exclude<EngineEvent, { type: 'turn_end' | 'error' | 'session_lost' | 'text_delta' }>

export function runChange({ id, conversationId }: Run): CoreChange {
  return { entity: 'run', id, conversationId }
}

export function createEventStore(db: Database.Database) {
  const saveFiles = createFileChangeWriter(db)
  const saveSteps = db.prepare('UPDATE run SET steps = ? WHERE id = ?')
  const append = db.prepare('UPDATE message SET text = text || ? WHERE id = ?')
  function appendText({ replyMessageId: id, conversationId }: Run, at: number, text: string): CoreChange | null {
    if (!append.run(text, id).changes) return null
    return { entity: 'message', id, conversationId, append: { at, text } }
  }
  const clearReads = db.prepare("UPDATE engine_session SET reads = '[]' WHERE conversationId = ? AND engine = ?")
  const saveSession = db.prepare(`
    INSERT INTO engine_session (conversationId, engine, sessionId) VALUES (?, ?, ?)
    ON CONFLICT (conversationId, engine) DO UPDATE SET sessionId = excluded.sessionId, rulesHash = NULL, reads = '[]'
    WHERE engine_session.sessionId <> excluded.sessionId
  `)
  const rememberSession = db.transaction((run: Run, sessionId: string) => {
    saveSession.run(run.conversationId, run.engine, sessionId)
    db.prepare('UPDATE run SET hasSession = 1 WHERE id = ?').run(run.id)
  })
  const startTool = db.prepare(`
    INSERT INTO run_tool (runId, toolCallId, name, summary, status) VALUES (?, ?, ?, ?, 'running')
    ON CONFLICT (runId, toolCallId) DO NOTHING
  `)
  const endTool = db.prepare('UPDATE run_tool SET status = ? WHERE runId = ? AND toolCallId = ?')
  const requestApproval = db.prepare(`
    INSERT INTO approval (runId, requestId, request) VALUES (?, ?, ?)
    ON CONFLICT (runId, requestId) DO NOTHING
  `)

  function save(run: Run, session: SessionContext, event: OutputEvent): CoreChange | null {
    switch (event.type) {
      case 'file_changes':
        saveFiles(run.id, event.changes)
        break
      case 'steps':
        saveSteps.run(JSON.stringify(event.steps), run.id)
        break
      case 'session':
        rememberSession(run, event.sessionId)
        if (session.sessionId !== null && session.sessionId !== event.sessionId) session.reads.clear()
        session.sessionId = event.sessionId
        break
      case 'compacted':
        clearReads.run(run.conversationId, run.engine)
        session.reads.clear()
        return null
      case 'tool_start':
        startTool.run(run.id, event.toolCallId, event.name, event.summary)
        break
      case 'tool_end':
        endTool.run(event.ok ? 'ok' : 'failed', run.id, event.toolCallId)
        break
      case 'approval_request':
        requestApproval.run(run.id, event.request.requestId, JSON.stringify(event.request))
        break
      case 'rate_limit':
      case 'usage':
        return null
    }
    return runChange(run)
  }

  function claimApproval(runId: string, requestId: string): boolean {
    return db.prepare(`
      UPDATE approval SET request = NULL WHERE runId = ? AND requestId = ? AND request IS NOT NULL
    `).run(runId, requestId).changes === 1
  }

  return { save, appendText, claimApproval }
}
