import { rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreChange, type CoreDeps } from '../../contracts/core.js'
import { callTool, FAKE_ENGINE_CONTEXT, FakeEngine, fakeDeps, tempDir, waitFor } from '../../tests/acceptance/helpers.js'
import { approvalContext } from '../coordinator/fixtures/approval-context.js'
import { initializeDatabase, migrations } from '../db/database.js'
import { createCore } from '../index.js'

let deps: CoreDeps
let core: CoreApi
let engine: FakeEngine
const main = () => core.openAssistantConversation({ engine: 'codex', model: 'A', approvalMode: 'custom', effort: null }).id

beforeEach(() => {
  deps = fakeDeps(tempDir(), { now: () => new Date(2026, 11, 31, 23, 30).getTime() })
  engine = deps.engines.codex as FakeEngine
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    initializeDatabase(db, migrations.slice(0, 9))
    db.exec(`
      INSERT INTO workspace (id, name, folder, goal, deliverTo, format, deadline, createdAt)
        VALUES ('w', 'Annual report', '/test', 'Summarize the data', 'Board of directors', 'PDF', '2027-01-08', 1);
      INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
        VALUES ('a', 'w', 'Draft', '', 0, 'claude_code', 'B', 'medium', 2),
               ('b', 'w', 'Review', '', 1, 'codex', 'A', 'medium', 3);
      INSERT INTO dependency VALUES ('b', 'a', 0);
      INSERT INTO conversation VALUES ('session', 'work_item', '{"approvalMode":"ask"}', 4, 'a');
      INSERT INTO message (id, conversationId, author, text, createdAt, delivery)
        VALUES ('u', 'session', 'user', 'Check the data first', 5, 'sent');
      INSERT INTO progress (id, workItemId, author, text, sourceMessageId, createdAt)
        VALUES ('p', 'a', 'claude_code', 'Reporting rules need verification', 'u', 6);
      INSERT INTO background (id, workspaceId, text, author, createdAt, updatedAt)
        VALUES ('bg', 'w', 'Use the fiscal year', 'user', 7, 7);
      UPDATE user_memory SET text = 'I am a teacher';
    `)
  } finally {
    db.close()
  }
  core = createCore(deps)
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

it('preserves v9 work items, message sources, notes and memory and defers reminders until a main chat exists', async () => {
  expect(core.schemaVersion()).toBe(20)
  expect(core.getWorkspace('w')).toMatchObject({ nextItemId: 'a', items: [{ id: 'a' }, { id: 'b', dependsOn: ['a'] }] })
  expect(core.getConversationView('session')).toMatchObject({ messages: [{ id: 'u', text: 'Check the data first' }], reminders: [] })
  expect(core.listProgress('a')).toMatchObject([{ id: 'p', text: 'Reporting rules need verification', sourceMessageId: 'u' }])
  expect(core.getWorkspaceRecord('w')).toEqual({ workspaceId: 'w', text: 'Use the fiscal year', updatedAt: 7 })
  expect(core.getMemory().text).toBe('I am a teacher')
  core.updateWorkItem('a', { due: '2027-01-01' })
  core.checkReminders()
  await core.idle()
  expect(engine.overviews).toHaveLength(0)
  const id = main()
  expect(core.getConversationView(id).reminders).toEqual([])
  core.checkReminders()
  expect(core.getConversationView(id).reminders).toMatchObject([{ kind: 'due', workItemId: 'a' }])
  expect(core.getConversationView('session').reminders).toEqual([])
})

it('prioritizes follow-ups over a queued overview and uses the latest context once without posting to chat', async () => {
  deps.engineContext = approvalContext
  core.setWorkDefault('codex', { approvalMode: 'read_only' })
  const id = main()
  core.sendMessage(id, 'First turn')
  expect(engine.last.input.approvalMode).toBe('read_only')
  core.writeProgress('a', 'Old reporting rules')
  core.updateWorkItem('b', { title: 'Double-check', due: '2027-01-09' })
  core.writeProgress('a', 'Proposed new reporting rules')
  core.checkReminders()
  core.sendMessage(id, 'One more thing')
  engine.last.finish()
  await waitFor(() => engine.runs.length === 2)
  expect(engine.overviews).toHaveLength(0)
  expect(engine.last.input.prompt).toBe('One more thing')
  core.setCustomInstructions('Be concise')
  core.updateConversationConfig(id, { model: 'new-model' })
  engine.overviewReply = '{"text":"Verify the reporting rules","workItem":2}'
  engine.last.finish()
  await core.idle()
  expect(engine.overviews).toHaveLength(1)
  const { input } = engine.overviews[0]!
  expect(input).toMatchObject({ model: 'new-model', customInstructions: 'Be concise', memory: '', approvalMode: 'ask' })
  for (const field of ['Summarize the data', 'Board of directors', 'PDF', '2027-01-09', 'Use the fiscal year', 'Double-check', 'Proposed new reporting rules']) {
    expect(input.prompt).toContain(field)
  }
  expect(input.prompt).not.toMatch(/Old reporting rules|Reporting rules need verification|Check the data first/)
  expect(input.prompt).toContain('"informalUserNote":true')
  expect(core.getOverviewReminder('w').action).toEqual({ kind: 'open_item', workItemId: 'b' })
  expect(core.getConversationView(id).runs).toHaveLength(2)
  expect(core.getConversationView(id).messages).toHaveLength(4)
})

it('updates the overview without asking users to reconfirm decisions and preserves legacy notes verbatim', async () => {
  main()
  const choice = 'Use the fiscal year, with the start date still to check.'
  core.setWorkspaceRecord('w', choice)
  core.writeProgress('a', 'Drafted the report')
  await core.idle()
  const prompt = engine.overviews.at(-1)!.input.prompt
  expect(prompt).toContain(choice)
  expect(prompt).not.toMatch(/暂定|已定|tentative/i) // Chinese on purpose: Checks that the prompt does not introduce old Chinese decision labels.
  expect(prompt).toMatch(/do not ask .*confirm/i)
  expect(prompt).toContain('unfinished tasks')

  const previous = '已定 — Use the calendar year.' // Chinese on purpose: An existing note with a legacy Chinese label must be passed through verbatim.
  core.setWorkspaceRecord('w', previous)
  core.writeProgress('a', 'Revised the report')
  await core.idle()
  expect(engine.overviews.at(-1)!.input.prompt).toContain(previous)
})

it('cancels active and queued overview rewrites on Workspace deletion and resumes chat without late results', async () => {
  const id = main()
  engine.overviewReply = 'hold'
  core.writeProgress('a', 'First draft ready')
  await waitFor(() => engine.overviews.length === 1)
  const run = engine.overviews[0]!
  core.writeProgress('a', 'Revised')
  expect(core.sendMessage(id, 'Continue')).toMatchObject({ delivery: 'queued' })
  core.deleteWorkspace('w')
  await waitFor(() => run.stopRequested)
  run.text('{"text":"Late suggestion","workItem":1}')
  run.exit()
  await waitFor(() => engine.runs.length === 1)
  expect(engine.last.input.prompt).toBe('Continue')
  engine.last.finish()
  await core.idle()
  expect(engine.overviews).toHaveLength(1)
  expect(core.listWorkspaces()).toEqual([])
  expect(() => core.getOverviewReminder('w')).toThrow(/WORKSPACE_NOT_FOUND/)
  expect(core.getConversationView(id).messages.map(m => m.text)).not.toContain('Late suggestion')
})

it('resumes unfinished overviews on the first check after restart and stops without retry if approval is needed', async () => {
  main()
  engine.overviewReply = 'hold'
  core.writeProgress('a', 'Checking the data')
  await waitFor(() => engine.overviews.length === 1)
  const first = engine.overviews[0]!
  core.close()
  first.text('{"text":"Old reminder","workItem":1}')
  first.finish()
  core = createCore(deps)
  await core.idle()
  expect(engine.overviews).toHaveLength(1)
  core.checkReminders()
  await waitFor(() => engine.overviews.length === 2)
  core.checkReminders()
  const second = engine.overviews[1]!
  second.text('{"text":"Incomplete","workItem":2}')
  second.emit({ type: 'approval_request', request: {
    requestId: 'p', kind: 'command', summary: 'Run a command', paths: [], command: 'pwd'
  } })
  await waitFor(() => second.stopRequested)
  expect(second.approvals).toEqual([])
  second.exit()
  await core.idle()
  core.close()
  core = createCore(deps)
  core.checkReminders()
  await core.idle()
  expect(engine.overviews).toHaveLength(2)
  expect(core.getOverviewReminder('w').text).toBe('overview.nextNoDate{title=Draft}')
})

it('combines due and ready reminders, avoids duplicates on date changes and keeps the message after deletion', async () => {
  const id = main()
  core.sendMessage(id, 'Keep the main chat busy')
  core.updateWorkItem('b', { due: '2027-01-02' })
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  deps.now = () => new Date(2027, 0, 1, 0).getTime()
  core.setWorkItemStatus('a', 'done')
  const [reminder] = core.getConversationView(id).reminders
  expect(reminder).toMatchObject({ kind: 'due', workItemId: 'b' })
  expect(changes).toContainEqual({ entity: 'message', id: reminder!.messageId, conversationId: id })
  expect(changes).toContainEqual({ entity: 'reminder', id: reminder!.id })
  core.updateWorkItem('b', { due: null })
  core.updateWorkItem('b', { due: '2027-01-02' })
  expect(core.getConversationView(id).reminders).toEqual([reminder])
  const config = core.getWorkspaceConfig('w')
  config.items.pop()
  core.updateWorkspace('w', config)
  const view = core.getConversationView(id)
  expect(view.reminders).toMatchObject([{ kind: 'deliver' }])
  expect(view.messages.find(m => m.id === reminder!.messageId)?.text).toContain('reminder.dueTomorrow')
  expect(() => core.markReminderActed(reminder!.id)).toThrow()
  engine.last.finish()
  await core.idle()
  expect(engine.overviews).toHaveLength(0)
})

it('uses the latest reset date and checks quota for the new engine before starting an overview', async () => {
  main()
  const contexts = structuredClone(FAKE_ENGINE_CONTEXT)
  deps.engineContext = () => contexts
  contexts[1]!.quota = [4, 2].map(day => ({
    kind: 'weekly', usedPercent: 100, resetsAt: new Date(2027, 0, day).getTime()
  }))
  core.writeProgress('a', 'Look at the data first')
  await core.idle()
  expect(core.getOverviewReminder('w').text).toContain('date.short{m=1,d=4,')
  expect(engine.overviews).toHaveLength(0)
  contexts[0]!.available = false
  core.updateConversationConfig('session', { engine: 'codex', model: 'A' })
  await core.idle()
  expect(core.getOverviewReminder('w').text).toBe('overview.nextNoDate{title=Draft}')
  expect(engine.overviews).toHaveLength(0)
})

it('refreshes the overview once per tool update or summary and marks only user notes as informal', async () => {
  main()
  const agent = deps.engines.claude_code as FakeEngine
  core.sendMessage('session', 'Write the first draft')
  await callTool(core, agent.last, 'update_progress', { text: 'Draft complete' })
  agent.last.finish()
  await core.idle()
  expect(engine.overviews).toHaveLength(1)
  expect(engine.overviews[0]!.input.prompt).toContain('Draft complete')
  engine.summaryReply = 'Budget needs verification'
  core.sendMessage('session', 'Check once more')
  agent.last.finish()
  await core.idle()
  expect(engine.overviews).toHaveLength(2)
  expect(engine.overviews[1]!.input.prompt).toContain('Budget needs verification')
  expect(engine.overviews[1]!.input.prompt).toContain('"informalUserNote":false')
  expect(engine.overviews[1]!.input.prompt).not.toContain('Draft complete')
  expect(core.listProgress('a').at(-1)?.author).toBe('assistant')
})

it('notifies on quota changes and restores the original overview after reset even if the language changes', async () => {
  main()
  const contexts = structuredClone(FAKE_ENGINE_CONTEXT)
  deps.engineContext = () => contexts
  engine.overviewReply = '{"text":"Verify the reporting rules","workItem":1}'
  core.writeProgress('a', 'Waiting for finance to reply')
  await core.idle()
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  contexts[1]!.quota = [{ kind: 'weekly', usedPercent: 100, resetsAt: deps.now() + 100 }]
  core.checkReminders()
  const exhausted = core.getOverviewReminder('w')
  expect(exhausted.text).toContain('overview.quotaOut')
  expect(changes).toEqual([{ entity: 'reminder', id: 'w' }])
  const t = deps.t
  deps.t = (key, params) => 'en/' + t(key, params)
  core.checkReminders()
  expect(core.getOverviewReminder('w')).toEqual(exhausted)
  expect(changes).toHaveLength(1)
  const before = deps.now()
  deps.now = () => before + 100
  core.checkReminders()
  expect(core.getOverviewReminder('w').text).toBe('Verify the reporting rules')
  expect(changes).toEqual([{ entity: 'reminder', id: 'w' }, { entity: 'reminder', id: 'w' }])
  await core.idle()
  expect(engine.overviews).toHaveLength(1)
})

it('immediately replaces the interruption notice with the active quota warning on retry', async () => {
  const run = core.sendMessage('session', 'Verify')
  core.close()
  const contexts = structuredClone(FAKE_ENGINE_CONTEXT)
  contexts[1]!.quota = [{ kind: 'weekly', usedPercent: 100, resetsAt: null }]
  deps.engineContext = () => contexts
  core = createCore(deps)
  const previous = core.getConversationView('session').runs.at(-1)!
  expect(previous.userMessageIds).toEqual([run.id])
  expect(core.getOverviewReminder('w').text).toContain('overview.interrupted')
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  core.retryRun(previous.id)
  expect(changes).toContainEqual({ entity: 'reminder', id: 'w' })
  expect(core.getOverviewReminder('w').text).toContain('overview.quotaOutNoDate')
  const agent = deps.engines.claude_code as FakeEngine
  agent.last.fail('quota_exhausted')
  await core.idle()
})

it('waits for the new overview of the remaining work item after an active work item is deleted', async () => {
  main()
  const agent = deps.engines.claude_code as FakeEngine
  core.sendMessage('session', 'Verify')
  let idle = false
  const done = core.idle().then(() => { idle = true })
  engine.overviewReply = 'hold'
  const config = core.getWorkspaceConfig('w')
  config.items.shift()
  core.updateWorkspace('w', config)
  agent.last.exit()
  await waitFor(() => engine.overviews.length === 1)
  expect(idle).toBe(false)
  const run = engine.overviews[0]!
  run.text('{"text":"Ready for review","workItem":1}')
  run.finish()
  await done
  expect(core.getOverviewReminder('w')).toEqual({
    workspaceId: 'w', text: 'Ready for review', action: { kind: 'open_item', workItemId: 'b' }
  })
})

it('orders reminders by Workspace creation and work item position and skips overdue dates and empty Workspaces', async () => {
  core.close()
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.exec(`
      INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt, pinned) VALUES
        ('w2', 'Another project', '/test', '', '', '', 8, 1), ('w3', 'Empty', '/test', '', '', '', 9, 0);
      INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
        VALUES ('c', 'w2', 'Send', '', 0, 'codex', 'A', 'medium', 9),
               ('d', 'w2', 'Archive', '', 1, 'codex', 'A', 'medium', 9);
    `)
  } finally {
    db.close()
  }
  core = createCore(deps)
  core.updateWorkItem('a', { due: '2027-01-01' })
  core.updateWorkItem('b', { due: '2026-12-31' })
  core.updateWorkItem('c', { due: '2026-12-30' })
  core.updateWorkItem('d', { due: '2026-12-31' })
  const id = main()
  core.checkReminders()
  expect(core.getConversationView(id).reminders.map(row => row.workItemId)).toEqual(['a', 'b', 'd'])
  expect(core.getWorkspace('w3').nextItemId).toBeNull()
  expect(core.getOverviewReminder('w3')).toEqual({ workspaceId: 'w3', text: 'overview.empty', action: null })
  await core.idle()
  expect(engine.overviews).toHaveLength(0)
})

it('rolls back messages, deduplication, status and history if a reminder or delivery message fails', async () => {
  const id = main()
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.exec(`CREATE TRIGGER fail_reminder BEFORE INSERT ON reminder
      BEGIN SELECT RAISE(ABORT, 'reminder failed'); END;`)
    expect(() => core.updateWorkItem('a', { due: '2027-01-01' })).toThrow('reminder failed')
    expect(core.getConversationView(id)).toMatchObject({ messages: [], reminders: [] })
    expect(core.getWorkspace('w').items[0]!.due).toBeNull()
    expect(core.listActivity('w')).toEqual([])
    db.exec('DROP TRIGGER fail_reminder')
    core.updateWorkItem('a', { due: '2027-01-01' })
    await core.idle()
    expect(core.getConversationView(id).reminders).toMatchObject([{ kind: 'due' }])
    db.exec(`CREATE TRIGGER fail_delivery BEFORE INSERT ON message WHEN NEW.author = 'assistant'
      BEGIN SELECT RAISE(ABORT, 'delivery failed'); END;`)
    expect(() => core.deliverWorkspace('w')).toThrow('delivery failed')
    expect(core.getWorkspace('w').workspace).toMatchObject({ status: 'active', deliveredAt: null })
    expect(core.listActivity('w')).toHaveLength(1)
    expect(db.pragma('foreign_key_check')).toEqual([])
  } finally {
    db.close()
  }
})
