import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreDeps } from '../../contracts/core.js'
import { callTool, FakeEngine, fakeDeps, rows, tempDir, toolFailed, toolText, waitFor } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'

let deps: CoreDeps
let core: CoreApi
let codex: FakeEngine
let claude: FakeEngine
let folder: string
let main: string
let workspace: string
let first: string
let second: string
let report: string

beforeEach(async () => {
  deps = fakeDeps(tempDir(), { now: () => new Date(2026, 11, 17, 23, 58).getTime() })
  core = createCore(deps)
  codex = deps.engines.codex as FakeEngine
  claude = deps.engines.claude_code as FakeEngine
  folder = join(realpathSync(deps.dataDir), 'Project')
  mkdirSync(folder)
  core.completeOnboarding(deps.dataDir)
  main = core.openAssistantConversation({ engine: 'codex', model: 'A', effort: null, approvalMode: 'ask' }).id
  core.sendMessage(main, 'Prepare a report')
  await callTool(core, codex.last, 'propose_plan', {
    name: 'Admissions', goal: 'Verify registrations', format: 'Spreadsheet', deliverTo: 'Principal', deadline: '2026-12-25',
    items: ['Count', 'Verify', 'Report'].map(title => ({ title, engine: 'codex', model: 'codex-model-a' }))
  })
  codex.last.finish()
  await core.idle()
  const plan = core.getConversationView(main).plans[0]!
  const view = core.applyPlan(plan.id, { ...plan.draft, folder })
  workspace = view.workspace.id
  first = view.items[0]!.id
  second = view.items[1]!.id
  report = view.items[2]!.id
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

function useDatabase<T>(action: (db: Database.Database) => T) {
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    return action(db)
  } finally {
    db.close()
  }
}

it('commits entry and the first run together so a failed write leaves questions pending and no introduction', async () => {
  expect(() => core.enterWorkItem('missing')).toThrow(/WORK_ITEM_NOT_FOUND/)
  core.sendMessage(main, 'Ask about the report')
  await callTool(core, codex.last, 'send_to_work_item', { workItemId: report, question: 'Should we cover only this year?' })
  codex.last.finish()
  await core.idle()
  const id = core.openWorkItemConversation(report).id
  const before = core.listActivity(workspace)
  useDatabase(db => db.exec(`CREATE TRIGGER fail_run AFTER INSERT ON run BEGIN SELECT RAISE(ABORT, 'fail run'); END`))
  expect(() => core.enterWorkItem(report)).toThrow(/fail run/)
  expect(core.listActivity(workspace)).toEqual(before)
  expect(core.getConversationView(id)).toMatchObject({ runs: [], messages: [] })
  expect(core.getConversationView(main).sentQuestions).toMatchObject([{ enteredAt: null }])
  useDatabase(db => db.exec('DROP TRIGGER fail_run'))
  core.enterWorkItem(report)
  expect(core.listActivity(workspace)).toEqual([
    expect.objectContaining({ workItemId: report, actor: 'assistant', text: 'activity.joined{engine=engine.codex,title=Report}' }),
    ...before
  ])
  expect(codex.last.input.handoff).toContain('Should we cover only this year?')
  expect(core.getConversationView(main).sentQuestions[0]!.enteredAt).toBe(deps.now())
})

it('keeps the initial prompt and handoff on retry and omits the handoff on an ordinary follow-up', async () => {
  const { id } = core.enterWorkItem(first)
  const start = codex.last
  expect(start.input.prompt).toMatch(/plan|approach/i)
  start.fail('network')
  await waitFor(() => codex.last !== start)
  expect(codex.last.input).toMatchObject({ prompt: start.input.prompt, handoff: start.input.handoff })
  codex.last.fail('crashed')
  await core.idle()
  core.close()
  core = createCore(deps)
  core.retryRun(codex.last.input.runId)
  expect(codex.last.input).toMatchObject({ prompt: start.input.prompt, handoff: start.input.handoff })
  codex.last.finish()
  await core.idle()
  core.sendMessage(id, 'Continue')
  expect(codex.last.input.handoff).toBeNull()
  const stored = useDatabase(db => db.prepare('SELECT handoff FROM run WHERE conversationId = ? ORDER BY seq').pluck().all(id))
  expect(stored).toEqual([start.input.handoff, start.input.handoff, start.input.handoff, null])
})

it('keeps the original handoff on retry and gives current settings and Workspace notes precedence', async () => {
  core.enterWorkItem(first)
  const start = codex.last
  expect(start.input.handoff).toContain('Admissions')
  expect(start.input.handoff).toContain('not provided by the user')
  start.fail('crashed')
  await core.idle()

  core.updateWorkspace(workspace, { ...core.getWorkspaceConfig(workspace), name: 'Fall registration' })
  core.updateWorkItem(first, { description: 'Count registrations by grade', due: '2026-12-24' })
  core.setWorkspaceRecord(workspace, 'Decided to switch to PowerPoint')
  core.retryRun(start.input.runId)
  const { handoff, cordRules, cordInstructions, workspaceRecord } = codex.last.input
  expect(handoff).toBe(start.input.handoff)
  for (const value of ['Fall registration', 'Count registrations by grade', '2026-12-24', 'Spreadsheet']) expect(cordInstructions).toContain(value)
  expect(workspaceRecord).toContain('Decided to switch to PowerPoint')
  expect(cordRules).toMatch(/use the configuration.*over the handoff/i)
  expect(cordRules).toContain('Newer decisions in the Workspace record override the original goal, recipient and format')
})

it('rejects forged work item IDs, counts Unicode characters and rolls back updates if writing a note fails', async () => {
  const { id } = core.openWorkItemConversation(first)
  const user = core.sendMessage(id, 'Verify')
  const run = codex.last
  for (const [tool, args] of [
    ['update_progress', { text: 'Out of scope' }], ['submit_artifact', { path: 'Output' }], ['ask_user', { question: 'Which year?' }]
  ] as const) {
    expect(toolFailed(await callTool(core, run, tool, { ...args, workItemId: second }))).toBe(true)
  }
  for (const c of ['𠮷', 'カ', 'あ', '한']) { // Chinese on purpose: Includes a supplementary Chinese character among the scripts with a 30-character limit.
    const bad = await callTool(core, run, 'update_progress', { text: c.repeat(31) })
    expect(bad.body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('30') }] } })
  }
  const text = '𠮷'.repeat(29) + ' \t한' // Chinese on purpose: These 29 Chinese characters and one Korean character fit exactly when whitespace is ignored.
  expect(toolFailed(await callTool(core, run, 'update_progress', { text: '  ' + text + '\n' }))).toBe(false)
  useDatabase(db => db.exec(`CREATE TRIGGER fail_note BEFORE INSERT ON message WHEN NEW.author='note'
    BEGIN SELECT RAISE(ABORT, 'no note'); END`))
  expect(toolFailed(await callTool(core, run, 'update_progress', { text: 'Roll back' }))).toBe(true)
  expect(core.listProgress(first)).toMatchObject([{ text, sourceMessageId: user.id }])
  expect(core.listProgress(second)).toEqual([])
})

it('deduplicates outputs by work item and real path, updates timestamps and keeps files after deletion', async () => {
  const path = join(folder, 'Brief 1.txt')
  writeFileSync(path, 'Keep me')
  symlinkSync(path, join(folder, 'alias'))
  const outside = folder + '-external'
  mkdirSync(outside)
  writeFileSync(join(outside, 'duplicate'), 'External')
  symlinkSync(outside, join(folder, 'link'))
  const { id } = core.openWorkItemConversation(first)
  core.sendMessage(id, 'Create a spreadsheet')
  for (const invalid of ['link/duplicate', '../Project-external/duplicate', 'Brief 1.txt\0']) {
    expect(toolFailed(await callTool(core, codex.last, 'submit_artifact', { path: invalid }))).toBe(true)
  }
  expect(toolFailed(await callTool(core, codex.last, 'submit_artifact', { path: 'alias' }))).toBe(false)
  const initial = core.listArtifacts(first)[0]!
  expect(initial).toMatchObject({ path, name: 'Brief 1.txt', createdAt: deps.now(), runId: codex.last.input.runId })
  codex.last.finish()
  await core.idle()
  deps.now = () => initial.createdAt + 500
  for (const item of [first, second]) {
    core.sendMessage(core.openWorkItemConversation(item).id, 'Update the spreadsheet')
    await callTool(core, codex.last, 'update_progress', { text: 'Updated' })
    await callTool(core, codex.last, 'submit_artifact', { path })
    if (item === first) {
      expect(core.listArtifacts(first)).toEqual([{ ...initial, updatedAt: deps.now(), runId: codex.last.input.runId }])
    }
    codex.last.finish()
    await core.idle()
  }
  const card = core.getWorkspaceConfig(workspace)
  card.items.shift()
  core.updateWorkspace(workspace, card)
  expect(core.listArtifacts(first)).toEqual([])
  expect(core.listProgress(first)).toEqual([])
  expect(core.listArtifacts(second)).toHaveLength(1)
  expect(core.listProgress(second)).toHaveLength(1)
  core.deleteWorkspace(workspace)
  expect(core.listArtifacts(second)).toEqual([])
  expect(core.listProgress(second)).toEqual([])
  expect(readFileSync(path, 'utf8')).toBe('Keep me')
  expect(useDatabase(db => db.pragma('foreign_key_check'))).toEqual([])
})

it('revokes the token and clears approvals on ask_user before resuming queued messages after exit', async () => {
  const { id } = core.openWorkItemConversation(first)
  core.sendMessage(id, 'Count the registrations')
  const run = codex.last
  run.emit({ type: 'session', sessionId: 'before' })
  run.emit({ type: 'approval_request', request: {
    requestId: 'x', kind: 'other', summary: 'Approval request', paths: [], command: null
  } })
  await waitFor(() => core.getConversationView(id).pendingApprovals.length === 1)
  expect(toolFailed(await callTool(core, run, 'ask_user', { question: ' ' }))).toBe(true)
  expect(toolFailed(await callTool(core, run, 'ask_user', { question: 'Which semester?' }))).toBe(false)
  expect((await callTool(core, run, 'update_progress', { text: 'Late update' })).status).toBe(401)
  expect(core.getConversationView(id).pendingApprovals).toEqual([])
  expect(core.sendMessage(id, 'Fall')).toMatchObject({ delivery: 'queued' })
  run.emit({ type: 'session', sessionId: 'late' })
  run.exit()
  await waitFor(() => codex.last !== run)
  expect(codex.last.input).toMatchObject({ sessionId: 'before', prompt: 'Fall' })
  expect(core.getConversationView(id).runs[0]!.status).toBe('completed')
})

it('shows work item IDs and entry flags and preserves question and dependency order in the handoff', async () => {
  core.updateWorkItem(report, { description: 'Compare the two groups', due: '2026-12-20', dependsOn: [second, first] })
  core.setWorkspaceRecord(workspace, 'Include late registrations\nGroup by class')
  for (const [id, text, file] of [[first, 'Tentatively chose A', 'A.txt'], [second, 'Verified B', 'B.txt']] as const) {
    core.enterWorkItem(id)
    writeFileSync(join(folder, file), text)
    await callTool(core, codex.last, 'update_progress', { text })
    await callTool(core, codex.last, 'submit_artifact', { path: file })
    codex.last.finish()
    await core.idle()
    expect(core.listProgress(id)).toMatchObject([{ sourceMessageId: null, text }])
  }
  core.sendMessage(main, 'I have two questions')
  const run = codex.last
  const details = toolText(await callTool(core, run, 'read_workspace', { workspaceId: workspace }))
  expect(rows(details).slice(1)).toMatchObject([
    { id: first, entered: true }, { id: second, entered: true }, { id: report, entered: false }
  ])
  const tools = await core.handleMcp(run.input.mcp!.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  expect(tools.body).toMatchObject({ result: { tools: expect.arrayContaining([
    expect.objectContaining({ name: 'send_to_work_item', inputSchema: expect.objectContaining({ additionalProperties: false }) })
  ]) } })
  for (const question of ['What is the scope?', 'How many people?']) {
    expect(toolFailed(await callTool(core, run, 'send_to_work_item', { workItemId: report, question }))).toBe(false)
  }
  codex.last.finish()
  await core.idle()
  const { id } = core.enterWorkItem(report)
  deps.t = () => 'Language changed'
  expect(core.getConversationView(id).messages.slice(1, 3).map(m => m.text)).toEqual([
    'session.joined{engine=engine.codex,date=date.short{m=12,d=17,w=week.4}}',
    ['intro.lead{title=Report,engine=engine.codex}', 'intro.description{text=Compare the two groups}',
      'intro.due{date=date.short{m=12,d=20,w=week.0}}',
      'intro.upstream{title=Verify,text=Verified B}', 'intro.upstream{title=Count,text=Tentatively chose A}',
      'intro.files{names=B.txtcfg.listSepA.txt}', 'intro.question{text=What is the scope?}', 'intro.question{text=How many people?}'].join('\n')
  ])
  const handoff = codex.last.input.handoff!
  expect(handoff).toMatch(/B\.txt.*A\.txt.*What is the scope\?.*How many people\?/s)
  expect(handoff).not.toMatch(/Verified B|Tentatively chose A|Include late registrations|Group by class|2026-12-25/)
  expect(codex.last.input.workspaceRecord).toBe('Include late registrations\nGroup by class')
  for (const date of ['2026-12-17', '2026-12-20']) expect(handoff).toContain(date)
  expect(core.getConversationView(main).sentQuestions.map(q => q.enteredAt)).toEqual([deps.now(), deps.now()])
  core.deleteWorkspace(workspace)
  expect(core.getConversationView(main).sentQuestions).toEqual([])
})

it('hands off the last 20 sent messages without progress and starts a fresh session when switching back', async () => {
  const { id } = core.enterWorkItem(report)
  codex.last.emit({ type: 'session', sessionId: 'stale' })
  codex.last.text('Opening remarks')
  codex.last.finish()
  await core.idle()
  for (let index = 0; index < 11; index++) {
    core.sendMessage(id, 'Question-' + index + '.')
    codex.last.text('Answer-' + index + '.')
    if (index === 10) {
      await callTool(core, codex.last, 'update_progress', { text: 'Earlier update' })
      await callTool(core, codex.last, 'update_progress', { text: 'Tentative final version' })
    }
    codex.last.finish()
    await core.idle()
  }
  const card = core.getWorkspaceConfig(workspace)
  Object.assign(card.items[2]!, { engine: 'claude_code', model: 'claude_code-model-a' })
  core.updateWorkspace(workspace, card)
  core.sendMessage(id, 'New instructions')
  const handoff = claude.last.input.handoff!
  expect(handoff).not.toContain('Tentative final version')
  expect(handoff).not.toMatch(/Earlier update|Opening remarks|Question-0\.|Answer-0\.|New instructions|session\.|intro\./)
  expect(handoff.match(/(?:Question|Answer)-\d+\./g)).toHaveLength(20)
  expect(handoff).toMatch(/Question-1\..*Answer-1\..*Question-10\..*Answer-10\./s)
  claude.last.text('Checked after handoff')
  claude.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'codex', model: 'codex-model-a' })
  core.sendMessage(id, 'Check again')
  expect(codex.last.input.sessionId).toBeNull()
  expect(codex.last.input.handoff).toContain('Checked after handoff')
  codex.last.finish()
  await core.idle()
  core.sendMessage(id, 'Keep checking')
  expect(codex.last.input).toMatchObject({ sessionId: null, handoff: null })
})

it('retries with the original engine even if the caller changes the returned conversation settings', async () => {
  const conversation = core.enterWorkItem(report)
  const run = codex.last
  conversation.config.engine = 'claude_code'
  conversation.config.model = 'claude_code-model-b'
  run.fail('network')
  await waitFor(() => core.getConversationView(conversation.id).runs.length === 2)
  expect(core.getConversationView(conversation.id).runs[1]).toMatchObject({
    engine: 'codex', model: 'codex-model-a', attempt: 2, userMessageIds: []
  })
})

it('links progress to the last message in the merged turn after an engine switch', async () => {
  const { id } = core.enterWorkItem(first)
  core.sendMessage(id, 'Count last year’s registrations')
  const last = core.sendMessage(id, 'Include this year too')
  core.updateWorkItem(first, { engine: 'claude_code', model: 'claude_code-model-a' })
  codex.last.finish()
  await waitFor(() => claude.runs.length === 1)
  core.sendMessage(id, 'Use this next turn')
  core.updateWorkItem(first, { engine: 'codex', model: 'codex-model-a' })
  expect(claude.last.input.prompt).toBe('Count last year’s registrations\n\nInclude this year too')
  expect(claude.last.input.handoff).not.toMatch(/Count last year’s registrations|Include this year too/)
  await callTool(core, claude.last, 'update_progress', { text: 'Counted both years' })
  expect(core.listProgress(first)).toMatchObject([{ sourceMessageId: last.id, author: 'claude_code' }])
})

it('resolves the real parent directory and rejects an external file with the same name', async () => {
  const outside = join(deps.dataDir, 'External')
  mkdirSync(join(outside, 'nested'), { recursive: true })
  symlinkSync(join(outside, 'nested'), join(folder, 'shortcut'))
  for (const dir of [outside, folder]) writeFileSync(join(dir, 'Spreadsheet'), 'Data')
  core.enterWorkItem(first)
  const result = await callTool(core, codex.last, 'submit_artifact', { path: 'shortcut/../Spreadsheet' })
  expect(result.body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringMatching(/outside/i) }] } })
  expect(core.listArtifacts(first)).toEqual([])
})

it('rejects previous-turn tokens and hands off only saved questions after restart', async () => {
  core.sendMessage(main, 'Pass this question to the report writer')
  const run = codex.last
  const target = { workItemId: report, question: 'Should we group by class?' }
  expect(toolFailed(await callTool(core, run, 'send_to_work_item', { ...target, runId: 'other' }))).toBe(true)
  expect(toolFailed(await callTool(core, run, 'send_to_work_item', target))).toBe(false)
  run.finish()
  await core.idle()
  core.sendMessage(main, 'Take another look')
  expect(codex.last.input.mcp!.token).not.toBe(run.input.mcp!.token)
  expect((await callTool(core, run, 'send_to_work_item', { ...target, question: 'Expired' })).status).toBe(401)
  expect((await callTool(core, run, 'remember_user', { text: 'Expired' })).status).toBe(401)
  expect(core.getMemory().text).toBe('')
  codex.last.finish()
  await core.idle()
  core.close()
  core = createCore(deps)
  expect(core.getConversationView(main).sentQuestions).toMatchObject([
    { runId: run.input.runId, workItemId: report, enteredAt: null, text: target.question }
  ])
  core.enterWorkItem(report)
  expect(codex.last.input.handoff).toContain(target.question)
  expect(codex.last.input.handoff).not.toContain('Expired')
})

it('keeps forwarded questions pending until the introduction even if an existing session switches engines', async () => {
  const { id } = core.openWorkItemConversation(report)
  core.sendMessage(main, 'Pass along a question')
  await callTool(core, codex.last, 'send_to_work_item', { workItemId: report, question: 'Should we include charts?' })
  codex.last.finish()
  await core.idle()
  core.sendMessage(id, 'Resume the previous conversation')
  codex.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'claude_code', model: 'claude_code-model-a' })
  core.sendMessage(id, 'Keep the same scope')
  expect(claude.last.input.handoff).not.toContain('Should we include charts?')
  expect(core.getConversationView(main).sentQuestions[0]!.enteredAt).toBeNull()
  claude.last.finish()
  await core.idle()
  core.enterWorkItem(report)
  expect(claude.last.input.handoff).toContain('Should we include charts?')
  claude.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'codex', model: 'codex-model-a' })
  core.sendMessage(id, 'Please verify')
  expect(codex.last.input.handoff).toContain('Should we include charts?')
})
