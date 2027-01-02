import { randomUUID } from 'node:crypto'
import type { ApprovalDecision, EngineEvent, EngineInput, EngineRun, FollowUp } from '../../contracts/engine.js'
import { markAsks } from '../shared/asks.js'
import { readText } from '../shared/changes.js'
import { cleanEnv } from '../shared/env.js'
import { spawnJsonl, type JsonlProcess } from '../shared/jsonl.js'
import type { PidRegistry } from '../shared/pids.js'
import { terminate, within } from '../shared/process.js'
import { composePrompt } from '../shared/prompt.js'
import { AsyncQueue } from '../shared/queue.js'
import type { RunTokens } from '../shared/tokens.js'
import { ClaudeCommands } from './commands.js'
import { autoReply, ClaudeMapper, permissionReply } from './mapper.js'

type Json = Record<string, unknown>

const ASK_MS = 5000
const STOP_MS = 10_000
const LINGER_MS = 10_000
const UNSURE_MS = 3000

export interface ClaudeProcessHost {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  pids: PidRegistry
  tokens?: RunTokens
  onRaw?: (message: unknown) => void
  followUp(input: FollowUp): boolean
  changed(): void
  exited(): void
}

interface Turn {
  input: EngineInput
  events: AsyncQueue<EngineEvent>
  mapper: ClaudeMapper
  mark: ReturnType<typeof markAsks>
  sent: boolean
}

export class ClaudeProcess {
  readonly commands = new ClaudeCommands()
  readonly cwd: string
  private readonly p: JsonlProcess
  private turn: Turn | null = null
  private state = ''
  private readonly watching = new Set<{ when: (state: string) => boolean; done: () => void }>()
  private readonly asking = new Map<string, (ok: boolean) => void>()
  private held: unknown[] | null = null
  private muted = false
  private closing = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private unsure: ReturnType<typeof setTimeout> | undefined
  private model: string
  private effort: string | null
  private folders: string[]
  private mode: string
  private adjusting = Promise.resolve()

  constructor(private readonly host: ClaudeProcessHost, input: EngineInput, readonly sessionId: string, private readonly token: string | null) {
    this.cwd = host.cwd
    this.conversationId = input.conversationId
    this.model = input.model
    this.effort = input.effort
    this.folders = input.folders
    this.mode = input.approvalMode
    this.p = spawnJsonl(host.file, host.args, { cwd: host.cwd, env: cleanEnv(host.env), onMessage: (m) => this.take(m) })
    host.pids.add(this.p.pid, 'claude')
    void this.p.exited.then(({ stderr }) => this.gone(stderr))
  }

  readonly conversationId: string | null

  get open(): boolean {
    return !this.closing && this.turn === null
  }

  get waiting(): boolean {
    return this.held !== null
  }

  begin(input: EngineInput, first = false): EngineRun {
    const turn: Turn = {
      input,
      events: new AsyncQueue<EngineEvent>(),
      mapper: new ClaudeMapper({ cwd: this.cwd, read: readText }, input.followUp),
      mark: markAsks(),
      sent: input.followUp
    }
    this.turn = turn
    clearTimeout(this.timer)
    if (this.token && input.mcp) this.host.tokens?.use(this.token, input.mcp.token)
    if (input.followUp) {
      turn.events.push({ type: 'session', sessionId: this.sessionId })
      this.switchMode(input.approvalMode)
    }
    else if (first) this.say(turn)
    else this.adjusting = this.adjusting.then(() => this.adjust(turn))
    const held = this.held ?? []
    this.held = null
    for (const m of held) if (this.turn === turn) this.feed(turn, m)
    return {
      events: turn.events,
      stop: () => this.stop(turn),
      respondApproval: async (requestId: string, decision: ApprovalDecision) => {
        const ask = turn.mapper.permissionAsks.get(requestId)
        if (!ask) return
        turn.mapper.permissionAsks.delete(requestId)
        this.p.write(
          permissionReply(requestId, decision === 'approve' ? { behavior: 'allow', updatedInput: ask.input } : { behavior: 'deny', message: 'The user declined this action.' })
        )
      },
      setApprovalMode: (next: string) => {
        if (next !== 'plan' && this.turn === turn && !turn.mapper.stopRequested) this.switchMode(next)
      }
    }
  }

  private say(turn: Turn): void {
    turn.sent = true
    turn.events.push({ type: 'session', sessionId: this.sessionId })
    this.p.write({ type: 'user', message: { role: 'user', content: composePrompt(turn.input) } })
  }

  private async adjust(turn: Turn): Promise<void> {
    const { model, effort, folders, approvalMode } = turn.input
    const over = () => this.turn !== turn || turn.mapper.stopRequested
    if (this.muted) await within(this.until((s) => s === 'idle'), ASK_MS)
    if (over()) return
    this.muted = false
    if (model !== this.model && (await this.ask({ subtype: 'set_model', model }))) this.model = model
    const strength = effort !== this.effort
    const reach = folders.slice(1).join('\n') !== this.folders.slice(1).join('\n')
    if ((strength || reach) && !over()) {
      const settings = { ...(strength && { effortLevel: effort }), ...(reach && { permissions: { additionalDirectories: folders.slice(1) } }) }
      if (await this.ask({ subtype: 'apply_flag_settings', settings })) {
        if (strength) this.effort = effort
        this.folders = folders
      }
    }
    if (!over()) await new Promise<void>((done) => this.switchMode(approvalMode, done))
    if (!over()) this.say(turn)
  }

  private switchMode(mode: string, done: () => void = () => {}): void {
    if (mode === 'plan') this.request({ subtype: 'set_permission_mode', mode: 'manual' })
    this.request({ subtype: 'set_permission_mode', mode }, (ok) => {
      if (ok) this.mode = mode
      done()
    })
  }

  private request(request: Json, done: (ok: boolean) => void = () => {}): void {
    const id = `cord-${randomUUID()}`
    const timer = setTimeout(() => this.answer(id, false), ASK_MS)
    this.asking.set(id, (ok) => {
      clearTimeout(timer)
      done(ok)
    })
    this.p.write({ type: 'control_request', request_id: id, request })
  }

  private ask(request: Json): Promise<boolean> {
    return new Promise((resolve) => this.request(request, resolve))
  }

  private answer(id: string, ok: boolean): void {
    const done = this.asking.get(id)
    this.asking.delete(id)
    done?.(ok)
  }

  private until(when: (state: string) => boolean): Promise<void> {
    if (when(this.state)) return Promise.resolve()
    return new Promise((resolve) => {
      const entry = { when, done: () => (this.watching.delete(entry), resolve()) }
      this.watching.add(entry)
    })
  }

  private take(message: unknown): void {
    this.host.onRaw?.(message)
    const reply = autoReply(message)
    if (reply) return this.p.write(reply)
    const m = message as { type?: string; subtype?: string; state?: string; request_id?: string; request?: { subtype?: string }; response?: { request_id?: string; subtype?: string } }
    if (m.type === 'control_response') return this.answer(m.response?.request_id ?? '', m.response?.subtype === 'success')
    if (this.commands.take(message)) this.host.changed()
    if (m.type === 'system' && m.subtype === 'session_state_changed') {
      this.state = m.state ?? ''
      for (const entry of [...this.watching]) if (entry.when(this.state)) entry.done()
    }
    const starting = m.type === 'system' && m.subtype === 'session_state_changed' && m.state === 'running'
    if (this.muted) {
      if (this.state === 'idle') this.muted = false
    } else if (this.turn?.mapper.staying && m.type === 'system' && m.subtype === 'init') this.pass(this.turn, message)
    else if (this.turn) this.feed(this.turn, message)
    else if (this.held) this.held.push(message)
    else if (starting && this.closing) void terminate(this.p, 0)
    else if (starting) this.offer(message)
    if (m.type === 'control_request' && m.request?.subtype === 'can_use_tool' && (this.muted || (!this.turn && !this.held))) {
      this.p.write(permissionReply(m.request_id ?? '', { behavior: 'deny', message: 'The user is not available.' }))
    }
    this.rest()
  }

  private feed(turn: Turn, message: unknown): void {
    clearTimeout(this.unsure)
    for (const event of turn.mapper.handle(message)) {
      turn.events.push(event.type === 'approval_request' ? { ...event, request: turn.mark(event.request, this.mode) } : event)
    }
    if (turn.mapper.finished) this.end(turn)
    else if (turn.mapper.unsure) this.unsure = setTimeout(() => this.end(turn, turn.mapper.settle()), UNSURE_MS)
  }

  private pass(turn: Turn, message: unknown): void {
    const events = turn.mapper.passed()
    if (!events) return this.request({ subtype: 'interrupt' })
    this.finish(turn, events)
    this.offer({ type: 'system', subtype: 'session_state_changed', state: 'running' }, message)
  }

  private finish(turn: Turn, events: EngineEvent[]): void {
    clearTimeout(this.unsure)
    this.turn = null
    for (const e of events) turn.events.push(e)
    turn.events.end()
  }

  private end(turn: Turn, events: EngineEvent[] = []): void {
    if (this.turn !== turn) return
    this.finish(turn, events)
    const ended = this.commands.takeEnded().length > 0
    const loose = turn.mapper.helpers > 0
    if (loose && this.commands.size === 0) {
      this.closing = true
      void terminate(this.p, 0)
    } else if (loose || this.state === 'running' || this.state === 'requires_action') {
      this.muted = true
      if (loose) this.request({ subtype: 'interrupt' })
    }
    if (this.commands.size === 0 && !ended) this.close()
    else this.rest()
  }

  private rest(): void {
    clearTimeout(this.timer)
    if (!this.turn && !this.held && !this.closing && this.commands.size === 0) this.timer = setTimeout(() => this.close(), LINGER_MS)
  }

  private close(): void {
    clearTimeout(this.timer)
    this.closing = true
    this.p.endInput()
  }

  private offer(...messages: unknown[]): void {
    this.held = messages
    setImmediate(() => {
      if (!this.held || this.closing) return
      const { conversationId, sessionId } = this
      const commands = this.commands.takeEnded()
      if (conversationId !== null && this.host.followUp({ engine: 'claude_code', conversationId, sessionId, commands })) return
      this.held = null
      this.muted = this.state !== 'idle'
      this.request({ subtype: 'interrupt' })
      this.rest()
    })
  }

  private async stop(turn: Turn): Promise<void> {
    if (this.turn !== turn) return turn.events.whenEnded
    turn.mapper.stopRequested = true
    if (!turn.sent) return this.end(turn, [{ type: 'turn_end', reason: 'stopped' }])
    if (this.commands.size === 0 && !this.commands.finished) {
      this.closing = true
      this.request({ subtype: 'interrupt' })
      this.p.endInput()
      return terminate(this.p)
    }
    turn.mapper.staying = true
    if (this.state === 'idle') await within(this.until((s) => s !== 'idle'), 1000)
    this.request({ subtype: 'interrupt' })
    if (await within(turn.events.whenEnded, STOP_MS)) return
    this.closing = true
    await terminate(this.p, 0)
  }

  async stopCommand(id: string): Promise<void> {
    if (!this.commands.has(id)) return
    this.request({ subtype: 'stop_task', task_id: id })
    for (const until = Date.now() + ASK_MS; this.commands.has(id) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20))
    if (this.commands.has(id)) throw new Error('command still running')
  }

  async dispose(): Promise<void> {
    this.closing = true
    await terminate(this.p, 0)
  }

  private gone(stderr: string): void {
    this.closing = true
    clearTimeout(this.timer)
    this.host.pids.remove(this.p.pid)
    if (this.token) this.host.tokens?.drop(this.token)
    for (const id of [...this.asking.keys()]) this.answer(id, false)
    this.held = null
    if (this.turn) this.end(this.turn, this.turn.mapper.exited(stderr))
    this.host.exited()
    if (this.commands.clear()) this.host.changed()
  }
}
