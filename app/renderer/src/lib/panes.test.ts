import { describe, expect, it } from 'vitest'
import { dragPane, fitPanes, PANE } from './panes.js'

describe('dragging the gaps between panes', () => {
  const from = { width: 1240, left: 248, right: 400 }

  it('keeps the sidebar between 248 and 320 and the middle at 520 or more', () => {
    expect(dragPane('left', 30, from)).toBe(278)
    expect(dragPane('left', -200, from)).toBe(PANE.left)
    expect(dragPane('left', 600, from)).toBe(304)
    expect(dragPane('left', 600, { ...from, width: 1600 })).toBe(PANE.leftMax)
  })

  it('widens the right pane to the left, from 380 up, keeping the middle at 520 or more', () => {
    expect(dragPane('right', -20, from)).toBe(420)
    expect(dragPane('right', 300, from)).toBe(PANE.right)
    expect(dragPane('right', -600, from)).toBe(456)
    expect(dragPane('right', -700, { ...from, width: 1800 })).toBe(1016)
  })

  it('counts only one gap when one side is open', () => {
    expect(dragPane('right', -2000, { width: 1240, left: 0, right: 400 })).toBe(708)
    expect(dragPane('left', 600, { width: 1240, left: 248, right: 0 })).toBe(PANE.leftMax)
  })

  it('still leaves 520 in the middle of the narrowest window', () => {
    expect(1240 - PANE.out * 2 - PANE.gap * 2 - PANE.leftMax - PANE.right).toBeGreaterThanOrEqual(PANE.center)
  })
})

it('moves a saved width to the nearest valid one, and uses the default without one', () => {
  expect(fitPanes(undefined)).toEqual({ left: 248, right: 400, leftOpen: true })
  expect(fitPanes({ left: 100, right: 100, leftOpen: false })).toEqual({ left: 248, right: 380, leftOpen: false })
  expect(fitPanes({ left: 900, right: 700, leftOpen: true })).toEqual({ left: 320, right: 700, leftOpen: true })
})
