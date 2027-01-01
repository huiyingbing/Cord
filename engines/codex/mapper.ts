import { resolve } from 'node:path'
import type { ApprovalRequest, EngineErrorKind, EngineEvent, FileChange, QuotaWindow, Step } from '../../contracts/engine.js'
import { compare, fileChange, joinHunks, unifiedHunks, unknownChange, wholeFile, type Files } from '../shared/changes.js'
import { Paragraphs } from '../shared/paragraphs.js'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const ELICITATION = 'mcpServer/elicitation/request'

const TOOL_ITEMS = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'dynamicToolCall', 'imageGeneration'])

const HELPER_ITEMS = new Set(['fileChange', 'collabAgentToolCall', 'subAgentActivity'])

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
  private readonly paragraphs = new Paragraphs()
  private speaking = ''
  private readonly patches = new Map<string, { raw: unknown; before: Map<string, ReturnType<Files['read']>> }>()
  private unsure: FileChange[] = []
  private ending: EngineEvent[] | null = null

  constructor(
    readonly threadId: string,
    private readonly files: Files = { cwd: '/', read: () => null },
    readonly helpers = new Set<string>(),
    private readonly turns: ReadonlyMap<string, string> = new Map()
  ) {}

  get working(): [string, string][] {
    return [...this.helpers].flatMap((id) => (this.turns.has(id) ? [[id, this.turns.get(id)!] as [string, string]] : []))
  }

  get waiting(): boolean {
    return !this.finished && this.ending !== null && this.working.length === 0
  }

  approval(requestId: string, method: string, params: Json): ApprovalRequest {
    const request = approvalFromCodex(requestId, method, params)
    const patch = method === 'item/fileChange/requestApproval' ? this.patches.get(str(params.itemId)) : undefined
    const changes = patch && changesFromCodex(patch.raw, this.files.cwd, (path) => patch.before.get(path))
    return changes?.length ? { ...request, summary: str(params.reason), paths: [...new Set([...changes.map((c) => c.path), ...request.paths])], changes } : request
  }

  helps(threadId: unknown): boolean {
    return this.helpers.has(str(threadId))
  }

  helperNotification(method: string, params: Json): EngineEvent[] {
    if (!this.helps(params.threadId)) return []
    const item = str(obj(params.item).type)
    const about = method.startsWith('item/') && (item ? HELPER_ITEMS.has(item) : method === 'item/fileChange/patchUpdated')
    if (!(about || method === 'turn/diff/updated')) return []
    return this.notification(method, params).filter((e) => e.type === 'file_changes')
  }

  private patch(id: string, raw: unknown) {
    const patch = this.patches.get(id) ?? { raw, before: new Map() }
    patch.raw = raw
    for (const c of Array.isArray(raw) ? raw.map(obj) : []) {
      for (const place of [str(c.path), str(obj(c.kind).move_path)]) {
        const path = resolve(this.files.cwd, place)
        if (place && !patch.before.has(path)) patch.before.set(path, this.files.read(path))
      }
    }
    this.patches.set(id, patch)
    return patch
  }

  private patched(id: string, raw: unknown, ok: boolean): EngineEvent[] {
    const { before } = this.patch(id, raw)
    this.patches.delete(id)
    const changes = changesFromCodex(raw, this.files.cwd, (path) => before.get(path)).filter((c) => {
      if (ok) return true
      const now = this.files.read(c.path)
      return now !== before.get(c.path) && (now === null) === (c.kind === 'delete')
    })
    const sure = changes.filter((c) => c.kind !== 'add' || before.get(c.path) === null)
    this.unsure.push(...changes.filter((c) => !sure.includes(c)))
    return sure.length ? [{ type: 'file_changes', changes: sure }] : []
  }

  private settle(diff: string): EngineEvent[] {
    const sections = diff.split(/^(?=diff --git )/m)
    const changes: FileChange[] = []
    this.unsure = this.unsure.filter((c) => {
      const section = sections.find((s) => c.path.endsWith('/' + (/^\+\+\+ b\/(.+)$/m.exec(s)?.[1] ?? '\n')))
      if (!section) return true
      const hunks = unifiedHunks(section)
      changes.push(/^new file mode /m.test(section.slice(0, section.indexOf('\n@@'))) ? c : hunks.length ? fileChange({ path: c.path, kind: 'edit' }, joinHunks(hunks)) : unknownChange(c.path))
      return false
    })
    return changes.length ? [{ type: 'file_changes', changes }] : []
  }

  private unsettled(): EngineEvent[] {
    const changes = this.unsure.splice(0)
    return changes.length ? [{ type: 'file_changes', changes }] : []
  }

  notification(method: string, params: Json): EngineEvent[] {
    switch (method) {
      case 'item/agentMessage/delta':
        if (!str(params.delta)) return []
        if (str(params.itemId) !== this.speaking) this.paragraphs.next()
        this.speaking = str(params.itemId)
        return [{ type: 'text_delta', text: this.paragraphs.add(str(params.delta)) }]
      case 'turn/plan/updated':
        return [{ type: 'steps', steps: stepsFromCodex(params.plan) }]
      case 'item/fileChange/patchUpdated':
        this.patch(str(params.itemId), params.changes)
        return []
      case 'turn/diff/updated':
        return this.settle(str(params.diff))
      case 'item/started': {
        const item = obj(params.item)
        if (item.type === 'fileChange') this.patch(str(item.id), item.changes)
        this.meet(item)
        if (!TOOL_ITEMS.has(str(item.type))) return []
        return [{ type: 'tool_start', toolCallId: str(item.id), name: str(item.type), summary: itemSummary(item) }]
      }
      case 'item/completed': {
        const item = obj(params.item)
        this.meet(item)
        if (item.type === 'contextCompaction') return [{ type: 'compacted' }]
        if (!TOOL_ITEMS.has(str(item.type))) return []
        const status = str(item.status)
        const ok = status === '' || status === 'completed'
        const end: EngineEvent = { type: 'tool_end', toolCallId: str(item.id), ok }
        return item.type === 'fileChange' ? [end, ...this.patched(str(item.id), item.changes, ok)] : [end]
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
        return this.end(this.turnCompleted(obj(params.turn)))
      default:
        return []
    }
  }

  private meet(item: Json): void {
    const ids = item.type === 'subAgentActivity' ? [item.agentThreadId] : item.type === 'collabAgentToolCall' && Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []
    for (const id of ids) if (str(id) && id !== this.threadId) this.helpers.add(str(id))
  }

  private end(ending: EngineEvent[]): EngineEvent[] {
    this.ending = ending
    return this.helpers.size === 0 && !this.stopRequested ? this.close() : []
  }

  close(): EngineEvent[] {
    if (!this.waiting) return []
    this.finished = true
    return [...this.unsettled(), ...(this.stopRequested ? [{ type: 'turn_end', reason: 'stopped' } as const] : this.ending!)]
  }

  private turnCompleted(turn: Json): EngineEvent[] {
    const status = str(turn.status)
    if (this.stopRequested) return [{ type: 'turn_end', reason: 'stopped' }]
    if (status === 'completed') return [{ type: 'turn_end', reason: 'completed' }]
    const error = Object.keys(obj(turn.error)).length ? obj(turn.error) : this.lastError ?? {}
    return [{ type: 'error', kind: status === 'interrupted' ? 'crashed' : classifyCodexError(error), message: str(error.message).slice(0, 500) || status }]
  }

  connectionLost(detail: string): EngineEvent[] {
    if (this.finished) return []
    this.finished = true
    const rest = this.unsettled()
    if (this.stopRequested) return [...rest, { type: 'turn_end', reason: 'stopped' }]
    return [...rest, { type: 'error', kind: 'crashed', message: detail.slice(-500) }]
  }
}

export function changesFromCodex(changes: unknown, cwd: string, before: Files['read'] = () => null): FileChange[] {
  if (!Array.isArray(changes)) return []
  return changes.flatMap((raw): FileChange[] => {
    const c = obj(raw)
    const kind = obj(c.kind)
    if (!str(c.path)) return []
    const path = resolve(cwd, str(c.path))
    if (kind.type === 'delete') return [wholeFile(path, 'delete', str(c.diff))]
    if (kind.type === 'add') {
      const old = before(path)
      const added = wholeFile(path, 'add', str(c.diff))
      return [old === null ? added : old === undefined ? { ...added, kind: 'edit' } : compare(path, old, str(c.diff)) ?? added]
    }
    const moved = str(kind.move_path)
    const diff = moved ? str(c.diff).replace(/\n*Moved to: [^\n]*\s*$/, '\n') : str(c.diff)
    const to = moved ? resolve(cwd, moved) : path
    return [fileChange({ path: to, kind: 'edit', from: to === path ? null : path }, joinHunks(unifiedHunks(diff)))]
  })
}

function stepsFromCodex(plan: unknown): Step[] {
  const status: Record<string, Step['status']> = { inProgress: 'in_progress', completed: 'done' }
  return (Array.isArray(plan) ? plan : []).flatMap((p) => {
    const text = str(obj(p).step).trim()
    return text ? [{ text, status: status[str(obj(p).status)] ?? 'pending' }] : []
  })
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

export function codexSessionLost(error: unknown): boolean {
  return /no rollout found for thread id|session \S+ is archived/i.test(String(error))
}
