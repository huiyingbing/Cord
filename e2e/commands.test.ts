import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, it } from 'vitest'

type Invoke = (method: string, input: unknown) => Promise<unknown>

let app: ElectronApplication
let page: Page
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cord-e2e-commands-')))

const call = <T>(method: string, input?: unknown): Promise<T> =>
  page.evaluate(([m, i]) => (globalThis as unknown as { cord: { invoke: Invoke } }).cord.invoke(m as string, i), [method, input]) as Promise<T>

beforeAll(async () => {
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nFAKE_DIR="${root}" exec "${process.execPath}" "${resolve('e2e/fake-claude.mjs')}" "$@"\n`)
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 1\n')
  for (const name of ['claude', 'codex']) chmodSync(join(bin, name), 0o755)
  app = await electron.launch({ args: ['.', `--user-data-dir=${join(root, 'data')}`, '-AppleLanguages', '(en)'], cwd: process.cwd(), env: { ...process.env, HOME: root } as Record<string, string> })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.waitForSelector('.onb')
  await call('onboarding.complete', { defaultFolder: join(root, 'Cord') })
  await page.reload()
  await page.waitForSelector('.shell')
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

const send = async (pane: Locator, text: string) => {
  await pane.locator('textarea').fill(text)
  await pane.locator('textarea').press('Enter')
}
const line = (pane: Locator) => pane.locator('.cmds > .line')
const replies = (pane: Locator, text: string) => pane.locator('.text', { hasText: text })
const turns = () => readFileSync(join(root, 'turns.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; resume: string | null; content: string })
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

it('a background command stays listed through the next message and Stop, and its result comes into the conversation', async () => {
  const item = { key: 'a', title: 'Build the page', description: '', engine: 'claude_code', model: 'opus', start: null, due: null, priority: 'medium', dependsOn: [] }
  await call('workspace.create', { config: { name: 'Site', folder: join(root, 'Cord/Site'), goal: '', deliverTo: '', format: '', items: [item] } })
  await page.locator('.item-row').click()
  const pane = page.locator('.session')
  await replies(pane, 'OK').first().waitFor()
  expect(await line(pane).count()).toBe(0)

  await send(pane, '[serve]')
  await line(pane).waitFor()
  expect(await line(pane).innerText()).toBe('1 background command running')
  await replies(pane, 'The preview is open.').waitFor()
  const list = pane.locator('.s-messages')
  expect(await list.evaluate((el) => el.lastElementChild!.className), 'the last thing in the conversation').toBe('cmds')

  await expect.poll(() => list.locator('.s-note').count()).toBe(2)
  const before = await list.evaluate((el) => el.scrollTop)
  await line(pane).click()
  const card = pane.getByRole('dialog', { name: 'Running commands' })
  await card.getByText('request 3').waitFor()
  const text = await card.innerText()
  expect(text).toContain('Preview the page')
  expect(text).toContain('$ npm run dev')
  expect(text).toMatch(/\ds\n/)
  const [inner, outer] = [await card.boundingBox(), await list.boundingBox()]
  expect(inner!.y >= outer!.y && inner!.y + inner!.height <= outer!.y + outer!.height, 'the whole card is visible').toBe(true)
  expect(await list.evaluate((el) => el.scrollTop)).toBe(before)
  await page.keyboard.press('Escape')
  expect(await card.count()).toBe(0)

  // the same process answers, so nothing said in between is forgotten
  await send(pane, 'And the title?')
  await expect.poll(() => turns().length).toBe(3)
  const [, serve, next] = turns()
  expect(next!.pid).toBe(serve!.pid)

  await send(pane, '[hang]')
  await pane.locator('.btn-stop').click()
  await pane.getByText('You stopped this turn.').waitFor()
  expect(await line(pane).count()).toBe(1)
  expect(alive(serve!.pid)).toBe(true)

  writeFileSync(join(root, 'done'), '')
  await replies(pane, 'The preview has finished.').waitFor()
  await pane.getByText('Background command finished: Preview the page').waitFor()
  await expect.poll(() => line(pane).count()).toBe(0)
  rmSync(join(root, 'done'))
}, 30_000)

it('works the same in the main chat, and Stop in the card ends one command', async () => {
  await page.locator('.row-assistant').click()
  const { id } = await call<{ id: string }>('assistant.open')
  await call('conversation.updateConfig', { conversationId: id, patch: { engine: 'claude_code', model: 'opus' } })
  const pane = page.locator('.main')
  await send(pane, '[serve]')
  await line(pane).waitFor()
  expect(await line(page.locator('.session')).count(), 'not in the other conversation').toBe(0)
  const { pid } = turns().at(-1)!
  await line(pane).click()
  await pane.getByRole('button', { name: 'Stop: Preview the page' }).click()
  await expect.poll(() => line(pane).count()).toBe(0)
  expect(await call('command.list')).toEqual([])
  await send(pane, '[serve]')
  await line(pane).waitFor()
  expect(turns().at(-1)!.pid, 'sent while the process was still open').toBe(pid)
}, 30_000)

it('quitting ends what is still running', async () => {
  const { pid } = turns().at(-1)!
  expect(alive(pid)).toBe(true)
  await app.close()
  await expect.poll(() => alive(pid)).toBe(false)
}, 30_000)
