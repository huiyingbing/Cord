// Codex adapter. Keeps one `codex app-server` process running and maps its events.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { APPROVAL_MODES, type ApprovalDecision, type EngineCapabilities, type EngineEvent, type EngineInput, type EngineModel, type EngineRun, type QuotaWindow } from '../../contracts/engine.js'
import { cleanEnv, findBinary } from '../shared/env.js'
import type { PidRegistry } from '../shared/pids.js'
import { runText } from '../shared/process.js'
import { composePrompt } from '../shared/prompt.js'
import { AsyncQueue } from '../shared/queue.js'
import type { EngineDriver, EngineStatus, LoginSession } from '../types.js'
import { CodexConnection } from './connection.js'
import { isBackgroundRun } from '../shared/run-kind.js'
import { approvalFromCodex, CODEX_APPROVAL_METHODS, isApprovalElicitation, classifyCodexRequestError, CodexMapper, codexApprovalResult, quotaFromCodex } from './mapper.js'

type Json = Record<string, unknown>

const { modes: MODES, fallback: FALLBACK } = APPROVAL_MODES.codex
type CodexMode = (typeof MODES)[number]

export function codexTurnSettings(mode: string, folders: readonly string[] = []): { thread: Json; turn: Json } {
  const m = (MODES as readonly string[]).includes(mode) ? (mode as CodexMode) : FALLBACK
  const approval = { approvalPolicy: 'on-request', approvalsReviewer: m === 'auto_review' ? 'auto_review' : 'user' }
  const readOnly = m === 'read_only'
  return {
    thread: { ...approval, sandbox: readOnly ? 'read-only' : 'workspace-write' },
    turn: { ...approval, sandboxPolicy: readOnly ? { type: 'readOnly' } : { type: 'workspaceWrite', writableRoots: folders.slice(1) } }
  }
}

const BACKGROUND_FEATURES_OFF = [
  'multi_agent', 'multi_agent_v2', 'apps', 'plugins', 'remote_plugin', 'image_generation', 'browser_use',
  'browser_use_external', 'computer_use', 'in_app_browser', 'tool_suggest', 'goals', 'hooks'
]

export function codexThreadConfig(input: Pick<EngineInput, 'allowedTools' | 'mcp' | 'folders'>): Json {
  const background = isBackgroundRun(input)
  return {
    web_search: input.allowedTools.includes('web_search') ? 'live' : 'disabled',
    ...(input.mcp
      ? { 'mcp_servers.cord': { url: input.mcp.url, http_headers: { Authorization: `Bearer ${input.mcp.token}` }, default_tools_approval_mode: 'approve' } }
      : {}),
    ...(background
      ? {
          ...Object.fromEntries(BACKGROUND_FEATURES_OFF.map((k) => [`features.${k}`, false])),
          'skills.include_instructions': false,
          'mcp_servers.node_repl': { enabled: false, command: '/usr/bin/false' }
        }
      : {})
  }
}

export function codexModel(m: Json, configured: unknown): EngineModel {
  const efforts = (Array.isArray(m.supportedReasoningEfforts) ? (m.supportedReasoningEfforts as Json[]) : []).map((e) => ({ id: String(e.reasoningEffort), label: String(e.reasoningEffort) }))
  const defaultEffort = [configured, m.defaultReasoningEffort].find((id) => efforts.some((e) => e.id === id))
  return {
    id: String(m.model ?? m.id),
    label: String(m.displayName ?? m.model ?? m.id),
    ...(typeof m.description === 'string' && m.description ? { description: m.description } : {}),
    efforts,
    defaultEffort: typeof defaultEffort === 'string' ? defaultEffort : null
  }
}

export interface CodexDriverOptions {
  dataDir: string
  pids: PidRegistry
  binary?: string | null
  onRaw?: (message: { method: string; params: Json; id?: number | string }) => void
}

export function createCodexDriver(options: CodexDriverOptions): EngineDriver {
  const binary = () => (options.binary === undefined ? findBinary('codex') : options.binary)
  const emptyDir = join(options.dataDir, 'engine-cwd', 'codex')
  let connection: CodexConnection | null = null
  let loaded = new Map<string, string | null>()
  let capabilities: Promise<EngineCapabilities> | null = null

  async function connect(): Promise<CodexConnection> {
    const file = binary()
    if (!file) throw new NotInstalled()
    if (!connection || !connection.alive) {
      mkdirSync(emptyDir, { recursive: true })
      connection = new CodexConnection(file, emptyDir, options.pids)
      loaded = new Map()
    }
    await connection.ready
    return connection
  }

  async function loadCapabilities(): Promise<EngineCapabilities> {
    const conn = await connect()
    const list = await conn.request('model/list', { includeHidden: false, limit: 100 })
    const data = (Array.isArray(list.data) ? list.data : []) as Json[]
    const configured = await conn.request('config/read', {}).then((r) => (r.config as Json | undefined)?.model_reasoning_effort, () => undefined)
    const models = data.map((m) => codexModel(m, configured))
    const def = data.find((m) => m.isDefault === true) ?? data[0]
    const defaultModel = def ? String(def.model ?? def.id) : null
    return {
      engine: 'codex',
      canReadQuota: true,
      canApproveMidTurn: true,
      canSteer: false,
      models,
      defaultModel,
      approvalModes: MODES.map((id) => ({ id, label: id })),
      defaultApprovalMode: FALLBACK,
      efforts: models.find((m) => m.id === defaultModel)?.efforts ?? []
    }
  }

  const readCapabilities = () =>
    (capabilities ??= loadCapabilities().catch((error: unknown) => {
      capabilities = null
      throw error
    }))

  async function effortFor(input: EngineInput): Promise<string | null> {
    if (input.effort) return input.effort
    const caps = await readCapabilities().catch(() => null)
    return caps?.models.find((m) => m.id === input.model)?.defaultEffort ?? null
  }

  function start(input: EngineInput): EngineRun {
    const events = new AsyncQueue<EngineEvent>()
    const pending = new Map<string, { id: number | string; method: string; params: Json }>()
    let mapper: CodexMapper | null = null
    let turnId: string | null = null
    let stopRequested = false
    let conn: CodexConnection | null = null
    const cleanups: (() => void)[] = []
    const finish = (list: EngineEvent[]) => {
      for (const e of list) events.push(e)
      if (mapper?.finished) {
        for (const c of cleanups.splice(0)) c()
        events.end()
      }
    }
    const fail = (kind: Extract<EngineEvent, { type: 'error' }>['kind'], message: string) => {
      for (const c of cleanups.splice(0)) c()
      events.push(stopRequested ? { type: 'turn_end', reason: 'stopped' } : { type: 'error', kind, message })
      events.end()
    }

    const run = async () => {
      try {
        conn = await connect()
      } catch (error) {
        return fail(error instanceof NotInstalled ? 'not_installed' : 'crashed', String(error))
      }
      const account = await conn.request('account/read', { refreshToken: false }).catch(() => null)
      if (!account?.account) return fail('not_logged_in', 'codex is not logged in')
      if (stopRequested) return fail('crashed', 'stopped before start')

      const cwd = input.folders[0] ?? emptyDir
      mkdirSync(cwd, { recursive: true })
      const settings = codexTurnSettings(input.approvalMode, input.folders)
      const threadConfig = codexThreadConfig(input)
      const token = input.mcp?.token ?? null
      let threadId: string
      try {
        if (input.sessionId && loaded.has(input.sessionId) && loaded.get(input.sessionId) === token) threadId = input.sessionId
        else if (input.sessionId) {
          if (loaded.has(input.sessionId)) {
            loaded.delete(input.sessionId)
            await conn.request('thread/unsubscribe', { threadId: input.sessionId })
          }
          const r = await conn.request('thread/resume', { threadId: input.sessionId, cwd, model: input.model, config: threadConfig, ...settings.thread })
          threadId = String((r.thread as Json | undefined)?.id ?? input.sessionId)
        } else {
          const r = await conn.request('thread/start', { cwd, model: input.model, config: threadConfig, ...settings.thread })
          threadId = String((r.thread as Json).id)
        }
      } catch (error) {
        return fail(classifyCodexRequestError(error), String(error))
      }
      loaded.set(threadId, token)
      events.push({ type: 'session', sessionId: threadId })
      const m = new CodexMapper(threadId)
      mapper = m
      m.stopRequested = stopRequested

      cleanups.push(
        conn.onNotification((method, params) => {
          if (method === 'account/rateLimits/updated') return finish(m.notification(method, params))
          if (params.threadId !== threadId) return
          options.onRaw?.({ method, params })
          if (turnId && typeof params.turnId === 'string' && params.turnId !== turnId) return
          if (method === 'turn/completed' && turnId && (params.turn as Json | undefined)?.id !== turnId) return
          finish(m.notification(method, params))
        }),
        conn.onRequest((id, method, params) => {
          if (params.threadId !== threadId) return false
          options.onRaw?.({ method, params, id })
          if (!CODEX_APPROVAL_METHODS.has(method)) {
            conn?.respondError(id, 'Cord does not support this request')
            return true
          }
          if (method === 'mcpServer/elicitation/request' && !isApprovalElicitation(params)) {
            conn?.respond(id, { action: 'decline' })
            return true
          }
          const requestId = String(id)
          pending.set(requestId, { id, method, params })
          events.push({ type: 'approval_request', request: approvalFromCodex(requestId, method, params) })
          return true
        }),
        conn.onExit((detail) => finish(m.connectionLost(detail)))
      )

      const effort = await effortFor(input)
      try {
        const r = await conn.request('turn/start', {
          threadId,
          input: [{ type: 'text', text: composePrompt(input), text_elements: [] }],
          model: input.model,
          ...(effort ? { effort } : {}),
          cwd,
          ...settings.turn
        })
        turnId = String((r.turn as Json).id)
      } catch (error) {
        return fail(classifyCodexRequestError(error), String(error))
      }
      if (stopRequested) void conn.request('turn/interrupt', { threadId, turnId }).catch(() => {})
    }
    void run()

    return {
      events,
      async stop() {
        stopRequested = true
        if (mapper) mapper.stopRequested = true
        for (const { id, method, params } of pending.values()) conn?.respond(id, codexApprovalResult(method, params, false))
        pending.clear()
        if (conn && mapper && turnId) await conn.request('turn/interrupt', { threadId: mapper.threadId, turnId }).catch(() => {})
        const ended = await Promise.race([
          (async () => {
            for await (const _ of drainUntilEnd(events)) void _
            return true
          })(),
          new Promise<boolean>((r) => setTimeout(() => r(false), 10000))
        ])
        if (!ended && conn) await conn.close()
      },
      async respondApproval(requestId: string, decision: ApprovalDecision) {
        const p = pending.get(requestId)
        if (!p || !conn) return
        pending.delete(requestId)
        conn.respond(p.id, codexApprovalResult(p.method, p.params, decision === 'approve'))
      }
    }
  }

  return {
    id: 'codex',
    capabilities: readCapabilities,
    start,
    invalidate() {
      capabilities = null
    },

    async status(): Promise<EngineStatus> {
      const file = binary()
      if (!file) return { engine: 'codex', installed: false, version: null, loggedIn: false, plan: null }
      const version = (await runText(file, ['--version'], cleanEnv()))?.trim().split(/\s+/).at(-1) ?? null
      try {
        const conn = await connect()
        const r = await conn.request('account/read', { refreshToken: false })
        const account = r.account as Json | null | undefined
        return { engine: 'codex', installed: true, version, loggedIn: !!account, plan: typeof account?.planType === 'string' ? account.planType : null }
      } catch {
        return { engine: 'codex', installed: true, version, loggedIn: false, plan: null }
      }
    },

    async login(openUrl): Promise<LoginSession> {
      const conn = await connect()
      const r = await conn.request('account/login/start', { type: 'chatgpt' })
      const loginId = String(r.loginId)
      let resolveDone: (v: { ok: boolean }) => void = () => {}
      const done = new Promise<{ ok: boolean }>((resolve) => (resolveDone = resolve))
      const off = conn.onNotification((method, params) => {
        if (method !== 'account/login/completed' || (params.loginId && params.loginId !== loginId)) return
        off()
        capabilities = null
        resolveDone({ ok: params.success === true })
      })
      const offExit = conn.onExit(() => resolveDone({ ok: false }))
      void done.then(() => offExit())
      openUrl(String(r.authUrl))
      return {
        done,
        async cancel() {
          await conn.request('account/login/cancel', { loginId }).catch(() => {})
          await done
        }
      }
    },

    async readQuota(): Promise<QuotaWindow[] | null> {
      try {
        const conn = await connect()
        const r = await conn.request('account/rateLimits/read', {})
        const byId = (r.rateLimitsByLimitId ?? {}) as Record<string, Json>
        const windows = quotaFromCodex(byId.codex ?? (r.rateLimits as Json) ?? {})
        return windows.length ? windows : null
      } catch {
        return null
      }
    },

    async dispose() {
      await connection?.close()
      connection = null
    }
  }
}

class NotInstalled extends Error {}

async function* drainUntilEnd(queue: AsyncQueue<EngineEvent>): AsyncGenerator<void> {
  while (!queue.isEnded) {
    await new Promise((r) => setTimeout(r, 50))
    yield
  }
}
