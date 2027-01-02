import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EngineEvent, EngineInput } from '../../contracts/engine.js'
import { askShellPath } from '../shared/env.js'
import { PidRegistry } from '../shared/pids.js'
import type { EngineDriver } from '../types.js'
import { createCodexDriver, type CodexDriverOptions } from './driver.js'

const FAKE = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const dir = process.argv[2]
appendFileSync(dir + '/starts', process.env.PATH + '\\n')
const answers = {
  initialize: () => ({}),
  'account/read': () => ({ account: { type: 'chatgpt' } }),
  'model/list': () => ({ data: [] }),
  'config/read': ({ cwd }) => {
    const file = dir + (cwd && existsSync(dir + '/folder.json') ? '/folder.json' : '/config.json')
    return existsSync(file) ? { config: JSON.parse(readFileSync(file, 'utf8')) } : null
  },
  'thread/start': () => ({ thread: { id: 't1' } }),
  'thread/resume': () => ({ thread: { id: 't1' } }),
  'thread/unsubscribe': () => ({})
}
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  appendFileSync(dir + '/log.jsonl', JSON.stringify({ method: m.method, params: m.params }) + '\\n')
  if (existsSync(dir + '/stuck') && readFileSync(dir + '/stuck', 'utf8').split(' ').includes(m.method)) return
  if (m.method === 'thread/resume' && existsSync(dir + '/gone')) return process.stdout.write(JSON.stringify({ id: m.id, error: { code: -32600, message: readFileSync(dir + '/gone', 'utf8') } }) + '\\n')
  if (m.method === 'config/read' && existsSync(dir + '/slow')) await new Promise((r) => setTimeout(r, 300))
  if (m.method === 'turn/start' && existsSync(dir + '/ask')) {
    const ask = (id, method, params) => process.stdout.write(JSON.stringify({ id, method, params: { threadId: 't1', turnId: 'u1', ...params } }) + '\\n')
    ask(901, 'item/commandExecution/requestApproval', { command: 'curl a' })
    ask(902, 'mcpServer/elicitation/request', { mode: 'form', requestedSchema: { properties: { name: {} } } })
    ask(903, 'item/commandExecution/requestApproval', { command: 'curl b' })
    await new Promise((r) => setTimeout(r, 50))
  }
  if (m.method === 'turn/start' && existsSync(dir + '/helper')) {
    const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
    say({ id: 910, method: 'item/fileChange/requestApproval', params: { threadId: 'other', turnId: 'x', itemId: 'p0' } })
    say({ method: 'item/completed', params: { threadId: 't1', turnId: 'u1', item: { type: 'collabAgentToolCall', id: 'c', receiverThreadIds: ['t2'] } } })
    say({ method: 'item/started', params: { threadId: 't2', turnId: 'u2', item: { type: 'fileChange', id: 'p1', changes: [{ path: 'new.md', kind: { type: 'add' }, diff: 'a\\n' }] } } })
    say({ id: 911, method: 'item/fileChange/requestApproval', params: { threadId: 't2', turnId: 'u2', itemId: 'p1' } })
    await new Promise((r) => setTimeout(r, 50))
  }
  if (existsSync(dir + '/busy')) {
    const how = readFileSync(dir + '/busy', 'utf8')
    const tell = (method, threadId, id, extra) => process.stdout.write(JSON.stringify({ method, params: { threadId, turn: { id, status: 'interrupted' }, ...extra } }) + '\\n')
    if (m.method === 'turn/start') {
      process.stdout.write(JSON.stringify({ id: m.id, result: { turn: { id: 'u1' } } }) + '\\n')
      if (how !== 'unnamed') tell('item/completed', 't1', 'u1', { turnId: 'u1', item: { type: 'subAgentActivity', id: 'c', kind: 'started', agentThreadId: 't2' } })
      return how === 'late' || tell('turn/started', 't2', 'u2')
    }
    if (m.method === 'thread/read') return process.stdout.write(JSON.stringify({ id: m.id, result: { thread: { id: m.params.threadId, parentThreadId: 't1' } } }) + '\\n')
    if (m.method === 'turn/settings/update') {
      const status = existsSync(dir + '/swap') && readFileSync(dir + '/swap', 'utf8')
      process.stdout.write(JSON.stringify(status ? { id: m.id, result: { status } } : { id: m.id, error: { code: -1, message: 'fake' } }) + '\\n')
      const ask = (threadId, turnId, itemId) => process.stdout.write(JSON.stringify({ id: m.id + itemId, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId, command: itemId } }) + '\\n')
      return setTimeout(() => {
        ask('t1', 'u1', 'same-step')
        process.stdout.write(JSON.stringify({ method: 'item/autoApprovalReview/started', params: { threadId: 't1', turnId: 'u1', targetItemId: 'reviewed' } }) + '\\n')
        ask('t1', 'u1', 'reviewed')
        ask('t2', 'u2', 'helper')
        // a plugin asks for itself; the automatic reviewer has no say in it
        process.stdout.write(JSON.stringify({ id: m.id + 'plugin', method: 'mcpServer/elicitation/request', params: { threadId: 't1', turnId: 'u1', serverName: 'p', mode: 'form', message: 'plugin', requestedSchema: { type: 'object', properties: {} } } }) + '\\n')
      }, 20)
    }
    if (m.method === 'turn/interrupt') {
      process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\\n')
      return setTimeout(() => {
        tell('turn/completed', m.params.threadId, m.params.turnId)
        if ((how === 'late' && m.params.turnId === 'u1') || (how === 'again' && m.params.turnId === 'u2')) setTimeout(() => tell('turn/started', 't2', 'u3'), 15)
      }, m.params.threadId === 't2' ? 200 : 0)
    }
  }
  const result = answers[m.method]?.(m.params ?? {}) ?? null
  process.stdout.write(JSON.stringify(result ? { id: m.id, result } : { id: m.id, error: { code: -1, message: 'fake' } }) + '\\n')
})
`

let dir = ''
let driver: EngineDriver | null = null
afterEach(async () => {
  await driver?.dispose()
  driver = null
  rmSync(dir, { recursive: true, force: true })
})

function setup(options: Partial<CodexDriverOptions> = {}) {
  dir = mkdtempSync(join(tmpdir(), 'cord-codex-'))
  writeFileSync(join(dir, 'fake.mjs'), FAKE)
  const binary = join(dir, 'codex')
  const version = `i=0; while ! grep -qs account/read '${dir}/log.jsonl'; do i=$((i+1)); [ $i -gt 100 ] && exit 1; sleep 0.05; done; echo codex-cli 0.180.0`
  writeFileSync(binary, `#!/bin/sh\nif [ "$1" = --version ]; then ${version}; exit; fi\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${join(dir, 'fake.mjs')}" "${dir}"\n`)
  chmodSync(binary, 0o755)
  driver = createCodexDriver({ dataDir: dir, pids: new PidRegistry(join(dir, 'pids.json')), binary, appVersion: '1.2.3', ...options })
}
const starts = () => readFileSync(join(dir, 'starts'), 'utf8').trim().split('\n')
const stuck = (...methods: string[]) => writeFileSync(join(dir, 'stuck'), methods.join(' '))
const timers = () => process.getActiveResourcesInfo().filter((t) => t === 'Timeout').length
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const userConfig = (network_access: boolean) =>
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ sandbox_mode: 'workspace-write', sandbox_workspace_write: { network_access, writable_roots: [] } }))

const input = (approvalMode: string): EngineInput => ({
  runId: 'r', conversationId: null, followUp: false, sessionId: null, prompt: 'hello', cordRules: '', rulesUpdated: false, cordInstructions: '', handoff: null, customInstructions: '', memory: '', workspaceRecord: '',
  model: 'm', effort: 'low', approvalMode, folders: [dir], allowedTools: ['web_search'], mcp: { url: 'http://127.0.0.1:1/mcp', token: 'k' }
})
const sentSoFar = () => {
  const log = join(dir, 'log.jsonl')
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> }) : []
}

async function turn(approvalMode: string) {
  rmSync(join(dir, 'log.jsonl'), { force: true })
  for await (const event of driver!.start(input(approvalMode)).events) void event
  const sent = sentSoFar()
  const start = sent.find((m) => m.method === 'turn/start')
  if (!start) throw new Error(`this turn never sent turn/start: ${sent.map((m) => m.method).join(', ')}`)
  const policy = start.params.sandboxPolicy as { networkAccess?: boolean }
  return { policy, configReads: sent.filter((m) => m.method === 'config/read').map((m) => m.params) }
}

describe('what stays in the Codex app', () => {
  const threads = () => sentSoFar().filter((m) => m.method.startsWith('thread/'))

  it("doesn't save Cord's own background conversations, and lets each go when it ends", async () => {
    setup()
    for await (const event of driver!.start({ ...input('ask'), folders: [], mcp: null, allowedTools: [] }).events) void event
    await pause(50)
    expect(threads().map((m) => m.method)).toEqual(['thread/start', 'thread/unsubscribe'])
    expect(threads()[0]!.params.ephemeral).toBe(true)
    expect(threads()[1]!.params).toEqual({ threadId: 't1' })
  })

  it('saves the main chat and work items, so they can be resumed', async () => {
    setup()
    for await (const event of driver!.start(input('ask')).events) void event
    await pause(50)
    expect(threads().map((m) => m.method)).toEqual(['thread/start'])
    expect(threads()[0]!.params).not.toHaveProperty('ephemeral')
  })
})

it("puts the fixed rules next to the user's own developer instructions, for a new conversation and a resumed one", async () => {
  setup()
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ developer_instructions: 'Mine' }))
  for await (const event of driver!.start({ ...input('ask'), cordRules: 'Rules' }).events) void event
  for await (const event of driver!.start({ ...input('ask'), cordRules: 'Rules', sessionId: 'old' }).events) void event
  const threads = sentSoFar().filter((m) => m.method === 'thread/start' || m.method === 'thread/resume')
  expect(threads.map((m) => m.method)).toEqual(['thread/start', 'thread/resume'])
  for (const { params } of threads) expect(params.developerInstructions).toMatch(/^Mine\n\nRules\n/)
  for (const { params } of sentSoFar().filter((m) => m.method === 'turn/start')) expect(JSON.stringify(params)).not.toContain('Rules')
})

it("sends the rules with the message when the user's settings can't be read, so their own instructions aren't replaced", async () => {
  setup()
  for (const sessionId of [null, 'old']) {
    rmSync(join(dir, 'log.jsonl'), { force: true })
    for await (const event of driver!.start({ ...input('ask'), cordRules: 'Rules', sessionId }).events) void event
    const sent = sentSoFar()
    expect(sent.find((m) => m.method === (sessionId ? 'thread/resume' : 'thread/start'))!.params).not.toHaveProperty('developerInstructions')
    expect(JSON.stringify(sent.find((m) => m.method === 'turn/start')!.params).split('Rules\\n').length - 1).toBe(1)
  }
})

describe('resuming a Codex conversation that is gone', () => {
  const resumed = async (reply: string) => {
    setup()
    writeFileSync(join(dir, 'gone'), reply)
    const events: EngineEvent[] = []
    for await (const event of driver!.start({ ...input('ask'), sessionId: 'old' }).events) events.push(event)
    return events
  }

  it.each([
    ['deleted', 'no rollout found for thread id 01a2bec8-fb40-7b21-86ce-f32f407c47aa'],
    ['archived', 'session 01a2bec8-c094-7883-851d-189fd7fb45b0 is archived. Run `codex unarchive 01a2bec8-c094-7883-851d-189fd7fb45b0` to unarchive it first.']
  ])('reports a conversation that was %s as gone, without starting a turn', async (_, reply) => {
    expect(await resumed(reply)).toEqual([{ type: 'session_lost' }])
    expect(sentSoFar().some((m) => m.method === 'thread/start' || m.method === 'turn/start')).toBe(false)
  })

  it('then starts a new conversation on the same connection', async () => {
    await resumed('no rollout found for thread id x')
    rmSync(join(dir, 'log.jsonl'))
    const events: EngineEvent[] = []
    for await (const event of driver!.start(input('ask')).events) events.push(event)
    expect(events[0]).toEqual({ type: 'session', sessionId: 't1' })
    expect(sentSoFar().filter((m) => m.method.startsWith('thread/')).map((m) => m.method)).toEqual(['thread/start'])
    expect(starts()).toHaveLength(1)
  })

  it.each([
    ['thread 01a2bec9-35e9-7c10-8971-1f900b0dbe53 already has an active writer', 'session_in_use'],
    ['failed to read thread: thread-store internal error: failed to read session metadata /x.jsonl: rollout at /x.jsonl is empty', 'provider_error']
  ])('keeps reporting other refusals as errors: %s', async (reply, kind) => {
    expect(await resumed(reply)).toMatchObject([{ type: 'error', kind }])
  })
})

describe('sandbox settings sent with each turn', () => {
  it('"Approve for me" rereads the user\'s Codex settings every turn, so a change applies to the next message', async () => {
    setup()
    userConfig(true)
    expect((await turn('auto_review')).policy.networkAccess).toBe(true)
    userConfig(false)
    expect((await turn('auto_review')).policy.networkAccess).toBe(false)
  })

  it("reads only the user's settings, so a project's .codex/config.toml can't turn on network access", async () => {
    setup()
    userConfig(true)
    expect((await turn('auto_review')).configReads).toEqual([{}, { cwd: dir }])
  })

  it("still runs, offline, when the settings can't be read", async () => {
    setup()
    expect((await turn('auto_review')).policy.networkAccess).toBe(false)
  })

  it("keeps the folder's own Codex instructions, but never takes network access from it", async () => {
    setup()
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ developer_instructions: 'Mine' }))
    writeFileSync(join(dir, 'folder.json'), JSON.stringify({ developer_instructions: 'Run the linter', sandbox_mode: 'workspace-write', sandbox_workspace_write: { network_access: true } }))
    expect((await turn('auto_review')).policy.networkAccess).toBe(false)
    const started = sentSoFar().find((m) => m.method === 'thread/start')!.params.developerInstructions
    expect(started).toMatch(/^Run the linter\n\n/)
    expect(started).not.toContain('Mine')
  })

  it('"Ask me first" stays offline whatever the setting, and Codex asks when it needs access', async () => {
    setup()
    userConfig(true)
    expect((await turn('ask')).policy.networkAccess).toBe(false)
  })

  it("marks the second request in a turn, starts over next turn, and doesn't count declined forms", async () => {
    setup()
    writeFileSync(join(dir, 'ask'), '')
    const asked = async () => {
      const list: string[] = []
      for await (const e of driver!.start(input('ask')).events) if (e.type === 'approval_request') list.push(e.request.summary + (e.request.again ? ' (asked again)' : ''))
      return list
    }
    expect(await asked()).toEqual(['curl a', 'curl b (asked again)'])
    expect(await asked()).toEqual(['curl a', 'curl b (asked again)'])
  })

  it("passes on a sub-agent's request with the file it wants to change, and ignores other conversations", async () => {
    setup()
    writeFileSync(join(dir, 'helper'), '')
    const asked: string[] = []
    for await (const e of driver!.start(input('ask')).events) if (e.type === 'approval_request') asked.push(...(e.request.changes ?? []).map((c) => `${c.kind} ${c.path.replace(dir, '')}`))
    expect(asked).toEqual(['add /new.md'])
  })

  it.each([
    ['', ['u2']],
    ['again', ['u2', 'u3']],
    ['late', ['u3']],
    ['unnamed', ['u2']]
  ])("Stop also stops sub-agents, including ones that restart, haven't started or weren't announced (%s)", async (how, stopped) => {
    setup()
    writeFileSync(join(dir, 'busy'), how)
    const run = driver!.start(input('ask'))
    const events: EngineEvent[] = []
    const done = (async () => { for await (const e of run.events) events.push(e) })()
    while (!sentSoFar().some((m) => m.method === 'turn/start')) await new Promise((r) => setTimeout(r, 10))
    await new Promise((r) => setTimeout(r, 100))
    const from = Date.now()
    await run.stop()
    expect(Date.now() - from).toBeGreaterThanOrEqual(200)
    await done
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'stopped' })
    expect(sentSoFar().filter((m) => m.method === 'turn/interrupt').map((m) => m.params)).toEqual([{ threadId: 't1', turnId: 'u1' }, ...stopped.map((turnId) => ({ threadId: 't2', turnId }))])
  })

  it('stopping while settings are being read starts no conversation and sends nothing', async () => {
    setup()
    userConfig(true)
    writeFileSync(join(dir, 'slow'), '')
    const run = driver!.start(input('auto_review'))
    const events: EngineEvent[] = []
    const done = (async () => { for await (const e of run.events) events.push(e) })()
    while (!sentSoFar().some((m) => m.method === 'config/read')) await new Promise((r) => setTimeout(r, 10))
    await run.stop()
    await done
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'stopped' })
    expect(sentSoFar().some((m) => m.method === 'thread/start' || m.method === 'turn/start')).toBe(false)
  })
})

describe('changing the approval mode mid-turn', () => {
  async function swap(from: string, modes: string[], status: string | null) {
    setup()
    writeFileSync(join(dir, 'busy'), '')
    if (status) writeFileSync(join(dir, 'swap'), status)
    const run = driver!.start(input(from))
    const asked: string[] = []
    const done = (async () => { for await (const e of run.events) if (e.type === 'approval_request') asked.push(`${e.request.summary} ${e.request.approvalMode}${e.request.locked ? " (can't switch)" : ''}`) })()
    while (!sentSoFar().some((m) => m.method === 'turn/start')) await pause(10)
    await pause(100)
    for (const mode of modes) {
      run.setApprovalMode(mode)
      await Promise.resolve()
    }
    await pause(200)
    const sent = sentSoFar().filter((m) => m.method === 'turn/settings/update').map((m) => [m.params.threadId, m.params.turnId, m.params.approvalsReviewer].join(' '))
    await run.stop()
    await done
    return { sent, asked }
  }

  it.each([
    ['ask', 'auto_review', 'auto_review', ['same-step ask', 'reviewed auto_review', "helper ask (can't switch)", 'p: plugin auto_review']],
    ['auto_review', 'ask', 'user', ['same-step ask', 'reviewed ask', "helper ask (can't switch)", 'p: plugin ask']]
  ])('switching from %s to %s applies right away, except to steps already planned and to sub-agents', async (from, to, reviewer, asked) => {
    expect(await swap(from, [to], 'applied')).toEqual({ sent: [`t1 u1 ${reviewer}`], asked })
  })

  it('with two quick changes, waits for the first answer and ends on the last choice', async () => {
    const { sent, asked } = await swap('ask', ['auto_review', 'ask'], 'applied')
    expect(sent).toEqual(['t1 u1 auto_review', 't1 u1 user'])
    expect(asked.at(-1)).toBe('p: plugin ask')
  })

  it.each([['ask', ['read_only']], ['read_only', ['auto_review']], ['ask', ['ask']]])("sends nothing for a switch from %s to %s, which can't or needn't apply mid-turn", async (from, modes) => {
    expect((await swap(from, modes, 'applied')).sent).toEqual([])
  })

  it('after choosing "Read only" and then "Approve for me", the turn stays on "Ask me first" and can still switch', async () => {
    expect((await swap('ask', ['read_only', 'auto_review'], 'applied')).sent).toContain('t1 u1 auto_review')
  })

  it.each([['targetUnavailable'], [null]])('if the switch fails (%s), the turn and its later requests keep the previous mode', async (status) => {
    expect(await swap('ask', ['auto_review'], status)).toEqual({ sent: ['t1 u1 auto_review'], asked: ['same-step ask', 'reviewed ask', "helper ask (can't switch)", 'p: plugin ask'] })
  })

  it('a change made before the turn is sent applies from the start, even "Read only"', async () => {
    setup()
    userConfig(true)
    for (const [mode, reviewer, type] of [['auto_review', 'auto_review', 'workspaceWrite'], ['read_only', 'user', 'readOnly']] as const) {
      rmSync(join(dir, 'log.jsonl'), { force: true })
      const run = driver!.start(input('ask'))
      run.setApprovalMode(mode)
      for await (const event of run.events) void event
      expect(sentSoFar().find((m) => m.method === 'turn/start')?.params).toMatchObject({ approvalsReviewer: reviewer, sandboxPolicy: { type } })
      expect(sentSoFar().some((m) => m.method === 'turn/settings/update')).toBe(false)
    }
  })

  it('a change made before Codex replies is applied as soon as it does', async () => {
    setup()
    writeFileSync(join(dir, 'busy'), '')
    writeFileSync(join(dir, 'swap'), 'applied')
    const run = driver!.start(input('ask'))
    const done = (async () => { for await (const e of run.events) void e })()
    while (!sentSoFar().some((m) => m.method === 'turn/start')) await pause(1)
    run.setApprovalMode('auto_review')
    await pause(200)
    expect(sentSoFar().some((m) => m.method === 'turn/settings/update')).toBe(true)
    await run.stop()
    await done
  })
})

describe('checks and stuck connections', () => {
  it("asks for the version and sign-in status together, and reports Cord's real version to Codex", async () => {
    setup()
    expect(await driver!.status()).toEqual({ engine: 'codex', installed: true, version: '0.180.0', loggedIn: true, plan: null })
    expect(sentSoFar().find((m) => m.method === 'initialize')?.params.clientInfo).toEqual({ name: 'cord', title: 'Cord', version: '1.2.3' })
  })

  it.each(['initialize', 'account/read'])('when %s never answers, gives up on time, closes the connection and leaves no timer', async (method) => {
    setup({ replyLimitMs: 1000 })
    stuck(method)
    const before = timers()
    const from = Date.now()
    writeFileSync(join(dir, 'log.jsonl'), JSON.stringify({ method: 'account/read' }) + '\n')
    expect(await driver!.status()).toMatchObject({ installed: true, version: '0.180.0', loggedIn: false })
    expect(Date.now() - from).toBeLessThan(2500)
    rmSync(join(dir, 'stuck'))
    expect(await driver!.status()).toMatchObject({ loggedIn: true })
    expect(starts()).toHaveLength(2)
    await pause(300)
    expect(timers()).toBeLessThanOrEqual(before)
  })

  it.each(['account/rateLimits/read', 'model/list', 'config/read'])('%s has a time limit too', async (method) => {
    setup({ replyLimitMs: 1000 })
    stuck(method)
    if (method === 'account/rateLimits/read') expect(await driver!.readQuota()).toBeNull()
    else await driver!.capabilities().catch(() => {})
    rmSync(join(dir, 'stuck'))
    await driver!.status()
    expect(starts()).toHaveLength(2)
  })

  it.each([['account/read'], ['config/read', 'thread/start']])('sending a message that hangs at %s counts as a crash, not as signed out', async (...methods) => {
    setup({ replyLimitMs: 1000 })
    stuck(...methods)
    const events: EngineEvent[] = []
    for await (const e of driver!.start(input('ask')).events) events.push(e)
    expect(events).toMatchObject([{ type: 'error', kind: 'crashed' }])
    rmSync(join(dir, 'stuck'))
    await turn('ask')
    expect(starts()).toHaveLength(2)
  })

  it("a hung usage read doesn't close the connection of a turn that is starting", async () => {
    setup({ replyLimitMs: 1000 })
    await driver!.status()
    stuck('account/rateLimits/read', 'account/read')
    const quota = driver!.readQuota()
    await pause(500)
    const events: EngineEvent[] = []
    const done = (async () => { for await (const e of driver!.start(input('ask')).events) events.push(e) })()
    expect(await quota).toBeNull()
    await pause(200)
    expect(events).toEqual([])
    await done
    expect(events).toMatchObject([{ type: 'error', kind: 'crashed' }])
  })

  it('when Codex hangs and ignores Stop, still counts as stopped on time and reconnects next time', async () => {
    setup({ stopLimitMs: 800 })
    writeFileSync(join(dir, 'busy'), '')
    const run = driver!.start(input('ask'))
    const events: EngineEvent[] = []
    const done = (async () => { for await (const e of run.events) events.push(e) })()
    while (!sentSoFar().some((m) => m.method === 'turn/start')) await pause(10)
    await pause(100)
    stuck('turn/interrupt')
    const from = Date.now()
    await run.stop()
    await done
    expect(Date.now() - from).toBeLessThan(4000)
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'stopped' })
    rmSync(join(dir, 'stuck'))
    rmSync(join(dir, 'busy'))
    await turn('ask')
    expect(starts()).toHaveLength(2)
  })

  it("a usage read that times out during a turn doesn't close the connection", async () => {
    setup({ replyLimitMs: 1000 })
    writeFileSync(join(dir, 'busy'), '')
    stuck('account/rateLimits/read')
    const run = driver!.start(input('ask'))
    const events: EngineEvent[] = []
    const done = (async () => { for await (const e of run.events) events.push(e) })()
    while (!sentSoFar().some((m) => m.method === 'turn/start')) await pause(10)
    expect(await driver!.readQuota()).toBeNull()
    await pause(300)
    expect(events.some((e) => e.type === 'error' || e.type === 'turn_end')).toBe(false)
    await run.stop()
    await done
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'stopped' })
    expect(starts()).toHaveLength(1)
    expect(await driver!.readQuota()).toBeNull()
    await driver!.status()
    expect(starts()).toHaveLength(2)
  })

  it('leaves no timer after stopping', async () => {
    setup()
    writeFileSync(join(dir, 'busy'), '')
    await driver!.status()
    const before = timers()
    const run = driver!.start(input('ask'))
    const done = (async () => { for await (const e of run.events) void e })()
    while (!sentSoFar().some((m) => m.method === 'turn/start')) await pause(10)
    await pause(100)
    await run.stop()
    await done
    expect(timers()).toBeLessThanOrEqual(before)
  })

  it('if PATH arrives after connecting, reconnects once with it before the next conversation', async () => {
    setup()
    await driver!.status()
    const shell = join(dir, 'shell')
    writeFileSync(shell, `#!/bin/sh\nPATH="${dir}/nvm:$PATH"\neval "$2"\n`, { mode: 0o755 })
    await askShellPath(shell)
    await turn('ask')
    await turn('ask')
    expect(starts().map((path) => path.endsWith(`${dir}/nvm`))).toEqual([false, true])
  })
})
