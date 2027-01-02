// The recordings are of conversations in Chinese, so the text they are checked against is too.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EngineEvent, EngineInput } from '../../contracts/engine.js'
import { codexConfig } from './connection.js'
import { codexModel, codexDeveloperInstructions, codexPrompt, codexThreadConfig, codexTurnSettings, codexWorkspaceWrite } from './driver.js'
import { approvalFromCodex, CODEX_APPROVAL_METHODS, classifyCodexError, classifyCodexRequestError, CodexMapper, codexApprovalResult, isApprovalElicitation, quotaFromCodex } from './mapper.js'

type Line = { method: string; params: Record<string, unknown>; id?: number }
const fixture = (name: string): Line[] =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Line)

function replay(name: string, setup: (m: CodexMapper) => void = () => {}) {
  const lines = fixture(name)
  const mapper = new CodexMapper(String(lines[0]?.params.threadId))
  setup(mapper)
  const events: EngineEvent[] = []
  for (const line of lines) {
    if (line.id !== undefined && CODEX_APPROVAL_METHODS.has(line.method)) {
      events.push({ type: 'approval_request', request: mapper.approval(String(line.id), line.method, line.params) })
    } else events.push(...mapper.notification(line.method, line.params))
  }
  return [...events, ...mapper.close()]
}
const text = (events: EngineEvent[]) => events.map((e) => (e.type === 'text_delta' ? e.text : '')).join('')

describe('replaying codex-cli 0.177.4', () => {
  it('streams a text reply and ends normally', () => {
    const events = replay('text.jsonl')
    expect(text(events)).toContain('Cord')
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it('a turn resumed on another connection also ends normally', () => {
    const events = replay('resume.jsonl')
    expect(text(events)).toContain('Cord')
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it('asks before writing outside the working folder, and a declined command counts as failed', () => {
    const events = replay('approval-deny.jsonl')
    const ask = events.find((e) => e.type === 'approval_request')
    expect(ask).toMatchObject({ request: { kind: 'command' } })
    expect(ask?.type === 'approval_request' && ask.request.command).toContain('b.txt')
    const end = events.filter((e) => e.type === 'tool_end')
    expect(end.some((e) => e.type === 'tool_end' && !e.ok)).toBe(true)
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it('read-only mode asks before writing a file', () => {
    const events = replay('readonly-deny.jsonl')
    expect(events.some((e) => e.type === 'approval_request')).toBe(true)
  })

  it('says which files will change and how, then reports edits, new, deleted and renamed files', () => {
    const events = replay('edit.jsonl')
    const name = (path: string | null) => path && path.slice(path.lastIndexOf('/') + 1)
    const ask = events.find((e) => e.type === 'approval_request')
    const request = ask?.type === 'approval_request' ? ask.request : null
    expect(request?.kind).toBe('file_change')
    expect(request?.paths.map(name)).toEqual(['对比.md', '旧稿.md', '理由.md', '定稿.md'])
    const done = events.flatMap((e) => (e.type === 'file_changes' ? e.changes : []))
    expect(request?.changes).toEqual(done)
    expect(done.map((c) => [name(c.path), name(c.from), c.kind, c.added, c.removed])).toEqual([
      ['对比.md', null, 'edit', 2, 2], ['旧稿.md', null, 'delete', 0, 2], ['理由.md', null, 'add', 2, 0], ['定稿.md', '草稿.md', 'edit', 1, 1]
    ])
    expect(done[0]!.lines).toEqual([' 第 2 条', '-租金：16000 元', '+租金：15500 元', ' 第 4 条', '…', ' 第 20 条', '-退款：待确认', '+退款：提前 14 天退 50%', ' 第 22 条'])
    expect(done[3]!.lines).toEqual([' 草稿第一行', '-草稿第二行', '+定稿第二行', ' 草稿第三行'])
  })

  it("declined or failed edits don't count, and a request without a change stays as it is", () => {
    const item = { id: 'c1', type: 'fileChange', changes: [{ path: '/w/a.md', kind: { type: 'add' }, diff: 'one\n' }] }
    const m = new CodexMapper('t', { cwd: '/w', read: () => null })
    m.notification('item/started', { item: { ...item, status: 'inProgress' } })
    expect(m.approval('1', 'item/fileChange/requestApproval', { itemId: 'c1', reason: null, grantRoot: null }).changes).toHaveLength(1)
    expect(m.notification('item/completed', { item: { ...item, status: 'declined' } })).toEqual([{ type: 'tool_end', toolCallId: 'c1', ok: false }])
    expect(m.approval('2', 'item/fileChange/requestApproval', { itemId: 'c1', reason: 'needs to write outside', grantRoot: '/x' })).toEqual({ requestId: '2', kind: 'file_change', summary: 'needs to write outside', paths: ['/x'], command: null })
  })

  it("turns the agent's plan into steps and leaves a blank line between parts of a reply", () => {
    const m = new CodexMapper('t', { cwd: '/w', read: () => null })
    expect(m.notification('turn/plan/updated', { plan: [{ step: 'Check', status: 'completed' }, { step: ' Correct ', status: 'inProgress' }, { step: 'Write', status: 'pending' }] })).toEqual([
      { type: 'steps', steps: [{ text: 'Check', status: 'done' }, { text: 'Correct', status: 'in_progress' }, { text: 'Write', status: 'pending' }] }
    ])
    const say = (itemId: string, delta: string) => m.notification('item/agentMessage/delta', { itemId, delta })
    expect(text([...say('a', 'Checking first'), ...say('a', '.'), ...say('b', 'All '), ...say('b', 'done.')])).toBe('Checking first.\n\nAll done.')
  })

  it('an interrupted turn after Stop counts as stopped', () => {
    expect(replay('stop.jsonl', (m) => (m.stopRequested = true)).at(-1)).toEqual({ type: 'turn_end', reason: 'stopped' })
    expect(replay('stop.jsonl').at(-1)).toMatchObject({ type: 'error', kind: 'crashed' })
  })

  it('a lost connection counts as a crash, or as stopped after Stop', () => {
    expect(new CodexMapper('t').connectionLost('x')).toMatchObject([{ type: 'error', kind: 'crashed' }])
    const m = new CodexMapper('t')
    m.stopRequested = true
    expect(m.connectionLost('x')).toEqual([{ type: 'turn_end', reason: 'stopped' }])
  })
})

describe('Codex settings', () => {
  it("every mode asks the user or the automatic reviewer, inside Codex's own sandbox", () => {
    expect(codexTurnSettings('read_only', ['/a'])).toEqual({
      thread: { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only' },
      turn: { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly' } }
    })
    expect(codexTurnSettings('ask', ['/a', '/b'])).toEqual({
      thread: { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write' },
      turn: { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/b'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } }
    })
    expect(codexTurnSettings('auto_review').thread).toMatchObject({ approvalsReviewer: 'auto_review' })
    expect(codexTurnSettings('never')).toEqual(codexTurnSettings('ask'))
  })

  it('"Approve for me" follows the user\'s Codex settings for network access and extra folders; the other modes don\'t', () => {
    const own = codexWorkspaceWrite({ sandbox_mode: 'workspace-write', sandbox_workspace_write: { network_access: true, writable_roots: ['/c'], exclude_slash_tmp: true, exclude_tmpdir_env_var: false } })
    expect(codexTurnSettings('auto_review', ['/a', '/b'], own).turn).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/b', '/c'], networkAccess: true, excludeSlashTmp: true, excludeTmpdirEnvVar: false }
    })
    expect(codexTurnSettings('ask', ['/a', '/b'], own)).toEqual(codexTurnSettings('ask', ['/a', '/b']))
    expect(codexTurnSettings('read_only', ['/a'], own)).toEqual(codexTurnSettings('read_only', ['/a']))
  })

  it('"Approve for me" stays offline when the setting is off, missing or unreadable, or another sandbox is chosen', () => {
    const network = (config: unknown) => (codexTurnSettings('auto_review', ['/a'], codexWorkspaceWrite(config)).turn.sandboxPolicy as { networkAccess: boolean }).networkAccess
    expect(network({ sandbox_mode: null, sandbox_workspace_write: { network_access: true } })).toBe(true)
    expect(network({ sandbox_mode: 'workspace-write', sandbox_workspace_write: { network_access: false } })).toBe(false)
    expect(network({ sandbox_mode: 'workspace-write', sandbox_workspace_write: null })).toBe(false)
    expect(network({ sandbox_mode: 'read-only', sandbox_workspace_write: { network_access: true } })).toBe(false)
    expect(network({ sandbox_mode: 'danger-full-access', sandbox_workspace_write: { network_access: true } })).toBe(false)
    expect(network({ sandbox_workspace_write: { network_access: 'true' } })).toBe(false)
    expect(network(undefined)).toBe(false)
  })

  it("follows the user's own setup and turns off only Codex's own memory", () => {
    const conf = codexConfig()
    expect(conf).toContain('features.memories=false')
    expect(conf.filter((c) => c.startsWith('features.'))).toEqual(['features.memories=false'])
    expect(conf.some((c) => /node_repl|mcp_servers|skills\.|project_doc/.test(c))).toBe(false)
    expect(conf.some((c) => c.startsWith('permissions.'))).toBe(false)
  })

  it("sets up Cord's MCP server per session, with a token for each turn and no approval prompts", () => {
    expect(codexThreadConfig({ allowedTools: ['web_search'], mcp: { url: 'http://127.0.0.1:5/mcp', token: 'tok' }, folders: ['/a'] })).toEqual({
      web_search: 'live',
      'mcp_servers.cord': { url: 'http://127.0.0.1:5/mcp', http_headers: { Authorization: 'Bearer tok' }, default_tools_approval_mode: 'approve' }
    })
  })

  it('background work runs without plugins, skills, hooks, node_repl or network access', () => {
    const conf = codexThreadConfig({ allowedTools: [], mcp: null, folders: [] })
    expect(conf.web_search).toBe('disabled')
    for (const k of ['plugins', 'hooks', 'apps', 'remote_plugin', 'tool_suggest', 'computer_use', 'browser_use']) expect(conf[`features.${k}`]).toBe(false)
    expect(conf['skills.include_instructions']).toBe(false)
    expect(conf['mcp_servers.node_repl']).toEqual({ enabled: false, command: '/usr/bin/false' })
  })

  it('shows a card when a plugin asks for confirmation, and declines forms and sign-ins', () => {
    const ask = { serverName: 'figma', threadId: 't', mode: 'form', message: 'Allow figma to run create_file?', requestedSchema: { type: 'object', properties: {} } }
    expect(isApprovalElicitation(ask)).toBe(true)
    expect(isApprovalElicitation({ ...ask, requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } })).toBe(false)
    expect(isApprovalElicitation({ serverName: 'x', threadId: 't', mode: 'url', message: 'Sign in', url: 'https://example.com', elicitationId: 'e' })).toBe(false)
    expect(approvalFromCodex('7', 'mcpServer/elicitation/request', ask)).toEqual({ requestId: '7', kind: 'other', summary: 'figma: Allow figma to run create_file?', paths: [], command: null })
    expect(codexApprovalResult('mcpServer/elicitation/request', ask, true)).toEqual({ action: 'accept', content: {} })
    expect(codexApprovalResult('mcpServer/elicitation/request', ask, false)).toEqual({ action: 'decline' })
  })

  it('a "new" file that replaced an existing one counts as an edit, checked against the turn\'s diff if needed', () => {
    const disk = new Map([['/w/old.md', 'one\ntwo\n'], ['/w/fast.md', 'new\n'], ['/w/really-new.md', 'new\n']])
    const m = new CodexMapper('t', { cwd: '/w', read: (path) => disk.get(path) ?? null })
    const patch = (id: string, path: string, diff: string) => ({ item: { type: 'fileChange', id, status: 'completed', changes: [{ path, kind: { type: 'add' }, diff }] } })
    const list = (events: EngineEvent[]) => events.flatMap((e) => (e.type === 'file_changes' ? e.changes.map((c) => [c.path, c.kind, ...c.lines]) : []))
    m.notification('item/started', patch('1', 'old.md', 'newer\n'))
    const asked = m.approval('9', 'item/fileChange/requestApproval', { itemId: '1' })
    expect(asked.changes).toMatchObject([{ path: '/w/old.md', kind: 'edit', added: 1, removed: 2 }])
    disk.set('/w/old.md', 'newer\n')
    expect(list(m.notification('item/completed', patch('1', 'old.md', 'newer\n')))).toEqual([['/w/old.md', 'edit', '-one', '-two', '+newer']])

    expect(list(m.notification('item/completed', patch('2', 'fast.md', 'new\n')))).toEqual([])
    expect(list(m.notification('item/completed', patch('3', 'really-new.md', 'new\n')))).toEqual([])
    const diff = 'diff --git a/fast.md b/fast.md\nindex 1..2\n--- a/fast.md\n+++ b/fast.md\n@@ -1,1 +1,1 @@\n-original\n+new\ndiff --git a/really-new.md b/really-new.md\nnew file mode 100644\nindex 0..2\n--- /dev/null\n+++ b/really-new.md\n@@ -0,0 +1 @@\n+new\n'
    expect(list(m.notification('turn/diff/updated', { diff }))).toEqual([['/w/fast.md', 'edit', '-original', '+new'], ['/w/really-new.md', 'add', '+new']])
    expect(list(m.notification('turn/diff/updated', { diff }))).toEqual([])
    m.notification('item/completed', patch('4', 'really-new.md', 'new\n'))
    const end = m.notification('turn/completed', { turn: { status: 'completed' } })
    expect(list(end)).toEqual([['/w/really-new.md', 'add', '+new']])
    expect(end.at(-1)).toEqual({ type: 'turn_end', reason: 'completed' })
  })

  it('after a failed patch, lists only the files that really changed', () => {
    const disk = new Map([['/w/a.md', 'two\n'], ['/w/b.md', 'two\n'], ['/w/c.md', 'gone\n']])
    const m = new CodexMapper('t', { cwd: '/w', read: (path) => disk.get(path) ?? null })
    const update = (path: string) => ({ path, kind: { type: 'update', move_path: null }, diff: '@@ -1,1 +1,1 @@\n-two\n+second\n' })
    const changes = [update('a.md'), update('b.md'), { path: 'c.md', kind: { type: 'delete' }, diff: 'gone\n' }, { path: 'd.md', kind: { type: 'add' }, diff: 'new\n' }]
    m.notification('item/started', { item: { type: 'fileChange', id: '1', changes } })
    disk.set('/w/a.md', 'second\n')
    const done = m.notification('item/completed', { item: { type: 'fileChange', id: '1', status: 'declined', changes } })
    expect(done.flatMap((e) => (e.type === 'file_changes' ? e.changes.map((c) => c.path) : []))).toEqual(['/w/a.md'])
  })

  it('a recorded turn with two sub-agents names the file in each request and lists every change, but not what they say', () => {
    const lines = fixture('helper.jsonl')
    const main = String(lines[0]!.params.threadId)
    const m = new CodexMapper(main, { cwd: '/', read: (path) => (path.endsWith('a.md') ? '推荐场地 A\n' : '报价 16000\n') })
    const asked: unknown[] = []
    const events = lines.flatMap((l) => {
      const helper = l.params.threadId !== main
      if (helper) expect(m.helps(l.params.threadId)).toBe(true)
      if (l.id !== undefined) asked.push(m.approval(String(l.id), l.method, l.params).changes?.map((c) => c.lines))
      return l.id !== undefined ? [] : helper ? m.helperNotification(l.method, l.params) : m.notification(l.method, l.params)
    })
    events.push(...m.close())
    const done = events.flatMap((e) => (e.type === 'file_changes' ? e.changes.map((c) => c.lines) : []))
    expect(done).toEqual([['-报价 16000', '+报价 15500'], ['-推荐场地 A', '+推荐场地 B']])
    expect(asked).toEqual(done.map((d) => [d]))
    expect(events.filter((e) => e.type === 'turn_end')).toHaveLength(1)
    expect(text(events)).toMatch(/两个子智能体已并行完成修改/)
  })

  it("lists files changed by a sub-agent, but its messages and its own end don't count for this turn", () => {
    const m = new CodexMapper('t', { cwd: '/w', read: () => null })
    const change = { threadId: 'h', item: { type: 'fileChange', id: '1', status: 'completed', changes: [{ path: 'a.md', kind: { type: 'add' }, diff: 'new\n' }] } }
    expect(m.helperNotification('item/completed', change)).toEqual([])
    m.notification('item/completed', { threadId: 't', item: { type: 'collabAgentToolCall', id: 'c', receiverThreadIds: ['h'] } })
    expect(m.helperNotification('item/completed', change)).toMatchObject([{ type: 'file_changes', changes: [{ path: '/w/a.md', kind: 'add' }] }])
    expect(m.helperNotification('item/agentMessage/delta', { threadId: 'h', itemId: 'x', delta: 'said by the sub-agent' })).toEqual([])
    expect(m.helperNotification('turn/completed', { threadId: 'h', turn: { status: 'completed' } })).toEqual([])
    expect(m.finished).toBe(false)
  })

  it('waits for a sub-agent that outlasts the main reply, and still recognizes it in the next turn', () => {
    const helpers = new Set<string>()
    const turns = new Map([['h', 'u']])
    const files = { cwd: '/w', read: () => null }
    const m = new CodexMapper('t', files, helpers, turns)
    const ended = { threadId: 't', turn: { status: 'completed' } }
    expect(m.working).toEqual([])
    m.notification('item/completed', { threadId: 't', item: { type: 'subAgentActivity', id: 'c', kind: 'started', agentThreadId: 'h' } })
    expect(m.working).toEqual([['h', 'u']])
    expect(m.notification('turn/completed', ended)).toEqual([])
    expect([m.waiting, m.close(), m.finished]).toEqual([false, [], false])
    expect(m.helperNotification('item/completed', { threadId: 'h', item: { type: 'fileChange', id: '1', status: 'completed', changes: [{ path: 'a.md', kind: { type: 'add' }, diff: 'new\n' }] } })).toMatchObject([{ type: 'file_changes' }])
    turns.delete('h')
    expect(m.waiting).toBe(true)
    expect(m.close()).toEqual([{ type: 'turn_end', reason: 'completed' }])
    expect([m.waiting, m.finished]).toEqual([false, true])

    const next = new CodexMapper('t', files, helpers, turns)
    turns.set('h', 'u2')
    expect(next.notification('turn/completed', ended)).toEqual([])
    next.stopRequested = true
    turns.delete('h')
    expect(next.close()).toEqual([{ type: 'turn_end', reason: 'stopped' }])
    expect(new CodexMapper('t').notification('turn/completed', ended)).toEqual([{ type: 'turn_end', reason: 'completed' }])
  })

  it('asks Codex to use its own edit tool so changes can be shown, except in background work', () => {
    const input: EngineInput = {
      runId: 'r', conversationId: null, followUp: false, sessionId: null, prompt: 'Change this', cordRules: 'Rules', rulesUpdated: false, cordInstructions: 'Notes', handoff: null, customInstructions: '', memory: '', workspaceRecord: '',
      model: 'm', effort: null, folders: ['/a'], allowedTools: ['web_search'], approvalMode: 'ask', mcp: { url: 'http://127.0.0.1:5/mcp', token: 't' }
    }
    expect(codexDeveloperInstructions(input, {}).developerInstructions).toMatch(/^Rules\n[^<]*apply_patch/)
    expect(codexPrompt(input, {})).not.toMatch(/Rules|apply_patch/)
    expect(codexPrompt({ ...input, rulesUpdated: true }, {})).toMatch(/<cord_rules>\n.*\nRules\n[^<]*apply_patch/)
    const background = { ...input, cordRules: '', folders: [], allowedTools: [], mcp: null }
    expect(codexDeveloperInstructions(background, { developer_instructions: 'Mine' })).toEqual({})
    for (const config of [{}, undefined]) expect(codexPrompt(background, config)).not.toContain('apply_patch')
  })

  it("keeps the user's own developer instructions in front of Cord's rules", () => {
    const input = { cordRules: 'Rules', folders: ['/a'], mcp: null } as unknown as EngineInput
    expect(codexDeveloperInstructions(input, { developer_instructions: 'Mine' }).developerInstructions).toMatch(/^Mine\n\nRules\n/)
    for (const config of [{}, { developer_instructions: null }, { developer_instructions: ' ' }]) {
      expect(codexDeveloperInstructions(input, config).developerInstructions).toMatch(/^Rules\n/)
    }
  })

  it("says when Codex has compacted the conversation, but not when a helper's was", () => {
    const m = new CodexMapper('t', { cwd: '/', read: () => null }, new Set(['h']))
    const item = { type: 'contextCompaction', id: 'c', startedAtMs: 1, completedAtMs: 2 }
    expect(m.notification('item/started', { threadId: 't', turnId: 'u', item })).toEqual([])
    expect(m.notification('item/completed', { threadId: 't', turnId: 'u', item })).toEqual([{ type: 'compacted' }])
    expect(m.helperNotification('item/completed', { threadId: 'h', turnId: 'v', item })).toEqual([])
    expect(m.finished).toBe(false)
  })

  it('replies to approval requests', () => {
    expect(codexApprovalResult('item/commandExecution/requestApproval', {}, true)).toEqual({ decision: 'accept' })
    expect(codexApprovalResult('item/fileChange/requestApproval', {}, false)).toEqual({ decision: 'decline' })
    expect(codexApprovalResult('item/permissions/requestApproval', { permissions: { a: 1 } }, false)).toEqual({ permissions: {}, scope: 'turn' })
  })

  it('the primary limit is 5 hours and the secondary one is weekly', () => {
    expect(
      quotaFromCodex({ primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 10 }, secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: null } })
    ).toEqual([
      { kind: 'five_hour', usedPercent: 20, resetsAt: 10000 },
      { kind: 'weekly', usedPercent: 50, resetsAt: null }
    ])
  })

  it.each([
    ['contextWindowExceeded', 'context_too_long'],
    ['usageLimitExceeded', 'quota_exhausted'],
    ['unauthorized', 'not_logged_in'],
    [{ httpConnectionFailed: { httpStatusCode: null } }, 'network'],
    ['serverOverloaded', 'provider_error']
  ] as const)('%j → %s', (info, kind) => {
    expect(classifyCodexError({ message: 'x', codexErrorInfo: info })).toBe(kind)
  })
})

describe('sorting rejected Codex requests', () => {
  it("a conversation open in another program is session_in_use and isn't retried", () => {
    expect(classifyCodexRequestError(new Error('thread/resume: thread 01a2813a-08c6-72b0-beef-68edbf73a220 already has an active writer'))).toBe('session_in_use')
    expect(classifyCodexRequestError(new Error('thread/start: internal error'))).toBe('provider_error')
  })
})

describe('default effort for Codex models', () => {
  const model = { model: 'gpt-x', displayName: 'GPT-X', defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'].map((reasoningEffort) => ({ reasoningEffort })) }
  it("uses the level in the user's own Codex config until one is chosen", () => {
    expect(codexModel(model, 'xhigh')).toMatchObject({ id: 'gpt-x', label: 'GPT-X', defaultEffort: 'xhigh' })
  })
  it("uses the model's default when the config has no level or one it doesn't support", () => {
    expect(codexModel(model, undefined).defaultEffort).toBe('low')
    expect(codexModel(model, 'ultra').defaultEffort).toBe('low')
  })
})
