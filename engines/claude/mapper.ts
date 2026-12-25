import type { ApprovalRequest, EngineErrorKind, EngineEvent, QuotaWindow } from '../../contracts/engine.js'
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
  stopRequested = false
  finished = false

  handle(message: unknown): EngineEvent[] {
    const m = obj(message)
    const out: EngineEvent[] = []
    switch (m.type) {
      case 'stream_event': {
        const event = obj(m.event)
        const delta = obj(event.delta)
        if (event.type === 'content_block_delta' && delta.type === 'text_delta' && str(delta.text)) {
          out.push({ type: 'text_delta', text: str(delta.text) })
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
          out.push({ type: 'tool_start', toolCallId: id, name: str(b.name), summary: toolSummary(str(b.name), obj(b.input)) })
        }
        break
      }
      case 'user': {
        for (const block of arr(obj(m.message).content)) {
          const b = obj(block)
          if (b.type !== 'tool_result') continue
          out.push({ type: 'tool_end', toolCallId: str(b.tool_use_id), ok: b.is_error !== true })
        }
        break
      }
      case 'control_request': {
        const request = obj(m.request)
        if (request.subtype !== 'can_use_tool') break
        const requestId = str(m.request_id)
        const input = obj(request.input)
        this.permissionAsks.set(requestId, { requestId, input })
        out.push({ type: 'approval_request', request: approvalFrom(requestId, str(request.tool_name), str(request.description), input) })
        break
      }
      case 'rate_limit_event': {
        const windows = quotaFromClaude(obj(obj(m.rate_limit_info).unifiedWindows))
        if (windows.length) out.push({ type: 'rate_limit', windows })
        break
      }
      case 'result': {
        this.finished = true
        const usage = obj(m.usage)
        const input = Number(usage.input_tokens ?? 0) + Number(usage.cache_read_input_tokens ?? 0) + Number(usage.cache_creation_input_tokens ?? 0)
        const output = Number(usage.output_tokens ?? 0)
        if (Number.isFinite(input) && Number.isFinite(output)) out.push({ type: 'usage', inputTokens: input, outputTokens: output })
        if (this.stopRequested) out.push({ type: 'turn_end', reason: 'stopped' })
        else if (m.is_error !== true && m.subtype === 'success') out.push({ type: 'turn_end', reason: 'completed' })
        else {
          const text = [str(m.result), ...arr(m.errors).map(str)].join(' ')
          out.push({ type: 'error', kind: classifyClaudeError(text, m.api_error_status), message: text.slice(0, 500) || str(m.subtype) })
        }
        break
      }
    }
    return out
  }

  exited(stderr: string): EngineEvent[] {
    if (this.finished) return []
    this.finished = true
    if (this.stopRequested) return [{ type: 'turn_end', reason: 'stopped' }]
    const kind = classifyClaudeError(stderr, null)
    return [{ type: 'error', kind: kind === 'provider_error' && !stderr ? 'crashed' : kind, message: stderr.slice(-500) }]
  }
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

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

function approvalFrom(requestId: string, tool: string, description: string, input: Json): ApprovalRequest {
  const path = str(input.file_path) || str(input.path) || str(input.notebook_path)
  const command = str(input.command)
  const plan = tool === 'ExitPlanMode' ? str(input.plan).trim() : ''
  const kind: ApprovalRequest['kind'] =
    plan ? 'plan' : tool === 'Bash' ? 'command' : ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool) ? 'file_change' : 'other'
  return {
    requestId,
    kind,
    summary: plan || command || toolSummary(tool, input) || description || tool,
    paths: path ? [path] : [],
    command: command || null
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
  const t = text.toLowerCase()
  if (/not logged in|please run \/login|invalid api key|oauth token|authentication_error|401/.test(t) || status === 401) return 'not_logged_in'
  if (/usage limit|limit reached|hit your limit|out of extra usage|rate_limit_error|quota/.test(t) || status === 429) return 'quota_exhausted'
  if (/prompt is too long|context window|context length|too many tokens|input length/.test(t)) return 'context_too_long'
  if (/enotfound|econnrefused|econnreset|etimedout|network|fetch failed|socket hang up|getaddrinfo/.test(t)) return 'network'
  if (/command not found|enoent/.test(t)) return 'not_installed'
  return 'provider_error'
}
