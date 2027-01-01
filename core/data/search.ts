import type Database from 'better-sqlite3'
import { SEARCH_EXCERPT, SEARCH_LIMIT, type SearchHit, type SearchResult } from '../../contracts/search.js'
import { readWorkspaces } from '../db/workspace-data.js'

type ArtifactRow = Omit<Extract<SearchHit, { kind: 'artifact' }>, 'kind' | 'workItemTitle'>
type MessageHit = Extract<SearchHit, { kind: 'message' }>
type MessageRow = Pick<MessageHit, 'id' | 'conversationId' | 'workItemId' | 'author'> & { text: string }

export const whitespace = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
export const searchable = "m.author <> 'note' AND ltrim(m.text, ?) <> ''"

export function foldCase(text: string) {
  return text.toLowerCase().replaceAll('ς', 'σ')
}

function match(words: string[], own: string | number[], parent: string) {
  if (Array.isArray(own) && own.length === 1) return own[0] ? words[0] : undefined
  let first: string | undefined
  for (const [index, word] of words.entries()) {
    if (typeof own === 'string' ? own.includes(word) : own[index]) first ??= word
    else if (!parent.includes(word)) return
  }
  return first
}

export function messageChecks(words: string[]) {
  const needsLower = /[a-z]/
  const scans = words.reduce((n, word) => n + (needsLower.test(word) ? 2 : 1), 0)
  const useJs = scans > 8 || words.some(word => /(?=\P{ASCII})\p{Cased}|[\ud800-\udfff]/u.test(word))
  const params = useJs ? [] : words
  const special: string[] = []
  if (params.some(word => /[i\u0307]/.test(word))) special.push("instr(CAST(m.text AS BLOB), CAST('İ' AS BLOB))")
  if (params.some(word => word.includes('k'))) special.push("instr(CAST(m.text AS BLOB), CAST('K' AS BLOB))")
  const fallback = useJs ? 'm.text' : special.length ? `CASE WHEN ${special.join(' OR ')} THEN m.text END` : 'NULL'
  const checks = params.map(word => {
    const text = needsLower.test(word) ? 'lower(m.text)' : 'm.text'
    return `instr(CAST(${text} AS BLOB), CAST(? AS BLOB))`
  })
  return { params, checks, fallback }
}

function scanMessages(db: Database.Database, words: string[], parents: Iterable<{ parent: string }>) {
  type Row = [seq: number, createdAt: number, workItemId: string | null, text: string | null, ...matches: number[]]
  const { params, checks, fallback } = messageChecks(words)
  const allInText = params.length > 1 && ![...parents].some(({ parent }) => params.some(word => parent.includes(word)))
  const columns = allInText ? [fallback, `CASE WHEN ${checks.join(' AND ')} THEN 1 ELSE 0 END`] : [fallback, ...checks]
  return db.prepare<string[], Row>(`
    SELECT m.seq, m.createdAt, c.workItemId, ${columns.join(', ')}
    FROM message m JOIN conversation c ON c.id = m.conversationId
    WHERE ${searchable}
  `).raw().iterate(...params, whitespace)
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

export const messageAuthor = `CASE WHEN m.author <> 'agent' THEN m.author
           WHEN c.kind = 'assistant' THEN 'assistant'
           ELSE r.engine END`

export function createSearch(db: Database.Database) {
  const count = db.prepare<[string], SearchResult['indexed']>(`
    SELECT count(*) AS messages, (SELECT count(*) FROM artifact) AS artifacts FROM message m WHERE ${searchable}
  `)
  const artifacts = db.prepare<[], ArtifactRow>(`
    SELECT id, workItemId, name AS title, updatedAt FROM artifact ORDER BY updatedAt DESC, seq DESC
  `)
  const message = db.prepare<[number], MessageRow>(`
    SELECT m.id, m.conversationId, c.workItemId, m.text,
      ${messageAuthor} AS author
    FROM message m JOIN conversation c ON c.id = m.conversationId
    LEFT JOIN run r ON r.id = m.runId
    WHERE m.seq = ?
  `)

  return db.transaction((query: string): SearchResult => {
    const words = [...new Set(foldCase(query).match(/\S+/gu))]
    if (!words.length) return { hits: [], total: 0, indexed: count.get(whitespace)! }
    const result: SearchResult = { hits: [], total: 0, indexed: { messages: 0, artifacts: 0 } }
    function collect(hit: SearchHit, own: string, parent = '') {
      if (!match(words, foldCase(own), parent)) return
      result.total++
      if (result.hits.length < SEARCH_LIMIT) result.hits.push(hit)
    }

    const views = readWorkspaces(db)
    const names = new Map<string, { title: string; parent: string }>()
    for (const { workspace: { id, name, goal } } of views) {
      collect({ kind: 'workspace', id, title: name }, name + ' ' + goal)
    }
    for (const { workspace, items } of views) {
      const parent = foldCase(workspace.name)
      for (const { id, title, description, workspaceId } of items) {
        names.set(id, { title, parent: foldCase(title + ' ' + workspace.name) })
        collect({ kind: 'work_item', id, workspaceId, workspaceName: workspace.name, title },
          title + ' ' + description, parent)
      }
    }
    for (const row of artifacts.iterate()) {
      result.indexed.artifacts++
      const item = names.get(row.workItemId)!
      collect({ kind: 'artifact', ...row, workItemTitle: item.title }, row.title, item.parent)
    }
    const remaining = SEARCH_LIMIT - result.hits.length
    const found: { seq: number; createdAt: number; first: string }[] = []
    for (const [seq, createdAt, workItemId, text, ...matches] of scanMessages(db, words, names.values())) {
      result.indexed.messages++
      const item = workItemId === null ? null : names.get(workItemId)
      const first = match(words, text === null ? matches : foldCase(text), item?.parent ?? '')
      if (!first) continue
      result.total++
      if (remaining) found.push({ seq, createdAt, first })
    }
    found.sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq)
    for (const { seq, createdAt, first } of found.slice(0, remaining)) {
      const { id, conversationId, workItemId, author, text } = message.get(seq)!
      const item = workItemId === null ? null : names.get(workItemId)
      const title = excerpt(text, first)
      result.hits.push({ kind: 'message', id, conversationId, workItemId, title, createdAt, author, workItemTitle: item?.title ?? null })
    }
    return result
  })
}
