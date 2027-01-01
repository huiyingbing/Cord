import { setImmediate } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { MAX_HIT_CHARS, MAX_LOOKUP_CHARS, MAX_SEARCH_HITS } from '../../contracts/lookup.js'
import { localDate, record } from '../assistant/instructions.js'
import { foldCase, messageAuthor, messageChecks, searchable, whitespace } from './search.js'

const delivered = `m.delivery IS NOT 'queued'
  AND m.seq NOT IN (
    SELECT input.seq FROM run_input i JOIN message input ON input.id = i.messageId WHERE i.runId = ?
    UNION ALL
    SELECT reply.seq FROM run r JOIN message reply ON reply.runId = r.id WHERE r.status IN ('running', 'stopping')
  )`
const visible = `${searchable} AND ${delivered}`

type Message = { messageId: string; from: string; createdAt: number; text: string }
type LocatedMessage = Message & { seq: number; conversationId: string }
const messages = `
  SELECT m.seq, m.conversationId, m.id AS messageId, ${messageAuthor} AS "from", m.createdAt, m.text
  FROM message m JOIN conversation c ON c.id = m.conversationId LEFT JOIN run r ON r.id = m.runId
`

function messageData({ messageId, from, createdAt, text }: Message) {
  return { messageId, from, date: localDate(new Date(createdAt)), text }
}

function clippedMessage(message: Message, budget: number) {
  const data = messageData(message)
  function render(length: number) {
    if (/[\udc00-\udfff]/.test(data.text.charAt(length))) length--
    return record({ ...data, text: data.text.slice(0, length) }) + `\n${data.text.length - length} characters omitted.`
  }
  let low = 0
  let high = Math.min(budget, data.text.length)
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (render(middle).length <= budget) low = middle
    else high = middle - 1
  }
  return render(low)
}

function renderWindow(lines: (string | number)[]) {
  const output: string[] = []
  let omitted: number[] = []
  function flush() {
    if (omitted.length) output.push('Characters omitted: ' + omitted.join(', '))
    omitted = []
  }
  for (const line of lines) {
    if (typeof line === 'number') omitted.push(line)
    else {
      flush()
      output.push(line)
    }
  }
  flush()
  return output.join('\n')
}

function messageWindow(target: Message, older: Message[], newer: Message[]) {
  const nearby = older.reverse().concat(target, newer)
  const center = older.length
  const lines: (string | number)[] = nearby.map(row => row.text.length)
  const original = record(messageData(target))
  lines[center] = original
  let result = renderWindow(lines)
  if (result.length > MAX_LOOKUP_CHARS) {
    const omitted = nearby.reduce((sum, row) => sum + row.text.length, 0) - target.text.length
    const notice = omitted ? `\n${omitted} characters omitted from surrounding messages.` : ''
    const budget = MAX_LOOKUP_CHARS - notice.length
    return (original.length <= budget ? original : clippedMessage(target, budget)) + notice
  }
  for (let distance = 1; distance <= Math.max(older.length, newer.length); distance++) {
    for (const index of [center - distance, center + distance]) {
      const row = nearby[index]
      if (!row || row.text.length > MAX_LOOKUP_CHARS) continue
      lines[index] = record(messageData(row))
      const attempt = renderWindow(lines)
      if (attempt.length <= MAX_LOOKUP_CHARS) result = attempt
      else lines[index] = row.text.length
    }
  }
  return result
}

function readMessages(db: Database.Database, runId: string, messageId: string, before: number, after: number) {
  const target = db.prepare<[string, string, string], LocatedMessage>(`${messages} WHERE m.id = ? AND ${visible}`)
    .get(messageId, whitespace, runId)
  if (!target) throw new Error('CORE_MESSAGE_NOT_FOUND')
  const { conversationId, seq } = target
  function neighbors(earlier: boolean, count: number) {
    if (count === 0) return []
    return db.prepare<[string, number, string, string, number], Message>(`
      ${messages} WHERE m.conversationId = ? AND m.seq ${earlier ? '<' : '>'} ? AND ${visible}
      ORDER BY m.seq ${earlier ? 'DESC' : 'ASC'} LIMIT ?
    `).all(conversationId, seq, whitespace, runId, count)
  }
  return messageWindow(target, neighbors(true, before), neighbors(false, after))
}

function excerpt(text: string, words: string[]) {
  if (text.length <= MAX_HIT_CHARS) return text
  const folded = foldCase(text)
  const first = words.find(word => folded.includes(word))!
  const index = folded.indexOf(first)
  let offset = index
  if (folded.length !== text.length) {
    offset = 0
    for (let i = 0; i < index;) {
      const length = text[offset]!.toLowerCase().length
      if (i + length > index) break
      i += length
      offset++
    }
  }
  const padding = Math.max(0, Math.floor((MAX_HIT_CHARS - first.length) / 2))
  let start = Math.max(0, Math.min(offset - padding, text.length - MAX_HIT_CHARS))
  let end = start + MAX_HIT_CHARS
  if (/[\udc00-\udfff]/.test(text[start]!)) start++
  if (/[\udc00-\udfff]/.test(text.charAt(end))) end--
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

type Place = { workspaceId: string; workspace: string }
type Item = Place & { workItemId: string; workItem: string }
type Hit = { kind: 'workspace' | 'record' | 'work_item' | 'progress' | 'artifact' | 'card'; text: string } &
  Partial<Item> & { planId?: string; date?: string }
type Candidate = { score: number; at: number } & ({ hit: Hit } | { seq: number })

async function searchHistory(db: Database.Database, runId: string, active: () => boolean, query: string, workspaceId?: string) {
  const words = [...new Set(foldCase(query).match(/\S+/gu))]
  const best: Candidate[] = []
  let total = 0
  function score(text: string) {
    const folded = foldCase(text)
    let count = 0
    for (const word of words) if (folded.includes(word)) count++
    return count
  }
  function offer(candidate: Candidate) {
    total++
    const index = best.findIndex(other => {
      if (other.score !== candidate.score) return other.score < candidate.score
      if (other.at !== candidate.at) return other.at < candidate.at
      return 'hit' in other || 'hit' in candidate || other.seq < candidate.seq
    })
    if (index < 0) {
      if (best.length < MAX_SEARCH_HITS) best.push(candidate)
      return
    }
    best.splice(index, 0, candidate)
    if (best.length > MAX_SEARCH_HITS) best.pop()
  }
  function collect(at: number, hit: Hit) {
    const count = score(hit.text)
    if (count) offer({ at, score: count, hit })
  }

  const scope = workspaceId ? [workspaceId] : []
  const projects = db.prepare<string[], Place & { goal: string; createdAt: number; notes: string | null; updatedAt: number }>(`
    SELECT w.id AS workspaceId, w.name AS workspace, w.goal, w.createdAt, r.text AS notes, r.updatedAt
    FROM workspace w LEFT JOIN workspace_record r ON r.workspaceId = w.id
    ${workspaceId ? 'WHERE w.id = ?' : ''} ORDER BY w.seq
  `)
  const names = new Map<string, Place>()
  for (const { goal, createdAt, notes, updatedAt, ...place } of projects.iterate(...scope)) {
    names.set(place.workspaceId, place)
    collect(createdAt, { kind: 'workspace', ...place, text: [place.workspace, goal].filter(Boolean).join(' ') })
    if (notes) {
      for (const line of notes.split(/\r\n?|\n/)) collect(updatedAt, { kind: 'record', ...place, text: line })
    }
  }
  if (workspaceId && !names.has(workspaceId)) throw new Error('CORE_WORKSPACE_NOT_FOUND')

  const items = db.prepare<string[], { id: string; workspaceId: string; title: string; description: string; createdAt: number }>(`
    SELECT id, workspaceId, title, description, createdAt FROM work_item
    ${workspaceId ? 'WHERE workspaceId = ?' : ''} ORDER BY rowid
  `)
  const locations = new Map<string, Item>()
  for (const item of items.iterate(...scope)) {
    const place = { ...names.get(item.workspaceId)!, workItemId: item.id, workItem: item.title }
    locations.set(item.id, place)
    collect(item.createdAt, { kind: 'work_item', ...place, text: [item.title, item.description].filter(Boolean).join(' ') })
  }
  const results = db.prepare<string[], { workItemId: string; text: string; at: number; kind: 'progress' | 'artifact' }>(`
    SELECT p.workItemId, p.text, p.createdAt AS at, 'progress' AS kind
    FROM progress p ${workspaceId ? 'JOIN work_item i ON p.workItemId = i.id WHERE i.workspaceId = ?' : ''}
    UNION ALL
    SELECT a.workItemId, a.name, a.updatedAt, 'artifact'
    FROM artifact a ${workspaceId ? 'JOIN work_item i ON a.workItemId = i.id WHERE i.workspaceId = ?' : ''}
  `)
  for (const { workItemId, text, at, kind } of results.iterate(...scope, ...scope)) {
    const date = kind === 'progress' ? localDate(new Date(at)) : undefined
    collect(at, { kind, ...locations.get(workItemId)!, text, date })
  }
  if (!workspaceId) {
    const plans = db.prepare<[], { planId: string; name: string; background: string; createdAt: number }>(`
      SELECT id AS planId, json_extract(draft, '$.name') AS name, record AS background, createdAt
      FROM plan WHERE workspaceId IS NULL AND status = 'open' AND replacedBy IS NULL ORDER BY seq
    `)
    for (const { planId, name, background, createdAt } of plans.iterate()) {
      collect(createdAt, { kind: 'card', planId, text: [name, background].filter(Boolean).join('\n') })
    }
  }

  const { params, checks, fallback } = messageChecks(words)
  const matches = checks.map(check => `(${check} > 0)`).join(' + ') || '0'
  type Row = [seq: number, createdAt: number, count: number, text: string | null]
  const scan = db.prepare<string[], Row>(`
    SELECT m.seq, m.createdAt, ${matches}, ${fallback} FROM message m
    WHERE m.author <> 'note' AND ${delivered} ${workspaceId ? `AND m.conversationId IN (
      SELECT c.id FROM conversation c JOIN work_item i ON i.id = c.workItemId WHERE i.workspaceId = ?
    )` : ''}
  `).raw()
  let scanned = 0
  for (const [seq, at, count, text] of scan.iterate(...params, runId, ...scope)) {
    if (++scanned % 2048 === 0) {
      await setImmediate()
      if (!active()) return
    }
    const hits = text === null ? count : score(text)
    if (hits) offer({ seq, score: hits, at })
  }
  if (!total) return 'No matches found. Try other words or synonyms.'
  const message = db.prepare<[number], Message & { workItemId: string | null }>(`
    SELECT m.id AS messageId, ${messageAuthor} AS "from", m.createdAt, m.text, c.workItemId
    FROM message m JOIN conversation c ON c.id = m.conversationId LEFT JOIN run r ON r.id = m.runId
    WHERE m.seq = ?
  `)
  const lines = best.map(row => {
    if ('hit' in row) return record({ ...row.hit, text: excerpt(row.hit.text, words) })
    const data = message.get(row.seq)!
    const place = data.workItemId ? locations.get(data.workItemId) : { place: 'main conversation' }
    return record({ kind: 'message', ...place, ...messageData(data), text: excerpt(data.text, words) })
  })
  return [`Matches: ${total} total, ${lines.length} shown.`, ...lines].join('\n')
}

export function createHistoryLookup(db: Database.Database) {
  return {
    async searchHistory(runId: string, active: () => boolean, query: string, workspaceId?: string) {
      const reader = new Database(db.name, { readonly: true })
      try {
        reader.exec('BEGIN')
        return await searchHistory(reader, runId, active, query, workspaceId)
      } finally {
        reader.close()
      }
    },
    readMessages: db.transaction((runId: string, messageId: string, before = 4, after = 4) =>
      readMessages(db, runId, messageId, before, after))
  }
}
