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
