import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { clearMarks, markFound, type Found, type Mark } from './found.js'
import { useStore } from './store.js'

const NEAR = 40
const GAP = 16

interface Spot {
  top: number
  height: number
}

const spotOf = (el: HTMLElement, { top, height }: ReturnType<Mark['rect']>): Spot => ({ top: top - el.getBoundingClientRect().top + el.scrollTop, height })

function firstCard(el: HTMLElement): Spot | null {
  const card = el.querySelector('[data-approval]')?.getBoundingClientRect()
  return card ? spotOf(el, card) : null
}

const nearEnd = (el: HTMLElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR

const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1

const inView = (el: HTMLElement, card: Spot): boolean => card.top >= el.scrollTop - 1 && card.top + card.height <= el.scrollTop + el.clientHeight + 1

function restAt(el: HTMLElement, card: Spot | null): number {
  const end = el.scrollHeight - el.clientHeight
  if (!card || card.top >= end) return end
  return card.top - Math.max(0, Math.min(GAP, el.clientHeight - card.height))
}

export function createStick() {
  let at: 'open' | 'end' | 'card' | 'found' | 'free' = 'open'
  let mark: Pick<Mark, 'rect' | 'show'> | null = null
  let markAt = 0
  let put = { top: 0, width: 0, height: 0, mark: 0 }

  const markNow = (el: HTMLElement): number => spotOf(el, mark!.rect()).top - el.scrollTop

  function rest(el: HTMLElement): void {
    if (at === 'free') return
    if (at === 'found') {
      if (el.clientWidth !== put.width) mark!.show()
      const { top, height } = spotOf(el, mark!.rect())
      el.scrollTop = top - Math.min(markAt, Math.max(GAP, el.clientHeight - height))
    } else el.scrollTop = restAt(el, at === 'card' ? firstCard(el) : null)
    put = { top: el.scrollTop, width: el.clientWidth, height: el.clientHeight, mark: at === 'found' ? markNow(el) : 0 }
  }

  function toMark(el: HTMLElement): void {
    mark!.show()
    const { top, height } = spotOf(el, mark!.rect())
    el.scrollTop = top - Math.max(GAP, (el.clientHeight - height) / 2)
    markAt = top - el.scrollTop
    at = 'found'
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
    drawn(el: HTMLElement, waiting: boolean, asked: boolean, found: typeof mark = null, clicked = false): void {
      mark = found
      if (found && (clicked || at === 'open')) toMark(el)
      else if (at === 'found' && !found) at = 'free'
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
          if (at === 'found' ? !same(markNow(el), put.mark) : at === 'end' && !nearEnd(el)) at = 'free'
          return
        }
      }
      at = nearEnd(el) ? 'end' : 'free'
    }
  }
}

export function useStick(conversationId: string | undefined, waiting: boolean, found: Found | null) {
  const [stick] = useState(createStick)
  const box = useRef<HTMLDivElement>(null)
  const jump = useStore((s) => (s.jump?.conversationId === conversationId ? s.jump : null))
  const jumped = useRef(jump)
  const wentTo = useRef<{ found: Found; word?: string | null }>(null)

  useLayoutEffect(() => {
    const el = box.current
    const asked = !!jump && jump !== jumped.current
    jumped.current = jump
    if (!el) return
    const clicked = !!found && found !== wentTo.current?.found
    const mark = found && markFound(el, found, clicked ? undefined : wentTo.current?.word)
    stick.drawn(el, waiting, asked, mark, clicked)
    wentTo.current = found && { found, word: mark?.word }
  })
  useLayoutEffect(() => (found ? clearMarks : undefined), [found])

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
