import type { ApprovalRequest, EngineErrorKind, EngineEvent, QuotaWindow } from '../../contracts/engine.js'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const ELICITATION = 'mcpServer/elicitation/request'

const TOOL_ITEMS = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'dynamicToolCall', 'imageGeneration'])

export const CODEX_APPROVAL_METHODS = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  ELICITATION
])

export function isApprovalElicitation(params: Json): boolean {
  if (params.mode !== 'form') return false
  const props = obj(obj(params.requestedSchema).properties)
  return Object.keys(props).length === 0
}

export class CodexMapper {
  stopRequested = false
  finished = false
  private lastError: Json | null = null

  constructor(readonly threadId: string) {}

  notification(method: string, params: Json): EngineEvent[] {
    switch (method) {
      case 'item/agentMessage/delta':
        return str(params.delta) ? [{ type: 'text_delta', text: str(params.delta) }] : []
      case 'item/started': {
        const item = obj(params.item)
        if (!TOOL_ITEMS.has(str(item.type))) return []
        return [{ type: 'tool_start', toolCallId: str(item.id), name: str(item.type), summary: itemSummary(item) }]
      }
      case 'item/completed': {
        const item = obj(params.item)
        if (!TOOL_ITEMS.has(str(item.type))) return []
        const status = str(item.status)
        return [{ type: 'tool_end', toolCallId: str(item.id), ok: status === '' || status === 'completed' }]
      }
      case 'thread/tokenUsage/updated': {
        const last = obj(obj(params.tokenUsage).last)
        const input = Number(last.inputTokens)
        const output = Number(last.outputTokens)
        return Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0
          ? [{ type: 'usage', inputTokens: input, outputTokens: output }]
          : []
      }
      case 'account/rateLimits/updated': {
        const windows = quotaFromCodex(obj(params.rateLimits))
        return windows.length ? [{ type: 'rate_limit', windows }] : []
      }
      case 'error':
        if (params.willRetry !== true) this.lastError = obj(params.error)
        return []
      case 'turn/completed':
        return this.turnCompleted(obj(params.turn))
      default:
        return []
    }
  }

  private turnCompleted(turn: Json): EngineEvent[] {
    this.finished = true
    const status = str(turn.status)
    if (this.stopRequested) return [{ type: 'turn_end', reason: 'stopped' }]
    if (status === 'completed') return [{ type: 'turn_end', reason: 'completed' }]
    const error = Object.keys(obj(turn.error)).length ? obj(turn.error) : this.lastError ?? {}
    return [{ type: 'error', kind: status === 'interrupted' ? 'crashed' : classifyCodexError(error), message: str(error.message).slice(0, 500) || status }]
  }

  connectionLost(detail: string): EngineEvent[] {
    if (this.finished) return []
    this.finished = true
    if (this.stopRequested) return [{ type: 'turn_end', reason: 'stopped' }]
    return [{ type: 'error', kind: 'crashed', message: detail.slice(-500) }]
  }
}

export function approvalFromCodex(requestId: string, method: string, params: Json): ApprovalRequest {
  const command = str(params.command)
  if (method === 'item/commandExecution/requestApproval') {
    return { requestId, kind: 'command', summary: command || str(params.reason), paths: [], command: command || null }
  }
  if (method === 'item/fileChange/requestApproval') {
    const root = str(params.grantRoot)
    return { requestId, kind: 'file_change', summary: str(params.reason) || root, paths: root ? [root] : [], command: null }
  }
  if (method === ELICITATION) {
    const server = str(params.serverName)
    return { requestId, kind: 'other', summary: [server, str(params.message)].filter(Boolean).join(': '), paths: [], command: null }
  }
  return { requestId, kind: 'folder_access', summary: str(params.reason), paths: str(params.cwd) ? [str(params.cwd)] : [], command: null }
}

export function codexApprovalResult(method: string, params: Json, approve: boolean): Json {
  if (method === ELICITATION) return approve ? { action: 'accept', content: {} } : { action: 'decline' }
  if (method === 'item/permissions/requestApproval') {
    return approve ? { permissions: obj(params.permissions), scope: 'turn' } : { permissions: {}, scope: 'turn' }
  }
  return { decision: approve ? 'accept' : 'decline' }
}

function itemSummary(item: Json): string {
  switch (item.type) {
    case 'commandExecution':
      return str(item.command)
    case 'fileChange':
      return (Array.isArray(item.changes) ? item.changes : []).map((c) => str(obj(c).path)).filter(Boolean).join(', ')
    case 'mcpToolCall':
      return `${str(item.server)} ${str(item.tool)}`.trim()
    case 'webSearch':
      return str(item.query)
    default:
      return str(item.type)
  }
}

export function quotaFromCodex(snapshot: Json): QuotaWindow[] {
  const out: QuotaWindow[] = []
  for (const [key, fallback] of [
    ['primary', 'five_hour'],
    ['secondary', 'weekly']
  ] as const) {
    const w = obj(snapshot[key])
    const used = Number(w.usedPercent)
    if (!Number.isFinite(used)) continue
    const mins = Number(w.windowDurationMins)
    const kind: QuotaWindow['kind'] = mins === 300 ? 'five_hour' : mins === 10080 ? 'weekly' : Number.isFinite(mins) ? 'other' : fallback
    const resets = Number(w.resetsAt)
    out.push({ kind, usedPercent: Math.min(100, Math.max(0, used)), resetsAt: Number.isFinite(resets) && resets > 0 ? resets * 1000 : null })
  }
  return out
}

export function classifyCodexError(error: Json): EngineErrorKind {
  const info = error.codexErrorInfo
  const code = typeof info === 'string' ? info : Object.keys(obj(info))[0] ?? ''
  switch (code) {
    case 'contextWindowExceeded':
      return 'context_too_long'
    case 'usageLimitExceeded':
    case 'sessionBudgetExceeded':
      return 'quota_exhausted'
    case 'unauthorized':
      return 'not_logged_in'
    case 'httpConnectionFailed':
    case 'responseStreamConnectionFailed':
    case 'responseStreamDisconnected':
      return 'network'
    default:
      return 'provider_error'
  }
}

export function classifyCodexRequestError(error: unknown): 'session_in_use' | 'provider_error' {
  return /already has an active writer/i.test(String(error)) ? 'session_in_use' : 'provider_error'
}
