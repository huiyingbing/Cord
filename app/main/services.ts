// Connects core, the agent engines and the interface.

import { app, dialog, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { CoreApi } from '../../contracts/core.js'
import type { ConversationConfig } from '../../contracts/conversation.js'
import { APPROVAL_MODES, type EngineCapabilities, type EngineId, type QuotaWindow } from '../../contracts/engine.js'
import type { EngineContext } from '../../contracts/workspace.js'
import type { UiLanguage } from '../../contracts/i18n.js'
import { createCore } from '../../core/index.js'
import { createClaudeDriver } from '../../engines/claude/driver.js'
import { createCodexDriver } from '../../engines/codex/driver.js'
import { askShellPath } from '../../engines/shared/env.js'
import { PidRegistry } from '../../engines/shared/pids.js'
import { within } from '../../engines/shared/process.js'
import { RunTokens } from '../../engines/shared/tokens.js'
import type { EngineDriver, EngineStatus, LoginSession } from '../../engines/types.js'
import { translate, type TextKey } from '../renderer/src/i18n/index.js'
import type { CordEvent, EngineState, ModelNames } from '../shared/ipc.js'
import { linksIn, parseReply } from '../shared/markdown.js'
import { folderSize, writeNew } from './data.js'
import { createCommands } from './commands.js'
import { knownModels, withShownEffort } from './engine-view.js'
import { listFiles } from './files.js'
import { withFolder } from './folder.js'
import type { Handlers } from './ipc.js'
import { startMcpServer } from './mcp-server.js'
import { createOnboardingUsage } from './onboarding-usage.js'
import { openLink } from './open-link.js'

const FILE_LIMIT = 500

const ENGINE_ORDER: EngineId[] = ['codex', 'claude_code']

export type AppMethods = 'app.getInfo' | 'app.setLanguage' | 'app.setPanes' | 'app.setFolded' | 'app.quit' | 'update.check' | 'update.open' | 'data.reveal' | 'backup.list' | 'backup.pick' | 'backup.restore'

export interface ServicesOptions {
  dataDir: string
  language(): UiLanguage
  send(event: CordEvent): void
  window(): BrowserWindow | null
  onModels(engine: EngineId, models: { id: string; label: string }[]): void
  modelNames(): ModelNames
}

export async function createServices(options: ServicesOptions) {
  const pids = new PidRegistry(join(options.dataDir, 'engine-pids.json'))
  await pids.killLeftovers()
  const shellPath = askShellPath()

  const tokens = new RunTokens()
  let core: CoreApi | null = null
  const drivers: Record<EngineId, EngineDriver> = {
    codex: createCodexDriver({ dataDir: options.dataDir, pids, tokens, appVersion: app.getVersion() }),
    claude_code: createClaudeDriver({ dataDir: options.dataDir, pids, tokens, onFollowUp: (input) => !disposed && !!core?.startFollowUp(input) })
  }

  const statuses = new Map<EngineId, EngineStatus>()
  const logins = new Map<EngineId, LoginSession>()
  const caps = new Map<EngineId, EngineCapabilities>()
  const quotas = new Map<EngineId, QuotaWindow[] | null>()

  function engineContext(): EngineContext[] {
    return ENGINE_ORDER.map((engine) => {
      const status = statuses.get(engine)
      const c = caps.get(engine)
      const available = !!status?.installed && !!status.loggedIn
      return {
        engine,
        available,
        models: knownModels(available, c, options.modelNames()[engine]),
        defaultModel: c?.defaultModel ?? null,
        quota: quotas.get(engine) ?? null,
        approvalModes: APPROVAL_MODES[engine].modes.map((id) => ({ id, label: id })),
        defaultApprovalMode: APPROVAL_MODES[engine].fallback
      }
    })
  }

  async function capabilities(engine: EngineId): Promise<EngineCapabilities | null> {
    const startedAt = Date.now()
    const c = await drivers[engine].capabilities().catch(() => null)
    if (c) {
      caps.set(engine, c)
      try {
        options.onModels(engine, c.models)
      } catch {}
    }
    if (!disposed) onboarding.model(engine, !!c, startedAt)
    return c
  }

  let disposed = false
  const mcp = await startMcpServer((token, body) => {
    if (!core) return Promise.resolve({ status: 503, body: null })
    return core.handleMcp(tokens.resolve(token), body)
  })
  try {
    core = createCore({
      appVersion: app.getVersion(),
      dataDir: options.dataDir,
      now: () => Date.now(),
      newId: () => randomUUID(),
      t: (key, params) => translate(options.language(), key as TextKey, params),
      engines: {
        codex: withShownEffort(drivers.codex, () => caps.get('codex')),
        claude_code: withShownEffort(drivers.claude_code, () => caps.get('claude_code'))
      },
      engineContext,
      mcpUrl: mcp.url
    })
  } catch (error) {
    mcp.close()
    await Promise.all(Object.values(drivers).map((d) => d.dispose().catch(() => {})))
    throw error
  }
  const cord: CoreApi = core
  const commands = createCommands({
    drivers: Object.values(drivers),
    exists: (conversationId) => {
      try {
        return disposed || !!cord.getConversationView(conversationId)
      } catch {
        return false
      }
    },
    send: (list) => options.send({ type: 'commands', list })
  })
  cord.onChange((change) => {
    options.send({ type: 'core', ...change })
    if (change.entity === 'workspace' || change.entity === 'work_item') commands.prune()
  })

  const onboarding = createOnboardingUsage({
    now: () => Date.now(),
    onboarding: () => !cord.getSettings().onboardingDone,
    connectedBefore: () => cord.listUsage().flatMap((r) => (r.data.event === 'engine_connected' ? [r.data.engine] : [])),
    record: (event) => cord.recordUsage(event)
  })

  function state(status: EngineStatus): EngineState {
    return { ...status, loginWaiting: logins.has(status.engine) }
  }

  let models: Promise<unknown> = Promise.resolve()
  async function detect(): Promise<EngineState[]> {
    const startedAt = Date.now()
    let list: EngineStatus[]
    try {
      list = await Promise.all(ENGINE_ORDER.map((engine) => drivers[engine].status()))
    } catch (error) {
      if (!disposed) onboarding.detectFailed(startedAt)
      throw error
    }
    for (const s of list) {
      if (s.loggedIn && statuses.get(s.engine)?.loggedIn === false) {
        drivers[s.engine].invalidate()
        caps.delete(s.engine)
      }
      statuses.set(s.engine, s)
    }
    if (!disposed) onboarding.detected(list, startedAt)
    models = Promise.all(list.filter((s) => s.loggedIn && !caps.has(s.engine)).map((s) => capabilities(s.engine)))
    return list.map(state)
  }

  async function defaultConfig(): Promise<ConversationConfig | null> {
    await firstDetect
    if (statuses.size === 0) await detect()
    const ready = ENGINE_ORDER.filter((e) => statuses.get(e)?.loggedIn)
    for (const engine of ready) {
      const c = await capabilities(engine)
      const model = c?.defaultModel ?? c?.models[0]?.id
      if (c && model) return { engine, model, effort: null, approvalMode: c.defaultApprovalMode }
    }
    return null
  }

  let detecting: Promise<EngineState[]> | null = within(shellPath, 500).then(detect)
  const firstDetect = detecting.then(() => {}, () => {}).then(() => void (detecting = null))
  const warm = Promise.race([Promise.all([firstDetect.then(() => models), shellPath]), new Promise((resolve) => setTimeout(resolve, 5000).unref())])

  const quotaReads = new Map<EngineId, Promise<QuotaWindow[] | null>>()
  async function readQuota(engine: EngineId): Promise<QuotaWindow[] | null> {
    if (statuses.get(engine)?.loggedIn === false) {
      quotas.set(engine, null)
      return null
    }
    const reading = quotaReads.get(engine)
    if (reading) return reading
    const current = () => quotaReads.get(engine) === read
    const read = (async () => {
      const windows = await drivers[engine].readQuota().catch(() => null)
      if (current()) quotas.set(engine, windows)
      if (!disposed) cord.checkReminders()
      return windows
    })().finally(() => current() && quotaReads.delete(engine))
    quotaReads.set(engine, read)
    return read
  }

  const handlers: Omit<Handlers, AppMethods> = {
    'data.info': () => ({ path: options.dataDir, size: folderSize(options.dataDir) }),
    'data.export': () => cord.exportAll(app.getPath('downloads')),
    'usage.list': () => cord.listUsage(),
    'usage.export': () => writeNew(app.getPath('downloads'), translate(options.language(), 'usage.file'), '.csv', cord.exportUsageCsv()),
    'usage.clear': () => {
      cord.clearUsage()
      return undefined
    },
    'settings.get': () => cord.getSettings(),
    'settings.setUserName': ({ name }) => cord.setUserName(name),
    'settings.setAvatar': ({ avatar }) => cord.setUserAvatar(avatar),
    'settings.setWorkDefault': ({ engine, patch }) => cord.setWorkDefault(engine, patch),
    'onboarding.pickFolder': async () => {
      const win = options.window()
      const props: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
      const result = win ? await dialog.showOpenDialog(win, props) : await dialog.showOpenDialog(props)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    'onboarding.suggestedFolder': () => join(app.getPath('documents'), 'Cord'),
    'onboarding.complete': ({ defaultFolder }) => {
      mkdirSync(defaultFolder, { recursive: true })
      return cord.completeOnboarding(defaultFolder)
    },

    'engines.detect': () => detecting ?? detect(),
    'engines.quota': ({ engine }) => readQuota(engine),
    'engines.capabilities': ({ engine }) => capabilities(engine),
    'engines.login': async ({ engine }) => {
      if (logins.has(engine)) return undefined
      const startedAt = Date.now()
      const session = await drivers[engine].login((url) => {
        if (/^https:\/\//.test(url)) void shell.openExternal(url)
      })
      logins.set(engine, session)
      options.send({ type: 'engines' })
      void session.done.then(({ ok }) => {
        logins.delete(engine)
        if (disposed) return
        detecting = null
        quotaReads.delete(engine)
        onboarding.login(engine, ok, startedAt)
        drivers[engine].invalidate()
        caps.delete(engine)
        options.send({ type: 'login', engine, ok })
      })
      return undefined
    },
    'engines.cancelLogin': async ({ engine }) => {
      await logins.get(engine)?.cancel()
      return undefined
    },

    'assistant.open': async () => {
      const existing = cord.getAssistantConversation()
      if (existing) return existing
      const defaults = await defaultConfig()
      if (!defaults) return null
      return cord.openAssistantConversation(defaults)
    },
    'conversation.view': ({ conversationId }) => cord.getConversationView(conversationId),
    'conversation.updateConfig': ({ conversationId, patch }) => cord.updateConversationConfig(conversationId, patch),
    'message.send': async ({ conversationId, text, refs }) => {
      await warm
      try {
        return cord.sendMessage(conversationId, text, refs)
      } catch (error) {
        if (error instanceof Error && /^CORE_ARTIFACT_(OUTSIDE|NOT_FILE)$/.test(error.message)) throw new Error('REF_NOT_IN_FOLDER')
        throw error
      }
    },
    'message.openFile': async ({ conversationId, messageId, file }) => {
      const message = cord.getConversationView(conversationId).messages.find((m) => m.id === messageId)
      const path = message?.author === 'user' ? message.files[file] : undefined
      if (!path) throw new Error('file not found')
      if (await shell.openPath(path)) throw new Error('FILE_OPEN_FAILED')
      return undefined
    },
    'message.openLink': async ({ conversationId, from, url }) => {
      const { conversation, messages, pendingApprovals } = cord.getConversationView(conversationId)
      const text =
        messages.find((m) => m.id === from && m.author === 'agent')?.text ?? pendingApprovals.find((p) => p.request.requestId === from && p.request.kind === 'plan')?.request.summary
      if (!text || ![undefined, 'live' as const, 'cut' as const].some((stage) => linksIn(parseReply(text, stage)).includes(url))) throw new Error('link not found')
      const { workItemId } = conversation
      const folder = workItemId ? cord.listWorkspaces().find((w) => w.items.some((i) => i.id === workItemId))?.workspace.folder : cord.getSettings().defaultFolder
      await openLink(url, folder ?? null, { external: (u) => shell.openExternal(u), file: (p) => shell.openPath(p), reveal: (p) => shell.showItemInFolder(p) })
      return undefined
    },
    'message.withdraw': ({ messageId }) => cord.withdrawMessage(messageId),
    'run.stop': async ({ conversationId }) => {
      await cord.stopRun(conversationId)
      return undefined
    },
    'run.retry': async ({ runId }) => {
      await warm
      return cord.retryRun(runId)
    },
    'command.list': () => commands.list(),
    'command.output': ({ id }) => commands.output(id),
    'command.stop': async ({ id }) => {
      await commands.stop(id)
      return undefined
    },
    'run.fileChange': ({ runId, path }) => cord.getFileChange(runId, path),
    'approval.respond': async ({ runId, requestId, decision }) => {
      await cord.respondApproval(runId, requestId, decision)
      return undefined
    },

    'instructions.get': () => cord.getCustomInstructions(),
    'instructions.set': ({ text }) => {
      cord.setCustomInstructions(text)
      return undefined
    },
    'memory.get': () => cord.getMemory().text,
    'memory.set': ({ text, base }) => cord.setMemory(text, base).text,

    'workspace.reminder': ({ workspaceId }) => cord.getOverviewReminder(workspaceId),
    'workspace.deliver': ({ workspaceId }) => cord.deliverWorkspace(workspaceId),
    'reminder.acted': ({ reminderId }) => cord.markReminderActed(reminderId),
    'search.query': ({ query }) => cord.search(query),
    'workspace.list': () => cord.listWorkspaces(),
    'plan.saveDraft': ({ planId, draft }) => cord.savePlanDraft(planId, draft),
    'plan.apply': ({ planId, config }) => withFolder(config.folder, () => cord.applyPlan(planId, config)),
    'workspace.create': ({ config }) => withFolder(config.folder, () => cord.createWorkspace(config)),
    'workspace.config': ({ workspaceId }) => cord.getWorkspaceConfig(workspaceId),
    'workspace.update': ({ workspaceId, config, base }) => withFolder(config.folder, () => cord.updateWorkspace(workspaceId, config, base)),
    'workspace.setPinned': ({ workspaceId, pinned }) => {
      cord.setWorkspacePinned(workspaceId, pinned)
      return undefined
    },
    'workspace.move': ({ workspaceId, targetId, place }) => {
      cord.moveWorkspace(workspaceId, targetId, place)
      return undefined
    },
    'workItem.move': ({ workItemId, targetId, place }) => {
      cord.moveWorkItem(workItemId, targetId, place)
      return undefined
    },
    'workspace.setHidden': ({ workspaceId, hidden }) => {
      cord.setWorkspaceHidden(workspaceId, hidden)
      return undefined
    },
    'workspace.delete': ({ workspaceId }) => {
      cord.deleteWorkspace(workspaceId)
      return undefined
    },
    'workspace.records': ({ workspaceId }) => ({
      activity: cord.listActivity(workspaceId),
      progress: cord.getWorkspace(workspaceId).items.flatMap((item) => cord.listProgress(item.id)),
      record: cord.getWorkspaceRecord(workspaceId)
    }),
    'progress.write': ({ workItemId, text }) => cord.writeProgress(workItemId, text),
    'workItem.setStatus': ({ workItemId, status, entry }) => cord.setWorkItemStatus(workItemId, status, entry),
    'record.get': ({ workspaceId }) => cord.getWorkspaceRecord(workspaceId),
    'record.set': ({ workspaceId, text, base }) => cord.setWorkspaceRecord(workspaceId, text, base),
    'workItem.activity': () => cord.listItemActivity(),
    'workItem.enter': ({ workItemId }) => cord.enterWorkItem(workItemId),
    'workItem.update': ({ workItemId, patch, entry }) => cord.updateWorkItem(workItemId, patch, entry),
    'artifact.list': ({ workItemId }) =>
      cord.listArtifacts(workItemId).map((artifact) => {
        let size: number | null = null
        try {
          size = statSync(artifact.path).size
        } catch {}
        return { artifact, size }
      }),
    'artifact.names': ({ workspaceId }) => Object.fromEntries(cord.getWorkspace(workspaceId).items.map((item) => [item.id, cord.listArtifacts(item.id).map((a) => a.name)])),
    'artifact.open': async ({ workItemId, artifactId }) => {
      const failed = await shell.openPath(artifactPath(workItemId, artifactId))
      if (failed) throw new Error('FILE_OPEN_FAILED')
      return undefined
    },
    'workspace.files': ({ workItemId }) => workspaceFiles(workItemId),
    'artifact.reveal': ({ workItemId, artifactId }) => {
      shell.showItemInFolder(artifactPath(workItemId, artifactId))
      return undefined
    }
  }

  async function workspaceFiles(workItemId: string) {
    const view = cord.listWorkspaces().find((w) => w.items.some((i) => i.id === workItemId))
    if (!view) throw new Error('work item not found')
    const root = await realpath(view.workspace.folder)
    const outputs = new Map<string, { title: string; at: number }>()
    for (const item of view.items)
      for (const a of cord.listArtifacts(item.id)) if (!outputs.has(a.path) || outputs.get(a.path)!.at < a.updatedAt) outputs.set(a.path, { title: item.title, at: a.updatedAt })
    const newest = [...outputs].sort(([, a], [, b]) => b.at - a.at).map(([path]) => path)
    return (await listFiles(root, FILE_LIMIT, newest)).map((path) => {
      const rel = relative(root, path)
      const dir = rel.includes(sep) ? rel.slice(0, rel.lastIndexOf(sep) + 1).split(sep).join('/') : ''
      return { name: path.slice(path.lastIndexOf(sep) + 1), path, output: outputs.get(path)?.title ?? null, dir }
    })
  }

  function artifactPath(workItemId: string, artifactId: string): string {
    const found = cord.listArtifacts(workItemId).find((a) => a.id === artifactId)
    if (!found) throw new Error('artifact not found')
    return found.path
  }

  void firstDetect.then(() => {
    if (!disposed) cord.checkReminders()
  })
  const reminders = setInterval(() => cord.checkReminders(), 60_000)

  return {
    handlers,
    checkReminders: () => cord.checkReminders(),
    recordOpen: () => cord.recordUsage({ event: 'app_open' }),
    async dispose() {
      disposed = true
      clearInterval(reminders)
      await Promise.all([...logins.values()].map((l) => l.cancel().catch(() => {})))
      cord.close()
      mcp.close()
      await Promise.all(Object.values(drivers).map((d) => d.dispose().catch(() => {})))
    }
  }
}
