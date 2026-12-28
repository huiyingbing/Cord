import { basename } from 'node:path'
import type Database from 'better-sqlite3'
import type { Run } from '../../contracts/conversation.js'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import { Artifact, Progress, SentQuestion } from '../../contracts/workspace.js'
import { insertUsage } from '../data/usage.js'
import { artifactPath } from '../mcp/artifact.js'
import { nonBlank } from '../mcp/proposal.js'
import type { OverviewUpdates } from '../reminders/overview.js'
import { insertNote } from './entries.js'
import { getWorkItemFolder } from './workspace-data.js'

export function listProgress(db: Database.Database, workItemId: string): Progress[] {
  return Progress.array().parse(db.prepare('SELECT * FROM progress WHERE workItemId = ? ORDER BY seq').all(workItemId))
}

export function prepareLatestProgress(db: Database.Database) {
  return db.prepare<[string], Pick<Progress, 'text' | 'author'>>(
    'SELECT text, author FROM progress WHERE workItemId = ? ORDER BY seq DESC LIMIT 1'
  )
}

export function listArtifacts(db: Database.Database, workItemId: string): Artifact[] {
  return Artifact.array().parse(db.prepare('SELECT * FROM artifact WHERE workItemId = ? ORDER BY seq').all(workItemId))
}

export function listSentQuestions(db: Database.Database, conversationId: string): SentQuestion[] {
  return SentQuestion.array().parse(db.prepare(`
    SELECT q.* FROM sent_question q JOIN run r ON r.id = q.runId WHERE r.conversationId = ? ORDER BY q.seq
  `).all(conversationId))
}

function insertProgress(db: Database.Database, entry: Progress) {
  const result = db.prepare(`
    INSERT INTO progress (id, workItemId, text, author, sourceMessageId, createdAt)
    SELECT @id, id, @text, @author, @sourceMessageId, @createdAt FROM work_item WHERE id = @workItemId
  `).run(entry)
  if (!result.changes) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
}

type ProgressSource = { run: Run; workItemId: string }
export type SummaryJob = ProgressSource & { progressSeq: number }

export function summaryOutdated(db: Database.Database, { workItemId, progressSeq }: SummaryJob) {
  return !!db.prepare(`
    SELECT 1 FROM progress WHERE workItemId = ? AND seq > ? AND author <> 'assistant' LIMIT 1
  `).get(workItemId, progressSeq)
}

export function createProgressWriter(
  db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void, overview: OverviewUpdates
) {
  const save = db.transaction((source: ProgressSource | SummaryJob, text: string) => {
    const { run, workItemId } = source
    const summary = 'progressSeq' in source
    if (summary && summaryOutdated(db, source)) return null
    const now = deps.now()
    insertProgress(db, {
      id: deps.newId(), workItemId, text, author: summary ? 'assistant' : run.engine,
      sourceMessageId: run.userMessageIds.at(-1) ?? null, createdAt: now
    })
    const note = insertNote(db, deps, run.conversationId, deps.t('session.progressUpdated', { text }), now)
    const workspaceId = overview.invalidateItem(workItemId)
    const usage = insertUsage(db, deps, now, {
      event: 'progress_updated', by: summary ? 'assistant' : 'agent'
    }, workspaceId, workItemId)
    return { note, workspaceId, usage }
  })

  return (source: ProgressSource | SummaryJob, text: string) => {
    const saved = save.immediate(source, text)
    if (!saved) return
    const { note, workspaceId, usage } = saved
    notify(overview.enqueue(workspaceId))
    notify({ entity: 'work_item', id: source.workItemId })
    notify(note)
    notify(usage)
  }
}

export function createResultStore(
  db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void, overview: OverviewUpdates
) {
  const saveProgress = db.transaction((entry: Progress) => {
    insertProgress(db, entry)
    const workspaceId = overview.invalidateItem(entry.workItemId)
    const usage = insertUsage(db, deps, entry.createdAt, { event: 'record_corrected' }, workspaceId, entry.workItemId)
    return { workspaceId, usage }
  })
  const api: Pick<CoreApi, 'listArtifacts' | 'listProgress' | 'writeProgress'> = {
    listArtifacts: id => listArtifacts(db, id),
    listProgress: id => listProgress(db, id),
    writeProgress(workItemId, input) {
      const text = nonBlank.parse(input)
      const entry: Progress = {
        id: deps.newId(), workItemId, text, author: 'user', sourceMessageId: null, createdAt: deps.now()
      }
      const { workspaceId, usage } = saveProgress.immediate(entry)
      notify(overview.enqueue(workspaceId))
      notify({ entity: 'work_item', id: workItemId })
      notify(usage)
      return entry
    }
  }

  function submitArtifact(run: Run, workItemId: string, input: string) {
    const path = artifactPath(getWorkItemFolder(db, workItemId), input)
    const now = deps.now()
    db.prepare(`
      INSERT INTO artifact (id, workItemId, runId, name, path, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (workItemId, path) DO UPDATE SET updatedAt = excluded.updatedAt, runId = excluded.runId
    `).run(deps.newId(), workItemId, run.id, basename(path), path, now, now)
    notify({ entity: 'conversation', id: run.conversationId })
  }

  function sendQuestion(run: Run, workItemId: string, text: string) {
    const result = db.prepare(`
      INSERT INTO sent_question (id, workItemId, runId, text, createdAt)
      SELECT ?, id, ?, ?, ? FROM work_item WHERE id = ? AND introducedAt IS NULL
    `).run(deps.newId(), run.id, text, deps.now(), workItemId)
    if (!result.changes) throw new Error('CORE_QUESTION_TARGET_UNAVAILABLE')
    notify({ entity: 'conversation', id: run.conversationId })
  }

  return { api, submitArtifact, sendQuestion }
}
