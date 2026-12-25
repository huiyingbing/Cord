import { dialog, shell, type BrowserWindow } from 'electron'
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BACKUPS_DIRNAME } from '../../contracts/backup.js'
import { inspectBackup, listBackups } from '../../core/index.js'

export function folderSize(dir: string): number {
  let total = 0
  try {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      try {
        total += statSync(join(entry.parentPath, entry.name)).size
      } catch {}
    }
  } catch {}
  return total
}

export function writeNew(dir: string, name: string, ext: string, content: string): string {
  for (let i = 1; ; i++) {
    const path = join(dir, i === 1 ? `${name}${ext}` : `${name} ${i}${ext}`)
    try {
      writeFileSync(path, content, { flag: 'wx' })
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export function createBackupPicker(dataDir: string, window: () => BrowserWindow | null) {
  const picked = new Set<string>()
  return {
    list: () => listBackups(dataDir),
    async pick() {
      const backups = join(dataDir, BACKUPS_DIRNAME)
      const options: Electron.OpenDialogOptions = { properties: ['openDirectory'], ...(existsSync(backups) ? { defaultPath: backups } : {}) }
      const win = window()
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      const path = result.canceled ? undefined : result.filePaths[0]
      if (!path) return null
      const info = await inspectBackup(path)
      picked.add(info.path)
      return info
    },
    allowed: (path: string) => picked.has(path) || listBackups(dataDir).some((b) => b.path === path),
    reveal() {
      shell.showItemInFolder(dataDir)
    }
  }
}
