// The recordings are of conversations in Chinese, so the text they are checked against is too.

import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EngineEvent, EngineInput } from '../../contracts/engine.js'
import type { PidRegistry } from '../shared/pids.js'
import { CLAUDE_MEMORY_ENV, claudeArgs, claudeModel, createClaudeDriver } from './driver.js'
import { ClaudeMapper, classifyClaudeError, quotaFromClaude, quotaFromUsage } from './mapper.js'

const fixture = (name: string): unknown[] =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as unknown)

function replay(name: string, setup: (m: ClaudeMapper) => void = () => {}): EngineEvent[] {
  const mapper = new ClaudeMapper()
  setup(mapper)
  return fixture(name).flatMap((line) => mapper.handle(line))
}
const text = (events: EngineEvent[]) => events.map((e) => (e.type === 'text_delta' ? e.text : '')).join('')

const base: EngineInput = {
  runId: 'r', conversationId: null, followUp: false, sessionId: null, prompt: 'hi', cordRules: '', rulesUpdated: false, cordInstructions: '', handoff: null, customInstructions: '', memory: '', workspaceRecord: '',
  model: 'opus', effort: null, folders: [], allowedTools: [], approvalMode: 'manual', mcp: null
}

describe('replaying Claude Code 2.1.347', () => {
  it('streams a text reply and ends normally', () => {
    const events = replay('text.jsonl')
    expect(text(events)).toContain('Cord')
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
    expect(events.some((e) => e.type === 'usage')).toBe(true)
  })

  it('a resumed turn also ends normally', () => {
    const events = replay('resume.jsonl')
    expect(text(events)).toContain('Cord')
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it('turns a file write into an approval request and pairs each tool start with its end', () => {
    const events = replay('approval-deny.jsonl')
    const ask = events.find((e) => e.type === 'approval_request')
    expect(ask).toMatchObject({ request: { kind: 'file_change', command: null } })
    expect(ask?.type === 'approval_request' && ask.request.paths[0]).toMatch(/a\.txt$/)
    const started = events.filter((e) => e.type === 'tool_start').map((e) => (e.type === 'tool_start' ? e.toolCallId : ''))
    const ended = events.filter((e) => e.type === 'tool_end').map((e) => (e.type === 'tool_end' ? e.toolCallId : ''))
    expect(started.length).toBeGreaterThan(0)
    expect(ended).toEqual(expect.arrayContaining(started))
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it('a finished plan is its own kind of approval and shows the whole plan, not an internal name', () => {
    const events = replay('plan-deny.jsonl')
    const ask = events.find((e) => e.type === 'approval_request')
    expect(ask).toMatchObject({ request: { kind: 'plan', paths: [], command: null } })
    const summary = ask?.type === 'approval_request' ? ask.request.summary : ''
    expect(summary).toContain('用户要把 报价.csv 中最便宜的场地写进 结论.md')
    expect(summary).not.toContain('ExitPlanMode')
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it('previews an edit when asked and reports the same change afterwards, with a break between the two parts of the reply', () => {
    const files = new Map<string, string>()
    const rows = Array.from({ length: 24 }, (_, i) => `第 ${i + 1} 条`)
    rows[2] = '租金：16000 元'
    rows[20] = '退款：待确认'
    files.set('对比.md', rows.join('\n') + '\n')
    files.set('说明.md', '# 说明\n\n推荐场地 A\n')
    const name = (path: string) => path.slice(path.lastIndexOf('/') + 1)
    const mapper = new ClaudeMapper({ cwd: '/w', read: (path) => files.get(name(path)) ?? null })
    const events: EngineEvent[] = []
    for (const line of fixture('edit.jsonl')) {
      events.push(...mapper.handle(line))
      const done = (line as { tool_use_result?: { oldString?: string; newString?: string } }).tool_use_result
      if (done?.oldString) files.set('对比.md', files.get('对比.md')!.replace(done.oldString, done.newString!))
    }
    const asked = events.flatMap((e) => (e.type === 'approval_request' ? e.request.changes ?? [] : []))
    const done = events.flatMap((e) => (e.type === 'file_changes' ? e.changes : []))
    expect(done.map((c) => [name(c.path), c.kind, c.added, c.removed])).toEqual([
      ['对比.md', 'edit', 1, 1], ['对比.md', 'edit', 1, 1], ['说明.md', 'edit', 1, 1], ['理由.md', 'add', 2, 0]
    ])
    expect(done[0]!.lines).toEqual([' 第 1 条', ' 第 2 条', '-租金：16000 元', '+租金：15500 元', ' 第 4 条', ' 第 5 条', ' 第 6 条'])
    expect(asked).toEqual(done)
    expect(text(events)).toMatch(/[^\n]\n\n[^\n]/)
  })

  it("shows only the replaced text when the file can't be read, and doesn't count a failed edit", () => {
    const ask = (tool_name: string, input: object) => {
      const [e] = new ClaudeMapper({ cwd: '/w', read: () => null }).handle({ type: 'control_request', request_id: '1', request: { subtype: 'can_use_tool', tool_name, input } })
      return e?.type === 'approval_request' ? e.request.changes : undefined
    }
    expect(ask('Edit', { file_path: 'a.md', old_string: 'old', new_string: 'new' })).toEqual([{ path: '/w/a.md', from: null, kind: 'edit', lines: ['-old', '+new'], omitted: 0, added: 1, removed: 1 }])
    const unreadable = new ClaudeMapper({ cwd: '/w', read: () => undefined })
    const [write] = unreadable.handle({ type: 'control_request', request_id: '1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/w/a.csv', content: 'new' } } })
    expect(write).toMatchObject({ type: 'approval_request', request: { kind: 'file_change', paths: ['/w/a.csv'] } })
    expect(write).not.toHaveProperty('request.changes')
    expect(ask('Write', { file_path: 'a.md', content: 'new' })).toMatchObject([{ kind: 'add' }])
    expect(ask('NotebookEdit', { notebook_path: '/w/a.ipynb', new_source: 'x' })).toBeUndefined()
    expect(ask('Bash', { command: 'rm a' })).toBeUndefined()
    const failed = new ClaudeMapper().handle({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true }] }, tool_use_result: 'Error: String to replace not found' })
    expect(failed).toEqual([{ type: 'tool_end', toolCallId: 't', ok: false }])
    expect(replay('approval-deny.jsonl').some((e) => e.type === 'file_changes')).toBe(false)
  })

  it('works out the real change for deleted lines, new files made by Edit, ~ paths, tabs and very large files', () => {
    const done = (result: object) => {
      const [e] = new ClaudeMapper({ cwd: '/w', read: () => null }).handle({ type: 'user', message: { content: [] }, tool_use_result: result }).slice(-1)
      return e?.type === 'file_changes' ? e.changes[0] : undefined
    }
    const patch = (...lines: string[]) => [{ lines }]
    const [ask] = new ClaudeMapper({ cwd: '/w', read: () => 'one\ntwo\nthree\n' }).handle({ type: 'control_request', request_id: '1', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { file_path: 'a.md', old_string: 'two', new_string: '' } } })
    expect(ask).toMatchObject({ request: { changes: [{ lines: [' one', '-two', ' three'], added: 0, removed: 1 }] } })
    expect(done({ filePath: 'n.md', oldString: '', newString: 'first\n', originalFile: null, structuredPatch: patch('+first') })).toMatchObject({ path: '/w/n.md', kind: 'add', lines: ['+first'] })
    expect(done({ type: 'create', filePath: '~/x.md', content: 'x\n', originalFile: null, structuredPatch: [] })).toMatchObject({ path: join(homedir(), 'x.md'), kind: 'add' })
    expect(done({ filePath: '/w/t', oldString: '\tfoo', newString: '  foo', originalFile: '\tfoo\n\tbar\n', structuredPatch: patch('-  foo', '+  foo', '   bar') })!.lines).toEqual(['-\tfoo', '+  foo', ' \tbar'])
    expect(done({ type: 'update', filePath: '/w/large.csv', content: 'x\n', originalFile: null, structuredPatch: [] })).toMatchObject({ path: '/w/large.csv', kind: 'edit', lines: ['…'], added: 0, removed: 0 })
    expect(done({ type: 'update', filePath: '/w/a.md', content: 'x\n', originalFile: 'x\n', structuredPatch: [] })).toBeUndefined()
  })

  it("lists files changed by a sub-agent from its request, since its result doesn't include the change", () => {
    const disk = new Map([['/w/s.md', 'one\ntwo\n']])
    const mapper = new ClaudeMapper({ cwd: '/w', read: (path) => disk.get(path) ?? null })
    const use = (id: string, name: string, input: object) => mapper.handle({ type: 'assistant', parent_tool_use_id: 'p', message: { content: [{ type: 'tool_use', id, name, input }] } })
    const end = (id: string, is_error = false) =>
      mapper.handle({ type: 'user', parent_tool_use_id: 'p', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error }] } }).flatMap((e) => (e.type === 'file_changes' ? e.changes.map((c) => [c.path, c.kind, ...c.lines]) : []))
    use('1', 'Edit', { file_path: 's.md', old_string: 'two', new_string: 'second' })
    expect(end('1')).toEqual([['/w/s.md', 'edit', ' one', '-two', '+second']])
    use('2', 'Write', { file_path: '/w/n.md', content: 'new\n' })
    expect(end('2')).toEqual([['/w/n.md', 'add', '+new']])
    use('3', 'Write', { file_path: '/w/s.md', content: 'one\ntwo\n' })
    expect(end('3')).toEqual([['/w/s.md', 'edit', '…']])
    use('4', 'Edit', { file_path: 's.md', old_string: 'missing', new_string: 'x' })
    expect(end('4', true)).toEqual([])
    use('5', 'Read', { file_path: 's.md' })
    expect(end('5')).toEqual([])
  })

  it('if a turn stops before the result arrives, lists only edits that match what is on disk', () => {
    const start = (disk: Map<string, string>) => {
      const m = new ClaudeMapper({ cwd: '/w', read: (p) => disk.get(p) ?? null })
      const use = (id: string, name: string, input: object, parent: string | null) =>
        m.handle({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } })
      use('1', 'Write', { file_path: '/w/2.md', content: '2\n' }, 'agent')
      use('2', 'Edit', { file_path: '/w/notes.md', old_string: 'Choose A', new_string: 'Choose B' }, null)
      use('3', 'Write', { file_path: '/w/3.md', content: '3\n' }, 'agent')
      use('4', 'Write', { file_path: '/w/changed-by-someone.md', content: 'written by the agent' }, null)
      return m
    }
    const listed = (events: EngineEvent[]) => events.flatMap((e) => (e.type === 'file_changes' ? e.changes.map((c) => [c.path, c.kind, c.added, c.removed]) : []))
    const both = [['/w/2.md', 'add', 1, 0], ['/w/notes.md', 'edit', 1, 1]]
    const land = (disk: Map<string, string>) => disk.set('/w/2.md', '2\n').set('/w/notes.md', '# Notes\nChoose B\n').set('/w/changed-by-someone.md', 'written by the user')
    const fresh = () => new Map([['/w/notes.md', '# Notes\nChoose A\n']])

    let disk = fresh()
    const stopped = start(disk)
    stopped.stopRequested = true
    land(disk)
    const end = stopped.exited('')
    expect(listed(end)).toEqual(both)
    expect(end.at(-1)).toEqual({ type: 'turn_end', reason: 'stopped' })

    disk = fresh()
    const failed = start(disk)
    land(disk)
    const error = failed.handle({ type: 'result', subtype: 'success', is_error: true, result: 'usage limit reached' })
    expect(listed(error)).toEqual(both)
    expect(error.at(-1)).toMatchObject({ type: 'error', kind: 'quota_exhausted' })

    disk = fresh()
    const crashed = start(disk)
    land(disk)
    expect(listed(crashed.exited(''))).toEqual(both)
  })

  it('a recorded turn with two background sub-agents ends only after both finish and report back', () => {
    const mapper = new ClaudeMapper({ cwd: '<DIR>', read: () => null })
    const lines = fixture('helpers.jsonl') as { type: string }[]
    const ends: number[] = []
    const events = lines.flatMap((line, i) => {
      const out = mapper.handle(line)
      if (out.some((e) => e.type === 'turn_end')) ends.push(i)
      return out
    })
    expect(lines.filter((l) => l.type === 'result')).toHaveLength(3)
    expect(ends).toEqual([lines.length - 1])
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
    expect(events.flatMap((e) => (e.type === 'file_changes' ? e.changes.map((c) => [c.path.split('/').at(-1), c.kind]) : [])).sort()).toEqual([['乙.md', 'add'], ['甲.md', 'add']])
    expect(text(events)).toMatch(/^已派出[\s\S]*乙[\s\S]*甲[\s\S]*两个子智能体都已结束。/)
    const used = lines.flatMap((l) => (l.type === 'result' ? [(l as unknown as { usage: { output_tokens: number } }).usage.output_tokens] : []))
    expect(events.filter((e) => e.type === 'usage').at(-1)).toMatchObject({ outputTokens: used.reduce((a, b) => a + b, 0) })
  })

  it('ends right after the main reply when the sub-agent finished first', () => {
    const events = replay('helper-early.jsonl')
    expect(events.filter((e) => e.type === 'turn_end')).toEqual([{ type: 'turn_end', reason: 'completed' }])
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it("a recorded background command doesn't keep the turn open", () => {
    const mapper = new ClaudeMapper()
    const lines = fixture('background-command.jsonl') as { type: string }[]
    const end = lines.findIndex((line) => mapper.handle(line).some((e) => e.type === 'turn_end'))
    expect(lines.slice(0, end).filter((l) => l.type === 'result')).toHaveLength(1)
  })

  it('idle and result can arrive in either order, and older versions end at the result', () => {
    const say = (state: string) => ({ type: 'system', subtype: 'session_state_changed', state })
    const done = { type: 'result', subtype: 'success' }
    const ends = (list: object[]) => {
      const m = new ClaudeMapper()
      return list.map((x) => m.handle(x).some((e) => e.type === 'turn_end'))
    }
    expect(ends([say('running'), done, say('idle'), say('idle')])).toEqual([false, false, true, false])
    expect(ends([say('running'), say('idle'), done])).toEqual([false, false, true])
    expect(ends([done])).toEqual([true])
    const m = new ClaudeMapper()
    for (const x of [say('running'), done]) m.handle(x)
    expect(m.exited('')).toEqual([{ type: 'turn_end', reason: 'completed' }])
  })

  it('an interrupted result after Stop counts as stopped, not failed', () => {
    const m = new ClaudeMapper()
    m.stopRequested = true
    expect(fixture('stop.jsonl').flatMap((line) => m.handle(line)).some((e) => e.type === 'turn_end' || e.type === 'error')).toBe(false)
    expect(m.exited('')).toEqual([{ type: 'turn_end', reason: 'stopped' }])
    expect(replay('stop.jsonl').at(-1)).toMatchObject({ type: 'error' })
  })

  it('exiting without a result counts as stopped after Stop, and as an error otherwise', () => {
    const a = new ClaudeMapper()
    a.stopRequested = true
    expect(a.exited('')).toEqual([{ type: 'turn_end', reason: 'stopped' }])
    expect(new ClaudeMapper().exited('')).toMatchObject([{ type: 'error', kind: 'crashed' }])
  })
})

describe('resuming a Claude Code conversation that is gone', () => {
  it('a recorded resume of a deleted conversation reports only that it is gone', () => {
    expect(replay('session-lost.jsonl')).toEqual([{ type: 'session_lost' }])
  })

  it('still recognizes it when Claude Code says so only as it exits', () => {
    expect(new ClaudeMapper().exited('No conversation found with session ID: 11111111-2222-4333-8444-555555555555\n')).toEqual([{ type: 'session_lost' }])
  })

  it('counts as stopped if the user had already clicked Stop', () => {
    const m = new ClaudeMapper()
    m.stopRequested = true
    expect(fixture('session-lost.jsonl').flatMap((line) => m.handle(line)).some((e) => e.type === 'session_lost')).toBe(false)
    expect(m.exited('No conversation found with session ID: x')).toEqual([{ type: 'turn_end', reason: 'stopped' }])
  })

  it('a reply that merely quotes the message ends normally', () => {
    const said = { type: 'result', subtype: 'success', is_error: false, result: 'It printed: No conversation found with session ID: x', usage: {} }
    expect(new ClaudeMapper().handle(said).at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })
})

it('says when Claude Code has compacted the conversation, and carries on with the turn', () => {
  const m = new ClaudeMapper()
  const lines = [
    { type: 'system', subtype: 'status', status: 'compacting', session_id: 's' },
    { type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: 's' },
    { type: 'system', subtype: 'compact_boundary', session_id: 's', compact_metadata: { trigger: 'auto', pre_tokens: 3311, post_tokens: 1085 } }
  ]
  expect(lines.flatMap((l) => m.handle(l))).toEqual([{ type: 'compacted' }])
  expect(m.finished).toBe(false)
})

describe('Claude Code launch arguments', () => {
  it("follows the user's own setup, with plugins, skills, hooks, MCP servers and the default tools", () => {
    const args = claudeArgs({ ...base, folders: ['/a'], mcp: { url: 'http://127.0.0.1:5/mcp', token: 'tok' } }, 's1', false)
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('user,project,local')
    for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--tools', '--bare', '--safe-mode']) expect(args).not.toContain(flag)
    expect(args).toEqual(expect.arrayContaining(['--permission-prompt-tool', 'stdio']))
    expect(args.slice(-2)).toEqual(['--session-id', 's1'])
  })

  it("turns off only Claude Code's own memory and still reads the user's CLAUDE.md", () => {
    const args = claudeArgs(base, 's1', false)
    expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}')).toEqual({ autoMemoryEnabled: false })
    expect(args.join(' ')).not.toContain('claudeMdExcludes')
    expect(CLAUDE_MEMORY_ENV).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' })
  })

  it('always allows web access and removes no tools', () => {
    const conv = { ...base, folders: ['/a'], mcp: { url: 'http://127.0.0.1:5/mcp', token: 'tok' } }
    expect(claudeArgs(conv, 's1', false)).not.toContain('--disallowedTools')
  })

  it('background work runs without user settings, other MCP servers, skills or tools', () => {
    const args = claudeArgs(base, 's1', false)
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('project,local')
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--disable-slash-commands']))
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).not.toContain('--disallowedTools')
  })

  it('puts the fixed rules in the system prompt, and leaves it alone when there are none', () => {
    const args = claudeArgs({ ...base, cordRules: 'Do only what the user asks.', folders: ['/a'] }, 's1', true)
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe('Do only what the user asks.')
    expect(claudeArgs(base, 's1', false)).not.toContain('--append-system-prompt')
  })

  it("reads the MCP token from the environment and lets Cord's own tools run without asking or looking them up first", () => {
    expect(claudeArgs(base, 's1', false)).not.toContain('--allowedTools')
    const args = claudeArgs({ ...base, mcp: { url: 'http://127.0.0.1:5/mcp', token: 'tok' } }, 's1', false)
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__cord')
    const config = args[args.indexOf('--mcp-config') + 1] ?? ''
    expect(config).toContain('${CORD_TOKEN}')
    expect(config).not.toContain('tok"')
    expect(JSON.parse(config)).toMatchObject({ mcpServers: { cord: { alwaysLoad: true } } })
  })

  it("leaves file access and commands to Claude Code's own rules, with no extra sandbox", () => {
    const args = claudeArgs({ ...base, folders: ['/a'], allowedTools: ['web_search'] }, 's1', false)
    expect(args).not.toContain('--restricted')
  })

  it('resumes with --resume and passes effort and extra folders', () => {
    const args = claudeArgs({ ...base, sessionId: 's1', effort: 'high', folders: ['/a', '/b'] }, 's1', true)
    expect(args.slice(-2)).toEqual(['--resume', 's1'])
    expect(args[args.indexOf('--effort') + 1]).toBe('high')
    expect(args[args.indexOf('--add-dir') + 1]).toBe('/b')
  })
})

describe('Claude Code usage and errors', () => {
  it('rate_limit_event uses fractions from 0 to 1 and seconds', () => {
    expect(quotaFromClaude({ five_hour: { utilization: 0.48, resetsAt: 100 }, seven_day: { utilization: 0.79, resetsAt: 200 } })).toEqual([
      { kind: 'five_hour', usedPercent: 48, resetsAt: 100000 },
      { kind: 'weekly', usedPercent: 79, resetsAt: 200000 }
    ])
  })

  it('get_usage uses percentages and date strings', () => {
    expect(quotaFromUsage({ five_hour: { utilization: 51, utilization_precise: 50.2, resets_at: '2026-12-16T00:20:00Z' } })).toEqual([
      { kind: 'five_hour', usedPercent: 50.2, resetsAt: Date.parse('2026-12-16T00:20:00Z') }
    ])
  })

  it.each([
    ['Not logged in · Please run /login', 'not_logged_in'],
    ["You've hit your limit · resets 3pm", 'quota_exhausted'],
    ['Prompt is too long', 'context_too_long'],
    ['getaddrinfo ENOTFOUND api.anthropic.com', 'network'],
    ['API Error: 529 Overloaded', 'provider_error'],
    ['prompt is too long: 214012 tokens > 200000 maximum', 'context_too_long'],
    ['API Error: 500 Internal server error (request id: req_4401)', 'provider_error'],
    ['API Error: 401 Invalid bearer token', 'not_logged_in'],
    ['Request failed with status code 401', 'not_logged_in'],
    ['HTTP 401', 'not_logged_in']
  ] as const)('%s → %s', (message, kind) => {
    expect(classifyClaudeError(message, null)).toBe(kind)
  })

  it("goes by the status code first, and by the text when a code like 400 doesn't explain it", () => {
    expect(classifyClaudeError('', 401)).toBe('not_logged_in')
    expect(classifyClaudeError('Please run /login', 429)).toBe('quota_exhausted')
    expect(classifyClaudeError('network quota service failed', 503)).toBe('provider_error')
    expect(classifyClaudeError('prompt is too long: 214012 tokens > 200000 maximum', 400)).toBe('context_too_long')
  })
})

describe('checking Claude Code', () => {
  it('asks for the version and sign-in status at the same time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cord-claude-'))
    const binary = join(dir, 'claude')
    writeFileSync(
      binary,
      `#!/bin/sh
if [ "$1" = --version ]; then
  i=0; while [ ! -e '${dir}/auth' ]; do i=$((i+1)); [ $i -gt 100 ] && exit 1; sleep 0.05; done
  echo '2.1.347 (Claude Code)'
else touch '${dir}/auth'; echo '{"loggedIn":true,"subscriptionType":"max","email":"a@b.com"}'; fi
`,
      { mode: 0o755 }
    )
    const pids = { add() {}, remove() {} } as unknown as PidRegistry
    try {
      expect(await createClaudeDriver({ dataDir: dir, pids, binary }).status()).toEqual({ engine: 'claude_code', installed: true, version: '2.1.347', loggedIn: true, plan: 'max' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15000)
})

describe('Claude Code effort levels', () => {
  it('each model has its own levels and default, and some have none', () => {
    const opus = claudeModel({ value: 'opus', displayName: 'Opus 5.5', supportedEffortLevels: ['low', 'medium', 'high'] }, 'medium')
    expect(opus).toMatchObject({ id: 'opus', label: 'Opus 5.5', defaultEffort: 'medium' })
    expect(opus.efforts?.map((e) => e.id)).toEqual(['low', 'medium', 'high'])
    expect(claudeModel({ value: 'old' }, null)).toMatchObject({ efforts: [], defaultEffort: null })
  })

  it('asks each model for its real default, since a successful switch returns nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cord-claude-'))
    const binary = join(dir, 'claude')
    writeFileSync(
      binary,
      `#!/bin/sh
model=big
while read -r line; do
  id=$(printf '%s' "$line" | sed 's/.*"request_id":"\\([^"]*\\)".*/\\1/')
  body=''
  case "$line" in
    *'"initialize"'*) body=',"response":{"models":[{"value":"default","resolvedModel":"big-1"},{"value":"big","resolvedModel":"big-1","supportedEffortLevels":["low","medium"]},{"value":"old","resolvedModel":"old-1","supportedEffortLevels":["low","high"]},{"value":"plain","resolvedModel":"plain-1"}]}' ;;
    *'"model":"big"'*) model=big ;;
    *'"model":"old"'*) model=old ;;
    *'"get_settings"'*) [ $model = big ] && effort=medium || effort=high; body=",\\"response\\":{\\"applied\\":{\\"model\\":\\"$model-1\\",\\"effort\\":\\"$effort\\"}}" ;;
  esac
  printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s"%s}}\\n' "$id" "$body"
done
`,
      { mode: 0o755 }
    )
    const pids = { add() {}, remove() {} } as unknown as PidRegistry
    try {
      const driver = createClaudeDriver({ dataDir: dir, pids, binary })
      renameSync(binary, binary + '.off')
      await expect(driver.capabilities()).rejects.toThrow()
      renameSync(binary + '.off', binary)
      const caps = await driver.capabilities()
      expect(caps.defaultModel).toBe('big')
      expect(caps.models.map((m) => [m.id, m.defaultEffort])).toEqual([['big', 'medium'], ['old', 'high'], ['plain', null]])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('background sub-agents can still ask after the main reply, and the turn ends once Claude Code is idle', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cord-claude-'))
    const binary = join(dir, 'claude')
    const log = join(dir, 'answers.jsonl')
    const say = (m: object) => `echo '${JSON.stringify(m)}'`
    const state = (state: string) => say({ type: 'system', subtype: 'session_state_changed', state })
    writeFileSync(
      binary,
      ['#!/bin/sh', '[ "$CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS$CLAUDE_CODE_BG_TASKS_REPORT_RUNNING" = 11 ] || exit 1', 'read -r line', state('running'), say({ type: 'result', subtype: 'success' }),
        say({ type: 'control_request', request_id: 'a', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'x.md', content: 'new' } } }),
        `read -r line; printf '%s\\n' "$line" >> '${log}'`,
        state('idle'), 'cat > /dev/null'].join('\n'),
      { mode: 0o755 }
    )
    const pids = { add() {}, remove() {} } as unknown as PidRegistry
    try {
      const run = createClaudeDriver({ dataDir: dir, pids, binary }).start(base)
      const seen: string[] = []
      for await (const e of run.events) {
        if (e.type === 'usage' || e.type === 'session') continue
        seen.push(e.type === 'turn_end' ? e.reason : e.type)
        if (e.type === 'approval_request') await run.respondApproval(e.request.requestId, 'approve')
      }
      expect(seen).toEqual(['approval_request', 'completed'])
      expect(readFileSync(log, 'utf8')).toContain('"behavior":"allow"')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15000)

  it('answers its own tools and choice forms itself, and passes everything else to the user', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cord-claude-'))
    const binary = join(dir, 'claude')
    const log = join(dir, 'answers.jsonl')
    const ask = (id: string, tool_name: string, input: object) =>
      `echo '${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name, input } })}'\nread -r line; printf '%s\\n' "$line" >> '${log}'`
    writeFileSync(
      binary,
      ['#!/bin/sh', 'read -r line',
        ask('a', 'mcp__cord__update_progress', { text: 'progress' }),
        ask('b', 'AskUserQuestion', { questions: [] }),
        ask('c', 'mcp__cordova__run', { x: 1 }),
        ask('d', 'Bash', { command: 'ls' }),
        `echo '{"type":"result","subtype":"success"}'`].join('\n'),
      { mode: 0o755 }
    )
    const pids = { add() {}, remove() {} } as unknown as PidRegistry
    try {
      const run = createClaudeDriver({ dataDir: dir, pids, binary }).start({ ...base, approvalMode: 'plan' })
      const asked: string[] = []
      for await (const e of run.events) {
        if (e.type !== 'approval_request') continue
        asked.push(e.request.summary + (e.request.again ? ' (asked again)' : ''))
        await run.respondApproval(e.request.requestId, 'approve')
      }
      expect(asked).toEqual(['mcp__cordova__run', 'ls (asked again)'])
      const answers = readFileSync(log, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { response: { request_id: string; response: object } }).response)
      expect(answers).toEqual([
        { subtype: 'success', request_id: 'a', response: { behavior: 'allow', updatedInput: { text: 'progress' } } },
        { subtype: 'success', request_id: 'b', response: { behavior: 'deny', message: expect.stringContaining('plain text') } },
        { subtype: 'success', request_id: 'c', response: { behavior: 'allow', updatedInput: { x: 1 } } },
        { subtype: 'success', request_id: 'd', response: { behavior: 'allow', updatedInput: { command: 'ls' } } }
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15000)

  it('changing the mode mid-turn applies to later requests once accepted, but "Plan only" waits for the next message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cord-claude-'))
    const binary = join(dir, 'claude')
    const log = join(dir, 'got.jsonl')
    const ask = (id: string) => `echo '${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: id } } })}'`
    const read = `read -r line; printf '%s\\n' "$line" >> '${log}'`
    const reply = (subtype: string) => `${read}; id=$(printf '%s' "$line" | sed 's/.*"request_id":"\\([^"]*\\)".*/\\1/'); printf '{"type":"control_response","response":{"subtype":"${subtype}","request_id":"%s"}}\\n' "$id"`
    writeFileSync(binary, ['#!/bin/sh', 'read -r line', ask('a'), reply('success'), read, ask('b'), reply('error'), read, ask('c'), read, ask('d'), read, `echo '{"type":"result","subtype":"success"}'`].join('\n'), { mode: 0o755 })
    const pids = { add() {}, remove() {} } as unknown as PidRegistry
    try {
      const run = createClaudeDriver({ dataDir: dir, pids, binary }).start({ ...base, approvalMode: 'manual' })
      const picks: Record<string, string> = { a: 'acceptEdits', b: 'auto', c: 'plan' }
      const asked: string[] = []
      for await (const e of run.events) {
        if (e.type !== 'approval_request') continue
        asked.push(`${e.request.requestId} ${e.request.approvalMode}`)
        const pick = picks[e.request.requestId]
        if (pick) run.setApprovalMode(pick)
        await run.respondApproval(e.request.requestId, 'approve')
      }
      expect(asked).toEqual(['a manual', 'b acceptEdits', 'c acceptEdits', 'd acceptEdits'])
      const sent = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; request?: unknown })
      expect(sent.filter((m) => m.type === 'control_request').map((m) => m.request)).toEqual([
        { subtype: 'set_permission_mode', mode: 'acceptEdits' },
        { subtype: 'set_permission_mode', mode: 'auto' }
      ])
      run.setApprovalMode('manual')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15000)
})
