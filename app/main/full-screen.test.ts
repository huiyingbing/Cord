import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import { watchFullScreen } from './full-screen.js'

it('reports entering and leaving full screen once, as the animation starts, and ignores plain resizing', () => {
  let on = false
  const win = Object.assign(new EventEmitter(), { isFullScreen: () => on })
  const told: boolean[] = []
  watchFullScreen(win, (now) => told.push(now))
  win.emit('resize')
  expect(told).toEqual([])
  on = true
  win.emit('resize')
  expect(told).toEqual([true])
  win.emit('enter-full-screen')
  expect(told).toEqual([true])
  on = false
  win.emit('leave-full-screen')
  win.emit('resize')
  expect(told).toEqual([true, false])
})
