import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CoreApi, CoreDeps } from '../../contracts/core.js'
import { callTool, FAKE_ENGINE_CONTEXT, FakeEngine, type FakeRun, fakeDeps, refTo, tempDir, toolFailed, waitFor } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'
import { approvalContext } from './fixtures/approval-context.js'

let deps: CoreDeps
let core: CoreApi
let codex: FakeEngine
let claude: FakeEngine
let main: string
let item: string
let other: string
let itemId: string
let workspaceId: string
let folder: string

beforeEach(async () => {
  deps = fakeDeps(tempDir(), { engineContext: approvalContext })
  codex = deps.engines.codex as FakeEngine
  claude = deps.engines.claude_code as FakeEngine
  core = createCore(deps)
  folder = join(realpathSync(deps.dataDir), 'Project')
  mkdirSync(folder)
  core.completeOnboarding(folder)
  main = core.openAssistantConversation({ engine: 'codex', model: 'main', effort: null, approvalMode: 'ask' }).id
  const { workspace, items } = core.createWorkspace({
    name: 'Conference', folder, goal: '', deliverTo: '', format: '',
    items: (['codex', 'claude_code'] as const).map((engine, i) => ({
      key: engine, title: i ? 'Venue' : 'Budget', engine, model: 'work', description: '',
      priority: 'medium', start: null, due: null, dependsOn: []
    }))
  })
  workspaceId = workspace.id
  itemId = items[0]!.id
  item = core.openWorkItemConversation(itemId).id
  other = core.openWorkItemConversation(items[1]!.id).id
  await core.idle()
})

afterEach(() => {
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

function complete(run: FakeRun, sessionId: string) {
  run.emit({ type: 'session', sessionId })
  run.finish()
}

async function resume(id: string, engine = codex) {
  core.sendMessage(id, 'Earlier request')
  complete(engine.last, 'old')
  await core.idle()
  core.sendMessage(id, 'Current request')
  return engine.last
}

it('finishes a failed main restart and immediately picks up the waiting topic', async () => {
  const lost = await resume(main)
  core.sendMessage(other, 'Arrange my travel')
  expect(toolFailed(await callTool(core, claude.last, 'hand_to_assistant', { topic: 'Flights', details: 'Arrange my travel' }))).toBe(false)
  claude.last.finish()
  await waitFor(() => core.getConversationView(other).runs.at(-1)?.status === 'completed')
  vi.spyOn(codex, 'start').mockImplementationOnce(() => { throw new Error('Cannot start') })
  lost.lose()
  await waitFor(() => core.getConversationView(main).runs.length === 3)
  expect(core.getConversationView(main).runs.slice(1)).toMatchObject([
    { id: lost.input.runId, status: 'failed', errorKind: 'crashed', attempt: 1 },
    { status: 'running', userMessageIds: [] }
  ])
  expect(codex.last.input.sessionId).toBeNull()
  for (const text of ['Flights', 'Earlier request', 'Current request']) expect(codex.last.input.handoff).toContain(text)
  expect(core.listUsage().filter(entry => entry.data.event === 'engine_error')).toHaveLength(1)
  complete(codex.last, 'new')
  await core.idle()
})

it('releases a work item after a synchronous restart failure and saves the rebuilt handoff for manual retry', async () => {
  const lost = await resume(item)
  vi.spyOn(codex, 'start').mockImplementationOnce(() => { throw new Error('Cannot start') })
  lost.lose()
  await core.idle()
  expect(core.getConversationView(item).runs.at(-1)).toMatchObject({ id: lost.input.runId, status: 'failed', errorKind: 'crashed' })
  core.close()
  core = createCore(deps)
  const retry = core.retryRun(lost.input.runId)
  expect(retry).toMatchObject({ status: 'running', attempt: 2 })
  expect(codex.last.input).toMatchObject({ sessionId: null, handoff: expect.stringContaining('Earlier request'), prompt: 'Current request' })
  complete(codex.last, 'new')
  await core.idle()
})

it.each(['summary', 'overview'])('releases the Assistant on a lost %s without waiting for stream closure or saving partial output', async kind => {
  const jobs = kind === 'summary' ? codex.summaries : codex.overviews
  const before = jobs.length
  if (kind === 'summary') {
    codex.summaryReply = 'hold'
    core.sendMessage(item, 'Check dates')
    codex.last.finish()
  } else {
    codex.overviewReply = 'hold'
    core.writeProgress(itemId, 'Dates checked')
  }
  await waitFor(() => jobs.length > before)
  const job = jobs.at(-1)!
  const reminder = core.getOverviewReminder(workspaceId)
  const progress = core.listProgress(itemId)
  const usage = core.listUsage()
  expect(core.sendMessage(main, 'Continue')).toMatchObject({ delivery: 'queued' })
  job.text(kind === 'summary' ? 'Incomplete' : '{"text":"Incomplete","workItem":1}')
  job.emit({ type: 'session_lost' })
  await waitFor(() => codex.runs.at(-1)?.input.prompt === 'Continue')
  codex.last.finish()
  await core.idle()
  expect(jobs).toHaveLength(before + 1)
  expect(core.getOverviewReminder(workspaceId)).toEqual(reminder)
  expect(core.listProgress(itemId)).toEqual(progress)
  expect(core.listUsage()).toEqual(usage)
})

it('recovers simultaneous losses independently and resumes each replacement session', async () => {
  const chats = [[main, codex], [item, codex], [other, claude]] as const
  for (const [id, engine] of chats) {
    core.sendMessage(id, 'History ' + id)
    complete(engine.last, 'old-' + id)
  }
  await core.idle()
  const lost = chats.map(([id, engine]) => {
    core.sendMessage(id, 'Continue ' + id)
    return engine.last
  })
  for (const run of lost) run.lose()
  await waitFor(() => codex.runs.length === 6 && claude.runs.length === 3)
  for (const [id, engine] of chats) {
    const original = lost.find(run => run.input.sessionId === 'old-' + id)!
    const replacement = engine.runs.findLast(run => run.input.runId === original.input.runId)!
    expect(replacement.input).toMatchObject({ sessionId: null, prompt: 'Continue ' + id })
    expect(replacement.input.handoff).toContain('History ' + id)
    expect(replacement.input.handoff!.match(/History /g)).toHaveLength(1)
    complete(replacement, 'new-' + id)
  }
  await core.idle()
  for (const [id, engine] of chats) {
    core.sendMessage(id, 'Next')
    expect(engine.last.input).toMatchObject({ sessionId: 'new-' + id, handoff: null })
    engine.last.finish()
  }
  await core.idle()
})

it('keeps file paths in recent and omitted messages and excludes all inputs of the current retry', async () => {
  const earlier = join(folder, 'old quote.txt')
  const recent = join(folder, 'costs.csv')
  const current = join(folder, 'new quote.txt')
  for (const file of [earlier, recent, current]) writeFileSync(file, 'File contents')
  const text = 'Review @old quote.txt'.padEnd(50_000, '.')
  core.sendMessage(item, text, [refTo(text, earlier)])
  codex.last.text('Reviewed')
  complete(codex.last, 'old')
  await core.idle()
  core.sendMessage(item, 'Check @costs.csv', [refTo('Check @costs.csv', recent)])
  complete(codex.last, 'old')
  await core.idle()
  core.sendMessage(item, 'Compare prices')
  const failed = codex.last
  const queued = 'Use @new quote.txt'
  core.sendMessage(item, queued, [refTo(queued, current)])
  failed.fail('crashed')
  await core.idle()
  core.retryRun(failed.input.runId)
  const retry = codex.last
  retry.lose()
  await waitFor(() => codex.last !== retry)
  const { handoff, prompt } = codex.last.input
  for (const part of [earlier, '50000 characters omitted', 'Reviewed', 'Check @costs.csv', recent]) expect(handoff).toContain(part)
  for (const part of ['Compare prices', queued, current]) {
    expect(prompt).toContain(part)
    expect(handoff).not.toContain(part)
  }
  expect(handoff).not.toContain('File contents')
  complete(codex.last, 'new')
  await core.idle()
})

it('forgets an early session event if the replacement fails before connecting, even after reopening', async () => {
  const lost = await resume(other, claude)
  lost.emit({ type: 'session', sessionId: 'old' })
  lost.lose()
  await waitFor(() => claude.last !== lost)
  claude.last.fail('crashed')
  await core.idle()
  core.close()
  core = createCore(deps)
  core.sendMessage(other, 'Try again')
  expect(claude.last.input.sessionId).toBeNull()
  for (const part of ['Earlier request', 'Current request']) expect(claude.last.input.handoff).toContain(part)
  complete(claude.last, 'new')
  await core.idle()
})

it('restarts with the current approval mode of the running engine even if the conversation switched engines', async () => {
  core.updateConversationConfig(main, { engine: 'claude_code', model: 'other-model' })
  core.sendMessage(main, 'Other history')
  complete(claude.last, 'other-session')
  await core.idle()
  core.updateConversationConfig(main, { engine: 'codex', model: 'main' })
  const lost = await resume(main)
  core.updateConversationConfig(main, { engine: 'claude_code', model: 'other-model' })
  core.setWorkDefault('codex', { approvalMode: 'auto_review' })
  core.setCustomInstructions('Be concise')
  lost.lose()
  await waitFor(() => codex.last !== lost)
  expect(codex.last.input).toMatchObject({ runId: lost.input.runId, approvalMode: 'auto_review', model: 'main', customInstructions: 'Be concise' })
  expect(core.getConversationView(main).runs.at(-1)!.approvalMode).toBe('auto_review')
  expect(core.getAssistantConversation()!.config).toMatchObject({ engine: 'claude_code', approvalMode: 'manual' })
  complete(codex.last, 'new')
  await core.idle()
  core.sendMessage(main, 'Next turn')
  expect(claude.last.input.sessionId).toBe('other-session')
  expect(claude.last.input.handoff).not.toContain('Other history')
  expect(claude.last.input.handoff).toContain('Current request')
  complete(claude.last, 'other-session')
  await core.idle()
})

it.each([
  ['available', 'auto_review'],
  ['unavailable', 'ask']
])('uses the effective approval mode when auto review is %s and routes later changes to the new handle', async (availability, expected) => {
  if (availability === 'unavailable') deps.engineContext = () => FAKE_ENGINE_CONTEXT
  const lost = await resume(item)
  const updated = core.updateConversationConfig(item, { approvalMode: 'auto_review' })
  expect(updated.config.approvalMode).toBe(expected)
  core.setMemory('Prefer short answers')
  core.setWorkspaceRecord(workspaceId, 'Budget approved')
  lost.lose()
  await waitFor(() => codex.last !== lost)
  expect(codex.last.input).toMatchObject({
    approvalMode: expected, memory: 'Prefer short answers', workspaceRecord: 'Budget approved'
  })
  expect(core.getConversationView(item).runs.at(-1)!.approvalMode).toBe(expected)
  core.updateConversationConfig(item, { approvalMode: 'ask' })
  expect(codex.last.modes).toEqual(['ask'])
  expect(lost.modes).toEqual([expected])
  complete(codex.last, 'new')
  await core.idle()
})

it('retains the topic of a manually retried turn even after another turn handled it', async () => {
  core.sendMessage(main, 'Hello')
  complete(codex.last, 'old')
  await core.idle()
  core.sendMessage(other, 'Book a ticket')
  expect(toolFailed(await callTool(core, claude.last, 'hand_to_assistant', { topic: 'Flights', details: 'One ticket for Tuesday' }))).toBe(false)
  claude.last.finish()
  const take = codex.last
  take.emit({ type: 'session', sessionId: 'old' })
  take.fail('crashed')
  await core.idle()
  core.sendMessage(main, 'Continue')
  complete(codex.last, 'old')
  await core.idle()
  core.retryRun(take.input.runId)
  const retry = codex.last
  expect(retry.input.handoff).toContain('Flights')
  retry.lose()
  await waitFor(() => codex.last !== retry)
  expect(codex.last.input.handoff).toContain('Book a ticket')
  expect(JSON.parse(codex.last.input.handoff!)).toMatchObject({
    details: 'One ticket for Tuesday', userMessages: ['Book a ticket']
  })
  expect(codex.last.input.handoff!.match(/Flights/g)).toHaveLength(1)
  complete(codex.last, 'new')
  await core.idle()
})
