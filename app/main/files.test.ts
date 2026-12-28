import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { listFiles } from './files.js'

const folder = () => mkdtempSync(join(tmpdir(), 'cord-files-'))
const names = async (root: string, limit = 100, outputs: string[] = []) => (await listFiles(root, limit, outputs.map((f) => join(root, f)))).map((p) => relative(root, p))

it('lists regular files, including subfolders, but skips hidden files, node_modules and symlinks', async () => {
  const root = folder()
  for (const d of ['docs', '.git', 'node_modules']) mkdirSync(join(root, d))
  for (const f of ['b.txt', 'a.txt', 'docs/quote.txt', '.DS_Store', '.git/config', 'node_modules/x.js']) writeFileSync(join(root, f), '')
  symlinkSync(join(root, 'a.txt'), join(root, 'link.txt'))
  expect(await names(root)).toEqual(['a.txt', 'b.txt', 'docs/quote.txt'])
  expect(await names(root, 2)).toHaveLength(2)
})

it('with 600 photos in one subfolder, still lists outer files and registered outputs, up to 500 in total', async () => {
  const root = folder()
  mkdirSync(join(root, 'a-photos/originals'), { recursive: true })
  mkdirSync(join(root, 'z-drafts/final'), { recursive: true })
  for (let i = 0; i < 600; i++) writeFileSync(join(root, 'a-photos/originals', `${1000 + i}.jpg`), '')
  for (const f of ['z-notes.txt', 'z-drafts/first.md', 'z-drafts/final/report.pdf', 'z-drafts/final/quote.xlsx']) writeFileSync(join(root, f), '')
  const list = await names(root, 500, ['z-drafts/final/report.pdf', 'z-drafts/final/quote.xlsx'])
  expect(list).toHaveLength(500)
  expect(list.slice(0, 3)).toEqual(['z-drafts/final/report.pdf', 'z-drafts/final/quote.xlsx', 'a-photos/originals/1000.jpg'])
  expect(list.slice(-2).sort()).toEqual(['z-drafts/first.md', 'z-notes.txt'].sort())
  expect(await names(root, 1, ['z-drafts/final/report.pdf', 'z-drafts/final/quote.xlsx'])).toEqual(['z-drafts/final/report.pdf'])
})

it('sorts by location, in the order you would see when opening each folder', async () => {
  const root = folder()
  for (const d of ['b', 'b/a']) mkdirSync(join(root, d))
  for (const f of ['a.txt', 'b/a/1.txt', 'b/2.txt', 'c.txt']) writeFileSync(join(root, f), '')
  expect(await names(root)).toEqual(['a.txt', 'b/2.txt', 'b/a/1.txt', 'c.txt'])
})

it('leaves out outputs that are missing, outside the folder, hidden or behind a symlink', async () => {
  const root = folder()
  const outside = folder()
  for (const d of ['.secret', 'node_modules', 'real']) mkdirSync(join(root, d))
  for (const f of ['a.txt', '.secret/x.md', 'node_modules/x.md', 'real/x.md']) writeFileSync(join(root, f), '')
  writeFileSync(join(outside, 'x.md'), '')
  symlinkSync(outside, join(root, 'link'))
  symlinkSync(join(root, 'a.txt'), join(root, 'link.txt'))
  expect(await names(root, 100, ['missing.md', relative(root, join(outside, 'x.md')), '.secret/x.md', 'node_modules/x.md', 'link/x.md', 'link.txt', 'real', 'real/x.md'])).toEqual(['real/x.md', 'a.txt'])
})

it('returns an empty list for an empty folder or one with only hidden files', async () => {
  const root = folder()
  expect(await names(root)).toEqual([])
  writeFileSync(join(root, '.DS_Store'), '')
  expect(await names(root)).toEqual([])
})

it('throws when the folder is missing or unreadable, but only skips an unreadable subfolder', async () => {
  const root = folder()
  await expect(names(join(root, 'not-here'))).rejects.toThrow(/ENOENT/)
  writeFileSync(join(root, 'a.txt'), '')
  mkdirSync(join(root, 'locked'))
  chmodSync(join(root, 'locked'), 0)
  expect(await names(root, 100, ['locked/x.md'])).toEqual(['a.txt'])
  await expect(names(join(root, 'locked'), 100, ['x.md'])).rejects.toThrow(/EACCES|EPERM/)
  chmodSync(join(root, 'locked'), 0o700)
  rmSync(root, { recursive: true })
})
