import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreChange, type CoreDeps } from '../../contracts/core.js'
import { MAX_CHANGE_LINES, type FileChange, type Step } from '../../contracts/engine.js'
import { callTool, FakeEngine, fakeDeps, tempDir, toolFailed, waitFor } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'

let core: CoreApi
let deps: CoreDeps
let engine: FakeEngine
let assistant: FakeEngine
let root: string
let session: string
let workspace: string
const steps: Step[] = [{ text: 'Check the source records', status: 'in_progress' }]
const view = () => core.getConversationView(session)
const change = (path: string, line: string, patch: Partial<FileChange> = {}): FileChange => ({
  path, from: null, added: 1, removed: 0, lines: [line], omitted: 0, kind: 'edit', ...patch
})

beforeEach(async () => {
  root = tempDir()
  deps = fakeDeps(root)
  engine = deps.engines.claude_code as FakeEngine
  assistant = deps.engines.codex as FakeEngine
  core = createCore(deps)
  core.completeOnboarding(root)
  core.openAssistantConversation({ engine: 'codex', model: 'main', effort: null, approvalMode: 'ask' })
  const ws = core.createWorkspace({
    name: 'Annual report', folder: root, goal: '', deliverTo: '', format: '',
    items: ['Organize', 'Present'].map(key => ({
      key, title: key, engine: 'claude_code', model: 'work', description: '',
      start: null, due: null, priority: 'medium', dependsOn: []
    }))
  })
  workspace = ws.workspace.id
  session = core.openWorkItemConversation(ws.items[0]!.id).id
  await core.idle()
  core.sendMessage(session, 'Organize files')
})

afterEach(() => {
  core.close()
  rmSync(root, { recursive: true, force: true })
})

it.each(['completion', 'failure', 'a stop', 'deletion during a run'])('resets the append offset after %s even when the conversation, run and reply IDs are reused', async end => {
  const config = core.getWorkspaceConfig(workspace)
  const { id, replyMessageId } = view().runs[0]!
  const run = engine.last
  const appends: CoreChange[] = []
  core.onChange(change => { if (change.append) appends.push(change) })
  run.text('Old📎')
  run.text('reply')
  await waitFor(() => view().messages.at(-1)?.text === 'Old📎reply')
  if (end === 'a stop') {
    const stopped = core.stopRun(session)
    run.text('After stopping')
    run.exit()
    await stopped
  } else if (end !== 'deletion during a run') {
    if (end === 'failure') run.fail('crashed')
    else run.finish()
    await core.idle()
  }
  core.deleteWorkspace(workspace)
  const next = core.createWorkspace(config)
  await core.idle()
  const freshId = deps.newId
  const ids = [session, 'new-user-message', id, replyMessageId]
  deps.newId = () => ids.shift() ?? freshId()
  expect(core.openWorkItemConversation(next.items[0]!.id).id).toBe(session)
  core.sendMessage(session, 'Try again')
  expect(view().runs[0]).toMatchObject({ id, replyMessageId })
  if (end === 'deletion during a run') {
    run.text('After deletion')
    run.exit()
  }
  engine.last.text('New')
  engine.last.finish()
  await core.idle()
  expect(view().messages.at(-1)?.text).toBe('New')
  expect(appends.map(c => c.append)).toEqual([
    { at: 0, text: 'Old📎' }, { at: 5, text: 'reply' }, { at: 0, text: 'New' }
  ])
})

it('links a work item sign-out failure and its Assistant notification to their respective conversations', async () => {
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  engine.last.fail('not_logged_in')
  await core.idle()
  const main = core.getAssistantConversation()!.id
  const notice = core.getConversationView(main).messages.at(-1)!
  expect(changes).toContainEqual({ entity: 'run', id: engine.last.input.runId, conversationId: session })
  expect(changes).toContainEqual({ entity: 'message', id: notice.id, conversationId: main })
})

it('merges edits in order when successive renames target files already edited in the same batch', async () => {
  const id = engine.last.input.runId
  engine.last.emit({ type: 'file_changes', changes: [
    change('/c', '+1'), change('/d', '+independent'), change('/a', '+2'), change('/c', '+3'),
    change('/b', '+4', { from: '/a' }), change('/c', '+5', { from: '/b' }),
    change('/e', '-old', { kind: 'delete', added: 0, removed: 1 }), change('/e', '+new', { kind: 'add' })
  ] })
  engine.last.finish()
  await core.idle()
  expect(view().changedFiles).toEqual([
    { runId: id, path: '/c', from: '/a', kind: 'edit', added: 5, removed: 0 },
    { runId: id, path: '/d', from: null, kind: 'edit', added: 1, removed: 0 },
    { runId: id, path: '/e', from: null, kind: 'edit', added: 1, removed: 1 }
  ])
  expect(core.getFileChange(id, '/a')).toBeNull()
  expect(core.getFileChange(id, '/b')).toBeNull()
  expect(core.getFileChange(id, '/c')).toEqual({ lines: ['+1', '…', '+2', '…', '+3', '…', '+4', '…', '+5'], omitted: 0 })
  expect(core.getFileChange(id, '/e')).toEqual({ lines: ['-old', '…', '+new'], omitted: 0 })
})

it('records a draft moved over a deleted original as one edit and preserves the order of changes', async () => {
  const id = engine.last.input.runId
  engine.last.emit({ type: 'file_changes', changes: [
    change('/draft', '+new', { kind: 'add' }),
    change('/original', '-old', { kind: 'delete', added: 0, removed: 1 }),
    change('/original', '+extra', { from: '/draft' })
  ] })
  engine.last.finish()
  await core.idle()
  expect(view().changedFiles).toEqual([
    { runId: id, path: '/original', from: null, kind: 'edit', added: 2, removed: 1 }
  ])
  expect(core.getFileChange(id, '/draft')).toBeNull()
  expect(core.getFileChange(id, '/original')).toEqual({ lines: ['+new', '…', '-old', '…', '+extra'], omitted: 0 })
})

it.each(['draft creation', 'renaming'])('traces a deletion back to the original name when %s happens first', async order => {
  const id = engine.last.input.runId
  const draft = change('/draft', '+new', { kind: 'add' })
  const rename = change('/notes', '+edit', { from: '/original' })
  const first = order === 'draft creation' ? [draft, rename] : [rename, draft]
  engine.last.emit({ type: 'file_changes', changes: [
    ...first, change('/notes', '+extra', { from: '/draft' }),
    change('/notes', '-all text', { kind: 'delete', added: 0, removed: 1 })
  ] })
  engine.last.finish()
  await core.idle()
  expect(view().changedFiles).toEqual([
    { runId: id, path: '/notes', from: '/original', kind: 'delete', added: 3, removed: 1 }
  ])
  expect(core.getFileChange(id, '/notes')?.lines).toEqual([
    ...first[0]!.lines, '…', ...first[1]!.lines, '…', '+extra', '…', '-all text'
  ])
})

it('records one edit when a file moves over a new file and back to its original path', async () => {
  const id = engine.last.input.runId
  engine.last.emit({ type: 'file_changes', changes: [
    change('/new', '+new', { kind: 'add' }),
    change('/intermediate', '+one', { from: '/original' }),
    change('/new', '+two', { from: '/intermediate' }),
    change('/original', '+three', { from: '/new' })
  ] })
  engine.last.finish()
  await core.idle()
  expect(view().changedFiles).toEqual([
    { runId: id, path: '/original', from: null, kind: 'edit', added: 4, removed: 0 }
  ])
})

it('adds prior omissions and truncated source lines when merging renames and excludes separators', async () => {
  const lines = Array<string>(MAX_CHANGE_LINES - 2).fill('+original')
  const id = engine.last.input.runId
  engine.last.emit({ type: 'file_changes', changes: [
    change('/a', '', { lines, omitted: 3, added: lines.length + 3 }),
    change('/b', '', { lines: ['+first line', '+second line'], omitted: 5, added: 7 }),
    change('/b', '+third line', { from: '/a' }), change('/b', '+last line')
  ] })
  engine.last.finish()
  await core.idle()
  expect(core.getFileChange(id, '/b')).toEqual({ lines: [...lines, '…', '+first line'], omitted: 11 })
})

it('records pending file changes and revokes the token when the engine exits immediately after a stop', async () => {
  const run = engine.last
  expect(toolFailed(await callTool(core, run, 'update_steps', { steps }))).toBe(false)
  const stopped = core.stopRun(session)
  run.text('Hidden text')
  run.emit({ type: 'steps', steps: [] })
  run.emit({ type: 'file_changes', changes: [change('/a', '+done')] })
  run.exit()
  await stopped
  expect(view()).toMatchObject({ steps, changedFiles: [{ path: '/a' }], runs: [{ status: 'stopped' }] })
  expect(view().messages.at(-1)!.text).toBe('')
  expect((await callTool(core, run, 'update_steps', { steps })).status).toBe(401)
})

it('accepts only file changes after ask_user and preserves the question and steps until exit', async () => {
  const run = engine.last
  await callTool(core, run, 'update_steps', { steps })
  await callTool(core, run, 'ask_user', { question: 'Which version should I use?' })
  run.text('Hidden text')
  run.emit({ type: 'steps', steps: [] })
  run.emit({ type: 'file_changes', changes: [change('/a', '+done')] })
  await waitFor(() => view().changedFiles.length === 1)
  expect(view().steps).toEqual(steps)
  expect(view().messages.at(-1)!.text).toBe('Which version should I use?')
  run.exit()
  await core.idle()
  expect(view()).toMatchObject({ steps: [], runs: [{ status: 'completed' }] })
  expect(core.getFileChange(run.input.runId, '/a')).toEqual({ lines: ['+done'], omitted: 0 })
})

it('revokes access to steps and memory on completion and scopes the new token to the new turn', async () => {
  const id = core.getAssistantConversation()!.id
  core.sendMessage(id, 'Start')
  const first = assistant.last
  const token = first.input.mcp!.token
  const list = await core.handleMcp(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const { result } = list.body as { result: { tools: { name: string }[] } }
  expect(result.tools.map(tool => tool.name).sort()).toEqual([
    'add_to_record', 'find_work_items', 'propose_plan', 'read_messages', 'read_workspace',
    'remember_user', 'search_history', 'send_to_work_item', 'set_due_date', 'update_steps'
  ])
  first.finish()
  await waitFor(() => core.getConversationView(id).runs[0]?.status === 'completed')
  expect((await callTool(core, first, 'remember_user', { text: 'Late update' })).status).toBe(401)
  expect((await callTool(core, first, 'search_history', { query: 'Start' })).status).toBe(401)
  expect(core.getMemory().text).toBe('')
  core.sendMessage(id, 'Continue')
  expect(assistant.last.input.mcp!.token).not.toBe(token)
  expect((await callTool(core, first, 'update_steps', { steps })).status).toBe(401)
  expect(core.getConversationView(id).steps).toEqual([])
  expect(toolFailed(await callTool(core, assistant.last, 'update_steps', { steps }))).toBe(false)
  expect(core.getConversationView(id).steps).toEqual(steps)
  assistant.last.finish()
  engine.last.finish()
  await core.idle()
})

it('keeps file changes after an interruption and loads details only when a file is expanded', async () => {
  const run = engine.last
  run.emit({ type: 'steps', steps })
  run.emit({ type: 'file_changes', changes: [change('/a', '+new')] })
  await waitFor(() => view().changedFiles.length === 1)
  core.close()
  core = createCore(fakeDeps(root))
  expect(view()).toMatchObject({ steps, runs: [{ status: 'interrupted' }] })
  const db = new Database(join(root, CORE_DB_FILENAME))
  try {
    db.exec('ALTER TABLE file_change_part RENAME TO hidden_parts')
    expect(view().changedFiles).toEqual([
      { runId: run.input.runId, path: '/a', from: null, kind: 'edit', added: 1, removed: 0 }
    ])
    db.exec('ALTER TABLE hidden_parts RENAME TO file_change_part')
    expect(core.getFileChange(run.input.runId, '/a')).toEqual({ lines: ['+new'], omitted: 0 })
  } finally {
    db.close()
  }
})

it('starts automatic and manual retries without steps and keeps file changes separate for each run', async () => {
  const ids: string[] = []
  for (const error of ['network', 'quota_exhausted'] as const) {
    const run = engine.last
    ids.push(run.input.runId)
    run.emit({ type: 'steps', steps })
    run.emit({ type: 'file_changes', changes: [change('/a', '+' + error)] })
    run.fail(error)
    if (error === 'network') await waitFor(() => engine.last !== run)
    else {
      await core.idle()
      expect(view().steps).toEqual(steps)
      core.retryRun(run.input.runId)
    }
    expect(view().steps).toEqual([])
    expect(view().changedFiles.map(file => file.runId)).toEqual(ids)
    expect(core.getFileChange(run.input.runId, '/a')?.lines).toEqual(['+' + error])
    expect(core.getFileChange(engine.last.input.runId, '/a')).toBeNull()
  }
  engine.last.finish()
  await core.idle()
})

it('summarizes a turn with only steps, clears steps after ask_user and skips summaries for handoffs', async () => {
  const history = core.listActivity(workspace)
  const report = async () => expect(toolFailed(await callTool(core, engine.last, 'update_steps', { steps }))).toBe(false)
  await report()
  expect(core.listActivity(workspace)).toEqual(history)
  engine.last.finish()
  await core.idle()
  expect(assistant.summaries).toHaveLength(1)
  core.sendMessage(session, 'Ask me a question')
  await report()
  await callTool(core, engine.last, 'ask_user', { question: 'Which day?' })
  engine.last.exit()
  await core.idle()
  expect(view().steps).toEqual([])
  expect(view().runs.at(-1)?.status).toBe('completed')
  expect(assistant.summaries).toHaveLength(2)
  core.sendMessage(session, 'Another topic')
  await report()
  expect(toolFailed(await callTool(core, engine.last, 'hand_to_assistant', {
    topic: 'Check the weather', details: 'Track the forecast for the trip.'
  }))).toBe(false)
  engine.last.finish()
  assistant.last.finish()
  await core.idle()
  expect(view().steps).toEqual([])
  expect(assistant.summaries).toHaveLength(2)
})

it('trims steps, counts code points, rejects a supplied run ID and preserves plan approval rules', async () => {
  const text = '𠮷'.repeat(200) // Chinese on purpose: The step limit counts each supplementary Chinese character once.
  const run = engine.last
  expect(run.input.cordRules).toMatch(/plan mode.*approval/i)
  expect(toolFailed(await callTool(core, run, 'update_steps', { steps: [{ text: ' ' + text + ' ', status: 'done' }] }))).toBe(false)
  expect(toolFailed(await callTool(core, run, 'update_steps', { runId: run.input.runId, steps }))).toBe(true)
  expect(view().steps).toEqual([{ text, status: 'done' }])
})

it.each(['work item', 'Workspace'])('excludes steps and file changes from exports and usage and clears them when the %s is deleted', async target => {
  const run = engine.last
  run.emit({ type: 'steps', steps })
  run.emit({ type: 'file_changes', changes: [change('/private-path', '+private-content')] })
  run.fail('crashed')
  await core.idle()
  expect(view()).toMatchObject({ steps, changedFiles: [{ path: '/private-path' }] })
  const out = join(root, 'Export')
  mkdirSync(out)
  const { path } = await core.exportAll(out)
  const secrets = /private-path|private-content|Check the source records/
  expect(JSON.stringify(core.listUsage())).not.toMatch(secrets)
  for (const entry of readdirSync(path, { recursive: true, withFileTypes: true })) {
    expect(entry.name).not.toMatch(secrets)
    if (entry.isFile()) expect(readFileSync(join(entry.parentPath, entry.name), 'utf8')).not.toMatch(secrets)
  }
  if (target === 'work item') {
    const config = core.getWorkspaceConfig(workspace)
    core.updateWorkspace(workspace, { ...config, items: config.items.slice(1) })
  } else core.deleteWorkspace(workspace)
  expect(core.getFileChange(run.input.runId, '/private-path')).toBeNull()
  const db = new Database(join(root, CORE_DB_FILENAME), { readonly: true })
  try {
    expect(db.pragma('foreign_key_check')).toEqual([])
    for (const table of ['run', 'file_change', 'file_change_part']) {
      expect(db.prepare('SELECT count(*) FROM ' + table).pluck().get()).toBe(0)
    }
  } finally {
    db.close()
  }
})
