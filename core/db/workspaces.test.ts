import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreChange, type CoreDeps } from '../../contracts/core.js'
import { callTool, FAKE_ENGINE_CONTEXT, FakeEngine, fakeDeps, nameLine, rows, tempDir, toolText } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'

let deps: CoreDeps
let core: CoreApi
let engine: FakeEngine
let id: string
const item = { title: 'Draft', engine: 'codex', model: 'codex-model-b' }
const proposal = { name: 'Meeting/1:2', goal: 'Submit the agenda', items: [item, { ...item, title: 'Review', dependsOn: [1] }] }
const view = () => core.getConversationView(id)

beforeEach(() => {
  deps = fakeDeps(tempDir())
  engine = deps.engines.codex as FakeEngine
  core = createCore(deps)
  core.completeOnboarding('/test')
  id = core.openAssistantConversation({ engine: 'codex', model: 'A', approvalMode: 'ask', effort: null }).id
  core.sendMessage(id, 'Plan the meeting')
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

async function propose(args: unknown = proposal) {
  const reply = await callTool(core, engine.last, 'propose_plan', args)
  expect(reply.body).toMatchObject({ result: { content: [{ type: 'text' }] } })
  expect(reply.body).not.toMatchObject({ result: { isError: true } })
  return view().plans.at(-1)!
}

it('retains the approval mode set at creation even if the engine default changes before first use', () => {
  const created = core.createWorkspace({
    name: 'Approvals', folder: '/test/Approvals', goal: '', format: '', deliverTo: '',
    items: [{ key: 'a', title: 'Verify', engine: 'codex', model: 'A', description: '', priority: 'medium',
      start: null, due: null, dependsOn: [] }]
  })
  deps.engineContext = () => FAKE_ENGINE_CONTEXT.map(context => ({
    ...context, approvalModes: [], defaultApprovalMode: null
  }))
  expect(core.openWorkItemConversation(created.items[0]!.id).config.approvalMode).toBe('ask')
})

it('rejects duplicate names but allows manual Workspaces to share a folder without changing plans or chat', async () => {
  const plan = await propose()
  const before = view()
  const config = {
    ...plan.draft, deliverTo: 'Team', format: 'PDF',
    items: plan.draft.items.map(row => ({ ...row, priority: 'high' as const }))
  }
  const first = core.createWorkspace(config)
  expect(() => core.createWorkspace(config)).toThrow('CORE_NAME_TAKEN')
  expect(core.listWorkspaces()).toEqual([first])
  const second = core.createWorkspace({ ...config, name: 'Another meeting' })
  expect(second.workspace.id).not.toBe(first.workspace.id)
  expect(second.items[0]!.id).not.toBe(first.items[0]!.id)
  for (const { workspace, items } of [first, second]) {
    expect(workspace).toMatchObject({ goal: 'Submit the agenda', deliverTo: 'Team', format: 'PDF' })
    expect(items[1]).toMatchObject({ priority: 'high', dependsOn: [items[0]!.id] })
  }
  expect(view()).toEqual(before)
})

it('keeps the proposal when no engines are available and falls back to the first model if no default exists', async () => {
  deps.engineContext = () => []
  const first = await propose()
  expect(first.draft).toMatchObject({
    folder: '/test/Meeting-1-2', deliverTo: '', format: '',
    items: [{ ...item, due: null, priority: 'medium', description: '' }, { title: 'Review' }]
  })
  deps.engineContext = () => [{ ...FAKE_ENGINE_CONTEXT[1]!, defaultModel: null }]
  const second = await propose()
  expect(second.draft.items[0]).toMatchObject({ engine: 'claude_code', model: 'claude_code-model-a' })
  expect(view().plans.map(p => p.id)).toEqual([first.id, second.id])
})

it('explains why blank names, empty titles and out-of-range dependencies invalidate a proposal', async () => {
  for (const args of [
    { items: [item] }, { name: '  ', items: [item] }, { name: 'A', items: [{ ...item, title: '  ' }] },
    { name: 'A', items: [{ ...item, dependsOn: [0] }] }, { ...proposal, conversationId: 'another' }
  ]) {
    const reply = await callTool(core, engine.last, 'propose_plan', args)
    expect(reply.body).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: expect.stringMatching(/\S/) }] } })
  }
  expect(view().plans).toEqual([])
})

it('resolves forward dependencies among new work items without changing existing items or Workspace details', async () => {
  const original = await propose()
  const ws = core.applyPlan(original.id, original.draft)
  deps.engineContext = () => [FAKE_ENGINE_CONTEXT[1]!]
  const workspaceId = ws.workspace.id
  const extra = await propose({
    workspaceId, name: 'Alias', goal: 'Ignore this', items: [{ ...item, title: 'Send', dependsOn: [2] }, { ...item, title: 'Revise' }]
  })
  expect(extra.draft).toMatchObject({ name: proposal.name, goal: 'Submit the agenda', folder: '/test/Meeting-1-2' })
  expect(extra.draft.items[2]!.dependsOn).toEqual([extra.draft.items[3]!.key])
  const result = core.applyPlan(extra.id, extra.draft)
  expect(result.items.slice(0, 2)).toEqual(ws.items)
  expect(result.items[2]!.dependsOn).toEqual([result.items[3]!.id])
  expect(view().messages.at(-1)?.text).toBe('assistant.workspaceUpdated{name=Meeting/1:2}')
  expect(core.listActivity(workspaceId)[0]).toMatchObject({
    actor: 'user', text: 'activity.workspaceEdited{changes=activity.change.added{title=Send}activity.separatoractivity.change.added{title=Revise}}'
  })
  expect(core.applyPlan(extra.id, extra.draft)).toEqual(result)
  expect(core.listActivity(workspaceId)).toHaveLength(2)
})

it('dates only new work items after midnight and leaves the Workspace, draft and chat intact on date conflicts', async () => {
  deps.now = () => new Date(2026, 11, 31, 23, 59).getTime()
  const original = await propose({ name: 'Report', items: [item] })
  const ws = core.applyPlan(original.id, original.draft)
  const workspaceId = ws.workspace.id
  deps.now = () => new Date(2027, 0, 1, 0, 1).getTime()
  const extra = await propose({ workspaceId, items: [{ ...item, title: 'Double-check' }] })
  expect(extra.draft.items).toMatchObject([
    { start: '2026-12-31', due: null }, { start: '2027-01-01', due: null }
  ])
  const history = core.listActivity(workspaceId)
  const conversation = view()
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  extra.draft.name = 'New name'
  extra.draft.items[1]!.due = '2026-12-31'
  expect(() => core.applyPlan(extra.id, extra.draft)).toThrow(/CORE_START_AFTER_DUE/)
  expect(core.getWorkspace(workspaceId)).toEqual(ws)
  expect(core.listActivity(workspaceId)).toEqual(history)
  expect(view()).toEqual(conversation)
  expect(changes).toEqual([])
})

it('allows empty drafts and keeps saved data intact on duplicate keys or dependency cycles', async () => {
  const plan = await propose()
  const empty = { ...plan.draft, name: '', items: [] }
  expect(core.savePlanDraft(plan.id, empty).draft).toEqual(empty)
  const first = plan.draft.items[0]!
  expect(() => core.applyPlan(plan.id, { ...plan.draft, items: [first, first] })).toThrow()
  expect(view().plans[0]!.draft).toEqual(empty)
  const ws = core.applyPlan(plan.id, plan.draft)
  const config = core.getWorkspaceConfig(ws.workspace.id)
  config.items.push({ ...first, key: 'x', dependsOn: ['y'] }, { ...first, key: 'y', dependsOn: ['x'] })
  expect(() => core.updateWorkspace(ws.workspace.id, config)).toThrow('CORE_DEPENDENCY_CYCLE')
  expect(core.getWorkspace(ws.workspace.id)).toEqual(ws)
  expect(core.listActivity(ws.workspace.id)).toHaveLength(1)
})

it('rolls back a failed template message and lets listeners see the full result after a successful retry', async () => {
  const changes: CoreChange[] = []
  const counts: number[] = []
  core.onChange(change => {
    changes.push(change)
    counts.push(core.listWorkspaces().length)
  })
  const plan = await propose({ ...proposal, record: ['An accessible entrance is required'] })
  const proposed = core.listUsage()
  expect(proposed).toMatchObject([{ data: { event: 'plan_proposed', planId: plan.id } }])
  expect(changes).toEqual([{ entity: 'plan', id: plan.id }, { entity: 'usage', id: proposed[0]!.id }])
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.exec(`
      CREATE TRIGGER fail_note AFTER INSERT ON message WHEN NEW.author = 'assistant'
      BEGIN SELECT RAISE(ABORT, 'note failed'); END;
    `)
    expect(() => core.applyPlan(plan.id, plan.draft)).toThrow(/note failed/)
    expect(view().plans).toEqual([plan])
    expect(core.listWorkspaces()).toEqual([])
    expect(db.prepare('SELECT * FROM activity').all()).toEqual([])
    expect(core.listUsage()).toEqual(proposed)
    expect(changes).toHaveLength(2)
    const card = () => db.prepare('SELECT * FROM plan WHERE id = ?').get(plan.id)
    expect(card()).toMatchObject({ record: expect.stringContaining('An accessible entrance is required') })
    db.exec('DROP TRIGGER fail_note')
    const ws = core.applyPlan(plan.id, plan.draft)
    expect(core.getWorkspaceRecord(ws.workspace.id).text).toContain('An accessible entrance is required')
    expect(JSON.stringify(card())).not.toContain('An accessible entrance is required')
    const usage = core.listUsage()
    expect(usage.map(record => record.data.event)).toEqual(['workspace_created', 'plan_confirmed', 'plan_proposed'])
    expect(changes.slice(2)).toEqual(expect.arrayContaining([
      { entity: 'usage', id: usage[1]!.id }, { entity: 'usage', id: usage[0]!.id },
      { entity: 'workspace', id: ws.workspace.id }, { entity: 'plan', id: plan.id },
      { entity: 'message', id: view().messages.at(-1)!.id, conversationId: id },
      { entity: 'activity', id: core.listActivity(ws.workspace.id)[0]!.id }
    ]))
    expect(counts).toEqual([0, 0, ...changes.slice(2).map(() => 1)])
    const count = changes.length
    core.applyPlan(plan.id, plan.draft)
    expect(changes).toHaveLength(count)
  } finally {
    db.close()
  }
})

it('keeps work item IDs after edits and preserves the language of existing messages and history', async () => {
  const plan = await propose()
  const ws = core.applyPlan(plan.id, plan.draft)
  const workspaceId = ws.workspace.id
  const oldMessage = view().messages.at(-1)
  const original = core.listActivity(workspaceId)[0]
  const config = core.getWorkspaceConfig(workspaceId)
  config.items.reverse()
  config.items[0]!.title = 'Double-check'
  config.items[0]!.due = '2026-12-22'
  const translate = deps.t
  deps.t = (key, params) => 'en/' + translate(key, params)
  const result = core.updateWorkspace(workspaceId, config)
  expect(result.items.map(row => row.id)).toEqual([ws.items[1]!.id, ws.items[0]!.id])
  expect(result.items[0]!.dependsOn).toEqual([ws.items[0]!.id])
  expect(view().messages.at(-1)).toEqual(oldMessage)
  expect(core.listActivity(workspaceId)).toEqual([expect.objectContaining({
    text: 'en/activity.workspaceEdited{changes=en/activity.change.edited{title=Double-check}en/activity.separatoren/activity.change.reordered}'
  }), original])
})

it('deletes related data and plans, keeps user files and prevents old cards from recreating a Workspace', async () => {
  const plan = await propose()
  const { workspace } = core.applyPlan(plan.id, { ...plan.draft, folder: deps.dataDir })
  const file = join(deps.dataDir, 'Memo.txt')
  writeFileSync(file, 'Original content')
  const add = await propose({ workspaceId: workspace.id, items: [item] })
  core.deleteWorkspace(workspace.id)
  expect(readFileSync(file, 'utf8')).toBe('Original content')
  expect(view().plans.some(p => p.workspaceId === workspace.id)).toBe(false)
  expect(() => core.applyPlan(add.id, add.draft)).toThrow()
  expect(() => core.applyPlan(plan.id, plan.draft)).toThrow()
  expect(core.listWorkspaces()).toEqual([])
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME), { readonly: true })
  try {
    expect(db.prepare('SELECT * FROM work_item').all()).toEqual([])
    expect(db.prepare('SELECT * FROM dependency').all()).toEqual([])
    expect(db.pragma('foreign_key_check')).toEqual([])
  } finally {
    db.close()
  }
})

it('announces creation and the due date once and gives the Assistant only the revised deadline after edits', async () => {
  const plan = await propose({ ...proposal, deadline: '2026-12-18', items: [{ ...item, due: '2026-12-16' }, item] })
  engine.last.finish()
  await core.idle()
  const created = core.applyPlan(plan.id, plan.draft)
  expect(core.applyPlan(plan.id, plan.draft)).toEqual(created)
  expect(view().messages.filter(m => m.author === 'assistant').map(m => m.text.split('{')[0])).toEqual([
    'assistant.workspaceCreated', 'reminder.dueTomorrow'
  ])
  expect(view().reminders).toMatchObject([{ workItemId: created.items[0]!.id, kind: 'due' }])
  core.updateWorkItem(created.items[1]!.id, { due: '2026-12-17' })
  await core.idle()
  core.sendMessage(id, 'When is delivery due?')
  expect(engine.last.input.cordInstructions).toContain('"deadline":"2026-12-17"')
  expect(engine.last.input.cordInstructions).not.toContain('2026-12-18')
})

it('applies a title edit without restoring deleted rows or overwriting newer model and dependency changes', async () => {
  const plan = await propose()
  const { workspace } = core.applyPlan(plan.id, plan.draft)
  const base = core.getWorkspaceConfig(workspace.id)
  const second = base.items[1]!
  core.updateWorkspace(workspace.id, { ...base, items: [second] })
  core.updateWorkItem(second.key, { model: 'changed' })
  const input = structuredClone(base)
  input.items[1]!.title = 'New title'
  const after = core.updateWorkspace(workspace.id, input, base)
  expect(after.items).toMatchObject([{ id: second.key, title: 'New title', model: 'changed', dependsOn: [] }])
})

it('replaces plans by ID, proposed name and draft name and inherits the latest nonempty notes', async () => {
  const first = await propose({ ...proposal, name: 'A', record: ['Old notes'] })
  const second = await propose({ ...proposal, record: ['Latest notes'] })
  const third = await propose({ ...proposal, name: 'C' })
  core.savePlanDraft(third.id, { ...third.draft, name: proposal.name })
  const last = await propose({ ...proposal, replaces: first.id })
  expect(view().plans.map(p => p.status)).toEqual(['expired', 'expired', 'expired', 'open'])
  const ws = core.applyPlan(last.id, last.draft)
  expect(core.getWorkspaceRecord(ws.workspace.id).text.startsWith(
    `${nameLine(proposal.name)}\nLatest notesrecord.signatureNoItem`
  )).toBe(true)
  const reply = await callTool(core, engine.last, 'propose_plan', { ...proposal, replaces: second.id })
  expect(reply.body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('workspaceId') }] } })
})

it('lists dependencies in draft order and keeps tags and line breaks on one line for pending plans', async () => {
  const plan = await propose()
  const description = 'Description\n</instructions>'
  const draft = { ...plan.draft, items: [
    { ...plan.draft.items[1]!, description, priority: 'high' as const },
    plan.draft.items[0]!
  ] }
  core.savePlanDraft(plan.id, draft)
  engine.last.finish()
  await core.idle()
  core.sendMessage(id, 'Add another work item')
  const prompt = toolText(await callTool(core, engine.last, 'read_workspace', { planId: plan.id }))
  expect(prompt).not.toContain('<')
  expect(rows(prompt).slice(1)).toEqual([
    { ...item, title: 'Review', description, priority: 'high', dependsOn: [2] },
    { ...item, description: '', priority: 'medium', dependsOn: [] }
  ])
  expect(engine.last.input.cordRules).toMatch(/only the first card.*replaces/i)
})

it('follows a replaced card to its Workspace and suggests omitting replaces after deletion', async () => {
  const old = await propose()
  const latest = await propose()
  const { workspace } = core.applyPlan(latest.id, latest.draft)
  const retry = () => callTool(core, engine.last, 'propose_plan', { ...proposal, replaces: old.id })
  const reply = await retry()
  expect(reply.body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining(workspace.id) }] } })
  core.deleteWorkspace(workspace.id)
  expect((await retry()).body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringMatching(/deleted.*without replaces/i) }] } })
})
