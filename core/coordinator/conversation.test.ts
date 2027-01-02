import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConversationView, type ConversationConfig } from '../../contracts/conversation.js'
import { CORE_DB_FILENAME, type CoreApi, type CoreChange } from '../../contracts/core.js'
import { FAKE_MCP_URL, FakeEngine, fakeDeps, tempDir, waitFor } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'
import { approvalContext } from './fixtures/approval-context.js'

const defaults: ConversationConfig = { engine: 'codex', model: 'A', effort: 'high', approvalMode: 'ask' }

it('recovers two chunks after a crash during the third write and retries without duplicating the user message', async () => {
  const dir = tempDir()
  const child = fileURLToPath(new URL('./fixtures/crash-writer.ts', import.meta.url))
  try {
    const result = spawnSync(process.execPath, ['--experimental-transform-types', child, dir], {
      encoding: 'utf8', timeout: 4000
    })
    expect(result.signal, result.stderr).toBe('SIGKILL')
    const deps = fakeDeps(dir)
    const engine = deps.engines.codex as FakeEngine
    const core = createCore(deps)
    try {
      const { id } = core.openAssistantConversation(defaults)
      const recovered = core.getConversationView(id)
      expect(recovered.runs).toMatchObject([{ status: 'interrupted' }])
      expect(recovered.messages.map(m => m.text)).toEqual(['Please continue', 'AB'])
      expect(engine.runs).toHaveLength(0)
      core.retryRun(recovered.runs[0]!.id)
      expect(engine.last.input).toMatchObject({ sessionId: 'saved-session', prompt: 'Please continue' })
      engine.last.text('New reply')
      engine.last.finish()
      await core.idle()
      expect(core.getConversationView(id).messages.map(m => m.text)).toEqual(['Please continue', 'AB', 'New reply'])
    } finally {
      core.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('main conversation runs', () => {
  let dir: string
  let core: CoreApi
  let engine: FakeEngine
  let id: string
  const view = () => ConversationView.parse(core.getConversationView(id))

  beforeEach(() => {
    dir = tempDir()
    engine = new FakeEngine('codex')
    core = createCore(fakeDeps(dir, {
      engines: { codex: engine, claude_code: new FakeEngine('claude_code') },
      engineContext: approvalContext
    }))
    id = core.openAssistantConversation(defaults).id
  })

  afterEach(() => {
    core.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('rolls back the turn without starting the engine or notifying listeners if reply insertion fails', () => {
    const db = new Database(join(dir, CORE_DB_FILENAME))
    try {
      db.exec(`
        CREATE TRIGGER fail_reply AFTER INSERT ON message WHEN NEW.author = 'agent'
        BEGIN SELECT RAISE(ABORT, 'reply failed'); END;
      `)
      const changes: string[] = []
      core.onChange(change => changes.push(change.entity))
      expect(() => core.sendMessage(id, 'First message')).toThrow(/reply failed/)
      expect(view()).toMatchObject({ messages: [], runs: [] })
      expect(changes).toEqual([])
      expect(engine.runs).toHaveLength(0)
      db.exec('DROP TRIGGER fail_reply')
      expect(core.sendMessage(id, 'Second message')).toMatchObject({ delivery: 'sent' })
      expect(engine.last.input.prompt).toBe('Second message')
    } finally {
      db.close()
    }
  })

  it('keeps the committed reply and only notifies listeners of saved chunks when an append fails', async () => {
    core.sendMessage(id, 'Start')
    const changes: CoreChange[] = []
    core.onChange(change => { if (change.entity === 'message') changes.push(change) })
    const db = new Database(join(dir, CORE_DB_FILENAME))
    try {
      db.exec(`
        CREATE TRIGGER fail_append AFTER UPDATE OF text ON message WHEN OLD.text <> ''
        BEGIN SELECT RAISE(ABORT, 'append failed'); END;
      `)
      engine.last.text('Saved📎')
      engine.last.text('Unsaved')
      engine.last.finish()
      await core.idle()
      const reply = view().messages.at(-1)!
      expect(reply.text).toBe('Saved📎')
      expect(view().runs.at(-1)?.status).toBe('failed')
      expect(changes).toEqual([{ entity: 'message', id: reply.id, conversationId: id, append: { at: 0, text: 'Saved📎' } }])
    } finally {
      db.close()
    }
  })

  it('runs one turn at a time and waits for the combined follow-up to finish before going idle', async () => {
    const a = core.sendMessage(id, 'A')
    const b = core.sendMessage(id, 'B')
    const c = core.sendMessage(id, 'C')
    expect(b).toMatchObject({ delivery: 'queued' })
    expect(c).toMatchObject({ delivery: 'queued' })
    expect(view().runs).toMatchObject([{ status: 'running', userMessageIds: [a.id] }])
    expect(engine.runs).toHaveLength(1)
    expect(engine.last.input).toEqual({
      runId: view().runs[0]!.id, conversationId: id, followUp: false, sessionId: null, prompt: 'A',
      model: 'A', effort: 'high', approvalMode: 'ask',
      cordRules: expect.stringContaining('propose_plan'), rulesUpdated: false,
      cordInstructions: expect.stringContaining('no Workspaces'),
      customInstructions: '', memory: '', workspaceRecord: '', handoff: null, folders: [],
      allowedTools: ['web_search'], mcp: { url: FAKE_MCP_URL, token: expect.stringMatching(/\S/) }
    })
    let idle = false
    const waiting = core.idle().then(() => { idle = true })
    const previous = core.getSettings().workDefaults.codex
    core.updateConversationConfig(id, { model: 'B', effort: null, approvalMode: 'read_only' })
    expect(core.getSettings().workDefaults.codex).toEqual({ ...previous, approvalMode: 'read_only' })
    expect(engine.last.modes).toEqual(['read_only'])
    engine.last.finish()
    await waitFor(() => engine.runs.length === 2)
    expect(idle).toBe(false)
    expect(engine.last.input).toMatchObject({ prompt: 'B\n\nC', model: 'B', effort: null, approvalMode: 'read_only' })
    expect(view().runs).toMatchObject([{ status: 'completed' }, { status: 'running', userMessageIds: [b.id, c.id] }])
    engine.last.finish()
    await waiting
    expect(view().runs.map(r => r.status)).toEqual(['completed', 'completed'])
  })

  it('uses a changed default folder for the queued turn and keeps the current turn in its original folder', async () => {
    const original = join(dir, 'Original')
    const updated = join(dir, 'New folder')
    core.completeOnboarding(original)
    core.sendMessage(id, 'First turn')
    core.sendMessage(id, 'Second turn')
    core.completeOnboarding(updated)
    engine.last.finish()
    await waitFor(() => engine.runs.length === 2)
    expect(engine.runs.map(run => run.input.folders)).toEqual([[original], [updated]])
    engine.last.finish()
    await core.idle()
  })

  it('uses the full edited notes after switching engines with a queued message and after restarting', async () => {
    const claude = new FakeEngine('claude_code')
    const deps = fakeDeps(dir, { engines: { codex: engine, claude_code: claude } })
    core.close()
    core = createCore(deps)
    core.setCustomInstructions('Introduction')
    core.setMemory('Old notes')
    core.sendMessage(id, 'A')
    core.sendMessage(id, 'B')
    core.updateConversationConfig(id, { engine: 'claude_code', model: 'B' })
    const text = '# Me\n' + 'Keep '.repeat(5000)
    core.setCustomInstructions(' New style\n')
    expect(core.setMemory(text)).toEqual({ text, updatedAt: deps.now() })
    expect(engine.last.input).toMatchObject({ customInstructions: 'Introduction', memory: 'Old notes' })
    engine.last.finish()
    await waitFor(() => claude.runs.length === 1)
    expect(claude.last.input).toMatchObject({ customInstructions: ' New style\n', memory: text })
    claude.last.finish()
    await core.idle()
    core.close()
    core = createCore(deps)
    expect(core.getMemory()).toEqual({ text, updatedAt: deps.now() })
    expect(core.getCustomInstructions()).toBe(' New style\n')
  })

  it('refreshes tokens and memory on every retry and revokes tokens on failure, stream loss or shutdown', async () => {
    const ping = (token: string) => core.handleMcp(token, { jsonrpc: '2.0', id: 0, method: 'ping' })
    core.sendMessage(id, 'A')
    const initial = engine.last.input.mcp!.token
    core.setMemory('Automatic retry')
    engine.last.fail('network')
    await waitFor(() => engine.runs.length === 2)
    const retry = engine.last.input.mcp!.token
    expect(retry).not.toBe(initial)
    expect((await ping(initial)).status).toBe(401)
    expect((await ping(retry)).status).toBe(200)
    expect(engine.last.input.memory).toBe('Automatic retry')
    engine.last.end()
    await core.idle()
    expect((await ping(retry)).status).toBe(401)
    core.setMemory('')
    core.retryRun(engine.last.input.runId)
    expect(engine.last.input.memory).toBe('')
    const manual = engine.last.input.mcp!.token
    expect(manual).not.toBe(retry)
    core.close()
    expect((await ping(manual)).status).toBe(401)
    core = createCore(fakeDeps(dir))
    expect((await ping(manual)).status).toBe(401)
    expect(view().runs.at(-1)?.status).toBe('interrupted')
  })

  it('holds queued messages during an automatic retry for a provider error and sends them on manual retry', async () => {
    const a = core.sendMessage(id, 'Original message')
    const b = core.sendMessage(id, 'More details')
    engine.last.emit({ type: 'session', sessionId: 'S' })
    engine.last.text('Partial reply')
    core.updateConversationConfig(id, { model: 'B', effort: null, approvalMode: 'auto_review' })
    engine.last.fail('provider_error')
    await waitFor(() => engine.runs.length === 2)
    expect(engine.last.input).toMatchObject({ prompt: 'Original message', sessionId: 'S', model: 'A', effort: 'high', approvalMode: 'auto_review' })
    expect(view().runs.map(run => run.approvalMode)).toEqual(['ask', 'auto_review'])
    engine.last.fail('network')
    await core.idle()
    expect(view().messages.find(m => m.id === b.id)).toMatchObject({ delivery: 'queued' })
    const failed = view().runs[1]!
    const retry = core.retryRun(failed.id)
    expect(retry).toMatchObject({ status: 'running', attempt: 3, userMessageIds: [a.id, b.id] })
    expect(engine.last.input).toMatchObject({ prompt: 'Original message\n\nMore details', sessionId: 'S', model: 'B', effort: null, approvalMode: 'auto_review' })
    expect(() => core.retryRun(failed.id)).toThrow()
    expect(engine.runs).toHaveLength(3)
    expect(view().messages.map(m => m.text)).toEqual(['Original message', 'Partial reply', 'More details', '', ''])
    engine.last.finish()
    await core.idle()
  })

  it('applies approval changes to future steps and preserves the pending request and initial run mode', async () => {
    core.sendMessage(id, 'Organize files')
    const run = engine.last
    const runId = run.input.runId
    core.setWorkDefault('codex', { approvalMode: 'auto_review' })
    const request = { requestId: 'r', kind: 'command' as const, summary: 'List directory contents', command: 'ls', paths: [], approvalMode: 'auto_review' }
    run.emit({ type: 'approval_request', request })
    await waitFor(() => view().pendingApprovals.length === 1)
    core.updateConversationConfig(id, { approvalMode: 'read_only' })
    expect(run.modes).toEqual(['auto_review', 'read_only'])
    expect(run.approvals).toEqual([])
    expect(view().pendingApprovals).toEqual([{ runId, request }])
    expect(view().runs[0]!.approvalMode).toBe('ask')
    await core.respondApproval(runId, 'r', 'deny')
    expect(run.approvals).toEqual([{ requestId: 'r', decision: 'deny' }])
    expect(view().pendingApprovals).toEqual([])
    run.finish()
    await core.idle()
  })

  it('retries with the original model and its engine’s current approval mode after switching engines', async () => {
    core.sendMessage(id, 'Continue')
    const first = engine.last
    first.fail('crashed')
    await core.idle()
    core.updateConversationConfig(id, { engine: 'claude_code', model: 'B', approvalMode: 'auto_review' })
    core.setWorkDefault('codex', { approvalMode: 'read_only' })
    const retry = core.retryRun(first.input.runId)
    expect(retry).toMatchObject({ engine: 'codex', model: 'A', approvalMode: 'read_only' })
    expect(engine.last.input).toMatchObject({ runId: retry.id, model: 'A', approvalMode: 'read_only' })
    expect(view().conversation.config).toMatchObject({ engine: 'claude_code', model: 'B', approvalMode: 'manual' })
    engine.last.finish()
    await core.idle()
  })

  it('queues messages while stopping, waits for a single exit and ignores late completion and session events', async () => {
    core.sendMessage(id, 'Start')
    const run = engine.last
    run.emit({ type: 'session', sessionId: 'original' })
    run.text('Saved')
    await waitFor(() => view().messages[1]?.text === 'Saved')
    const stopping = core.stopRun(id)
    const again = core.stopRun(id)
    expect(core.sendMessage(id, 'Queued message')).toMatchObject({ delivery: 'queued' })
    run.emit({ type: 'session', sessionId: 'late' })
    run.finish()
    await new Promise(resolve => setImmediate(resolve))
    expect(view().runs).toMatchObject([{ status: 'stopping', endedAt: null }])
    run.exit()
    await Promise.all([stopping, again, core.idle()])
    expect(view().runs).toMatchObject([{ status: 'stopped' }])
    core.sendMessage(id, 'Continue')
    expect(engine.last.input).toMatchObject({ prompt: 'Queued message\n\nContinue', sessionId: 'original' })
  })

  it('clears stale approvals on restart and holds queued messages until manual retry', async () => {
    const a = core.sendMessage(id, 'Start')
    const b = core.sendMessage(id, 'Queued message')
    engine.last.emit({
      type: 'approval_request',
      request: { requestId: 'r1', kind: 'other', summary: 'Approval request', command: null, paths: [] }
    })
    await waitFor(() => view().pendingApprovals.length === 1)
    core.close()
    core = createCore(fakeDeps(dir, { engines: { codex: engine, claude_code: new FakeEngine('claude_code') } }))
    expect(view().pendingApprovals).toEqual([])
    expect(view().messages.at(-1)).toMatchObject({ id: b.id, delivery: 'queued' })
    const interrupted = view().runs[0]!
    await expect(core.respondApproval(interrupted.id, 'r1', 'approve')).rejects.toThrow()
    expect(core.retryRun(interrupted.id).userMessageIds).toEqual([a.id, b.id])
    expect(engine.last.input.prompt).toBe('Start\n\nQueued message')
  })

  it('keeps partial replies and marks a crash without draining the queue when the event stream closes early', async () => {
    core.sendMessage(id, 'Start')
    engine.last.text('Partial text')
    core.sendMessage(id, 'Waiting')
    engine.last.end()
    await core.idle()
    expect(view().runs).toMatchObject([{ status: 'failed', errorKind: 'crashed' }])
    expect(view().messages[1]?.text).toBe('Partial text')
    expect(view().messages[2]).toMatchObject({ delivery: 'queued' })
  })

  it('returns and stores a failed run if the adapter throws while starting a retry', async () => {
    core.sendMessage(id, 'Retry this')
    const failedRunId = engine.last.input.runId
    engine.last.fail('not_logged_in')
    await core.idle()
    core.updateConversationConfig(id, { approvalMode: 'read_only' })
    engine.start = () => { throw new Error('start failed') }
    const changes: CoreChange[] = []
    core.onChange(change => changes.push(change))
    const retry = core.retryRun(failedRunId)
    await core.idle()
    expect(changes.filter(c => c.entity === 'message' || c.entity === 'run')).toEqual([
      { entity: 'message', id: retry.replyMessageId, conversationId: id },
      { entity: 'run', id: retry.id, conversationId: id }
    ])
    expect(retry).toMatchObject({ attempt: 2, status: 'failed', errorKind: 'crashed', approvalMode: 'read_only' })
    expect(view().runs.map(run => run.approvalMode)).toEqual(['ask', 'read_only'])
    expect(view().runs.at(-1)).toEqual(retry)
    expect(view().messages.filter(m => m.author === 'user')).toHaveLength(1)
  })

  it('ignores output after a failed stop request and lets the user try stopping again', async () => {
    core.sendMessage(id, 'Start')
    const run = engine.last
    const stop = run.stop.bind(run)
    run.stop = () => { throw new Error('stop failed') }
    await expect(core.stopRun(id)).rejects.toThrow()
    run.text('After stopping')
    await new Promise(resolve => setImmediate(resolve))
    expect(view().messages[1]?.text).toBe('')
    expect(view().runs[0]?.status).toBe('stopping')
    run.stop = stop
    const stopping = core.stopRun(id)
    run.exit()
    await stopping
    expect(view().runs[0]?.status).toBe('stopped')
  })

  it('saves subsequent chunks and the final status if a listener throws while handling a chunk', async () => {
    core.sendMessage(id, 'Start')
    core.onChange(change => {
      if (change.entity === 'message') throw new Error('listener failed')
    })
    engine.last.text('A')
    engine.last.text('B')
    engine.last.finish()
    await core.idle()
    expect(view().messages[1]?.text).toBe('AB')
    expect(view().runs[0]?.status).toBe('completed')
  })
})
