import { useEffect, useRef, useState } from 'react'
import type { EngineId } from '../../../../contracts/engine.js'
import type { Priority, WorkItem, WorkItemPatch, WorkspaceView } from '../../../../contracts/workspace.js'
import { call } from '../lib/api.js'
import { dateLabel } from '../lib/dates.js'
import { isEscape, onBackdrop } from '../lib/dismiss.js'
import { explain } from '../lib/errors.js'
import { modelLabel, useStore, useT, type T } from '../lib/store.js'
import { tidied } from '../lib/text.js'
import { DueField } from './DatePicker.js'
import { CloseIcon } from './icons.js'
import { ModelField } from './ModelCard.js'

const PRIORITIES: Priority[] = ['high', 'medium', 'low']

interface Draft {
  title: string
  description: string
  engine: EngineId
  model: string
  priority: Priority
  start: string | null
  due: string | null
  dependsOn: string[]
}

function downstream(items: WorkItem[], id: string): Set<string> {
  const out = new Set<string>()
  let grew = true
  while (grew) {
    grew = false
    for (const i of items)
      if (!out.has(i.id) && i.dependsOn.some((d) => d === id || out.has(d))) {
        out.add(i.id)
        grew = true
      }
  }
  return out
}

function changes(t: T, before: WorkItem, d: Draft, items: WorkItem[], nameOf: (e: EngineId, m: string) => string): string[] {
  const date = (v: string | null) => (v ? dateLabel(t, v) : t('edit.none'))
  const out: string[] = []
  if (tidied(d.title, before.title) !== before.title) out.push(t('edit.title', { title: d.title.trim() }))
  if (tidied(d.description, before.description) !== before.description) out.push(t('edit.description'))
  if (d.engine !== before.engine || d.model !== before.model) out.push(t('edit.model', { from: nameOf(before.engine, before.model), to: nameOf(d.engine, d.model) }))
  if (d.priority !== before.priority) out.push(t('edit.priority', { from: t(`priority.${before.priority}`), to: t(`priority.${d.priority}`) }))
  if (d.start !== before.start) out.push(t('edit.start', { from: date(before.start), to: date(d.start) }))
  if (d.due !== before.due) out.push(t('edit.due', { from: date(before.due), to: date(d.due) }))
  if (d.dependsOn.join() !== before.dependsOn.join()) {
    const names = d.dependsOn.map((id) => items.find((i) => i.id === id)?.title ?? id)
    out.push(t('edit.dependsOn', { to: names.length ? names.join(t('cfg.listSep')) : t('edit.noDeps') }))
  }
  return out
}

export function EditDialog({ item: now, workspace, onClose }: { item: WorkItem; workspace: WorkspaceView; onClose(): void }) {
  const t = useT()
  const [item] = useState(now)
  const modelNames = useStore((s) => s.modelNames)
  const [d, setD] = useState<Draft>({
    title: item.title,
    description: item.description,
    engine: item.engine,
    model: item.model,
    priority: item.priority,
    start: item.start,
    due: item.due,
    dependsOn: item.dependsOn
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)

  useEffect(() => titleRef.current?.focus(), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => isEscape(e) && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const others = workspace.items.filter((i) => i.id !== item.id && !downstream(workspace.items, item.id).has(i.id))
  const depValue = d.dependsOn.join(',')
  const list = changes(t, item, d, workspace.items, (engine, model) => modelLabel({ modelNames }, engine, model))
  const badOrder = !!d.start && !!d.due && d.start > d.due
  const cantSave = !d.title.trim() || badOrder || busy

  async function save() {
    if (cantSave) return
    if (list.length === 0) return onClose()
    const patch: WorkItemPatch = {
      ...(tidied(d.title, item.title) !== item.title && { title: d.title.trim() }),
      ...(tidied(d.description, item.description) !== item.description && { description: d.description.trim() }),
      ...((d.engine !== item.engine || d.model !== item.model) && { engine: d.engine, model: d.model }),
      ...(d.priority !== item.priority && { priority: d.priority }),
      ...(d.start !== item.start && { start: d.start }),
      ...(d.due !== item.due && { due: d.due }),
      ...(d.dependsOn.join() !== item.dependsOn.join() && { dependsOn: d.dependsOn })
    }
    setBusy(true)
    setError(null)
    try {
      await call('workItem.update', { workItemId: item.id, patch, entry: useStore.getState().editEntry })
      onClose()
    } catch (e) {
      setError(explain(t, e))
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => onBackdrop(e) && onClose()}>
      <div className="edit-dlg" role="dialog" aria-modal="true" aria-labelledby="edit-heading">
        <div className="edit-head">
          <div className="titles">
            <span className="crumb">{t('editDlg.crumb', { workspace: workspace.workspace.name, title: item.title })}</span>
            <h2 id="edit-heading">{t('editDlg.title')}</h2>
          </div>
          <button className="icon-btn h-plain" aria-label={t('common.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="edit-body">
          <label>
            {t('editDlg.fieldTitle')}
            <input ref={titleRef} className="title-in" value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
          </label>
          <label>
            {t('editDlg.fieldDescription')}
            <textarea rows={3} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} />
          </label>
          <div className="edit-grid">
            <label>
              {t('editDlg.fieldPriority')}
              <select value={d.priority} onChange={(e) => setD({ ...d, priority: e.target.value as Priority })}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {t(`priority.${p}`)}
                  </option>
                ))}
              </select>
            </label>
            <div className="field wide">
              {t('editDlg.fieldModel')}
              <ModelField label={t('editDlg.fieldModel')} value={d} onPick={(choice) => setD({ ...d, ...choice })} />
            </div>
            <label>
              {t('editDlg.fieldStart')}
              <DueField kind="start" label={t('editDlg.fieldStart')} value={d.start} onChange={(start) => setD({ ...d, start })} />
            </label>
            <label>
              {t('editDlg.fieldDue')}
              <DueField label={t('editDlg.fieldDue')} value={d.due} onChange={(due) => setD({ ...d, due })} />
            </label>
            <label>
              {t('editDlg.fieldDeps')}
              <select value={depValue} onChange={(e) => setD({ ...d, dependsOn: e.target.value ? e.target.value.split(',') : [] })}>
                <option value="">{t('edit.noDeps')}</option>
                {item.dependsOn.length > 1 && <option value={item.dependsOn.join(',')}>{item.dependsOn.map((id) => workspace.items.find((i) => i.id === id)?.title ?? id).join(t('cfg.listSep'))}</option>}
                {others.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {badOrder && <div className="inline-error">{t('cfg.needOrder')}</div>}
          {list.length > 0 && <div className="edit-changes">{t('editDlg.changes', { changes: list.join(t('activity.separator')) })}</div>}
          {error && <div className="inline-error">{error}</div>}
        </div>
        <div className="edit-foot">
          <span className="hint">{t('editDlg.hint')}</span>
          <button className="btn-cancel h-white" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn-ok h-primary" disabled={cantSave} onClick={() => void save()}>
            {t('editDlg.save')}
          </button>
        </div>
      </div>
    </div>
  )
}
