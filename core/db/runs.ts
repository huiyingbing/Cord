import Database from 'better-sqlite3'
import { FileRef, type Conversation, type ConversationConfig, type Message, type Run } from '../../contracts/conversation.js'
import type { CoreChange, CoreDeps } from '../../contracts/core.js'
import type { EngineErrorKind, FollowUp } from '../../contracts/engine.js'
import type { WorkItem } from '../../contracts/workspace.js'
import { followUpPrompt } from '../assistant/instructions.js'
import { insertUsage } from '../data/usage.js'
import { assistantHandoff, messagePrompt, firstHandoff, firstPrompt, introduce, queueAssistantHandoff, switchHandoff } from '../handoff/materials.js'
import { artifactPath } from '../mcp/artifact.js'
import type { HandoffRequest } from '../mcp/server.js'
import { getWorkspaceRecord } from './workspace-record.js'
import { assistantId, ensureItemSession, getConversation, saveConversationMode } from './conversations.js'
import { insertAssistantMessage, insertNote } from './entries.js'
import { saveSessionContext, sessionContext, workspaceDirectory, type SessionContext } from './session-context.js'
import { currentApprovalMode, getDefaultFolder } from './settings.js'
import { getCustomInstructions, getMemory } from './user.js'
import { prepareLatestProgress, summaryOutdated, type SummaryJob } from './work-results.js'
import { getWorkspace, getWorkItemFolder, workspaceOf } from './workspace-data.js'

const fileRefs = FileRef.array()

type UserMessage = Extract<Message, { author: 'user' }>
type Input = Pick<UserMessage, 'id' | 'text'> & { files: string; refs: string }
type ModelConfig = Pick<ConversationConfig, 'engine' | 'model' | 'effort'>

export type QueuedMessages = { conversationId: string; afterSeq: number }

export interface Dispatch {
  run: Run
  workItemId: string | null
  approvalChanged: boolean
  effort: ModelConfig['effort']
  sessionId: string | null
  handoff: string | null
  prompt: string
  messageIds: string[]
  followUp?: { prompt: string; afterSeq: number }
}

export type Outcome =
  | { status: 'completed' | 'stopped' }
  | { status: 'failed'; errorKind: EngineErrorKind }

export function createRunStore(db: Database.Database, deps: CoreDeps) {
  const latestProgress = prepareLatestProgress(db)
  const latestProgressSeq = db.prepare<[string], { seq: number }>(
    'SELECT seq FROM progress WHERE workItemId = ? ORDER BY seq DESC LIMIT 1'
  )
  const active = db.prepare(`
    SELECT 1 FROM run WHERE conversationId = ? AND status IN ('running', 'stopping')
  `)
  const lastRun = db.prepare<[string], Pick<Run, 'engine' | 'status' | 'errorKind'> & { hasSession: number }>(
    'SELECT engine, status, errorKind, hasSession FROM run WHERE conversationId = ? ORDER BY seq DESC LIMIT 1'
  )
  const lastClaude = db.prepare<[string], Pick<Run, 'errorKind'>>(`
    SELECT errorKind FROM run WHERE conversationId = ? AND engine = 'claude_code'
      AND (hasSession OR status = 'completed' OR errorKind = 'context_too_long')
    ORDER BY seq DESC LIMIT 1
  `)
  const forgetSession = db.prepare('DELETE FROM engine_session WHERE conversationId = ? AND engine = ?')
  const insertTopic = db.prepare(`
    INSERT INTO run_topic (runId, sourceId) VALUES (?, ?) ON CONFLICT(sourceId, runId) DO NOTHING
  `)
  const insertInput = db.prepare('INSERT INTO run_input (runId, position, messageId) VALUES (?, ?, ?)')
  const readInputs = db.prepare<[string], Input>(`
    SELECT m.id, m.text, m.files, m.refs FROM run_input i JOIN message m ON m.id = i.messageId
    WHERE i.runId = ? ORDER BY i.position
  `)

  function readQueue(conversationId: string) {
    return db.prepare<[string], Input & { seq: number }>(`
      SELECT seq, id, text, files, refs FROM message WHERE conversationId = ? AND delivery = 'queued' ORDER BY seq
    `).all(conversationId)
  }

  function approvalFor(conversation: Conversation, engine: Run['engine']) {
    const sameEngine = engine === conversation.config.engine
    const approvalMode = currentApprovalMode(db, deps, engine, sameEngine ? conversation.config.approvalMode : undefined)
    const approvalChanged = sameEngine && approvalMode !== conversation.config.approvalMode
    if (approvalChanged) saveConversationMode(db, conversation, approvalMode)
    return { approvalMode, approvalChanged }
  }

  function createRun(
    conversation: Conversation, queued: Input[],
    { attempt = 1, previous = [], retryOf, config = conversation.config, handoff = null, followUp }: {
      attempt?: number; previous?: Input[]; retryOf?: string; config?: ModelConfig; handoff?: string | null
      followUp?: { prompt: string; afterSeq?: number }
    } = {}
  ): Dispatch {
    const { id: conversationId, workItemId } = conversation
    const { engine, model, effort } = config
    const newTopic = workItemId === null && attempt === 1 && handoff !== null
    let sourceIds: string[] = []
    let session = db.prepare<[string, string], { sessionId: string }>(
      'SELECT sessionId FROM engine_session WHERE conversationId = ? AND engine = ?'
    ).get(conversationId, engine)
    if (attempt === 1 && !followUp) {
      const last = lastRun.get(conversationId)
      const switched = last && last.engine !== engine
      const restart = engine === 'claude_code' && lastClaude.get(conversationId)?.errorKind === 'context_too_long'
      if (restart || (workItemId !== null && switched)) {
        forgetSession.run(conversationId, engine)
        session = undefined
      }
      const missed = last && last.status !== 'completed'
        && (!last.hasSession || last.errorKind === 'not_installed' || last.errorKind === 'not_logged_in' || last.errorKind === 'session_in_use')
      if (workItemId === null) {
        if (switched || missed || restart) {
          const context = assistantHandoff(db, conversationId, engine, handoff)
          handoff = context.handoff
          sourceIds = context.sourceIds
        }
      } else if (!last) {
        handoff ??= firstHandoff(db, workItemId)
      } else if (switched || missed || restart) {
        handoff ??= switchHandoff(db, workItemId, conversationId)
      }
    }
    const { approvalMode, approvalChanged } = approvalFor(conversation, engine)
    if (queued.length) {
      db.prepare("UPDATE message SET delivery = 'sent' WHERE conversationId = ? AND delivery = 'queued'")
        .run(conversationId)
    }
    const inputs = [...previous, ...queued]
    const run: Run = {
      id: deps.newId(), conversationId, engine, model, approvalMode, attempt, status: 'running', errorKind: null,
      userMessageIds: inputs.map(m => m.id), replyMessageId: deps.newId(), startedAt: deps.now(), endedAt: null
    }
    db.prepare(`
      INSERT INTO run (id, conversationId, engine, model, effort, approvalMode, attempt, status, startedAt, handoff, followUpPrompt)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)
    `).run(run.id, conversationId, engine, model, effort, approvalMode, attempt, run.startedAt, handoff, followUp?.prompt ?? null)
    if (retryOf) {
      db.prepare('INSERT INTO run_topic SELECT ?, sourceId FROM run_topic WHERE runId = ?').run(run.id, retryOf)
    } else {
      if (newTopic) sourceIds.push(run.id)
      for (const source of sourceIds) insertTopic.run(run.id, source)
    }
    inputs.forEach((m, position) => insertInput.run(run.id, position, m.id))
    const reply = db.prepare(`
      INSERT INTO message (id, conversationId, author, text, createdAt, runId)
      VALUES (?, ?, 'agent', '', ?, ?)
    `).run(run.replyMessageId, conversationId, run.startedAt, run.id)

    const prompts = inputs.map(input => messagePrompt(input))
    if (followUp) prompts.unshift(followUp.prompt)
    else if (workItemId !== null && !inputs.length) prompts.push(firstPrompt)
    return {
      run, workItemId, approvalChanged, effort, sessionId: session?.sessionId ?? null,
      handoff, prompt: prompts.join('\n\n'), messageIds: queued.map(m => m.id),
      followUp: followUp && { prompt: followUp.prompt, afterSeq: followUp.afterSeq ?? Number(reply.lastInsertRowid) }
    }
  }

  const startFollowUp = db.transaction(({ conversationId, engine, sessionId, commands }: FollowUp, afterSeq?: number) => {
    if (active.get(conversationId)) return null
    const last = lastRun.get(conversationId)
    if (last?.engine !== engine || last.status === 'failed' || last.status === 'interrupted') return null
    const config = db.prepare<[string, string, string], ModelConfig>(`
      SELECT r.engine, r.model, r.effort FROM engine_session s
      JOIN run r ON r.conversationId = s.conversationId AND r.engine = s.engine
      WHERE s.conversationId = ? AND s.engine = ? AND s.sessionId = ? AND (r.hasSession OR r.status = 'completed')
      ORDER BY r.seq DESC LIMIT 1
    `).get(conversationId, engine, sessionId)
    if (!config) return null
    const conversation = getConversation(db, conversationId)
    if (conversation.config.engine !== engine) return null
    const now = deps.now()
    const messageIds = commands.map(name => insertNote(db, deps, conversationId, deps.t('session.commandDone', { name }), now).id)
    const dispatch = createRun(conversation, [], { config, followUp: { prompt: followUpPrompt(commands), afterSeq } })
    return { ...dispatch, messageIds }
  })

  const restartSession = db.transaction((dispatch: Dispatch): Dispatch => {
    const { run, workItemId } = dispatch
    const { id, conversationId, engine } = run
    forgetSession.run(conversationId, engine)
    let handoff: string | null
    if (workItemId === null) {
      const context = assistantHandoff(db, conversationId, engine, null, id)
      handoff = context.handoff
      for (const source of context.sourceIds) insertTopic.run(id, source)
    } else {
      handoff = switchHandoff(db, workItemId, conversationId)
    }
    const { approvalMode, approvalChanged } = approvalFor(getConversation(db, conversationId), engine)
    db.prepare('UPDATE run SET hasSession = 0, handoff = ?, approvalMode = ? WHERE id = ?').run(handoff, approvalMode, id)
    return { ...dispatch, run: { ...run, approvalMode }, sessionId: null, handoff, approvalChanged }
  })

  const enter = db.transaction((workItemId: string) => {
    const changes: CoreChange[] = []
    const id = ensureItemSession(db, deps, workItemId, changes)
    const conversation = getConversation(db, id)
    const now = deps.now()
    const intro = introduce(db, deps, workItemId, id, changes, now)
    const workspaceId = workspaceOf(db, workItemId)
    changes.push(insertUsage(db, deps, now, {
      event: 'session_opened', first: !!intro, introduced: !!intro, upstream: intro?.upstream ?? false
    }, workspaceId, workItemId))
    if (!intro) return { conversation, changes, dispatch: null }
    changes.push(insertUsage(db, deps, now, {
      event: 'assistant_spoke_in_session', when: 'intro'
    }, workspaceId, workItemId))
    if (active.get(id)) throw new Error('CORE_CONVERSATION_BUSY')
    const dispatch = createRun(conversation, [], { handoff: intro.handoff })
    conversation.config.approvalMode = dispatch.run.approvalMode
    return { conversation, changes, dispatch }
  })

  function resolveRefs(workItemId: string | null, text: string, refs: FileRef[]) {
    const entries = fileRefs.parse(refs)
    if (!entries.length) return []
    if (workItemId === null) throw new Error('CORE_FILES_REQUIRE_WORK_ITEM')
    const folder = getWorkItemFolder(db, workItemId)
    let previousEnd = 0
    return entries.map(({ start, end, path }) => {
      if (start < previousEnd || end > text.length || end <= start + 1 || !['@', '＠'].includes(text.charAt(start))) {
        throw new Error('CORE_INVALID_FILE_REF')
      }
      previousEnd = end
      return { start, end, path: artifactPath(folder, path) }
    })
  }

  const send = db.transaction((conversationId: string, text: string, inputRefs: FileRef[] = [], assistantBusy = false) => {
    const conversation = getConversation(db, conversationId)
    const refs = resolveRefs(conversation.workItemId, text, inputRefs)
    const files = [...new Set(refs.map(ref => ref.path))]
    const message: UserMessage = {
      id: deps.newId(), author: 'user', conversationId, text, files, refs, createdAt: deps.now(), delivery: 'queued'
    }
    db.prepare(`
      INSERT INTO message (id, conversationId, author, text, files, refs, createdAt, delivery)
      VALUES (?, ?, 'user', ?, ?, ?, ?, 'queued')
    `).run(message.id, conversationId, text, JSON.stringify(files), JSON.stringify(refs), message.createdAt)
    if (active.get(conversationId)) return { message, dispatch: null }
    if (assistantBusy && conversation.kind === 'assistant') {
      return { message, dispatch: null, waitingForAssistant: { conversationId, afterSeq: 0 } }
    }
    const dispatch = createRun(conversation, readQueue(conversationId))
    message.delivery = 'sent'
    return { message, dispatch }
  })

  function dispatchQueued({ conversationId, afterSeq }: QueuedMessages) {
    const queued = readQueue(conversationId)
    return queued.some(m => m.seq > afterSeq) ? createRun(getConversation(db, conversationId), queued) : null
  }

  const nextHandoff = db.prepare<[], { seq: number; conversationId: string; handoff: string }>(`
    SELECT seq, conversationId, handoff FROM pending_handoff ORDER BY seq LIMIT 1
  `)
  const hasQueued = db.prepare("SELECT 1 FROM message WHERE conversationId = ? AND delivery = 'queued' LIMIT 1")
  const claimHandoff = db.transaction(() => {
    const pending = nextHandoff.get()
    if (!pending) return null
    const { seq, conversationId, handoff } = pending
    if (active.get(conversationId) || hasQueued.get(conversationId)) return null
    db.prepare('DELETE FROM pending_handoff WHERE seq = ?').run(seq)
    return createRun(getConversation(db, conversationId), [], { handoff })
  })

  const retry = db.transaction((runId: string) => {
    type Previous = ModelConfig & Pick<Run, 'conversationId' | 'attempt' | 'status'> & Pick<Dispatch, 'handoff'>
      & { followUpPrompt: string | null }
    const previous = db.prepare<[string], Previous>(`
      SELECT conversationId, attempt, status, engine, model, effort, handoff, followUpPrompt FROM run WHERE id = ?
    `).get(runId)
    if (!previous || (previous.status !== 'failed' && previous.status !== 'interrupted')) {
      throw new Error('CORE_RUN_NOT_RETRYABLE')
    }
    const { conversationId, attempt } = previous
    if (active.get(conversationId)) throw new Error('CORE_CONVERSATION_BUSY')
    const conversation = getConversation(db, conversationId)
    const retryConfig = conversation.config.engine === previous.engine ? conversation.config : previous
    return createRun(conversation, readQueue(conversationId), {
      attempt: attempt + 1, retryOf: runId, previous: readInputs.all(runId), config: retryConfig, handoff: previous.handoff,
      followUp: previous.followUpPrompt === null ? undefined : { prompt: previous.followUpPrompt }
    })
  })

  const clearApprovals = db.prepare('DELETE FROM approval WHERE runId = ?')
  const stopping = db.transaction((run: Run, question?: string) => {
    db.prepare("UPDATE run SET status = 'stopping' WHERE id = ? AND status = 'running'").run(run.id)
    clearApprovals.run(run.id)
    if (question !== undefined) {
      db.prepare(`
        UPDATE message SET text = text || CASE WHEN text = '' THEN '' ELSE char(10, 10) END || ?
        WHERE id = ?
      `).run(question, run.replyMessageId)
    }
  })

  function reportSignedOut(run: Run, workItemId: string, now: number): CoreChange | null {
    const main = assistantId(db)
    if (!main) return null
    const previous = db.prepare<[string], Pick<Run, 'engine' | 'errorKind'>>(
      'SELECT engine, errorKind FROM run WHERE conversationId = ? ORDER BY seq DESC LIMIT 1 OFFSET 1'
    ).get(run.conversationId)
    if (previous?.engine === run.engine && previous.errorKind === 'not_logged_in') return null
    const title = db.prepare('SELECT title FROM work_item WHERE id = ?').pluck().get(workItemId) as string
    const text = deps.t('assistant.signedOut', { engine: deps.t(`engine.${run.engine}`), title })
    return insertAssistantMessage(db, deps, main, text, now, run.engine)
  }

  const finish = db.transaction((
    dispatch: Dispatch, outcome: Outcome, autoRetry: boolean,
    { skipSummary, session, assistantBusy }: { skipSummary?: boolean; session?: SessionContext; assistantBusy?: boolean } = {}
  ) => {
    const { run, workItemId, effort } = dispatch
    const { conversationId, id } = run
    const errorKind = outcome.status === 'failed' ? outcome.errorKind : null
    const endedAt = deps.now()
    const finished: Run = { ...run, status: outcome.status, errorKind, endedAt }
    db.prepare(`
      UPDATE run SET status = @status, errorKind = @errorKind, endedAt = @endedAt,
        steps = CASE WHEN @status = 'completed' THEN '[]' ELSE steps END
      WHERE id = @id
    `).run(finished)
    clearApprovals.run(id)
    let next: Dispatch | null = null
    let waitingForAssistant: QueuedMessages | undefined
    if (autoRetry) {
      next = createRun(getConversation(db, conversationId), [], {
        attempt: run.attempt + 1, retryOf: id, previous: readInputs.all(id), handoff: dispatch.handoff,
        config: { engine: run.engine, model: run.model, effort }, followUp: dispatch.followUp
      })
    } else if (outcome.status === 'completed') {
      if (session) saveSessionContext(db, run, session)
      const queue = { conversationId, afterSeq: dispatch.followUp?.afterSeq ?? 0 }
      if (workItemId === null && assistantBusy) waitingForAssistant = queue
      else next = dispatchQueued(queue)
    }
    const usage = errorKind === null ? null : insertUsage(db, deps, endedAt, {
      event: 'engine_error', engine: run.engine, kind: errorKind, interrupted: !autoRetry
    }, workItemId === null ? null : workspaceOf(db, workItemId), workItemId)
    const notice = errorKind === 'not_logged_in' && workItemId !== null
      ? reportSignedOut(run, workItemId, endedAt) : null
    const summary = workItemId !== null && outcome.status === 'completed' && !skipSummary
      ? { run: finished, workItemId, progressSeq: latestProgressSeq.get(workItemId)?.seq ?? 0 }
      : null
    return { finished, next, usage, notice, summary, waitingForAssistant }
  })

  const recover = db.transaction(() => {
    db.exec("DELETE FROM approval WHERE runId IN (SELECT id FROM run WHERE status IN ('running', 'stopping'))")
    db.prepare("UPDATE run SET status = 'interrupted', endedAt = ? WHERE status IN ('running', 'stopping')")
      .run(deps.now())
  })

  function userContext() {
    return { customInstructions: getCustomInstructions(db), memory: getMemory(db).text }
  }

  return {
    hasActiveRun: (conversationId: string) => !!active.get(conversationId),
    hasSession: (id: string) => !!db.prepare('SELECT 1 FROM conversation WHERE id = ?').get(id),
    summaryContext: db.transaction((job: SummaryJob) => {
      if (summaryOutdated(db, job)) return null
      const { run, workItemId } = job
      const item = db.prepare<[string], Pick<WorkItem, 'title' | 'description'>>(
        'SELECT title, description FROM work_item WHERE id = ?'
      ).get(workItemId)
      if (!item) return null
      const messages = db.prepare<[string, string], { author: string; text: string }>(`
        SELECT author, text FROM message WHERE conversationId = ?
          AND seq <= (SELECT seq FROM message WHERE id = ?)
          AND (author = 'agent' OR delivery = 'sent') ORDER BY seq DESC LIMIT 10
      `).all(run.conversationId, run.replyMessageId).reverse()
      const progress = latestProgress.get(workItemId)
      const currentProgress = progress && { text: progress.text }
      const { config } = getConversation(db, assistantId(db) ?? run.conversationId)
      return { customInstructions: getCustomInstructions(db), memory: '', config, item, messages, currentProgress }
    }),
    context: db.transaction(({ run, workItemId, sessionId }: Dispatch) => {
      const user = userContext()
      const session = sessionContext(db, run, sessionId, workItemId === null)
      if (workItemId !== null) {
        const workspaceId = workspaceOf(db, workItemId)
        const view = getWorkspace(db, workspaceId)
        const workspaceRecord = getWorkspaceRecord(db, workspaceId).text
        return { ...user, session, item: { workspaceId, workItemId, view }, folders: [view.workspace.folder], workspaceRecord }
      }
      const directory = workspaceDirectory(db, session.reads, getDefaultFolder(db))
      return { ...user, session, item: null, ...directory, workspaceRecord: '' }
    }),
    enter: enter.immediate,
    queueHandoff: db.transaction((run: Run, workItemId: string, input: HandoffRequest) =>
      queueAssistantHandoff(db, deps, run, workItemId, input, readInputs.all(run.id))
    ).immediate,
    dispatchHandoff() {
      try {
        return claimHandoff.immediate()
      } catch (error) {
        if (error instanceof Database.SqliteError) return null
        throw error
      }
    },
    send: send.immediate,
    startFollowUp: startFollowUp.immediate,
    dispatchQueued: db.transaction(dispatchQueued).immediate,
    retry: retry.immediate,
    restartSession: restartSession.immediate,
    finish: finish.immediate,
    stopping: stopping.immediate,
    recover: recover.immediate,
    withdraw(messageId: string) {
      return db.prepare<[string], { conversationId: string }>(
        "DELETE FROM message WHERE id = ? AND delivery = 'queued' RETURNING conversationId"
      ).get(messageId)
    }
  }
}
