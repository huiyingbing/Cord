import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConversationView, FileRef } from '../../../../contracts/conversation.js'
import { call } from './api.js'
import { useCommands } from './commands.js'
import { explain } from './errors.js'
import { useStick } from './stick.js'
import { say, useStore } from './store.js'

export type Act = (action: () => Promise<unknown>) => Promise<boolean>
export type Send = (text: string, refs?: FileRef[]) => Promise<boolean>

const LATE = 200

const FIRST = 40
const MORE = 80

export async function refetch(conversationId: string): Promise<void> {
  const s = useStore.getState()
  await (s.conversation?.id === conversationId ? s.refreshView() : s.refreshSession()).catch(() => {})
}

interface Sending {
  key: number
  conversationId: string
  text: string
  refs: FileRef[]
  id?: string
}

function useShown(conversationId: string | undefined, total: number, least: number): number {
  const [state, setState] = useState({ conversationId, shown: FIRST })
  const shown = Math.max(state.conversationId === conversationId ? state.shown : FIRST, least)
  useEffect(() => {
    if (!conversationId || shown === Infinity) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setState({ conversationId, shown: shown + MORE < total ? shown + MORE : Infinity }))
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [conversationId, shown])
  return shown
}

export function useTalk(view: ConversationView | null) {
  const conversationId = view?.conversation.id
  const found = useStore((s) => (s.found?.conversationId === conversationId ? s.found : null))
  const list = useStick(conversationId, !!view?.pendingApprovals.length, found)
  const total = view?.messages.length ?? 0
  const at = found && view ? view.messages.findIndex((m) => m.id === found.messageId) : -1
  const shown = useShown(conversationId, total, at < 0 ? 0 : total - at + FIRST)
  const commands = useCommands(conversationId)
  const [error, setError] = useState<string | null>(null)
  const [late, setLate] = useState<Sending[]>([])
  const count = useRef(0)

  const act = useCallback<Act>(async (action) => {
    setError(null)
    try {
      await action()
      return true
    } catch (e) {
      setError(explain(say, e))
      return false
    }
  }, [])

  const send: Send = async (text, refs = []) => {
    const mine = { key: ++count.current, conversationId: conversationId!, text, refs }
    list.toEnd()
    if (found) useStore.getState().set({ found: null })
    const timer = setTimeout(() => setLate((all) => [...all, mine]), LATE)
    const ok = await act(async () => {
      const { id } = await call('message.send', { conversationId: mine.conversationId, text, refs })
      setLate((all) => all.map((x) => (x.key === mine.key ? { ...x, id } : x)))
    })
    clearTimeout(timer)
    if (ok) await refetch(mine.conversationId)
    setLate((all) => all.filter((x) => x.key !== mine.key))
    return ok
  }

  const sending = late.filter((x) => x.conversationId === conversationId && !view?.messages.some((m) => m.id === x.id))
  return { list, shown, act, send, sending, error, setError, commands }
}
