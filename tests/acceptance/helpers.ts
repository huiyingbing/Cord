import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CoreBackups } from '../../contracts/backup.js'
import type { CoreApi, CoreDeps, CreateCore } from '../../contracts/core.js'
import type { FileRef } from '../../contracts/conversation.js'
import type { EngineContext } from '../../contracts/workspace.js'
import type {
  ApprovalDecision,
  EngineAdapter,
  EngineCapabilities,
  EngineEvent,
  EngineId,
  EngineInput,
  EngineRun
} from '../../contracts/engine.js'

export async function loadCreateCore(): Promise<CreateCore> {
  const entry = '../../core/index.ts'
  const mod = (await import(/* @vite-ignore */ entry)) as { createCore?: CreateCore }
  if (typeof mod.createCore !== 'function') throw new Error('core/index.ts does not export createCore')
  return mod.createCore
}

export async function loadBackups(): Promise<CoreBackups> {
  const entry = '../../core/index.ts'
  const mod = (await import(/* @vite-ignore */ entry)) as Partial<CoreBackups>
  const { listBackups, inspectBackup, restoreBackup } = mod
  if (!listBackups || !inspectBackup || !restoreBackup) throw new Error('core/index.ts does not export the backup methods')
  return { listBackups, inspectBackup, restoreBackup }
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'cord-acceptance-'))
}

export async function waitFor(check: () => boolean, what = 'the condition'): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 2000) throw new Error(`Waited 2 seconds, but ${what} still isn't met`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

export class FakeRun implements EngineRun {
  readonly approvals: { requestId: string; decision: ApprovalDecision }[] = []
  readonly modes: string[] = []
  stopRequested = false
  private queue: EngineEvent[] = []
  private done = false
  private wake: (() => void) | null = null
  private exited: (() => void) | null = null

  constructor(readonly input: EngineInput) {}

  readonly events: AsyncIterable<EngineEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<EngineEvent>> => {
        while (this.queue.length === 0 && !this.done) await new Promise<void>((r) => (this.wake = r))
        const value = this.queue.shift()
        return value ? { value, done: false } : { value: undefined, done: true }
      }
    })
  }

  emit(event: EngineEvent): void {
    this.queue.push(event)
    this.wake?.()
  }

  end(): void {
    this.done = true
    this.wake?.()
  }

  text(text: string): void {
    this.emit({ type: 'text_delta', text })
  }

  finish(): void {
    this.emit({ type: 'turn_end', reason: 'completed' })
    this.end()
  }

  fail(kind: Extract<EngineEvent, { type: 'error' }>['kind']): void {
    this.emit({ type: 'error', kind, message: `fake ${kind}` })
    this.end()
  }

  lose(): void {
    this.emit({ type: 'session_lost' })
    this.end()
  }

  compact(): void {
    this.emit({ type: 'compacted' })
  }

  stop(): Promise<void> {
    this.stopRequested = true
    return new Promise((r) => (this.exited = r))
  }

  exit(): void {
    this.emit({ type: 'turn_end', reason: 'stopped' })
    this.end()
    this.exited?.()
  }

  async respondApproval(requestId: string, decision: ApprovalDecision): Promise<void> {
    this.approvals.push({ requestId, decision })
  }

  setApprovalMode(mode: string): void {
    this.modes.push(mode)
  }
}

export const FAKE_CAPABILITIES = (engine: EngineId): EngineCapabilities => ({
  engine,
  canReadQuota: false,
  canApproveMidTurn: true,
  canSteer: false,
  models: [
    { id: `${engine}-model-a`, label: 'A' },
    { id: `${engine}-model-b`, label: 'B' }
  ],
  defaultModel: `${engine}-model-a`,
  approvalModes: [{ id: 'ask', label: 'Ask me first' }],
  defaultApprovalMode: 'ask',
  efforts: []
})

export class FakeEngine implements EngineAdapter {
  readonly runs: FakeRun[] = []
  readonly summaries: FakeRun[] = []
  summaryReply: string | { fail: Extract<EngineEvent, { type: 'error' }>['kind'] } | 'hold' | null = null
  readonly overviews: FakeRun[] = []
  overviewReply: string | { fail: Extract<EngineEvent, { type: 'error' }>['kind'] } | 'hold' | null = null
  constructor(readonly id: EngineId) {}
  capabilities = async (): Promise<EngineCapabilities> => FAKE_CAPABILITIES(this.id)
  start(input: EngineInput): EngineRun {
    const run = new FakeRun(input)
    if (input.mcp === null && input.sessionId === null && input.folders.length === 0 && input.allowedTools.length === 0) {
      const overview = input.prompt.includes('"workItem"')
      ;(overview ? this.overviews : this.summaries).push(run)
      const reply = overview ? this.overviewReply : this.summaryReply
      if (reply === 'hold') return run
      if (reply && typeof reply === 'object') run.fail(reply.fail)
      else {
        if (reply) run.text(reply)
        run.finish()
      }
      return run
    }
    this.runs.push(run)
    return run
  }
  get last(): FakeRun {
    const run = this.runs.at(-1)
    if (!run) throw new Error('The agent has not been started yet')
    return run
  }
}

let n = 0

export const FAKE_ENGINE_CONTEXT: EngineContext[] = (['codex', 'claude_code'] as const).map((engine) => {
  const caps = FAKE_CAPABILITIES(engine)
  return { engine, available: true, models: caps.models, defaultModel: caps.defaultModel, quota: null, approvalModes: caps.approvalModes, defaultApprovalMode: caps.defaultApprovalMode }
})

export const FAKE_MCP_URL = 'http://127.0.0.1:9/mcp'

export function fakeDeps(dataDir: string, overrides: Partial<CoreDeps> = {}): CoreDeps {
  return {
    appVersion: '0.0.0-test',
    dataDir,
    now: () => Date.UTC(2026, 11, 15, 9, 0, 0),
    newId: () => `id-${++n}`,
    t: (key, params) =>
      params && Object.keys(params).length
        ? `${key}{${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(',')}}`
        : key,
    engines: { codex: new FakeEngine('codex'), claude_code: new FakeEngine('claude_code') },
    engineContext: () => FAKE_ENGINE_CONTEXT,
    mcpUrl: FAKE_MCP_URL,
    ...overrides
  }
}

let rpc = 0

export async function callTool(core: CoreApi, run: FakeRun, name: string, args: unknown) {
  const token = run.input.mcp?.token
  if (!token) throw new Error('This turn has no MCP token')
  return core.handleMcp(token, { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
}

export function toolFailed(reply: { status: number; body: unknown }): boolean {
  const body = reply.body as { error?: unknown; result?: { isError?: boolean } } | null
  return reply.status !== 200 || !!body?.error || body?.result?.isError === true
}

export function toolText(reply: { status: number; body: unknown }): string {
  const body = reply.body as { result?: { content?: { text: string }[] } } | null
  return (body?.result?.content ?? []).map((c) => c.text).join('\n')
}

export function rows(text: string): Record<string, unknown>[] {
  return text.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Record<string, unknown>)
}

export function inDirectory(input: EngineInput, id: string): { id?: string; planId?: string; name: string; deadline?: string; unfinished?: number; read: 'no' | 'yes' | 'changed' } | undefined {
  for (const line of input.cordInstructions.split('\n')) {
    if (!line.startsWith('{') || !line.includes(`"${id}"`)) continue
    const row = JSON.parse(line) as { id?: string; planId?: string; name: string; read: 'no' | 'yes' | 'changed' }
    if (row.id === id || row.planId === id) return row
  }
}

export function refTo(text: string, path: string, from = 0): FileRef {
  const mention = '@' + path.slice(path.lastIndexOf('/') + 1)
  const start = text.indexOf(mention, from)
  if (start < 0) throw new Error(`The text does not contain ${mention}`)
  return { start, end: start + mention.length, path }
}

export const nameLine = (name: string) => `record.workspaceName{name=${name}}`
