import { spawnSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CORE_DB_FILENAME, type CoreApi, type CoreChange, type CoreDeps } from '../../contracts/core.js'
import { callTool, FakeEngine, fakeDeps, refTo, tempDir, toolFailed, waitFor } from '../../tests/acceptance/helpers.js'
import { initializeDatabase, migrations } from '../db/database.js'
import { createCore } from '../index.js'

let deps: CoreDeps
let core: CoreApi
let assistant: FakeEngine
let agent: FakeEngine

beforeEach(() => {
  deps = fakeDeps(tempDir())
  assistant = deps.engines.codex as FakeEngine
  agent = deps.engines.claude_code as FakeEngine
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    initializeDatabase(db, migrations.slice(0, 8))
    db.exec(`
      INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
        VALUES ('w', 'Admissions', '/test', '', '', '', 1);
      INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
        VALUES ('i', 'w', 'Verify data', '', 0, 'claude_code', 'B', 'medium', 2);
      INSERT INTO conversation VALUES ('item', 'work_item', '{"approvalMode":"ask"}', 3, 'i');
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

function main() {
  return core.openAssistantConversation({ engine: 'codex', model: 'A', effort: null, approvalMode: 'ask' }).id
}

function transfer(topic: string, details = 'The user wants help arranging a trip.') {
  return callTool(core, agent.last, 'hand_to_assistant', { topic, details })
}

it('maps each mention of identically named files to its path even when the handoff omits the message', async () => {
  main()
  const folder = realpathSync(deps.dataDir)
  core.updateWorkspace('w', { ...core.getWorkspaceConfig('w'), folder })
  const paths = ['A', 'B'].map(dir => {
    mkdirSync(join(folder, dir))
    const path = join(folder, dir, 'contract.pdf')
    writeFileSync(path, dir)
    return path
  })
  const [a, b] = paths as [string, string]
  const text = '📌' + 'Compare @contract.pdf with @contract.pdf, then review @contract.pdf.'.padEnd(49_999, '.')
  const first = refTo(text, b)
  const second = refTo(text, a, first.end)
  core.sendMessage('item', text, [first, second, refTo(text, b, second.end)])
  expect(toolFailed(await transfer('Review contracts', 'Compare both contracts.'))).toBe(false)
  const { userMessages } = JSON.parse(assistant.last.input.handoff!)
  expect(userMessages).toEqual([agent.last.input.prompt])
  const original: string = userMessages[0]
  function pathsInOrder(prompt: string) {
    return prompt.split('\n').filter(line => line.includes(folder))
  }
  const expectedLines = [b, a, b].map(path => expect.stringContaining(path))
  expect(pathsInOrder(original)).toEqual(expectedLines)
  expect(pathsInOrder(original).every(line => line.includes('@contract.pdf'))).toBe(true)
  assistant.last.finish()
  agent.last.text('Handed off')
  agent.last.finish()
  await core.idle()
  core.updateConversationConfig('item', { engine: 'codex', model: 'A' })
  core.sendMessage('item', 'Continue')
  const recent = assistant.last.input.handoff!
  expect(recent).toContain('50000 characters omitted')
  expect(pathsInOrder(recent)).toEqual(pathsInOrder(original))
})

it('requires a main conversation after migration but accepts a first-turn handoff without a user message', async () => {
  core.enterWorkItem('i')
  const before = core.getConversationView('item')
  const history = core.listActivity('w')
  expect((await transfer('flight bookings')).body).toMatchObject({
    result: { isError: true, content: [{ text: expect.stringMatching(/main conversation/i) }] }
  })
  const id = main()
  expect(toolFailed(await transfer('𠮷'.repeat(201)))).toBe(true) // Chinese on purpose: A supplementary Chinese character counts as one character at the topic limit.
  expect(core.getConversationView('item')).toEqual(before)
  expect(core.listActivity('w')).toEqual(history)
  const topic = '𠮷'.repeat(200) // Chinese on purpose: The same character fits exactly 200 times.
  const details = 'The user requested help booking flights.'
  expect(toolFailed(await transfer('  ' + topic + '\n', details))).toBe(false)
  expect(assistant.last.input.handoff).toContain(topic)
  expect(JSON.parse(assistant.last.input.handoff!)).toEqual({
    workspace: 'Admissions', workItem: 'Verify data', topic, details, userMessages: []
  })
  expect(core.getConversationView(id).runs).toMatchObject([{ userMessageIds: [] }])
  expect(core.schemaVersion()).toBe(21)
})

it('requires both handoff fields and counts trimmed details by Unicode code point', async () => {
  main()
  core.sendMessage('item', 'Please arrange a trip.')
  const list = await core.handleMcp(agent.last.input.mcp!.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const { tools } = (list.body as { result: { tools: { name: string; inputSchema: unknown }[] } }).result
  expect(tools.find(tool => tool.name === 'hand_to_assistant')?.inputSchema).toMatchObject({
    required: expect.arrayContaining(['topic', 'details']), additionalProperties: false
  })
  const details = '📌'.repeat(4000)
  const before = core.getConversationView('item')
  for (const args of [
    { topic: 'Trip' }, { details }, { topic: 'Trip', details: '\n ' },
    { topic: 'Trip', details: details + 'x' }, { topic: 'Trip', details, userMessages: ['Other input'] }
  ]) {
    expect(toolFailed(await callTool(core, agent.last, 'hand_to_assistant', args))).toBe(true)
  }
  expect(core.getConversationView('item')).toEqual(before)
  expect(core.listActivity('w')).toEqual([])
  expect(assistant.runs).toHaveLength(0)
  expect(toolFailed(await transfer('A', '  ' + details + '\n'))).toBe(false)
  expect(JSON.parse(assistant.last.input.handoff!).details).toBe(details)
})

it('passes only the inputs delivered on each automatic and manual retry, in order', async () => {
  const id = main()
  core.sendMessage('item', 'Verify the spreadsheet')
  core.sendMessage('item', 'Arrange a ferry')
  core.sendMessage('item', 'Two passengers')
  agent.last.finish()
  await waitFor(() => agent.runs.length === 2)
  core.sendMessage('item', 'Make that three')
  agent.last.fail('network')
  await waitFor(() => agent.runs.length === 3)
  expect(toolFailed(await transfer('Ferry', 'Two passengers'))).toBe(false)
  expect(JSON.parse(assistant.last.input.handoff!).userMessages).toEqual(['Arrange a ferry', 'Two passengers'])
  assistant.last.finish()
  agent.last.fail('crashed')
  await core.idle()
  core.retryRun(agent.last.input.runId)
  core.sendMessage('item', 'Still queued')
  expect(toolFailed(await transfer('Ferry', 'Changed from two passengers to three'))).toBe(false)
  expect(JSON.parse(assistant.last.input.handoff!).userMessages).toEqual([
    'Arrange a ferry', 'Two passengers', 'Make that three'
  ])
  let idle = false
  const done = core.idle().then(() => { idle = true })
  assistant.last.finish()
  await waitFor(() => core.getConversationView(id).runs.at(-1)?.status === 'completed')
  expect(idle).toBe(false)
  const retry = agent.last
  retry.finish()
  await waitFor(() => agent.last !== retry)
  expect(agent.last.input.prompt).toBe('Still queued')
  expect(idle).toBe(false)
  agent.last.finish()
  await done
  expect(assistant.runs).toHaveLength(2)
})

it('resumes the main session with sent messages only and waits for the Assistant to finish', async () => {
  const id = main()
  core.sendMessage(id, 'Main conversation')
  assistant.last.emit({ type: 'session', sessionId: 'original' })
  assistant.last.finish()
  await core.idle()
  const before = core.getConversationView(id).messages
  core.sendMessage('item', '  Find me a flight to Shanghai next week  ')
  const queued = core.sendMessage('item', 'Still queued')
  const changes: CoreChange[] = []
  core.onChange(change => changes.push(change))
  expect((await transfer('  Find flights  ')).body).toMatchObject({
    result: { isError: false, content: [{ text: expect.stringMatching(/one sentence/i) }] }
  })
  const take = assistant.last
  expect(take.input).toMatchObject({ sessionId: 'original', prompt: '', mcp: expect.anything() })
  const list = await core.handleMcp(take.input.mcp!.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  expect(list.body).toMatchObject({ result: { tools: expect.arrayContaining([
    expect.objectContaining({ name: 'propose_plan' })
  ]) } })
  for (const field of ['Admissions', 'Verify data', 'Find flights', '  Find me a flight to Shanghai next week  ']) {
    expect(take.input.handoff).toContain(field)
  }
  expect(take.input.handoff).not.toContain('Still queued')
  expect(take.input.cordRules).toBe(assistant.runs[0]!.input.cordRules)
  expect(take.input.cordRules).toContain('send_to_work_item')
  expect(take.input.cordInstructions).toMatch(/override.*send_to_work_item.*propose_plan/i)
  expect(take.input.cordInstructions).toContain('userMessages')
  expect(take.input.cordInstructions).toContain('details')
  expect(take.input.cordInstructions).toContain('你在「工作项」里提到') // Chinese on purpose: Checks the literal handoff example in the Assistant prompt.
  expect(core.withdrawMessage(queued.id)).toBe(true)
  const note = core.getConversationView('item').messages.at(-1)!
  const activity = core.listActivity('w')[0]!
  expect(note).toMatchObject({ kind: 'event', text: 'session.handedToAssistant{topic=Find flights}' })
  expect(activity).toMatchObject({ actor: 'claude_code', workItemId: 'i', text: 'activity.handedToAssistant{topic=Find flights}' })
  expect(changes).toContainEqual({ entity: 'message', id: note.id, conversationId: 'item' })
  expect(changes).toContainEqual({ entity: 'activity', id: activity.id })
  agent.last.text('I handed this over to the Assistant.')
  agent.last.finish()
  let idle = false
  const done = core.idle().then(() => { idle = true })
  await waitFor(() => core.getConversationView('item').runs[0]!.status === 'completed')
  expect(idle).toBe(false)
  take.text('You mentioned a trip to Shanghai next week in “Verify data”. When do you leave?')
  take.finish()
  await done
  expect(core.getConversationView(id).messages.slice(before.length)).toMatchObject([
    { author: 'agent', text: 'You mentioned a trip to Shanghai next week in “Verify data”. When do you leave?' }
  ])
})

it('keeps the previous update and skips the summary if a second handoff fails in the same turn', async () => {
  main()
  const previous = core.writeProgress('i', 'Data needs review')
  assistant.summaryReply = 'Data verified'
  core.sendMessage('item', 'Find me a flight and a hotel')
  expect(toolFailed(await transfer('flight bookings'))).toBe(false)
  expect(toolFailed(await transfer('  '))).toBe(true)
  agent.last.finish()
  assistant.last.finish()
  await core.idle()
  expect(core.listProgress('i')).toEqual([previous])
  expect(assistant.summaries).toHaveLength(0)
})

it('handles user messages first, then takes handoffs in order with their original sources and wording', async () => {
  const id = main()
  core.sendMessage(id, 'Handle this first')
  core.sendMessage('item', 'Check flight prices')
  expect(toolFailed(await transfer('flight bookings'))).toBe(false)
  core.sendMessage(id, 'One more thing')
  core.updateWorkItem('i', { title: 'Renamed item' })
  core.sendMessage('item', 'I also need a hotel')
  agent.last.finish()
  await waitFor(() => agent.runs.length === 2)
  expect(toolFailed(await transfer('accommodation'))).toBe(false)
  agent.last.finish()
  expect(assistant.runs).toHaveLength(1)
  assistant.last.finish()
  await waitFor(() => assistant.runs.length === 2)
  expect(assistant.last.input).toMatchObject({ prompt: 'One more thing', handoff: null })
  core.updateConversationConfig(id, { model: 'new-model' })
  assistant.last.finish()
  await waitFor(() => assistant.runs.length === 3)
  expect(assistant.last.input.model).toBe('new-model')
  for (const field of ['Verify data', 'flight bookings', 'Check flight prices']) expect(assistant.last.input.handoff).toContain(field)
  assistant.last.finish()
  await waitFor(() => assistant.runs.length === 4)
  for (const field of ['Renamed item', 'accommodation', 'I also need a hotel']) expect(assistant.last.input.handoff).toContain(field)
  assistant.last.finish()
  await core.idle()
  expect(core.getConversationView(id).runs.slice(2)).toMatchObject([{ userMessageIds: [] }, { userMessageIds: [] }])
})

it('waits for message withdrawal before a handoff on restart and leaves interrupted handoffs for manual retry', async () => {
  const id = main()
  core.sendMessage(id, 'Main conversation')
  const queued = core.sendMessage(id, 'Queued message')
  core.sendMessage('item', 'Original text')
  expect(toolFailed(await transfer('flight bookings'))).toBe(false)
  core.close()
  core = createCore(deps)
  await core.idle()
  expect(assistant.runs).toHaveLength(1)
  expect(core.withdrawMessage(queued.id)).toBe(true)
  await waitFor(() => assistant.runs.length === 2)
  const { handoff, runId } = assistant.last.input
  expect(handoff).toContain('Original text')
  core.close()
  core = createCore(deps)
  await core.idle()
  expect(assistant.runs).toHaveLength(2)
  expect(core.getConversationView(id).runs.at(-1)).toMatchObject({ id: runId, status: 'interrupted' })
  core.retryRun(runId)
  expect(assistant.last.input).toMatchObject({ handoff, prompt: '' })
  assistant.last.finish()
  await core.idle()
  core.sendMessage(id, 'Continue')
  expect(assistant.last.input.handoff).toBeNull()
  expect(assistant.last.input.cordInstructions).not.toContain('你在「工作项」里提到') // Chinese on purpose: Checks the literal handoff example in the Assistant prompt.
})

it('rolls back the note and pending handoff if writing history fails and sends nothing on restart', async () => {
  main()
  core.sendMessage('item', 'Check flight prices')
  const translate = deps.t
  deps.t = (key, params) => {
    if (key === 'activity.handedToAssistant') throw new Error('missing translation')
    return translate(key, params)
  }
  expect(toolFailed(await transfer('flight bookings'))).toBe(true)
  expect(core.getConversationView('item').messages.some(m => m.author === 'note')).toBe(false)
  expect(core.listActivity('w')).toEqual([])
  core.close()
  core = createCore(deps)
  await core.idle()
  expect(assistant.runs).toHaveLength(0)
  deps.t = translate
  core.sendMessage('item', 'Try again')
  expect(toolFailed(await transfer('flight bookings'))).toBe(false)
  expect(assistant.runs).toHaveLength(1)
})

it('retries queued messages after restart and lets a pending handoff run if startup throws', async () => {
  const id = main()
  core.sendMessage(id, 'Main conversation')
  const original = assistant.last.input.runId
  const queued = core.sendMessage(id, 'Additional details')
  core.sendMessage('item', 'Check fares')
  expect(toolFailed(await transfer('Flights'))).toBe(false)
  core.close()
  core = createCore(deps)
  const start = assistant.start.bind(assistant)
  assistant.start = input => {
    if (!input.handoff) throw new Error('Failed to start')
    return start(input)
  }
  const retry = core.retryRun(original)
  expect(retry.status).toBe('failed')
  expect(retry.userMessageIds).toContain(queued.id)
  expect(assistant.last.input.handoff).toContain('Flights')
  assistant.last.finish()
  await core.idle()
})

it('recovers a handoff after a crash during run creation and never replays it once complete', async () => {
  const id = main()
  core.sendMessage(id, 'Keep the main conversation busy')
  core.sendMessage('item', 'Find me a flight to Shanghai')
  expect(toolFailed(await transfer('Find flights'))).toBe(false)
  core.close()
  const child = fileURLToPath(new URL('./fixtures/crash-writer.ts', import.meta.url))
  const result = spawnSync(process.execPath, ['--experimental-transform-types', child, deps.dataDir, 'handoff'], {
    encoding: 'utf8', timeout: 4000
  })
  expect(result.signal, result.stderr).toBe('SIGKILL')
  core = createCore(deps)
  expect(assistant.last.input.handoff).toContain('Find me a flight to Shanghai')
  assistant.last.finish()
  await core.idle()
  core.close()
  core = createCore(deps)
  expect(assistant.runs).toHaveLength(2)
  expect(core.getConversationView(id).runs).toMatchObject([
    { status: 'interrupted' }, { status: 'completed', userMessageIds: [] }
  ])
  expect(core.listActivity('w')).toHaveLength(1)
})

it('acknowledges a queued handoff despite a temporary write failure and dispatches it once on recovery', async () => {
  const id = main()
  core.sendMessage('item', 'Check fares')
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.exec(`CREATE TRIGGER fail_dispatch BEFORE INSERT ON run WHEN NEW.handoff IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'dispatch unavailable'); END`)
    expect(toolFailed(await transfer('Find flights'))).toBe(false)
    expect(core.getConversationView(id).runs).toEqual([])
    db.exec('DROP TRIGGER fail_dispatch')
  } finally {
    db.close()
  }
  agent.last.finish()
  await waitFor(() => assistant.runs.length === 1)
  expect(assistant.last.input.handoff).toContain('Find flights')
  assistant.last.finish()
  await core.idle()
  expect(core.listActivity('w')).toHaveLength(1)
  expect(assistant.runs).toHaveLength(1)
})

it('reports repeated sign-outs for the same work item and engine only once across restarts', async () => {
  const id = main()
  core.enterWorkItem('i')
  agent.last.fail('not_logged_in')
  await core.idle()
  core.close()
  core = createCore(deps)
  core.retryRun(agent.last.input.runId)
  agent.last.fail('not_logged_in')
  await core.idle()
  expect(core.getConversationView(id).messages.map(m => m.text)).toEqual([
    'assistant.signedOut{engine=engine.claude_code,title=Verify data}'
  ])
})

it.each([false, true])('keeps history and handoff instructions on retry after switching engines and restarting (handoff = %s)', async topic => {
  const id = main()
  core.sendMessage(id, 'Original plan')
  assistant.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'claude_code', model: 'B' })
  if (topic) {
    core.enterWorkItem('i')
    const work = agent.last
    expect(toolFailed(await transfer('flight bookings'))).toBe(false)
    work.finish()
  } else {
    core.sendMessage(id, 'Continue')
  }
  const { handoff, runId, cordInstructions } = agent.last.input
  agent.last.fail('not_installed')
  await core.idle()
  core.close()
  core = createCore(deps)
  core.retryRun(runId)
  expect(handoff).toContain('Original plan')
  expect(cordInstructions).toContain('recentConversation')
  expect(cordInstructions).toMatch(/continue.*unanswered/i)
  expect(cordInstructions.includes('里提到：')).toBe(topic) // Chinese on purpose: Checks the literal handoff example in the Assistant prompt.
  expect(agent.last.input).toMatchObject({ handoff, cordInstructions })
})

it.each(['network', 'provider_error'] as const)('retries a “%s” failure after switching engines with the same handoff and no queued messages', async kind => {
  const id = main()
  core.sendMessage(id, 'Original question')
  assistant.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'claude_code', model: 'B' })
  core.sendMessage(id, 'Continue')
  const { handoff, cordInstructions } = agent.last.input
  core.sendMessage(id, 'Queued message')
  agent.last.fail(kind)
  await waitFor(() => agent.runs.length === 2, 'the automatic retry to start')
  expect(handoff).toContain('Original question')
  expect(agent.last.input).toMatchObject({ handoff, cordInstructions, prompt: 'Continue' })
})

it('retries two pending topics after restart with their original messages intact', async () => {
  const id = main()
  for (const topic of ['flight bookings', 'accommodation']) {
    core.sendMessage('item', 'Please arrange ' + topic)
    expect(toolFailed(await transfer(topic))).toBe(false)
    agent.last.finish()
    assistant.last.fail('not_logged_in')
    await core.idle()
  }
  core.sendMessage(id, 'Continue')
  const { runId, handoff, cordInstructions } = assistant.last.input
  for (const text of ['Please arrange flight bookings', 'Please arrange accommodation']) expect(handoff).toContain(text)
  expect(cordInstructions).toContain('里提到：') // Chinese on purpose: Checks the literal handoff example in the Assistant prompt.
  assistant.last.fail('session_in_use')
  await core.idle()
  core.close()
  core = createCore(deps)
  core.retryRun(runId)
  expect(assistant.last.input).toMatchObject({ handoff, cordInstructions })
  assistant.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'claude_code' })
  core.sendMessage(id, 'Next task')
  expect(agent.last.input.cordInstructions).not.toContain('里提到：') // Chinese on purpose: Checks the literal handoff example in the Assistant prompt.
  expect(JSON.parse(agent.last.input.handoff!)).toEqual({
    recentConversation: [{ author: 'user', text: 'Continue' }]
  })
})

it('keeps a legacy handoff and each new topic distinct across failed takeovers and retry', async () => {
  const id = main()
  const legacy = { workspace: 'Outreach', workItem: 'Mail', topic: 'Printing', userMessage: 'Order flyers' }
  core.close()
  const db = new Database(join(deps.dataDir, CORE_DB_FILENAME))
  try {
    db.prepare('INSERT INTO pending_handoff (conversationId, handoff) VALUES (?, ?)').run(id, JSON.stringify(legacy))
  } finally {
    db.close()
  }
  core = createCore(deps)
  expect(JSON.parse(assistant.last.input.handoff!)).toEqual(legacy)
  assistant.last.fail('not_logged_in')
  await core.idle()
  const source = { workspace: 'Admissions', workItem: 'Verify data' }
  const additions = [
    { ...source, topic: 'Flight', details: 'Depart on Monday', userMessages: ['Book a flight'] },
    { ...source, topic: 'Hotel', details: 'Stay two nights', userMessages: ['Reserve a room'] }
  ] as const
  for (const { topic, details, userMessages } of additions) {
    core.sendMessage('item', userMessages[0])
    expect(toolFailed(await transfer(topic, details))).toBe(false)
    agent.last.finish()
    assistant.last.fail('not_logged_in')
    await core.idle()
  }
  core.sendMessage(id, 'Please continue')
  const { runId, handoff } = assistant.last.input
  expect(JSON.parse(handoff!).topics).toEqual([legacy, ...additions])
  assistant.last.fail('session_in_use')
  await core.idle()
  core.close()
  core = createCore(deps)
  core.retryRun(runId)
  expect(assistant.last.input.handoff).toBe(handoff)
  assistant.last.finish()
  await core.idle()
  core.sendMessage(id, 'Next question')
  expect(assistant.last.input.handoff).toBeNull()
})

it('keeps the first message if only the second turn creates a session and then fails to sign in', async () => {
  const id = main()
  core.sendMessage(id, 'First message')
  assistant.last.fail('quota_exhausted')
  await core.idle()
  core.sendMessage(id, 'Second message')
  assistant.last.emit({ type: 'session', sessionId: 'cx' })
  assistant.last.fail('not_logged_in')
  await core.idle()
  core.sendMessage(id, 'Third message')
  for (const text of ['First message', 'Second message']) expect(assistant.last.input.handoff).toContain(text)
})

it('passes a successfully retried long message to the next engine only once across switches', async () => {
  const id = main()
  core.sendMessage(id, 'Successfully retried message')
  assistant.last.fail('context_too_long')
  await core.idle()
  core.retryRun(assistant.last.input.runId)
  assistant.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'claude_code' })
  core.sendMessage(id, 'Second turn')
  expect(agent.last.input.handoff).toContain('Successfully retried message')
  agent.last.emit({ type: 'session', sessionId: 'claude-session' })
  agent.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'codex' })
  core.sendMessage(id, 'Third turn')
  assistant.last.finish()
  await core.idle()
  core.updateConversationConfig(id, { engine: 'claude_code' })
  core.sendMessage(id, 'Fourth turn')
  expect(agent.last.input.sessionId).toBe('claude-session')
  expect(agent.last.input.handoff).toContain('Third turn')
  expect(agent.last.input.handoff).not.toContain('Successfully retried message')
})

it('includes the interrupted message on the next turn after a crash before session resumption', async () => {
  const id = main()
  core.sendMessage(id, 'Already delivered')
  assistant.last.emit({ type: 'session', sessionId: 'original' })
  assistant.last.finish()
  await core.idle()
  core.close()
  const child = fileURLToPath(new URL('./fixtures/crash-writer.ts', import.meta.url))
  const result = spawnSync(process.execPath, ['--experimental-transform-types', child, deps.dataDir, 'before-session'], {
    encoding: 'utf8', timeout: 4000
  })
  expect(result.signal, result.stderr).toBe('SIGKILL')
  core = createCore(deps)
  expect(core.getConversationView(id).runs.map(run => run.status)).toEqual(['completed', 'interrupted'])
  core.sendMessage(id, 'Continue')
  expect(assistant.last.input).toMatchObject({ sessionId: 'original', prompt: 'Continue' })
  expect(assistant.last.input.handoff).toContain('Check the registration count')
  expect(assistant.last.input.handoff).not.toContain('Already delivered')
  assistant.last.finish()
  await core.idle()
})

it('keeps the work item session, handoff and recent conversation after a stop before resumption', async () => {
  core.sendMessage('item', 'Find the registration form')
  agent.last.emit({ type: 'session', sessionId: 'item-session' })
  agent.last.text('I found the registration form')
  agent.last.finish()
  await core.idle()
  core.sendMessage('item', 'Check the registration count')
  const stopping = core.stopRun('item')
  agent.last.exit()
  await stopping
  await core.idle()
  core.sendMessage('item', 'Continue')
  expect(agent.last.input).toMatchObject({ sessionId: 'item-session', prompt: 'Continue' })
  expect(agent.last.input.handoff).toContain('Verify data')
  expect(agent.last.input.handoff).toContain('I found the registration form')
  expect(agent.last.input.handoff).toContain('Check the registration count')
  agent.last.finish()
  await core.idle()
})

it('counts an omitted message toward the last 20 and keeps its author and position', async () => {
  const id = main()
  for (const text of ['Message 21', 'x'.repeat(49999), ...Array.from({ length: 19 }, (_, i) => String(i))]) {
    core.sendMessage(id, text)
    assistant.last.finish()
    await core.idle()
  }
  core.updateConversationConfig(id, { engine: 'claude_code' })
  core.sendMessage(id, 'Go on')
  const { recentConversation } = JSON.parse(agent.last.input.handoff!)
  expect(recentConversation).toHaveLength(20)
  expect(recentConversation[0]).toMatchObject({ author: 'user', text: expect.stringContaining('49999') })
  expect(agent.last.input.handoff).not.toContain('Message 21')
  agent.last.finish()
  await core.idle()
})

it('retries the same input in Claude and omits it from the new session if it exceeds the limit again', async () => {
  const id = main()
  core.updateConversationConfig(id, { engine: 'claude_code' })
  core.sendMessage(id, 'Valid history')
  agent.last.emit({ type: 'session', sessionId: 'old' })
  agent.last.finish()
  await core.idle()
  core.sendMessage(id, 'Oversized message')
  const original = agent.last.input
  agent.last.emit({ type: 'session', sessionId: 'old' })
  agent.last.fail('context_too_long')
  await core.idle()
  core.retryRun(original.runId)
  expect(agent.last.input).toMatchObject({ sessionId: 'old', prompt: 'Oversized message', handoff: original.handoff })
  agent.last.fail('context_too_long')
  await core.idle()
  core.sendMessage(id, 'Short message')
  expect(agent.last.input).toMatchObject({ sessionId: null, prompt: 'Short message' })
  expect(agent.last.input.handoff).toContain('Valid history')
  expect(agent.last.input.handoff).not.toContain('Oversized message')
  agent.last.finish()
  await core.idle()
})
