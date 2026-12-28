import { expect, it } from 'vitest'
import { tidied } from './text.js'

it('leaves untouched text alone and trims edited text', () => {
  expect(tidied('Venue notes\n', 'Venue notes\n')).toBe('Venue notes\n')
  expect(tidied('Venue notes ', 'Venue notes')).toBe('Venue notes')
  expect(tidied(' Four venues ', 'Three venues ')).toBe('Four venues')
  expect(tidied(' Party ')).toBe('Party')
})
