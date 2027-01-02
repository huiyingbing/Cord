// Interface state.

import { create } from 'zustand'
import type { AppSettings, Conversation, ConversationView, FileRef, Run } from '../../../../contracts/conversation.js'
import type { CoreChange } from '../../../../contracts/core.js'
import type { EngineCapabilities, EngineId, QuotaWindow, RunningCommand } from '../../../../contracts/engine.js'
import type { RestoreResult } from '../../../../contracts/backup.js'
import type { UiLanguage } from '../../../../contracts/i18n.js'
import type { WorkItemStatus } from '../../../../contracts/status.js'
import type { UsageEntry } from '../../../../contracts/usage.js'
import type { ItemActivity, MovePlace, WorkspaceView } from '../../../../contracts/workspace.js'
import type { EngineState, ModelNames, PanePrefs } from '../../../shared/ipc.js'
import { translate, type TextKey } from '../i18n/index.js'
import { usedUp } from './agent.js'
import { call } from './api.js'
import { explain } from './errors.js'
import type { Found } from './found.js'
import { newer, once, share } from './live.js'
import { reorder } from './order.js'
import { fitPanes } from './panes.js'

export const ENGINES: EngineId[] = ['codex', 'claude_code']
export const WS_TABS = ['summary', 'board', 'timeline', 'calendar', 'list'] as const
export type WsTab = (typeof WS_TABS)[number]
export type SettingsTab = 'profile' | 'instr' | 'memory' | 'models' | 'folder' | 'data' | 'about'
type MainPage = { kind: 'assistant' } | { kind: 'search' } | { kind: 'workspace'; workspaceId: string }

export interface Draft {
  text: string
  refs: FileRef[]
}

interface State {
  language: UiLanguage
  version: string
  settings: AppSettings | null
  engines: EngineState[] | null
  quota: Partial<Record<EngineId, QuotaWindow[] | null | 'loading'>>
  caps: Partial<Record<EngineId, EngineCapabilities | null>>
  modelNames: ModelNames
  fullScreen: boolean
  checkedAt: number
  loginAt: Partial<Record<EngineId, number>>
  quotaAt: Partial<Record<EngineId, number>>
  drained: Partial<Record<EngineId, boolean>>
  openedAt: number
  loginFailed: Partial<Record<EngineId, boolean>>
  conversation: Conversation | null
  view: ConversationView | null
  noConversation: boolean
  home: string
  workspaces: WorkspaceView[]
  page: MainPage | { kind: 'settings'; tab: SettingsTab }
  query: string
  drafts: Record<string, Draft>
  jump: { conversationId: string } | null
  found: Found | null
  prevPage: MainPage
  wsTab: WsTab
  card: { kind: 'plan'; planId: string } | { kind: 'workspace'; workspaceId: string } | { kind: 'new' } | null
  panes: PanePrefs
  session: { workItemId: string; conversationId: string } | null
  sessionOpen: boolean
  sessionView: ConversationView | null
  sessionTab: 'chat' | 'outputs' | 'info'
  editing: string | null
  editEntry: UsageEntry['edit']
  dataError: 'unreadable' | 'too_new' | null
  restored: RestoreResult | null
  changes: Partial<Record<CoreChange['entity'], number>>
  leftError: string | null
  startError: string | null
  assistantUnread: boolean
  commands: RunningCommand[]
  activity: ItemActivity[] | null
  seen: Record<string, number>
  showHidden: boolean
  folded: string[]

  init(): Promise<void>
  load(): Promise<void>
  reload(restored: RestoreResult): Promise<void>
  detect(): Promise<void>
  refreshQuota(engines?: EngineId[]): Promise<void>
  recheck(): Promise<void>
  loadCaps(engine: EngineId): Promise<EngineCapabilities | null>
  openAssistant(): Promise<void>
  refreshView(): Promise<void>
  refreshWorkspaces(): Promise<void>
  refreshActivity(): Promise<void>
  refreshSettings(): Promise<void>
  openSession(workItemId: string, tab?: State['sessionTab'], found?: Found): Promise<void>
  closeSession(): void
  toggleSession(): void
  toggleLeft(): void
  setPanes(change: Partial<PanePrefs>, save?: boolean): void
  toggleFold(workspaceId: string): void
  setStatus(workItemId: string, status: WorkItemStatus, entry: UsageEntry['status']): Promise<void>
  move(kind: 'workspace' | 'item', id: string, targetId: string, place: MovePlace): Promise<void>
  hideWorkspace(workspaceId: string): Promise<void>
  openSettings(tab: SettingsTab): void
  leaveSettings(): void
  setLanguage(language: UiLanguage): Promise<void>
  setDraft(conversationId: string, change: Partial<Draft>): void
  refreshSession(): Promise<void>
  set(partial: Partial<State>): void
}

export const useStore = create<State>((set, get) => ({
  language: 'zh',
  version: '',
  settings: null,
  engines: null,
  quota: {},
  caps: {},
  modelNames: {},
  fullScreen: false,
  checkedAt: 0,
  loginAt: {},
  quotaAt: {},
  drained: {},
  openedAt: Date.now(),
  loginFailed: {},
  conversation: null,
  view: null,
  noConversation: false,
  home: '',
  workspaces: [],
  page: { kind: 'assistant' },
  query: '',
  drafts: {},
  jump: null,
  found: null,
  prevPage: { kind: 'assistant' },
  card: null,
  panes: fitPanes(undefined),
  session: null,
  sessionOpen: true,
  sessionView: null,
  sessionTab: 'chat',
  editing: null,
  editEntry: 'session',
  dataError: null,
  restored: null,
  wsTab: 'summary',
  changes: {},
  leftError: null,
  startError: null,
  assistantUnread: false,
  commands: [],
  activity: null,
  seen: {},
  showHidden: false,
  folded: [],

  async init() {
    try {
      await get().load()
    } catch (e) {
      set({ startError: explain(say, e) })
    }
  },

  async load() {
    const info = await call('app.getInfo', undefined)
    set({ language: info.language, version: info.version, home: info.home, panes: fitPanes(info.panes), folded: info.folded, modelNames: info.modelNames, fullScreen: info.fullScreen, dataError: info.dataError })
    if (info.dataError) return
    const settings = await call('settings.get', undefined)
    set({ settings, commands: await call('command.list', undefined) })
    if (settings.onboardingDone) {
      await Promise.all([get().openAssistant(), get().refreshWorkspaces()])
      void get()
        .detect()
        .catch(() => {})
        .then(() => {
          void get().refreshQuota()
          for (const e of ENGINES) if (get().caps[e] === undefined) void get().loadCaps(e).catch(() => {})
        })
    }
  },

  async reload(restored) {
    set({
      conversation: null,
      view: null,
      workspaces: [],
      session: null,
      sessionView: null,
      card: null,
      editing: null,
      caps: {},
      assistantUnread: false,
      activity: null,
      seen: {},
      prevPage: { kind: 'assistant' },
      page: { kind: 'settings', tab: 'data' },
      restored
    })
    await get().load()
  },

  async detect() {
    const startedAt = Date.now()
    const engines = await call('engines.detect', undefined)
    if (startedAt < get().checkedAt) return
    const { engines: before, loginAt } = get()
    const caps = { ...get().caps }
    const back = engines.filter((e) => e.loggedIn && before?.some((b) => b.engine === e.engine && !b.loggedIn)).map((e) => e.engine)
    for (const e of back) delete caps[e]
    set({
      engines,
      checkedAt: startedAt,
      loginAt: { ...loginAt, ...Object.fromEntries(back.map((e) => [e, startedAt])) },
      caps
    })
    if (!before) for (const e of engines) if (e.loggedIn && caps[e.engine] !== undefined) void get().loadCaps(e.engine).catch(() => {})
  },

  async refreshQuota(engines = ENGINES) {
    await Promise.all(engines.map((e) => readQuota[e]()))
  },

  async recheck() {
    const startedAt = Date.now()
    await get().detect().catch(() => {})
    await get().refreshQuota()
    const { engines, quota, loginAt, caps } = get()
    for (const e of engines ?? []) if (e.loggedIn && caps[e.engine] === null) void get().loadCaps(e.engine).catch(() => {})
    const ok = (engines ?? []).filter((e) => e.loggedIn && Array.isArray(quota[e.engine])).map((e) => [e.engine, startedAt])
    set({ loginAt: { ...loginAt, ...Object.fromEntries(ok) } })
  },

  async loadCaps(engine) {
    const caps = await call('engines.capabilities', { engine })
    const { modelNames } = get()
    set({
      caps: { ...get().caps, [engine]: caps },
      ...(caps && { modelNames: { ...modelNames, [engine]: { ...modelNames[engine], ...Object.fromEntries(caps.models.map((m) => [m.id, m.label])) } } })
    })
    return caps
  },

  async openAssistant() {
    const conversation = await call('assistant.open', undefined)
    if (!conversation) {
      set({ noConversation: true })
      return
    }
    const view = await call('conversation.view', { conversationId: conversation.id })
    set({ conversation, view, noConversation: false })
  },

  refreshView: once(async () => {
    const conversation = get().conversation
    if (!conversation) return
    const now = await call('conversation.view', { conversationId: conversation.id })
    const before = get().view
    const view = newer(before, now)
    const fresh = hasNews(before, view)
    set({ view, conversation: view.conversation, ...(fresh && get().page.kind !== 'assistant' ? { assistantUnread: true } : {}) })
    const ended = view.runs.filter((r) => !going(r) && before?.runs.some((b) => b.id === r.id && going(b)))
    if (ended.length > 0) void get().refreshQuota([...new Set(ended.map((r) => r.engine))])
  }),

  refreshActivity: once(async () => setActivity(await call('workItem.activity', undefined))),

  refreshSettings: once(async () => set({ settings: await call('settings.get', undefined) })),

  refreshWorkspaces: once(async () => {
    const [list, activity] = await Promise.all([call('workspace.list', undefined), call('workItem.activity', undefined)])
    const workspaces = share(get().workspaces, list)
    const page = get().page
    const session = get().session
    const gone = session && !workspaces.some((w) => w.items.some((i) => i.id === session.workItemId))
    if (page.kind === 'workspace' && !workspaces.some((w) => w.workspace.id === page.workspaceId)) set({ workspaces, page: { kind: 'assistant' } })
    else set({ workspaces })
    setActivity(activity)
    if (gone) get().closeSession()
  }),

  async openSession(workItemId, tab, found) {
    const ws = get().workspaces.find((w) => w.items.some((i) => i.id === workItemId))
    if (ws) set({ page: { kind: 'workspace', workspaceId: ws.workspace.id } })
    const same = get().session?.workItemId === workItemId
    const conversation = await call('workItem.enter', { workItemId })
    const sessionView = newer(get().sessionView, await call('conversation.view', { conversationId: conversation.id }))
    const stay = same && !itemCalls(get(), workItemId)
    set({
      session: { workItemId, conversationId: conversation.id },
      sessionOpen: true,
      sessionView,
      sessionTab: tab ?? (stay ? get().sessionTab : 'chat'),
      ...(found ? { found } : itemWaiting(get(), workItemId) && { jump: { conversationId: conversation.id } })
    })
  },

  closeSession() {
    set({ session: null, sessionOpen: true, sessionView: null, sessionTab: 'chat', editing: null })
  },

  toggleSession() {
    const s = get()
    set(!s.sessionOpen && sessionNews(s) ? { sessionOpen: true, sessionTab: 'chat' } : { sessionOpen: !s.sessionOpen })
  },

  toggleLeft() {
    get().setPanes({ leftOpen: !get().panes.leftOpen })
  },

  setPanes(change, save = true) {
    const panes = { ...get().panes, ...change }
    set({ panes })
    if (save) void call('app.setPanes', panes).catch(() => {})
  },

  toggleFold(workspaceId) {
    const { folded, workspaces } = get()
    const rest = folded.filter((id) => id !== workspaceId && workspaces.some((w) => w.workspace.id === id))
    const next = folded.includes(workspaceId) ? rest : [...rest, workspaceId]
    set({ folded: next })
    void call('app.setFolded', next).catch(() => {})
  },

  async setStatus(workItemId, status, entry) {
    const show = (w: WorkspaceView) => (w.items.some((i) => i.id === workItemId) ? { ...w, items: w.items.map((i) => (i.id === workItemId ? { ...i, status } : i)) } : w)
    await ahead(get().workspaces.map(show), () => call('workItem.setStatus', { workItemId, status, entry }))
  },

  async move(kind, id, targetId, place) {
    const to = { targetId, place }
    const { workspaces } = get()
    if (kind === 'workspace') await ahead(reorder(workspaces, (w) => w.workspace.id, id, targetId, place), () => call('workspace.move', { workspaceId: id, ...to }))
    else await ahead(workspaces.map((w) => ({ ...w, items: reorder(w.items, (i) => i.id, id, targetId, place) })), () => call('workItem.move', { workItemId: id, ...to }))
  },

  async hideWorkspace(workspaceId) {
    const { page, session, workspaces } = get()
    await call('workspace.setHidden', { workspaceId, hidden: true })
    const mine = workspaces.find((w) => w.workspace.id === workspaceId)?.items.some((i) => i.id === session?.workItemId)
    if (mine) get().closeSession()
    if (page.kind === 'workspace' && page.workspaceId === workspaceId) set({ page: { kind: 'assistant' } })
  },

  openSettings(tab) {
    const page = get().page
    if (page.kind !== 'settings') {
      set({ prevPage: page })
      void get().recheck()
    }
    set({ page: { kind: 'settings', tab } })
  },

  leaveSettings() {
    const prev = get().prevPage
    const there = prev.kind !== 'workspace' || get().workspaces.some((w) => w.workspace.id === prev.workspaceId)
    set({ page: there ? prev : { kind: 'assistant' } })
    if (!get().conversation) void get().openAssistant()
  },

  async setLanguage(language) {
    if (language === get().language) return
    await call('app.setLanguage', { language })
    set({ language })
  },

  setDraft(conversationId, change) {
    const { [conversationId]: old, ...rest } = get().drafts
    const next = { text: '', refs: [], ...old, ...change }
    set({ drafts: next.text ? { ...rest, [conversationId]: next } : rest })
  },

  refreshSession: once(async () => {
    const session = get().session
    if (!session) return
    try {
      const sessionView = await call('conversation.view', { conversationId: session.conversationId })
      if (get().session?.conversationId !== session.conversationId) return
      set({ sessionView: newer(get().sessionView, sessionView) })
    } catch {}
  }),

  set(partial) {
    set(partial)
  }
}))

async function ahead(workspaces: WorkspaceView[], save: () => Promise<unknown>): Promise<void> {
  useStore.setState({ workspaces })
  try {
    await save()
  } finally {
    await useStore.getState().refreshWorkspaces().catch(() => {})
  }
}

const going = (r: Run): boolean => r.status === 'running' || r.status === 'stopping'

const startedWith = new Map<string, EngineId>()

function setActivity(now: ItemActivity[]): void {
  const { activity: old, seen, workspaces, refreshQuota, set } = useStore.getState()
  const next = Object.fromEntries(now.map((a) => [a.workItemId, old ? Math.min(seen[a.workItemId] ?? 0, a.news) : a.news]))
  set({ activity: share(old, now), seen: share(seen, next) })
  const used = new Set<EngineId | undefined>()
  for (const { workItemId: id, running } of now) {
    const engine = workspaces.flatMap((w) => w.items).find((i) => i.id === id)?.engine
    if (running && engine && !startedWith.has(id)) startedWith.set(id, engine)
    if (running || !startedWith.has(id)) continue
    used.add(startedWith.get(id)).add(engine)
    startedWith.delete(id)
  }
  if (used.size > 0) void refreshQuota(ENGINES.filter((e) => used.has(e)))
}

async function takeQuota(engine: EngineId): Promise<void> {
  const { getState: get, setState: set } = useStore
  if (!get().quota[engine]) set({ quota: { ...get().quota, [engine]: 'loading' } })
  const windows = await call('engines.quota', { engine }).catch(() => null)
  const { quota, quotaAt, drained } = get()
  const now = Date.now()
  const out = windows?.length ? usedUp(windows, now) : drained[engine]
  set({
    quota: { ...quota, [engine]: share(quota[engine], windows) },
    drained: { ...drained, [engine]: out },
    ...(drained[engine] && !out && { quotaAt: { ...quotaAt, [engine]: now } })
  })
}
const readQuota = { codex: once(() => takeQuota('codex')), claude_code: once(() => takeQuota('claude_code')) }

export const useChanges = (...kinds: CoreChange['entity'][]): number => useStore((s) => kinds.reduce((n, k) => n + (s.changes[k] ?? 0), 0))

export const modelLabel = (s: Pick<State, 'modelNames'>, engine: EngineId, model: string): string => s.modelNames[engine]?.[model] ?? model
export function useModelLabel(): (engine: EngineId, model: string) => string {
  const modelNames = useStore((s) => s.modelNames)
  return (engine, model) => modelLabel({ modelNames }, engine, model)
}

export const shownItem = (s: State): string | undefined => (s.sessionOpen && s.page.kind !== 'settings' ? s.session?.workItemId : undefined)

const readItem = (s: State): string | undefined => (s.sessionTab === 'chat' ? shownItem(s) : undefined)

useStore.subscribe((s) => {
  const id = s.found?.conversationId
  const shown = (s.page.kind === 'assistant' && s.conversation?.id === id) || (!!readItem(s) && s.session?.conversationId === id)
  if (id && !shown) s.set({ found: null })
})

const activityOf = (s: State, workItemId: string) => s.activity?.find((a) => a.workItemId === workItemId)

export const itemRunning = (s: State, workItemId: string): boolean => !!activityOf(s, workItemId)?.running

export const itemNews = (s: State, workItemId: string): boolean => {
  const now = activityOf(s, workItemId)
  return !!now && readItem(s) !== workItemId && now.news > (s.seen[workItemId] ?? 0)
}

export const itemWaiting = (s: State, workItemId: string): boolean => !!activityOf(s, workItemId)?.waiting

const itemCalls = (s: State, workItemId: string): boolean => itemNews(s, workItemId) || (itemWaiting(s, workItemId) && readItem(s) !== workItemId)

export const sessionNews = (s: State): boolean => !!s.session && itemCalls(s, s.session.workItemId)

export const assistantNews = (s: State): boolean => s.page.kind !== 'assistant' && s.assistantUnread

export const assistantWaiting = (s: State): boolean => !!s.view?.pendingApprovals.length

export const leftNews = (s: State): boolean =>
  assistantNews(s) ||
  (assistantWaiting(s) && s.page.kind !== 'assistant') ||
  s.workspaces.some((w) => !w.workspace.hidden && w.items.some((i) => itemCalls(s, i.id)))

function hasNews(before: ConversationView | null, now: ConversationView): boolean {
  if (before?.conversation.id !== now.conversation.id) return false
  const said = (v: ConversationView) => {
    const retried = (i: number) => (v.runs[i + 1]?.attempt ?? 1) > 1
    const skip = new Set(v.runs.filter((r, i) => r.status !== 'completed' && (['running', 'stopping', 'stopped'].includes(r.status) || retried(i))).map((r) => r.id))
    return v.messages.filter((m) => m.author !== 'user' && m.author !== 'note' && !(m.author === 'agent' && skip.has(m.runId))).map((m) => m.id)
  }
  const old = new Set(said(before))
  return said(now).some((id) => !old.has(id))
}

export function attempt(action: () => Promise<unknown>): void {
  const s = useStore.getState()
  if (s.leftError) s.set({ leftError: null })
  action().catch((e: unknown) => s.set({ leftError: explain(say, e) }))
}

export const openItem = (workItemId: string) => attempt(() => useStore.getState().openSession(workItemId))

export function openMain(): void {
  const s = useStore.getState()
  s.set({ page: { kind: 'assistant' }, ...(assistantWaiting(s) && s.conversation ? { jump: { conversationId: s.conversation.id } } : {}) })
}

export function goAssistant(): void {
  useStore.getState().set({ page: { kind: 'assistant' } })
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.main textarea')?.focus())
}

export function goSearch(): void {
  useStore.getState().set({ page: { kind: 'search' } })
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#search-input')?.select())
}

export const initial = (name: string): string | undefined => [...name.trim()][0]

export function tildePath(home: string, path: string): string {
  return home && (path === home || path.startsWith(home + '/')) ? '~' + path.slice(home.length) : path
}

export function shownPath(home: string, folder: string | null, path: string): string {
  return folder && path.startsWith(folder + '/') ? path.slice(folder.length + 1) : tildePath(home, path)
}

export function useT() {
  const language = useStore((s) => s.language)
  return (key: TextKey, params?: Record<string, string | number>) => translate(language, key, params)
}
export type T = ReturnType<typeof useT>

export const say: T = (key, params) => translate(useStore.getState().language, key, params)

useStore.subscribe((s) => {
  if (s.assistantUnread && s.page.kind === 'assistant') useStore.setState({ assistantUnread: false })
  const read = readItem(s)
  const now = read && activityOf(s, read)
  if (now && s.seen[read] !== now.news) useStore.setState({ seen: { ...s.seen, [read]: now.news } })
})

export function engineName(t: T, engine: EngineId): string {
  return t(engine === 'codex' ? 'engine.codex' : 'engine.claude_code')
}
