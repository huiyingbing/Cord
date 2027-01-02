import type { RunningCommand } from '../../contracts/engine.js'
import { MAX_OUTPUT, plainOutput } from '../shared/output.js'
import type { CodexConnection } from './connection.js'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

interface Command {
  id: string
  threadId: string
  turnId: string
  processId: string
  command: string
  startedAt: number
  output: string
  left: boolean
}

const STOP_MS = 5000

export class CodexCommands {
  private readonly items = new Map<string, Command>()
  private readonly asked = new Map<number | string, string>()

  constructor(private readonly connection: CodexConnection, private readonly changed: () => void) {
    connection.onNotification((method, params) => this.take(method, params))
    connection.onRequest((id, method, params) => {
      if (method === 'item/commandExecution/requestApproval') this.asked.set(id, str(params.itemId))
      return false
    })
    connection.onExit(() => this.drop(() => true))
  }

  private take(method: string, params: Json): void {
    const item = obj(params.item)
    const threadId = str(params.threadId)
    if (method === 'item/started' && item.type === 'commandExecution') {
      this.items.set(str(item.id), {
        id: str(item.id), threadId, turnId: str(params.turnId), processId: str(item.processId),
        command: shellBody(str(item.command)), startedAt: Date.now(), output: str(item.aggregatedOutput), left: false
      })
    } else if (method === 'item/commandExecution/outputDelta') {
      const c = this.items.get(str(params.itemId))
      if (c) c.output = (c.output + str(params.delta)).slice(-MAX_OUTPUT * 2)
    } else if (method === 'serverRequest/resolved') {
      const id = params.requestId as number | string
      this.begun(this.asked.get(id))
      this.asked.delete(id)
    } else if (method === 'item/autoApprovalReview/completed') {
      this.begun(str(params.targetItemId))
    } else if (method === 'item/completed' && item.type === 'commandExecution') {
      this.drop((c) => c.id === item.id)
    } else if (method === 'turn/completed') {
      void this.leave(threadId, str(obj(params.turn).id))
    } else if (method === 'thread/closed' || (method === 'thread/status/changed' && obj(params.status).type === 'notLoaded')) {
      this.drop((c) => c.threadId === threadId)
    }
  }

  private begun(id: string | undefined): void {
    const c = this.items.get(id ?? '')
    if (c) c.startedAt = Date.now()
  }

  private async real(threadId: string): Promise<{ ids: Map<string, string>; all: boolean }> {
    const r: Json = await this.connection.request('thread/backgroundTerminals/list', { threadId }).catch(() => ({}))
    const data = Array.isArray(r.data) ? r.data.map(obj) : []
    return { ids: new Map(data.map((t) => [str(t.itemId), str(t.processId)])), all: Array.isArray(r.data) && !r.nextCursor }
  }

  private async leave(threadId: string, turnId: string): Promise<void> {
    const rest = [...this.items.values()].filter((c) => c.threadId === threadId && c.turnId === turnId)
    if (rest.length === 0) return
    const { ids, all } = await this.real(threadId)
    for (const c of rest) {
      if (this.items.get(c.id) !== c) continue
      if (all && !ids.has(c.id)) {
        this.items.delete(c.id)
        continue
      }
      c.processId = ids.get(c.id) || c.processId
      c.left = true
    }
    this.changed()
  }

  private drop(gone: (c: Command) => boolean): void {
    const list = [...this.items.values()].filter(gone)
    for (const c of list) this.items.delete(c.id)
    if (list.some((c) => c.left)) this.changed()
  }

  running(threads?: Iterable<string>): boolean {
    const own = threads && new Set(threads)
    return [...this.items.values()].some((c) => !own || own.has(c.threadId))
  }

  list(conversationOf: (threadId: string) => string | undefined): RunningCommand[] {
    return [...this.items.values()].flatMap((c) => {
      const conversationId = c.left ? conversationOf(c.threadId) : undefined
      return conversationId ? [{ id: c.id, engine: 'codex' as const, conversationId, name: null, command: c.command, startedAt: c.startedAt }] : []
    })
  }

  output(id: string): string | null {
    const c = this.items.get(id)
    return c?.output ? plainOutput(c.output) : null
  }

  async stop(id: string): Promise<void> {
    const c = this.items.get(id)
    if (!c) return
    c.processId ||= (await this.real(c.threadId)).ids.get(id) ?? ''
    await this.connection.request('thread/backgroundTerminals/terminate', { threadId: c.threadId, processId: c.processId })
    for (const until = Date.now() + STOP_MS; this.items.has(id) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20))
    if (this.items.has(id)) throw new Error('command still running')
  }

  async clean(threadId: string): Promise<void> {
    if (this.running([threadId])) await this.connection.request('thread/backgroundTerminals/clean', { threadId })
  }
}

export function shellBody(line: string): string {
  const inner = /^(?:\S*\/)?(?:zsh|bash|sh|fish|dash) -l?i?c (.+)$/s.exec(line)?.[1]
  if (!inner) return line
  const part = /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)|([^\s'"\\]+)/gsy
  let out = ''
  while (part.lastIndex < inner.length) {
    const m = part.exec(inner)
    if (!m) return line
    out += m[1] ?? m[2]?.replace(/\\(["\\$`])/g, '$1') ?? m[3] ?? m[4]
  }
  return out
}
