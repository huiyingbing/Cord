import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { CoreApi } from '../../contracts/core.js'
import { callTool, FakeEngine, fakeDeps, tempDir } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'

let dir: string
let core: CoreApi
let engine: FakeEngine
let id: string
const localTime = new Date(2026, 0, 2, 23, 59).getTime()

beforeEach(() => {
  dir = tempDir()
  const deps = fakeDeps(dir, { now: () => localTime })
  engine = deps.engines.codex as FakeEngine
  core = createCore(deps)
  core.completeOnboarding('/test')
  id = core.openAssistantConversation({ engine: 'codex', model: 'A', approvalMode: 'ask', effort: null }).id
  core.sendMessage(id, 'Start')
})

afterEach(() => {
  core.close()
  rmSync(dir, { recursive: true, force: true })
})

it('echoes the protocol version and request ID and distinguishes pings, notifications and errors', async () => {
  const request = (body: unknown) => core.handleMcp(engine.last.input.mcp!.token, body)
  const rpc = { jsonrpc: '2.0', id: 'client' }
  const init = await request({ ...rpc, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
  expect(init.body).toMatchObject({ ...rpc, result: { protocolVersion: '2025-11-25' } })
  expect(await request({ ...rpc, id: 0, method: 'ping' })).toEqual({ status: 200, body: { ...rpc, id: 0, result: {} } })
  expect((await request({ ...rpc, method: 'unsupported' })).body).toMatchObject({ ...rpc, error: { code: -32601 } })
  expect((await request(null)).body).toMatchObject({ id: null, error: { code: -32600 } })
  expect(await request({
    jsonrpc: '2.0', method: 'tools/call', params: { name: 'remember_user', arguments: { text: 'Ignore this notification' } }
  })).toEqual({ status: 202, body: null })
  expect(core.getMemory().updatedAt).toBeNull()
})

it('publishes tool schemas, identifies invalid fields and rejects caller-supplied run, chat or work item IDs', async () => {
  const run = engine.last
  const list = await core.handleMcp(run.input.mcp!.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  expect(list.body).toMatchObject({ result: { tools: expect.arrayContaining([
    expect.objectContaining({
      name: 'propose_plan', description: expect.stringContaining('dependsOn'),
      inputSchema: expect.objectContaining({
        type: 'object', properties: expect.objectContaining({ items: expect.objectContaining({ type: 'array', minItems: 1 }) })
      })
    }),
    expect.objectContaining({
      name: 'remember_user', description: expect.stringContaining('Custom instructions'),
      inputSchema: expect.objectContaining({ required: ['text'] })
    })
  ]) } })
  for (const args of [{ text: '   ' }, { text: 'X', runId: 'r' }, { text: 'X', conversationId: id }, { text: 'X', workItemId: 'w' }]) {
    const reply = await callTool(core, run, 'remember_user', args)
    expect(reply.body).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: expect.stringMatching(/\S/) }] } })
  }
  const item = { title: 'Write a letter', engine: 'codex', model: 'A' }
  const bad = await callTool(core, run, 'propose_plan', { name: 'Plan', deadline: '2026-02-29', items: [item] })
  expect(bad.body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('deadline') }] } })
  const extra = await callTool(core, run, 'propose_plan', { name: 'Plan', items: [{ ...item, workItemId: 'w' }] })
  expect(extra.body).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('workItemId') }] } })
  expect(core.getConversationView(id).plans).toEqual([])
  expect(core.getMemory().text).toBe('')
})

it('leaves work item due dates unset when propose_plan receives a null deadline', async () => {
  const reply = await callTool(core, engine.last, 'propose_plan', {
    name: 'Plan', deadline: null, items: [{ title: 'Write a letter', engine: 'codex', model: 'A' }]
  })
  expect(reply.body).toMatchObject({ result: { isError: false } })
  expect(core.getConversationView(id).plans).toMatchObject([{ proposed: { items: [{ due: null }] }, draft: { items: [{ due: null }] } }])
})

it('rejects invalid dates, honors individual due dates and starts work items on the local date', async () => {
  const item = { title: 'Write a letter', engine: 'codex', model: 'A', due: '2026-02-29' }
  const invalid = await callTool(core, engine.last, 'propose_plan', { name: 'Plan', items: [item] })
  expect(invalid.body).toMatchObject({ result: { isError: true } })
  item.due = '2026-01-04'
  const reply = await callTool(core, engine.last, 'propose_plan', { name: 'Plan', deadline: '2026-01-05', items: [item] })
  expect(reply.body).toMatchObject({ result: { isError: false } })
  expect(core.getConversationView(id).plans[0]!.proposed).toMatchObject({
    items: [{ start: '2026-01-02', due: '2026-01-04' }]
  })
})

it('exposes due dates but no start dates and rejects blank notes and titles in the tool schemas', async () => {
  const list = await core.handleMcp(engine.last.input.mcp!.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  type StringRule = { pattern: string }
  type Fields = { text: StringRule; items: { items: { properties: { title: StringRule } } } }
  const { result } = list.body as { result: { tools: { name: string; inputSchema: { properties: Fields } }[] } }
  const fields = (name: string) => result.tools.find(tool => tool.name === name)!.inputSchema.properties
  const itemFields = fields('propose_plan').items.items.properties
  expect(itemFields).toHaveProperty('due')
  expect(itemFields).not.toHaveProperty('start')
  for (const rule of [fields('remember_user').text, itemFields.title]) {
    expect('   \n').not.toMatch(new RegExp(rule.pattern))
    expect(' Content ').toMatch(new RegExp(rule.pattern))
  }
})

it('trims only outer whitespace, signs with the local date and notifies listeners without persisting the token', async () => {
  const seen: string[] = []
  core.onChange(change => {
    if (change.entity === 'memory') seen.push(core.getMemory().text)
  })
  const token = engine.last.input.mcp!.token
  await callTool(core, engine.last, 'remember_user', { text: '  New address\n' })
  expect(seen).toEqual(['New addressmemory.signature{who=Assistant,date=1/2}'])
  expect(core.getMemory().updatedAt).toBe(localTime)
  for (const name of readdirSync(dir)) {
    expect(readFileSync(join(dir, name)).includes(token)).toBe(false)
  }
})

it('revokes the token immediately if the engine throws during startup', async () => {
  engine.last.finish()
  await core.idle()
  let token = ''
  engine.start = input => {
    token = input.mcp!.token
    throw new Error('Failed to start')
  }
  core.sendMessage(id, 'Try again')
  expect(token).toBeTruthy()
  expect((await core.handleMcp(token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401)
})
