import { rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreDeps } from '../../contracts/core.js'
import { MAX_LOOKUP_CHARS } from '../../contracts/lookup.js'
import { callTool, FakeEngine, fakeDeps, inDirectory, rows, tempDir, toolFailed, toolText, waitFor } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'

let deps: CoreDeps
let core: CoreApi
let engine: FakeEngine
let main: string
let workspaceId: string
let first: string
let second: string

beforeEach(async () => {
  deps = fakeDeps(tempDir(), { now: () => new Date(2026, 11, 15, 23, 58).getTime() })
  core = createCore(deps)
  engine = deps.engines.codex as FakeEngine
  core.completeOnboarding('/projects')
  main = core.openAssistantConversation({ engine: 'codex', model: 'A', effort: null, approvalMode: 'ask' }).id
  const view = core.createWorkspace({
    name: 'Admissions', goal: '', deliverTo: '', format: '', folder: '/projects/admissions',
    items: ['Count', 'Report'].map((title, i) => ({
      key: title, title, engine: 'codex', model: 'A', description: '', start: null, due: null, priority: 'medium',
      dependsOn: i ? ['Count'] : []
    }))
  })
  workspaceId = view.workspace.id
  first = view.items[0]!.id
  second = view.items[1]!.id
  await core.idle()
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

function start(text = 'Check the brief') {
  core.sendMessage(main, text)
  const run = engine.last
  run.emit({ type: 'session', sessionId: run.input.sessionId ?? 'original' })
  return run
}

async function finish() {
  engine.last.finish()
  await core.idle()
}

async function ask(tool: string, args: object) {
  const reply = await callTool(core, engine.last, tool, args)
  expect(toolFailed(reply), toolText(reply)).toBe(false)
  return toolText(reply)
}

it('keeps the version returned by the first part even if another writer acts before completion', async () => {
  const long = 'a'.repeat(24_000)
  core.setWorkspaceRecord(workspaceId, long)
  start()
  await ask('read_workspace', { workspaceId, part: 2 })
  await finish()
  expect(inDirectory(start().input, workspaceId)?.read).toBe('no')
  await ask('read_workspace', { workspaceId })
  core.setWorkspaceRecord(workspaceId, long + ' changed')
  await ask('read_workspace', { workspaceId, part: 2 })
  await ask('set_due_date', { workItemId: first, due: '2027-02-01' })
  await finish()
  expect(inDirectory(start().input, workspaceId)?.read).toBe('changed')
  await ask('read_workspace', { workspaceId })
  const unsubscribe = core.onChange(change => {
    if (change.entity !== 'workspace_record') return
    unsubscribe()
    core.setWorkspaceRecord(workspaceId, 'Another edit after the Assistant wrote')
  })
  await ask('add_to_record', { workspaceId, text: 'Budget agreed' })
  await finish()
  expect(inDirectory(start().input, workspaceId)?.read).toBe('changed')
})

it('reassembles the exact record including blank lines and multi-part Unicode text', async () => {
  const notes = '  Leading spaces\r\n\n' + '📎a'.repeat(30_000) + '\nNext line\n\nLast line  \n'
  core.setWorkspaceRecord(workspaceId, notes)
  start()
  const firstPart = await ask('read_workspace', { workspaceId })
  const count = Number(firstPart.match(/^Part 1 of (\d+)\n/)?.[1])
  expect(count).toBeGreaterThan(4)
  expect(firstPart.endsWith('Last line  \n')).toBe(true)
  const fragments: string[] = []
  for (let part = 1; part <= count; part++) {
    const value = part === 1 ? firstPart : await ask('read_workspace', { workspaceId, part })
    expect(value.startsWith(`Part ${part} of ${count}\n`)).toBe(true)
    expect(value.length).toBeLessThanOrEqual(MAX_LOOKUP_CHARS)
    expect(value).not.toMatch(/[\ud800-\udfff]/u)
    const marker = part === 1 ? 'Workspace record\n' : '\n'
    fragments.push(value.slice(value.indexOf(marker) + marker.length))
  }
  expect(fragments.reverse().join('')).toBe(notes)
})

it('resends changed rules until a turn completes without invalidating a current read', async () => {
  start()
  await ask('read_workspace', { workspaceId })
  await finish()
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.prepare("UPDATE engine_session SET rulesHash = 'previous' WHERE conversationId = ?").run(main)
  } finally {
    db.close()
  }
  const run = start()
  expect(run.input.rulesUpdated).toBe(true)
  expect(inDirectory(run.input, workspaceId)?.read).toBe('yes')
  run.fail('not_logged_in')
  await core.idle()
  expect(start().input.rulesUpdated).toBe(true)
  await finish()
  expect(start().input.rulesUpdated).toBe(false)
})

it('tracks entry and dependency changes but ignores pinning, priority, approvals and identical text', async () => {
  core.setWorkspaceRecord(workspaceId, 'Brief')
  core.writeProgress(first, 'Counted')
  await core.idle()
  start()
  await ask('read_workspace', { workspaceId })
  await finish()
  core.setWorkspacePinned(workspaceId, true)
  core.setWorkspaceRecord(workspaceId, 'Brief')
  core.writeProgress(first, 'Counted')
  core.updateWorkItem(second, { priority: 'high' })
  core.updateConversationConfig(main, { approvalMode: 'read_only' })
  await core.idle()
  expect(inDirectory(start().input, workspaceId)?.read).toBe('yes')
  await finish()
  core.enterWorkItem(first)
  await finish()
  expect(inDirectory(start().input, workspaceId)?.read).toBe('changed')
  await ask('read_workspace', { workspaceId })
  await finish()
  core.updateWorkItem(second, { dependsOn: [] })
  await core.idle()
  expect(inDirectory(start().input, workspaceId)?.read).toBe('changed')
})

it('forgets committed reads on compaction even when interrupted and discards unfinished reads on restart', async () => {
  start()
  await ask('read_workspace', { workspaceId })
  await finish()
  const run = start()
  expect(inDirectory(run.input, workspaceId)?.read).toBe('yes')
  run.compact()
  run.text('Compressed')
  await waitFor(() => core.getConversationView(main).messages.some(m => m.text === 'Compressed'))
  await ask('read_workspace', { workspaceId })
  core.close()
  core = createCore(deps)
  const next = start()
  expect(next.input).toMatchObject({ sessionId: 'original', rulesUpdated: false })
  expect(inDirectory(next.input, workspaceId)?.read).toBe('no')
})

it('forgets reads on late compaction but ignores other output after a stop', async () => {
  start()
  await ask('read_workspace', { workspaceId })
  await finish()
  const run = start()
  expect(inDirectory(run.input, workspaceId)?.read).toBe('yes')
  run.text('Before stop')
  await waitFor(() => core.getConversationView(main).messages.at(-1)?.text === 'Before stop')
  const stopped = core.stopRun(main)
  run.text('After stop')
  run.compact()
  run.emit({ type: 'session', sessionId: 'late' })
  run.emit({ type: 'steps', steps: [{ text: 'Too late', status: 'in_progress' }] })
  run.emit({ type: 'tool_start', toolCallId: 'late', name: 'search', summary: 'Too late' })
  run.exit()
  await stopped
  const view = core.getConversationView(main)
  expect(view.runs.at(-1)?.status).toBe('stopped')
  expect(view.messages.at(-1)?.text).toBe('Before stop')
  expect(view.steps).toEqual([])
  expect(view.tools).toEqual([])
  const next = start().input
  expect(next).toMatchObject({ sessionId: 'original', rulesUpdated: false })
  expect(inDirectory(next, workspaceId)?.read).toBe('no')
})

it('starts with no reads or rule updates when a Claude session exceeds its context', async () => {
  engine = deps.engines.claude_code as FakeEngine
  core.updateConversationConfig(main, { engine: 'claude_code', model: 'B' })
  start()
  await ask('read_workspace', { workspaceId })
  await finish()
  const previous = start()
  expect(inDirectory(previous.input, workspaceId)?.read).toBe('yes')
  previous.fail('context_too_long')
  await core.idle()
  const next = start()
  expect(next.input).toMatchObject({ sessionId: null, rulesUpdated: false })
  expect(inDirectory(next.input, workspaceId)?.read).toBe('no')
})

it('tracks changes to the card fields a reader can see and keeps one-based dependencies', async () => {
  start()
  const items = [{ title: 'Draft', engine: 'codex' }, { title: 'Review', engine: 'codex', dependsOn: [1] }]
  await ask('propose_plan', { name: 'Exhibition', items })
  const { id: planId, draft } = core.getConversationView(main).plans[0]!
  const initial = await ask('read_workspace', { planId })
  expect(rows(initial)[2]).toMatchObject({ title: 'Review', dependsOn: [1] })
  await finish()
  const moved = { ...draft, folder: '/projects/elsewhere' }
  core.savePlanDraft(planId, moved)
  const run = start()
  expect(await ask('read_workspace', { planId })).toBe(initial)
  expect(inDirectory(run.input, planId)?.read).toBe('yes')
  await finish()
  moved.items[1]!.description = 'Check layout'
  core.savePlanDraft(planId, moved)
  expect(inDirectory(start().input, planId)?.read).toBe('changed')
  expect(rows(await ask('read_workspace', { planId }))[2]).toMatchObject({ description: 'Check layout' })
})

it('uses the latest replacement or its created Workspace as the actual read and write target', async () => {
  start()
  const items = [{ title: 'Draft', engine: 'codex' }]
  await ask('propose_plan', { name: 'Budget', items, record: ['Base cost'] })
  const original = core.getConversationView(main).plans[0]!
  await ask('propose_plan', { name: 'Budget revised', replaces: original.id, items })
  const replacement = core.getConversationView(main).plans[1]!
  await finish()
  start()
  await ask('add_to_record', { planId: original.id, text: 'Tax included' })
  await finish()
  expect(inDirectory(start().input, replacement.id)?.read).toBe('yes')
  const created = core.applyPlan(replacement.id, replacement.draft).workspace.id
  const text = await ask('read_workspace', { planId: original.id })
  expect(rows(text)[0]).toMatchObject({ id: created, name: 'Budget revised' })
  expect(text).toMatch(/Base cost[\s\S]*Tax included/)
  await ask('add_to_record', { planId: original.id, text: 'Check again' })
  await finish()
  const input = start().input
  expect(inDirectory(input, created)?.read).toBe('yes')
  expect(inDirectory(input, replacement.id)).toBeUndefined()
  expect(inDirectory(input, original.id)).toBeUndefined()
})

it.each([
  { newerRecord: ['South hall'], edited: 'older', expected: 'yes' },
  { newerRecord: ['South hall'], edited: 'newer', expected: 'no' },
  { newerRecord: [], edited: 'older', expected: 'no' },
  { newerRecord: [], edited: 'newer', expected: 'yes' }
])('uses the actual source of inherited notes when the $edited card changed and the newer record is $newerRecord', async ({ newerRecord, edited, expected }) => {
  const items = [{ title: 'Book a room', engine: 'codex' }]
  start()
  await ask('propose_plan', { name: 'Conference', items, record: ['North hall'] })
  await ask('propose_plan', { name: 'Reception', items, record: newerRecord })
  await finish()
  const [older, newer] = core.getConversationView(main).plans
  const changed = edited === 'older' ? older! : newer!
  core.savePlanDraft(changed.id, { ...changed.draft, goal: 'Seat all guests' })
  expect(inDirectory(start().input, changed.id)?.read).toBe('changed')
  await ask('propose_plan', { name: 'Reception', replaces: older!.id, items, record: [] })
  await finish()
  const replacement = core.getConversationView(main).plans.at(-1)!
  const input = start().input
  expect(inDirectory(input, older!.id)).toBeUndefined()
  expect(inDirectory(input, newer!.id)).toBeUndefined()
  expect(inDirectory(input, replacement.id)?.read).toBe(expected)
  const text = await ask('read_workspace', { planId: replacement.id })
  expect(text).toContain(newerRecord.length ? 'South hall' : 'North hall')
  expect(text).not.toContain(newerRecord.length ? 'North hall' : 'South hall')
})

it('counts a new card as read when the unseen card it supersedes had no notes', async () => {
  const card = { name: 'Exhibition', items: [{ title: 'Design', engine: 'codex' }] }
  start()
  await ask('propose_plan', card)
  await finish()
  const original = core.getConversationView(main).plans[0]!
  engine = deps.engines.claude_code as FakeEngine
  core.updateConversationConfig(main, { engine: 'claude_code', model: 'B' })
  expect(inDirectory(start().input, original.id)?.read).toBe('no')
  await ask('propose_plan', card)
  await finish()
  const replacement = core.getConversationView(main).plans.at(-1)!
  expect(inDirectory(start().input, replacement.id)?.read).toBe('yes')
})

it('rejects extra fields and invalid dates or counts in every lookup without recording a read', async () => {
  const run = start()
  for (const [tool, args] of [
    ['read_workspace', { workspaceId, part: 1.5 }], ['read_workspace', { workspaceId, includeFiles: true }],
    ['find_work_items', { workspaceId }], ['find_work_items', { dueTo: '2027-02-29' }],
    ['search_history', { query: 'Report', limit: 1 }], ['read_messages', { messageId: 'm', before: -1 }],
    ['read_messages', { messageId: 'm', after: 0.5 }], ['read_messages', { messageId: 'm', workspaceId }]
  ] as const) expect(toolFailed(await callTool(core, run, tool, args))).toBe(true)
  await ask('search_history', { query: 'Report' })
  await ask('find_work_items', {})
  await finish()
  expect(inDirectory(start().input, workspaceId)?.read).toBe('no')
})

it('preserves sidebar order on equal dates across hidden, pinned and reordered projects', async () => {
  const b = core.createWorkspace({ ...core.getWorkspaceConfig(workspaceId), name: 'Second project' })
  const c = core.createWorkspace({ ...core.getWorkspaceConfig(workspaceId), name: 'Third project' })
  core.setWorkspacePinned(workspaceId, true)
  core.setWorkspaceHidden(b.workspace.id, true)
  core.moveWorkspace(b.workspace.id, c.workspace.id, 'before')
  core.moveWorkItem(second, first, 'before')
  core.setWorkItemStatus(first, 'done')
  await core.idle()
  const input = start().input
  expect(inDirectory(input, workspaceId)?.unfinished).toBe(1)
  expect(rows(input.cordInstructions).filter(row => row.read).map(row => row.name)).toEqual([
    'Admissions', 'Second project', 'Third project'
  ])
  const items = rows(await ask('find_work_items', {}))
  expect(items.map(row => row.id)).toEqual([second, first, ...b.items.map(i => i.id), ...c.items.map(i => i.id)])
  expect(items.every(row => !('due' in row))).toBe(true)
})

it('ranks literal matches by distinct folded words and recency without inheriting parent terms', async () => {
  core.setWorkspaceRecord(workspaceId, 'Old Σ%_\nLater ς\nNewest %_')
  core.writeProgress(first, 'Before the update')
  core.writeProgress(first, 'After the update')
  await core.idle()
  start()
  expect(rows(await ask('search_history', { query: '%_ Σ σ ς' })).map(r => r.text)).toEqual([
    'Old Σ%_', 'Newest %_', 'Later ς'
  ])
  expect(rows(await ask('search_history', { query: 'admissions' })).map(r => r.kind)).toEqual(['workspace'])
  expect(rows(await ask('search_history', { query: 'update' })).map(r => r.text)).toEqual([
    'After the update', 'Before the update'
  ])
})

it('breaks timestamp ties by message order across work item conversations in scoped and global search', async () => {
  const a = core.openWorkItemConversation(first).id
  const b = core.openWorkItemConversation(second).id
  for (const [conversation, text] of [[a, 'Quote one'], [b, 'Quote two'], [a, 'Quote three']] as const) {
    core.sendMessage(conversation, text)
    await finish()
  }
  start()
  for (const args of [{ query: 'quote' }, { query: 'quote', workspaceId }]) {
    expect(rows(await ask('search_history', args)).map(hit => hit.text)).toEqual(['Quote three', 'Quote two', 'Quote one'])
  }
})

it('keeps a target that fits even when most surrounding messages have to be omitted', async () => {
  const original = 'Verbatim ' + 'a'.repeat(MAX_LOOKUP_CHARS - 470)
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    const insert = db.prepare(`
      INSERT INTO message (id, conversationId, author, text, createdAt, delivery)
      VALUES (?, ?, 'user', ?, 1, 'sent')
    `)
    for (let i = 0; i <= 40; i++) insert.run('m' + i, main, i === 20 ? original : 'n'.repeat(700))
  } finally {
    db.close()
  }
  start()
  const result = await ask('read_messages', { messageId: 'm20', before: 20, after: 20 })
  expect(result.length).toBeLessThanOrEqual(MAX_LOOKUP_CHARS)
  expect(rows(result)[0]?.text).toBe(original)
  expect(result).toMatch(/omitted/i)
})

it('excludes all current inputs, queued messages and unfinished replies from both history tools', async () => {
  const previous = start('Earlier question')
  previous.text('Earlier answer')
  core.sendMessage(main, 'Current input one')
  const input = core.sendMessage(main, 'Current input two')
  previous.finish()
  await waitFor(() => engine.last !== previous)
  const run = engine.last
  run.text('Current reply')
  const queued = core.sendMessage(main, 'Current queued')
  await waitFor(() => core.getConversationView(main).messages.some(m => m.text === 'Current reply'))
  const messages = core.getConversationView(main).messages
  const earlier = messages.find(m => m.text === 'Earlier answer')!
  for (const message of messages.filter(m => m.text.startsWith('Current'))) {
    expect(toolFailed(await callTool(core, run, 'read_messages', { messageId: message.id }))).toBe(true)
  }
  expect(rows(await ask('search_history', { query: 'Current' }))).toEqual([])
  expect(rows(await ask('read_messages', { messageId: earlier.id })).map(r => r.text)).toEqual(['Earlier question', 'Earlier answer'])
  expect(core.search('Current').hits.map(hit => hit.id)).toContain(queued.id)
  expect(core.search('Current').hits.map(hit => hit.id)).toContain(input.id)
})

it('counts serialized escapes and keeps the requested original message before its neighbors', async () => {
  const user = start('Small neighbor')
  const original = 'Start "📎"\n'.repeat(5000)
  user.text(original)
  await finish()
  const messageId = core.getConversationView(main).messages.find(m => m.text === original)!.id
  start()
  const result = await ask('read_messages', { messageId })
  expect(result.length).toBeLessThanOrEqual(MAX_LOOKUP_CHARS)
  const message = rows(result).find(r => r.messageId === messageId)!
  expect(message.from).toBe('assistant')
  expect(String(message.text).length).toBeGreaterThan(MAX_LOOKUP_CHARS * 0.75)
  expect(original.startsWith(String(message.text))).toBe(true)
  expect(String(message.text)).not.toMatch(/[\ud800-\udfff]/u)
  expect(result).toMatch(/omitted|cut/i)
})

it('discards an in-flight history search when the user stops the run', async () => {
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.prepare(`
      WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 5000)
      INSERT INTO message (id, conversationId, author, text, createdAt, delivery)
      SELECT 'old-' || n, ?, 'user', 'Prior discussion', n, 'sent' FROM ids
    `).run(main)
  } finally {
    db.close()
  }
  const run = start()
  const pending = callTool(core, run, 'search_history', { query: 'Prior' })
  const stopped = core.stopRun(main)
  run.exit()
  await stopped
  const reply = await pending
  expect(reply.status).toBe(401)
  expect(reply.body).toBeNull()
})

it('searches a hundred thousand messages without losing rare matches or the newest tied results', async () => {
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    const insert = db.prepare(`
      INSERT INTO message (id, conversationId, author, text, createdAt, delivery)
      VALUES (?, ?, 'user', ?, ?, 'sent')
    `)
    const body = 'Review the current attendance list and send an updated quote for the next meeting. '.repeat(2)
    db.transaction(() => {
      for (let i = 1; i <= 100_000; i++) {
        const suffix = i === 42 ? 'Orchid Studio' : i % 100 === 0 ? 'studio' : 'pending'
        insert.run('msg-' + i, main, body + suffix, 1)
      }
    })()
  } finally {
    db.close()
  }
  start()
  const input = new Promise<string>(resolve => setImmediate(() => {
    core.setWorkspaceRecord(workspaceId, 'Orchid studio added after the search began')
    resolve('input handled')
  }))
  const pending = ask('search_history', { query: 'STUDIO orchid Studio' })
  const firstEvent = await Promise.race([input, pending.then(() => 'search finished')])
  const matches = await pending
  await input
  expect(firstEvent).toBe('input handled')
  expect(matches.split('\n')[0]).toMatch(/1001/)
  expect(rows(matches).map(hit => hit.messageId)).toEqual([
    'msg-42', ...Array.from({ length: 19 }, (_, i) => 'msg-' + (100_000 - i * 100))
  ])
  expect(rows(await ask('search_history', { query: 'orchid' })).map(hit => hit.kind)).toContain('record')
}, 15_000)
