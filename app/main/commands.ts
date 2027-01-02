import type { RunningCommand } from '../../contracts/engine.js'
import type { EngineDriver } from '../../engines/types.js'

type Driver = Pick<EngineDriver, 'commands' | 'onCommands' | 'commandOutput' | 'stopCommand' | 'release'>

export function createCommands({ drivers, exists, send }: { drivers: Driver[]; exists(conversationId: string): boolean; send(list: RunningCommand[]): void }) {
  const list = () => drivers.flatMap((d) => d.commands()).sort((a, b) => a.startedAt - b.startedAt)
  const owner = (id: string) => drivers.find((d) => d.commands().some((c) => c.id === id))

  function prune(): void {
    for (const conversationId of new Set(list().map((c) => c.conversationId))) {
      if (!exists(conversationId)) for (const d of drivers) void d.release(conversationId).catch(() => {})
    }
  }

  let told = '[]'
  for (const d of drivers)
    d.onCommands(() => {
      const now = list()
      const text = JSON.stringify(now)
      if (text === told) return
      told = text
      send(now)
      prune()
    })

  return {
    list,
    prune,
    output: (id: string) => owner(id)?.commandOutput(id) ?? null,
    stop: async (id: string) => owner(id)?.stopCommand(id)
  }
}
