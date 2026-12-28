import { cleanEnv } from '../shared/env.js'
import { spawnJsonl, type JsonlProcess } from '../shared/jsonl.js'
import type { PidRegistry } from '../shared/pids.js'
import { terminate } from '../shared/process.js'

type Json = Record<string, unknown>

export function codexConfig(): string[] {
  return [
    'analytics.enabled=false',
    'check_for_update_on_startup=false',
    'web_search="disabled"',
    'features.memories=false'
  ]
}

const QUICK = new Set(['initialize', 'account/read', 'config/read', 'account/rateLimits/read', 'model/list'])

export class NoReply extends Error {}

export interface CodexConnectionOptions {
  version: string
  replyLimitMs: number
  inUse(): boolean
}

export class CodexConnection {
  private readonly p: JsonlProcess
  private next = 0
  private readonly waiting = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void; method: string; timer: ReturnType<typeof setTimeout> | undefined }>()
  private readonly notificationListeners = new Set<(method: string, params: Json) => void>()
  private readonly requestListeners = new Set<(id: number | string, method: string, params: Json) => boolean>()
  private readonly exitListeners = new Set<(detail: string) => void>()
  private closing: Promise<void> | null = null
  readonly ready: Promise<void>
  readonly path: string | undefined
  alive = true

  constructor(file: string, cwd: string, pids: PidRegistry, private readonly options: CodexConnectionOptions) {
    const env = cleanEnv()
    this.path = env.PATH
    this.p = spawnJsonl(file, ['app-server', '--stdio', ...codexConfig().flatMap((c) => ['-c', c])], {
      cwd,
      env,
      onMessage: (m) => this.take(m as Json)
    })
    pids.add(this.p.pid, 'codex')
    void this.p.exited.then(({ code, stderr }) => {
      this.alive = false
      pids.remove(this.p.pid)
      const detail = `codex app-server exited ${String(code)} ${stderr.slice(-600)}`
      for (const w of this.waiting.values()) {
        clearTimeout(w.timer)
        w.reject(new Error(`${w.method}: ${detail}`))
      }
      this.waiting.clear()
      for (const l of this.exitListeners) l(detail)
    })
    this.ready = this.request('initialize', {
      clientInfo: { name: 'cord', title: 'Cord', version: options.version },
      capabilities: { experimentalApi: true }
    }).then(() => this.p.write({ method: 'initialized' }))
  }

  private take(m: Json): void {
    const id = m.id as number | string | undefined
    const method = typeof m.method === 'string' ? m.method : null
    if (method && id !== undefined && id !== null) {
      const params = (m.params ?? {}) as Json
      let handled = false
      for (const l of this.requestListeners) handled = l(id, method, params) || handled
      if (!handled) this.respondError(id, 'unsupported')
      return
    }
    if (id !== undefined && id !== null) {
      const w = this.waiting.get(id as number)
      if (!w) return
      this.waiting.delete(id as number)
      clearTimeout(w.timer)
      const error = m.error as { message?: string } | undefined
      if (error) w.reject(new Error(`${w.method}: ${error.message ?? 'error'}`))
      else w.resolve((m.result ?? {}) as Json)
      return
    }
    if (method) for (const l of this.notificationListeners) l(method, (m.params ?? {}) as Json)
  }

  request(method: string, params: Json): Promise<Json> {
    if (!this.alive) return Promise.reject(new Error(`${method}: codex app-server is not running`))
    return new Promise((resolve, reject) => {
      const id = ++this.next
      const timer = QUICK.has(method) ? setTimeout(() => this.giveUp(id), this.options.replyLimitMs) : undefined
      this.waiting.set(id, { resolve, reject, method, timer })
      this.p.write({ id, method, params })
    })
  }

  private giveUp(id: number): void {
    const w = this.waiting.get(id)
    this.waiting.delete(id)
    w?.reject(new NoReply(`${w.method}: no reply from codex app-server`))
    if (!this.options.inUse()) void this.close()
  }

  get idle(): boolean {
    return this.waiting.size === 0
  }

  respond(id: number | string, result: Json): void {
    this.p.write({ id, result })
  }

  respondError(id: number | string, message: string): void {
    this.p.write({ id, error: { code: -32601, message } })
  }

  onNotification(l: (method: string, params: Json) => void): () => void {
    this.notificationListeners.add(l)
    return () => this.notificationListeners.delete(l)
  }

  onRequest(l: (id: number | string, method: string, params: Json) => boolean): () => void {
    this.requestListeners.add(l)
    return () => this.requestListeners.delete(l)
  }

  onExit(l: (detail: string) => void): () => void {
    this.exitListeners.add(l)
    return () => this.exitListeners.delete(l)
  }

  close(): Promise<void> {
    this.alive = false
    return (this.closing ??= (async () => {
      this.p.endInput()
      this.p.proc.kill('SIGTERM')
      await terminate(this.p, 2000)
    })())
  }
}
