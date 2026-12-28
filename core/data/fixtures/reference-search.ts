// Search is tested with Chinese text on purpose: it has no spaces between words.

import type Database from 'better-sqlite3'
import { SEARCH_EXCERPT, SEARCH_LIMIT, type SearchHit, type SearchResult } from '../../../contracts/search.js'
import { readWorkspaces } from '../../db/workspace-data.js'

type ArtifactRow = Omit<Extract<SearchHit, { kind: 'artifact' }>, 'kind' | 'workItemTitle'>
type MessageRow = Omit<Extract<SearchHit, { kind: 'message' }>, 'kind' | 'workItemTitle'>

function foldCase(text: string) {
  return text.toLowerCase().replaceAll('ς', 'σ')
}

function match(words: string[], own: string, parent: string) {
  let first: string | undefined
  for (const word of words) {
    if (own.includes(word)) first ??= word
    else if (!parent.includes(word)) return
  }
  return first
}

function excerpt(text: string, word: string) {
  const line = text.trim().replace(/\s+/gu, ' ')
  const chars = [...line]
  if (chars.length <= SEARCH_EXCERPT) return line

  const offset = foldCase(line).indexOf(word)
  let position = 0
  for (let i = 0; i < offset; position++) i += chars[position]!.toLowerCase().length
  const padding = Math.max(0, Math.floor((SEARCH_EXCERPT - [...word].length) / 2))
  const start = Math.max(0, Math.min(position - padding, chars.length - SEARCH_EXCERPT))
  const end = start + SEARCH_EXCERPT
  return (start ? '…' : '') + chars.slice(start, end).join('') + (end < chars.length ? '…' : '')
}

export function createReferenceSearch(db: Database.Database) {
  const artifacts = db.prepare<[], ArtifactRow>(`
    SELECT id, workItemId, name AS title, updatedAt FROM artifact ORDER BY updatedAt DESC, seq DESC
  `)
  const messages = db.prepare<[], MessageRow>(`
    SELECT m.id, m.conversationId, c.workItemId, m.text AS title, m.createdAt,
      CASE WHEN m.author <> 'agent' THEN m.author
           WHEN c.kind = 'assistant' THEN 'assistant'
           ELSE r.engine END AS author
    FROM message m JOIN conversation c ON c.id = m.conversationId
    LEFT JOIN run r ON r.id = m.runId
    WHERE m.author <> 'note' AND m.text <> ''
    ORDER BY m.createdAt DESC, m.seq DESC
  `)

  return db.transaction((query: string): SearchResult => {
    const words = foldCase(query).match(/\S+/gu) ?? []
    const result: SearchResult = { hits: [], total: 0, indexed: { messages: 0, artifacts: 0 } }
    function collect(hit: SearchHit, own: string, parent = '') {
      const first = match(words, foldCase(own), foldCase(parent))
      if (!first) return
      result.total++
      if (result.hits.length >= SEARCH_LIMIT) return
      if (hit.kind === 'message') hit.title = excerpt(hit.title, first)
      result.hits.push(hit)
    }

    const views = words.length ? readWorkspaces(db) : []
    const names = new Map<string, { title: string; parent: string }>()
    for (const { workspace: { id, name, goal } } of views) {
      collect({ kind: 'workspace', id, title: name }, name + ' ' + goal)
    }
    for (const { workspace, items } of views) {
      for (const { id, title, description, workspaceId } of items) {
        names.set(id, { title, parent: title + ' ' + workspace.name })
        collect({ kind: 'work_item', id, workspaceId, workspaceName: workspace.name, title },
          title + ' ' + description, workspace.name)
      }
    }
    for (const row of artifacts.iterate()) {
      result.indexed.artifacts++
      if (!words.length) continue
      const item = names.get(row.workItemId)!
      collect({ kind: 'artifact', ...row, workItemTitle: item.title }, row.title, item.parent)
    }
    for (const row of messages.iterate()) {
      if (!row.title.trim()) continue
      result.indexed.messages++
      if (!words.length) continue
      const item = row.workItemId === null ? null : names.get(row.workItemId)
      collect({ kind: 'message', ...row, workItemTitle: item?.title ?? null }, row.title, item?.parent)
    }
    return result
  })
}
