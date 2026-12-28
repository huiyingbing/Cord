import type Database from 'better-sqlite3'
import { Conversation, ConversationConfig, ConversationView } from '../../contracts/conversation.js'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import type { EngineId } from '../../contracts/engine.js'
import { ItemActivity, type WorkItem } from '../../contracts/workspace.js'
import type { OverviewUpdates } from '../reminders/overview.js'
import { readFileChange } from './file-changes.js'
import { listArtifacts, listSentQuestions } from './work-results.js'
import { currentApprovalMode, writeWorkDefault, type ApprovalUpdates } from './settings.js'
import { listPlans } from './workspace-data.js'

type ConversationApi = Pick<CoreApi, 'getAssistantConversation' | 'openAssistantConversation' | 'openWorkItemConversation'
  | 'updateConversationConfig' | 'getConversationView' | 'getFileChange' | 'listItemActivity'>

export function getConversation(db: Database.Database, id: string): Conversation {
  type Row = { config: string; workItemId: string | null } & ConversationConfig
  const row = db.prepare<[string], Row>(`
    SELECT c.*, w.engine, w.model, w.effort, w.approvalMode FROM conversation c
    LEFT JOIN work_item w ON w.id = c.workItemId WHERE c.id = ?
  `).get(id)
  if (!row) throw new Error('CORE_CONVERSATION_NOT_FOUND')
  const { engine, model, effort, approvalMode } = row
  const config = row.workItemId === null ? JSON.parse(row.config) : { engine, model, effort, approvalMode }
  return Conversation.parse({ ...row, config })
}

export function nativeApprovalMode(deps: CoreDeps, engine: EngineId) {
  return deps.engineContext().find(context => context.engine === engine)?.defaultApprovalMode ?? 'default'
}

export function assistantId(db: Database.Database) {
  return db.prepare("SELECT id FROM conversation WHERE kind = 'assistant'").pluck().get() as string | undefined
}

export function saveConversationMode(db: Database.Database, conversation: Conversation, mode: string) {
  if (conversation.workItemId === null) {
    db.prepare("UPDATE conversation SET config = json_set(config, '$.approvalMode', ?) WHERE id = ?").run(mode, conversation.id)
  } else {
    db.prepare('UPDATE work_item SET approvalMode = ? WHERE id = ?').run(mode, conversation.workItemId)
  }
}

export function ensureItemSession(db: Database.Database, deps: CoreDeps, workItemId: string, changes: CoreChange[]) {
  const item = db.prepare<[string], { sessionId: string | null }>(`
    SELECT c.id AS sessionId FROM work_item w
    LEFT JOIN conversation c ON c.workItemId = w.id WHERE w.id = ?
  `).get(workItemId)
  if (!item) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
  if (item.sessionId) return item.sessionId
  const id = deps.newId()
  db.prepare(`
    INSERT INTO conversation (id, kind, workItemId, config, createdAt) VALUES (?, 'work_item', ?, '{}', ?)
  `).run(id, workItemId, deps.now())
  changes.push({ entity: 'conversation', id })
  return id
}

export function syncItemSession(
  db: Database.Database, changes: CoreChange[], before: WorkItem, after: Pick<WorkItem, 'engine' | 'model'>
) {
  if (before.engine === after.engine && before.model === after.model) return
  const id = db.prepare('SELECT id FROM conversation WHERE workItemId = ?').pluck().get(before.id) as string | undefined
  if (!id) return
  changes.push({ entity: 'conversation', id })
  return id
}

export function createConversationApi(
  db: Database.Database,
  deps: CoreDeps,
  notify: (change: CoreChange) => void,
  overview: OverviewUpdates,
  approvals: ApprovalUpdates
): ConversationApi {
  const open = db.transaction((defaults: ConversationConfig) => {
    const existing = assistantId(db)
    if (existing) return { conversation: getConversation(db, existing), created: false }
    const conversation = Conversation.parse({
      id: deps.newId(), kind: 'assistant', workItemId: null, createdAt: deps.now(),
      config: { ...defaults, approvalMode: currentApprovalMode(db, deps, defaults.engine) }
    })
    db.prepare('INSERT INTO conversation (id, kind, config, createdAt) VALUES (?, ?, ?, ?)')
      .run(conversation.id, conversation.kind, JSON.stringify(conversation.config), conversation.createdAt)
    return { conversation, created: true }
  })

  const openItem = db.transaction((id: string, changes: CoreChange[]) => {
    return getConversation(db, ensureItemSession(db, deps, id, changes))
  })

  const update = db.transaction((id: string, patch: Partial<ConversationConfig>, changes: CoreChange[]) => {
    const conversation = getConversation(db, id)
    const before = conversation.config
    const config = ConversationConfig.parse({ ...before, ...patch })
    const { engine, model, effort } = config
    const switched = engine !== before.engine
    const sharedMode = !switched && patch.approvalMode !== undefined
      ? writeWorkDefault(db, deps, approvals, engine, { approvalMode: config.approvalMode })
      : undefined
    if (switched) config.approvalMode = currentApprovalMode(db, deps, engine)
    else if (sharedMode !== undefined) config.approvalMode = sharedMode
    let workspaceId: string | undefined
    if (switched || model !== before.model || effort !== before.effort) {
      if (conversation.workItemId === null) {
        db.prepare('UPDATE conversation SET config = ? WHERE id = ?').run(JSON.stringify(config), id)
      } else {
        db.prepare('UPDATE work_item SET engine = ?, model = ?, effort = ?, approvalMode = ? WHERE id = ?')
          .run(engine, model, effort, config.approvalMode, conversation.workItemId)
        changes.push({ entity: 'work_item', id: conversation.workItemId }, { entity: 'plan', id: null })
        workspaceId = overview.invalidateItem(conversation.workItemId)
      }
    }
    return { conversation: { ...conversation, config }, workspaceId, sharedMode }
  })

  const view = db.transaction((id: string) => {
    const conversation = getConversation(db, id)
    const messages = db.prepare<[string], { author: string; files: string; refs: string; signedOut: string | null }>(`
      SELECT m.*, r.engine FROM message m LEFT JOIN run r ON r.id = m.runId
      WHERE m.conversationId = ? ORDER BY m.seq
    `).all(id).map(({ signedOut, ...row }) => {
      if (row.author === 'user') return { ...row, files: JSON.parse(row.files), refs: JSON.parse(row.refs) }
      return signedOut === null ? row : { ...row, signedOut }
    })
    const runs = db.prepare<[string], { userMessageIds: string }>(`
      SELECT r.id, r.conversationId, r.engine, r.model, r.approvalMode, r.attempt, r.status, r.errorKind,
        r.startedAt, r.endedAt, m.id AS replyMessageId,
        (SELECT json_group_array(messageId ORDER BY position) FROM run_input WHERE runId = r.id) AS userMessageIds
      FROM run r JOIN message m ON m.runId = r.id
      WHERE r.conversationId = ? ORDER BY r.seq
    `).all(id).map(row => ({ ...row, userMessageIds: JSON.parse(row.userMessageIds) }))
    const tools = db.prepare(`
      SELECT t.* FROM run_tool t JOIN run r ON r.id = t.runId
      WHERE r.conversationId = ? ORDER BY t.rowid
    `).all(id)
    const changedFiles = db.prepare(`
      SELECT f.runId, f.path, f.fromPath AS "from", f.kind, f.added, f.removed
      FROM run r JOIN file_change f ON f.runId = r.id
      WHERE r.conversationId = ? ORDER BY r.seq, f.seq
    `).all(id)
    const steps = db.prepare('SELECT steps FROM run WHERE conversationId = ? ORDER BY seq DESC LIMIT 1')
      .pluck().get(id) as string | undefined
    const pendingApprovals = db.prepare<[string], { runId: string; request: string }>(`
      SELECT a.runId, a.request FROM approval a JOIN run r ON r.id = a.runId
      WHERE r.conversationId = ? AND a.request IS NOT NULL ORDER BY a.rowid
    `).all(id).map(row => ({ runId: row.runId, request: JSON.parse(row.request) }))
    return ConversationView.parse({
      conversation, messages, runs, tools, changedFiles, steps: JSON.parse(steps ?? '[]'), pendingApprovals, plans: listPlans(db, id),
      artifacts: conversation.workItemId === null ? [] : listArtifacts(db, conversation.workItemId),
      sentQuestions: conversation.kind === 'assistant' ? listSentQuestions(db, id) : [],
      reminders: conversation.kind === 'assistant' ? db.prepare('SELECT * FROM reminder ORDER BY seq').all() : []
    })
  })

  const activity = db.prepare<[], { workItemId: string; running: number; waiting: number; news: number }>(`
    SELECT c.workItemId,
      EXISTS (SELECT 1 FROM run r WHERE r.conversationId = c.id AND r.status IN ('running', 'stopping')) AS running,
      EXISTS (SELECT 1 FROM run r JOIN approval a ON a.runId = r.id
        WHERE r.conversationId = c.id AND a.request IS NOT NULL) AS waiting,
      (SELECT count(*) FROM run r WHERE r.conversationId = c.id AND (r.status = 'completed'
        OR (r.status IN ('failed', 'interrupted') AND coalesce((SELECT n.attempt FROM run n
          WHERE n.conversationId = c.id AND n.seq > r.seq ORDER BY n.seq LIMIT 1), 1) = 1)))
        + (SELECT count(*) FROM message m WHERE m.conversationId = c.id AND m.author = 'assistant') AS news
    FROM conversation c WHERE c.workItemId IS NOT NULL ORDER BY c.rowid
  `)

  return {
    listItemActivity: () => ItemActivity.array().parse(
      activity.all().map(row => ({ ...row, running: row.running === 1, waiting: row.waiting === 1 }))
    ),
    getAssistantConversation() {
      const id = assistantId(db)
      return id ? getConversation(db, id) : null
    },
    openAssistantConversation(defaults) {
      const { conversation, created } = open.immediate(defaults)
      if (created) notify({ entity: 'conversation', id: conversation.id })
      return conversation
    },
    openWorkItemConversation(id) {
      const changes: CoreChange[] = []
      const conversation = openItem.immediate(id, changes)
      changes.forEach(notify)
      return conversation
    },
    updateConversationConfig(id, patch) {
      const changes: CoreChange[] = []
      const { conversation, workspaceId, sharedMode } = update.immediate(id, patch, changes)
      if (sharedMode !== undefined) approvals.committed(conversation.config.engine, sharedMode)
      if (workspaceId) changes.push(overview.enqueue(workspaceId))
      changes.forEach(notify)
      if (sharedMode === undefined) notify({ entity: 'conversation', id })
      return conversation
    },
    getConversationView: view,
    getFileChange: (runId, path) => readFileChange(db, runId, path)
  }
}
