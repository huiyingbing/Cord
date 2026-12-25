import type Database from 'better-sqlite3'
import type { Run } from '../../contracts/conversation.js'
import type { CoreChange } from '../../contracts/core.js'
import type { EngineEvent } from '../../contracts/engine.js'

type OutputEvent = Exclude<EngineEvent, { type: 'turn_end' | 'error' }>

export function createEventStore(db: Database.Database) {
  const append = db.prepare('UPDATE message SET text = text || ? WHERE id = ?')
  const saveSession = db.prepare(`
    INSERT INTO engine_session (conversationId, engine, sessionId) VALUES (?, ?, ?)
    ON CONFLICT (conversationId, engine) DO UPDATE SET sessionId = excluded.sessionId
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

  function save(run: Run, event: OutputEvent): CoreChange | null {
    switch (event.type) {
      case 'session':
        rememberSession(run, event.sessionId)
        return { entity: 'run', id: run.id }
      case 'text_delta':
        append.run(event.text, run.replyMessageId)
        return { entity: 'message', id: run.replyMessageId }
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
    return { entity: 'run', id: run.id }
  }

  function claimApproval(runId: string, requestId: string): boolean {
    return db.prepare(`
      UPDATE approval SET request = NULL WHERE runId = ? AND requestId = ? AND request IS NOT NULL
    `).run(runId, requestId).changes === 1
  }

  return { save, claimApproval }
}
