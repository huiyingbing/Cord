// Interface state.

import { create } from 'zustand'
import type { AppSettings, Conversation, ConversationView, FileRef } from '../../../../contracts/conversation.js'
import type { EngineCapabilities, EngineId } from '../../../../contracts/engine.js'
import type { RestoreResult } from '../../../../contracts/backup.js'
import type { UiLanguage } from '../../../../contracts/i18n.js'
import type { UsageEntry } from '../../../../contracts/usage.js'
import type { WorkspaceView } from '../../../../contracts/workspace.js'
import type { EngineQuota, EngineState, ModelNames, PanePrefs } from '../../../shared/ipc.js'
import { translate, type TextKey } from '../i18n/index.js'
import { usedUp } from './agent.js'
import { call } from './api.js'
import { explain } from './errors.js'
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
  quota: Partial<Record<EngineId, EngineQuota['windows'] | 'loading'>>
  caps: Partial<Record<EngineId, EngineCapabilities | null>>
  modelNames: ModelNames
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
  prevPage: MainPage
  wsTab: WsTab
  card: { kind: 'plan'; planId: string } | { kind: 'workspace'; workspaceId: string } | { kind: 'new' } | null
  panes: PanePrefs
  session: { workItemId: string; conversationId: string } | null
  sessionOpen: boolean
  sessionUnread: boolean
  sessionView: ConversationView | null
  sessionTab: 'chat' | 'outputs' | 'info'
  editing: string | null
  editEntry: UsageEntry['edit']
  dataError: 'unreadable' | 'too_new' | null
  restored: RestoreResult | null
  tick: number
  leftError: string | null
  startError: string | null
  assistantUnread: boolean
  showHidden: boolean
  folded: string[]

  init(): Promise<void>
  load(): Promise<void>
  reload(restored: RestoreResult): Promise<void>
  detect(): Promise<void>
  refreshQuota(): Promise<void>
  recheck(): Promise<void>
  loadCaps(engine: EngineId): Promise<EngineCapabilities | null>
  openAssistant(): Promise<void>
  refreshView(): Promise<void>
  refreshWorkspaces(): Promise<void>
  openSession(workItemId: string): Promise<void>
  closeSession(): void
  toggleSession(): void
  toggleLeft(): void
  setPanes(change: Partial<PanePrefs>, save?: boolean): void
  toggleFold(workspaceId: string): void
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
  prevPage: { kind: 'assistant' },
  card: null,
  panes: fitPanes(undefined),
  session: null,
  sessionOpen: true,
  sessionUnread: false,
  sessionView: null,
  sessionTab: 'chat',
  editing: null,
  editEntry: 'session',
  dataError: null,
  restored: null,
  wsTab: 'summary',
  tick: 0,
  leftError: null,
  startError: null,
  assistantUnread: false,
  showHidden: false,
  folded: [],

  async init() {
    try {
      await get().load()
    } catch (e) {
      set({ startError: explain((key) => translate(get().language, key), e) })
    }
  },

  async load() {
    const info = await call('app.getInfo', undefined)
    set({ language: info.language, version: info.version, home: info.home, panes: fitPanes(info.panes), folded: info.folded, modelNames: info.modelNames, dataError: info.dataError })
    if (info.dataError) return
    const settings = await call('settings.get', undefined)
    set({ settings })
    if (settings.onboardingDone) {
      await Promise.all([get().openAssistant(), get().refreshWorkspaces()])
      void get().detect().catch(() => {}).then(() => get().refreshQuota())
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

  async refreshQuota() {
    const loading: State['quota'] = {}
    for (const e of ENGINES) if (!get().quota[e]) loading[e] = 'loading'
    set({ quota: { ...get().quota, ...loading } })
    const list = await call('engines.quota', undefined).catch(() => ENGINES.map((engine) => ({ engine, windows: null })))
    const quota: State['quota'] = {}
    const now = Date.now()
    const quotaAt = { ...get().quotaAt }
    const drained = { ...get().drained }
    for (const q of list) {
      quota[q.engine] = q.windows
      if (!q.windows?.length) continue
      const out = usedUp(q.windows, now)
      if (drained[q.engine] && !out) quotaAt[q.engine] = now
      drained[q.engine] = out
    }
    set({ quota, quotaAt, drained })
  },

  async recheck() {
    const startedAt = Date.now()
    await get().detect().catch(() => {})
    await get().refreshQuota()
    const { engines, quota, loginAt } = get()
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

  async refreshView() {
    const conversation = get().conversation
    if (!conversation) return
    const before = get().view
    const view = await call('conversation.view', { conversationId: conversation.id })
    const fresh = hasNews(before, view)
    set({ view, conversation: view.conversation, ...(fresh && get().page.kind !== 'assistant' ? { assistantUnread: true } : {}) })
  },

  async refreshWorkspaces() {
    const workspaces = await call('workspace.list', undefined)
    const page = get().page
    const session = get().session
    const gone = session && !workspaces.some((w) => w.items.some((i) => i.id === session.workItemId))
    if (page.kind === 'workspace' && !workspaces.some((w) => w.workspace.id === page.workspaceId)) set({ workspaces, page: { kind: 'assistant' } })
    else set({ workspaces })
    if (gone) get().closeSession()
  },

  async openSession(workItemId) {
    const ws = get().workspaces.find((w) => w.items.some((i) => i.id === workItemId))
    if (ws) set({ page: { kind: 'workspace', workspaceId: ws.workspace.id } })
    const same = get().session?.workItemId === workItemId
    const conversation = await call('workItem.enter', { workItemId })
    const sessionView = await call('conversation.view', { conversationId: conversation.id })
    set({ session: { workItemId, conversationId: conversation.id }, sessionOpen: true, sessionView, sessionTab: same ? get().sessionTab : 'chat' })
  },

  closeSession() {
    set({ session: null, sessionOpen: true, sessionUnread: false, sessionView: null, sessionTab: 'chat', editing: null })
  },

  toggleSession() {
    set({ sessionOpen: !get().sessionOpen })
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

  async refreshSession() {
    const session = get().session
    if (!session) return
    try {
      const sessionView = await call('conversation.view', { conversationId: session.conversationId })
      if (get().session?.conversationId !== session.conversationId) return
      const fresh = !shownItem(get()) && hasNews(get().sessionView, sessionView)
      set({ sessionView, ...(fresh ? { sessionUnread: true } : {}) })
    } catch {}
  },

  set(partial) {
    set(partial)
  }
}))

export const modelLabel = (s: Pick<State, 'modelNames'>, engine: EngineId, model: string): string => s.modelNames[engine]?.[model] ?? model

export const shownItem = (s: State): string | undefined => (s.sessionOpen && s.page.kind !== 'settings' ? s.session?.workItemId : undefined)

export const sessionNews = (s: State): boolean => !shownItem(s) && (s.sessionUnread || !!s.sessionView?.pendingApprovals.length)

export const assistantNews = (s: State): boolean => s.page.kind !== 'assistant' && (s.assistantUnread || !!s.view?.pendingApprovals.length)

function hasNews(before: ConversationView | null, now: ConversationView): boolean {
  if (before?.conversation.id !== now.conversation.id) return false
  const said = (v: ConversationView) => {
    const skip = new Set(v.runs.filter((r) => ['running', 'stopping', 'stopped'].includes(r.status)).map((r) => r.id))
    return v.messages.filter((m) => m.author !== 'user' && m.author !== 'note' && !(m.author === 'agent' && skip.has(m.runId))).map((m) => m.id)
  }
  const old = new Set(said(before))
  return said(now).some((id) => !old.has(id))
}

export function attempt(action: () => Promise<unknown>): void {
  const s = useStore.getState()
  if (s.leftError) s.set({ leftError: null })
  action().catch((e: unknown) => s.set({ leftError: explain((key) => translate(useStore.getState().language, key), e) }))
}

export const openItem = (workItemId: string) => attempt(() => useStore.getState().openSession(workItemId))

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

export function useT() {
  const language = useStore((s) => s.language)
  return (key: TextKey, params?: Record<string, string | number>) => translate(language, key, params)
}
export type T = ReturnType<typeof useT>

useStore.subscribe((s) => {
  if (s.assistantUnread && s.page.kind === 'assistant') useStore.setState({ assistantUnread: false })
  if (s.sessionUnread && shownItem(s)) useStore.setState({ sessionUnread: false })
})

export function engineName(t: T, engine: EngineId): string {
  return t(engine === 'codex' ? 'engine.codex' : 'engine.claude_code')
}
