import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { ApprovalRequest, EngineErrorKind, EngineEvent, FileChange, QuotaWindow } from '../../contracts/engine.js'
import { compare, fileChange, joinHunks, unknownChange, wholeFile, type Files } from '../shared/changes.js'
import { Paragraphs } from '../shared/paragraphs.js'
import { toolSummary } from '../shared/summary.js'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export interface ClaudePermissionAsk {
  requestId: string
  input: Json
}

export class ClaudeMapper {
  private readonly toolsStarted = new Set<string>()
  readonly permissionAsks = new Map<string, ClaudePermissionAsk>()
  private readonly paragraphs = new Paragraphs()
  private readonly edits = new Map<string, { change: FileChange; helper: boolean; landed: () => boolean }>()
  stopRequested = false
  staying = false
  finished = false
  helpers = 0
  private answered = false
  private cut = false
  private aside = false
  private state = ''
  private readonly spent = { input: 0, output: 0 }

  constructor(private readonly files: Files = { cwd: '/', read: () => null }, private readonly followUp = false) {}

  private rest(): EngineEvent[] {
    if (this.finished || (this.state !== '' && this.state !== 'idle')) return []
    if (this.stopRequested) return this.staying && this.state === 'idle' ? this.close('stopped') : []
    return this.answered ? this.close('completed') : []
  }

  private close(reason: 'completed' | 'stopped'): EngineEvent[] {
    this.finished = true
    return [...(reason === 'stopped' ? this.unsettled() : []), { type: 'turn_end', reason }]
  }

  get unsure(): boolean {
    return !this.finished && !this.stopRequested && !this.answered && this.aside && this.state === 'idle'
  }

  settle(): EngineEvent[] {
    return this.unsure ? this.close('completed') : []
  }

  passed(): EngineEvent[] | null {
    return this.cut ? this.close('stopped') : null
  }

  private unsettled(): EngineEvent[] {
    const changes = [...this.edits.values()].filter((e) => e.landed()).map((e) => e.change)
    this.edits.clear()
    return changes.length ? [{ type: 'file_changes', changes }] : []
  }

  handle(message: unknown): EngineEvent[] {
    const m = obj(message)
    const out: EngineEvent[] = []
    switch (m.type) {
      case 'stream_event': {
        const event = obj(m.event)
        const delta = obj(event.delta)
        if (event.type === 'content_block_start') this.paragraphs.next()
        if (event.type === 'content_block_delta' && delta.type === 'text_delta' && str(delta.text)) {
          out.push({ type: 'text_delta', text: this.paragraphs.add(str(delta.text)) })
        }
        break
      }
      case 'assistant': {
        for (const block of arr(obj(m.message).content)) {
          const b = obj(block)
          if (b.type !== 'tool_use') continue
          const id = str(b.id)
          if (!id || this.toolsStarted.has(id)) continue
          this.toolsStarted.add(id)
          const [name, input] = [str(b.name), obj(b.input)]
          out.push({ type: 'tool_start', toolCallId: id, name, summary: toolSummary(name, input) })
          if ((name === 'Edit' || name === 'Write') && str(input.file_path)) {
            const change = changeAsked(name, input, this.files) ?? unknownChange(placeOf(this.files.cwd, str(input.file_path)))
            this.edits.set(id, { change, helper: !!str(m.parent_tool_use_id), landed: landing(name, input, this.files) })
          }
        }
        break
      }
      case 'user': {
        for (const block of arr(obj(m.message).content)) {
          const b = obj(block)
          if (b.type !== 'tool_result') continue
          const id = str(b.tool_use_id)
          out.push({ type: 'tool_end', toolCallId: id, ok: b.is_error !== true })
          const edit = this.edits.get(id)
          this.edits.delete(id)
          if (edit?.helper && b.is_error !== true && m.tool_use_result === undefined) out.push({ type: 'file_changes', changes: [edit.change] })
        }
        const change = changeDone(obj(m.tool_use_result), this.files.cwd)
        if (change) out.push({ type: 'file_changes', changes: [change] })
        break
      }
      case 'control_request': {
        const request = obj(m.request)
        if (request.subtype !== 'can_use_tool') break
        const requestId = str(m.request_id)
        const input = obj(request.input)
        this.permissionAsks.set(requestId, { requestId, input })
        const ask = approvalFrom(requestId, str(request.tool_name), str(request.description), input, this.files)
        const [change] = ask.changes ?? []
        const edit = this.edits.get(str(request.tool_use_id))
        if (change && edit) Object.assign(edit, { change, landed: landing(str(request.tool_name), input, this.files) })
        out.push({ type: 'approval_request', request: ask })
        break
      }
      case 'system': {
        if (m.subtype === 'compact_boundary') out.push({ type: 'compacted' })
        if (m.subtype === 'background_tasks_changed') this.helpers = arr(m.tasks).filter((t) => HELPER_TASKS.has(str(obj(t).task_type))).length
        if (m.subtype === 'session_state_changed') {
          this.state = str(m.state)
          out.push(...this.rest())
        }
        break
      }
      case 'rate_limit_event': {
        const windows = quotaFromClaude(obj(obj(m.rate_limit_info).unifiedWindows))
        if (windows.length) out.push({ type: 'rate_limit', windows })
        break
      }
      case 'result': {
        if (!this.stopRequested && m.is_error === true && arr(m.errors).some((e) => SESSION_LOST.test(str(e)))) {
          this.finished = true
          out.push({ type: 'session_lost' })
          break
        }
        const usage = obj(m.usage)
        const input = Number(usage.input_tokens ?? 0) + Number(usage.cache_read_input_tokens ?? 0) + Number(usage.cache_creation_input_tokens ?? 0)
        const output = Number(usage.output_tokens ?? 0)
        if (Number.isFinite(input) && Number.isFinite(output)) {
          this.spent.input += input
          this.spent.output += output
          out.push({ type: 'usage', inputTokens: this.spent.input, outputTokens: this.spent.output })
        }
        const aside = obj(m.origin).kind === 'task-notification' && !this.followUp
        if (this.stopRequested) {
          if (!aside) this.cut = true
          break
        }
        if (m.is_error !== true && m.subtype === 'success') {
          if (aside) this.aside = true
          else this.answered = true
          out.push(...this.rest())
          break
        }
        this.finished = true
        const text = [str(m.result), ...arr(m.errors).map(str)].join(' ')
        out.push(...this.unsettled(), { type: 'error', kind: classifyClaudeError(text, m.api_error_status), message: text.slice(0, 500) || str(m.subtype) })
        break
      }
    }
    return out
  }

  exited(stderr: string): EngineEvent[] {
    if (this.finished) return []
    this.finished = true
    const rest = this.unsettled()
    if (this.stopRequested || this.answered) return [...rest, { type: 'turn_end', reason: this.stopRequested ? 'stopped' : 'completed' }]
    if (SESSION_LOST.test(stderr)) return [...rest, { type: 'session_lost' }]
    const kind = classifyClaudeError(stderr, null)
    return [...rest, { type: 'error', kind: kind === 'provider_error' && !stderr ? 'crashed' : kind, message: stderr.slice(-500) }]
  }
}

const SESSION_LOST = /no conversation found with session id/i

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

const HELPER_TASKS = new Set(['local_agent', 'local_workflow'])

const CORD_TOOLS = 'mcp__cord__'
const ASK_IN_TEXT =
  'This app cannot show this question form. Ask the user in your reply as plain text, with the options listed, then end your turn and wait for the answer.'

export function permissionReply(requestId: string, response: { behavior: 'allow'; updatedInput: Json } | { behavior: 'deny'; message: string }): Json {
  return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }
}

export function autoReply(message: unknown): Json | null {
  const m = obj(message)
  const request = obj(m.request)
  if (m.type !== 'control_request' || request.subtype !== 'can_use_tool') return null
  const tool = str(request.tool_name)
  if (tool.startsWith(CORD_TOOLS)) return permissionReply(str(m.request_id), { behavior: 'allow', updatedInput: obj(request.input) })
  if (tool === 'AskUserQuestion') return permissionReply(str(m.request_id), { behavior: 'deny', message: ASK_IN_TEXT })
  return null
}

const TOO_LONG = 2_000_000

const placeOf = (cwd: string, path: string) => resolve(cwd, path.startsWith('~/') ? homedir() + path.slice(1) : path)

function replaced(text: string, old: string, now: string, all: boolean): string | null {
  const from = !now && !old.endsWith('\n') && text.includes(old + '\n') ? old + '\n' : old
  const at = text.indexOf(from)
  if (at < 0) return null
  return all ? text.split(from).join(now) : text.slice(0, at) + now + text.slice(at + from.length)
}

function changeDone(result: Json, cwd: string): FileChange | null {
  if (!str(result.filePath) || !Array.isArray(result.structuredPatch)) return null
  const path = placeOf(cwd, str(result.filePath))
  const before = typeof result.originalFile === 'string' ? result.originalFile.replaceAll('\r\n', '\n') : null
  const [old, now] = [str(result.oldString), str(result.newString)]
  const written = typeof result.content === 'string' ? result.content : null
  if (result.type === 'create' || (written === null && !old && !before)) return wholeFile(path, 'add', written ?? now)

  const lines = joinHunks(result.structuredPatch.map((h) => arr(obj(h).lines).map(str)))
  const after = written ?? (before === null ? null : replaced(before, old, now, result.replaceAll === true))
  const both = before !== null && after !== null && before.length <= TOO_LONG ? { before, after } : null
  if (!lines.length) return both ? compare(path, both.before, both.after) : unknownChange(path)
  const given = fileChange({ path, kind: 'edit' }, lines)
  if (!both || !(both.before.includes('\t') || both.after.includes('\t'))) return given
  const exact = compare(path, both.before, both.after)
  return exact && exact.added === given.added && exact.removed === given.removed ? exact : given
}

function changeAsked(tool: string, input: Json, files: Files): FileChange | null {
  if (!str(input.file_path)) return null
  const path = placeOf(files.cwd, str(input.file_path))
  const found = files.read(path)
  if (found === undefined && !(tool === 'Edit' && str(input.old_string))) return null
  const now = found?.replaceAll('\r\n', '\n') ?? null
  if (tool === 'Write') return now === null ? wholeFile(path, 'add', str(input.content)) : compare(path, now, str(input.content))
  if (tool !== 'Edit') return null
  const [before, after] = [str(input.old_string), str(input.new_string)]
  if (!before) return now === null ? wholeFile(path, 'add', after) : compare(path, now, after)
  const done = now === null ? null : replaced(now, before, after, input.replace_all === true)
  return now === null || done === null ? compare(path, before, after) : compare(path, now, done)
}

function landing(tool: string, input: Json, files: Files): () => boolean {
  const path = placeOf(files.cwd, str(input.file_path))
  const read = () => files.read(path)?.replaceAll('\r\n', '\n') ?? null
  const was = read()
  const [old, now] = [str(input.old_string), str(input.new_string)]
  const after = tool === 'Write' ? str(input.content) : !old ? now : was === null ? null : replaced(was, old, now, input.replace_all === true)
  const wanted = after?.replaceAll('\r\n', '\n') ?? null
  return () => wanted !== null && wanted !== was && read() === wanted
}

function approvalFrom(requestId: string, tool: string, description: string, input: Json, files: Files): ApprovalRequest {
  const path = str(input.file_path) || str(input.path) || str(input.notebook_path)
  const command = str(input.command)
  const plan = tool === 'ExitPlanMode' ? str(input.plan).trim() : ''
  const kind: ApprovalRequest['kind'] =
    plan ? 'plan' : tool === 'Bash' ? 'command' : ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool) ? 'file_change' : 'other'
  const change = kind === 'file_change' ? changeAsked(tool, input, files) : null
  return {
    requestId,
    kind,
    summary: change ? '' : plan || command || toolSummary(tool, input) || description || tool,
    paths: path ? [path] : [],
    command: command || null,
    ...(change ? { changes: [change] } : {})
  }
}

export function quotaFromClaude(windows: Json): QuotaWindow[] {
  return windowsFrom(windows, (w) => Number(w.utilization) * 100, (w) => Number(w.resetsAt) * 1000)
}

export function quotaFromUsage(limits: Json): QuotaWindow[] {
  return windowsFrom(limits, (w) => Number(w.utilization_precise ?? w.utilization), (w) => Date.parse(str(w.resets_at)))
}

function windowsFrom(source: Json, used: (w: Json) => number, resets: (w: Json) => number): QuotaWindow[] {
  const out: QuotaWindow[] = []
  for (const [key, kind] of [
    ['five_hour', 'five_hour'],
    ['seven_day', 'weekly']
  ] as const) {
    const w = obj(source[key])
    const percent = used(w)
    if (!Number.isFinite(percent)) continue
    const at = resets(w)
    out.push({ kind, usedPercent: Math.min(100, Math.max(0, percent)), resetsAt: Number.isFinite(at) && at > 0 ? at : null })
  }
  return out
}

export function classifyClaudeError(text: string, status: unknown): EngineErrorKind {
  const code = Number(status)
  if (code === 401) return 'not_logged_in'
  if (code === 429) return 'quota_exhausted'
  if (code >= 500) return 'provider_error'
  const t = text.toLowerCase()
  if (/prompt is too long|context window|context length|too many tokens|input length/.test(t)) return 'context_too_long'
  if (/not logged in|please run \/login|invalid api key|oauth token|authentication_error|\b(error|status|http(\/[\d.]+)?)( ?code)?[\s:="]{1,3}401\b/.test(t)) return 'not_logged_in'
  if (/usage limit|limit reached|hit your limit|out of extra usage|rate_limit_error|quota/.test(t)) return 'quota_exhausted'
  if (/enotfound|econnrefused|econnreset|etimedout|network|fetch failed|socket hang up|getaddrinfo/.test(t)) return 'network'
  if (/command not found|enoent/.test(t)) return 'not_installed'
  return 'provider_error'
}
