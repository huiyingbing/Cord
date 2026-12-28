import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && !context.parentURL?.includes('/node_modules/')) {
      return next(specifier.slice(0, -3) + '.ts', context)
    }
    return next(specifier, context)
  }
})

const { fakeDeps, FakeEngine } = await import('../../../tests/acceptance/helpers.js')
const { openDatabase } = await import('../../db/database.js')
const { createConversationApi } = await import('../../db/conversations.js')
const { createCoordinator } = await import('../coordinator.js')
const dir = process.argv[2]!
const engine = new FakeEngine('codex')
let n = 0
const deps = fakeDeps(dir, {
  newId: () => `child-${++n}`,
  engines: { codex: engine, claude_code: new FakeEngine('claude_code') }
})
const db = openDatabase(dir)
db.function('kill_writer', () => process.kill(process.pid, 'SIGKILL'))
if (process.argv[3] === 'handoff') {
  db.exec(`
    CREATE TEMP TRIGGER kill_on_handoff AFTER INSERT ON run WHEN NEW.handoff IS NOT NULL
    BEGIN SELECT kill_writer(); END;
  `)
  createCoordinator(db, deps, () => {})
} else {
  const { api, updates, approvals } = createCoordinator(db, deps, () => {})
  const conversation = createConversationApi(db, deps, () => {}, updates, approvals).openAssistantConversation({
    engine: 'codex', model: 'A', approvalMode: 'ask', effort: null
  })
  if (process.argv[3] === 'before-session') {
    api.sendMessage(conversation.id, 'Check the registration count')
    process.kill(process.pid, 'SIGKILL')
  }
  db.exec(`
    CREATE TEMP TRIGGER kill_on_third AFTER UPDATE OF text ON message WHEN NEW.text = 'ABC'
    BEGIN SELECT kill_writer(); END;
  `)
  api.sendMessage(conversation.id, 'Please continue')
  engine.last.emit({ type: 'session', sessionId: 'saved-session' })
  for (const part of ['A', 'B', 'C']) engine.last.text(part)
  engine.last.finish()
  await api.idle()
}
