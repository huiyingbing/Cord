import { renameSync } from 'node:fs'
import fs from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import type { CoreChange, CoreDeps } from '../../contracts/core.js'
import type { ExportResult } from '../../contracts/usage.js'
import type { Artifact } from '../../contracts/workspace.js'
import { openRegularFile } from './artifact-file.js'
import { exportSnapshot } from './export-text.js'
import { insertUsage } from './usage.js'

function clean(name: string) {
  return name.replace(/[/:\p{Cc}]/gu, '-').replace(/^[.\s]+|[.\s]+$/gu, '') || 'Cord'
}

function truncate(name: string, bytes: number) {
  let result = ''
  for (const char of name) {
    bytes -= Buffer.byteLength(char)
    if (bytes < 0) break
    result += char
  }
  return result
}

async function unique(
  parent: string, base: string, extension: string, create: (path: string) => Promise<unknown>
) {
  const firstBytes = Buffer.byteLength(String.fromCodePoint(base.codePointAt(0)!))
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? '' : ' ' + index
    const budget = 255 - Buffer.byteLength(suffix)
    const ext = truncate(extension, budget - firstBytes)
    const stem = truncate(base, budget - Buffer.byteLength(ext))
    const name = ext ? stem : stem.replace(/[.\s]+$/u, '')
    const path = join(parent, name + suffix + ext)
    try {
      await create(path)
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

function directory(parent: string, name: string) {
  return unique(parent, clean(name), '', path => fs.mkdir(path, { mode: 0o700 }))
}

function writeText(parent: string, title: string, text: string) {
  return unique(parent, clean(title), '.txt', path => fs.writeFile(path, text, { flag: 'wx' }))
}

async function copyArtifact(artifact: Artifact, directoryForItem: () => Promise<string>) {
  const { path, name } = artifact
  const file = await openRegularFile(path)
  if (!file) return false
  try {
    const filename = clean(name)
    const ext = extname(filename)
    const stream = file.createReadStream({ autoClose: false })
    await unique(await directoryForItem(), filename.slice(0, filename.length - ext.length), ext,
      target => fs.writeFile(target, stream, { flag: 'wx' }))
    return true
  } finally {
    await file.close()
  }
}

async function writeSnapshot(root: string, snapshot: ReturnType<typeof exportSnapshot>) {
  let files = 0
  const missing: string[] = []
  if (snapshot.main !== undefined) await writeText(root, snapshot.mainTitle, snapshot.main)
  if (snapshot.about !== null) await writeText(root, snapshot.aboutTitle, snapshot.about)
  for (const project of snapshot.projects) {
    const folder = await directory(root, project.name)
    await writeText(folder, snapshot.overviewTitle, project.overview)
    let chats: string | undefined
    let outputs: string | undefined
    for (const item of project.items) {
      const title = item.number + ' ' + clean(item.title)
      if (item.chat !== undefined) {
        chats ??= await directory(folder, snapshot.chatsTitle)
        await writeText(chats, title, item.chat)
      }
      let itemFolder: string | undefined
      async function directoryForItem() {
        outputs ??= await directory(folder, snapshot.outputsTitle)
        return itemFolder ??= await directory(outputs, title)
      }
      for (const artifact of item.artifacts) {
        if (await copyArtifact(artifact, directoryForItem)) files++
        else missing.push(artifact.name)
      }
    }
  }
  return { files, missing }
}

export function createExportAll(db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void) {
  const read = db.transaction(() => exportSnapshot(db, deps.t, deps.now()))
  return async (parentDir: string): Promise<ExportResult> => {
    const snapshot = read()
    const parent = resolve(parentDir)
    let staged = await fs.mkdtemp(join(parent, '.cord-'))
    let reserved: string | undefined
    try {
      const counts = await writeSnapshot(staged, snapshot)
      const path = await directory(parent, snapshot.folder)
      reserved = path
      const publish = db.transaction(() => {
        const change = insertUsage(db, deps, deps.now(), { event: 'output_exported', kind: 'all' })
        renameSync(staged, path)
        staged = path
        reserved = undefined
        return change
      })
      notify(publish.immediate())
      return { path, ...counts }
    } catch (error) {
      await fs.rm(staged, { recursive: true, force: true })
      if (reserved) await fs.rmdir(reserved)
      throw error
    }
  }
}
