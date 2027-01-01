import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuotaWindow } from '../../../../contracts/engine.js'
import type { EngineState } from '../../../shared/ipc.js'

const answers: Record<string, (input: never) => unknown> = {}
vi.mock('./api.js', () => ({ call: async (name: string, input: never) => answers[name]!(input) }))
const { assistantNews, assistantWaiting, itemNews, itemWaiting, leftNews, modelLabel, openMain, sessionNews, shownItem, useStore } = await import('./store.js')

describe('unsent text', () => {
  it('is kept for each conversation until it is cleared', () => {
    const { setDraft } = useStore.getState()
    setDraft('main', { text: 'Compare the venues' })
    setDraft('venue', { text: 'See @quotes.csv', refs: [{ start: 4, end: 15, path: '/x/quotes.csv' }] })
    useStore.getState().set({ page: { kind: 'settings', tab: 'profile' } })
    useStore.getState().set({ page: { kind: 'assistant' } })
    expect(useStore.getState().drafts['main']).toEqual({ text: 'Compare the venues', refs: [] })
    expect(useStore.getState().drafts['venue']).toEqual({ text: 'See @quotes.csv', refs: [{ start: 4, end: 15, path: '/x/quotes.csv' }] })
    setDraft('main', { text: '' })
    expect(useStore.getState().drafts['main']).toBeUndefined()
  })
})

describe('evidence that an agent works again', () => {
  const engines = (codex: boolean, claude: boolean): EngineState[] =>
    ([['codex', codex], ['claude_code', claude]] as const).map(([engine, loggedIn]) => ({ engine, installed: true, version: '1', loggedIn, plan: null, loginWaiting: false }))
  const weekly = (usedPercent: number): QuotaWindow[] => [{ kind: 'weekly', usedPercent, resetsAt: null }]
  const quota = (codex: QuotaWindow[] | null, claude: QuotaWindow[] | null) => (answers['engines.quota'] = ({ engine }: { engine: string }) => (engine === 'codex' ? codex : claude))
  let now = 1000

  beforeEach(() => {
    now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    useStore.setState({ engines: null, quota: {}, caps: {}, checkedAt: 0, loginAt: {}, quotaAt: {}, drained: {} })
  })

  it('records a sign-in only when a check changes from signed out to signed in, then reloads missing models', async () => {
    answers['engines.detect'] = () => engines(true, false)
    await useStore.getState().detect()
    expect(useStore.getState()).toMatchObject({ checkedAt: 1000, loginAt: {} })
    useStore.setState({ caps: { claude_code: null } })
    now = 2000
    answers['engines.detect'] = () => engines(true, true)
    await useStore.getState().detect()
    expect(useStore.getState().loginAt).toEqual({ claude_code: 2000 })
    expect(useStore.getState().caps.claude_code).toBeUndefined()
  })

  it('reloads the model list after a sign-in, but not for an agent that stayed signed in', async () => {
    answers['engines.detect'] = () => engines(true, false)
    await useStore.getState().detect()
    const some = (engine: string) => ({ engine, models: [{ id: 'm', label: 'M' }] }) as never
    useStore.setState({ caps: { codex: some('codex'), claude_code: some('claude_code') } })
    now = 2000
    answers['engines.detect'] = () => engines(true, true)
    await useStore.getState().detect()
    expect(useStore.getState().caps).toEqual({ codex: some('codex'), claude_code: undefined })
  })

  it('replaces an early model list after signing in from Terminal and reopening the window', async () => {
    const list = (...ids: string[]) => ({ engine: 'claude_code', models: ids.map((id) => ({ id, label: id })) }) as never
    useStore.setState({ caps: { claude_code: list('sonnet') } })
    answers['engines.detect'] = () => engines(false, true)
    answers['engines.capabilities'] = () => list('opus', 'sonnet')
    await useStore.getState().detect()
    expect(useStore.getState().caps.claude_code).toBeDefined()
    await vi.waitFor(() => expect(useStore.getState().caps.claude_code?.models).toHaveLength(2))
    expect(useStore.getState().caps.codex).toBeUndefined()
    expect(useStore.getState().loginAt).toEqual({})
  })

  it("a check that started earlier can't overwrite a newer one", async () => {
    let slow: (v: EngineState[]) => void = () => {}
    answers['engines.detect'] = () => new Promise<EngineState[]>((r) => (slow = r))
    const old = useStore.getState().detect()
    now = 2000
    answers['engines.detect'] = () => engines(true, false)
    await useStore.getState().detect()
    slow(engines(true, true))
    await old
    expect(useStore.getState()).toMatchObject({ checkedAt: 2000, engines: engines(true, false), loginAt: {} })
  })

  it("records a recovery only when usage goes from full to not full, not when it can't be read", async () => {
    quota(weekly(100), weekly(30))
    await useStore.getState().refreshQuota()
    quota(null, weekly(20))
    await useStore.getState().refreshQuota()
    expect(useStore.getState().quotaAt).toEqual({})
    quota(weekly(100), weekly(20))
    await useStore.getState().refreshQuota()
    now = 3000
    quota(weekly(2), weekly(20))
    await useStore.getState().refreshQuota()
    expect(useStore.getState().quotaAt).toEqual({ codex: 3000 })
  })

  it('still counts as a recovery after a few failed reads in between', async () => {
    for (const windows of [weekly(100), null, null]) {
      quota(windows, null)
      await useStore.getState().refreshQuota()
    }
    expect(useStore.getState().quotaAt).toEqual({})
    now = 5000
    quota(weekly(2), null)
    await useStore.getState().refreshQuota()
    expect(useStore.getState().quotaAt).toEqual({ codex: 5000 })
    now = 6000
    await useStore.getState().refreshQuota()
    expect(useStore.getState().quotaAt).toEqual({ codex: 5000 })
  })

  it("shows the faster agent's usage first and the other as loading", async () => {
    let slow: (v: QuotaWindow[]) => void = () => {}
    answers['engines.quota'] = ({ engine }: { engine: string }) => (engine === 'codex' ? new Promise((r) => (slow = r)) : weekly(20))
    const all = useStore.getState().refreshQuota()
    await vi.waitFor(() => expect(useStore.getState().quota.claude_code).toEqual(weekly(20)))
    expect(useStore.getState().quota.codex).toBe('loading')
    slow(weekly(30))
    await all
    expect(useStore.getState().quota).toEqual({ codex: weekly(30), claude_code: weekly(20) })
  })

  it('checking again reloads models that failed to load for a signed-in agent', async () => {
    answers['engines.detect'] = () => engines(true, false)
    quota(weekly(10), null)
    answers['engines.capabilities'] = ({ engine }: { engine: string }) => ({ engine, models: [{ id: 'm', label: 'M' }] })
    useStore.setState({ caps: { codex: null, claude_code: null } })
    await useStore.getState().recheck()
    await vi.waitFor(() => expect(useStore.getState().caps.codex?.models).toHaveLength(1))
    expect(useStore.getState().caps.claude_code).toBeNull()
  })

  it('when the user returns, a sign-in counts only if usage can be read, and a failed check stays quiet', async () => {
    answers['engines.detect'] = () => engines(true, true)
    quota(weekly(10), null)
    await useStore.getState().recheck()
    expect(useStore.getState().loginAt).toEqual({ codex: 1000 })
    now = 4000
    answers['engines.detect'] = () => Promise.reject(new Error('x'))
    quota(null, null)
    await useStore.getState().recheck()
    expect(useStore.getState().loginAt).toEqual({ codex: 1000 })
  })
})

describe('model names', () => {
  it('uses the live name, then the remembered one, then the ID', async () => {
    useStore.setState({ caps: {}, modelNames: { claude_code: { opus: 'Opus 5.4', haiku: 'Haiku 5.5' } } })
    const label = (model: string) => modelLabel(useStore.getState(), 'claude_code', model)
    expect(label('opus')).toBe('Opus 5.4')
    answers['engines.capabilities'] = () => ({ engine: 'claude_code', models: [{ id: 'opus', label: 'Opus 5.5' }] })
    await useStore.getState().loadCaps('claude_code')
    expect(label('opus')).toBe('Opus 5.5')
    expect(label('haiku')).toBe('Haiku 5.5')
    answers['engines.capabilities'] = () => null
    await useStore.getState().loadCaps('claude_code')
    expect(label('opus')).toBe('Opus 5.5')
    expect(label('unknown')).toBe('unknown')
  })
})

describe('collapsing and opening the side panes', () => {
  const item = { id: 'venue', title: 'Compare venues' }
  const workspace = (hidden = false) => ({ workspace: { id: 'w1', name: 'Venue', hidden }, items: [item] }) as never
  const view = (lastId: string, approvals: string[] = [], author = 'agent', status = 'completed') =>
    ({ conversation: { id: 'c1' }, messages: [{ id: 'm0', author: 'agent', runId: 'r0' }, { id: lastId, author, runId: 'r' }], runs: [{ id: 'r0', engine: 'codex', status: 'completed' }, { id: 'r', engine: 'codex', status }], plans: [], pendingApprovals: approvals.map((requestId) => ({ runId: 'r', request: { requestId } })) }) as never
  const s = () => useStore.getState()
  const activity = (news: number, waiting = false, workItemId = 'venue') => ({ workItemId, running: waiting, waiting, news })
  const now = async (...list: ReturnType<typeof activity>[]) => {
    answers['workItem.activity'] = () => list
    await s().refreshWorkspaces()
  }

  beforeEach(() => {
    answers['workspace.list'] = () => [workspace()]
    answers['workItem.activity'] = () => [activity(1)]
    answers['engines.detect'] = () => []
    answers['engines.quota'] = () => null
    answers['assistant.open'] = () => null
    answers['app.setPanes'] = () => undefined
    answers['workItem.enter'] = () => ({ id: 'c1' })
    answers['conversation.view'] = () => view('m1')
    useStore.setState({
      workspaces: [workspace()],
      page: { kind: 'workspace', workspaceId: 'w1' },
      jump: null,
      found: null,
      session: null,
      sessionView: null,
      sessionOpen: true,
      activity: null,
      seen: {},
      assistantUnread: false,
      conversation: null,
      view: null,
      panes: { left: 248, right: 400, leftOpen: true }
    })
  })

  it("the right pane reopens on the same work item and tab, and the middle doesn't change", async () => {
    await s().openSession('venue')
    s().set({ sessionTab: 'outputs', page: { kind: 'assistant' } })
    s().toggleSession()
    expect(shownItem(s())).toBeUndefined()
    expect(s().session?.workItemId).toBe('venue')
    s().toggleSession()
    expect(shownItem(s())).toBe('venue')
    expect(s()).toMatchObject({ sessionTab: 'outputs', page: { kind: 'assistant' } })
  })

  it('clicking another work item opens the collapsed right pane', async () => {
    await s().openSession('venue')
    s().toggleSession()
    await s().openSession('venue')
    expect(shownItem(s())).toBe('venue')
  })

  it('Settings hides the right pane and brings it back on the way out', async () => {
    await s().openSession('venue')
    s().openSettings('profile')
    expect(shownItem(s())).toBeUndefined()
    s().leaveSettings()
    expect(shownItem(s())).toBe('venue')
    s().toggleSession()
    s().openSettings('profile')
    s().leaveSettings()
    expect(shownItem(s())).toBeUndefined()
    expect(s().session?.workItemId).toBe('venue')
  })

  it('a collapsed right pane shows a dot for new messages until it is opened', async () => {
    await now(activity(1))
    await s().openSession('venue')
    await now(activity(2))
    s().toggleSession()
    expect(sessionNews(s())).toBe(false)
    await now(activity(2))
    expect(sessionNews(s())).toBe(false)
    await now(activity(3))
    expect(sessionNews(s())).toBe(true)
    s().toggleSession()
    expect(sessionNews(s())).toBe(false)
    s().toggleSession()
    expect(sessionNews(s())).toBe(false)
  })

  it('the dot stays while an approval is waiting and clears once it is answered', async () => {
    await now(activity(1, true))
    await s().openSession('venue')
    expect(sessionNews(s())).toBe(false)
    s().toggleSession()
    expect(sessionNews(s())).toBe(true)
    await now(activity(1))
    expect(sessionNews(s())).toBe(false)
  })

  it("the sidebar marks new messages in work items that aren't open, and nothing right after launch", async () => {
    const two = (hidden = false) => ({ workspace: { id: 'w1', name: 'Venue', hidden }, items: [item, { id: 'rec', title: 'Write the recommendation' }] }) as never
    answers['workspace.list'] = () => [two()]
    const lit = () => ['venue', 'rec'].filter((id) => itemNews(s(), id))
    await now(activity(5), activity(3, false, 'rec'))
    expect(lit()).toEqual([])
    expect(leftNews(s())).toBe(false)
    await s().openSession('rec')
    await now(activity(6), activity(4, false, 'rec'))
    expect(lit()).toEqual(['venue'])
    expect(leftNews(s())).toBe(true)
    answers['workItem.enter'] = () => ({ id: 'c1' })
    await s().openSession('venue')
    expect(lit()).toEqual([])
    await now(activity(6), activity(5, false, 'rec'))
    expect(lit()).toEqual(['rec'])
    s().openSettings('profile')
    await now(activity(7), activity(5, false, 'rec'))
    expect(lit()).toEqual(['venue', 'rec'])
    s().leaveSettings()
    expect(lit()).toEqual(['rec'])
  })

  it("having Outputs or Details open doesn't count as reading; opening Chat does", async () => {
    await now(activity(1))
    await s().openSession('venue')
    for (const tab of ['outputs', 'info'] as const) {
      s().set({ sessionTab: tab })
      expect(itemNews(s(), 'venue')).toBe(false)
      const { news } = s().activity![0]!
      await now(activity(news + 1))
      expect(itemNews(s(), 'venue')).toBe(true)
      expect(leftNews(s())).toBe(true)
      s().set({ sessionTab: 'chat' })
      expect(itemNews(s(), 'venue')).toBe(false)
      s().set({ sessionTab: tab })
      expect(itemNews(s(), 'venue')).toBe(false)
      s().set({ sessionTab: 'chat' })
    }
  })

  it('a marked row or pane button opens Chat, and an unmarked one keeps the last tab', async () => {
    await now(activity(1))
    await s().openSession('venue')
    s().set({ sessionTab: 'outputs' })
    await s().openSession('venue')
    expect(s().sessionTab).toBe('outputs')
    await now(activity(2))
    await s().openSession('venue')
    expect(s().sessionTab).toBe('chat')
    expect(itemNews(s(), 'venue')).toBe(false)
    s().set({ sessionTab: 'info' })
    s().toggleSession()
    await now(activity(3))
    s().toggleSession()
    expect(s().sessionTab).toBe('chat')
    expect(itemNews(s(), 'venue')).toBe(false)
  })

  it("opening Outputs from search doesn't count as reading", async () => {
    await now(activity(1))
    await now(activity(2))
    await s().openSession('venue', 'outputs')
    expect(s().sessionTab).toBe('outputs')
    expect(itemNews(s(), 'venue')).toBe(true)
  })

  it('marks the result of a retry even though retrying removes the failed reply', async () => {
    await now(activity(3))
    await s().openSession('venue')
    s().toggleSession()
    await now(activity(2))
    expect(sessionNews(s())).toBe(false)
    await now(activity(3))
    expect(sessionNews(s())).toBe(true)
  })

  it('waits for an automatic retry in the main chat to finish before marking it', async () => {
    const tries = (...status: string[]) => ({
      ...(view('m1') as object),
      messages: status.map((_, i) => ({ id: `m${i}`, author: 'agent', runId: `r${i}` })),
      runs: status.map((x, i) => ({ id: `r${i}`, engine: 'codex', status: x, attempt: i + 1 }))
    }) as never
    useStore.setState({ conversation: { id: 'c1' } as never, view: tries('running') })
    answers['conversation.view'] = () => tries('failed', 'running')
    await s().refreshView()
    expect(assistantNews(s())).toBe(false)
    answers['conversation.view'] = () => tries('failed', 'completed')
    await s().refreshView()
    expect(assistantNews(s())).toBe(true)
  })

  it("everything others said in a work item's first session counts as unread", async () => {
    await now()
    await now(activity(1))
    expect(itemNews(s(), 'venue')).toBe(true)
  })

  it('the sidebar button counts Assistant and every work item, except in hidden Workspaces', async () => {
    await now(activity(1))
    s().set({ page: { kind: 'assistant' } })
    await now(activity(2))
    expect(leftNews(s())).toBe(true)
    answers['workspace.list'] = () => [workspace(true)]
    await now(activity(2))
    expect(leftNews(s())).toBe(false)
    s().set({ page: { kind: 'search' }, assistantUnread: true })
    expect(leftNews(s())).toBe(true)
  })

  it("marks Assistant's replies while another page is open, and clears them in the main chat", async () => {
    useStore.setState({ conversation: { id: 'c1' } as never, view: view('m1') })
    for (const approvals of [[], ['a1']]) {
      answers['conversation.view'] = () => view('m2', approvals, 'agent', 'running')
      await s().refreshView()
      expect(assistantNews(s())).toBe(false)
    }
    answers['conversation.view'] = () => view('m2')
    await s().refreshView()
    expect(assistantNews(s())).toBe(true)
    s().set({ page: { kind: 'assistant' } })
    expect(assistantNews(s())).toBe(false)
  })

  it("a waiting approval isn't a new message and keeps its label until it is answered", async () => {
    await now(activity(1))
    await now(activity(1, true))
    expect(itemWaiting(s(), 'venue')).toBe(true)
    expect(itemNews(s(), 'venue')).toBe(false)
    await s().openSession('venue')
    expect(itemWaiting(s(), 'venue')).toBe(true)
    await now(activity(1))
    expect(itemWaiting(s(), 'venue')).toBe(false)
    useStore.setState({ conversation: { id: 'c1' } as never, view: view('m1', ['q'], 'agent', 'running'), page: { kind: 'workspace', workspaceId: 'w1' } })
    expect(assistantWaiting(s())).toBe(true)
    expect(assistantNews(s())).toBe(false)
    s().set({ page: { kind: 'assistant' } })
    expect(assistantWaiting(s())).toBe(true)
    useStore.setState({ view: view('m1') })
    expect(assistantWaiting(s())).toBe(false)
  })

  it('clicking the row of an open conversation scrolls to a waiting approval card, and otherwise does nothing', async () => {
    await s().openSession('venue')
    await now(activity(1))
    await s().openSession('venue')
    expect(s().jump).toBeNull()
    await now(activity(1, true))
    await s().openSession('venue')
    const first = s().jump
    expect(first?.conversationId).toBe(s().session?.conversationId)
    await s().openSession('venue')
    expect(s().jump).not.toBe(first)
    useStore.setState({ jump: null, conversation: { id: 'c1' } as never, view: view('m1') })
    openMain()
    expect(s().jump).toBeNull()
    useStore.setState({ view: view('m1', ['q'], 'agent', 'running') })
    openMain()
    expect(s().jump).toEqual({ conversationId: 'c1' })
  })

  it('a search result opens its conversation at that message, even when an approval is waiting there', async () => {
    await now(activity(1, true))
    const found = { conversationId: 'c1', messageId: 'm0', words: ['deposit'] }
    s().set({ page: { kind: 'search' } })
    await s().openSession('venue', 'chat', found)
    expect(s()).toMatchObject({ found, jump: null, sessionTab: 'chat', page: { kind: 'workspace', workspaceId: 'w1' } })
    await s().openSession('venue')
    expect(s().jump).toEqual({ conversationId: 'c1' })
    expect(s().found).toBe(found)
  })

  it('forgets the searched words once that conversation is off screen', async () => {
    const found = { conversationId: 'c1', messageId: 'm0', words: ['deposit'] }
    const leave: [string, () => void][] = [
      ['another tab', () => s().set({ sessionTab: 'outputs' })],
      ['the pane collapsed', () => s().toggleSession()],
      ['Settings', () => s().openSettings('profile')],
      ['the work item closed', () => s().closeSession()],
      ['another work item', () => s().set({ session: { workItemId: 'menu', conversationId: 'c2' } })]
    ]
    for (const [where, go] of leave) {
      useStore.setState({ session: null, sessionOpen: true, page: { kind: 'search' } })
      await s().openSession('venue', 'chat', found)
      s().set({ page: { kind: 'search' } })
      s().set({ page: { kind: 'assistant' } })
      expect(s().found, where).toBe(found)
      go()
      expect(s().found, where).toBeNull()
    }
    useStore.setState({ session: null, conversation: { id: 'main' } as never, page: { kind: 'search' } })
    const inMain = { ...found, conversationId: 'main' }
    s().set({ page: { kind: 'assistant' }, found: inMain })
    expect(s().found).toBe(inMain)
    s().set({ page: { kind: 'search' } })
    expect(s().found).toBeNull()
  })

  it('with the sidebar collapsed, the button shows a dot for a waiting approval unless that conversation is on screen', async () => {
    await now(activity(1, true))
    expect(leftNews(s())).toBe(true)
    await s().openSession('venue')
    expect(leftNews(s())).toBe(false)
    s().set({ sessionTab: 'outputs' })
    expect(leftNews(s())).toBe(true)
    await s().openSession('venue')
    expect(s().sessionTab).toBe('chat')
    await now(activity(1))
    useStore.setState({ conversation: { id: 'c1' } as never, view: view('m1', ['q'], 'agent', 'running') })
    expect(leftNews(s())).toBe(true)
    s().set({ page: { kind: 'assistant' } })
    expect(leftNews(s())).toBe(false)
    answers['workspace.list'] = () => [workspace(true)]
    s().closeSession()
    await now(activity(1, true))
    expect(leftNews(s())).toBe(false)
  })

  it('forgets the open work item once it is deleted or its Workspace is hidden', async () => {
    await s().openSession('venue')
    s().toggleSession()
    answers['workspace.list'] = () => []
    await s().refreshWorkspaces()
    expect(s().session).toBeNull()
    answers['workspace.list'] = () => [workspace()]

    useStore.setState({ workspaces: [workspace()] })
    await s().openSession('venue')
    answers['workspace.setHidden'] = () => undefined
    await s().hideWorkspace('w1')
    expect(s().session).toBeNull()
    expect(s().page).toEqual({ kind: 'assistant' })
  })

  it('shows a new status or order right away and puts it back if saving fails', async () => {
    const two = (status: string, ids = ['a', 'b']) => ({ workspace: { id: 'w1', name: 'Venue', hidden: false }, items: ids.map((id) => ({ id, title: id, status: id === 'a' ? status : 'todo' })) }) as never
    const seen = () => s().workspaces[0]!.items.map((i) => `${i.id}:${i.status}`)
    useStore.setState({ workspaces: [two('todo')] })
    let saved: () => void = () => {}
    answers['workItem.setStatus'] = () => new Promise<void>((r) => (saved = r))
    answers['workspace.list'] = () => [two('done')]
    const done = s().setStatus('a', 'done', 'board')
    expect(seen()).toEqual(['a:done', 'b:todo'])
    saved()
    await done
    expect(seen()).toEqual(['a:done', 'b:todo'])

    answers['workItem.setStatus'] = () => Promise.reject(new Error('x'))
    const failed = s().setStatus('a', 'in_progress', 'summary')
    expect(seen()).toEqual(['a:in_progress', 'b:todo'])
    await expect(failed).rejects.toThrow('x')
    expect(seen()).toEqual(['a:done', 'b:todo'])

    answers['workItem.move'] = () => undefined
    answers['workspace.list'] = () => [two('done', ['b', 'a'])]
    const moving = s().move('item', 'a', 'b', 'after')
    expect(seen()).toEqual(['b:todo', 'a:done'])
    await moving
    expect(seen()).toEqual(['b:todo', 'a:done'])
  })

  it("rereads only that agent's usage after a turn, wherever the turn ran", async () => {
    const asked: string[] = []
    answers['engines.quota'] = ({ engine }: { engine: string }) => void asked.push(engine) ?? null
    const running = (on: boolean) => ({ workItemId: 'venue', running: on, waiting: false, news: 1 })
    useStore.setState({ workspaces: [{ workspace: { id: 'w1' }, items: [{ id: 'venue', engine: 'claude_code' }] }] as never })
    answers['workItem.activity'] = () => [running(true)]
    await s().refreshActivity()
    expect(asked).toEqual([])
    answers['workItem.activity'] = () => [running(false)]
    await s().refreshActivity()
    expect(asked).toEqual(['claude_code'])
    answers['workItem.activity'] = () => [running(true)]
    await s().refreshActivity()
    useStore.setState({ workspaces: [{ workspace: { id: 'w1' }, items: [{ id: 'venue', engine: 'codex' }] }] as never })
    answers['workItem.activity'] = () => [running(false)]
    await s().refreshActivity()
    expect(asked.splice(1).sort()).toEqual(['claude_code', 'codex'])
    useStore.setState({ workspaces: [], activity: null })
    answers['workspace.list'] = () => [{ workspace: { id: 'w1' }, items: [{ id: 'venue', engine: 'claude_code' }] }]
    answers['workItem.activity'] = () => [running(true)]
    await s().refreshWorkspaces()
    answers['workItem.activity'] = () => [running(false)]
    await s().refreshActivity()
    expect(asked.splice(1)).toEqual(['claude_code'])
    const main = (status: string) => ({ ...(view('m1') as object), runs: [{ id: 'r', engine: 'codex', status }] }) as never
    useStore.setState({ conversation: { id: 'c1' } as never, view: main('running') })
    answers['conversation.view'] = () => main('completed')
    await s().refreshView()
    expect(asked).toEqual(['claude_code', 'codex'])
  })

  it('saves the collapsed sidebar and dragged widths', () => {
    const saved: unknown[] = []
    answers['app.setPanes'] = () => void saved.push(s().panes)
    s().toggleLeft()
    s().setPanes({ right: 500 })
    expect(s().panes).toEqual({ left: 248, right: 500, leftOpen: false })
    expect(saved).toHaveLength(2)
  })
})
