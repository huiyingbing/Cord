import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { UiLanguage } from '../../contracts/i18n.js'
import type { EngineId } from '../../contracts/engine.js'
import { FoldedPrefs, ModelNames, PanePrefs } from '../shared/ipc.js'

const Prefs = z.object({
  language: z.enum(UiLanguage).optional(),
  panes: PanePrefs.optional().catch(undefined),
  folded: FoldedPrefs.optional().catch(undefined),
  modelNames: ModelNames.optional().catch(undefined)
})
type Prefs = z.infer<typeof Prefs>

export function createPrefs(dir: string, systemLanguage: UiLanguage) {
  const file = join(dir, 'prefs.json')
  let current: Prefs = {}
  try {
    current = Prefs.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch {}
  const save = (change: Prefs) => {
    const next = { ...current, ...change }
    writeFileSync(file + '.tmp', JSON.stringify(next))
    renameSync(file + '.tmp', file)
    current = next
  }
  return {
    language: (): UiLanguage => current.language ?? systemLanguage,
    setLanguage: (language: UiLanguage) => save({ language }),
    panes: (): PanePrefs | undefined => current.panes,
    setPanes: (panes: PanePrefs) => save({ panes }),
    folded: (): string[] => current.folded ?? [],
    setFolded: (folded: string[]) => save({ folded }),
    modelNames: (): ModelNames => current.modelNames ?? {},
    addModelNames: (engine: EngineId, models: { id: string; label: string }[]) => {
      const old = current.modelNames?.[engine]
      if (models.every((m) => old?.[m.id] === m.label)) return
      save({ modelNames: { ...current.modelNames, [engine]: { ...old, ...Object.fromEntries(models.map((m) => [m.id, m.label])) } } })
    }
  }
}
