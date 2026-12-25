import { constants } from 'node:fs'
import fs from 'node:fs/promises'

export async function openRegularFile(path: string) {
  let file
  try {
    if (!(await fs.lstat(path)).isFile() || await fs.realpath(path) !== path) return null
    file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = await file.stat({ bigint: true })
    const current = await fs.lstat(path, { bigint: true })
    if (!opened.isFile() || opened.dev !== current.dev || opened.ino !== current.ino || await fs.realpath(path) !== path) {
      await file.close()
      return null
    }
  } catch (error) {
    await file?.close()
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    throw error
  }
  return file
}

export async function copyRegularFile(source: string, target: string) {
  const file = await openRegularFile(source)
  if (!file) return false
  try {
    await fs.writeFile(target, file.createReadStream({ autoClose: false }), { flag: 'wx' })
    return true
  } finally {
    await file.close()
  }
}
