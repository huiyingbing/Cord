import { createHash } from 'node:crypto'
import {
  closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync,
  rmdirSync, writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { BACKUP_INVALID, BACKUP_TOO_NEW, BACKUPS_DIRNAME, BackupInfo, type CoreBackups } from '../../contracts/backup.js'
import { CORE_DB_FILENAME } from '../../contracts/core.js'
import { migrations } from '../db/database.js'
import { databaseDigest } from '../db/restore.js'
import { openRegularFile } from './artifact-file.js'

const FORMAT = 1
const MANIFEST = 'manifest.json'
const versions = z.object({ formatVersion: z.int().positive(), schemaVersion: z.int().positive() })
const digest = z.strictObject({ size: z.int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })
const artifact = digest.extend({ id: z.string().min(1), path: z.string().regex(/^artifact-[1-9][0-9]*$/) })
export type ArtifactCopy = z.infer<typeof artifact>
const manifestSchema = BackupInfo.omit({ path: true }).strict().extend({
  formatVersion: z.literal(FORMAT),
  database: digest.extend({ path: z.literal(CORE_DB_FILENAME) }),
  artifacts: z.array(artifact)
}).refine(m => m.files === m.artifacts.length &&
  (m.kind === 'manual' || (!m.files && !m.missing.length)) &&
  m.artifacts.every((file, i) => file.path === 'artifact-' + (i + 1)) &&
  new Set(m.artifacts.map(file => file.id)).size === m.files)
export type Manifest = z.infer<typeof manifestSchema>

export async function fileDigest(source: string) {
  const file = await openRegularFile(source)
  if (!file) throw new Error(BACKUP_INVALID)
  try {
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length
      hash.update(chunk)
    }
    return { size, sha256: hash.digest('hex') }
  } finally {
    await file.close()
  }
}

export function readManifest(input: string) {
  const path = resolve(input)
  if (!lstatSync(path).isDirectory()) throw new Error(BACKUP_INVALID)
  const file = join(path, MANIFEST)
  if (!lstatSync(file).isFile()) throw new Error(BACKUP_INVALID)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(fd, 'utf8'))
  } finally {
    closeSync(fd)
  }
  const version = versions.parse(raw)
  if (version.formatVersion > FORMAT || version.schemaVersion > migrations.length) throw new Error(BACKUP_TOO_NEW)
  const manifest = manifestSchema.parse(raw)
  return { manifest, info: BackupInfo.parse({ ...manifest, path }) }
}

export const listBackups: CoreBackups['listBackups'] = dataDir => {
  const root = resolve(dataDir, BACKUPS_DIRNAME)
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return []
  const backups: BackupInfo[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.tmp-')) continue
    try {
      backups.push(readManifest(join(root, entry.name)).info)
    } catch {}
  }
  return backups.sort((a, b) => b.createdAt - a.createdAt)
}

export function stageBackup(dataDir: string) {
  const root = resolve(dataDir, BACKUPS_DIRNAME)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!lstatSync(root).isDirectory()) throw new Error('CORE_BACKUP_DIRECTORY')
  return mkdtempSync(join(root, '.tmp-'))
}

export function publishDirectory(staged: string, prefix: string) {
  const path = mkdtempSync(join(staged, '..', prefix + '-'))
  try {
    renameSync(staged, path)
    return path
  } catch (error) {
    rmdirSync(path)
    throw error
  }
}

export function publishBackup(
  staged: string, meta: Pick<BackupInfo, 'kind' | 'createdAt' | 'appVersion' | 'schemaVersion'>,
  artifacts: ArtifactCopy[] = [], missing: string[] = [], checksum = databaseDigest(join(staged, CORE_DB_FILENAME))
): BackupInfo {
  const database = { path: CORE_DB_FILENAME, ...checksum }
  const manifest = manifestSchema.parse({
    ...meta, formatVersion: FORMAT, database, artifacts, files: artifacts.length, missing
  })
  writeFileSync(join(staged, MANIFEST), JSON.stringify(manifest), { flag: 'wx' })
  const path = publishDirectory(staged, meta.kind + '-' + meta.createdAt)
  return BackupInfo.parse({ ...manifest, path })
}
