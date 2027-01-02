import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EngineId, QuotaWindow } from '../../contracts/engine.js'
import type { EngineStatus } from '../../engines/types.js'
import type { CordEvent } from '../shared/ipc.js'

type Asked = { engine: EngineId; what: 'status' | 'quota' | 'login'; answer(value: unknown): void }
const fake = vi.hoisted(() => {
  const asked: { engine: string; what: string; answer(value: unknown): void }[] = []
  const ask = (engine: string, what: string) => new Promise((resolve) => asked.push({ engine, what, answer: resolve }))
  const driver = (engine: string) => () => ({
    id: engine,
    capabilities: () => Promise.reject(new Error('unavailable')),
    start: () => { throw new Error('not used') },
    status: () => ask(engine, 'status'),
    readQuota: () => ask(engine, 'quota'),
    login: () => Promise.resolve({ done: ask(engine, 'login'), cancel: async () => {} }),
    invalidate() {},
    commands: () => [],
    onCommands() {},
    commandOutput: () => null,
    stopCommand: async () => {},
    release: async () => {},
    dispose: async () => {}
  })
  return { asked, driver }
})
vi.mock('electron', () => ({ app: { getVersion: () => '1.2.3', getPath: () => tmpdir() }, dialog: {}, shell: {} }))
vi.mock('../../engines/codex/driver.js', () => ({ createCodexDriver: fake.driver('codex') }))
vi.mock('../../engines/claude/driver.js', () => ({ createClaudeDriver: fake.driver('claude_code') }))
vi.mock('../../engines/shared/env.js', () => ({ askShellPath: async () => {} }))
const { createServices } = await import('./services.js')

const status = (engine: EngineId, loggedIn = true): EngineStatus => ({ engine, installed: true, version: '1', loggedIn, plan: null })
const windows: QuotaWindow[] = [{ kind: 'five_hour', usedPercent: 48, resetsAt: null }]
let services: Awaited<ReturnType<typeof createServices>>
let events: CordEvent[] = []
function answer(what: Asked['what'], value: (engine: EngineId) => unknown): number {
  const list = (fake.asked as Asked[]).filter((a) => a.what === what)
  for (const a of list) {
    a.answer(value(a.engine))
    fake.asked.splice(fake.asked.indexOf(a), 1)
  }
  return list.length
}
const waiting = (what: Asked['what']) => (fake.asked as Asked[]).filter((a) => a.what === what).map((a) => a.engine)

beforeEach(async () => {
  fake.asked.length = 0
  events = []
  services = await createServices({
    dataDir: mkdtempSync(join(tmpdir(), 'cord-services-')), language: () => 'zh', send: (e) => events.push(e), window: () => null, onModels() {}, modelNames: () => ({})
  })
})
afterEach(async () => {
  answer('status', (e) => status(e))
  await services.dispose()
})

it('shares one check while it is running, then checks again afterwards', async () => {
  const both = [services.handlers['engines.detect'](undefined), services.handlers['engines.detect'](undefined)]
  expect(answer('status', (e) => status(e))).toBe(2)
  for (const list of await Promise.all(both)) expect(list.map((s) => [s.engine, s.loggedIn])).toEqual([['codex', true], ['claude_code', true]])
  const again = services.handlers['engines.detect'](undefined)
  expect(answer('status', (e) => status(e, false))).toBe(2)
  expect((await again).map((s) => s.loggedIn)).toEqual([false, false])
})

it('checks again after signing in instead of using a check that started earlier', async () => {
  await services.handlers['engines.login']({ engine: 'codex' })
  answer('login', () => ({ ok: true }))
  await vi.waitFor(() => expect(events).toContainEqual({ type: 'login', engine: 'codex', ok: true }))
  void services.handlers['engines.detect'](undefined)
  expect(waiting('status')).toEqual(['codex', 'claude_code', 'codex', 'claude_code'])
})

it('reads usage one agent at a time, shares a read in progress, and skips agents that are signed out', async () => {
  const quota = services.handlers['engines.quota']
  const both = [quota({ engine: 'codex' }), quota({ engine: 'codex' })]
  void quota({ engine: 'claude_code' })
  await vi.waitFor(() => expect(waiting('quota')).toEqual(['codex', 'claude_code']))
  answer('quota', () => windows)
  expect(await Promise.all(both)).toEqual([windows, windows])
  const next = quota({ engine: 'codex' })
  await vi.waitFor(() => expect(waiting('quota')).toEqual(['codex']))
  answer('quota', () => null)
  expect(await next).toBeNull()

  answer('status', (e) => status(e, e !== 'codex'))
  await services.handlers['engines.detect'](undefined)
  answer('status', (e) => status(e, e !== 'codex'))
  await vi.waitFor(() => expect(waiting('status')).toEqual([]))
  expect(await quota({ engine: 'codex' })).toBeNull()
  expect(waiting('quota')).toEqual([])
})

it('after switching accounts, ignores a usage read that started before the sign-in', async () => {
  const quota = services.handlers['engines.quota']
  const old = quota({ engine: 'codex' })
  await vi.waitFor(() => expect(waiting('quota')).toEqual(['codex']))
  await services.handlers['engines.login']({ engine: 'codex' })
  answer('login', () => ({ ok: true }))
  await vi.waitFor(() => expect(events.some((e) => e.type === 'login')).toBe(true))
  const fresh = quota({ engine: 'codex' })
  await vi.waitFor(() => expect(waiting('quota')).toEqual(['codex', 'codex']))
  ;(fake.asked as Asked[]).filter((a) => a.what === 'quota').forEach((a, i) => a.answer(i === 0 ? null : windows))
  expect(await old).toBeNull()
  expect(await fresh).toEqual(windows)
})
