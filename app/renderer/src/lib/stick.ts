import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from './store.js'

const NEAR = 40
const GAP = 16

interface Card {
  top: number
  height: number
}

function firstCard(el: HTMLElement): Card | null {
  const card = el.querySelector('[data-approval]')?.getBoundingClientRect()
  return card ? { top: card.top - el.getBoundingClientRect().top + el.scrollTop, height: card.height } : null
}

const nearEnd = (el: HTMLElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR

const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1

const inView = (el: HTMLElement, card: Card): boolean => card.top >= el.scrollTop - 1 && card.top + card.height <= el.scrollTop + el.clientHeight + 1

function restAt(el: HTMLElement, card: Card | null): number {
  const end = el.scrollHeight - el.clientHeight
  if (!card || card.top >= end) return end
  return card.top - Math.max(0, Math.min(GAP, el.clientHeight - card.height))
}

export function createStick() {
  let at: 'open' | 'end' | 'card' | 'free' = 'open'
  let put = { top: 0, width: 0, height: 0 }

  function rest(el: HTMLElement): void {
    if (at === 'free') return
    el.scrollTop = restAt(el, at === 'card' ? firstCard(el) : null)
    put = { top: el.scrollTop, width: el.clientWidth, height: el.clientHeight }
  }

  function byBrowser(el: HTMLElement): boolean {
    if (el.clientWidth !== put.width || el.clientHeight !== put.height) return true
    const end = el.scrollHeight - el.clientHeight
    if (put.top <= end + 1 || !same(el.scrollTop, end)) return false
    put.top = el.scrollTop
    return true
  }
  return {
    rest,
    open(): void {
      at = 'open'
    },
    toEnd(): void {
      at = 'end'
    },
    drawn(el: HTMLElement, waiting: boolean, asked: boolean): void {
      if (asked) {
        const card = waiting ? firstCard(el) : null
        at = !card || !inView(el, card) ? 'open' : same(restAt(el, card), el.scrollTop) ? 'card' : 'free'
      }
      if (at === 'open') at = waiting ? 'card' : 'end'
      else if (at === 'card' && !waiting) at = nearEnd(el) ? 'end' : 'free'
      rest(el)
    },
    scrolled(el: HTMLElement): void {
      if (at !== 'free') {
        if (byBrowser(el)) return
        if (same(el.scrollTop, put.top)) {
          if (at === 'end' && !nearEnd(el)) at = 'free'
          return
        }
      }
      at = nearEnd(el) ? 'end' : 'free'
    }
  }
}

export function useStick(conversationId: string | undefined, waiting: boolean) {
  const [stick] = useState(createStick)
  const box = useRef<HTMLDivElement>(null)
  const jump = useStore((s) => (s.jump?.conversationId === conversationId ? s.jump : null))
  const jumped = useRef(jump)

  useLayoutEffect(() => {
    const asked = !!jump && jump !== jumped.current
    jumped.current = jump
    if (box.current) stick.drawn(box.current, waiting, asked)
  })

  const ref = useCallback(
    (el: HTMLDivElement) => {
      box.current = el
      stick.open()
      const watch = new ResizeObserver(() => stick.rest(el))
      watch.observe(el)
      return () => {
        watch.disconnect()
        box.current = null
      }
    },
    [stick]
  )
  const onScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => stick.scrolled(e.currentTarget), [stick])

  return { ref, onScroll, toEnd: stick.toEnd }
}
