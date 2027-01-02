import { dirname, join } from 'node:path'
import type { RunningCommand } from '../../contracts/engine.js'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

const SHELL = 'local_bash'

interface Live {
  id: string
  description: string
  startedAt: number
}

export class ClaudeCommands {
  private live: Live[] = []
  private readonly asked = new Map<string, string>()
  private readonly calls = new Map<string, string>()
  private ended: string[] = []
  private dir: string | null = null

  take(message: unknown): boolean {
    const m = obj(message)
    if (m.type === 'assistant') {
      for (const b of arr(obj(m.message).content).map(obj)) {
        const command = str(obj(b.input).command)
        if (b.type === 'tool_use' && command) this.asked.set(str(b.id), command)
      }
    }
    if (m.type === 'user') {
      const text = arr(obj(m.message).content).map((b) => obj(b).content)
      const path = str(obj(m.tool_use_result).backgroundOutputPath) || /Output is being written to: (\/.+?\.output)\b/.exec(text.map((c) => (typeof c === 'string' ? c : JSON.stringify(c))).join('\n'))?.[1]
      if (path) this.dir = dirname(path)
    }
    if (m.type !== 'system') return false
    const id = str(m.task_id)
    if (m.subtype === 'task_started') {
      this.calls.set(id, str(m.tool_use_id))
      return this.live.some((t) => t.id === id)
    }
    if (m.subtype === 'task_notification') {
      const task = this.live.find((t) => t.id === id)
      if (task && (m.status === 'completed' || m.status === 'failed')) this.ended.push(this.nameOf(task) ?? this.commandOf(task))
      return false
    }
    if (m.subtype !== 'background_tasks_changed') return false
    const before = this.live.map((t) => t.id).join()
    this.live = arr(m.tasks)
      .map(obj)
      .filter((t) => t.task_type === SHELL)
      .map((t) => ({ id: str(t.task_id), description: str(t.description).trim(), startedAt: Number(t.start_time) || Date.now() }))
    return this.live.map((t) => t.id).join() !== before
  }

  private commandOf(task: Live): string {
    return this.asked.get(this.calls.get(task.id) ?? '') ?? task.description
  }

  private nameOf(task: Live): string | null {
    return task.description && !this.commandOf(task).startsWith(task.description.replace(/…$/, '')) ? task.description : null
  }

  get size(): number {
    return this.live.length
  }

  list(conversationId: string): RunningCommand[] {
    return this.live.map((t) => ({ id: t.id, engine: 'claude_code', conversationId, name: this.nameOf(t), command: this.commandOf(t), startedAt: t.startedAt }))
  }

  has(id: string): boolean {
    return this.live.some((t) => t.id === id)
  }

  outputFile(id: string): string | null {
    return this.dir && this.has(id) ? join(this.dir, `${id}.output`) : null
  }

  get finished(): boolean {
    return this.ended.length > 0
  }

  takeEnded(): string[] {
    return this.ended.splice(0)
  }

  clear(): boolean {
    const had = this.live.length > 0
    this.live = []
    return had
  }
}
