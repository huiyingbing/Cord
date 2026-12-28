import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreChange } from '../../../../contracts/core.js'
import type { CordEvent } from '../../../shared/ipc.js'

const asked: string[] = []
let texts: Record<string, string> = {}
let hold: Promise<void> | null = null
const viewOf = (id: string) => ({
  conversation: { id },
  messages: [{ id: `${id}-m`, author: 'agent', conversationId: id, runId: `${id}-r`, text: texts[id] ?? '' }],
  runs: [{ id: `${id}-r`, status: 'running', replyMessageId: `${id}-m` }],
  plans: [], pendingApprovals: []
})
vi.mock('./api.js', () => ({
  call: async (name: string, input: { conversationId?: string } | undefined) => {
    asked.push(input?.conversationId ? `${name} ${input.conversationId}` : name)
    const answer = name === 'conversation.view' ? viewOf(input!.conversationId!) : []
    if (hold) await hold
    return answer
  }
}))
let send: (event: CordEvent) => void = () => {}
let frame: (() => void) | null = null
vi.stubGlobal('window', { cord: { on: (f: typeof send) => ((send = f), () => {}) } })
vi.stubGlobal('requestAnimationFrame', (f: () => void) => ((frame = f), 1))
const { useStore } = await import('./store.js')
const { listen } = await import('./sync.js')
listen()

const settle = () => new Promise((r) => setTimeout(r))
async function tell(...changes: CoreChange[]) {
  for (const c of changes) send({ type: 'core', ...c })
  frame?.()
  frame = null
  await settle()
}
const word = (conversationId: string, at: number, text: string): CoreChange => ({ entity: 'message', id: `${conversationId}-m`, conversationId, append: { at, text } })
const main = () => useStore.getState().view!.messages[0]!.text
const session = () => useStore.getState().sessionView!.messages[0]!.text

beforeEach(() => {
  asked.length = 0
  texts = { main: '', item: 'Venue' }
  hold = null
  useStore.setState({
    conversation: { id: 'main' } as never,
    view: viewOf('main') as never,
    session: { workItemId: 'venue', conversationId: 'item' },
    sessionView: viewOf('item') as never,
    workspaces: [{ workspace: { id: 'w' }, items: [{ id: 'venue' }] }] as never,
    changes: {}
  })
})

describe('while an agent is writing', () => {
  it('appends new text without refetching or waking pages that load their own data', async () => {
    await tell(word('item', 5, ' A'), word('item', 7, ' is closer'), word('main', 0, 'ok'))
    expect(session()).toBe('Venue A is closer')
    expect(main()).toBe('ok')
    expect(asked).toEqual([])
    expect(useStore.getState().changes).toEqual({})
  })

  it('a new approval mode refetches both open conversations and settings', async () => {
    await tell({ entity: 'settings', id: null }, { entity: 'conversation', id: null })
    expect([...new Set(asked)].sort()).toEqual(['conversation.view item', 'conversation.view main', 'settings.get', 'workItem.activity', 'workspace.list'])
  })

  it("ignores text from a work item that isn't open", async () => {
    await tell(word('other', 0, 'other'))
    expect(asked).toEqual([])
  })

  it('refetches only that conversation when some text was missed', async () => {
    texts.item = 'Venue A is closer, '
    await tell(word('item', 17, ', '))
    expect(asked).toEqual(['conversation.view item'])
    expect(session()).toBe('Venue A is closer, ')
    await tell(word('item', 19, 'with parking'))
    expect(session()).toBe('Venue A is closer, with parking')
  })

  it('text written during a refetch is neither lost nor repeated', async () => {
    let done = () => {}
    hold = new Promise((r) => (done = r))
    texts.item = 'Venue A'
    await tell({ entity: 'run', id: 'item-r', conversationId: 'item' })
    await tell(word('item', 5, ' A'), word('item', 7, ' is closer'))
    expect(session()).toBe('Venue A is closer')
    texts.item = 'Venue A is closer'
    done()
    hold = null
    await settle()
    expect(session()).toBe('Venue A is closer')
    await tell(word('item', 17, '.'))
    expect(session()).toBe('Venue A is closer.')
  })
})

describe('other changes', () => {
  it('refetches only the conversation that changed, and checks a closed work item only for a running turn', async () => {
    await tell({ entity: 'run', id: 'x', conversationId: 'item' }, { entity: 'message', id: 'y', conversationId: 'item' })
    expect(asked.sort()).toEqual(['conversation.view item', 'workItem.activity'])
    asked.length = 0
    await tell({ entity: 'run', id: 'x', conversationId: 'other' })
    expect(asked).toEqual(['workItem.activity'])
  })

  it("refetches both conversations when it can't tell which one changed", async () => {
    await tell({ entity: 'run', id: 'x' })
    expect(asked.sort()).toEqual(['conversation.view item', 'conversation.view main', 'workItem.activity'])
  })

  it('a changed work item refetches the sidebar and chat; memory and the usage log only notify their own pages', async () => {
    await tell({ entity: 'work_item', id: 'venue' })
    expect(asked).toContain('workspace.list')
    asked.length = 0
    await tell({ entity: 'memory', id: null }, { entity: 'usage', id: 'u' }, { entity: 'usage', id: 'v' })
    expect(asked).toEqual([])
    expect(useStore.getState().changes).toMatchObject({ memory: 1, usage: 2 })
  })
})
