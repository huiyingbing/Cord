import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineEvent, EngineInput, EngineRun } from '../../contracts/engine.js'
import { askShellPath } from '../shared/env.js'
import { PidRegistry } from '../shared/pids.js'
import { RunTokens } from '../shared/tokens.js'
import type { EngineDriver } from '../types.js'
import { shellBody } from './commands.js'
import { createCodexDriver } from './driver.js'

/**
 * A stand-in for `codex app-server` that treats commands like 0.180.0: they outlive the turn, a reloaded conversation loses them without a word
 * about each one, and every one of them ends with the connection. What the user says decides the turn: "run NAME" starts a command, "helper NAME"
 * has a sub-agent start it, "wait" keeps the turn going until it is interrupted, "quick NAME" finishes the command within the turn,
 * "ask NAME" starts it only after the user approved it: then nothing but the list says which process it is.
 */
const FAKE = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const dir = process.argv[2]
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const log = (o) => appendFileSync(dir + '/log.jsonl', JSON.stringify(o) + '\\n')
log({ method: 'launched', params: {} })
let threads = 0, turns = 0
const loaded = new Set(), running = new Map()
const item = (c, more) => ({ type: 'commandExecution', id: c.id, processId: c.processId, source: 'unifiedExecStartup', command: "/bin/zsh -lc 'npm run " + c.name + "'", aggregatedOutput: null, ...more })
let approved = () => {}
const open = (threadId, turnId, name, asking = false) => {
  const c = { id: 'exec-' + name, processId: 'p-' + name, name, threadId, turnId }
  running.set(c.id, c)
  if (!asking) say({ method: 'item/started', params: { threadId, turnId, item: item(c, { status: 'inProgress' }) } })
  say({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: c.id, delta: 'ready\\r\\n\\u001b[1mport 3000' } })
}
const close = (c) => {
  if (!running.delete(c.id)) return
  say({ method: 'item/completed', params: { threadId: c.threadId, turnId: c.turnId, item: item(c, { status: 'completed', exitCode: 0 }) } })
}
const of = (threadId) => [...running.values()].filter((c) => c.threadId === threadId)
const end = (threadId, id, status) => say({ method: 'turn/completed', params: { threadId, turn: { id, status } } })
const answers = {
  initialize: () => ({}),
  'account/read': () => ({ account: { type: 'chatgpt' } }),
  'model/list': () => ({ data: [] }),
  'config/read': () => ({ config: {} }),
  'thread/start': () => { const id = 't' + ++threads; loaded.add(id); return { thread: { id } } },
  'thread/resume': ({ threadId }) => { loaded.add(threadId); return { thread: { id: threadId } } },
  'thread/unsubscribe': ({ threadId }) => {
    loaded.delete(threadId)
    for (const c of of(threadId)) running.delete(c.id)
    say({ method: 'thread/status/changed', params: { threadId, status: { type: 'notLoaded' } } })
    return {}
  },
  'thread/backgroundTerminals/list': ({ threadId }) => ({ data: of(threadId).filter((c) => c.name !== 'ghost').map((c) => ({ itemId: c.id, processId: c.processId, command: c.name })), nextCursor: null }),
  'thread/backgroundTerminals/terminate': ({ processId }) => { const c = [...running.values()].find((c) => c.processId === processId); if (c) setTimeout(() => close(c), 20); return { terminated: !!c } },
  'thread/backgroundTerminals/clean': ({ threadId }) => { for (const c of of(threadId)) setTimeout(() => close(c), 5); return {} },
  'turn/interrupt': ({ threadId, turnId }) => { setTimeout(() => end(threadId, turnId, 'interrupted'), 5); return {} }
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === 'ask') return approved()
  if (m.id === undefined) return
  log({ method: m.method, params: m.params })
  if (m.method === 'account/rateLimits/read' && existsSync(dir + '/stuck')) return
  if (m.method === 'turn/start') {
    const { threadId } = m.params, id = 'u' + ++turns, text = m.params.input[0].text, name = text.trim().split(' ').at(-1)
    say({ method: 'turn/started', params: { threadId, turn: { id } } })
    say({ id: m.id, result: { turn: { id } } })
    return setTimeout(() => {
      if (text.includes('run')) open(threadId, id, name)
      if (text.includes('quick')) { open(threadId, id, name); close(running.get('exec-' + name)) }
      if (text.includes('helper')) {
        say({ method: 'item/completed', params: { threadId, turnId: id, item: { type: 'subAgentActivity', id: 'c', kind: 'started', agentThreadId: 'h1' } } })
        say({ method: 'turn/started', params: { threadId: 'h1', turn: { id: 'hu' } } })
        open('h1', 'hu', name)
        end('h1', 'hu', 'completed')
      }
      if (text.includes('ask')) {
        const params = { threadId, turnId: id, itemId: 'exec-' + name, command: 'npm run ' + name }
        say({ method: 'item/started', params: { threadId, turnId: id, item: item({ id: 'exec-' + name, processId: null, name }, { source: 'agent', status: 'inProgress' }) } })
        say({ id: 'ask', method: 'item/commandExecution/requestApproval', params })
        approved = () => {
          say({ method: 'serverRequest/resolved', params: { threadId, requestId: 'ask' } })
          open(threadId, id, name, true)
          end(threadId, id, 'completed')
        }
        return
      }
      if (!text.includes('wait')) end(threadId, id, 'completed')
    }, 5)
  }
  const result = answers[m.method]?.(m.params ?? {})
  say(result ? { id: m.id, result } : { id: m.id, error: { code: -1, message: 'fake' } })
})
`

describe('the command inside the shell line Codex reports', () => {
  it.each([
    ["/bin/zsh -lc 'npm run dev'", 'npm run dev'],
    ['/bin/zsh -lc ls', 'ls'],
    [`/bin/zsh -lc "perl -e 'exec \\"sh\\", \\"./a.sh\\"' && echo \\$HOME"`, `perl -e 'exec "sh", "./a.sh"' && echo $HOME`],
    [`/bin/bash -lc 'echo '"'"'hi'"'"' there'`, `echo 'hi' there`],
    [`/bin/bash -lc 'echo '\\''hi'\\'' there'`, `echo 'hi' there`],
    ['python3 -m http.server', 'python3 -m http.server'],
    ["/bin/zsh -lc 'unfinished", "/bin/zsh -lc 'unfinished"],
    ['/bin/zsh -lc ls -la', '/bin/zsh -lc ls -la']
  ])('%s', (line, command) => expect(shellBody(line)).toBe(command))
})

describe('commands that Codex leaves running', () => {
  let dir = ''
  let driver: EngineDriver
  let tokens: RunTokens

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cord-codex-'))
    writeFileSync(join(dir, 'fake.mjs'), FAKE)
    const binary = join(dir, 'codex')
    writeFileSync(binary, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${join(dir, 'fake.mjs')}" "${dir}"\n`)
    chmodSync(binary, 0o755)
    tokens = new RunTokens()
    driver = createCodexDriver({ dataDir: dir, pids: new PidRegistry(join(dir, 'pids.json')), binary, appVersion: '1', tokens, replyLimitMs: 1000 })
  })
  afterEach(async () => {
    await driver.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const log = () => (existsSync(join(dir, 'log.jsonl')) ? readFileSync(join(dir, 'log.jsonl'), 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> }) : [])
  const count = (method: string) => log().filter((m) => m.method === method).length
  const until = async (ok: () => boolean) => {
    for (const end = Date.now() + 5000; !ok(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error('nothing happened')
  }
  const input = (prompt: string, more: Partial<EngineInput> = {}): EngineInput => ({
    runId: 'r', conversationId: 'c1', followUp: false, sessionId: null, prompt, cordRules: '', rulesUpdated: false, cordInstructions: '', handoff: null,
    customInstructions: '', memory: '', workspaceRecord: '', model: 'm', effort: 'low', approvalMode: 'ask', folders: [dir], allowedTools: [],
    mcp: { url: 'http://127.0.0.1:1/mcp', token: 'run-1' }, ...more
  })
  async function read(run: EngineRun) {
    const events: EngineEvent[] = []
    for await (const e of run.events) events.push(e)
    return { sessionId: events.flatMap((e) => (e.type === 'session' ? [e.sessionId] : []))[0]!, last: events.at(-1) }
  }
  const say = (prompt: string, more: Partial<EngineInput> = {}) => read(driver.start(input(prompt, more)))
  const listed = (n: number) => until(() => driver.commands().length === n)

  it('lists a command once its turn is over, with the output so far', async () => {
    let changes = 0
    driver.onCommands(() => changes++)
    const run = driver.start(input('run wait dev'))
    const reading = read(run)
    await until(() => log().some((m) => m.method === 'turn/start'))
    await new Promise((r) => setTimeout(r, 50))
    expect(driver.commands()).toEqual([])
    await run.stop()
    expect((await reading).last).toEqual({ type: 'turn_end', reason: 'stopped' })
    await listed(1)
    expect(driver.commands()).toMatchObject([{ id: 'exec-dev', engine: 'codex', conversationId: 'c1', name: null, command: 'npm run dev' }])
    expect(driver.commandOutput('exec-dev')).toBe('ready\nport 3000')
    expect(changes).toBe(1)
  })

  it("doesn't list what finished within the turn, or what Codex itself no longer has", async () => {
    await say('quick a')
    await say('run ghost')
    await until(() => count('thread/backgroundTerminals/list') === 1)
    await new Promise((r) => setTimeout(r, 30))
    expect(driver.commands()).toEqual([])
  })

  it('a command that only ran once the user approved it is listed, survives the next message and can be stopped', async () => {
    const run = driver.start(input('ask dev'))
    let sessionId = ''
    let approvedAt = 0
    for await (const e of run.events) {
      if (e.type === 'session') sessionId = e.sessionId
      if (e.type !== 'approval_request') continue
      await new Promise((r) => setTimeout(r, 60))
      approvedAt = Date.now()
      await run.respondApproval(e.request.requestId, 'approve')
    }
    await listed(1)
    const [command] = driver.commands()
    expect(command).toMatchObject({ id: 'exec-dev', command: 'npm run dev' })
    expect(command!.startedAt, 'the wait for the approval does not count').toBeGreaterThanOrEqual(approvedAt)
    await say('next', { sessionId })
    expect(count('thread/unsubscribe')).toBe(0)
    expect(driver.commands()).toHaveLength(1)
    await driver.stopCommand('exec-dev')
    expect(driver.commands()).toEqual([])
  })

  it('the next message leaves running commands alone, and still gets its own token', async () => {
    const { sessionId } = await say('run dev')
    await listed(1)
    await say('hello', { sessionId, approvalMode: 'auto_review', mcp: { url: 'http://127.0.0.1:1/mcp', token: 'run-2' } })
    expect(count('thread/unsubscribe')).toBe(0)
    expect(count('thread/resume')).toBe(0)
    expect(driver.commands()).toHaveLength(1)
    const config = JSON.stringify(log().find((m) => m.method === 'thread/start')!.params.config)
    const fixed = /Bearer ([\w-]+)/.exec(config)![1]!
    expect(config).not.toContain('run-1')
    expect(tokens.resolve(fixed)).toBe('run-2')
  })

  it('reloads the conversation as before once nothing is running', async () => {
    const { sessionId } = await say('run dev')
    await listed(1)
    await driver.stopCommand('exec-dev')
    expect(driver.commands()).toEqual([])
    await say('hello', { sessionId })
    expect([count('thread/unsubscribe'), count('thread/resume')]).toEqual([1, 1])
  })

  it("counts a sub-agent's command as part of the conversation that started it", async () => {
    const { sessionId } = await say('helper dev')
    await listed(1)
    expect(driver.commands()).toMatchObject([{ conversationId: 'c1', command: 'npm run dev' }])
    await say('hello', { sessionId })
    expect(count('thread/unsubscribe')).toBe(0)
  })

  it('a slow usage read or a late PATH never closes the connection while a command runs', async () => {
    const { sessionId } = await say('run dev')
    await listed(1)
    writeFileSync(join(dir, 'stuck'), '')
    expect(await driver.readQuota()).toBeNull()
    const shell = join(dir, 'shell')
    writeFileSync(shell, `#!/bin/sh\nPATH="${dir}/nvm:$PATH"\neval "$2"\n`, { mode: 0o755 })
    await askShellPath(shell)
    await say('hello', { sessionId })
    expect(count('launched')).toBe(1)
    expect(driver.commands()).toHaveLength(1)
  })

  it('ends the commands of a deleted conversation, and all of them on quit', async () => {
    await say('run one')
    await say('run two', { conversationId: 'c2' })
    await listed(2)
    await driver.release('c1')
    await listed(1)
    expect(driver.commands()[0]!.conversationId).toBe('c2')
    await driver.dispose()
    expect(driver.commands()).toEqual([])
  })
})
