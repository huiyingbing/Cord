// Search is tested with Chinese text on purpose: it has no spaces between words.

import { rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi } from '../../contracts/core.js'
import { SEARCH_EXCERPT, SEARCH_LIMIT } from '../../contracts/search.js'
import { fakeDeps, tempDir } from '../../tests/acceptance/helpers.js'
import { openDatabase } from '../db/database.js'
import { createCore } from '../index.js'
import { createReferenceSearch } from './fixtures/reference-search.js'
import { createSearch } from './search.js'

let dir: string
let core: CoreApi

beforeEach(() => {
  dir = tempDir()
  core = createCore(fakeDeps(dir))
})

afterEach(() => {
  core.close()
  rmSync(dir, { recursive: true, force: true })
})

function seedProjects() {
  const db = openDatabase(dir)
  try {
    db.exec(`
      INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt, pinned)
        VALUES ('w1', '展会甲', '/a', '', '', '', 1, 1), ('w2', '展会乙', '/b', '', '', '', 1, 0),
               ('w3', '展会丙', '/c', '', '', '', 1, 0), ('w4', '展会Café', '/d', 'Costs', '', '', 1, 1);
      INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
        VALUES ('i1', 'w1', '展会邀请', '', 0, 'codex', 'A', 'medium', 2),
               ('i2', 'w2', '展会邀请', '', 0, 'codex', 'A', 'medium', 2),
               ('i3', 'w3', '展会邀请', '', 0, 'codex', 'A', 'medium', 2),
               ('i4', 'w4', '展会签到', '', 1, 'codex', 'A', 'medium', 2),
               ('i5', 'w4', '展会预订', '联系酒店', 0, 'codex', 'A', 'medium', 2);
      INSERT INTO artifact (id, workItemId, name, path, createdAt, updatedAt)
        VALUES ('a1', 'i1', '展会名单', '/a/展会名单', 3, 6),
               ('a2', 'i5', '展会Price.pdf', '/d/展会Price.pdf', 4, 5),
               ('a3', 'i2', '展会海报', '/b/展会海报', 5, 5);
      INSERT INTO conversation (id, kind, config, createdAt, workItemId)
        VALUES ('session', 'work_item', '{"approvalMode":"ask"}', 3, 'i5');
      INSERT INTO message (id, conversationId, author, text, createdAt, delivery)
        VALUES ('m1', 'session', 'user', '展会报价', 6, 'sent'),
               ('m2', 'session', 'user', '展会预算', 5, 'sent'),
               ('m3', 'session', 'user', '展会定金', 5, 'queued');
    `)
  } finally {
    db.close()
  }
}

it('counts messages and outputs in a single query for an empty search', () => {
  seedProjects()
  const reads: string[] = []
  const db = new Database(join(dir, CORE_DB_FILENAME), {
    readonly: true, verbose(sql) { if (typeof sql === 'string' && /\bSELECT\b/i.test(sql)) reads.push(sql) }
  })
  try {
    expect(createSearch(db)(' \n\u3000\ufeff')).toEqual({ hits: [], total: 0, indexed: { messages: 3, artifacts: 3 } })
    expect(reads).toHaveLength(1)
    expect(reads[0]).toMatch(/\bcount\s*\(/i)
  } finally {
    db.close()
  }
})

it('folds case at most once per message and fetches only matching bodies for a multiword English query', () => {
  const query = 'budget venue quote guest event stage hotel price'
  const message = send(query.toUpperCase())
  send('only the budget')
  send('hotel')
  let scans = 0
  const db = new Database(join(dir, CORE_DB_FILENAME), {
    readonly: true, verbose(sql) { if (typeof sql === 'string' && /\bFROM message\b/i.test(sql)) scans++ }
  })
  try {
    let calls = 0
    db.function('lower', (text: string) => {
      calls++
      return text.toLowerCase()
    })
    const search = createSearch(db)
    const result = search(query)
    expect(result.hits.map(hit => hit.id)).toEqual([message.id])
    expect(calls).toBeLessThanOrEqual(result.indexed.messages)
    expect(scans).toBeLessThanOrEqual(1 + result.hits.length)

    for (const missing of ['absent hotel', 'absent hotel venue budget']) {
      calls = 0
      expect(search(missing).total).toBe(0)
      expect(calls).toBeLessThanOrEqual(result.indexed.messages)
    }
  } finally {
    db.close()
  }
})

it('matches the reference search on randomized text, whitespace, case, parent names, ties and excerpts', () => {
  seedProjects()
  const db = openDatabase(dir)
  try {
    const reference = createReferenceSearch(db)
    let seed = 20261226
    function pick<T>(values: readonly T[]) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return values[Math.floor(seed / 2 ** 32 * values.length)]!
    }
    const spaces = Array.from({ length: 0x10000 }, (_, i) => String.fromCharCode(i)).filter(c => !c.trim())
    const tokens = ['中文', '预算', 'Alpha', 'BETA', '📎', '👨‍👩‍👧', 'Σ', 'ς', 'ΦΩΣ', 'пРиВеТ', 'É', 'é', 'K', 'İ',
      'İstanbul', 'Kit', 'i\u0307', 'k', '𐐀', 'ǅ', 'Õ', '%_[]', "'?", '\u200b', '\u0085', '\0', ...spaces]
    db.exec("INSERT INTO conversation (id, kind, config, createdAt) VALUES ('main', 'assistant', '{}', 1)")
    const add = db.prepare('INSERT INTO message (id, conversationId, author, text, createdAt, delivery, kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const words = Array.from({ length: 2100 }, (_, i) => '词' + i + '.')
    const many = words.join(' ')
    const texts = ['', ...spaces, spaces.join(''), '\u200b', '\u0085', ' \0 ', 'Kit', 'İzmir', 'ΦΩΣ', 'abc\0后面', many]
    const fixed = texts.length
    for (let i = 0; i < SEARCH_LIMIT * 5; i++) {
      const pool = i % 2 ? tokens : ['中文', 'Alpha', '📎', '123', ' ', '\n', '🥇']
      texts.push(Array.from({ length: pick([2, 8, 40, 165]) }, () => pick(pool)).join('') + '预算')
    }
    db.transaction(() => {
      texts.forEach((text, i) => {
        const author = i < fixed ? 'user' : pick(['user', 'assistant', 'note'])
        add.run('random-' + i, pick(['main', 'session']), author, text, pick([1, 5, 6, 7]),
          author === 'user' ? pick(['sent', 'queued']) : null, author === 'note' ? 'event' : null)
      })
    })()
    const queries = ['', spaces.join(''), '预算', '展会', '预订 预算', '展会 CAFÉ 预算', '预订 预算 📎', '📎 ALPHA',
      '预算 中文', '中文 预算', 'I', 'i\u0307', '\u0307', 'k', 'kit', 'istanbul', 'İ', 'K', 'Σ', 'σ', 'ς', 'ПРИВЕТ',
      '𐐨', 'ǆ', 'é', '后面', '\0', '%_[]', "'?", '预算 '.repeat(2500), many, many + ' 找不到']
    for (let i = 0; i < 45; i++) queries.push(pick(tokens) + pick(spaces) + pick(tokens))
    for (const n of [1, 2, 4, 6, 8, 9, 12, 26, 64]) {
      queries.push(words.slice(0, n).join(pick(spaces)), [...words.slice(0, n - 1), '找不到'].join(' '))
    }
    const english = ['Alpha', 'beta', 'kit', 'stan', 'BUL']
    const mixed = ['预算', 'ALPHA', '中文', '📎', '123', '🥇', '展会', '预订']
    for (const terms of [english, mixed]) {
      for (let n = 2; n <= terms.length; n++) queries.push(terms.slice(0, n).join(pick(spaces)))
    }
    expect(reference('预算').total).toBeGreaterThan(SEARCH_LIMIT)
    for (const query of queries) expect(core.search(query), JSON.stringify(query)).toEqual(reference(query))
  } finally {
    db.close()
  }
})

it('orders hits by pin group, work item position and timestamps with newer inserts first on ties', () => {
  seedProjects()
  expect(core.search('展会').hits.map(h => h.id)).toEqual([
    'w4', 'w1', 'w3', 'w2', 'i5', 'i4', 'i1', 'i3', 'i2', 'a1', 'a3', 'a2', 'm1', 'm3', 'm2'
  ])
})

it('matches terms across two parent names only when the hit itself matches at least one term', () => {
  seedProjects()
  const ids = (query: string) => core.search(query).hits.map(h => h.id)
  expect(ids('CAFÉ\t酒店')).toEqual(['i5'])
  expect(ids('CAFÉ 预订 PRICE')).toEqual(['a2'])
  expect(ids('CAFÉ 预订 定金')).toEqual(['m3'])
  expect(ids('CAFÉ 预订')).toEqual(['i5'])
  expect(ids('Costs 定金')).toEqual([])
  expect(ids('酒店 Price')).toEqual([])
})

function send(text: string) {
  const main = core.openAssistantConversation({ engine: 'codex', model: 'A', effort: null, approvalMode: 'ask' })
  return core.sendMessage(main.id, text)
}

const padding = '📎'.repeat(SEARCH_EXCERPT - 2)
it.each([
  ['a match at the start', '定金' + padding + 'x', '定金' + padding + '…'],
  ['a match at the end', 'y' + padding + '定金', '…' + padding + '定金'],
  ['an exact fit', padding + '定金', padding + '定金'],
  ['an exact fit after collapsing whitespace', '  定金\r\n\t ' + padding.slice(2) + '  ', '定金 ' + padding.slice(2)]
])('keeps whole characters and marks only the truncated ends for %s', (_, text, title) => {
  send(text)
  expect(core.search('定金').hits.map(h => h.title)).toEqual([title])
})

it('uses the first matching query term regardless of case and keeps the full long word in its original case', () => {
  const word = 'É'.repeat(SEARCH_EXCERPT - 1)
  send('Acme İstanbul' + padding + word + padding)
  const { hits } = core.search(word.toLowerCase() + ' ACME')
  expect(hits[0]!.title).toContain(word)
  expect([...hits[0]!.title]).toHaveLength(SEARCH_EXCERPT + 2)
})

it('matches Greek sigma regardless of its word-final lowercase form', () => {
  send('ΦΩΣ')
  send('φως')
  expect(core.search('Σ').hits.map(h => h.title)).toEqual(['φως', 'ΦΩΣ'])
})

it('matches a long unbroken query in full and limits the excerpt by character count', () => {
  const text = 'A'.repeat(50_000)
  send(text + 'B')
  send(text + 'C')
  const { hits, total } = core.search(text.toLowerCase() + 'B')
  expect(total).toBe(1)
  expect(hits[0]!.title).toBe('A'.repeat(SEARCH_EXCERPT) + '…')
})

it('skips blank replies, matches special characters literally and updates counts on withdrawal', () => {
  send(' \t\n ')
  const queued = send('ÉCOLE [a.b]*')
  send('Ecole aab')
  expect(core.search('').indexed).toEqual({ messages: 2, artifacts: 0 })
  expect(core.search('[a.b]*').hits.map(h => h.id)).toEqual([queued.id])
  expect(core.search('école').hits.map(h => h.title)).toEqual(['ÉCOLE [a.b]*'])
  expect(core.withdrawMessage(queued.id)).toBe(true)
  expect(core.search('école')).toEqual({ hits: [], total: 0, indexed: { messages: 1, artifacts: 0 } })
})
