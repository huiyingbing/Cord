// Claude Code adapter. Starts `claude -p` for each turn and streams JSON both ways.

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { APPROVAL_MODES, type EngineCapabilities, type EngineErrorKind, type EngineEvent, type EngineInput, type EngineModel, type EngineRun, type FollowUp, type QuotaWindow } from '../../contracts/engine.js'
import { cleanEnv, findBinary, locateBinary } from '../shared/env.js'
import { spawnJsonl } from '../shared/jsonl.js'
import { plainOutput, readTail } from '../shared/output.js'
import type { PidRegistry } from '../shared/pids.js'
import { runText } from '../shared/process.js'
import { isBackgroundRun } from '../shared/run-kind.js'
import { AsyncQueue } from '../shared/queue.js'
import type { RunTokens } from '../shared/tokens.js'
import type { EngineDriver, EngineStatus, LoginSession } from '../types.js'
import { quotaFromUsage } from './mapper.js'
import { ClaudeProcess } from './process.js'

const SETTING_SOURCES = 'user,project,local'

export const CLAUDE_SETTINGS = { autoMemoryEnabled: false }

export const CLAUDE_MEMORY_ENV = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }

export interface ClaudeDriverOptions {
  dataDir: string
  pids: PidRegistry
  binary?: string | null
  onRaw?: (message: unknown) => void
  tokens?: RunTokens
  onFollowUp?: (input: FollowUp) => boolean
}

const CLAUDE_STATE_ENV = { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDE_CODE_BG_TASKS_REPORT_RUNNING: '1' }

const WEEK_MS = String(7 * 24 * 60 * 60 * 1000)
export const CLAUDE_TIMEOUT_ENV = { BASH_MAX_TIMEOUT_MS: WEEK_MS, BASH_DEFAULT_BACKGROUND_TIMEOUT_MS: WEEK_MS }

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
  const processes = new Set<ClaudeProcess>()
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((l) => l())
  const owner = (id: string) => [...processes].find((p) => p.commands.has(id))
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
    const cwd = input.folders[0] ?? emptyDir
    const kept = input.sessionId === null ? undefined : [...processes].find((p) => p.sessionId === input.sessionId && p.open)
    if (kept && (input.followUp ? kept.waiting : kept.cwd === cwd)) return kept.begin(input)
    if (kept) void kept.dispose()
    const file = options.binary === undefined ? findBinary('claude') : options.binary
    if (!file || input.followUp) return failed(file ? 'crashed' : 'not_installed', file ? 'the turn is already gone' : 'claude not found')
    const resume = input.sessionId !== null
    const sessionId = input.sessionId ?? randomUUID()
    mkdirSync(cwd, { recursive: true })
    const token = input.mcp ? (options.tokens?.issue() ?? input.mcp.token) : null
    const started = new ClaudeProcess(
      {
        file,
        args: claudeArgs(input, sessionId, resume),
        cwd,
        env: { ...CLAUDE_MEMORY_ENV, ...CLAUDE_STATE_ENV, ...CLAUDE_TIMEOUT_ENV, ...(token && { CORD_TOKEN: token }) },
        pids: options.pids,
        tokens: options.tokens,
        onRaw: options.onRaw,
        followUp: (f) => options.onFollowUp?.(f) ?? false,
        changed,
        exited: () => processes.delete(started)
      },
      input,
      sessionId,
      token
    )
    processes.add(started)
    return started.begin(input, true)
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

    commands: () => [...processes].flatMap((p) => (p.conversationId === null ? [] : p.commands.list(p.conversationId))),
    onCommands(listener) {
      listeners.add(listener)
    },
    commandOutput(id) {
      const file = owner(id)?.commands.outputFile(id)
      const text = file ? readTail(file) : null
      return text === null ? null : plainOutput(text)
    },
    async stopCommand(id) {
      await owner(id)?.stopCommand(id)
    },
    async release(conversationId) {
      await Promise.all([...processes].filter((p) => p.conversationId === conversationId).map((p) => p.dispose()))
    },

    async dispose() {
      await Promise.all([...processes].map((p) => p.dispose()))
    }
  }
}

function failed(kind: EngineErrorKind, message: string): EngineRun {
  const events = new AsyncQueue<EngineEvent>()
  events.push({ type: 'error', kind, message })
  events.end()
  return { events, stop: async () => {}, respondApproval: async () => {}, setApprovalMode: () => {} }
}
