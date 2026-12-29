import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ConversationView } from '../contracts/conversation.js'
import type { WorkspaceView } from '../contracts/workspace.js'

type Invoke = (method: string, input: unknown) => Promise<unknown>

let app: ElectronApplication
let page: Page
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cord-e2e-lost-')))
const gone = join(root, 'gone')

const call = <T>(method: string, input?: unknown): Promise<T> =>
  page.evaluate(([m, i]) => (globalThis as unknown as { cord: { invoke: Invoke } }).cord.invoke(m as string, i), [method, input]) as Promise<T>

const turns = () =>
  readFileSync(join(root, 'turns.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { resume: string | null; content: string })

beforeAll(async () => {
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nFAKE_DIR="${root}" exec "${process.execPath}" "${resolve('e2e/fake-claude.mjs')}" "$@"\n`)
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 1\n')
  for (const name of ['claude', 'codex']) chmodSync(join(bin, name), 0o755)
  app = await electron.launch({ args: ['.', `--user-data-dir=${join(root, 'data')}`, '-AppleLanguages', '(en)'], cwd: process.cwd(), env: { ...process.env, HOME: root } as Record<string, string> })
  page = await app.firstWindow()
  await page.waitForSelector('.onb')
  await call('onboarding.complete', { defaultFolder: join(root, 'Cord') })
  await page.reload()
  await page.waitForSelector('.shell')
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

async function send(conversationId: string, text: string) {
  const view = () => call<ConversationView>('conversation.view', { conversationId })
  const settled = async () => (await view()).runs.every((r) => r.status !== 'running')
  await expect.poll(settled, { timeout: 10_000 }).toBe(true)
  await call('message.send', { conversationId, text })
  await expect.poll(settled, { timeout: 10_000 }).toBe(true)
  return view()
}

describe('when the agent no longer has the conversation', () => {
  it.each(['main', 'item'] as const)('%s: the next message is answered in a new conversation that knows the earlier messages', async (where) => {
    let id: string
    const item = { key: 'a', title: 'Compare venues', description: '', engine: 'claude_code', model: 'opus', start: null, due: null, priority: 'medium', dependsOn: [] }
    if (where === 'main') {
      id = (await call<{ id: string }>('assistant.open')).id
      await call('conversation.updateConfig', { conversationId: id, patch: { engine: 'claude_code', model: 'opus' } })
    } else {
      const ws = await call<WorkspaceView>('workspace.create', { config: { name: 'Venue', folder: join(root, 'Cord/Venue'), goal: '', deliverTo: '', format: '', items: [item] } })
      id = (await call<{ id: string }>('workItem.enter', { workItemId: ws.items[0]!.id })).id
      const { text } = await call<{ text: string }>('record.get', { workspaceId: ws.workspace.id })
      await call('record.set', { workspaceId: ws.workspace.id, text: 'The budget is 8000.', base: text })
    }
    await send(id, 'Venue A is too far.')
    writeFileSync(gone, '')
    const before = turns().length
    const view = await send(id, 'What about venue B?').finally(() => rmSync(gone))
    expect(view.runs.map((r) => [r.status, r.attempt, r.errorKind])).toEqual(view.runs.map(() => ['completed', 1, null]))
    expect(view.messages.filter((m) => m.author !== 'note').slice(-2)).toMatchObject([{ author: 'user', text: 'What about venue B?' }, { author: 'agent', text: 'OK' }])
    const [turn, ...more] = turns().slice(before)
    expect(more).toEqual([])
    expect(turn!.resume).toBeNull()
    expect(turn!.content).toContain('Venue A is too far.')
    expect(turn!.content.split('What about venue B?')).toHaveLength(2)
    if (where === 'item') expect(turn!.content).toContain('The budget is 8000.')
  })
})
