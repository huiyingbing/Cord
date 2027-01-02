import { expect, it } from 'vitest'
import type { RunningCommand } from '../../../../contracts/engine.js'
import { translate } from '../i18n/index.js'
import { cardSide, commandsLine, lasted } from './commands.js'
import type { T } from './store.js'

const t: T = (key, params) => translate('en', key, params)
const command = (engine: RunningCommand['engine']): RunningCommand => ({ id: engine, engine, conversationId: 'c', name: null, command: 'x', startedAt: 0 })

it("says background commands only for Claude Code, since Codex doesn't tell them apart", () => {
  expect(commandsLine(t, [command('claude_code')])).toBe('1 background command running')
  expect(commandsLine(t, [command('claude_code'), command('claude_code')])).toBe('2 background commands running')
  expect(commandsLine(t, [command('codex')])).toBe('1 command running')
  expect(commandsLine(t, [command('claude_code'), command('codex')])).toBe('2 commands running')
})

it('writes how long a command has been running', () => {
  expect([-5, 0, 59_999, 65_000, 3_600_000, 11_100_000].map((ms) => lasted(t, ms))).toEqual(['0s', '0s', '59s', '1m 5s', '1h 0m', '3h 5m'])
})

it('opens above the line when there is room, otherwise on the roomier side, without leaving the message list', () => {
  const box = { top: 50, bottom: 750 }
  expect(cardSide(box, { top: 700, bottom: 726 })).toEqual({ side: 'up', height: 420 })
  expect(cardSide(box, { top: 200, bottom: 226 })).toEqual({ side: 'down', height: 420 })
  expect(cardSide(box, { top: 430, bottom: 456 })).toEqual({ side: 'up', height: 374 })
  expect(cardSide({ top: 50, bottom: 450 }, { top: 120, bottom: 146 })).toEqual({ side: 'down', height: 298 })
})
