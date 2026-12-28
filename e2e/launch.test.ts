import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ElectronApplication, Page } from 'playwright-core'

type Invoke = (method: string, input: unknown) => Promise<unknown>
type PageGlobal = { require?: unknown; process?: unknown; cord?: { invoke: Invoke } }

let app: ElectronApplication
let page: Page

beforeAll(async () => {
  const userData = mkdtempSync(join(tmpdir(), 'cord-e2e-'))
  app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd() })
  page = await app.firstWindow()
  await page.waitForSelector('.onb')
}, 30_000)

afterAll(async () => {
  await app?.close()
})

describe('the app window', () => {
  it('opens on onboarding with all three steps', async () => {
    const tops = await page.locator('.steps li').evaluateAll((all) => all.map((e) => e.getBoundingClientRect().top))
    expect(tops).toHaveLength(3)
    expect(new Set(tops).size, 'the three steps share one row').toBe(1)
    expect(await page.locator('.btn-onb').count()).toBe(1)
    await page.screenshot({ path: join(tmpdir(), 'cord-e2e-launch.png') })
  })

  it('is at least 1240 wide', async () => {
    const min = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getMinimumSize())
    expect(min[0]).toBe(1240)
  })

  it('gives the interface no Node access, only window.cord', async () => {
    const result = await page.evaluate(() => {
      const g = globalThis as PageGlobal
      return { require: typeof g.require, process: typeof g.process, cord: typeof g.cord?.invoke }
    })
    expect(result).toEqual({ require: 'undefined', process: 'undefined', cord: 'function' })
  })

  it('rejects unknown methods', async () => {
    const error = await page.evaluate(() =>
      (globalThis as PageGlobal).cord!.invoke('db.runSql', 'select 1').then(
        () => null,
        (e: Error) => e.message
      )
    )
    expect(error).toMatch(/unknown method/)
  })

  it('rejects calls with invalid input', async () => {
    const error = await page.evaluate(() =>
      (globalThis as PageGlobal).cord!.invoke('message.send', { conversationId: '', text: 'x' }).then(
        () => null,
        (e: Error) => e.message
      )
    )
    expect(error).toBeTruthy()
  })
})
