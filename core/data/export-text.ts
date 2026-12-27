import { basename } from 'node:path'
import type Database from 'better-sqlite3'
import type { Translate } from '../../contracts/i18n.js'
import type { Progress, WorkspaceView } from '../../contracts/workspace.js'
import { localDate } from '../assistant/instructions.js'
import { getWorkspaceRecord } from '../db/workspace-record.js'
import { getCustomInstructions, getMemory } from '../db/user.js'
import { listArtifacts, listProgress } from '../db/work-results.js'
import { listActivity, readWorkspaces } from '../db/workspace-data.js'
import { localTime } from './dates.js'
import { authorNames } from './signatures.js'

type Speaker = Progress['author'] | 'note'

function speaker(who: Speaker, t: Translate) {
  if (who === 'user') return t('left.you')
  if (who === 'assistant') return authorNames.assistant
  if (who === 'note') return ''
  return t('engine.' + who)
}

function line(at: number, who: Speaker, text: string, t: Translate) {
  return [localTime(at), speaker(who, t), text].filter(Boolean).join('  ')
}

function readChats(db: Database.Database, t: Translate) {
  const chats = new Map<string | null, string>()
  const messages = db.prepare<[string], { createdAt: number; who: Speaker; text: string; files: string }>(`
    SELECT m.createdAt, m.text, m.files,
      CASE WHEN m.author <> 'agent' THEN m.author
           WHEN c.kind = 'assistant' THEN 'assistant' ELSE r.engine END AS who
    FROM message m JOIN conversation c ON c.id = m.conversationId LEFT JOIN run r ON r.id = m.runId
    WHERE m.conversationId = ? ORDER BY m.seq
  `)
  const conversations = db.prepare<[], { id: string; workItemId: string | null }>('SELECT id, workItemId FROM conversation')
  for (const { id, workItemId } of conversations.iterate()) {
    const lines: string[] = []
    for (const { createdAt, who, text, files } of messages.iterate(id)) {
      if (!text.trim()) continue
      lines.push(line(createdAt, who, text, t))
      if (who === 'user') {
        const paths: string[] = JSON.parse(files)
        if (paths.length) lines.push(t('export.files', { names: paths.map(path => basename(path)).join(t('cfg.listSep')) }))
      }
    }
    chats.set(workItemId, lines.join('\n'))
  }
  return chats
}

function overview(db: Database.Database, { workspace, items }: WorkspaceView, t: Translate) {
  const field = (key: string, text: string | null) => t('export.' + key, { text: text ?? '' })
  const lines = [
    workspace.name,
    field('goal', workspace.goal), field('deliverTo', workspace.deliverTo), field('format', workspace.format),
    field('deadline', workspace.deadline), field('folderPath', workspace.folder),
    field('status', t('export.' + workspace.status)), '', t('export.items')
  ]
  const titles = new Map(items.map(item => [item.id, item.title]))
  const history = listActivity(db, workspace.id).reverse().map(({ actor, createdAt, text }) =>
    ({ createdAt, text: line(createdAt, actor, text, t) }))
  for (const item of items) {
    const progress = listProgress(db, item.id)
    const agent = [t('engine.' + item.engine), item.model, item.effort].filter(Boolean).join(' / ')
    lines.push(
      '', (item.position + 1) + '. ' + item.title,
      field('itemStatus', t('status.' + item.status)), field('itemAgent', agent),
      field('itemPriority', t('priority.' + item.priority)), field('itemStart', item.start), field('itemDue', item.due),
      field('itemDeps', item.dependsOn.map(id => titles.get(id)).join(t('cfg.listSep'))),
      field('itemDescription', item.description), field('progress', progress.at(-1)?.text ?? null)
    )
    for (const { createdAt, author, text } of progress) {
      history.push({ createdAt, text: line(createdAt, author, item.title + '  ' + text, t) })
    }
  }
  lines.push('', t('export.record'), getWorkspaceRecord(db, workspace.id).text)
  lines.push('', t('export.history'))
  for (const entry of history.sort((a, b) => a.createdAt - b.createdAt)) lines.push(entry.text)
  return lines.join('\n') + '\n'
}

export function exportSnapshot(db: Database.Database, t: Translate, at: number) {
  const chats = readChats(db, t)
  const instructions = getCustomInstructions(db)
  const memory = getMemory(db).text
  const about = instructions || memory ? [t('export.customInstructions'), instructions, '', t('export.memory'), memory].join('\n') : null
  return {
    folder: t('export.folder', { date: localDate(new Date(at)) }),
    mainTitle: t('export.mainChat'), main: chats.get(null),
    aboutTitle: t('export.aboutMe'), about,
    overviewTitle: t('export.overview'), chatsTitle: t('export.chats'), outputsTitle: t('export.outputs'),
    projects: readWorkspaces(db).map(view => ({
      name: view.workspace.name,
      overview: overview(db, view, t),
      items: view.items.map(item => ({
        number: String(item.position + 1).padStart(2, '0'), title: item.title,
        chat: chats.get(item.id), artifacts: listArtifacts(db, item.id)
      }))
    }))
  }
}
