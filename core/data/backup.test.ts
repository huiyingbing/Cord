import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BACKUP_INVALID, BACKUP_TOO_NEW, BACKUPS_DIRNAME } from '../../contracts/backup.js'
import { CORE_DB_FILENAME, type CoreDeps } from '../../contracts/core.js'
import { FakeEngine, fakeDeps, tempDir } from '../../tests/acceptance/helpers.js'
import { initializeDatabase, migrations, readSchemaVersion } from '../db/database.js'
import { createCore, inspectBackup, listBackups, restoreBackup } from '../index.js'

let dataDir: string
let live: string
let deps: CoreDeps
beforeEach(() => {
  dataDir = realpathSync(tempDir())
  live = join(dataDir, CORE_DB_FILENAME)
  deps = fakeDeps(dataDir, { now: () => 100, appVersion: '1.0' })
})
afterEach(() => rmSync(dataDir, { recursive: true, force: true }))

function restore(path: string) {
  return restoreBackup({ dataDir, path, now: 200, appVersion: '1.0' })
}

function oldDatabase() {
  const old = new Database(live)
  try {
    initializeDatabase(old, migrations.slice(0, 3))
    old.exec(`
      UPDATE user_memory SET text = 'Old notes';
      INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
        VALUES ('w', 'Old project', '/test', 'Analyze results', '', '', 1);
      INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
        VALUES ('i', 'w', 'Draft', '', 0, 'codex', 'A', 'medium', 2);
    `)
  } finally {
    old.close()
  }
}

async function manual() {
  const core = createCore(deps)
  try {
    core.setMemory('Memory at backup')
    core.setCustomInstructions('Instructions at backup')
    const backup = await core.createBackup()
    core.setMemory('Current memory')
    return backup.path
  } finally {
    core.close()
  }
}

function snapshot(dir: string) {
  return Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name)).toString('base64')]))
}

it('captures only the changes committed when each of two simultaneous online backups starts', async () => {
  const core = createCore(deps)
  try {
    core.setMemory('First snapshot')
    const first = core.createBackup()
    core.setMemory('Second snapshot')
    const second = core.createBackup()
    core.setMemory('Latest version')
    const copies = await Promise.all([first, second])
    expect(core.getMemory().text).toBe('Latest version')
    expect(listBackups(dataDir)).toHaveLength(2)
    for (const [i, copy] of copies.entries()) {
      expect(await inspectBackup(copy.path)).toEqual(copy)
      const db = new Database(join(copy.path, CORE_DB_FILENAME), { readonly: true })
      try {
        expect(db.prepare('SELECT text FROM user_memory').pluck().get()).toBe(['First snapshot', 'Second snapshot'][i])
      } finally {
        db.close()
      }
    }
  } finally {
    core.close()
  }
})

it('leaves no partial backup and keeps the previous one usable if writing the manifest fails', async () => {
  const path = await manual()
  const core = createCore({ ...deps, appVersion: '' })
  try {
    await expect(core.createBackup()).rejects.toThrow()
    expect(readdirSync(join(dataDir, BACKUPS_DIRNAME))).toHaveLength(1)
    expect((await inspectBackup(path)).path).toBe(path)
  } finally {
    core.close()
  }
})

it('backs up once before a multi-version upgrade and cancels the upgrade if that backup fails', () => {
  oldDatabase()
  const root = join(dataDir, BACKUPS_DIRNAME)
  writeFileSync(root, 'Placeholder')
  expect(() => createCore(deps).close()).toThrow()
  const old = new Database(live, { readonly: true })
  try {
    expect(readSchemaVersion(old)).toBe(3)
  } finally {
    old.close()
  }
  rmSync(root)
  const core = createCore(deps)
  try {
    expect(core.schemaVersion()).toBe(migrations.length)
    expect(core.getMemory().text).toBe('Old notes')
  } finally {
    core.close()
  }
  createCore(deps).close()
  expect(listBackups(dataDir)).toMatchObject([
    { kind: 'upgrade', files: 0, missing: [], schemaVersion: 3, createdAt: 100, appVersion: '1.0' }
  ])
})

it('upgrades a copy of the v3 backup during restore so reopening needs no further upgrade or backup', async () => {
  oldDatabase()
  const core = createCore(deps)
  core.deleteWorkspace('w')
  core.setMemory('Present state')
  core.close()
  const backup = listBackups(dataDir)[0]!
  const before = snapshot(backup.path)
  expect(await inspectBackup(backup.path)).toEqual(backup)
  await restore(backup.path)
  expect(snapshot(backup.path)).toEqual(before)
  const db = new Database(live, { readonly: true })
  try {
    expect(readSchemaVersion(db)).toBe(migrations.length)
  } finally {
    db.close()
  }
  const restored = createCore(deps)
  try {
    expect(restored.getMemory().text).toBe('Old notes')
    expect(restored.getWorkspace('w').items).toMatchObject([{ title: 'Draft', start: null }])
    expect(listBackups(dataDir).map(b => b.kind)).toEqual(['before_restore', 'upgrade'])
  } finally {
    restored.close()
  }
})

it('validates and restores a manual backup with no outputs from a database predating the output table', async () => {
  oldDatabase()
  createCore(deps).close()
  const { path } = listBackups(dataDir)[0]!
  const file = join(path, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...manifest, kind: 'manual' }))
  expect(await inspectBackup(path)).toMatchObject({ kind: 'manual', schemaVersion: 3, files: 0 })
  expect(await restore(path)).toMatchObject({ filesRestored: 0, filesKept: 0, filesFailed: [] })
})

it.each(['../cord.db', '/cord.db'])('rejects the out-of-bounds manifest path %s even if it points to an identical copy', async input => {
  const path = await manual()
  const file = join(path, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const outside = join(dataDir, BACKUPS_DIRNAME, CORE_DB_FILENAME)
  copyFileSync(join(path, CORE_DB_FILENAME), outside)
  manifest.database.path = input.startsWith('/') ? outside : input
  writeFileSync(file, JSON.stringify(manifest))
  const before = readFileSync(live)
  await expect(inspectBackup(path)).rejects.toThrow(BACKUP_INVALID)
  await expect(restore(path)).rejects.toThrow(BACKUP_INVALID)
  expect(readFileSync(live).equals(before)).toBe(true)
})

it.each(['schemaVersion', 'formatVersion'])('rejects inspection and restore of a newer %s without copying or changing the current database', async key => {
  const path = await manual()
  const file = join(path, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest[key] = 999
  writeFileSync(file, JSON.stringify(manifest))
  const before = readFileSync(live)
  await expect(inspectBackup(path)).rejects.toThrow(BACKUP_TOO_NEW)
  await expect(restore(path)).rejects.toThrow(BACKUP_TOO_NEW)
  expect(readFileSync(live).equals(before)).toBe(true)
  expect(readdirSync(join(dataDir, BACKUPS_DIRNAME))).toHaveLength(1)
})

it.each([
  ['a broken foreign key', "PRAGMA foreign_keys = OFF; INSERT INTO engine_session (conversationId,engine,sessionId) VALUES ('missing','codex','s')"],
  ['a version mismatch', 'PRAGMA user_version = 3'],
  ['a missing application table', 'DROP TABLE user_memory']
])('rejects %s even when the database hash and size match', async (_, sql) => {
  const path = await manual()
  const dbFile = join(path, CORE_DB_FILENAME)
  const db = new Database(dbFile)
  db.exec(sql)
  db.close()
  const file = join(path, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const bytes = readFileSync(dbFile)
  manifest.database.sha256 = createHash('sha256').update(bytes).digest('hex')
  manifest.database.size = bytes.length
  writeFileSync(file, JSON.stringify(manifest))
  const before = readFileSync(live)
  await expect(inspectBackup(path)).rejects.toThrow(BACKUP_INVALID)
  await expect(restore(path)).rejects.toThrow(BACKUP_INVALID)
  expect(readFileSync(live).equals(before)).toBe(true)
})

it('rejects a symlinked manifest and unlisted symlinks in a backup directory', async () => {
  const path = await manual()
  const file = join(path, 'manifest.json')
  const other = join(dataDir, 'other')
  copyFileSync(file, other)
  symlinkSync(other, join(path, 'extra'))
  await expect(inspectBackup(path)).rejects.toThrow(BACKUP_INVALID)
  rmSync(join(path, 'extra'))
  rmSync(file)
  symlinkSync(other, file)
  expect(listBackups(dataDir)).toEqual([])
  await expect(restore(path)).rejects.toThrow(BACKUP_INVALID)
})

it('rejects a symlink to a backup directory even if the path ends in a slash', async () => {
  const link = join(dataDir, 'link')
  symlinkSync(await manual(), link)
  await expect(inspectBackup(link + '/')).rejects.toThrow(BACKUP_INVALID)
  await expect(restore(link + '/')).rejects.toThrow(BACKUP_INVALID)
})

it('rejects unlisted SQLite journals even when the main database hash matches the manifest', async () => {
  const path = await manual()
  const before = readFileSync(live)
  const db = new Database(join(path, CORE_DB_FILENAME))
  try {
    db.exec("UPDATE user_memory SET text = 'Unlisted transaction'")
    await expect(inspectBackup(path)).rejects.toThrow(BACKUP_INVALID)
    await expect(restore(path)).rejects.toThrow(BACKUP_INVALID)
    expect(readFileSync(live).equals(before)).toBe(true)
  } finally {
    db.close()
  }
})

it('keeps the current database if the staged copy changes after writing but still passes SQLite checks', async () => {
  const path = await manual()
  const before = readFileSync(live)
  const write = fs.writeFile
  const spy = vi.spyOn(fs, 'writeFile').mockImplementation(async (target, ...args) => {
    await write(target, ...args)
    if (typeof target === 'string' && target.endsWith('/' + CORE_DB_FILENAME)) {
      const db = new Database(target)
      try {
        db.exec("UPDATE user_memory SET text = 'Modified staging copy'")
      } finally {
        db.close()
      }
    }
  })
  try {
    await expect(restore(path)).rejects.toThrow(BACKUP_INVALID)
    expect(readFileSync(live).equals(before)).toBe(true)
    expect(listBackups(dataDir)).toHaveLength(1)
  } finally {
    spy.mockRestore()
  }
})

it('reports a full disk as a write error without marking the backup as corrupt', async () => {
  const path = await manual()
  const before = readFileSync(live)
  const spy = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }))
  try {
    await expect(restore(path)).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(readFileSync(live).equals(before)).toBe(true)
    expect(readdirSync(dataDir).sort()).toEqual([BACKUPS_DIRNAME, CORE_DB_FILENAME].sort())
    expect(await inspectBackup(path)).toMatchObject({ path })
  } finally {
    spy.mockRestore()
  }
})

it('rejects unexpected files before switching databases and reopens the original after restart', async () => {
  const path = await manual()
  const write = fs.writeFile
  const spy = vi.spyOn(fs, 'writeFile').mockImplementation(async (target, ...args) => {
    await write(target, ...args)
    if (typeof target === 'string') writeFileSync(join(dirname(target), 'extra'), 'Unexpected file')
  })
  try {
    await expect(restore(path)).rejects.toThrow()
  } finally {
    spy.mockRestore()
  }
  const core = createCore(deps)
  try {
    expect(core.getMemory().text).toBe('Current memory')
  } finally {
    core.close()
  }
})

function leaveWal() {
  const db = new Database(join(dataDir, 'source.db'))
  try {
    initializeDatabase(db)
    db.pragma('wal_checkpoint(TRUNCATE)')
    db.exec("UPDATE user_memory SET text = 'Notes in the WAL'; UPDATE app_settings SET customInstructions = 'Instructions in the WAL'")
    for (const suffix of ['', '-wal', '-shm']) copyFileSync(db.name + suffix, live + suffix)
  } finally {
    db.close()
  }
}

it('preserves the database, uncheckpointed WAL and adjacent files when the pre-restore copy fails', async () => {
  const moved = join(dataDir, 'moved')
  renameSync(await manual(), moved)
  const root = join(dataDir, BACKUPS_DIRNAME)
  rmSync(root, { recursive: true })
  writeFileSync(root, 'Placeholder')
  leaveWal()
  const contents = () => ['', '-wal', '-shm'].map(suffix => readFileSync(live + suffix).toString('base64'))
  const before = contents()
  await expect(restore(moved)).rejects.toThrow()
  expect(contents()).toEqual(before)
  expect(readFileSync(root, 'utf8')).toBe('Placeholder')
})

it('preserves a damaged database and its journals without listing them as valid backups', async () => {
  const path = await manual()
  const files = ['', '-wal', '-shm', '-journal'].map(suffix => CORE_DB_FILENAME + suffix)
  for (const file of files) writeFileSync(join(dataDir, file), 'Corrupt file: ' + file)
  const { savedCopy } = await restore(path)
  expect(readdirSync(savedCopy!).sort()).toEqual(files.sort())
  for (const file of files) expect(readFileSync(join(savedCopy!, file), 'utf8')).toBe('Corrupt file: ' + file)
  expect(listBackups(dataDir).map(b => b.path)).toEqual([path])
})

it('includes uncheckpointed WAL transactions in the copy saved before restore', async () => {
  const path = await manual()
  leaveWal()
  const { savedCopy } = await restore(path)
  expect(await inspectBackup(savedCopy!)).toMatchObject({ kind: 'before_restore' })
  await restore(savedCopy!)
  const core = createCore(deps)
  try {
    expect(core.getMemory().text).toBe('Notes in the WAL')
    expect(core.getCustomInstructions()).toBe('Instructions in the WAL')
  } finally {
    core.close()
  }
})

it('clears reads for every restored session without changing the source or the saved live copy', async () => {
  const core = createCore(deps)
  const main = core.openAssistantConversation({ engine: 'codex', model: 'A', effort: null, approvalMode: 'ask' })
  const db = new Database(live)
  let path: string
  try {
    const insert = db.prepare(`
      INSERT INTO engine_session (conversationId, engine, sessionId, rulesHash, reads) VALUES (?, ?, ?, ?, ?)
    `)
    insert.run(main.id, 'codex', 'first', 'rules-a', '[["w:budget",1]]')
    insert.run(main.id, 'claude_code', 'second', 'rules-b', '[["p:travel",2]]')
    path = (await core.createBackup()).path
    db.prepare('UPDATE engine_session SET reads = ? WHERE engine = ?').run('[["w:budget",3]]', 'codex')
  } finally {
    db.close()
    core.close()
  }
  function sessions(file: string) {
    const copy = new Database(file, { readonly: true })
    try {
      return copy.prepare('SELECT sessionId, rulesHash, reads FROM engine_session ORDER BY sessionId').all()
    } finally {
      copy.close()
    }
  }
  const source = snapshot(path)
  const { savedCopy } = await restore(path)
  expect(snapshot(path)).toEqual(source)
  expect(await inspectBackup(savedCopy!)).toMatchObject({ kind: 'before_restore' })
  expect(sessions(join(savedCopy!, CORE_DB_FILENAME))).toEqual([
    { sessionId: 'first', rulesHash: 'rules-a', reads: '[["w:budget",3]]' },
    { sessionId: 'second', rulesHash: 'rules-b', reads: '[["p:travel",2]]' }
  ])
  expect(sessions(live)).toEqual([
    { sessionId: 'first', rulesHash: 'rules-a', reads: '[]' },
    { sessionId: 'second', rulesHash: 'rules-b', reads: '[]' }
  ])
})

it.each(['before', 'during', 'after'])('reopens a consistent database when the process crashes %s the database switch', async point => {
  const path = await manual()
  leaveWal()
  const child = fileURLToPath(new URL('./fixtures/crash-restore.ts', import.meta.url))
  const killed = spawnSync(process.execPath, ['--experimental-transform-types', child, dataDir, path, point], {
    encoding: 'utf8', timeout: 4000
  })
  expect(killed.signal, killed.stderr).toBe('SIGKILL')
  const core = createCore(deps)
  try {
    expect([core.getMemory().text, core.getCustomInstructions()]).toEqual(point === 'before'
      ? ['Notes in the WAL', 'Instructions in the WAL'] : ['Memory at backup', 'Instructions at backup'])
    core.setMemory('Written after restart')
  } finally {
    core.close()
  }
  const reopened = createCore(deps)
  try {
    expect(reopened.getMemory().text).toBe('Written after restart')
  } finally {
    reopened.close()
  }
})

it('skips external parent symlinks without creating folders there and restores other missing outputs', async () => {
  const folder = join(dataDir, 'workspace')
  const other = join(dataDir, 'elsewhere')
  mkdirSync(other)
  const db = new Database(live)
  try {
    initializeDatabase(db)
    db.prepare(`INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
      VALUES ('w', 'Project', ?, 'Prepare a report', '', '', 1)`).run(folder)
    db.exec(`INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt)
      VALUES ('i', 'w', 'Write the report', '', 0, 'codex', 'A', 'medium', 2)`)
    for (const name of ['A', 'B']) {
      const parent = join(folder, name, 'subfolder')
      mkdirSync(parent, { recursive: true })
      const path = join(parent, name)
      writeFileSync(path, name)
      db.prepare(`INSERT INTO artifact (id, workItemId, name, path, createdAt, updatedAt)
        VALUES (?, 'i', ?, ?, 1, 1)`).run(name, name, path)
    }
  } finally {
    db.close()
  }
  const path = await manual()
  rmSync(folder, { recursive: true })
  mkdirSync(folder)
  symlinkSync(other, join(folder, 'A'))
  expect(await restore(path)).toMatchObject({ filesRestored: 1, filesFailed: ['A'] })
  expect(readdirSync(other)).toEqual([])
  expect(readFileSync(join(folder, 'B', 'subfolder', 'B'), 'utf8')).toBe('B')
})

it('keeps pins, visibility and order on v17 upgrade and restore and puts new Workspaces first in their group', async () => {
  const old = new Database(live)
  try {
    initializeDatabase(old, migrations.slice(0, 17))
    old.exec(`
      INSERT INTO workspace (id,name,folder,goal,deliverTo,format,createdAt,pinned,hidden) VALUES
        ('a','A','/a','','','',1,1,0), ('b','B','/b','','','',1,0,1),
        ('c','C','/c','','','',1,1,0), ('d','D','/d','','','',1,0,0);
    `)
  } finally {
    old.close()
  }

  for (const fromBackup of [false, true]) {
    if (fromBackup) await restore(listBackups(dataDir)[0]!.path)
    const core = createCore(deps)
    try {
      const names = () => core.listWorkspaces().map(v => v.workspace.name)
      expect(names()).toEqual(['C', 'A', 'D', 'B'])
      expect(core.getWorkspace('b').workspace.hidden).toBe(true)
      core.createWorkspace({
        name: 'E', folder: join(dataDir, 'E'), goal: '', deliverTo: '', format: '',
        items: [{ key: 'i', title: 'Prepare', description: '', engine: 'codex', model: 'A',
          start: null, due: null, priority: 'medium', dependsOn: [] }]
      })
      expect(names()).toEqual(['C', 'A', 'E', 'D', 'B'])
      core.moveWorkspace('a', 'c', 'before')
      core.setWorkspacePinned('a', false)
      core.setWorkspacePinned('c', false)
      core.setWorkspaceHidden('b', false)
      expect(names()).toEqual(['E', 'D', 'A', 'C', 'B'])
    } finally {
      core.close()
    }
  }
})

it('preserves v18 messages, models and approval choices and fills missing modes on upgrade and restore', async () => {
  const files = ['A', 'B'].map(folder => join(dataDir, folder, 'data.csv'))
  const old = new Database(live)
  try {
    initializeDatabase(old, migrations.slice(0, 18))
    old.exec(`
      UPDATE app_settings SET workDefaults = '{"codex":{"model":"old-model","effort":"low"}}';
      INSERT INTO workspace (id,name,folder,goal,deliverTo,format,createdAt) VALUES ('w','Project','/test','','','',1);
      INSERT INTO work_item (id,workspaceId,title,description,position,engine,model,priority,createdAt) VALUES
        ('a','w','Opened','',0,'codex','A','medium',2),
        ('b','w','Unopened','',1,'claude_code','B','medium',2),
        ('c','w','Awaiting approval mode','',2,'claude_code','B','medium',2);
      INSERT INTO conversation (id,kind,config,createdAt,workItemId)
        VALUES ('session','work_item','{"approvalMode":"chosen"}',3,'a'),
               ('placeholder','work_item','{"approvalMode":"default"}',3,'c');
    `)
    old.prepare(`INSERT INTO message (id,conversationId,author,text,createdAt,delivery,files)
      VALUES ('msg','session','user','Check both spreadsheets',4,'queued',?)`).run(JSON.stringify(files))
  } finally {
    old.close()
  }

  const contexts = deps.engineContext()
  let nativeMode = 'native-at-upgrade'
  deps.engineContext = () => contexts.map(c => ({
    ...c,
    approvalModes: c.engine === 'claude_code'
      ? ['native-at-upgrade', 'native-after-upgrade', 'new-choice'].map(id => ({ id, label: id }))
      : [],
    defaultApprovalMode: c.engine === 'claude_code' ? nativeMode : 'codex-native'
  }))
  for (const fromBackup of [false, true]) {
    if (fromBackup) await restore(listBackups(dataDir)[0]!.path)
    nativeMode = 'native-at-upgrade'
    let core = createCore(deps)
    try {
      expect(core.getSettings().workDefaults.codex).toEqual({ model: 'old-model', effort: 'low', approvalMode: null })
      expect(core.getConversationView('placeholder').conversation.config.approvalMode).toBe('native-at-upgrade')
      const db = new Database(live, { readonly: true })
      try {
        expect(db.prepare("SELECT count(*) FROM conversation WHERE workItemId = 'b'").pluck().get()).toBe(0)
      } finally {
        db.close()
      }
      core.close()
      nativeMode = 'native-after-upgrade'
      core = createCore(deps)
      expect(core.openWorkItemConversation('b').config.approvalMode).toBe('native-at-upgrade')
      expect(core.getConversationView('placeholder').conversation.config.approvalMode).toBe('native-at-upgrade')
      core.setWorkDefault('claude_code', { model: 'B', effort: 'high', approvalMode: 'new-choice' })
      expect(core.openWorkItemConversation('b').config.approvalMode).toBe('new-choice')
      expect(core.getConversationView('placeholder').conversation.config.approvalMode).toBe('new-choice')
      core.sendMessage('placeholder', 'Keep organizing')
      const run = (deps.engines.claude_code as FakeEngine).last
      expect(run.input.approvalMode).toBe('new-choice')
      run.finish()
      await core.idle()
      const view = core.getConversationView('session')
      expect(view.conversation.config.approvalMode).toBe('chosen')
      expect(view.messages).toMatchObject([{ text: 'Check both spreadsheets', refs: [], files }])
      core.sendMessage('session', 'Continue')
      expect((deps.engines.codex as FakeEngine).last.input.prompt).toBe(
        `Check both spreadsheets\n\nReferenced files:\n${files.join('\n')}\n\nContinue`
      )
      expect(core.schemaVersion()).toBe(22)
    } finally {
      core.close()
    }
  }
})

it('opens v19 conversations after upgrade and restore with no file changes or steps on old runs', async () => {
  const old = new Database(live)
  try {
    initializeDatabase(old, migrations.slice(0, 19))
    old.exec(`
      INSERT INTO conversation (id, kind, config, createdAt) VALUES
        ('main', 'assistant', '{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}', 1);
      INSERT INTO run (id, conversationId, engine, model, approvalMode, attempt, status, startedAt, endedAt)
        VALUES ('r', 'main', 'codex', 'A', 'ask', 1, 'stopped', 2, 3);
      INSERT INTO message (id, conversationId, author, text, createdAt, runId)
        VALUES ('m', 'main', 'agent', 'Old reply', 2, 'r');
    `)
  } finally {
    old.close()
  }
  function check() {
    const core = createCore(deps)
    try {
      expect(core.schemaVersion()).toBe(22)
      expect(core.getConversationView('main')).toMatchObject({
        messages: [{ text: 'Old reply' }], runs: [{ id: 'r', status: 'stopped' }], changedFiles: [], steps: []
      })
      expect(core.getFileChange('r', '/a')).toBeNull()
      core.sendMessage('main', 'New since the upgrade')
    } finally {
      core.close()
    }
  }
  check()
  const [backup] = listBackups(dataDir)
  expect(backup).toMatchObject({ kind: 'upgrade', schemaVersion: 19 })
  await restore(backup!.path)
  check()
})
