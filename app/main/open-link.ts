import { constants } from 'node:fs'
import { access, open as openFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { linkedPaths, linkTarget, webUrl } from '../shared/markdown.js'

const list = (s: string) => new Set(s.split(' '))
const RUNS = list(
  'app command tool terminal scpt scptd workflow wflow action caction definition shortcut service jar jnlp pkg mpkg ipa dmg iso img cdr toast sparseimage sparsebundle ' +
    'prefpane saver qlgenerator mdimporter plugin bundle kext mobileconfig configprofile provisionprofile mobile networkconnect internetconnect ' +
    'webloc webbookmark inetloc fileloc vncloc afploc ftploc url'
)
const DOCS = list('doc docx xls xlsx ppt pptx pages numbers key rtf pdf md txt csv tsv json xml yml yaml log html htm css js jsx ts tsx png jpg jpeg gif webp heic svg mp3 m4a wav mp4 mov zip')

async function runs(path: string, real: string): Promise<boolean> {
  const kinds = [path, real].map((p) => extname(p).slice(1).toLowerCase())
  if (kinds.some((k) => RUNS.has(k))) return true
  if (!(await stat(real)).isFile()) return false
  if (!DOCS.has(kinds[1]!) && (await access(real, constants.X_OK).then(() => true, () => false))) return true
  const file = await openFile(real).catch(() => null)
  if (!file) return false
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(12), 0, 12, 0)
    return buffer.toString('latin1', 0, bytesRead) === 'book\0\0\0\0mark'
  } finally {
    await file.close()
  }
}

const encoded = (url: string) => (/[^\x00-\x7F]/.test(url) && URL.canParse(url) ? new URL(url).href : url)

export interface Opener {
  external(url: string): Promise<void>
  file(path: string): Promise<string>
  reveal(path: string): void
}

export async function openLink(url: string, folder: string | null, open: Opener): Promise<void> {
  const target = linkTarget(url)
  if (target === 'web') return open.external(encoded(webUrl(url)))
  if (target !== 'file') throw new Error('not a link')
  for (const place of linkedPaths(url)) {
    if (place.includes('\0')) continue
    const path = place === '~' || place.startsWith('~/') ? join(homedir(), place.slice(1)) : folder ? resolve(folder, place) : place
    if (!path.startsWith('/')) continue
    const real = await realpath(path).catch(() => null)
    if (!real) continue
    const info = await stat(real)
    if (!info.isFile() && !info.isDirectory()) continue
    if (await runs(path, real)) return open.reveal(real)
    if (await open.file(real)) break
    return
  }
  throw new Error('FILE_OPEN_FAILED')
}
