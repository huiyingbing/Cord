import { rmSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CoreApi, CoreDeps } from '../../contracts/core.js'
import { callTool, FakeEngine, FakeRun, fakeDeps, tempDir, toolFailed, waitFor } from '../../tests/acceptance/helpers.js'
import { openDatabase } from '../db/database.js'
import { writeConfig } from '../db/workspace-data.js'
import { createCore } from '../index.js'
import { approvalContext } from './fixtures/approval-context.js'

let deps: CoreDeps
let core: CoreApi
let codex: FakeEngine
let claude: FakeEngine
let workspace: string
let item: string
let session: string

beforeEach(() => {
  deps = fakeDeps(tempDir())
  codex = deps.engines.codex as FakeEngine
  claude = deps.engines.claude_code as FakeEngine
  const db = openDatabase(deps.dataDir)
  try {
    workspace = db.transaction(() => writeConfig(db, deps, null, {
      name: 'Recommendation', folder: deps.dataDir, goal: '', format: '', deliverTo: '',
      items: ['Venue', 'Email'].map(title => ({
        key: title, title, engine: 'claude_code', model: 'work-model', description: '',
        priority: 'medium', start: null, due: null, dependsOn: []
      }))
    }, deps.now()))()
  } finally {
    db.close()
  }
  core = createCore(deps)
  item = core.getWorkspace(workspace).items[0]!.id
  session = core.openWorkItemConversation(item).id
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

function main() {
  return core.openAssistantConversation({ engine: 'codex', model: 'main', effort: null, approvalMode: 'custom' }).id
}

function holdSummaries() {
  const start = codex.start.bind(codex)
  codex.start = input => {
    if (input.mcp || input.prompt.includes('"workItem"')) return start(input)
    const run = new FakeRun(input)
    codex.summaries.push(run)
    return run
  }
}

it('uses the work item model in a separate summary session when no main conversation exists', async () => {
  claude.summaryReply = '  Quotes collected  '
  core.enterWorkItem(item)
  claude.last.emit({ type: 'session', sessionId: 'work' })
  claude.last.text('Quotes collected')
  claude.last.finish()
  await core.idle()
  expect(claude.summaries).toHaveLength(1)
  expect(claude.summaries[0]!.input).toMatchObject({ model: 'work-model', approvalMode: 'ask', sessionId: null })
  expect(claude.summaries[0]!.input.prompt).toMatch(/current progress\s+none/i)
  expect(claude.summaries[0]!.input.prompt).toContain('Venue')
  expect(claude.summaries[0]!.input.prompt).toContain('not provided by the user')
  expect(core.listProgress(item)).toMatchObject([{ text: 'Quotes collected', author: 'assistant', sourceMessageId: null }])
  core.sendMessage(session, 'Continue')
  expect(claude.last.input.sessionId).toBe('work')
})

it('skips a summary only if the combined and trimmed chunks equal NO_PROGRESS', async () => {
  main()
  holdSummaries()
  const history = core.listActivity(workspace)
  core.sendMessage(session, 'Thanks')
  claude.last.finish()
  await waitFor(() => codex.summaries.length === 1)
  const first = codex.summaries[0]!
  first.text('\tNO_')
  first.text('PROGRESS\n')
  first.finish()
  await core.idle()
  expect(core.listProgress(item)).toEqual([])
  expect(core.getConversationView(session).messages.filter(m => m.author === 'note')).toEqual([])
  expect(core.listActivity(workspace)).toEqual(history)

  core.sendMessage(session, 'Did you test this marker?')
  claude.last.finish()
  await waitFor(() => codex.summaries.length === 2)
  const second = codex.summaries[1]!
  second.text('NO_PROGRESS')
  second.text(' validation passed')
  second.finish()
  await core.idle()
  expect(core.listProgress(item)).toMatchObject([{ author: 'assistant', text: 'NO_PROGRESS validation passed' }])
})

it('discards earlier queued summaries after a tool update and still summarizes later turns', async () => {
  core.sendMessage(main(), 'Keep the main conversation busy')
  codex.summaryReply = 'Parking confirmed'
  core.sendMessage(session, 'Ask for a quote')
  const first = claude.last
  const price = core.sendMessage(session, 'Verify the quote')
  first.finish()
  await waitFor(() => claude.last !== first)
  const second = claude.last
  await callTool(core, second, 'update_progress', { text: 'Quote confirmed' })
  const parking = core.sendMessage(session, 'Ask about parking')
  second.finish()
  await waitFor(() => claude.last !== second)
  claude.last.finish()
  await waitFor(() => core.getConversationView(session).runs.at(-1)?.status === 'completed')
  codex.last.finish()
  await core.idle()
  expect(codex.summaries).toHaveLength(1)
  expect(core.listProgress(item)).toMatchObject([
    { author: 'claude_code', text: 'Quote confirmed', sourceMessageId: price.id },
    { author: 'assistant', text: 'Parking confirmed', sourceMessageId: parking.id }
  ])
})

it('discards a summary without logging usage if the user repeats an update in the same millisecond', async () => {
  core.writeProgress(item, 'Waiting for a quote')
  claude.summaryReply = 'hold'
  core.sendMessage(session, 'Ask again')
  claude.last.finish()
  await waitFor(() => claude.summaries.length === 1)
  const summary = claude.summaries[0]!
  const latest = core.writeProgress(item, 'Waiting for a quote')
  const usage = core.listUsage()
  expect(summary.stopRequested).toBe(false)
  summary.text('Quote received')
  summary.finish()
  await core.idle()
  expect(core.listProgress(item).at(-1)).toEqual(latest)
  expect(core.listUsage()).toEqual(usage)
  expect(core.getConversationView(session).messages.filter(m => m.author === 'note')).toEqual([])
})

it('summarizes only the last 10 sent messages through ask_user after a tool validation error', async () => {
  deps.engineContext = approvalContext
  core.setWorkDefault('codex', { approvalMode: 'read_only' })
  const assistant = main()
  expect(core.getAssistantConversation()!.config.approvalMode).toBe('read_only')
  for (let i = 0; i < 5; i++) {
    core.sendMessage(session, 'Question-' + i)
    claude.last.text('Answer-' + i)
    await callTool(core, claude.last, 'update_progress', { text: 'Progress note' })
    claude.last.finish()
    await core.idle()
  }
  core.writeProgress(item, 'Three quotes received')
  const user = core.sendMessage(session, 'B looks good but needs confirmation')
  const run = claude.last
  expect(toolFailed(await callTool(core, run, 'update_progress', { text: '长'.repeat(31) }))).toBe(true) // Chinese on purpose: Exercises the 30-character limit for Chinese updates.
  core.updateConversationConfig(assistant, { model: 'updated' })
  core.setCustomInstructions('Be concise')
  core.setMemory('The user is a teacher')
  core.setWorkspaceRecord(workspace, 'Project background')
  codex.summaryReply = 'Tentatively chose B, pending availability'
  await callTool(core, run, 'ask_user', { question: 'Which day?' })
  core.sendMessage(session, 'Tuesday')
  const last = core.sendMessage(session, 'Thursday also works')
  run.exit()
  await waitFor(() => claude.last !== run)
  await callTool(core, claude.last, 'update_progress', { text: 'Both days work' })
  claude.last.finish()
  await core.idle()
  expect(codex.summaries).toHaveLength(1)
  const { input } = codex.summaries[0]!
  expect(input).toMatchObject({
    model: 'updated', approvalMode: 'ask', customInstructions: 'Be concise', memory: '', workspaceRecord: ''
  })
  expect(input.prompt).toMatch(/Question-1.*Answer-1.*Question-4.*Answer-4.*B looks good but needs confirmation.*Which day\?/s)
  expect(input.prompt).toContain('Three quotes received')
  expect(input.prompt).not.toMatch(/暂定|已定/) // Chinese on purpose: Checks that the prompt no longer includes the old Chinese decision labels.
  expect(input.prompt).toContain('no new progress')
  expect(input.prompt).not.toMatch(/Question-0|Answer-0|Progress note|Tuesday|Thursday|Project background/)
  expect(core.listProgress(item)).toContainEqual(expect.objectContaining({
    author: 'assistant', text: 'Tentatively chose B, pending availability', sourceMessageId: user.id
  }))
  expect(core.listProgress(item).at(-1)).toMatchObject({ text: 'Both days work', sourceMessageId: last.id })
  expect(core.getWorkspace(workspace).items[0]!.status).toBe('todo')
})

it('allows message withdrawal during a summary and waits for the summary and main turn to finish', async () => {
  const assistant = main()
  holdSummaries()
  core.sendMessage(session, 'Compare the options')
  let idle = false
  const finished = core.idle().then(() => { idle = true })
  claude.last.finish()
  await waitFor(() => core.getConversationView(session).runs[0]!.status === 'completed')
  expect(codex.summaries).toHaveLength(1)
  expect(idle).toBe(false)
  const summary = codex.summaries[0]!
  summary.emit({ type: 'session', sessionId: 'private' })
  summary.text('  Tentatively chose B, ')
  expect(core.getConversationView(assistant)).toMatchObject({ messages: [], runs: [] })
  const queued = core.sendMessage(assistant, 'Withdraw this')
  expect(queued).toMatchObject({ delivery: 'queued' })
  expect(core.withdrawMessage(queued.id)).toBe(true)
  core.sendMessage(assistant, 'Continue')
  expect(codex.runs).toHaveLength(0)
  summary.text('pending confirmation  ')
  summary.finish()
  await waitFor(() => codex.runs.length === 1)
  expect(codex.last.input).toMatchObject({ prompt: 'Continue', sessionId: null })
  expect(idle).toBe(false)
  codex.last.finish()
  await finished
  expect(core.listProgress(item)).toMatchObject([{ text: 'Tentatively chose B, pending confirmation' }])
  expect(core.getConversationView(assistant).runs).toHaveLength(1)
  expect(core.getConversationView(session).runs).toHaveLength(1)
})

it('runs summaries in order after the main turn and discards partial text on stop or stream loss', async () => {
  const assistant = main()
  holdSummaries()
  core.sendMessage(assistant, 'Main conversation')
  core.sendMessage(session, 'First question')
  core.sendMessage(session, 'Second question')
  const first = claude.last
  first.finish()
  await waitFor(() => claude.last !== first)
  claude.last.finish()
  await waitFor(() => core.getConversationView(session).runs[1]!.status === 'completed')
  expect(codex.summaries).toHaveLength(0)
  codex.last.finish()
  await waitFor(() => core.getConversationView(assistant).runs[0]!.status === 'completed')
  expect(codex.summaries).toHaveLength(1)
  expect(codex.summaries[0]!.input.prompt).not.toContain('Second question')
  codex.summaries[0]!.text('Stopped')
  codex.summaries[0]!.exit()
  await waitFor(() => codex.summaries.length === 2)
  expect(codex.summaries[1]!.input.prompt).toContain('Second question')
  codex.summaries[1]!.text('Stream interrupted')
  codex.summaries[1]!.end()
  await core.idle()
  expect(core.listProgress(item)).toEqual([])
  expect(core.getConversationView(session).messages.filter(m => m.author === 'note')).toEqual([])
})

it('lets users stop a retry queued behind a summary and updates its approval mode only while pending', async () => {
  deps.engineContext = approvalContext
  const assistant = main()
  holdSummaries()
  core.sendMessage(assistant, 'Original request')
  const original = codex.last.input.runId
  codex.last.fail('crashed')
  await core.idle()
  core.sendMessage(session, 'Compare')
  claude.last.finish()
  await waitFor(() => codex.summaries.length === 1)
  core.retryRun(original)
  await core.stopRun(assistant)
  expect(core.getConversationView(assistant).runs.at(-1)!.status).toBe('stopped')
  const messages: (string | null)[] = []
  core.onChange(change => { if (change.entity === 'message') messages.push(change.id) })
  const retry = core.retryRun(original)
  expect(codex.runs).toHaveLength(1)
  core.updateConversationConfig(assistant, { engine: 'claude_code', model: 'other' })
  core.setWorkDefault('codex', { approvalMode: 'read_only' })
  core.updateConversationConfig(assistant, { approvalMode: 'plan' })
  expect(core.getConversationView(session).conversation.config.approvalMode).toBe('plan')
  expect(core.getConversationView(assistant).runs.map(r => r.approvalMode)).toEqual(['ask', 'ask', 'read_only'])
  expect(codex.summaries[0]!.modes).toEqual([])
  codex.summaries[0]!.finish()
  await waitFor(() => codex.runs.length === 2)
  expect(codex.last.input).toMatchObject({ runId: retry.id, prompt: 'Original request', model: 'main', approvalMode: 'read_only' })
  expect(codex.last.modes).toEqual([])
  codex.last.finish()
  await core.idle()
  expect(messages).toEqual([retry.replyMessageId])
  expect(core.getConversationView(assistant).runs.map(r => r.status)).toEqual(['failed', 'stopped', 'completed'])
})

it('tries one summary after an update rolls back and enforces the English word limit without retrying', async () => {
  main()
  const previous = core.writeProgress(item, 'Previous update')
  const t = deps.t
  deps.t = (key, params) => {
    if (key === 'session.progressUpdated') throw new Error('missing translation')
    return t(key, params)
  }
  core.sendMessage(session, 'Start')
  expect(toolFailed(await callTool(core, claude.last, 'update_progress', { text: 'First draft' }))).toBe(true)
  codex.summaryReply = 'Cannot save this update'
  claude.last.finish()
  await core.idle()
  deps.t = t
  for (const reply of ['word '.repeat(16), ' \t\n', 'word '.repeat(15)]) {
    core.sendMessage(session, 'Continue')
    codex.summaryReply = reply
    claude.last.finish()
    await core.idle()
  }
  expect(codex.summaries).toHaveLength(4)
  expect(core.listProgress(item)).toMatchObject([previous, { author: 'assistant', text: 'word '.repeat(15).trim() }])
  expect(core.getConversationView(session).messages.filter(m => m.author === 'note')).toHaveLength(1)
})

it('shows the main conversation but keeps summaries and overview rewrites out of chat without MCP', async () => {
  core.close()
  core = createCore({ ...deps, mcpUrl: null })
  const assistant = main()
  const start = vi.spyOn(codex, 'start')
  core.sendMessage(assistant, 'Main question')
  await waitFor(() => codex.runs.length === 1, 'the main conversation to start')
  codex.last.finish()
  await core.idle()
  expect(start).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ mcp: null, prompt: 'Main question' }))
  const before = core.getConversationView(assistant)
  expect(before.runs).toMatchObject([{ id: start.mock.calls[0]![0].runId, status: 'completed' }])
  codex.summaryReply = 'Tentatively chose B'
  core.sendMessage(session, 'B looks good')
  await waitFor(() => claude.runs.length === 1, 'the work item to start')
  claude.last.finish()
  await core.idle()
  expect(start).toHaveBeenCalledTimes(3)
  expect(start).toHaveBeenNthCalledWith(2, expect.objectContaining({
    mcp: null, allowedTools: [], prompt: expect.stringContaining('B looks good')
  }))
  expect(start).toHaveBeenNthCalledWith(3, expect.objectContaining({
    mcp: null, allowedTools: [], prompt: expect.stringContaining('Tentatively chose B')
  }))
  expect(core.getConversationView(assistant)).toEqual(before)
  expect(core.listProgress(item)).toMatchObject([{ author: 'assistant', text: 'Tentatively chose B' }])
})

it('deletes the work item and unblocks the main chat even if stopping its summary throws', async () => {
  const assistant = main()
  holdSummaries()
  core.sendMessage(session, 'Compare')
  claude.last.finish()
  await waitFor(() => codex.summaries.length === 1)
  const summary = codex.summaries[0]!
  summary.stop = () => { throw new Error('Engine already exited') }
  core.sendMessage(assistant, 'Continue')
  const config = core.getWorkspaceConfig(workspace)
  config.items.shift()
  core.updateWorkspace(workspace, config)
  await waitFor(() => codex.runs.length === 1)
  summary.text('Late update')
  summary.finish()
  codex.last.finish()
  await core.idle()
  expect(core.listProgress(item)).toEqual([])
  expect(core.listActivity(workspace).some(a => a.text.includes('Late update'))).toBe(false)
})

it('stops a summary that requests approval, discards partial text and releases the Assistant', async () => {
  main()
  holdSummaries()
  core.sendMessage(session, 'Compare')
  claude.last.finish()
  await waitFor(() => codex.summaries.length === 1)
  const summary = codex.summaries[0]!
  summary.text('Incomplete')
  summary.emit({ type: 'approval_request', request: {
    requestId: 'p', kind: 'command', summary: 'Run a command', paths: [], command: 'pwd'
  } })
  await waitFor(() => summary.stopRequested, 'the summary engine to receive the stop request')
  expect(summary.approvals).toEqual([])
  summary.exit()
  await core.idle()
  expect(core.listProgress(item)).toEqual([])
})
