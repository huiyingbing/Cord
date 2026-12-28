import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ConversationView } from '../contracts/conversation.js'
import type { WorkspaceView } from '../contracts/workspace.js'

type Invoke = (method: string, input: unknown) => Promise<unknown>

let app: ElectronApplication
let page: Page
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cord-e2e-approval-')))

const call = <T>(method: string, input?: unknown): Promise<T> =>
  page.evaluate(([m, i]) => (globalThis as unknown as { cord: { invoke: Invoke } }).cord.invoke(m as string, i), [method, input]) as Promise<T>

beforeAll(async () => {
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${resolve('e2e/fake-claude.mjs')}" "$@"\n`)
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

const look = (list: string) =>
  page.locator(list).evaluate((el) => {
    const box = el.getBoundingClientRect()
    const card = el.querySelector('[data-approval]')?.getBoundingClientRect()
    return { whole: !!card && card.top >= box.top - 1 && card.bottom <= box.bottom + 1, top: el.scrollTop, fromEnd: el.scrollHeight - el.scrollTop - el.clientHeight }
  })

const scrollTo = async (list: string, top: number) => {
  await page.locator(list).evaluate((el, y) => void (el.scrollTop = y), top)
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))')
}

async function waitForApproval(conversationId: string) {
  const view = () => call<ConversationView>('conversation.view', { conversationId })
  await expect.poll(async () => (await view()).runs.at(-1)?.status ?? 'completed', { timeout: 10_000 }).toBe('completed')
  await call('message.send', { conversationId, text: '[ask]' })
  await expect.poll(async () => (await view()).pendingApprovals.length, { timeout: 10_000 }).toBe(1)
  await call('message.send', { conversationId, text: 'A long queued message\n'.repeat(120) })
}

async function checkRules(list: string, row: string) {
  await page.locator(row).click()
  await expect.poll(() => look(list), { message: 'fully visible when opened' }).toMatchObject({ whole: true })
  expect((await look(list)).fromEnd, 'long queued messages follow the card').toBeGreaterThan(500)

  await scrollTo(list, 1e6)
  expect(await look(list)).toMatchObject({ whole: false })
  await page.locator(row).click()
  await expect.poll(() => look(list), { message: 'back at the card after clicking the row' }).toMatchObject({ whole: true })

  const { top } = await look(list)
  await scrollTo(list, top - 10)
  const kept = await look(list)
  await page.locator(row).click()
  await page.waitForTimeout(300)
  expect((await look(list)).top).toBe(kept.top)
}

describe('opening a conversation that is waiting for approval', () => {
  it('shows the whole card in a work item, and again after clicking its sidebar row', async () => {
    const item = { key: 'a', title: 'Compare venues', description: '', engine: 'claude_code', model: 'opus', start: null, due: null, priority: 'medium', dependsOn: [] }
    await call('workspace.create', { config: { name: 'Venue', folder: join(root, 'Cord/Venue'), goal: '', deliverTo: '', format: '', items: [item] } })
    const [ws] = await call<WorkspaceView[]>('workspace.list')
    const { id } = await call<{ id: string }>('workItem.enter', { workItemId: ws!.items[0]!.id })
    await waitForApproval(id)
    await page.waitForSelector('.item-row .chip')
    await checkRules('.s-messages', '.item-row')
  })

  it('does the same in the main chat', async () => {
    const { id } = await call<{ id: string }>('assistant.open')
    await call('conversation.updateConfig', { conversationId: id, patch: { engine: 'claude_code', model: 'opus', approvalMode: 'manual' } })
    await waitForApproval(id)
    await page.waitForSelector('.row-assistant .chip')
    await checkRules('.main .messages', '.row-assistant')
  })
})

describe('changing the approval mode during a turn', () => {
  it('keeps the open card on the previous mode, stops asking afterwards, and changes every conversation and Settings together', async () => {
    const item = { description: '', engine: 'claude_code', model: 'opus', start: null, due: null, priority: 'medium', dependsOn: [] }
    await call('workspace.create', { config: { name: 'Party', folder: join(root, 'Cord/Party'), goal: '', deliverTo: '', format: '', items: [{ ...item, key: 'a', title: 'Book the venue' }, { ...item, key: 'b', title: 'Plan the program' }] } })
    await page.locator('.item-row', { hasText: 'Book the venue' }).click()
    const session = page.locator('.session')
    const send = async (text: string) => {
      await session.locator('textarea').fill(text)
      await session.locator('textarea').press('Enter')
    }
    const pick = (box: Locator) => box.getByRole('button', { name: /^Approval mode: / })
    await expect.poll(() => session.getByText('OK', { exact: true }).count(), { timeout: 10_000 }).toBeGreaterThan(0)
    await send('[edit three]')
    const card = session.locator('[data-approval]')
    await card.waitFor()
    expect(await card.innerText()).toContain('Your approval mode is “Always ask”, so it asks you first.')

    await pick(session).click()
    const menu = page.locator('.menu-approval')
    expect(await menu.locator('.menu-foot').innerText()).toBe('Applies right away: Claude Code uses this mode in the main chat and every work item. Switching to “Plan only” starts with your next message.')
    await menu.getByRole('menuitemradio', { name: /^Accept edits/ }).click()
    await expect.poll(() => card.innerText()).toContain('This step still follows “Always ask”, your previous mode. The new one applies by your next message at the latest.')
    expect(await card.count()).toBe(1)
    await card.getByRole('button', { name: 'Allow' }).click()
    await session.getByText('All three are done.').waitFor()
    expect(await card.count()).toBe(0)

    const label = (box: Locator) => pick(box).innerText()
    await page.locator('.item-row', { hasText: 'Plan the program' }).click()
    await expect.poll(() => session.getByText('Plan the program').count()).toBeGreaterThan(0)
    await expect.poll(() => label(session)).toBe('Accept edits')
    await page.locator('.row-assistant').click()
    await expect.poll(() => label(page.locator('.main'))).toBe('Accept edits')

    await page.locator('.quota-box').click()
    const cards = page.locator('.set-card')
    const select = cards.filter({ hasText: 'Claude Code' }).getByRole('combobox', { name: 'Approval mode' })
    await expect.poll(() => select.inputValue()).toBe('acceptEdits')
    expect(await cards.first().getByRole('combobox', { name: 'Approval mode' }).count()).toBe(0)
    await select.selectOption('manual')
    await page.getByText('Back to Cord').click()
    await expect.poll(() => label(page.locator('.main'))).toBe('Always ask')
  }, 40_000)
})
