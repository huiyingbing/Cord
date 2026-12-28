// Includes a URL with Chinese characters.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { openLink } from './open-link.js'

describe('opening links and files from a reply', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cord-link-')))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'src'))
  mkdirSync(join(dir, 'broken.app'))
  for (const f of ['Compare 1.md', 'a#b.md', 'src/a.ts', 'run.sh', 'setup.pkg', 'notes.command']) writeFileSync(join(dir, f), 'x')
  chmodSync(join(dir, 'run.sh'), 0o755)
  symlinkSync(join(dir, 'run.sh'), join(dir, 'looks-like.md'))
  mkdirSync(join(dir, 'helper.service'))
  for (const f of ['report.docx', 'tool']) (writeFileSync(join(dir, f), 'x'), chmodSync(join(dir, f), 0o755))
  writeFileSync(join(dir, 'profile.configprofile'), 'x')
  writeFileSync(join(dir, 'minutes.md'), Buffer.concat([Buffer.from('book\0\0\0\0mark'), Buffer.alloc(60)]))

  const click = async (url: string, folder: string | null = dir, fails = '') => {
    const done: string[] = []
    const say = (kind: string) => (what: string) => void done.push(`${kind} ${what.replace(dir + '/', '')}`)
    await openLink(url, folder, { external: async (u) => say('browser')(u), file: async (p) => (say('open')(p), fails), reveal: say('finder') }).catch((e: Error) => done.push(e.message))
    return done
  }

  it('opens URLs in the browser and files in their default app, resolving relative paths and ignoring line numbers', async () => {
    expect(await click('https://a.com/x')).toEqual(['browser https://a.com/x'])
    expect(await click('https://a.com/场地/报价?q=1')).toEqual(['browser https://a.com/%E5%9C%BA%E5%9C%B0/%E6%8A%A5%E4%BB%B7?q=1'])
    expect(await click('www.a.com')).toEqual(['browser https://www.a.com'])
    expect(await click('Compare%201.md')).toEqual(['open Compare 1.md'])
    expect(await click(join(dir, 'Compare 1.md'))).toEqual(['open Compare 1.md'])
    expect(await click(`file://${dir}/src/a.ts`)).toEqual(['open src/a.ts'])
    expect(await click('./src/a.ts:42')).toEqual(['open src/a.ts'])
    expect(await click('src/a.ts#L3-L9')).toEqual(['open src/a.ts'])
    expect(await click('a#b.md')).toEqual(['open a#b.md'])
    expect(await click('src')).toEqual(['open src'])
  })
  it('only reveals anything that would run when opened, even behind a renamed symlink', async () => {
    for (const f of ['run.sh', 'setup.pkg', 'notes.command', 'broken.app']) expect(await click(f)).toEqual([`finder ${f}`])
    for (const f of ['helper.service', 'profile.configprofile', 'tool', 'minutes.md']) expect(await click(f)).toEqual([`finder ${f}`])
    expect(await click('looks-like.md')).toEqual(['finder run.sh'])
  })
  it('opens documents normally even when a USB drive or archive marked them executable', async () => {
    expect(await click('report.docx')).toEqual(['open report.docx'])
  })
  it('fails for a missing file, no app to open it, no working folder, or something that is neither a URL nor a file', async () => {
    expect(await click('missing.md')).toEqual(['FILE_OPEN_FAILED'])
    expect(await click('src/a.ts', dir, 'no app')).toEqual(['open src/a.ts', 'FILE_OPEN_FAILED'])
    expect(await click('src/a.ts', null)).toEqual(['FILE_OPEN_FAILED'])
    expect(await click('javascript:alert(1)')).toEqual(['not a link'])
  })
})
