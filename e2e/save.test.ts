import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'
import type { ElectronApplication, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, it } from 'vitest'

type Invoke = (method: string, input: unknown) => Promise<unknown>

let app: ElectronApplication
let page: Page
const root = mkdtempSync(join(tmpdir(), 'cord-e2e-save-'))
const call = (method: string, input?: unknown) =>
  page.evaluate(([m, i]) => (globalThis as { cord?: { invoke: Invoke } }).cord!.invoke(m as string, i), [method, input])

beforeAll(async () => {
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['claude', 'codex']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n')
    chmodSync(join(bin, name), 0o755)
  }
  app = await electron.launch({ args: ['.', `--user-data-dir=${join(root, 'data')}`, '-AppleLanguages', '(en)'], cwd: process.cwd(), env: { ...process.env, HOME: root } as Record<string, string> })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.waitForSelector('.onb')
  await call('onboarding.complete', { defaultFolder: join(root, 'Cord') })
  await page.reload()
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
  await page.getByRole('button', { name: 'Memory', exact: true }).click()
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

it('memory saves once on a double click, shows a check mark for a second, and resets as soon as the text changes', async () => {
  const box = page.locator('#note-memory')
  const save = page.locator('.btn-save')
  const tick = save.locator('.tick')
  const width = (await save.boundingBox())!.width
  await box.fill('Plans events for a living')
  await save.dblclick()
  await tick.waitFor()
  expect(await save.isDisabled()).toBe(true)
  expect((await save.boundingBox())!.width).toBe(width)
  expect(await call('memory.get')).toBe('Plans events for a living')
  await tick.waitFor({ state: 'detached' })
  expect(await save.isEnabled()).toBe(true)

  await box.fill('Plans events for a living\nStart with the answer')
  await save.click()
  await tick.waitFor()
  await box.pressSequentially('.')
  expect(await tick.count()).toBe(0)
  expect(await save.isEnabled()).toBe(true)
  expect(await call('memory.get')).toBe('Plans events for a living\nStart with the answer')
})
