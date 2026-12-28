import fs from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && !context.parentURL?.includes('/node_modules/')) {
      return next(specifier.slice(0, -3) + '.ts', context)
    }
    return next(specifier, context)
  }
})

const { CORE_DB_FILENAME } = await import('../../../contracts/core.js')
const dataDir = process.argv[2]!
const path = process.argv[3]!
const point = process.argv[4]!
const rename = fs.renameSync
fs.renameSync = (from, to) => {
  const replacing = to === join(dataDir, CORE_DB_FILENAME)
  if (point === 'before' && to === join(dataDir, '.cord-restore-ready')) process.kill(process.pid, 'SIGKILL')
  if (point === 'during' && replacing) process.kill(process.pid, 'SIGKILL')
  rename(from, to)
  if (point === 'after' && replacing) process.kill(process.pid, 'SIGKILL')
}
syncBuiltinESMExports()
const { restoreBackup } = await import('../../index.js')
await restoreBackup({ dataDir, path, now: 200, appVersion: '1.0' })
