import { expect, it } from 'vitest'
import { pressed } from './keys.js'

const press = (key: string, more = {}) => pressed({ key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...more })

it('matches the four shortcuts, but not without ⌘ or with extra modifiers', () => {
  expect(['k', '1', 'n', ',', 'K', 'j'].map((k) => press(k))).toEqual(['search', 'assistant', 'new', 'settings', 'search', undefined])
  expect(press('k', { shiftKey: true })).toBeUndefined()
  expect(press('k', { metaKey: false })).toBeUndefined()
})
