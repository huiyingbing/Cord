import { expect, it } from 'vitest'
import type { RunningCommand } from '../../contracts/engine.js'
import { createCommands } from './commands.js'

const command = (id: string, startedAt: number, conversationId = 'c1'): RunningCommand => ({ id, engine: 'codex', conversationId, name: null, command: id, startedAt })

function fake(list: RunningCommand[]) {
  let tell = () => {}
  const driver = {
    commands: () => list,
    onCommands: (l: () => void) => void (tell = l),
    commandOutput: (id: string) => `output of ${id}`,
    stopCommand: async (id: string) => driver.set(list.filter((c) => c.id !== id)),
    release: async (conversationId: string) => driver.set(list.filter((c) => c.conversationId !== conversationId)),
    set(next: RunningCommand[]) {
      list = next
      tell()
    }
  }
  return driver
}

it('merges the commands of both agents, and tells the window only when the list changes', async () => {
  const a = fake([command('a', 2)])
  const b = fake([command('b', 1)])
  const sent: string[][] = []
  const commands = createCommands({ drivers: [a, b], exists: () => true, send: (list) => sent.push(list.map((c) => c.id)) })
  expect(commands.list().map((c) => c.id)).toEqual(['b', 'a'])
  a.set([command('a', 2)])
  a.set([command('a', 2)])
  expect(sent).toEqual([['b', 'a']])
  expect([commands.output('b'), commands.output('gone')]).toEqual(['output of b', null])
  await commands.stop('b')
  await commands.stop('gone')
  expect(sent.at(-1)).toEqual(['a'])
})

it('ends the commands of a deleted conversation, even one listed only after it was deleted', () => {
  const a = fake([command('a', 1, 'deleted'), command('b', 2)])
  const gone = new Set<string>()
  const commands = createCommands({ drivers: [a], exists: (id) => !gone.has(id), send: () => {} })
  commands.prune()
  expect(commands.list()).toHaveLength(2)
  gone.add('deleted')
  commands.prune()
  expect(commands.list().map((c) => c.id)).toEqual(['b'])
  a.set([command('b', 2), command('late', 3, 'deleted')])
  expect(commands.list().map((c) => c.id)).toEqual(['b'])
})
