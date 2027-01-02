// Codex adapter. Keeps one `codex app-server` process running and maps its events.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { APPROVAL_MODES, type ApprovalDecision, type EngineCapabilities, type EngineEvent, type EngineInput, type EngineModel, type EngineRun, type QuotaWindow } from '../../contracts/engine.js'
import { readText } from '../shared/changes.js'
import { cleanEnv, locateBinary } from '../shared/env.js'
import type { PidRegistry } from '../shared/pids.js'
import { runText, within } from '../shared/process.js'
import { composePrompt } from '../shared/prompt.js'
import { AsyncQueue } from '../shared/queue.js'
import type { RunTokens } from '../shared/tokens.js'
import { markAsks } from '../shared/asks.js'
import type { EngineDriver, EngineStatus, LoginSession } from '../types.js'
import { CodexCommands } from './commands.js'
import { CodexConnection, NoReply } from './connection.js'
import { isBackgroundRun } from '../shared/run-kind.js'
import { CODEX_APPROVAL_METHODS, isApprovalElicitation, classifyCodexRequestError, codexSessionLost, CodexMapper, codexApprovalResult, quotaFromCodex } from './mapper.js'

type Json = Record<string, unknown>

const { modes: MODES, fallback: FALLBACK } = APPROVAL_MODES.codex
type CodexMode = (typeof MODES)[number]

export interface CodexWorkspaceWrite {
  networkAccess: boolean
  writableRoots: string[]
  excludeTmpdirEnvVar: boolean
  excludeSlashTmp: boolean
}

export function codexWorkspaceWrite(config: unknown): CodexWorkspaceWrite {
  const c = (config ?? {}) as Json
  const own = ((c.sandbox_mode ?? 'workspace-write') === 'workspace-write' ? (c.sandbox_workspace_write ?? {}) : {}) as Json
  return {
    networkAccess: own.network_access === true,
    writableRoots: Array.isArray(own.writable_roots) ? own.writable_roots.filter((r): r is string => typeof r === 'string') : [],
    excludeTmpdirEnvVar: own.exclude_tmpdir_env_var === true,
    excludeSlashTmp: own.exclude_slash_tmp === true
  }
}

export function codexTurnSettings(mode: string, folders: readonly string[] = [], own: CodexWorkspaceWrite = codexWorkspaceWrite(null)): { thread: Json; turn: Json } {
  const m = (MODES as readonly string[]).includes(mode) ? (mode as CodexMode) : FALLBACK
  const approval = { approvalPolicy: 'on-request', approvalsReviewer: m === 'auto_review' ? 'auto_review' : 'user' }
  const w = m === 'auto_review' ? own : codexWorkspaceWrite(null)
  const sandboxPolicy = m === 'read_only' ? { type: 'readOnly' } : { type: 'workspaceWrite', ...w, writableRoots: [...folders.slice(1), ...w.writableRoots] }
  return {
    thread: { ...approval, sandbox: m === 'read_only' ? 'read-only' : 'workspace-write' },
    turn: { ...approval, sandboxPolicy }
  }
}

const BACKGROUND_FEATURES_OFF = [
  'multi_agent', 'multi_agent_v2', 'apps', 'plugins', 'remote_plugin', 'image_generation', 'browser_use',
  'browser_use_external', 'computer_use', 'in_app_browser', 'tool_suggest', 'goals', 'hooks'
]

function codexRules(input: EngineInput): string {
  if (isBackgroundRun(input)) return input.cordRules
  return `${input.cordRules}\nCreate, edit, move and delete text files with apply_patch, not with shell commands or scripts. The user can only see changes made with apply_patch.`
}

export function codexDeveloperInstructions(input: EngineInput, config: unknown): { developerInstructions?: string } {
  if (isBackgroundRun(input) || !config) return {}
  const own = (config as Json).developer_instructions
  return { developerInstructions: [own, codexRules(input)].filter((t) => typeof t === 'string' && t.trim()).join('\n\n') }
}

export function codexPrompt(input: EngineInput, config: unknown): string {
  return composePrompt({ ...input, cordRules: codexRules(input), rulesUpdated: input.rulesUpdated || (!isBackgroundRun(input) && !config) })
}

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

const HELPER_REST_MS = 300

export interface CodexDriverOptions {
  dataDir: string
  pids: PidRegistry
  appVersion: string
  binary?: string | null
  replyLimitMs?: number
  stopLimitMs?: number
  tokens?: RunTokens
  onRaw?: (message: { method: string; params: Json; id?: number | string }) => void
}

export function createCodexDriver(options: CodexDriverOptions): EngineDriver {
  const binary = async () => (options.binary === undefined ? locateBinary('codex') : options.binary)
  const emptyDir = join(options.dataDir, 'engine-cwd', 'codex')
  let connection: CodexConnection | null = null
  let loaded = new Map<string, string | null>()
  const helpersOf = new Map<string, Set<string>>()
  let commands: CodexCommands | null = null
  const listeners = new Set<() => void>()
  const conversations = new Map<string, string>()
  const conversationOf = (threadId: string) =>
    conversations.get(threadId) ?? conversations.get([...helpersOf].find(([, helpers]) => helpers.has(threadId))?.[0] ?? '')
  let turns = new Map<string, string>()
  let busy = 0
  let capabilities: Promise<EngineCapabilities> | null = null

  async function connect(forTurn = false): Promise<CodexConnection> {
    const file = await binary()
    if (!file) throw new NotInstalled()
    if (forTurn && connection && (!connection.alive || (connection.idle && busy === 0 && !commands?.running() && connection.path !== cleanEnv().PATH))) await connection.close()
    if (!connection || !connection.alive) {
      mkdirSync(emptyDir, { recursive: true })
      connection = new CodexConnection(file, emptyDir, options.pids, { version: options.appVersion, replyLimitMs: options.replyLimitMs ?? 15_000, inUse: () => busy > 0 || commands?.running() === true })
      commands = new CodexCommands(connection, () => listeners.forEach((l) => l()))
      loaded = new Map()
      const running = (turns = new Map<string, string>())
      connection.onNotification((method, params) => {
        if (method === 'turn/started') running.set(String(params.threadId), String((params.turn as Json | undefined)?.id))
        if (method === 'turn/completed') running.delete(String(params.threadId))
      })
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
    let mode = input.approvalMode
    let wanted = mode
    let switched = false
    let switching = Promise.resolve()
    const reviewed = new Set<unknown>()
    const askedUnder = (method: string, params: Json, helper: boolean) => {
      const confirm = method === 'mcpServer/elicitation/request' && !(params._meta as Json | null | undefined)?.codex_approval_kind
      return mode === 'auto_review' && (switched || helper) && !confirm && !reviewed.has(params.itemId) ? 'ask' : mode
    }
    const cleanups: (() => void)[] = []
    const finish = (list: EngineEvent[]) => {
      for (const e of list) events.push(e)
      if (mapper?.finished) {
        for (const c of cleanups.splice(0)) c()
        events.end()
      }
    }
    const quit = (event: EngineEvent) => {
      for (const c of cleanups.splice(0)) c()
      events.push(stopRequested ? { type: 'turn_end', reason: 'stopped' } : event)
      events.end()
    }
    const fail = (kind: Extract<EngineEvent, { type: 'error' }>['kind'], message: string) => quit({ type: 'error', kind, message })

    const run = async () => {
      try {
        conn = await connect(true)
      } catch (error) {
        return fail(error instanceof NotInstalled ? 'not_installed' : 'crashed', String(error))
      }
      busy += 1
      const free = events.whenEnded.then(() => (busy -= 1))
      const using = conn
      const hung = async (error: NoReply) => {
        fail('crashed', String(error))
        await free
        if (busy === 0) void using.close()
      }
      const account = await conn.request('account/read', { refreshToken: false }).catch((error: Error) => error)
      if (account instanceof NoReply) return hung(account)
      if (account instanceof Error) return fail('crashed', String(account))
      if (!account.account) return fail('not_logged_in', 'codex is not logged in')
      if (stopRequested) return fail('crashed', 'stopped before start')

      const cwd = input.folders[0] ?? emptyDir
      mkdirSync(cwd, { recursive: true })
      const read = (params: Json) => using.request('config/read', params).then((r) => r.config, (error: Error) => (error instanceof NoReply ? error : undefined))
      const [config, folderConfig] = await Promise.all([read({}), isBackgroundRun(input) ? undefined : read({ cwd })])
      if (config instanceof NoReply) return hung(config)
      if (folderConfig instanceof NoReply) return hung(folderConfig)
      if (stopRequested) return fail('crashed', 'stopped before start')
      const own = codexWorkspaceWrite(config)
      const rules = codexDeveloperInstructions(input, folderConfig)
      const { thread } = codexTurnSettings(mode, input.folders, own)
      const background = isBackgroundRun(input)
      const keep = input.sessionId !== null && loaded.has(input.sessionId) && commands?.running([input.sessionId, ...(helpersOf.get(input.sessionId) ?? [])]) === true
      const runToken = input.mcp?.token ?? null
      const token = keep ? loaded.get(input.sessionId!)! : runToken && (options.tokens?.issue() ?? runToken)
      if (token && runToken) options.tokens?.use(token, runToken)
      const threadConfig = codexThreadConfig(input.mcp && token ? { ...input, mcp: { ...input.mcp, token } } : input)
      let threadId: string
      try {
        if (input.sessionId && loaded.has(input.sessionId) && loaded.get(input.sessionId) === token) threadId = input.sessionId
        else if (input.sessionId) {
          if (loaded.has(input.sessionId)) {
            options.tokens?.drop(loaded.get(input.sessionId) ?? '')
            loaded.delete(input.sessionId)
            await conn.request('thread/unsubscribe', { threadId: input.sessionId })
          }
          const r = await conn.request('thread/resume', { threadId: input.sessionId, cwd, model: input.model, config: threadConfig, ...rules, ...thread })
          threadId = String((r.thread as Json | undefined)?.id ?? input.sessionId)
        } else {
          const r = await conn.request('thread/start', { cwd, model: input.model, config: threadConfig, ...rules, ...thread, ...(background && { ephemeral: true }) })
          threadId = String((r.thread as Json).id)
        }
      } catch (error) {
        if (input.sessionId && codexSessionLost(error)) return quit({ type: 'session_lost' })
        return fail(classifyCodexRequestError(error), String(error))
      }
      loaded.set(threadId, token)
      if (background) void events.whenEnded.then(() => {
        loaded.delete(threadId)
        helpersOf.delete(threadId)
        return using.request('thread/unsubscribe', { threadId }).catch(() => {})
      })
      if (input.conversationId !== null) conversations.set(threadId, input.conversationId)
      events.push({ type: 'session', sessionId: threadId })
      const helpers = helpersOf.get(threadId) ?? new Set<string>()
      helpersOf.set(threadId, helpers)
      const m = new CodexMapper(threadId, { cwd, read: readText }, helpers, turns)
      const mark = markAsks()
      mapper = m
      m.stopRequested = stopRequested

      cleanups.push(
        () => clearTimeout(quiet),
        conn.onNotification((method, params) => {
          if (method === 'account/rateLimits/updated') return finish(m.notification(method, params))
          if (method === 'item/autoApprovalReview/started') reviewed.add(params.targetItemId)
          if (m.helps(params.threadId)) {
            finish(m.helperNotification(method, params))
            if (method === 'turn/started' && stopRequested) void stopHelpers()
            return settle()
          }
          if (params.threadId !== threadId) {
            if (method === 'turn/started' && !loaded.has(String(params.threadId))) void adopt(m, String(params.threadId))
            return
          }
          options.onRaw?.({ method, params })
          if (turnId && typeof params.turnId === 'string' && params.turnId !== turnId) return
          if (method === 'turn/completed' && turnId && (params.turn as Json | undefined)?.id !== turnId) return
          finish(m.notification(method, params))
          settle()
        }),
        conn.onRequest((id, method, params) => {
          if (params.threadId !== threadId && !m.helps(params.threadId)) return false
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
          const helper = params.threadId !== threadId
          const request = { ...m.approval(requestId, method, params), ...((helper || mode === 'read_only') && { locked: true }) }
          events.push({ type: 'approval_request', request: mark(request, askedUnder(method, params, helper)) })
          return true
        }),
        conn.onExit((detail) => finish(m.connectionLost(detail)))
      )

      const effort = await effortFor(input)
      mode = wanted
      try {
        const r = await conn.request('turn/start', {
          threadId,
          input: [{ type: 'text', text: codexPrompt(input, folderConfig), text_elements: [] }],
          model: input.model,
          ...(effort ? { effort } : {}),
          cwd,
          ...codexTurnSettings(mode, input.folders, own).turn
        })
        turnId = String((r.turn as Json).id)
      } catch (error) {
        return fail(classifyCodexRequestError(error), String(error))
      }
      if (stopRequested) void conn.request('turn/interrupt', { threadId, turnId }).catch(() => {})
      else if (wanted !== mode) switchMode()
    }
    void run()

    const switchMode = () => {
      switching = switching.then(async () => {
        const next = wanted
        if (!conn || !mapper || mapper.finished || !turnId || stopRequested || next === mode || [next, mode].includes('read_only')) return
        const { approvalsReviewer } = codexTurnSettings(next).turn
        const reply = await conn.request('turn/settings/update', { threadId: mapper.threadId, turnId, approvalsReviewer }).catch(() => null)
        if (reply?.status !== 'applied') return
        mode = next
        switched = true
      })
    }

    let quiet: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      clearTimeout(quiet)
      if (mapper?.waiting) quiet = setTimeout(() => finish(mapper?.close() ?? []), HELPER_REST_MS)
    }

    const adopt = async (m: CodexMapper, id: string) => {
      const thread = (await conn?.request('thread/read', { threadId: id, includeTurns: false }).catch(() => null))?.thread as Json | undefined
      const parent = thread?.parentThreadId
      if (m.finished || (parent !== m.threadId && !m.helps(parent))) return
      m.helpers.add(id)
      if (stopRequested) void stopHelpers()
      settle()
    }

    const stopHelpers = async () => {
      await Promise.all((mapper?.working ?? []).map(([threadId, turnId]) => conn?.request('turn/interrupt', { threadId, turnId }).catch(() => {})))
    }

    return {
      events,
      async stop() {
        stopRequested = true
        if (mapper) mapper.stopRequested = true
        for (const { id, method, params } of pending.values()) conn?.respond(id, codexApprovalResult(method, params, false))
        pending.clear()
        const halt = async () => {
          if (conn && mapper && turnId) await conn.request('turn/interrupt', { threadId: mapper.threadId, turnId }).catch(() => {})
          await stopHelpers()
          await events.whenEnded
        }
        if (!(await within(halt(), options.stopLimitMs ?? 10_000))) await conn?.close()
        if (!events.isEnded) fail('crashed', 'stopped')
      },
      async respondApproval(requestId: string, decision: ApprovalDecision) {
        const p = pending.get(requestId)
        if (!p || !conn) return
        pending.delete(requestId)
        conn.respond(p.id, codexApprovalResult(p.method, p.params, decision === 'approve'))
      },
      setApprovalMode(next: string) {
        wanted = next
        if (turnId) switchMode()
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
      const file = await binary()
      if (!file) return { engine: 'codex', installed: false, version: null, loggedIn: false, plan: null }
      const [version, account] = await Promise.all([
        runText(file, ['--version'], cleanEnv()),
        connect().then((conn) => conn.request('account/read', { refreshToken: false })).then((r) => r.account as Json | null | undefined, () => null)
      ])
      return { engine: 'codex', installed: true, version: version?.trim().split(/\s+/).at(-1) ?? null, loggedIn: !!account, plan: typeof account?.planType === 'string' ? account.planType : null }
    },

    async login(openUrl): Promise<LoginSession> {
      const conn = await connect()
      let resolveDone: (v: { ok: boolean }) => void = () => {}
      const done = new Promise<{ ok: boolean }>((resolve) => (resolveDone = resolve))
      busy += 1
      void done.then(() => (busy -= 1))
      const r = await conn.request('account/login/start', { type: 'chatgpt' }).catch((error: unknown) => {
        resolveDone({ ok: false })
        throw error
      })
      const loginId = String(r.loginId)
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

    commands: () => commands?.list(conversationOf) ?? [],
    onCommands(listener) {
      listeners.add(listener)
    },
    commandOutput: (id) => commands?.output(id) ?? null,
    async stopCommand(id) {
      await commands?.stop(id)
    },
    async release(conversationId) {
      const threads = [...loaded.keys()].filter((id) => conversations.get(id) === conversationId).flatMap((id) => [id, ...(helpersOf.get(id) ?? [])])
      await Promise.all(threads.map((id) => commands?.clean(id).catch(() => {})))
    },

    async dispose() {
      await connection?.close()
      connection = null
    }
  }
}

class NotInstalled extends Error {}
