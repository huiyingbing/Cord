import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { CORE_DB_FILENAME } from '../../contracts/core.js'

export const sidecars = ['-wal', '-shm', '-journal']
const READY = '.cord-restore-ready'

export function databaseDigest(file: string) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(256 * 1024)
  const fd = openSync(file, 'r')
  let size = 0
  try {
    for (;;) {
      const bytes = readSync(fd, buffer)
      if (!bytes) break
      hash.update(buffer.subarray(0, bytes))
      size += bytes
    }
  } finally {
    closeSync(fd)
  }
  return { size, sha256: hash.digest('hex') }
}

export function installDatabase(dataDir: string, staged: string) {
  const file = join(staged, CORE_DB_FILENAME)
  if (readdirSync(staged).length !== 1 || !lstatSync(file).isFile()) throw new Error('CORE_RESTORE_CONFLICT')
  const { sha256 } = databaseDigest(file)
  renameSync(file, join(staged, sha256))
  renameSync(staged, join(dataDir, READY))
  finishRestore(dataDir, sha256)
}

export function finishRestore(dataDir: string, verified?: string) {
  const ready = join(dataDir, READY)
  const dir = lstatSync(ready, { throwIfNoEntry: false })
  if (!dir) return
  if (!dir.isDirectory()) throw new Error('CORE_RESTORE_CONFLICT')
  const entries = readdirSync(ready)
  if (entries.length === 0) return rmdirSync(ready)
  const name = entries[0]!
  const candidate = join(ready, name)
  if (entries.length !== 1 || !/^[a-f0-9]{64}$/.test(name) || !lstatSync(candidate).isFile() ||
      (verified ?? databaseDigest(candidate).sha256) !== name) {
    throw new Error('CORE_RESTORE_CONFLICT')
  }
  const live = join(dataDir, CORE_DB_FILENAME)
  for (const suffix of sidecars) rmSync(live + suffix, { force: true })
  renameSync(candidate, live)
  rmdirSync(ready)
}
