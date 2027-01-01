import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ConversationView } from '../contracts/conversation.js'
import type { WorkspaceView } from '../contracts/workspace.js'

type Invoke = (method: string, input: unknown) => Promise<unknown>

let app: ElectronApplication
let page: Page
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cord-e2e-search-')))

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
  page.setDefaultTimeout(10_000)
  await page.waitForSelector('.onb')
  await call('onboarding.complete', { defaultFolder: join(root, 'Cord') })
  await page.reload()
  await page.waitForSelector('.shell')
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

const view = (conversationId: string) => call<ConversationView>('conversation.view', { conversationId })
const send = (conversationId: string, text: string) => call('message.send', { conversationId, text })
const idle = (id: string) => expect.poll(async () => (await view(id)).runs.at(-1)?.status ?? 'completed', { timeout: 10_000 }).toBe('completed')
const waiting = (id: string) => expect.poll(async () => (await view(id)).pendingApprovals.length, { timeout: 10_000 }).toBe(1)

async function smallTalk(id: string, about: string) {
  await send(id, '[ask]')
  await waiting(id)
  for (let i = 1; i <= 60; i++) await send(id, `${about} ${i}`)
  const { runId, request } = (await view(id)).pendingApprovals[0]!
  await call('approval.respond', { runId, requestId: request.requestId, decision: 'approve' })
  await expect.poll(async () => (await view(id)).messages.some((m) => m.author === 'user' && m.delivery === 'queued'), { timeout: 10_000 }).toBe(false)
  await idle(id)
}

async function talk(id: string) {
  await idle(id)
  await smallTalk(id, 'Earlier thing')
  await send(id, 'The Deposit is 500. Ask again about the deposit in May.')
  await idle(id)
  await send(id, '[report]')
  await idle(id)
  await smallTalk(id, 'Later thing')
}

const look = (list: string) =>
  page.locator(list).evaluate((el) => {
    const box = el.getBoundingClientRect()
    const { highlights } = (globalThis as unknown as { CSS: { highlights: Map<string, Iterable<{ startContainer: Parameters<typeof el.contains>[0]; getBoundingClientRect(): { top: number; height: number } }>> } }).CSS
    const marks = [...(highlights.get('found') ?? [])].filter((r) => el.contains(r.startContainer))
    const first = marks[0]?.getBoundingClientRect()
    return {
      words: marks.map(String),
      at: first ? (first.top + first.height / 2 - box.top) / box.height : null,
      top: el.scrollTop,
      fromEnd: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
      card: (el.querySelector('[data-approval]')?.getBoundingClientRect().top ?? Infinity) < box.bottom
    }
  })

const atEnd = (list: string) => expect.poll(async () => (await look(list)).fromEnd).toBeLessThanOrEqual(1)

async function search(word: string, where: string, text: string) {
  await page.keyboard.press('Meta+k')
  await page.locator('#search-input').fill(word)
  await page.locator('.search-list button').filter({ hasText: where }).filter({ hasText: text }).first().click()
}

async function checkRules(id: string, list: string, where: string, reopen: () => Promise<void>) {
  const middle = async (words: string[]) => {
    await expect.poll(async () => (await look(list)).words, { message: 'marks the searched words' }).toEqual(words)
    await page.waitForTimeout(400)
    const now = await look(list)
    expect(now.at).toBeGreaterThan(0.4)
    expect(now.at).toBeLessThan(0.6)
    return now
  }
  await search('deposit', where, 'The Deposit is 500')
  const first = await middle(['Deposit', 'deposit'])
  expect(first.fromEnd).toBeGreaterThan(2000)

  await send(id, 'One more thing')
  await idle(id)
  await expect.poll(async () => (await look(list)).fromEnd).toBeGreaterThan(first.fromEnd)
  expect((await look(list)).top).toBe(first.top)

  await search('refund', where, 'refund is paid')
  await middle(['refund'])

  await reopen()
  await atEnd(list)
  expect((await look(list)).words).toEqual([])

  await send(id, '[ask]')
  await waiting(id)
  await search('deposit', where, 'The Deposit is 500')
  expect((await middle(['Deposit', 'deposit'])).card).toBe(false)
}

describe('opening a message from search', () => {
  it('stops at the searched word in a work item until a message is sent', async () => {
    const item = { key: 'a', title: 'Compare venues', description: '', engine: 'claude_code', model: 'opus', start: null, due: null, priority: 'medium', dependsOn: [] }
    await call('workspace.create', { config: { name: 'Party', folder: join(root, 'Cord/Party'), goal: '', deliverTo: '', format: '', items: [item] } })
    const [ws] = await call<WorkspaceView[]>('workspace.list')
    const { id } = await call<{ id: string }>('workItem.enter', { workItemId: ws!.items[0]!.id })
    await talk(id)
    await checkRules(id, '.s-messages', 'Compare venues', async () => {
      await page.getByRole('tab', { name: 'Outputs' }).click()
      await page.getByRole('tab', { name: 'Chat' }).click()
    })
    await page.locator('.item-row').click()
    await expect.poll(async () => (await look('.s-messages')).card).toBe(true)

    await search('deposit', 'Compare venues', 'The Deposit is 500')
    await expect.poll(async () => (await look('.s-messages')).words.length).toBe(2)
    await page.locator('.session textarea').fill('Thanks')
    await page.locator('.session textarea').press('Enter')
    await expect.poll(async () => (await look('.s-messages')).words).toEqual([])
    await atEnd('.s-messages')
  }, 60_000)

  it('does the same in the main chat', async () => {
    const { id } = await call<{ id: string }>('assistant.open')
    await call('conversation.updateConfig', { conversationId: id, patch: { engine: 'claude_code', model: 'opus', approvalMode: 'manual' } })
    await page.locator('.row-assistant').click()
    await talk(id)
    await checkRules(id, '.main .messages', 'Main chat', async () => {
      await page.keyboard.press('Meta+k')
      await page.locator('.row-assistant').click()
    })
    await page.locator('.row-assistant').click()
    await expect.poll(async () => (await look('.main .messages')).card).toBe(true)
  }, 60_000)
})
