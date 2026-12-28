import { describe, expect, it } from 'vitest'
import type { ConversationView } from '../../../../contracts/conversation.js'
import { addText, newer, once, share } from './live.js'

const view = (texts: Record<string, string>, status = 'running') =>
  ({
    conversation: { id: 'c1' },
    messages: Object.entries(texts).map(([id, text]) => ({ id, author: 'agent', runId: `r-${id}`, text })),
    runs: Object.keys(texts).map((id) => ({ id: `r-${id}`, replyMessageId: id, status: id === 'now' ? status : 'completed' })),
    tools: [{ runId: 'r-now', toolCallId: 't1', name: 'Read' }]
  }) as unknown as ConversationView
const textOf = (v: ConversationView, id = 'now') => v.messages.find((m) => m.id === id)?.text

describe('appending text as it is written', () => {
  it('appends in order and leaves other messages as the same objects', () => {
    const before = view({ old: 'Earlier reply', now: 'Venue' })
    const { view: after, rest } = addText(before, [{ messageId: 'now', at: 5, text: ' A' }, { messageId: 'now', at: 7, text: ' is closer' }])
    expect(textOf(after)).toBe('Venue A is closer')
    expect(rest).toEqual([])
    expect(after.messages[0]).toBe(before.messages[0])
    expect(after.runs).toBe(before.runs)
  })

  it("doesn't append what a refetch already brought, and returns the same object when nothing changed", () => {
    const before = view({ now: 'Venue A is closer' })
    const result = addText(before, [{ messageId: 'now', at: 5, text: ' A' }, { messageId: 'now', at: 7, text: ' is closer' }])
    expect(result.view).toBe(before)
    expect(result.rest).toEqual([])
  })

  it('holds text that has a gap or no message yet, then fits it in after a refetch without losing a character', () => {
    const appends = [{ messageId: 'now', at: 10, text: ' closer' }, { messageId: 'next', at: 0, text: 'ok' }]
    const { view: same, rest } = addText(view({ now: 'Venue' }), appends)
    expect(textOf(same)).toBe('Venue')
    expect(rest).toEqual(appends)
    const fetched = addText(view({ now: 'Venue A is', next: '' }), rest)
    expect(textOf(fetched.view)).toBe('Venue A is closer')
    expect(textOf(fetched.view, 'next')).toBe('ok')
    expect(fetched.rest).toEqual([])
  })
})

describe('a refetched conversation', () => {
  it('keeps the longer text when more was written during the fetch', () => {
    expect(textOf(newer(view({ now: 'Venue A is closer' }), view({ now: 'Venue A' })))).toBe('Venue A is closer')
  })

  it('uses the fetched version for finished or mismatched replies, or another conversation', () => {
    expect(textOf(newer(view({ now: 'Venue A is closer' }), view({ now: 'Venue A' }, 'completed')))).toBe('Venue A')
    expect(textOf(newer(view({ now: 'Venue B is closer' }), view({ now: 'Venue A' })))).toBe('Venue A')
    const other = { ...view({ now: 'Ven' }), conversation: { id: 'c2' } } as ConversationView
    expect(newer(view({ now: 'Venue' }), other)).toBe(other)
  })

  it('unchanged parts stay the same objects', () => {
    const old = view({ old: 'Earlier reply', now: 'Venue' })
    const next = newer(old, view({ old: 'Earlier reply', now: 'Venue A' }))
    expect(next.messages[0]).toBe(old.messages[0])
    expect(next.messages[1]).not.toBe(old.messages[1])
    expect(next.tools).toBe(old.tools)
    expect(newer(old, structuredClone(old))).toBe(old)
  })
})

describe('share', () => {
  it('reuses the old value when nothing changed, and notices added, removed or moved items', () => {
    const old = { list: [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 3 }], note: null as string | null }
    expect(share(old, structuredClone(old))).toBe(old)
    const fewer = share(old, { list: [{ id: 'a', n: 1 }, { id: 'c', n: 3 }], note: null })
    expect(fewer.list).toEqual([{ id: 'a', n: 1 }, { id: 'c', n: 3 }])
    expect(fewer.list[1]).toBe(old.list[2])
    const moved = share(old, { ...old, list: [{ id: 'b', n: 2 }, { id: 'a', n: 1 }, { id: 'c', n: 3 }] })
    expect(moved.list.map((x) => x.id)).toEqual(['b', 'a', 'c'])
    expect(moved.list[0]).toBe(old.list[1])
    expect(share(old, { ...old, note: 'here now' })).toEqual({ ...old, note: 'here now' })
    expect(share({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 })
    expect(share({ a: 1, b: 2 }, { a: 1, c: undefined })).toStrictEqual({ a: 1, c: undefined })
    expect(share([1, 2], [1, 2, 3])).toEqual([1, 2, 3])
    expect(share(null, { a: 1 })).toEqual({ a: 1 })
    expect(share({ a: 1 }, null)).toBeNull()
    expect(share([1], { 0: 1 })).toEqual({ 0: 1 })
  })
})

describe('once', () => {
  it('requests made during a run share one more run, and callers get the later result', async () => {
    const finish: (() => void)[] = []
    let started = 0
    const job = once(() => new Promise<void>((r) => (started++, finish.push(r))))
    const first = job()
    const later = [job(), job()]
    expect(started).toBe(1)
    finish[0]!()
    await new Promise((r) => setTimeout(r))
    expect(started).toBe(2)
    finish[1]!()
    await Promise.all([first, ...later])
    void job()
    expect(started).toBe(3)
  })

  it('still reports a failure, unless a later run replaces it', async () => {
    let bad = true
    const job = once(async () => {
      if (bad) throw new Error('x')
    })
    await expect(job()).rejects.toThrow('x')
    const first = job()
    bad = false
    await Promise.all([first, job()].map((p) => p.catch(() => {})))
    await expect(job()).resolves.toBeUndefined()
  })
})
