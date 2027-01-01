import { describe, expect, it } from 'vitest'
import { createStick } from './stick.js'

function list(before: number, cards: number[], after: number, clientHeight = 600) {
  let top = 0
  const el = {
    before,
    cards,
    after,
    clientHeight,
    clientWidth: 400,
    get scrollHeight() {
      return Math.max(el.clientHeight, el.before + el.cards.reduce((a, b) => a + b, 0) + el.after)
    },
    get scrollTop() {
      return (top = Math.min(top, el.scrollHeight - el.clientHeight))
    },
    set scrollTop(y: number) {
      top = Math.max(0, Math.min(y, el.scrollHeight - el.clientHeight))
    },
    getBoundingClientRect: () => ({ top: 48 }),
    querySelector: () => (el.cards.length ? { getBoundingClientRect: () => ({ top: 48 + el.before - el.scrollTop, height: el.cards[0] }) } : null)
  }
  return el as typeof el & HTMLElement
}
type List = ReturnType<typeof list>

const end = (el: List) => el.scrollHeight - el.clientHeight
const cardAt = (el: List) => el.before - el.scrollTop

function opened(el: List) {
  const stick = createStick()
  const draw = (asked = false) => {
    const from = el.scrollTop
    stick.drawn(el, el.cards.length > 0, asked)
    if (el.scrollTop !== from) stick.scrolled(el)
  }
  draw()
  return { draw, scroll: (y: number) => ((el.scrollTop = y), stick.scrolled(el)), stick }
}

describe('where the message list rests', () => {
  it('without an approval, opens at the latest message and follows new ones until the user scrolls up', () => {
    const el = list(3000, [], 0)
    const { draw, scroll } = opened(el)
    expect(el.scrollTop).toBe(2400)
    el.before += 500
    draw()
    expect(el.scrollTop).toBe(2900)
    scroll(1000)
    el.before += 500
    draw()
    expect(el.scrollTop).toBe(1000)
  })

  it('leaves the list alone when the approval card is already fully visible at the bottom', () => {
    const el = list(3000, [160], 80)
    opened(el)
    expect(el.scrollTop).toBe(end(el))
    const tight = list(3000, [160], 440)
    opened(tight)
    expect(tight.scrollTop).toBe(end(tight))
    expect(cardAt(tight)).toBe(0)
  })

  it('scrolls up just enough to show a card pushed out by long queued messages', () => {
    for (const after of [450, 700, 5000]) {
      const el = list(3000, [160], after)
      opened(el)
      expect(cardAt(el), `after the card: ${after}`).toBe(16)
    }
  })

  it('keeps the card visible while older messages load above and the input box grows', () => {
    const el = list(800, [160], 900)
    const { draw, stick } = opened(el)
    el.before += 6000
    draw()
    expect(cardAt(el)).toBe(16)
    el.clientHeight = 300
    stick.rest(el)
    expect(cardAt(el)).toBe(16)
    const low = list(3000, [160], 400)
    const s = opened(low)
    expect(low.scrollTop).toBe(end(low))
    low.clientHeight = 400
    s.stick.rest(low)
    expect(cardAt(low)).toBe(16)
  })

  it('trims the margin for a card almost as tall as the view, and starts a taller one from its top', () => {
    const el = list(3000, [595], 900)
    opened(el)
    expect(cardAt(el)).toBe(5)
    const tall = list(3000, [1500], 900)
    opened(tall)
    expect(cardAt(tall)).toBe(0)
  })

  it('clicking the sidebar row brings a hidden card back into view and leaves a visible one alone', () => {
    const el = list(3000, [160], 2000)
    const { draw, scroll } = opened(el)
    for (const y of [0, end(el), 3100, 2300]) {
      scroll(y)
      draw()
      expect(el.scrollTop, "doesn't pull back after the user scrolls").toBe(y)
      draw(true)
      expect(cardAt(el)).toBe(16)
    }
    scroll(2700)
    draw(true)
    expect(el.scrollTop).toBe(2700)
    draw()
    expect(el.scrollTop).toBe(2700)
  })

  it("doesn't scroll to an approval that arrives while the user is reading", () => {
    const el = list(3000, [], 2000)
    const { draw, scroll } = opened(el)
    el.cards = [160]
    draw()
    expect(el.scrollTop).toBe(end(el))
    const up = list(3000, [], 2000)
    const o = opened(up)
    o.scroll(1000)
    up.cards = [160]
    o.draw()
    expect(up.scrollTop).toBe(1000)
    scroll(end(el))
    draw(true)
    expect(cardAt(el)).toBe(16)
  })

  it('without an approval, clicking the row returns to the latest message', () => {
    const el = list(3000, [], 0)
    const { draw, scroll } = opened(el)
    scroll(500)
    draw(true)
    expect(el.scrollTop).toBe(end(el))
  })

  it('with several cards, shows the first one, then the next once it is answered', () => {
    const el = list(3000, [160, 400, 160], 900)
    const { draw } = opened(el)
    expect(cardAt(el)).toBe(16)
    el.cards.shift()
    draw()
    expect(cardAt(el)).toBe(16)
  })

  it('after the last answer, follows new messages only if the list is at the bottom', () => {
    const el = list(3000, [160], 80)
    const { draw } = opened(el)
    el.cards = []
    draw()
    el.after += 900
    draw()
    expect(el.scrollTop).toBe(end(el))

    const far = list(3000, [160], 2000)
    const o = opened(far)
    const stay = far.scrollTop
    far.cards = []
    o.draw()
    far.after += 900
    o.draw()
    expect(far.scrollTop).toBe(stay)
  })

  it("clicking the row doesn't move a visible card that is near the bottom or was expanded", () => {
    const el = list(3000, [160], 455)
    const { draw, scroll } = opened(el)
    scroll(end(el))
    scroll(end(el) - 20)
    const y = el.scrollTop
    draw(true)
    expect(el.scrollTop).toBe(y)
    draw()
    expect(el.scrollTop).toBe(y)

    const open = list(3000, [160], 200)
    const o = opened(open)
    const at = open.scrollTop
    open.cards = [280]
    o.draw(true)
    expect(open.scrollTop).toBe(at)
    o.draw()
    expect(open.scrollTop).toBe(at)
  })

  it("browser layout shifts don't count as the user scrolling", () => {
    const el = list(3000, [160], 440)
    const a = opened(el)
    for (let i = 0; i < 2; i++) {
      el.clientHeight = 440
      a.stick.rest(el)
      expect(cardAt(el)).toBe(16)
      el.clientHeight = 600
      a.stick.scrolled(el)
      a.stick.rest(el)
      expect(el.scrollTop).toBe(end(el))
    }
    const wide = list(3000, [160], 2000)
    const b = opened(wide)
    wide.clientWidth = 560
    wide.before = 2400
    wide.scrollTop -= 500
    b.stick.scrolled(wide)
    b.stick.rest(wide)
    expect(cardAt(wide)).toBe(16)
    const files = list(3000, [280], 420)
    const c = opened(files)
    expect(cardAt(files)).toBe(16)
    files.cards = [160]
    c.stick.scrolled(files)
    files.clientHeight = 450
    c.stick.rest(files)
    expect(cardAt(files)).toBe(16)
    c.scroll(1000)
    c.draw()
    expect(files.scrollTop).toBe(1000)
  })

  it('leaves the view alone after the user opens a changed file at the bottom', () => {
    const el = list(3000, [], 0)
    const { draw, stick } = opened(el)
    const { scrollTop } = el
    el.before += 240
    stick.scrolled(el)
    el.before += 500
    draw()
    expect(el.scrollTop).toBe(scrollTop)
  })

  it('sending a message jumps to the latest', () => {
    const el = list(3000, [160], 0)
    const { draw, scroll, stick } = opened(el)
    scroll(0)
    stick.toEnd()
    el.after += 2000
    draw()
    expect(el.scrollTop).toBe(end(el))
  })
})

function search(el: List, word: { at: number; height?: number }) {
  const stick = createStick()
  const spot = { rect: () => ({ top: 48 + word.at - el.scrollTop, height: word.height ?? 20 }), show: () => void shown++ }
  let shown = 0
  const draw = ({ go = false, asked = false, gone = false } = {}) => {
    const from = el.scrollTop
    stick.drawn(el, el.cards.length > 0, asked, gone ? null : spot, go)
    if (el.scrollTop !== from) stick.scrolled(el)
  }
  draw({ go: true })
  return { draw, stick, shown: () => shown, at: () => word.at - el.scrollTop, scroll: (y: number) => ((el.scrollTop = y), stick.scrolled(el)) }
}
const MIDDLE = (600 - 20) / 2

describe('opening a conversation from a search result', () => {
  it('puts the searched word in the middle of the list', () => {
    expect(search(list(9000, [], 0), { at: 4000 }).at()).toBe(MIDDLE)
  })

  it('stays within the list near its start and end', () => {
    const first = list(9000, [], 0)
    expect(search(first, { at: 100 }).at()).toBe(100)
    expect(first.scrollTop).toBe(0)
    const last = list(9000, [], 0)
    search(last, { at: 8900 })
    expect(last.scrollTop).toBe(end(last))
  })

  it("doesn't move when new messages arrive, even if it opened at the very end", () => {
    for (const at of [4000, 8900]) {
      const el = list(9000, [], 0)
      const { draw } = search(el, { at })
      const { scrollTop } = el
      el.before += 2000
      draw()
      expect(el.scrollTop).toBe(scrollTop)
    }
  })

  it('keeps the word in place while older messages load above it', () => {
    const el = list(9000, [], 0)
    const word = { at: 4000 }
    const s = search(el, word)
    el.before += 3000
    word.at += 3000
    s.draw()
    expect(s.at()).toBe(MIDDLE)
  })

  it('keeps the word visible when the input box grows', () => {
    const el = list(9000, [], 0)
    const s = search(el, { at: 8900 })
    expect(s.at()).toBe(500)
    el.clientHeight = 400
    s.stick.rest(el)
    expect(s.at()).toBe(380)
  })

  it("doesn't put the word back after the user opens a changed file above it", () => {
    for (const diff of [240, 900]) {
      const el = list(9000, [], 0)
      const word = { at: 4000 }
      const s = search(el, word)
      const { scrollTop } = el
      el.before += diff
      word.at += diff
      s.stick.scrolled(el)
      el.before += 500
      s.draw()
      expect(el.scrollTop).toBe(scrollTop)
    }
  })

  it('slides a wide table back to the word when the pane changes width, but not otherwise', () => {
    const el = list(9000, [], 0)
    const s = search(el, { at: 4000 })
    const before = s.shown()
    expect(before).toBeGreaterThan(0)
    s.draw()
    s.stick.rest(el)
    expect(s.shown()).toBe(before)
    el.clientWidth = 380
    s.stick.rest(el)
    expect(s.shown()).toBe(before + 1)
  })

  it('shows the searched word first when an approval is waiting; the sidebar row still goes to the card', () => {
    const el = list(9000, [160], 900)
    const s = search(el, { at: 4000 })
    expect(s.at()).toBe(MIDDLE)
    s.draw()
    expect(s.at()).toBe(MIDDLE)
    s.draw({ asked: true })
    expect(cardAt(el)).toBe(16)
    s.draw()
    expect(cardAt(el)).toBe(16)
  })

  it('leaves the list where the user scrolls, and returns when the result is clicked again', () => {
    const el = list(9000, [], 0)
    const s = search(el, { at: 4000 })
    s.scroll(1000)
    s.draw()
    expect(el.scrollTop).toBe(1000)
    s.draw({ go: true })
    expect(s.at()).toBe(MIDDLE)
    s.scroll(end(el))
    el.before += 500
    s.draw()
    expect(el.scrollTop).toBe(end(el))
  })

  it('starts a message taller than the list from its top when the word itself is not shown', () => {
    expect(search(list(9000, [], 0), { at: 4000, height: 1500 }).at()).toBe(16)
  })

  it('opens at the latest message when the searched one is no longer there', () => {
    const el = list(9000, [], 0)
    const stick = createStick()
    stick.drawn(el, false, false, null, true)
    expect(el.scrollTop).toBe(end(el))
  })

  it('stays put if the searched message goes away, and sending a message jumps to the latest', () => {
    const el = list(9000, [], 0)
    const s = search(el, { at: 4000 })
    const { scrollTop } = el
    s.draw({ gone: true })
    expect(el.scrollTop).toBe(scrollTop)
    s.stick.toEnd()
    s.draw({ gone: true })
    expect(el.scrollTop).toBe(end(el))
  })

  it('goes to the word again when the list is drawn anew', () => {
    const el = list(9000, [], 0)
    const s = search(el, { at: 4000 })
    s.stick.open()
    s.draw()
    expect(s.at()).toBe(MIDDLE)
  })
})
