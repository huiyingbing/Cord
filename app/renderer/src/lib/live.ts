import type { ConversationView } from '../../../../contracts/conversation.js'

export interface Append {
  messageId: string
  at: number
  text: string
}

export function addText(view: ConversationView, appends: Append[]): { view: ConversationView; rest: Append[] } {
  const rest: Append[] = []
  const texts = new Map<string, string>()
  const textOf = (id: string) => texts.get(id) ?? view.messages.findLast((m) => m.id === id)?.text
  for (const a of appends) {
    const now = textOf(a.messageId)
    if (now === undefined || now.length < a.at) rest.push(a)
    else if (now.length === a.at) texts.set(a.messageId, now + a.text)
  }
  if (texts.size === 0) return { view, rest }
  return { view: { ...view, messages: view.messages.map((m) => (texts.has(m.id) ? { ...m, text: texts.get(m.id)! } : m)) }, rest }
}

export function newer(old: ConversationView | null, now: ConversationView): ConversationView {
  if (old?.conversation.id !== now.conversation.id) return now
  const going = new Set(now.runs.filter((r) => r.status === 'running' || r.status === 'stopping').map((r) => r.replyMessageId))
  const kept = going.size === 0 ? now : { ...now, messages: now.messages.map((m) => {
    const mine = going.has(m.id) ? old.messages.findLast((x) => x.id === m.id)?.text : undefined
    return mine && mine.length > m.text.length && mine.startsWith(m.text) ? { ...m, text: mine } : m
  }) }
  return share(old, kept)
}

const idOf = (x: unknown): unknown => (typeof x === 'object' && x !== null ? (x as { id?: unknown }).id : undefined)

export function share<T>(old: unknown, now: T): T {
  if (Object.is(old, now)) return now
  if (typeof old !== 'object' || typeof now !== 'object' || old === null || now === null) return now
  if (Array.isArray(old) !== Array.isArray(now)) return now
  let same = true
  const use = (before: unknown, value: unknown) => {
    const next = share(before, value)
    if (!Object.is(next, before)) same = false
    return next
  }
  if (Array.isArray(old) && Array.isArray(now)) {
    const byId = new Map(old.filter((x) => idOf(x) !== undefined).map((x) => [idOf(x), x]))
    const next = now.map((x, i) => {
      const found = share(byId.size > 0 ? byId.get(idOf(x)) : old[i], x)
      if (!Object.is(found, old[i])) same = false
      return found
    })
    return (same && old.length === now.length ? old : next) as T
  }
  const a = old as Record<string, unknown>
  const b = now as Record<string, unknown>
  const next = Object.fromEntries(
    Object.keys(b).map((k) => {
      if (!(k in a)) same = false
      return [k, use(a[k], b[k])]
    })
  )
  return (same && Object.keys(a).length === Object.keys(b).length ? old : next) as T
}

export function once(job: () => Promise<void>): () => Promise<void> {
  let going: Promise<void> | null = null
  let again = false
  async function run() {
    for (;;) {
      again = false
      try {
        await job()
        if (!again) return
      } catch (e) {
        if (!again) throw e
      }
    }
  }
  return () => {
    if (going) again = true
    else
      going = run().finally(() => {
        going = null
      })
    return going
  }
}
