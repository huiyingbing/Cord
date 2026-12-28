import { rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreDeps } from '../../contracts/core.js'
import { callTool, FakeEngine, fakeDeps, tempDir, toolFailed } from '../../tests/acceptance/helpers.js'
import { initializeDatabase, migrations } from '../db/database.js'
import { createCore } from '../index.js'

let core: CoreApi
let deps: CoreDeps
let engine: FakeEngine
let now: number
const date = (month: number, day: number, hour = 12, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime()
const file = () => join(deps.dataDir, CORE_DB_FILENAME)

beforeEach(() => {
  now = date(3, 7, 23, 59)
  deps = fakeDeps(tempDir(), { now: () => now })
  engine = deps.engines.codex as FakeEngine
  const db = new Database(file())
  try {
    initializeDatabase(db, migrations.slice(0, 10))
    db.prepare(`
      INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
        VALUES ('w', 'Team briefing', '/test', 'Check totals', 'Team', 'Spreadsheet', ?)
    `).run(now)
    db.exec(`
      INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
        VALUES ('i', 'w', 'Summarize', '', 0, 'codex', 'A', 'medium', 2);
      INSERT INTO conversation VALUES ('main', 'assistant', '{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}', 1, NULL);
      INSERT INTO run (id, conversationId, engine, model, approvalMode, attempt, status, startedAt, endedAt)
        VALUES ('run', 'main', 'codex', 'A', 'ask', 1, 'completed', 1, 2);
      INSERT INTO message (id, conversationId, author, text, createdAt, runId) VALUES ('answer', 'main', 'agent', 'I suggest adding a work item', 2, 'run');
      INSERT INTO message (id, conversationId, author, text, createdAt) VALUES ('msg', 'main', 'assistant', 'Remember to summarize', 3);
      INSERT INTO reminder (id, workspaceId, workItemId, messageId, kind, due, coversNext, createdAt)
        VALUES ('r', 'w', 'i', 'msg', 'due', '2026-03-08', 0, 3);
      INSERT INTO overview_reminder VALUES ('w', 1, 0, 'Old reminder', 'null', NULL, NULL);
      UPDATE user_memory SET text = 'Reply in Chinese';
    `)
    const item = {
      key: 'i', title: 'Summarize', description: '', engine: 'codex', model: 'A',
      priority: 'medium', start: null, due: null, dependsOn: []
    }
    const plan = JSON.stringify({
      name: 'Team briefing', folder: '/test', goal: 'Check totals', deliverTo: 'Team', format: 'Spreadsheet', deadline: null,
      items: [item, { ...item, key: 'new', title: 'Check figures' }]
    })
    db.prepare(`
      INSERT INTO plan (id, conversationId, runId, workspaceId, proposed, draft, createdAt)
        VALUES ('pending', 'main', 'run', 'w', ?, ?, 2)
    `).run(plan, plan)
  } finally {
    db.close()
  }
  core = createCore(deps)
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

it('preserves Workspace data, memory, reminders and chat on v10 upgrade without backfilling usage', () => {
  expect(core.schemaVersion()).toBe(20)
  expect(core.getWorkspace('w').items).toMatchObject([{ title: 'Summarize' }])
  expect(core.getMemory().text).toBe('Reply in Chinese')
  expect(core.getOverviewReminder('w').text).toBe('Old reminder')
  expect(core.getConversationView('main')).toMatchObject({
    messages: [{ text: 'I suggest adding a work item' }, { text: 'Remember to summarize' }], reminders: [{ id: 'r', messageId: 'msg', actedAt: null }]
  })
  expect(core.listUsage()).toEqual([])
  core.markReminderActed('r')
  expect(core.listUsage()).toMatchObject([{ workspaceId: 'w', workItemId: 'i', data: { event: 'reminder_action', kind: 'due' } }])
})

it('applies a pending v10 plan after upgrade and counts only the newly proposed work item', () => {
  const plan = core.getConversationView('main').plans[0]!
  expect(plan.draft.items.map(i => i.title)).toEqual(['Summarize', 'Check figures'])
  expect(core.applyPlan(plan.id, plan.draft).items.map(i => i.title)).toEqual(['Summarize', 'Check figures'])
  expect(core.listUsage().map(r => r.data)).toEqual([
    { event: 'plan_confirmed', planId: 'pending', proposed: 1, added: 0, removed: 0, changed: 0 }
  ])
})

it('rolls back status, usage and notifications on a foreign key failure and notifies listeners only on commit', () => {
  const db = new Database(file())
  const seen: string[] = []
  core.onChange(change => {
    if (change.entity === 'usage') seen.push(core.listUsage()[0]?.data.event ?? 'empty')
  })
  try {
    db.exec(`
      CREATE TABLE blocked (id TEXT REFERENCES work_item(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER fail_commit AFTER UPDATE OF status ON work_item
        BEGIN INSERT INTO blocked VALUES ('unknown'); END;
    `)
    expect(() => core.setWorkItemStatus('i', 'done')).toThrow(/FOREIGN KEY/)
    expect(core.getWorkspace('w').items[0]!.status).toBe('todo')
    expect(core.listUsage()).toEqual([])
    expect(seen).toEqual([])
    db.exec('DROP TRIGGER fail_commit')
    core.setWorkItemStatus('i', 'done')
    core.clearUsage()
    expect(seen).toEqual(['work_item_status_changed', 'empty'])
  } finally {
    db.close()
  }
})

it.each([2026, 2028])('clamps the three-month cutoff to the last day of February in %i and drops records one millisecond older', year => {
  const end = new Date(year, 1, year === 2028 ? 29 : 28, 13, 4, 5, 123).getTime()
  now = end - 1
  core.recordUsage({ event: 'app_open' })
  now = end
  core.recordUsage({ event: 'app_open' })
  now = new Date(year, 4, 31, 13, 4, 5, 123).getTime()
  expect(core.listUsage().map(r => r.at)).toEqual([end])
  expect(core.exportUsageCsv().split('\r\n')).toHaveLength(3)
  if (year === 2028) {
    core.close()
    core = createCore(deps)
  } else {
    core.recordUsage({ event: 'app_open' })
  }
  now = end
  expect(core.listUsage().map(r => r.at)).not.toContain(end - 1)
  expect(core.listUsage().map(r => r.at)).toContain(end)
})

it('counts work item activity by local day across the spring clock change and excludes the main chat', async () => {
  core.sendMessage('main', 'Saturday')
  engine.last.finish()
  await core.idle()
  const item = core.openWorkItemConversation('i')
  now = date(3, 8, 0, 1)
  core.sendMessage(item.id, 'Sunday')
  engine.last.finish()
  await core.idle()
  now = date(3, 8, 23, 59)
  core.sendMessage(item.id, 'Still Sunday')
  engine.last.finish()
  await core.idle()
  now = date(3, 9, 0, 1)
  core.setWorkItemStatus('i', 'in_progress')
  core.deliverWorkspace('w')
  expect(core.listUsage()[0]!.data).toEqual({ event: 'workspace_delivered', items: 1, days: 2, activeDays: 2 })
})

it('counts the 25-hour fall day once and logs work item errors without recording background errors', async () => {
  now = date(11, 1, 0, 1)
  engine.overviewReply = { fail: 'network' }
  engine.summaryReply = { fail: 'crashed' }
  core.setWorkItemStatus('i', 'in_progress')
  const session = core.enterWorkItem('i')
  engine.last.finish()
  await core.idle()
  now = date(11, 1, 23, 59)
  core.sendMessage(session.id, 'Continue')
  engine.last.fail('session_in_use')
  await core.idle()
  core.deliverWorkspace('w')
  await core.idle()
  expect(core.listUsage()[0]!.data).toEqual({ event: 'workspace_delivered', items: 1, days: 239, activeDays: 1 })
  expect(core.listUsage().filter(r => r.data.event === 'engine_error')).toMatchObject([{
    workspaceId: 'w', workItemId: 'i', data: { engine: 'codex', kind: 'session_in_use', interrupted: true }
  }])
})

it('counts only newly proposed items by key after clearing usage and ignores settings and model switches', async () => {
  core.sendMessage('main', 'Add another work item')
  const reply = await callTool(core, engine.last, 'propose_plan', {
    workspaceId: 'w', items: [{ title: 'Review', engine: 'codex', model: 'A' }]
  })
  expect(toolFailed(reply)).toBe(false)
  const plan = core.getConversationView('main').plans[0]!
  expect(core.listUsage()).toMatchObject([{ workspaceId: 'w', data: { event: 'plan_proposed', items: 1 } }])
  core.clearUsage()
  plan.draft.items.reverse()
  plan.draft.items[0]!.priority = 'high'
  core.applyPlan(plan.id, plan.draft)
  const config = core.getWorkspaceConfig('w')
  core.updateWorkspace('w', { ...config, items: [{ ...config.items[0]!, key: 'another' }] })
  const session = core.openWorkItemConversation(core.getWorkspace('w').items[0]!.id)
  core.updateConversationConfig(session.id, { model: 'B' })
  expect(core.listUsage().map(r => r.data)).toEqual([
    { event: 'plan_confirmed', planId: plan.id, proposed: 1, added: 0, removed: 0, changed: 1 }
  ])
})

it('orders CSV fields, quotes commas, double quotes and line breaks and rejects invalid entry points', () => {
  deps.appVersion = '1,"a"\nb'
  expect(() => core.updateWorkItem('i', { model: 'private-model' }, 'private' as 'info')).toThrow()
  expect(() => core.setWorkItemStatus('i', 'done', 'private' as 'board')).toThrow()
  core.updateWorkItem('i', { priority: 'high', model: 'B', title: 'Renamed' }, 'info')
  const csv = core.exportUsageCsv()
  expect(csv).toContain('work_item_edited,w,i,fields=title|model|priority; entry=info,"1,""a""\nb",')
  expect(core.listUsage()).toHaveLength(1)
})
