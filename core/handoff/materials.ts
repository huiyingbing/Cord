// Collects what an agent needs when it joins a work item or takes over from another agent.

import type Database from 'better-sqlite3'
import { countChars, MAX_MESSAGE_CHARS, type FileRef, type Run } from '../../contracts/conversation.js'
import type { CoreChange, CoreDeps } from '../../contracts/core.js'
import type { Translate } from '../../contracts/i18n.js'
import type { Progress } from '../../contracts/workspace.js'
import { assignment, localDate, record } from '../assistant/instructions.js'
import { assistantId } from '../db/conversations.js'
import { recordItemActivity, shortDate } from '../db/work-item.js'
import { listArtifacts } from '../db/work-results.js'
import { getWorkspace } from '../db/workspace-data.js'

interface StoredMessage {
  text: string
  files: string
  refs: string
}

export function messagePrompt(input: StoredMessage, text = input.text) {
  const files: string[] = JSON.parse(input.files)
  if (!files.length) return text
  const refs: FileRef[] = JSON.parse(input.refs)
  const pathsByName = new Map<string, string>()
  let ambiguous = false
  const lines = refs.map(({ start, end, path }) => {
    const name = input.text.slice(start + 1, end)
    if (pathsByName.has(name) && pathsByName.get(name) !== path) ambiguous = true
    pathsByName.set(name, path)
    return `@${name}: ${path}`
  })
  return ambiguous
    ? `${text}\n\nReferenced files (in order of appearance):\n${lines.join('\n')}`
    : `${text}\n\nReferenced files:\n${files.join('\n')}`
}

export const firstPrompt = 'Use the handoff to begin this work item. First explain your plan in the language of the work item.'

export function queueAssistantHandoff(
  db: Database.Database, deps: CoreDeps, run: Run, workItemId: string, topic: string
): CoreChange[] {
  const main = assistantId(db)
  if (!main) throw new Error('CORE_NO_ASSISTANT')
  const item = db.prepare<[string], { id: string; workspaceId: string; title: string; name: string }>(`
    SELECT i.id, i.workspaceId, i.title, w.name FROM work_item i JOIN workspace w ON w.id = i.workspaceId
    WHERE i.id = ?
  `).get(workItemId)
  if (!item) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
  const last = db.prepare<[string], StoredMessage>(`
    SELECT text, files, refs FROM message WHERE conversationId = ? AND delivery = 'sent' ORDER BY seq DESC LIMIT 1
  `).get(run.conversationId)
  const handoff = record({ workspace: item.name, workItem: item.title, topic, userMessage: last ? messagePrompt(last) : null })
  db.prepare('INSERT INTO pending_handoff (conversationId, handoff) VALUES (?, ?)').run(main, handoff)
  const now = deps.now()
  const noteId = deps.newId()
  db.prepare(`
    INSERT INTO message (id, conversationId, author, kind, text, createdAt) VALUES (?, ?, 'note', 'event', ?, ?)
  `).run(noteId, run.conversationId, deps.t('session.handedToAssistant', { topic }), now)
  const text = deps.t('activity.handedToAssistant', { topic })
  return [{ entity: 'message', id: noteId }, recordItemActivity(db, deps, item, run.engine, text, now)]
}

type Latest = Pick<Progress, 'author' | 'text'>

function latest(db: Database.Database, workItemId: string) {
  return db.prepare<[string], Latest>(
    'SELECT author, text FROM progress WHERE workItemId = ? ORDER BY seq DESC LIMIT 1'
  ).get(workItemId)
}

function snapshot(db: Database.Database, workItemId: string, first: boolean) {
  const row = db.prepare<[string], { workspaceId: string }>('SELECT workspaceId FROM work_item WHERE id = ?').get(workItemId)
  if (!row) throw new Error('CORE_WORK_ITEM_NOT_FOUND')
  const { workspace, items } = getWorkspace(db, row.workspaceId)
  const byId = new Map(items.map(item => [item.id, item]))
  const item = byId.get(workItemId)!
  const upstream = item.dependsOn.map(id => ({
    title: byId.get(id)!.title, progress: first ? latest(db, id) : undefined, files: listArtifacts(db, id)
  }))
  const questions = db.prepare<[string], { text: string }>(`
    SELECT text FROM sent_question WHERE workItemId = ?
      AND enteredAt ${first ? 'IS NULL' : 'IS NOT NULL'} ORDER BY seq
  `).all(workItemId)
  return { workspace, item, upstream, questions }
}

type Snapshot = ReturnType<typeof snapshot>

function introduction({ item, upstream, questions }: Snapshot, engine: string, t: Translate) {
  const lines = [t('intro.lead', { title: item.title, engine })]
  if (item.description.trim()) lines.push(t('intro.description', { text: item.description }))
  if (item.due) lines.push(t('intro.due', { date: shortDate(item.due, t) }))
  for (const { title, progress } of upstream) {
    if (progress) lines.push(t('intro.upstream', { title, text: progress.text }))
  }
  const names = upstream.flatMap(entry => entry.files.map(file => file.name))
  if (names.length) lines.push(t('intro.files', { names: names.join(t('cfg.listSep')) }))
  for (const { text } of questions) lines.push(t('intro.question', { text }))
  return lines.join('\n')
}

function handoffLines({ workspace, item, upstream, questions }: Snapshot) {
  const lines = [record({
    ...assignment(workspace, item), title: item.title, start: item.start ?? 'not set', due: item.due ?? 'not set'
  })]
  for (const { title, files } of upstream) {
    for (const file of files) lines.push(`Upstream file (${title}): ${file.path}`)
  }
  for (const { text } of questions) lines.push(`Question from the main conversation: ${text}`)
  return lines
}

export function introduce(
  db: Database.Database, deps: CoreDeps, workItemId: string, conversationId: string, changes: CoreChange[], now: number
) {
  const claimed = db.prepare('UPDATE work_item SET introducedAt = ? WHERE id = ? AND introducedAt IS NULL')
    .run(now, workItemId)
  if (!claimed.changes) return null

  const data = snapshot(db, workItemId, true)
  const { t } = deps
  const engine = t(`engine.${data.item.engine}`)
  const date = shortDate(localDate(new Date(now)), t)
  const insert = db.prepare(`
    INSERT INTO message (id, conversationId, author, kind, text, createdAt) VALUES (?, ?, ?, ?, ?, ?)
  `)
  const joined = deps.newId()
  const intro = deps.newId()
  insert.run(joined, conversationId, 'note', 'joined', t('session.joined', { engine, date }), now)
  insert.run(intro, conversationId, 'assistant', null, introduction(data, engine, t), now)
  changes.push({ entity: 'work_item', id: workItemId }, { entity: 'message', id: joined }, { entity: 'message', id: intro })
  const text = t('activity.joined', { engine, title: data.item.title })
  changes.push(recordItemActivity(db, deps, data.item, 'assistant', text, now))
  if (data.questions.length) {
    db.prepare('UPDATE sent_question SET enteredAt = ? WHERE workItemId = ? AND enteredAt IS NULL').run(now, workItemId)
    changes.push({ entity: 'conversation', id: null })
  }
  return {
    handoff: handoffLines(data).join('\n'),
    upstream: data.upstream.some(entry => entry.progress !== undefined || entry.files.length > 0)
  }
}

export function firstHandoff(db: Database.Database, workItemId: string) {
  return handoffLines(snapshot(db, workItemId, true)).join('\n')
}

const recentHeading = 'Recent conversation (oldest first):'

export function hasRecentWorkItemConversation(handoff: string | null) {
  return handoff?.includes(`\n${recentHeading}\n`) ?? false
}

export function switchHandoff(db: Database.Database, workItemId: string, conversationId: string) {
  const lines = handoffLines(snapshot(db, workItemId, false))
  const recent = recentMessages(db, conversationId, null)
  if (recent.length) lines.push(recentHeading)
  for (const { author, text } of recent) {
    lines.push(`${author}: ${text}`)
  }
  return lines.join('\n')
}

function recentMessages(db: Database.Database, id: string, engine: Run['engine'] | null, fromStart = false) {
  const seen = engine && !fromStart ? db.prepare<[string, string], { runSeq: number; replySeq: number }>(`
    SELECT r.seq AS runSeq, reply.seq AS replySeq FROM run r JOIN message reply ON reply.runId = r.id
    WHERE r.conversationId = ? AND r.engine = ?
      AND (r.status = 'completed' OR (r.hasSession AND coalesce(r.errorKind, '') NOT IN
        ('not_installed', 'not_logged_in', 'session_in_use', 'context_too_long')))
    ORDER BY r.seq DESC LIMIT 1
  `).get(id, engine) : undefined
  type Row = StoredMessage & { author: string; engine: string | null }
  const rows = db.prepare<{ id: string; runSeq: number; replySeq: number | null }, Row>(`
    SELECT m.author, m.text, m.files, m.refs, r.engine FROM message m LEFT JOIN run r ON r.id = m.runId
    WHERE m.conversationId = @id AND (
      (m.delivery = 'sent' AND EXISTS (
        SELECT 1 FROM run latest WHERE latest.seq = (
          SELECT max(a.seq) FROM run_input i JOIN run a ON a.id = i.runId
          WHERE i.messageId = m.id HAVING min(a.seq) > @runSeq
        ) AND latest.errorKind IS NOT 'context_too_long'
      ))
      OR (m.author = 'agent' AND m.text <> '' AND r.seq > @runSeq)
      OR (m.author = 'assistant' AND m.seq > @replySeq)
    )
    ORDER BY m.seq DESC LIMIT 20
  `).all({ id, runSeq: seen?.runSeq ?? 0, replySeq: engine ? seen?.replySeq ?? 0 : null })
  let remaining = MAX_MESSAGE_CHARS
  return rows.map(row => {
    const size = countChars(row.text)
    const fits = size <= remaining
    if (fits) remaining -= size
    const text = fits ? row.text : `[${size} characters omitted]`
    return { author: row.author, engine: row.engine ?? undefined, text: messagePrompt(row, text) }
  }).reverse()
}

export function assistantHandoff(
  db: Database.Database, id: string, engine: Run['engine'], topic: string | null, fromStart: boolean
) {
  const pending = db.prepare<[string], { id: string; handoff: string }>(`
    SELECT r.id, r.handoff FROM run_topic t JOIN run r ON r.id = t.sourceId
    WHERE t.runId = t.sourceId AND r.conversationId = ? AND r.status <> 'completed'
      AND NOT EXISTS (
        SELECT 1 FROM run_topic u JOIN run take ON take.id = u.runId
        JOIN run done ON done.conversationId = take.conversationId
          AND done.engine = take.engine AND done.seq >= take.seq
        WHERE u.sourceId = t.sourceId AND done.status = 'completed'
      )
    ORDER BY r.seq
  `).all(id)
  const topics = pending.map(row => {
    const data = JSON.parse(row.handoff)
    const { workspace, workItem, topic, userMessage } = data.topics?.at(-1) ?? data
    return { workspace, workItem, topic, userMessage }
  })
  if (topic) topics.push(JSON.parse(topic))
  const recent = recentMessages(db, id, engine, fromStart)
  const handoff = topics.length || recent.length ? record({
    ...(topics.length > 1 ? { topics } : topics[0]),
    recentConversation: recent.length ? recent : undefined
  }) : null
  return { handoff, sourceIds: pending.map(row => row.id) }
}

export function assistantHandoffFlags(handoff: string | null) {
  const data = handoff === null ? null : JSON.parse(handoff)
  return {
    takingOver: typeof data?.topic === 'string' || Array.isArray(data?.topics),
    hasRecentConversation: Array.isArray(data?.recentConversation)
  }
}
