import { realpathSync, rmSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import { callTool, FakeEngine, fakeDeps, tempDir, waitFor } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'
import { approvalContext } from './fixtures/approval-context.js'

let core: CoreApi
let deps: CoreDeps
let engine: FakeEngine
let main: string
let item: string
let workspaceId: string

beforeEach(async () => {
  deps = fakeDeps(tempDir(), { engineContext: approvalContext })
  engine = deps.engines.claude_code as FakeEngine
  core = createCore(deps)
  const folder = realpathSync(deps.dataDir)
  core.completeOnboarding(folder)
  main = core.openAssistantConversation({ engine: 'claude_code', model: 'main', effort: 'high', approvalMode: 'manual' }).id
  const { workspace, items } = core.createWorkspace({
    name: 'Conference', folder, goal: '', deliverTo: '', format: '',
    items: [{ key: 'a', title: 'Quotes', engine: 'claude_code', model: 'work', description: '',
      priority: 'medium', start: null, due: null, dependsOn: [] }]
  })
  workspaceId = workspace.id
  item = core.openWorkItemConversation(items[0]!.id).id
  await core.idle()
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

async function startSession(id: string) {
  core.sendMessage(id, 'Export all quotes')
  engine.last.emit({ type: 'session', sessionId: 'original' })
  engine.last.finish()
  await core.idle()
}

function follow(conversationId: string, commands = ['Export quotes']) {
  return core.startFollowUp({ conversationId, engine: 'claude_code', sessionId: 'original', commands })
}

it('records a synchronous start failure, notifies in message order and releases the conversation', async () => {
  await startSession(main)
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  vi.spyOn(engine, 'start').mockImplementationOnce(() => { throw new Error('Cannot start') })
  const failed = follow(main)!
  await core.idle()
  expect(failed).toMatchObject({ status: 'failed', errorKind: 'crashed', userMessageIds: [] })
  const { messages, runs } = core.getConversationView(main)
  expect(runs.at(-1)).toEqual(failed)
  expect(changes.filter(c => c.entity === 'message').map(c => c.id)).toEqual(messages.slice(-2).map(m => m.id))
  expect(core.listUsage().filter(entry => entry.data.event === 'engine_error')).toHaveLength(1)
  expect(core.retryRun(failed.id)).toMatchObject({ attempt: 2, status: 'running' })
  expect(engine.last.input).toMatchObject({ followUp: false, prompt: expect.stringContaining('Export quotes') })
  engine.last.finish()
  await core.idle()
})

it('stops a follow-up and revokes its tools when the workspace is deleted', async () => {
  await startSession(item)
  follow(item)
  const running = engine.last
  const starts = engine.runs.length
  core.deleteWorkspace(workspaceId)
  expect(running.stopRequested).toBe(true)
  expect((await callTool(core, running, 'remember_user', { text: 'Late output' })).status).toBe(401)
  running.fail('network')
  running.exit()
  await core.idle()
  expect(engine.runs).toHaveLength(starts)
  expect(core.listItemActivity()).toEqual([])
  expect(() => core.getConversationView(item)).toThrow('CORE_CONVERSATION_NOT_FOUND')
})

it.each(['main', 'item'])('restarts a lost %s session with the same run and prompt and a fresh tool token', async where => {
  const id = where === 'main' ? main : item
  await startSession(id)
  core.setWorkDefault('claude_code', { approvalMode: 'acceptEdits' })
  const run = follow(id, ['Export quotes', 'Check totals'])!
  const original = engine.last
  expect(original.input.approvalMode).toBe('acceptEdits')
  expect(original.input.prompt).toContain('Check totals')
  const usage = core.listUsage()
  original.lose()
  await waitFor(() => engine.last !== original)
  expect(engine.last.input).toMatchObject({
    runId: run.id, conversationId: id, followUp: false, sessionId: null, prompt: original.input.prompt,
    handoff: expect.stringContaining('Export all quotes')
  })
  expect(engine.last.input.mcp!.token).not.toBe(original.input.mcp!.token)
  expect((await callTool(core, original, 'remember_user', { text: 'Late output' })).status).toBe(401)
  expect(core.listUsage()).toEqual(usage)
  engine.last.emit({ type: 'session', sessionId: 'replacement' })
  engine.last.finish()
  await core.idle()
  const view = core.getConversationView(id)
  expect(view.runs).toHaveLength(2)
  expect(view.runs.at(-1)).toMatchObject({ id: run.id, attempt: 1, status: 'completed' })
  expect(view.messages.filter(m => m.author === 'note')).toHaveLength(2)
  expect(follow(id)).toBeNull()
})

it.each(['main', 'item'])('rejects a follow-up after reopening with an interrupted %s turn and preserves the user message for retry', async where => {
  const id = where === 'main' ? main : item
  await startSession(id)
  const message = core.sendMessage(id, 'Review the budget')
  core.close()
  core = createCore(deps)
  const before = core.getConversationView(id)
  const interrupted = before.runs.at(-1)!
  expect(interrupted).toMatchObject({ status: 'interrupted', userMessageIds: [message.id] })
  const changes: CoreChange[] = []
  const off = core.onChange(change => changes.push(change))
  const starts = engine.runs.length
  expect(follow(id)).toBeNull()
  off()
  expect(changes).toEqual([])
  expect(engine.runs).toHaveLength(starts)
  expect(core.getConversationView(id)).toEqual(before)
  core.retryRun(interrupted.id)
  expect(engine.last.input).toMatchObject({ followUp: false, sessionId: 'original', prompt: message.text })
  engine.last.finish()
  await core.idle()
})

it('retries an interrupted follow-up with no commands after reopening without inventing a message', async () => {
  await startSession(item)
  const run = follow(item, [])!
  const { prompt } = engine.last.input
  expect(prompt.trim()).not.toBe('')
  core.close()
  core = createCore(deps)
  expect(core.retryRun(run.id)).toMatchObject({ attempt: 2, userMessageIds: [] })
  expect(engine.last.input).toMatchObject({ followUp: false, prompt, sessionId: 'original' })
  expect(core.getConversationView(item).messages.map(m => m.author)).toEqual(['user', 'agent', 'agent', 'agent'])
  engine.last.finish()
  await core.idle()
})

it('lets only the follow-up bypass a running overview and keeps the next user message withdrawable', async () => {
  await startSession(main)
  engine.overviewReply = 'hold'
  const before = engine.overviews.length
  core.writeProgress(core.getWorkspace(workspaceId).items[0]!.id, 'Exporting')
  await waitFor(() => engine.overviews.length > before)
  const overview = engine.overviews.at(-1)!
  expect(overview.input).toMatchObject({ followUp: false, conversationId: null })
  const run = follow(main)!
  expect(engine.last.input.runId).toBe(run.id)
  const queued = core.sendMessage(main, 'Wait for the report')
  engine.last.finish()
  await waitFor(() => core.getConversationView(main).runs.find(r => r.id === run.id)?.status === 'completed')
  expect(core.withdrawMessage(queued.id)).toBe(true)
  core.sendMessage(main, 'Continue')
  overview.finish()
  await waitFor(() => engine.last.input.prompt === 'Continue')
  engine.last.finish()
  await core.idle()
})

it('keeps queued messages on hold after a failed follow-up overlaps a summary', async () => {
  await startSession(main)
  engine.summaryReply = 'hold'
  core.sendMessage(item, 'Review totals')
  engine.last.finish()
  await waitFor(() => engine.summaries.length === 1)
  const first = core.sendMessage(main, 'First question')
  const run = follow(main)!
  const second = core.sendMessage(main, 'Second question')
  engine.last.fail('crashed')
  await waitFor(() => core.getConversationView(main).runs.at(-1)?.status === 'failed')
  engine.summaries[0]!.finish()
  await new Promise(resolve => setImmediate(resolve))
  expect(core.getConversationView(main).runs.at(-1)?.id).toBe(run.id)
  expect(core.withdrawMessage(first.id)).toBe(true)
  expect(core.withdrawMessage(second.id)).toBe(true)
  await core.idle()
})

it.each([true, false])('checks for new queued messages across automatic retries when withdrawal is %s', async withdraw => {
  await startSession(main)
  core.sendMessage(main, 'Review')
  const held = core.sendMessage(main, 'Earlier')
  const stopping = core.stopRun(main)
  engine.last.exit()
  await stopping
  expect(follow(main)).not.toBeNull()
  const original = engine.last
  const added = core.sendMessage(main, 'Later')
  original.fail('network')
  await waitFor(() => engine.last !== original)
  const retry = engine.last
  expect(retry.input.prompt).toBe(original.input.prompt)
  if (withdraw) expect(core.withdrawMessage(added.id)).toBe(true)
  retry.finish()
  await waitFor(() => core.getConversationView(main).runs.find(r => r.id === retry.input.runId)?.status === 'completed')
  if (withdraw) {
    expect(engine.last).toBe(retry)
    expect(core.withdrawMessage(held.id)).toBe(true)
  } else {
    expect(engine.last.input.prompt).toBe('Earlier\n\nLater')
    engine.last.finish()
  }
  await core.idle()
})
