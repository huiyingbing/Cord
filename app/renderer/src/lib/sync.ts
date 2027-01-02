import type { CoreChange } from '../../../../contracts/core.js'
import { addText, type Append } from './live.js'
import { useStore } from './store.js'

type Part = 'main' | 'session' | 'list' | 'activity' | 'settings'
const TALK: Part[] = ['main', 'session']

const NEEDS: Partial<Record<CoreChange['entity'], Part[]>> = {
  message: ['activity', ...TALK],
  run: ['activity', ...TALK],
  conversation: ['list', ...TALK],
  workspace: ['list', ...TALK],
  work_item: ['list', ...TALK],
  plan: ['list', 'main'],
  reminder: ['main'],
  settings: ['settings']
}

let waiting: (Append & { conversationId: string })[] = []

function connect(): Part[] {
  const s = useStore.getState()
  const gaps: Part[] = []
  const rest: typeof waiting = []
  for (const [part, key] of [['main', 'view'], ['session', 'sessionView']] as const) {
    const view = s[key]
    const mine = waiting.filter((a) => a.conversationId === view?.conversation.id)
    if (!view || mine.length === 0) continue
    const next = addText(view, mine)
    if (next.view !== view) s.set({ [key]: next.view })
    if (next.rest.length === 0) continue
    gaps.push(part)
    rest.push(...next.rest.map((a) => ({ ...a, conversationId: view.conversation.id })))
  }
  waiting = rest
  return gaps
}

function take(list: CoreChange[]): void {
  const s = useStore.getState()
  const changes = { ...s.changes }
  const parts = new Set<Part>()
  const open: Partial<Record<Part, string>> = { main: s.conversation?.id, session: s.session?.conversationId }
  for (const c of list) {
    if (c.append && c.id && c.conversationId) {
      waiting.push({ ...c.append, messageId: c.id, conversationId: c.conversationId })
      continue
    }
    changes[c.entity] = (changes[c.entity] ?? 0) + 1
    const which = c.entity === 'conversation' ? c.id : c.conversationId
    for (const part of NEEDS[c.entity] ?? []) if (!which || !TALK.includes(part) || open[part] === which) parts.add(part)
  }
  s.set({ changes })
  for (const part of connect()) parts.add(part)

  const quiet = (job: Promise<void>) => job.catch(() => {})
  if (parts.has('list')) void quiet(s.refreshWorkspaces())
  else if (parts.has('activity')) void quiet(s.refreshActivity())
  if (parts.has('settings')) void quiet(s.refreshSettings())
  const again = (part: Part, job: Promise<void>) =>
    void quiet(job).then(() => {
      connect()
      waiting = waiting.filter((a) => a.conversationId !== open[part])
    })
  if (parts.has('main')) again('main', s.refreshView())
  if (parts.has('session')) again('session', s.refreshSession())
}

export function listen(): () => void {
  let frame = 0
  let list: CoreChange[] = []
  const off = window.cord.on((event) => {
    const store = useStore.getState()
    if (event.type === 'core') {
      list.push(event)
      frame ||= requestAnimationFrame(() => {
        frame = 0
        const now = list
        list = []
        take(now)
      })
    } else if (event.type === 'fullScreen') {
      store.set({ fullScreen: event.on })
    } else if (event.type === 'commands') {
      store.set({ commands: event.list })
    } else if (event.type === 'engines') {
      void store.detect()
    } else if (event.type === 'login') {
      const now = Date.now()
      store.set({
        loginFailed: { ...store.loginFailed, [event.engine]: !event.ok },
        caps: { ...store.caps, [event.engine]: undefined },
        ...(event.ok ? { loginAt: { ...store.loginAt, [event.engine]: now }, quotaAt: { ...store.quotaAt, [event.engine]: now } } : {})
      })
      void store.recheck()
    }
  })
  return () => {
    off()
    if (frame) cancelAnimationFrame(frame)
  }
}
