import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_CHANGE_LINES, type EngineInput } from '../../contracts/engine.js'
import { compare, joinHunks, readText, unifiedHunks, wholeFile } from './changes.js'
import { MAX_OUTPUT, plainOutput, readTail } from './output.js'
import { PidRegistry } from './pids.js'
import { runText } from './process.js'
import { composePrompt } from './prompt.js'
import { AsyncQueue } from './queue.js'
import { markAsks } from './asks.js'

const base: EngineInput = {
  runId: 'r', conversationId: null, followUp: false, sessionId: null, prompt: 'Any good food nearby?', cordRules: '', rulesUpdated: false, cordInstructions: '', handoff: null, customInstructions: '', memory: '',
  workspaceRecord: '', model: 'm', effort: null, folders: [], allowedTools: [], approvalMode: 'ask', mcp: null
}

describe('composePrompt', () => {
  it("sends only the user's words when there is nothing else", () => {
    expect(composePrompt(base)).toBe('Any good food nearby?')
  })
  it('gives both agents the same instructions, memory, Workspace notes and handoff', () => {
    const record = 'The client is Company A\nLeaning toward venue B (Codex, Compare venues, 12/21)'
    const p = composePrompt({ ...base, customInstructions: 'Start with the answer', memory: 'Lives in Shanghai (Codex, 12/15)', workspaceRecord: record, handoff: 'Leaning toward B' })
    expect(p).toContain('<custom_instructions>\nStart with the answer')
    expect(p).toContain('<user_memory>\nLives in Shanghai')
    expect(p).toContain(`<workspace_record>\n${record}\n</workspace_record>`)
    expect(p).toContain('<handoff>\nLeaning toward B')
    expect(p.endsWith('<user_message>\nAny good food nearby?\n</user_message>')).toBe(true)
  })
  it('leaves the fixed rules out of the message, unless an older conversation has to be told about new ones', () => {
    const input = { ...base, cordRules: 'Do only what the user asks.', cordInstructions: 'Today is Friday.' }
    expect(composePrompt(input)).not.toContain('Do only what the user asks.')
    const p = composePrompt({ ...input, rulesUpdated: true })
    expect(p).toMatch(/^<cord_rules>\n.*replace any earlier Cord rules.*\nDo only what the user asks\.\n<\/cord_rules>\n\n<cord_instructions>\nToday is Friday\./)
    expect(composePrompt({ ...base, rulesUpdated: true })).toBe('Any good food nearby?')
  })
})

it("marks requests from the second one in a turn, doesn't count plans, and starts over each turn", () => {
  const ask = (requestId: string, kind: 'plan' | 'command' = 'command') => ({ requestId, kind, summary: '', paths: [], command: null })
  const mark = markAsks()
  expect(['p1:plan', 'a', 'b', 'p2:plan', 'c'].map((x) => mark(ask(x, x.includes('plan') ? 'plan' : 'command'), 'manual').again)).toEqual([undefined, undefined, true, undefined, true])
  expect(markAsks()(ask('d'), 'manual').again).toBeUndefined()
  expect([mark(ask('e'), 'acceptEdits').approvalMode, mark(ask('f', 'plan'), 'plan').approvalMode]).toEqual(['acceptEdits', 'plan'])
})

describe('PidRegistry', () => {
  it("at startup, stops agent processes left from last time, but not ones whose name doesn't match", async () => {
    const reg = new PidRegistry(join(mkdtempSync(join(tmpdir(), 'cord-pids-')), 'pids.json'))
    const child = spawn('/bin/sleep', ['30'])
    const other = spawn('/bin/sleep', ['30'])
    reg.add(child.pid, 'sleep')
    reg.add(other.pid, 'claude')
    const exited = new Promise((r) => child.on('exit', r))
    expect(await reg.killLeftovers()).toBe(1)
    await exited
    // asked to quit first, so it can end what it started
    expect(child.signalCode).toBe('SIGTERM')
    expect(other.exitCode).toBeNull()
    other.kill()
  })
})

it('the event queue settles whenEnded only after end()', async () => {
  const queue = new AsyncQueue<number>()
  let ended = false
  void queue.whenEnded.then(() => (ended = true))
  queue.push(1)
  await new Promise((r) => setTimeout(r, 10))
  expect(ended).toBe(false)
  queue.end()
  await queue.whenEnded
  const left: number[] = []
  for await (const n of queue) left.push(n)
  expect(left).toEqual([1])
})

it('a one-off command that hangs and ignores SIGTERM still returns on time', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'cord-stuck-')), 'stuck')
  writeFileSync(file, `#!/bin/sh\ntrap '' TERM\nwhile :; do sleep 0.1; done\n`, { mode: 0o755 })
  expect(await runText(file, [], {}, 200)).toBeNull()
}, 3000)

describe("PATH from the user's shell", () => {
  let dir = ''
  let env: typeof import('./env.js')
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cord-shell-'))
    mkdirSync(join(dir, 'nvm'))
    writeFileSync(join(dir, 'nvm/cord-test-agent'), '', { mode: 0o755 })
    vi.resetModules()
    env = await import('./env.js')
  })
  const shell = (before: string) => {
    const file = join(dir, 'shell')
    writeFileSync(file, `#!/bin/sh\necho "$1" >> '${dir}/asked'\n${before}\neval "$2"\necho goodbye\n`)
    chmodSync(file, 0o755)
    return file
  }

  it('is added after the fixed locations, keeps only absolute paths, and is read once', async () => {
    const fixed = env.searchDirs()
    const file = shell(`echo welcome; echo PATH=/fake; read -r x; export CORD_TEST_SECRET=1; PATH="${dir}/nvm:.::/usr/bin:${dir}/nvm"`)
    await Promise.all([env.askShellPath(file), env.askShellPath(file)])
    expect(env.searchDirs()).toEqual([...fixed, `${dir}/nvm`])
    expect(env.cleanEnv().PATH).toBe([...fixed, `${dir}/nvm`].join(':'))
    expect(env.cleanEnv()).not.toHaveProperty('CORD_TEST_SECRET')
    expect(env.findBinary('cord-test-agent')).toBe(`${dir}/nvm/cord-test-agent`)
    expect(readFileSync(join(dir, 'asked'), 'utf8')).toBe('-ilc\n')
  })

  it("waits for the shell only when a program isn't in a fixed location", async () => {
    void env.askShellPath(shell(`sleep 0.3; PATH="${dir}/nvm:$PATH"`))
    let answered = false
    const late = env.locateBinary('cord-test-agent').then((file) => ((answered = true), file))
    expect(await env.locateBinary('sh')).toBe('/bin/sh')
    expect(answered).toBe(false)
    expect(await late).toBe(`${dir}/nvm/cord-test-agent`)
    expect(await env.locateBinary('cord-missing-program')).toBeNull()
  })

  it("falls back to the fixed locations when the shell hangs, fails or doesn't exist, and stops a hung one", async () => {
    const fixed = env.searchDirs()
    await env.askShellPath(shell(`echo $$ > '${dir}/pid'; sleep 30`), 500)
    expect(env.searchDirs()).toEqual(fixed)
    expect(await env.locateBinary('cord-test-agent')).toBeNull()
    expect(existsSync(join(dir, 'pid'))).toBe(true)
    await vi.waitFor(() => expect(() => process.kill(Number(readFileSync(join(dir, 'pid'), 'utf8')), 0)).toThrow())
    for (const broken of [shell('exit 1'), join(dir, 'missing')]) {
      vi.resetModules()
      const again = await import('./env.js')
      await again.askShellPath(broken)
      expect(again.searchDirs()).toEqual(fixed)
    }
  })

  it("doesn't wait for a background program that keeps the shell's output open", async () => {
    const from = Date.now()
    await env.askShellPath(shell(`sleep 2 & PATH="${dir}/nvm:$PATH"`))
    expect(Date.now() - from).toBeLessThan(1500)
    expect(env.searchDirs().at(-1)).toBe(`${dir}/nvm`)
  })
})

describe('what changed', () => {
  it('compares two texts and separates distant changes with "…", or returns nothing when they match', () => {
    const before = Array.from({ length: 20 }, (_, i) => `${i}`).join('\n')
    expect(compare('/a', before, before.replace('1\n', 'x\n').replace('18', 'y'))!.lines).toEqual([' 0', '-1', '+x', ' 2', ' 3', ' 4', '…', ' 15', ' 16', ' 17', '-18', '+y', ' 19'])
    expect(compare('/a', 'a\r\nb', 'a\nb')).toBeNull()
    expect(compare('/a', '', 'one\n\ntwo\n')).toMatchObject({ lines: ['+one', '+', '+two'], added: 3, removed: 0 })
  })

  it('keeps the start of a long change with the real counts, and cuts very long lines', () => {
    const c = wholeFile('/a', 'add', Array.from({ length: MAX_CHANGE_LINES + 5 }, () => 'x').join('\n'))
    expect([c.lines.length, c.omitted, c.added]).toEqual([MAX_CHANGE_LINES, 5, MAX_CHANGE_LINES + 5])
    expect(wholeFile('/a', 'delete', 'x'.repeat(9000)).lines[0]!.length).toBeLessThan(2100)
    expect(wholeFile('/a', 'add', '')).toMatchObject({ lines: [], added: 0 })
  })

  it('splits a standard diff into hunks, drops its notes and keeps blank lines', () => {
    expect(joinHunks(unifiedHunks('--- a\n+++ b\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +9 @@\n\n+d\n\\ No newline at end of file\n'))).toEqual([' a', '-b', '+c', '…', ' ', '+d'])
  })

  it("doesn't read files that are missing, too large or not text", () => {
    const dir = mkdtempSync(join(tmpdir(), 'cord-read-'))
    writeFileSync(join(dir, 'a.bin'), 'a\0b')
    writeFileSync(join(dir, 'a.txt'), 'ok')
    expect([readText(join(dir, 'a.bin')), readText(join(dir, 'missing')), readText(dir), readText(join(dir, 'a.txt'))]).toEqual([undefined, null, undefined, 'ok'])
  })
})

describe('the output of a command', () => {
  it('drops terminal codes and keeps only the last state of a progress line', () => {
    expect(plainOutput('\u001b[32mok\u001b[0m\r\n10%\r50%\r100%\n\u001b]0;title\u0007done\n\n')).toBe('ok\n100%\ndone')
  })

  it('keeps the end of a long output, from the start of a line', () => {
    const text = plainOutput(Array.from({ length: 9000 }, (_, i) => `line ${i}`).join('\n'))
    expect(text.length).toBeLessThanOrEqual(MAX_OUTPUT)
    expect(text).toMatch(/^line \d+\n/)
    expect(text).toMatch(/line 8999$/)
    expect(plainOutput('x'.repeat(MAX_OUTPUT * 2))).toHaveLength(MAX_OUTPUT)
  })

  it('reads only the end of a file, without half a character', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cord-out-')), 'a.output')
    writeFileSync(file, '汉'.repeat(100)) // Chinese on purpose: a character that takes three bytes
    expect(readTail(file, 31)).toBe('汉'.repeat(10)) // Chinese on purpose: a character that takes three bytes
    expect(readTail(file)).toHaveLength(100)
    expect(readTail(join(file, 'missing'))).toBeNull()
  })
})
