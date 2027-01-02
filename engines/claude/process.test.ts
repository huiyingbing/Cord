import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { EngineEvent, EngineInput, EngineRun, FollowUp } from '../../contracts/engine.js'
import type { PidRegistry } from '../shared/pids.js'
import { RunTokens } from '../shared/tokens.js'
import type { EngineDriver } from '../types.js'
import { createClaudeDriver } from './driver.js'

/**
 * A stand-in for `claude -p` that speaks like 2.1.347. What the user says decides what it does:
 * "bg NAME" leaves a command running; "wait" keeps a foreground command going until it is interrupted;
 * "late NAME" has the command finish at the very end of the turn; "race" has a command finish just before the message is read;
 * anything else is answered with "re: …". Writing a file called done-NAME finishes that command, and it then starts a turn of its own.
 * With more turns waiting, it goes on to the next one without reporting idle in between.
 */
const FAKE = `
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const dir = process.argv[2], args = process.argv.slice(3)
const log = (o) => appendFileSync(dir + '/log.jsonl', JSON.stringify({ pid: process.pid, ...o }) + '\\n')
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const state = (state) => say({ type: 'system', subtype: 'session_state_changed', state })
const text = (text) => say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
log({ start: args, token: process.env.CORD_TOKEN, cwd: process.cwd(), limits: [process.env.BASH_MAX_TIMEOUT_MS, process.env.BASH_DEFAULT_BACKGROUND_TIMEOUT_MS] })
const tasks = new Map()
const report = () => say({ type: 'system', subtype: 'background_tasks_changed', tasks: [...tasks.values()] })
let halt = () => {}
let answered = () => {}
function open(name) {
  const id = 't-' + name, tool = 'call-' + name
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: tool, name: 'Bash', input: { command: 'run ' + name, run_in_background: true } }] } })
  tasks.set(id, { task_id: id, task_type: 'local_bash', description: name === 'plain' ? 'run plain' : 'Start ' + name, start_time: 1000 })
  report()
  say({ type: 'system', subtype: 'task_started', task_id: id, tool_use_id: tool, description: 'Start ' + name, is_backgrounded: true })
  mkdirSync(dir + '/tasks', { recursive: true })
  writeFileSync(dir + '/tasks/' + id + '.output', 'line one\\n\\u001b[32mline two\\u001b[0m\\n')
  say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tool, content: 'Command running in background with ID: ' + id + '. Output is being written to: ' + dir + '/tasks/' + id + '.output. You will be notified' }] }, tool_use_result: { backgroundTaskId: id } })
}
function close(id, status) {
  say({ type: 'system', subtype: 'task_notification', task_id: id, status })
  tasks.delete(id)
  report()
}
const aside = { type: 'result', subtype: 'success', origin: { kind: 'task-notification' } }
let busy = Promise.resolve()
let waiting = 0
const turn = (f) => {
  if (!waiting++) busy = busy.then(() => state('running'))
  busy = busy.then(async () => { say({ type: 'system', subtype: 'init' }); await f(); if (!--waiting) state('idle') })
}
const complete = (id) => {
    close(id, 'completed')
    turn(async () => {
      let stopped = false
      halt = () => (stopped = true)
      text('finished ' + id.slice(2))
      for (let i = 0; i < (existsSync(dir + '/slow') ? 100 : 1) && !stopped; i++) await sleep(10)
      if (existsSync(dir + '/asks')) {
        await sleep(50)
        say({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm x' } } })
        await new Promise((r) => (answered = r))
      }
      say(stopped ? { type: 'result', subtype: 'error_during_execution', is_error: true, origin: aside.origin } : aside)
    })
}
setInterval(() => {
  for (const id of tasks.keys()) if (existsSync(dir + '/done-' + id.slice(2))) complete(id)
}, 10)
async function answer(message) {
  const name = message.split(' ').at(-1)
  if (message.includes('wait')) {
    await new Promise((r) => (halt = r))
    return say({ type: 'result', subtype: 'error_during_execution', is_error: true })
  }
  if (message.includes('bg') || message.includes('late')) open(name)
  await sleep(10)
  text('re: ' + message.trim())
  if (message.includes('late')) close('t-' + name, 'completed')
  say({ type: 'result', subtype: 'success' })
}
const input = createInterface({ input: process.stdin })
input.on('close', () => busy.then(() => setTimeout(() => (log({ exit: 'closed' }), process.exit(0)), 5)))
process.on('SIGTERM', () => (log({ exit: 'term' }), process.exit(143)))
input.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.type === 'control_request') {
    log({ ask: m.request })
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } })
    if (m.request.subtype === 'interrupt') halt()
    if (m.request.subtype === 'stop_task' && tasks.has(m.request.task_id)) close(m.request.task_id, 'stopped')
    return
  }
  if (m.type === 'control_response') return log({ decision: m.response.response.behavior }), answered()
  if (m.type !== 'user') return
  log({ said: m.message.content })
  if (m.message.content.includes('race')) complete([...tasks.keys()][0])
  turn(() => answer(m.message.content))
})
`

let dir = ''
let driver: EngineDriver
let tokens: RunTokens
let followUps: FollowUp[] = []
let takeIt: (f: FollowUp) => boolean = () => false

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cord-claude-'))
  writeFileSync(join(dir, 'fake.mjs'), FAKE)
  const binary = join(dir, 'claude')
  writeFileSync(binary, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${join(dir, 'fake.mjs')}" "${dir}" "$@"\n`, { mode: 0o755 })
  tokens = new RunTokens()
  followUps = []
  takeIt = () => false
  driver = createClaudeDriver({
    dataDir: dir, binary, tokens, pids: { add() {}, remove() {} } as unknown as PidRegistry,
    onFollowUp: (f) => (followUps.push(f), takeIt(f))
  })
})
afterEach(async () => {
  await driver.dispose()
  rmSync(dir, { recursive: true, force: true })
})

const input = (prompt: string, more: Partial<EngineInput> = {}): EngineInput => ({
  runId: 'r', conversationId: 'c1', followUp: false, sessionId: null, prompt, cordRules: '', rulesUpdated: false, cordInstructions: '', handoff: null,
  customInstructions: '', memory: '', workspaceRecord: '', model: 'opus', effort: 'low', folders: [dir], allowedTools: [], approvalMode: 'manual',
  mcp: { url: 'http://127.0.0.1:1/mcp', token: 'run-1' }, ...more
})
interface Entry { pid: number; start?: string[]; token?: string; cwd?: string; limits?: string[]; ask?: { subtype: string } & Record<string, unknown>; said?: string; decision?: string; exit?: string }
const log = () => (existsSync(join(dir, 'log.jsonl')) ? readFileSync(join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Entry) : [])
const starts = () => log().filter((e) => e.start)
const asks = () => log().flatMap((e) => (e.ask ? [e.ask] : []))
const until = async (ok: () => boolean) => {
  for (const end = Date.now() + 5000; !ok(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error('nothing happened')
}
const finish = (name: string) => writeFileSync(join(dir, `done-${name}`), '')
async function read(run: EngineRun) {
  const events: EngineEvent[] = []
  for await (const e of run.events) events.push(e)
  const last = events.at(-1)!
  return {
    sessionId: events.flatMap((e) => (e.type === 'session' ? [e.sessionId] : []))[0]!,
    text: events.map((e) => (e.type === 'text_delta' ? e.text : '')).join(''),
    end: last.type === 'turn_end' ? last.reason : last.type
  }
}
const say = (prompt: string, more: Partial<EngineInput> = {}) => read(driver.start(input(prompt, more)))

it('starts one process per turn when nothing is left running', async () => {
  const { sessionId } = await say('hi')
  await until(() => log().some((e) => e.exit === 'closed'))
  expect(await say('again', { sessionId })).toMatchObject({ end: 'completed', text: expect.stringContaining('again') })
  expect(starts()).toHaveLength(2)
  expect(driver.commands()).toEqual([])
})

it('keeps the process while a command runs, and the next messages go to the same one', async () => {
  let changes = 0
  driver.onCommands(() => changes++)
  const { sessionId, end } = await say('bg server')
  expect(end).toBe('completed')
  expect(driver.commands()).toEqual([{ id: 't-server', engine: 'claude_code', conversationId: 'c1', name: 'Start server', command: 'run server', startedAt: 1000 }])
  expect(changes).toBeGreaterThan(0)
  expect(driver.commandOutput('t-server')).toBe('line one\nline two')
  expect(await say('second', { sessionId })).toMatchObject({ sessionId, end: 'completed', text: expect.stringContaining('second') })
  expect(await say('third', { sessionId })).toMatchObject({ sessionId, end: 'completed', text: expect.stringContaining('third') })
  expect(starts()).toHaveLength(1)
  expect(driver.commands()).toHaveLength(1)
})

it('a command without a description is listed by the command alone', async () => {
  await say('bg plain')
  expect(driver.commands()).toMatchObject([{ name: null, command: 'run plain' }])
})

it('lets background commands run for a week instead of 30 minutes', async () => {
  await say('hi')
  expect(starts()[0]!.limits).toEqual(['604800000', '604800000'])
})

it('applies the new model, effort and folders before the message, and only what changed', async () => {
  const { sessionId } = await say('bg server')
  await say('same', { sessionId })
  expect(asks()).toEqual([{ subtype: 'set_permission_mode', mode: 'manual' }])
  await say('changed', { sessionId, model: 'sonnet', effort: 'high', folders: [dir, '/other'], approvalMode: 'acceptEdits' })
  expect(asks().slice(1)).toEqual([
    { subtype: 'set_model', model: 'sonnet' },
    { subtype: 'apply_flag_settings', settings: { effortLevel: 'high', permissions: { additionalDirectories: ['/other'] } } },
    { subtype: 'set_permission_mode', mode: 'acceptEdits' }
  ])
  expect(log().at(-1)!.said).toContain('changed')
  await say('default effort', { sessionId, model: 'sonnet', effort: null, folders: [dir, '/other'], approvalMode: 'acceptEdits' })
  expect(asks().at(-2)).toEqual({ subtype: 'apply_flag_settings', settings: { effortLevel: null } })
})

it('asks for the approval mode before every message: an approved plan leaves plan mode without a word', async () => {
  const { sessionId } = await say('bg server', { approvalMode: 'plan' })
  await say('next', { sessionId, approvalMode: 'plan' })
  // by way of manual: after the plan is approved it goes back to the mode before plan, and every edit must still be asked
  expect(asks()).toEqual(['manual', 'plan'].map((mode) => ({ subtype: 'set_permission_mode', mode })))
})

it('uses one token for the whole process, and turns it into the token of the current turn', async () => {
  const { sessionId } = await say('bg server')
  const fixed = starts()[0]!.token!
  expect(fixed).not.toBe('run-1')
  expect(tokens.resolve(fixed)).toBe('run-1')
  await say('second', { sessionId, mcp: { url: 'http://127.0.0.1:1/mcp', token: 'run-2' } })
  expect(tokens.resolve(fixed)).toBe('run-2')
  await driver.dispose()
  expect(tokens.resolve(fixed)).toBe(fixed)
})

it('Stop ends what it was doing and leaves background commands running', async () => {
  const { sessionId } = await say('bg server')
  const run = driver.start(input('wait', { sessionId }))
  const reading = read(run)
  await until(() => log().some((e) => e.said?.includes('wait')))
  await run.stop()
  expect((await reading).end).toBe('stopped')
  expect(driver.commands()).toHaveLength(1)
  expect(log().some((e) => e.exit)).toBe(false)
  expect(await say('go on', { sessionId })).toMatchObject({ end: 'completed', text: expect.stringContaining('go on') })
  expect(starts()).toHaveLength(1)
})

it('Stop with nothing in the background still ends the process', async () => {
  const run = driver.start(input('wait'))
  const reading = read(run)
  await until(() => log().some((e) => e.said))
  await run.stop()
  expect((await reading).end).toBe('stopped')
  expect(log().some((e) => e.exit)).toBe(true)
})

it('Stop before the message was handed over sends nothing', async () => {
  const { sessionId } = await say('bg server')
  const run = driver.start(input('never', { sessionId, model: 'sonnet' }))
  await run.stop()
  // without a session event: that is how core knows the message was never handed over
  expect(await read(run)).toEqual({ sessionId: undefined, text: '', end: 'stopped' })
  await say('later', { sessionId })
  expect(log().some((e) => e.said?.includes('never'))).toBe(false)
  expect(asks()).toEqual([{ subtype: 'set_permission_mode', mode: 'manual' }])
})

it.each([['with another command still running', true], ['with nothing else running', false]])('Stop right after a command finished still hands over what it says about it, %s', async (_, other) => {
  const { sessionId } = await say('bg short')
  if (other) await say('bg server', { sessionId })
  let follow: Promise<unknown> = Promise.resolve()
  takeIt = (f) => ((follow = say('', { sessionId: f.sessionId, followUp: true })), true)
  const run = driver.start(input('wait', { sessionId }))
  const reading = read(run)
  await until(() => log().some((e) => e.said?.includes('wait')))
  finish('short')
  await until(() => driver.commands().length === (other ? 1 : 0))
  const from = Date.now()
  await run.stop()
  expect(Date.now() - from).toBeLessThan(2000)
  expect(await reading).toMatchObject({ end: 'stopped', text: '' })
  await until(() => followUps.length === 1)
  expect(followUps[0]!.commands).toEqual(['Start short'])
  expect(await follow).toMatchObject({ end: 'completed', text: 'finished short' })
  expect(driver.commands()).toHaveLength(other ? 1 : 0)
  expect(starts()).toHaveLength(1)
})

it('Stop also ends a message that was still waiting behind what it says about a finished command', async () => {
  const { sessionId } = await say('bg short')
  await say('bg server', { sessionId })
  writeFileSync(join(dir, 'slow'), '')
  const run = driver.start(input('race wait', { sessionId }))
  const reading = read(run)
  await until(() => driver.commands().length === 1)
  await run.stop()
  expect((await reading).end).toBe('stopped')
  expect(asks().filter((a) => a.subtype === 'interrupt').length).toBeGreaterThan(1)
  expect(driver.commands()).toHaveLength(1)
  expect(followUps).toEqual([])
})

it('hands over the turn Claude Code starts by itself when a command finishes', async () => {
  const { sessionId } = await say('bg server')
  let run: EngineRun | null = null
  takeIt = (f) => {
    run = driver.start(input('not sent', { sessionId: f.sessionId, followUp: true }))
    return true
  }
  finish('server')
  await until(() => run !== null)
  expect(followUps).toEqual([{ engine: 'claude_code', conversationId: 'c1', sessionId, commands: ['Start server'] }])
  expect(await read(run!)).toMatchObject({ sessionId, text: 'finished server', end: 'completed' })
  expect(log().some((e) => e.said?.includes('not sent'))).toBe(false)
  expect(driver.commands()).toEqual([])
  expect(await say('next', { sessionId })).toMatchObject({ end: 'completed', text: expect.stringContaining('next') })
  expect(log().filter((e) => e.ask?.subtype === 'interrupt')).toEqual([])
})

it('cuts that turn short when nobody takes it, and the next message still works', async () => {
  const { sessionId } = await say('bg server')
  writeFileSync(join(dir, 'slow'), '')
  finish('server')
  await until(() => asks().some((a) => a.subtype === 'interrupt'))
  expect(await say('next', { sessionId })).toMatchObject({ end: 'completed', text: expect.stringMatching(/^re: next/) })
  expect(starts()).toHaveLength(1)
})

it('declines what it asks in a stretch nobody takes, so the next message does not wait forever', async () => {
  const { sessionId } = await say('bg server')
  writeFileSync(join(dir, 'asks'), '')
  finish('server')
  await until(() => asks().some((a) => a.subtype === 'interrupt'))
  expect(await say('next', { sessionId })).toMatchObject({ end: 'completed', text: expect.stringMatching(/^re: next/) })
  expect(log().flatMap((e) => e.decision ?? [])).toEqual(['deny'])
})

it('answers the user even if the command finishes just as they send a message', async () => {
  const { sessionId } = await say('bg server')
  finish('server')
  await until(() => driver.commands().length === 0)
  const reply = await say('question', { sessionId })
  expect(reply.end).toBe('completed')
  expect(reply.text).toContain('question')
})

it('a command that finishes at the very end of a turn can still be followed up', async () => {
  const { sessionId } = await say('late server')
  expect(log().some((e) => e.exit)).toBe(false)
  expect(await say('next', { sessionId })).toMatchObject({ end: 'completed' })
  expect(starts()).toHaveLength(1)
})

it('stops one command and leaves the others', async () => {
  const { sessionId } = await say('bg one')
  await say('bg two', { sessionId })
  await driver.stopCommand('t-one')
  expect(driver.commands().map((c) => c.id)).toEqual(['t-two'])
  expect(driver.commandOutput('t-one')).toBeNull()
  await driver.stopCommand('t-one')
  expect(followUps).toEqual([])
})

it('a different folder needs a new process, and the old commands end with the old one', async () => {
  const { sessionId } = await say('bg server')
  const other = mkdtempSync(join(tmpdir(), 'cord-other-'))
  try {
    expect(await say('moved', { sessionId, folders: [other] })).toMatchObject({ end: 'completed' })
    await until(() => driver.commands().length === 0)
    expect(starts()).toHaveLength(2)
  } finally {
    rmSync(other, { recursive: true, force: true })
  }
})

it('a turn it starts by itself is taken even if the folder changed meanwhile', async () => {
  const { sessionId } = await say('bg server')
  let follow: Promise<unknown> = Promise.resolve()
  const other = join(dir, 'other')
  takeIt = () => ((follow = say('', { sessionId, followUp: true, folders: [other] })), true)
  finish('server')
  await until(() => followUps.length === 1)
  expect(await follow).toMatchObject({ end: 'completed', text: 'finished server' })
  expect(await say('next', { sessionId, folders: [other] })).toMatchObject({ end: 'completed' })
  expect(starts().map((e) => e.cwd?.endsWith('other'))).toEqual([false, true])
})

it('ends the commands of a deleted conversation, and all of them on quit', async () => {
  await say('bg one')
  await say('bg two', { conversationId: 'c2' })
  await driver.release('c1')
  expect(driver.commands().map((c) => c.conversationId)).toEqual(['c2'])
  await driver.dispose()
  expect(driver.commands()).toEqual([])
  expect(log().filter((e) => e.exit)).toHaveLength(2)
})

it('reports a follow-up turn whose process is gone as a crash, without starting another', async () => {
  expect(await read(driver.start(input('x', { sessionId: 's', followUp: true })))).toMatchObject({ end: 'error' })
  expect(log()).toEqual([])
})
