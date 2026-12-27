// Electron entry point: window, menu, preferences and services.

import { app, BrowserWindow, powerMonitor, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { EVENT_CHANNEL, type CordEvent } from '../shared/ipc.js'
import { BACKUP_INVALID } from '../../contracts/backup.js'
import { CORE_DB_FILENAME } from '../../contracts/core.js'
import { inspectBackup, listBackups, restoreBackup } from '../../core/index.js'
import { createBackupPicker } from './data.js'
import { watchFullScreen } from './full-screen.js'
import { registerIpc, type Handlers } from './ipc.js'
import { pickLanguage } from './language.js'
import { setMenu } from './menu.js'
import { createPrefs } from './prefs.js'
import { createServices, type AppMethods } from './services.js'
import { checkUpdate, packagePath } from './update.js'

declare const __RELEASE_DIR__: string

const MIN_WIDTH = 1240
const MIN_HEIGHT = 720

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 22 },
    backgroundColor: '#ECEDF0',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win
  win.once('ready-to-show', () => win.show())
  watchFullScreen(win, (on) => send({ type: 'fullScreen', on }))
  let reloadedAt = 0
  win.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit' || Date.now() - reloadedAt < 10_000) return
    reloadedAt = Date.now()
    win.reload()
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => {
    if (event.url !== win.webContents.getURL()) event.preventDefault()
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }
}

function send(event: CordEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(EVENT_CHANNEL, event)
}

const first = app.requestSingleInstanceLock()
if (!first) app.quit()
app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
})

void app.whenReady().then(async () => {
  if (!first) return
  const prefs = createPrefs(app.getPath('userData'), pickLanguage(app.getPreferredSystemLanguages()))
  setMenu(prefs.language())
  const dataDir = join(app.getPath('userData'), 'data')
  let services: Awaited<ReturnType<typeof createServices>> | null = null
  let dataError: 'unreadable' | 'too_new' | null = null

  async function start(): Promise<void> {
    dataError = null
    if (!existsSync(join(dataDir, CORE_DB_FILENAME)) && listBackups(dataDir).length > 0) {
      dataError = 'unreadable'
      return
    }
    try {
      services = await createServices({
        dataDir,
        language: prefs.language,
        send: (event) => void (services && send(event)),
        window: () => mainWindow,
        onModels: prefs.addModelNames,
        modelNames: prefs.modelNames
      })
    } catch (error) {
      console.error(error)
      dataError = String(error).includes('CORE_DB_VERSION_TOO_NEW') ? 'too_new' : 'unreadable'
    }
  }

  async function stop(): Promise<void> {
    const running = services
    services = null
    await running?.dispose()
  }

  let restoring: Promise<unknown> | null = null
  const backups = createBackupPicker(dataDir, () => mainWindow)

  async function restore(path: string) {
    if (!backups.allowed(path)) throw new Error(BACKUP_INVALID)
    await inspectBackup(path)
    await stop()
    try {
      return await restoreBackup({ dataDir, path, now: Date.now(), appVersion: app.getVersion() })
    } finally {
      await start()
    }
  }

  const appHandlers: Pick<Handlers, AppMethods> = {
    'app.getInfo': () => ({ version: app.getVersion(), language: prefs.language(), home: app.getPath('home'), panes: prefs.panes(), folded: prefs.folded(), modelNames: prefs.modelNames(), fullScreen: mainWindow?.isFullScreen() ?? false, dataError }),
    'app.setLanguage': ({ language }) => {
      prefs.setLanguage(language)
      setMenu(language)
      return undefined
    },
    'app.setPanes': (panes) => {
      prefs.setPanes(panes)
      return undefined
    },
    'app.setFolded': (folded) => {
      prefs.setFolded(folded)
      return undefined
    },
    'app.quit': () => {
      app.quit()
      return undefined
    },
    'update.check': () => checkUpdate(__RELEASE_DIR__, app.getVersion()),
    'update.open': async () => {
      if (await shell.openPath(packagePath(__RELEASE_DIR__))) throw new Error('UPDATE_OPEN_FAILED')
      return undefined
    },
    'data.reveal': () => {
      backups.reveal()
      return undefined
    },
    'backup.list': backups.list,
    'backup.pick': backups.pick,
    'backup.restore': ({ path }) => {
      if (restoring) throw new Error('already restoring')
      const work = restore(path).finally(() => (restoring = null))
      restoring = work
      return work
    }
  }

  await start()
  const running = () => services as Awaited<ReturnType<typeof createServices>> | null
  running()?.recordOpen()
  registerIpc(async (name) => {
    if (!Object.hasOwn(appHandlers, name)) await restoring?.catch(() => {})
    return { ...appHandlers, ...running()?.handlers }
  })
  createWindow()
  powerMonitor.on('resume', () => running()?.checkReminders())
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    quitting = true
    event.preventDefault()
    void Promise.resolve(restoring)
      .catch(() => {})
      .then(stop)
      .finally(() => app.exit(0))
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
