import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CoreApi, CoreDeps } from '../../contracts/core.js'
import { FakeEngine, fakeDeps, refTo, tempDir } from '../../tests/acceptance/helpers.js'
import { openDatabase } from '../db/database.js'
import { createCore } from '../index.js'

let core: CoreApi
let deps: CoreDeps
let out: string
let source: string
const read = (...parts: string[]) => readFileSync(join(...parts), 'utf8')

beforeEach(() => {
  const root = realpathSync(tempDir())
  deps = fakeDeps(root, { now: () => new Date(2026, 11, 15, 9, 30).getTime() })
  out = join(root, 'Export')
  source = join(root, 'Originals')
  mkdirSync(out)
  mkdirSync(source)
  const db = openDatabase(root)
  try {
    db.prepare(`INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
      VALUES ('w', 'Annual report', ?, 'Analyze results', 'Shareholders', 'Report', 1)`).run(source)
    db.exec(`
      INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
        VALUES ('a', 'w', 'Draft', '', 0, 'codex', 'A', 'medium', 2), ('b', 'w', 'Review', '', 1, 'codex', 'B', 'high', 3);
      INSERT INTO dependency VALUES ('b', 'a', 0);
    `)
  } finally {
    db.close()
  }
  core = createCore(deps)
})

afterEach(() => {
  vi.restoreAllMocks()
  core.close()
  rmSync(deps.dataDir, { recursive: true, force: true })
})

function artifacts(name = 'source.txt') {
  const db = openDatabase(deps.dataDir)
  try {
    for (const version of ['Zulu', 'Alpha']) {
      mkdirSync(join(source, version))
      const path = join(source, version, name)
      writeFileSync(path, version)
      db.prepare(`INSERT INTO artifact (id, workItemId, name, path, createdAt, updatedAt)
        VALUES (?, 'a', ?, ?, 5, 5)`).run(version, name, path)
    }
  } finally {
    db.close()
  }
}

it('truncates Chinese names by byte length and preserves distinct copies, numbers and extensions', async () => {
  const long = '𠮷展'.repeat(80) // Chinese on purpose: Mixes four-byte and three-byte Chinese characters at the truncation boundary.
  const name = '稿'.repeat(83) + 'AB.txt' // Chinese on purpose: The three-byte characters and suffix fill exactly 255 bytes.
  artifacts(name)
  const config = core.getWorkspaceConfig('w')
  core.updateWorkspace('w', { ...config, name: long, items: config.items.map(i => ({ ...i, title: long })) })
  core.openWorkItemConversation('a')
  core.openWorkItemConversation('b')
  const db = openDatabase(deps.dataDir)
  try {
    db.prepare(`INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt, hidden, status)
      VALUES ('w2', ?, '/test', 'Another report', '', '', 6, 1, 'delivered')`).run(long)
  } finally {
    db.close()
  }
  const result = await core.exportAll(out)
  expect(result.files).toBe(2)
  const entries = readdirSync(result.path, { recursive: true, withFileTypes: true })
  for (const entry of entries) {
    expect(Buffer.byteLength(entry.name)).toBeLessThanOrEqual(255)
    expect(entry.name).not.toContain('�')
  }
  const dirs = readdirSync(result.path)
  expect(dirs).toHaveLength(2)
  expect(dirs.some(dir => dir.endsWith(' 2'))).toBe(true)
  const chats = entries.filter(entry => basename(entry.parentPath) === 'export.chats')
  expect(chats.map(entry => entry.name).sort()).toEqual([expect.stringMatching(/^01 𠮷展.+\.txt$/u), expect.stringMatching(/^02 𠮷展.+\.txt$/u)]) // Chinese on purpose: Both chat names must retain the complete Chinese prefix.
  const copies = entries.filter(entry => entry.name.startsWith('稿')) // Chinese on purpose: Matches both copies of the three-byte Chinese file name.
  expect(copies).toHaveLength(2)
  expect(copies.some(entry => entry.name.endsWith(' 2.txt'))).toBe(true)
  expect(copies.map(entry => read(entry.parentPath, entry.name)).sort()).toEqual(['Alpha', 'Zulu'])
})

it('exports file names, original speakers and notes and separates latest updates from chronological history', async () => {
  artifacts()
  const engine = deps.engines.codex as FakeEngine
  const chat = core.openWorkItemConversation('a')
  const request = 'Please check @source.txt'
  core.sendMessage(chat.id, request, [refTo(request, join(source, 'Zulu', 'source.txt'))])
  engine.last.text('I checked it')
  engine.last.finish()
  await core.idle()
  core.writeProgress('a', 'Pending verification')
  const time = deps.now()
  deps.now = () => time + 1000
  core.updateWorkItem('a', { engine: 'claude_code', model: 'model-b' })
  deps.now = () => time + 2000
  core.writeProgress('a', 'Verified')
  const { path } = await core.exportAll(out)
  const text = read(path, 'Annual report', 'export.chats', '01 Draft.txt')
  expect(text).toMatch(/09:30:00.*left.you[\s\S]*Please check[\s\S]*export.files\{names=source.txt\}[\s\S]*engine.codex[\s\S]*I checked it[\s\S]*session.workItemEdited/)
  expect(text).not.toContain(source)
  const overview = read(path, 'Annual report', 'export.overview.txt')
  expect(overview).toContain('export.itemDeps{text=Draft}')
  expect(overview).toMatch(/export.progress\{text=Verified\}[\s\S]*export.history[\s\S]*Pending verification[\s\S]*activity.workItemEdited[\s\S]*Verified/)
})

it('allows edits while copying outputs and keeps them out of the current export', async () => {
  artifacts()
  core.setMemory('Original notes')
  core.openWorkItemConversation('b')
  const open = fs.open
  vi.spyOn(fs, 'open').mockImplementation(async (path, ...args) => {
    if (path === join(source, 'Zulu', 'source.txt')) {
      await new Promise(resolve => setImmediate(resolve))
      core.setMemory('New notes')
      core.updateWorkItem('b', { title: 'New title' })
      core.writeProgress('b', 'New update')
    }
    return open(path, ...args)
  })
  const result = await core.exportAll(out)
  expect(core.getMemory().text).toBe('New notes')
  expect(result.files).toBe(2)
  expect(read(result.path, 'export.aboutMe.txt')).toContain('Original notes')
  expect(read(result.path, 'Annual report', 'export.overview.txt')).not.toMatch(/New title|New update/)
  expect(read(result.path, 'Annual report', 'export.chats', '02 Review.txt')).toBe('')
})

it('cleans up the temporary directory without logging an export if the second copy fails', async () => {
  artifacts()
  const write = fs.writeFile
  let copied = ''
  vi.spyOn(fs, 'writeFile').mockImplementation(async (path, ...args) => {
    if (typeof path === 'string' && path.endsWith('source 2.txt')) {
      copied = read(dirname(path), 'source.txt')
      throw new Error('disk full')
    }
    return write(path, ...args)
  })
  await expect(core.exportAll(out)).rejects.toThrow('disk full')
  expect(copied).toBe('Zulu')
  expect(readdirSync(out)).toEqual([])
  expect(core.listUsage()).toEqual([])
  expect(read(source, 'Alpha', 'source.txt')).toBe('Alpha')
})

it('skips a symlinked parent directory even when it points inside the Workspace', async () => {
  artifacts()
  renameSync(join(source, 'Zulu'), join(source, 'Bravo'))
  symlinkSync(join(source, 'Bravo'), join(source, 'Zulu'))
  const result = await core.exportAll(out)
  expect(result).toMatchObject({ files: 1, missing: ['source.txt'] })
  expect(read(result.path, 'Annual report', 'export.outputs', '01 Draft', 'source.txt')).toBe('Alpha')
})

it('keeps same-day concurrent exports separate and leaves an existing empty directory untouched', async () => {
  const name = 'export.folder{date=2026-12-15}'
  mkdirSync(join(out, name))
  const results = await Promise.all([core.exportAll(out), core.exportAll(out)])
  expect(results.map(r => basename(r.path)).sort()).toEqual([name + ' 2', name + ' 3'])
  expect(readdirSync(join(out, name))).toEqual([])
  for (const result of results) expect(read(result.path, 'Annual report', 'export.overview.txt')).toContain('Review')
})

it('preserves a 255-byte file name and trims only enough of the extension to add a duplicate suffix', async () => {
  const ext = '.' + 'x'.repeat(253)
  artifacts('A' + ext)
  const result = await core.exportAll(out)
  const folder = join(result.path, 'Annual report', 'export.outputs', '01 Draft')
  expect(read(folder, 'A' + ext)).toBe('Zulu')
  expect(read(folder, 'A 2.' + 'x'.repeat(251))).toBe('Alpha')
})

it('removes only the new export if logging usage fails after the rename', async () => {
  const existing = 'export.folder{date=2026-12-15}'
  mkdirSync(join(out, existing))
  writeFileSync(join(out, existing, 'Original file'), 'Keep me')
  const db = openDatabase(deps.dataDir)
  try {
    db.exec(`
      CREATE TABLE invalid_export (id TEXT REFERENCES work_item(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER fail_export AFTER INSERT ON usage_record
        BEGIN INSERT INTO invalid_export VALUES ('unknown'); END;
    `)
    await expect(core.exportAll(out)).rejects.toThrow(/FOREIGN KEY/)
    expect(readdirSync(out)).toEqual([existing])
    expect(read(out, existing, 'Original file')).toBe('Keep me')
    expect(core.listUsage()).toEqual([])
  } finally {
    db.close()
  }
})
