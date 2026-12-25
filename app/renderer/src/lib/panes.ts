import type { PanePrefs } from '../../../shared/ipc.js'

export const PANE = { left: 248, leftMax: 320, center: 520, right: 380, gap: 4, out: 4 } as const

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

export function fitPanes(saved: PanePrefs | undefined): PanePrefs {
  return {
    left: clamp(saved?.left ?? PANE.left, PANE.left, PANE.leftMax),
    right: Math.max(PANE.right, saved?.right ?? 400),
    leftOpen: saved?.leftOpen ?? true
  }
}

export function dragPane(side: 'left' | 'right', dx: number, from: { width: number; left: number; right: number }): number {
  const gaps = (from.left ? 1 : 0) + (from.right ? 1 : 0)
  const room = from.width - PANE.out * 2 - PANE.gap * gaps - PANE.center
  return side === 'left' ? clamp(from.left + dx, PANE.left, Math.min(PANE.leftMax, room - from.right)) : clamp(from.right - dx, PANE.right, room - from.left)
}
