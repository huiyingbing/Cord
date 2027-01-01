import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreChange, type CoreDeps } from '../../contracts/core.js'
import { callTool, FAKE_ENGINE_CONTEXT, FakeEngine, fakeDeps, nameLine, refTo, tempDir, waitFor } from '../../tests/acceptance/helpers.js'
import { approvalContext } from '../coordinator/fixtures/approval-context.js'
import { createCore } from '../index.js'
import { createUserStore } from './user.js'
import { createRecordStore } from './workspace-record.js'

let core: CoreApi
let deps: CoreDeps
let codex: FakeEngine
let claude: FakeEngine
let workspaceId: string
let itemId: string
let otherId: string
const open = () => core.openWorkItemConversation(itemId)
const config = () => core.getWorkspaceConfig(workspaceId)
const item = () => core.getWorkspace(workspaceId).items[0]!

beforeEach(async () => {
  deps = fakeDeps(tempDir(), { now: () => new Date(2026, 11, 15, 12).getTime() })
  core = createCore(deps)
  codex = deps.engines.codex as FakeEngine
  claude = deps.engines.claude_code as FakeEngine
  core.completeOnboarding('/default')
  const main = core.openAssistantConversation({ engine: 'codex', model: 'A', effort: null, approvalMode: 'ask' })
  core.sendMessage(main.id, 'Prepare a report')
  const agent = { engine: 'codex', model: 'codex-model-a' }
  await callTool(core, codex.last, 'propose_plan', {
    name: 'Admissions', goal: 'Analyze registrations', deliverTo: 'Principal',
    items: [
      { ...agent, title: 'Report', description: 'Summarize the data' },
      { ...agent, title: 'Charts' }, { ...agent, title: 'Verify' }
    ]
  })
  codex.last.finish()
  await core.idle()
  const plan = core.getConversationView(main.id).plans[0]!
  const view = core.applyPlan(plan.id, plan.draft)
  workspaceId = view.workspace.id
  itemId = view.items[0]!.id
  otherId = view.items[1]!.id
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

it('appends a user update to one work item, leaves downstream progress intact and omits updates from handoffs', () => {
  core.updateWorkItem(otherId, { dependsOn: [itemId] })
  const downstream = core.writeProgress(otherId, 'Charts for venue B are ready')
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  const note = core.writeProgress(itemId, '  Switched to venue C  ')
  expect(note).toMatchObject({ author: 'user', text: 'Switched to venue C', sourceMessageId: null })
  expect(changes).toContainEqual({ entity: 'work_item', id: itemId })
  expect(core.listProgress(otherId)).toEqual([downstream])
  expect(item().status).toBe('todo')
  expect(core.getConversationView(open().id).messages).toEqual([])
  core.enterWorkItem(otherId)
  expect(codex.last.input.handoff).not.toMatch(/Switched to venue C|Charts for venue B are ready/)
})

it('commits status and history together without opening a session or notifying on failure or no change', () => {
  const before = core.listActivity(workspaceId)
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  const translate = deps.t
  deps.t = (key, params) => {
    if (key === 'activity.statusChanged') throw new Error('missing translation')
    return translate(key, params)
  }
  expect(() => core.setWorkItemStatus(itemId, 'done')).toThrow('missing translation')
  expect(item().status).toBe('todo')
  expect(core.listActivity(workspaceId)).toEqual(before)
  expect(changes).toEqual([])
  deps.t = translate
  expect(core.setWorkItemStatus(itemId, 'in_progress')).toEqual(item())
  const entry = core.listActivity(workspaceId)[0]!
  expect(entry).toMatchObject({ actor: 'user', workItemId: itemId, text: 'activity.statusChanged{title=Report,status=status.in_progress}' })
  core.setWorkItemStatus(itemId, 'in_progress')
  expect(changes).toEqual([
    { entity: 'reminder', id: workspaceId }, { entity: 'work_item', id: itemId }, { entity: 'activity', id: entry.id },
    { entity: 'usage', id: core.listUsage()[0]!.id }
  ])
  open()
  expect(changes.at(-1)?.entity).toBe('conversation')
})

it('keeps the original notes and the signed first-turn entry for the work item across restarts', async () => {
  core.setWorkspaceRecord(workspaceId, 'Only this year')
  core.enterWorkItem(itemId)
  await callTool(core, codex.last, 'add_to_record', { text: 'Middle school only' })
  codex.last.finish()
  await core.idle()
  core.close()
  core = createCore(deps)
  expect(core.getWorkspaceRecord(workspaceId).text).toBe('Only this year\nMiddle school onlyrecord.signature{who=Codex,title=Report,date=12/15}')
})

it('preserves the original notes and both signatures when two work items append concurrently', async () => {
  core.setWorkspaceRecord(workspaceId, ' Original text ')
  core.updateWorkItem(otherId, { engine: 'claude_code' })
  core.sendMessage(open().id, 'Take notes')
  core.sendMessage(core.openWorkItemConversation(otherId).id, 'Take notes')
  const a = codex.last
  const b = claude.last
  const replies = await Promise.all([
    callTool(core, a, 'add_to_record', { text: 'A' }),
    callTool(core, b, 'add_to_record', { text: 'B' })
  ])
  for (const reply of replies) expect(reply.body).toMatchObject({ result: { isError: false } })
  a.finish()
  b.finish()
  await core.idle()
  const [original, ...lines] = core.getWorkspaceRecord(workspaceId).text.split('\n')
  expect(original).toBe(' Original text ')
  expect(lines.sort()).toEqual([
    'Arecord.signature{who=Codex,title=Report,date=12/15}',
    'Brecord.signature{who=Claude Code,title=Charts,date=12/15}'
  ].sort())
})

function setupFiles() {
  const folder = join(realpathSync(deps.dataDir), 'Materials')
  mkdirSync(folder)
  core.updateWorkspace(workspaceId, { ...config(), folder })
  const table = join(folder, 'Registration list.csv')
  const note = join(folder, 'Notes.txt')
  writeFileSync(table, 'Table contents')
  writeFileSync(note, 'Additional material')
  return { id: open().id, folder, table, note }
}

it('rejects the entire message if one @ reference escapes the folder through a symlink and its parent', () => {
  const { id, folder, table } = setupFiles()
  const outside = folder + '-outside'
  mkdirSync(join(outside, 'subfolder'), { recursive: true })
  writeFileSync(join(outside, 'Notes.txt'), 'Same file name')
  symlinkSync(join(outside, 'subfolder'), join(folder, 'link'))
  const before = codex.runs.length
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  const text = 'Check @Registration list.csv and @Notes.txt'
  expect(() => core.sendMessage(id, text, [refTo(text, table), refTo(text, 'link/../Notes.txt')])).toThrow()
  expect(core.getConversationView(id)).toMatchObject({ messages: [], runs: [] })
  expect(codex.runs).toHaveLength(before)
  expect(changes).toEqual([])
})

it('deduplicates @ references per queued message, drops withdrawn ones and sends only paths', async () => {
  const { id, folder, table, note } = setupFiles()
  symlinkSync(note, join(folder, 'alias'))
  core.sendMessage(id, 'Get ready')
  const first = codex.last
  const count = 'Count entries in @alias @Registration list.csv @Notes.txt'
  const confirm = 'Confirm @Notes.txt'
  core.sendMessage(id, count, ['alias', table, note].map(path => refTo(count, path)))
  const skip = 'Skip @Registration list.csv'
  const withdrawn = core.sendMessage(id, skip, [refTo(skip, table)])
  core.sendMessage(id, confirm, [refTo(confirm, note)])
  expect(core.withdrawMessage(withdrawn.id)).toBe(true)
  first.finish()
  await waitFor(() => codex.last !== first)
  expect(codex.last.input.prompt).toBe(
    `${count}\n\nReferenced files:\n${note}\n${table}\n\n${confirm}\n\nReferenced files:\n${note}`
  )
  expect(core.getConversationView(id).messages.filter(m => m.author === 'user')).toMatchObject([
    { text: 'Get ready', files: [] }, { text: count, files: [note, table] }, { text: confirm, files: [note] }
  ])
})

it('keeps resolved @ paths on automatic retry and on manual retry after restart even if the file is gone', async () => {
  const { id, table } = setupFiles()
  const text = 'Check @Registration list.csv'
  core.sendMessage(id, text, [refTo(text, table)])
  const first = codex.last
  expect(first.input.prompt).toContain(table)
  rmSync(table)
  first.fail('network')
  await waitFor(() => codex.last !== first)
  expect(codex.last.input.prompt).toBe(first.input.prompt)
  const retry = codex.last
  retry.fail('crashed')
  await core.idle()
  core.close()
  core = createCore(deps)
  core.retryRun(retry.input.runId)
  expect(codex.last.input.prompt).toBe(first.input.prompt)
})

it.each(['settings', 'a work item'])('rolls back approval changes from %s without notifying runs or listeners if saving the main chat fails', (where) => {
  deps.engineContext = approvalContext
  const session = open()
  const other = core.openWorkItemConversation(otherId)
  const main = core.getAssistantConversation()
  const before = core.getSettings()
  core.sendMessage(session.id, 'Verify')
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.exec(`
      CREATE TRIGGER fail_main_mode AFTER UPDATE OF config ON conversation
      WHEN NEW.kind = 'assistant' AND json_extract(NEW.config, '$.approvalMode') = 'read_only'
      BEGIN SELECT RAISE(ABORT, 'main mode failed'); END;
    `)
    const patch = { model: 'B', approvalMode: 'read_only' }
    expect(() => where === 'settings' ? core.setWorkDefault('codex', patch) : core.updateConversationConfig(session.id, patch))
      .toThrow('main mode failed')
    expect(core.getSettings()).toEqual(before)
    expect(core.getAssistantConversation()).toEqual(main)
    expect(open()).toEqual(session)
    expect(core.openWorkItemConversation(otherId)).toEqual(other)
    expect(codex.last.modes).toEqual([])
    expect(changes).toEqual([])
  } finally {
    db.close()
  }
})

it('shares model and effort across settings and chat and restores the last approval mode on switching back', () => {
  deps.engineContext = approvalContext
  const { id } = open()
  core.updateConversationConfig(id, { effort: 'high', approvalMode: 'read_only' })
  expect(core.openWorkItemConversation(otherId).config).toMatchObject({ effort: null, approvalMode: 'read_only' })
  const card = config()
  card.items[0]!.model = 'codex-model-b'
  core.updateWorkspace(workspaceId, card)
  expect(open().config).toEqual({ engine: 'codex', model: 'codex-model-b', effort: 'high', approvalMode: 'read_only' })
  Object.assign(card.items[0]!, { engine: 'claude_code', model: 'claude_code-model-a' })
  core.updateWorkspace(workspaceId, card)
  expect(core.getConversationView(id).conversation.config).toEqual({
    engine: 'claude_code', model: 'claude_code-model-a', approvalMode: 'manual', effort: null
  })
  core.updateConversationConfig(id, { approvalMode: 'plan' })
  core.updateConversationConfig(id, { engine: 'codex', model: 'codex-model-b', effort: null })
  expect(open().config.approvalMode).toBe('read_only')
  expect(core.getSettings().workDefaults.claude_code.approvalMode).toBe('plan')
  expect(item()).toMatchObject({ engine: 'codex', model: 'codex-model-b', effort: null })
  expect(core.listActivity(workspaceId)).toHaveLength(3)
  expect(core.getConversationView(id).messages).toEqual([])
})

it('uses the default model for an engine-only work item edit and respects explicit session changes', () => {
  core.setWorkDefault('claude_code', { model: 'claude_code-model-b', effort: 'low' })
  core.setWorkDefault('codex', { model: 'codex-model-b', effort: 'high' })
  const edited = core.updateWorkItem(itemId, { engine: 'claude_code' })
  expect(edited).toMatchObject({ engine: 'claude_code', model: 'claude_code-model-b', effort: 'low' })
  const switched = core.updateConversationConfig(open().id, { engine: 'codex', model: 'codex-model-b' })
  expect(switched.config.effort).toBe('low')
})

it('merges deleted work item updates into history by time, newest first on ties, under the last title', async () => {
  const { id } = open()
  const at = deps.now()
  core.sendMessage(id, 'Write the first draft')
  await callTool(core, codex.last, 'update_progress', { text: 'First draft complete' })
  codex.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'claude_code', model: 'claude_code-model-a' })
  core.sendMessage(id, 'Review')
  await callTool(core, claude.last, 'update_progress', { text: 'Charts still needed' })
  claude.last.finish()
  await core.idle()

  deps.now = () => at + 1
  core.updateWorkItem(itemId, { title: 'Weekly report' })
  const memory = core.setMemory('The user is a teacher')
  const card = config()
  card.items.shift()
  core.updateWorkspace(workspaceId, card)
  expect(core.getMemory()).toEqual(memory)
  expect(core.listActivity(workspaceId)).toMatchObject([
    { text: expect.stringContaining('activity.change.removed{title=Weekly report}'), createdAt: at + 1 },
    { text: expect.stringContaining('activity.workItemEdited'), createdAt: at + 1 },
    { workItemId: null, actor: 'claude_code', text: 'activity.progressOfDeleted{title=Weekly report,text=Charts still needed}', createdAt: at },
    { workItemId: null, actor: 'codex', text: 'activity.progressOfDeleted{title=Weekly report,text=First draft complete}', createdAt: at },
    { text: expect.stringContaining('activity.workspaceCreated'), createdAt: at }
  ])
})

it('rolls back both deletions if the second translation fails and avoids duplicate history on retry', async () => {
  for (const target of [itemId, otherId]) {
    core.sendMessage(core.openWorkItemConversation(target).id, 'Organize')
    await callTool(core, codex.last, 'update_progress', { text: 'Awaiting review' })
    codex.last.finish()
    await core.idle()
  }
  const before = core.getWorkspace(workspaceId)
  const history = core.listActivity(workspaceId)
  const card = config()
  card.items.splice(0, 2)
  const translate = deps.t
  deps.t = (key, params) => {
    if (key === 'activity.progressOfDeleted' && params?.title === 'Charts') throw new Error('missing translation')
    return translate(key, params)
  }
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  expect(() => core.updateWorkspace(workspaceId, card)).toThrow('missing translation')
  expect(core.getWorkspace(workspaceId)).toEqual(before)
  expect(core.listActivity(workspaceId)).toEqual(history)
  expect(changes).toEqual([])

  deps.t = translate
  core.updateWorkspace(workspaceId, card)
  expect(core.listActivity(workspaceId).filter(a => a.actor === 'codex').map(a => a.text).sort()).toEqual([
    'activity.progressOfDeleted{title=Charts,text=Awaiting review}', 'activity.progressOfDeleted{title=Report,text=Awaiting review}'
  ])
})

it('keeps the selected mode while the list is empty and saves a valid mode before sending queued messages', async () => {
  deps.engineContext = () => [{ ...FAKE_ENGINE_CONTEXT[0]!, defaultApprovalMode: null, approvalModes: [] }]
  const { id, config } = open()
  expect(config.approvalMode).toBe('ask')
  core.updateConversationConfig(id, { approvalMode: 'read' })
  core.sendMessage(id, 'Check this')
  expect(codex.last.input.approvalMode).toBe('read')
  core.sendMessage(id, 'Check again')
  deps.engineContext = () => FAKE_ENGINE_CONTEXT.map(context => ({
    ...context, defaultApprovalMode: 'replacement', approvalModes: [...context.approvalModes, { id: 'replacement', label: 'New option' }]
  }))
  codex.last.finish()
  await waitFor(() => codex.last.input.prompt === 'Check again')
  expect(codex.last.input.approvalMode).toBe('replacement')
  core.close()
  core = createCore(deps)
  expect(open().config.approvalMode).toBe('replacement')
})

it('replaces a retired approval mode before startup and restores engine defaults when the choice is cleared', async () => {
  const main = core.getAssistantConversation()!
  deps.engineContext = () => []
  core.setWorkDefault('codex', { approvalMode: 'read_only' })
  expect(core.getAssistantConversation()!.config.approvalMode).toBe('read_only')
  deps.engineContext = () => FAKE_ENGINE_CONTEXT
  core.sendMessage(main.id, 'First turn')
  expect(codex.last.input.approvalMode).toBe('ask')
  expect(core.getAssistantConversation()!.config.approvalMode).toBe('ask')
  expect(core.getSettings().workDefaults.codex.approvalMode).toBe('read_only')
  core.setWorkDefault('codex', { approvalMode: null })
  expect(core.getSettings().workDefaults.codex.approvalMode).toBeNull()
  expect(open().config.approvalMode).toBe('ask')
  expect(codex.last.modes).toEqual(['ask'])
  codex.last.finish()
  await core.idle()
})

it('keeps the original translations, model labels and local weekdays in edit history and session notes', () => {
  const third = core.getWorkspace(workspaceId).items[2]!.id
  core.updateWorkItem(itemId, {
    title: 'Weekly report', description: 'Count registrations', engine: 'claude_code', model: 'claude_code-model-b',
    priority: 'low', start: null, due: '2027-01-03', dependsOn: [third, otherId]
  })
  const changes = [
    'edit.title{title=Weekly report}', 'edit.description', 'edit.model{from=A,to=B}',
    'edit.priority{from=priority.medium,to=priority.low}',
    'edit.start{from=date.short{m=12,d=15,w=week.2},to=edit.none}',
    'edit.due{from=edit.none,to=date.short{m=1,d=3,w=week.0}}',
    'edit.dependsOn{to=Verifycfg.listSepCharts}'
  ].join('activity.separator')
  const { id } = open()
  deps.engineContext = () => []
  core.updateWorkItem(itemId, { model: 'unknown', dependsOn: [] })
  deps.t = () => 'changed'
  expect(core.listActivity(workspaceId)[1]).toMatchObject({
    workItemId: itemId, actor: 'user', text: `activity.workItemEdited{title=Weekly report,changes=${changes}}`
  })
  expect(core.getConversationView(id).messages).toMatchObject([
    { author: 'note', kind: 'event', text: `session.workItemEdited{changes=${changes}}` },
    { text: 'session.workItemEdited{changes=edit.model{from=claude_code-model-b,to=unknown}activity.separatoredit.dependsOn{to=edit.noDeps}}' }
  ])
})

it('leaves no partial edits or notifications for invalid dependencies, reversed dates, no-ops or note failures', () => {
  const before = item()
  const history = core.listActivity(workspaceId)
  const events: CoreChange[] = []
  core.onChange(change => events.push(change))
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    expect(() => core.updateWorkItem(itemId, { title: 'New title', dependsOn: ['missing'] })).toThrow()
    expect(() => core.updateWorkItem(itemId, { due: '2026-12-14' })).toThrow()
    expect(core.updateWorkItem(itemId, { title: 'Report', dependsOn: [] })).toEqual(before)
    db.exec(`CREATE TRIGGER fail_note AFTER INSERT ON message WHEN NEW.author = 'note'
      BEGIN SELECT RAISE(ABORT, 'note failed'); END;`)
    expect(() => core.updateWorkItem(itemId, { title: 'New title', dependsOn: [otherId] })).toThrow(/note failed/)
    expect(db.prepare("SELECT * FROM conversation WHERE kind = 'work_item'").all()).toEqual([])
    expect(item()).toEqual(before)
    expect(core.listActivity(workspaceId)).toEqual(history)
    expect(events).toEqual([])
  } finally {
    db.close()
  }
})

it('saves Workspace notes verbatim, notifies listeners after commit and clears the notes on deletion', () => {
  const seen: string[] = []
  core.onChange(change => {
    if (change.entity === 'workspace_record' && change.id === workspaceId) {
      seen.push(core.listWorkspaces().length ? core.getWorkspaceRecord(workspaceId).text : 'Deleted')
    }
  })
  const a = core.setWorkspaceRecord(workspaceId, 'A\nB')
  deps.now = () => a.updatedAt! + 100
  expect(core.setWorkspaceRecord(workspaceId, ' C ')).toEqual({ workspaceId, text: ' C ', updatedAt: deps.now() })
  core.setWorkspaceRecord(workspaceId, '')
  core.deleteWorkspace(workspaceId)
  expect(seen).toEqual(['A\nB', ' C ', '', 'Deleted'])
  expect(() => core.getWorkspaceRecord(workspaceId)).toThrow()
})

it('acquires the write lock before reading notes or memory and notifies listeners after the merge commits', () => {
  const file = join(deps.dataDir, CORE_DB_FILENAME)
  const other = new Database(file, { timeout: 0 })
  const editor = new Database(file, {
    verbose(sql) {
      if (/^\s*SELECT\b/i.test(String(sql))) {
        expect(() => other.exec('BEGIN IMMEDIATE; ROLLBACK')).toThrow(expect.objectContaining({ code: 'SQLITE_BUSY' }))
      }
    }
  })
  try {
    const base = 'Original text  \n'
    core.setWorkspaceRecord(workspaceId, base + '\n  New decision\n')
    core.setMemory(base + '\n  New preference\n')
    const seen: string[] = []
    const records = createRecordStore(editor, deps, () => seen.push(core.getWorkspaceRecord(workspaceId).text))
    const user = createUserStore(editor, deps, () => seen.push(core.getMemory().text))
    records.api.setWorkspaceRecord(workspaceId, '  Edited  \n', base)
    user.api.setMemory('  Edited  \n', base)
    expect(seen).toEqual(['  Edited\nNew decision', '  Edited\nNew preference'])
  } finally {
    editor.close()
    other.close()
  }
})

it('uses current context for merged messages and signs notes with the running engine and current title', async () => {
  const { id } = open()
  core.sendMessage(id, 'Begin now')
  const first = codex.last
  expect(first.input.handoff).toContain('Admissions')
  expect(first.input.handoff).toContain('Summarize the data')
  expect(first.input.handoff).not.toContain('Begin now')
  for (const value of ['Report', 'Summarize the data', 'Analyze registrations', 'Principal']) {
    expect(first.input.cordInstructions).toContain(value)
  }
  expect(first.input.cordInstructions).toContain(otherId)
  for (const tool of ['add_to_record', 'remember_user', 'set_due_date']) {
    expect(first.input.cordRules).toContain(tool)
    expect(first.input.cordInstructions).not.toContain(tool)
  }
  core.sendMessage(id, 'Budget')
  core.sendMessage(id, '30,000')
  core.updateWorkItem(itemId, { title: 'New report', engine: 'claude_code', model: 'claude_code-model-b' })
  core.setCustomInstructions('Be brief')
  core.setMemory('The user is a teacher')
  core.setWorkspaceRecord(workspaceId, 'Check last year first')
  first.finish()
  await waitFor(() => claude.runs.length === 1)
  const next = claude.last
  expect(next.input).toMatchObject({
    prompt: 'Budget\n\n30,000', customInstructions: 'Be brief', memory: 'The user is a teacher', workspaceRecord: 'Check last year first'
  })
  expect(next.input.cordInstructions).toContain('New report')
  for (const part of ['Admissions', 'New report', 'not provided by the user']) expect(next.input.handoff).toContain(part)
  core.updateConversationConfig(id, { engine: 'codex', model: 'codex-model-a' })
  core.sendMessage(id, 'Not sent yet')
  const tools = await core.handleMcp(next.input.mcp!.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const list = tools.body as { result: { tools: { name: string }[] } }
  expect(list.result.tools.map(tool => tool.name).sort()).toEqual([
    'add_to_record', 'ask_user', 'hand_to_assistant', 'remember_user', 'set_due_date', 'submit_artifact', 'update_progress', 'update_steps'
  ])
  for (const extra of [{ workItemId: otherId }, { workspaceId }, { sourceMessageId: 'other' }]) {
    expect((await callTool(core, next, 'add_to_record', { text: 'Out of scope', ...extra })).body)
      .toMatchObject({ result: { isError: true } })
  }
  const plan = { name: 'Out of scope', items: [{ title: 'Create', engine: 'codex', model: 'codex-model-a' }] }
  expect((await callTool(core, next, 'propose_plan', plan)).body).toMatchObject({ result: { isError: true } })
  await callTool(core, next, 'add_to_record', { text: ' Budget of 30,000 ' })
  await callTool(core, next, 'remember_user', { text: 'Lives in Changsha' })
  expect(core.getWorkspaceRecord(workspaceId).text).toBe('Check last year first\nBudget of 30,000record.signature{who=Claude Code,title=New report,date=12/15}')
  expect(core.getMemory().text).toBe('The user is a teacher\nLives in Changshamemory.signature{who=Claude Code,date=12/15}')
})

it('fixes a retired mode on retry without changing the approval mode selected for the other engine', async () => {
  const { id } = open()
  core.sendMessage(id, 'Begin now')
  const first = codex.last
  first.emit({ type: 'session', sessionId: 'original' })
  core.updateWorkItem(itemId, { engine: 'claude_code', model: 'claude_code-model-a' })
  deps.engineContext = () => [{
    ...FAKE_ENGINE_CONTEXT[0]!, approvalModes: [{ id: 'read', label: 'Read only' }], defaultApprovalMode: 'read'
  }, {
    ...FAKE_ENGINE_CONTEXT[1]!, approvalModes: [{ id: 'plan', label: 'Plan' }], defaultApprovalMode: 'plan'
  }]
  core.updateConversationConfig(id, { approvalMode: 'plan' })
  first.fail('network')
  await waitFor(() => codex.last !== first)
  expect(codex.last.input).toMatchObject({ sessionId: 'original', approvalMode: 'read' })
  codex.last.fail('crashed')
  await core.idle()
  core.setWorkspaceRecord(workspaceId, 'Budget of 20,000')
  const retry = core.retryRun(codex.last.input.runId)
  expect(retry).toMatchObject({ engine: 'codex', attempt: 3 })
  expect(codex.last.input).toMatchObject({ sessionId: 'original', approvalMode: 'read', workspaceRecord: 'Budget of 20,000' })
  expect(open().config).toMatchObject({ engine: 'claude_code', approvalMode: 'plan' })
  codex.last.finish()
  await core.idle()
})

it('notifies listeners and revokes the token after Workspace deletion even if stopping the engine throws', async () => {
  const { id } = open()
  core.sendMessage(id, 'In progress')
  const run = codex.last
  run.stop = () => { throw new Error('Engine already exited') }
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  core.deleteWorkspace(workspaceId)
  expect(changes).toContainEqual({ entity: 'workspace', id: workspaceId })
  expect((await callTool(core, run, 'remember_user', { text: 'Expired' })).status).toBe(401)
  expect(() => core.getConversationView(id)).toThrow()
  await core.idle()
})

it('cleans up a deleted work item’s active run, session and token while keeping Workspace notes and other sessions', async () => {
  const { id } = open()
  const other = core.openWorkItemConversation(otherId)
  core.sendMessage(id, 'The client is in Shanghai')
  const run = codex.last
  run.emit({ type: 'session', sessionId: 'session' })
  run.emit({ type: 'tool_start', toolCallId: 't', name: 'lookup', summary: 'Look up details' })
  run.emit({ type: 'approval_request', request: {
    requestId: 'p', kind: 'command', summary: 'Run a command', paths: [], command: 'pwd'
  } })
  await waitFor(() => core.getConversationView(id).pendingApprovals.length === 1)
  await callTool(core, run, 'add_to_record', { text: 'The client is in Shanghai' })
  const card = config()
  card.items.shift()
  core.updateWorkspace(workspaceId, card)
  expect(() => core.getConversationView(id)).toThrow()
  expect((await callTool(core, run, 'remember_user', { text: 'Late update' })).status).toBe(401)
  run.text('Late update')
  run.exit()
  await core.idle()
  expect(core.getMemory().text).toBe('')
  expect(core.openWorkItemConversation(otherId)).toEqual(other)
  expect(core.getWorkspaceRecord(workspaceId).text).toBe(
    `${nameLine('Admissions')}\nThe client is in Shanghairecord.signature{who=Codex,title=Report,date=12/15}`
  )
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME), { readonly: true })
  try {
    expect(db.prepare('SELECT * FROM run WHERE conversationId = ?').all(id)).toEqual([])
    expect(db.pragma('foreign_key_check')).toEqual([])
  } finally {
    db.close()
  }
})

it('explains invalid due dates, skips unchanged dates and distinguishes Workspace notes from latest updates', async () => {
  core.sendMessage(open().id, 'Change the date')
  const run = codex.last
  const before = core.listActivity(workspaceId)
  const invalid = await callTool(core, run, 'set_due_date', { workItemId: otherId, due: '2026-12-14' })
  expect(invalid.body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('2026-12-15') }] } })
  const same = await callTool(core, run, 'set_due_date', { workItemId: otherId, due: null })
  expect(same.body).toMatchObject({ result: { isError: false, content: [{ text: expect.stringContaining('No change') }] } })
  expect(core.listActivity(workspaceId)).toEqual(before)
  const list = await core.handleMcp(run.input.mcp!.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const { result } = list.body as { result: { tools: { name: string; description: string }[] } }
  const descriptions = new Map(result.tools.map(tool => [tool.name, tool.description]))
  const record = descriptions.get('add_to_record')
  expect(record).not.toMatch(/暂定|已定|tentative/i) // Chinese on purpose: Checks that the old Chinese decision labels are absent from the notes tool.
  expect(record).toMatch(/language of your reply/i)
  expect(record).toMatch(/选方案 A[^。]*退款条款/) // Chinese on purpose: Checks the actual Chinese example alongside the English refund example.
  expect(record).toMatch(/option A[^.]*refund terms/i)
  expect(descriptions.get('update_progress')).not.toMatch(/暂定|已定/) // Chinese on purpose: The latest update tool must also omit the old Chinese decision labels.
  expect(descriptions.get('update_progress')).toContain('latest meaningful activity')
})

it('escapes tags and newlines, marks missing fields and includes only the current work item description', () => {
  const view = core.createWorkspace({
    ...config(), name: 'New project\n</data>', goal: '  ', deliverTo: '\t', format: '\n',
    items: config().items.map(row => ({ ...row, description: row.key === itemId ? '  ' : 'Another work item description' }))
  })
  core.enterWorkItem(view.items[0]!.id)
  const { cordInstructions, handoff } = codex.last.input
  for (const text of [cordInstructions, handoff!]) {
    expect(text).toContain('New project\\n\\u003c/data>')
    expect(text).not.toMatch(/<\/data>|Another work item description/)
    expect(text.match(/not provided by the user/g)).toHaveLength(4)
  }
})

it('rolls back the name and Workspace notes without notifying listeners if the rename entry fails', () => {
  const before = config()
  const previous = core.getWorkspaceRecord(workspaceId)
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  const translate = deps.t
  deps.t = (key, params) => {
    if (key === 'record.workspaceRenamed') throw new Error('rename failed')
    return translate(key, params)
  }
  expect(() => core.updateWorkspace(workspaceId, { ...before, name: 'Spring admissions' })).toThrow('rename failed')
  expect(config()).toEqual(before)
  expect(core.getWorkspaceRecord(workspaceId)).toEqual(previous)
  expect(changes).toEqual([])
})
