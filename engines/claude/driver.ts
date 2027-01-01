// Claude Code adapter. Starts `claude -p` for each turn and streams JSON both ways.

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { APPROVAL_MODES, type ApprovalDecision, type EngineCapabilities, type EngineEvent, type EngineInput, type EngineModel, type EngineRun, type QuotaWindow } from '../../contracts/engine.js'
import { readText } from '../shared/changes.js'
import { cleanEnv, findBinary, locateBinary } from '../shared/env.js'
import { spawnJsonl, type JsonlProcess } from '../shared/jsonl.js'
import type { PidRegistry } from '../shared/pids.js'
import { runText, terminate } from '../shared/process.js'
import { isBackgroundRun } from '../shared/run-kind.js'
import { composePrompt } from '../shared/prompt.js'
import { AsyncQueue } from '../shared/queue.js'
import { markAsks } from '../shared/asks.js'
import type { EngineDriver, EngineStatus, LoginSession } from '../types.js'
import { autoReply, ClaudeMapper, permissionReply, quotaFromUsage } from './mapper.js'

const SETTING_SOURCES = 'user,project,local'

export const CLAUDE_SETTINGS = { autoMemoryEnabled: false }

export const CLAUDE_MEMORY_ENV = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }

export interface ClaudeDriverOptions {
  dataDir: string
  pids: PidRegistry
  binary?: string | null
  onRaw?: (message: unknown) => void
}

const CLAUDE_STATE_ENV = { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDE_CODE_BG_TASKS_REPORT_RUNNING: '1' }

export function claudeArgs(input: EngineInput, sessionId: string, resume: boolean): string[] {
  const setup = isBackgroundRun(input)
    ? ['--setting-sources', 'project,local', '--strict-mcp-config', '--disable-slash-commands', '--tools', '']
    : ['--setting-sources', SETTING_SOURCES]
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...setup,
    '--settings', JSON.stringify(CLAUDE_SETTINGS),
    '--permission-prompt-tool', 'stdio',
    '--permission-mode', input.approvalMode,
    '--model', input.model
  ]
  if (input.cordRules) args.push('--append-system-prompt', input.cordRules)
  if (input.effort) args.push('--effort', input.effort)
  for (const folder of input.folders.slice(1)) args.push('--add-dir', folder)
  if (input.mcp) {
    args.push('--mcp-config', JSON.stringify({ mcpServers: { cord: { type: 'http', alwaysLoad: true, url: input.mcp.url, headers: { Authorization: 'Bearer ${CORD_TOKEN}' } } } }))
    args.push('--allowedTools', 'mcp__cord')
  }
  args.push(resume ? '--resume' : '--session-id', sessionId)
  return args
}

type Json = Record<string, unknown>

export function claudeModel(m: Json, defaultEffort: unknown): EngineModel {
  const efforts = (Array.isArray(m.supportedEffortLevels) ? (m.supportedEffortLevels as string[]) : []).map((id) => ({ id, label: id }))
  return {
    id: String(m.value),
    label: String(m.displayName ?? m.value),
    ...(typeof m.description === 'string' && m.description ? { description: m.description } : {}),
    efforts,
    defaultEffort: efforts.some((e) => e.id === defaultEffort) ? String(defaultEffort) : null
  }
}

export function createClaudeDriver(options: ClaudeDriverOptions): EngineDriver {
  const binary = async () => (options.binary === undefined ? locateBinary('claude') : options.binary)
  const emptyDir = join(options.dataDir, 'engine-cwd', 'claude')
  const running = new Set<JsonlProcess>()
  let capabilities: Promise<EngineCapabilities> | null = null

  type Ask = (request: Json) => Promise<Json | null>

  async function probe<R>(talk: (ask: Ask) => Promise<R>): Promise<R | null> {
    const file = await binary()
    if (!file) return null
    mkdirSync(emptyDir, { recursive: true })
    const waiting = new Map<string, (value: Json | null) => void>()
    let closed = false
    const p = spawnJsonl(file, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--restricted', '--strict-mcp-config', '--tools', ''], {
      cwd: emptyDir,
      env: cleanEnv(),
      onMessage: (message) => {
        const m = message as { type?: string; response?: { request_id?: string; subtype?: string; response?: Json } }
        if (m.type !== 'control_response') return
        const id = m.response?.request_id ?? ''
        waiting.get(id)?.(m.response?.subtype === 'success' ? (m.response.response ?? {}) : null)
        waiting.delete(id)
      }
    })
    options.pids.add(p.pid, 'claude')
    const timer = setTimeout(() => p.proc.kill('SIGKILL'), 20000)
    void p.exited.then(() => {
      closed = true
      clearTimeout(timer)
      options.pids.remove(p.pid)
      for (const resolve of waiting.values()) resolve(null)
      waiting.clear()
    })
    const ask: Ask = (request) =>
      new Promise((resolve) => {
        if (closed) return resolve(null)
        const id = `cord-${randomUUID()}`
        waiting.set(id, resolve)
        p.write({ type: 'control_request', request_id: id, request })
      })
    try {
      return await talk(ask)
    } finally {
      p.endInput()
    }
  }

  async function loadCapabilities(): Promise<EngineCapabilities> {
    const result = await probe(async (ask) => {
      const info = await ask({ subtype: 'initialize' })
      const list = Array.isArray(info?.models) ? (info.models as Json[]).filter((m) => typeof m.value === 'string') : []
      const models: EngineModel[] = []
      for (const m of list) {
        if (m.value === 'default') continue
        const switched = Array.isArray(m.supportedEffortLevels) ? await ask({ subtype: 'apply_flag_settings', settings: { model: m.value } }) : null
        const applied = switched && ((await ask({ subtype: 'get_settings' }))?.applied as Json | undefined)
        models.push(claudeModel(m, applied && applied.model === m.resolvedModel ? applied.effort : null))
      }
      return { list, models }
    })
    if (!result?.models.length) throw new Error('claude models unavailable')
    const { list, models } = result
    const fallback = list.find((m) => m.value === 'default')
    const defaultModel =
      list.find((m) => m.value !== 'default' && m.resolvedModel && m.resolvedModel === fallback?.resolvedModel)?.value ?? models[0]?.id ?? null
    return {
      engine: 'claude_code',
      canReadQuota: true,
      canApproveMidTurn: true,
      canSteer: false,
      models,
      defaultModel: defaultModel ? String(defaultModel) : null,
      approvalModes: APPROVAL_MODES.claude_code.modes.map((id) => ({ id, label: id })),
      defaultApprovalMode: APPROVAL_MODES.claude_code.fallback,
      efforts: models.find((m) => m.id === defaultModel)?.efforts ?? []
    }
  }

  function start(input: EngineInput): EngineRun {
    const events = new AsyncQueue<EngineEvent>()
    const cwd = input.folders[0] ?? emptyDir
    const mapper = new ClaudeMapper({ cwd, read: readText })
    let mode = input.approvalMode
    const switches = new Map<string, string>()
    const mark = markAsks()
    const file = options.binary === undefined ? findBinary('claude') : options.binary
    const notInstalled: EngineRun = {
      events,
      stop: async () => {},
      respondApproval: async () => {},
      setApprovalMode: () => {}
    }
    if (!file) {
      events.push({ type: 'error', kind: 'not_installed', message: 'claude not found' })
      events.end()
      return notInstalled
    }
    const resume = input.sessionId !== null
    const sessionId = input.sessionId ?? randomUUID()
    events.push({ type: 'session', sessionId })
    mkdirSync(cwd, { recursive: true })
    const p = spawnJsonl(file, claudeArgs(input, sessionId, resume), {
      cwd,
      env: cleanEnv({ ...CLAUDE_MEMORY_ENV, ...CLAUDE_STATE_ENV, ...(input.mcp ? { CORD_TOKEN: input.mcp.token } : {}) }),
      onMessage: (message) => {
        options.onRaw?.(message)
        const reply = autoReply(message)
        if (reply) return void p.write(reply)
        const answer = (message as { response?: { request_id?: string; subtype?: string } }).response
        const next = switches.get(answer?.request_id ?? '')
        if (next && answer?.subtype === 'success') mode = next
        for (const event of mapper.handle(message)) events.push(event.type === 'approval_request' ? { ...event, request: mark(event.request, mode) } : event)
        if (mapper.finished) {
          p.endInput()
          if (mapper.helpers > 0) void terminate(p, 0)
        }
      }
    })
    running.add(p)
    options.pids.add(p.pid, 'claude')
    void p.exited.then(({ stderr }) => {
      running.delete(p)
      options.pids.remove(p.pid)
      for (const event of mapper.exited(stderr)) events.push(event)
      events.end()
    })
    p.write({ type: 'user', message: { role: 'user', content: composePrompt(input) } })

    return {
      events,
      async stop() {
        if (mapper.finished) return void (await p.exited)
        mapper.stopRequested = true
        p.write({ type: 'control_request', request_id: `stop-${randomUUID()}`, request: { subtype: 'interrupt' } })
        p.endInput()
        await terminate(p)
      },
      async respondApproval(requestId: string, decision: ApprovalDecision) {
        const ask = mapper.permissionAsks.get(requestId)
        if (!ask) return
        mapper.permissionAsks.delete(requestId)
        p.write(
          permissionReply(requestId, decision === 'approve' ? { behavior: 'allow', updatedInput: ask.input } : { behavior: 'deny', message: 'The user declined this action.' })
        )
      },
      setApprovalMode(next: string) {
        if (next === 'plan' || mapper.finished || mapper.stopRequested) return
        const id = `mode-${randomUUID()}`
        switches.set(id, next)
        p.write({ type: 'control_request', request_id: id, request: { subtype: 'set_permission_mode', mode: next } })
      }
    }
  }

  return {
    id: 'claude_code',
    capabilities: () => (capabilities ??= loadCapabilities().catch((error: unknown) => {
      capabilities = null
      throw error
    })),
    start,
    invalidate() {
      capabilities = null
    },

    async status(): Promise<EngineStatus> {
      const file = await binary()
      if (!file) return { engine: 'claude_code', installed: false, version: null, loggedIn: false, plan: null }
      const [version, raw] = await Promise.all([runText(file, ['--version'], cleanEnv()), runText(file, ['auth', 'status', '--json'], cleanEnv())])
      let loggedIn = false
      let plan: string | null = null
      try {
        const s = JSON.parse(raw ?? '{}') as { loggedIn?: unknown; subscriptionType?: unknown }
        loggedIn = s.loggedIn === true
        plan = typeof s.subscriptionType === 'string' ? s.subscriptionType : null
      } catch {}
      return { engine: 'claude_code', installed: true, version: version?.trim().split(/\s+/)[0] ?? null, loggedIn, plan }
    },

    async login(): Promise<LoginSession> {
      const file = await binary()
      if (!file) return { done: Promise.resolve({ ok: false }), cancel: async () => {} }
      mkdirSync(emptyDir, { recursive: true })
      const p = spawnJsonl(file, ['auth', 'login', '--claudeai'], { cwd: emptyDir, env: cleanEnv(), onMessage: () => {} })
      options.pids.add(p.pid, 'claude')
      const done = p.exited.then(({ code }) => {
        options.pids.remove(p.pid)
        capabilities = null
        return { ok: code === 0 }
      })
      return {
        done,
        async cancel() {
          p.proc.kill('SIGTERM')
          await done
        }
      }
    },

    async readQuota(): Promise<QuotaWindow[] | null> {
      const usage = await probe((ask) => ask({ subtype: 'get_usage' }))
      if (!usage || usage.rate_limits_available !== true) return null
      const windows = quotaFromUsage((usage.rate_limits ?? {}) as Record<string, unknown>)
      return windows.length ? windows : null
    },

    async dispose() {
      await Promise.all([...running].map(async (p) => {
        p.proc.kill('SIGTERM')
        await terminate(p, 2000)
      }))
    }
  }
}
