import { useEffect, useState, type ReactNode } from 'react'
import type { BackupInfo } from '../../../../contracts/backup.js'
import type { UsageEvent, UsageRecord } from '../../../../contracts/usage.js'
import { call } from '../lib/api.js'
import { whenLabel } from '../lib/dates.js'
import { explain } from '../lib/errors.js'
import { sizeLabel } from '../lib/labels.js'
import { engineName, tildePath, useChanges, useStore, useT, type T } from '../lib/store.js'
import { OnceButton } from './OnceButton.js'

const USAGE_SHOWN = 100

export function DataPage() {
  const t = useT()
  const home = useStore((s) => s.home)
  const restored = useStore((s) => s.restored)
  const [info, setInfo] = useState<{ path: string; size: number } | null>(null)
  const [exported, setExported] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void call('data.info', undefined).then(
      (i) => live && setInfo(i),
      () => {}
    )
    return () => {
      live = false
    }
  }, [restored])

  async function exportAll() {
    setBusy(true)
    setError(null)
    try {
      setExported((await call('data.export', undefined)).missing)
    } catch (e) {
      setError(explain(t, e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="set-card slim">
        <Row
          title={t('data.location')}
          sub={info ? t('data.location.sub', { path: tildePath(home, info.path), size: sizeLabel(t, info.size) }) : ''}
          note={restored ? [t('data.restored', { when: whenLabel(t, restored.backup.createdAt) }), restored.filesFailed.length > 0 && t('data.restored.failed', { names: restored.filesFailed.join(t('cfg.listSep')) })].filter(Boolean).join(' ') : null}
        >
          <button className="btn-data h-white" onClick={() => void call('data.reveal', undefined)}>
            {t('outputs.reveal')}
          </button>
        </Row>
        <Row title={t('data.export')} sub={t('data.export.sub')} note={exported?.length ? t('data.export.missing', { names: exported.join(t('cfg.listSep')) }) : null} error={error}>
          <button className="btn-data h-white" disabled={busy} onClick={() => void exportAll()}>
            {t(exported ? 'data.exported' : 'data.export.do')}
          </button>
        </Row>
      </div>
      <div className="set-card">
        <h2>{t('set.local')}</h2>
        <div className="para">{t('set.local.note')}</div>
      </div>
      <Usage />
    </>
  )
}

function Row({ title, sub, note, error, children }: { title: string; sub: string; note?: string | null; error?: string | null; children: ReactNode }) {
  return (
    <div className="data-row">
      <span className="texts">
        <span className="name">{title}</span>
        <span className="sub">{sub}</span>
        {note && <span className="sub">{note}</span>}
        {error && <span className="inline-error">{error}</span>}
      </span>
      <span className="btns">{children}</span>
    </div>
  )
}

async function restoreFrom(backup: BackupInfo): Promise<void> {
  const result = await call('backup.restore', { path: backup.path })
  await useStore.getState().reload(result)
}

function Usage() {
  const t = useT()
  const changed = useChanges('usage')
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<UsageRecord[] | null>(null)
  const [exported, setExported] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    void call('usage.list', undefined).then(
      (list) => live && setRows(list),
      (e) => live && setError(explain(t, e))
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, changed])

  const act = (action: () => Promise<void>) => {
    setError(null)
    return action().catch((e: unknown) => setError(explain(t, e)))
  }
  return (
    <div className="set-card slim">
      <Row title={t('usage')} sub={t('usage.sub')} error={error}>
        <button className="btn-data h-white" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? 'usage.hide' : 'usage.show')}
        </button>
        <OnceButton
          className="btn-data h-white"
          go={() =>
            act(async () => {
              await call('usage.export', undefined)
              setExported(true)
            })
          }
        >
          {t(exported ? 'data.exported' : 'usage.export')}
        </OnceButton>
        <OnceButton
          className="btn-data h-white"
          go={() =>
            act(async () => {
              await call('usage.clear', undefined)
              setRows([])
              setExported(false)
              setOpen(true)
            })
          }
        >
          {t('usage.clear')}
        </OnceButton>
      </Row>
      {open && rows && (
        <div className="usage-rows">
          {rows.slice(0, USAGE_SHOWN).map((r) => (
            <div key={r.id}>
              <span className="when">{whenLabel(t, r.at)}</span>
              <span>{usageText(t, r.data)}</span>
            </div>
          ))}
          {rows.length > USAGE_SHOWN && <div className="none">{t('usage.more', { n: USAGE_SHOWN, total: rows.length })}</div>}
          {rows.length === 0 && <div className="none">{t('usage.none')}</div>}
        </div>
      )}
    </div>
  )
}

export function usageText(t: T, e: UsageEvent): string {
  const join = (...parts: (string | false | null)[]) => parts.filter(Boolean).join(t('usage.sep'))
  switch (e.event) {
    case 'app_open':
      return t('usage.open')
    case 'onboarding_step':
      return join(t('usage.onboarding'), e.engine && engineName(t, e.engine), t(`usage.step.${e.step}`), t(e.ok ? 'usage.ok' : 'usage.failed'))
    case 'engine_connected':
      return t('usage.connected', { engine: engineName(t, e.engine) })
    case 'plan_proposed':
      return join(t('usage.proposed'), t('usage.items', { n: e.items }))
    case 'plan_confirmed':
      return join(t('usage.confirmed'), t('usage.diff', { added: e.added, removed: e.removed, changed: e.changed }))
    case 'workspace_created':
      return join(t('usage.created'), t('usage.items', { n: e.items }))
    case 'workspace_delivered':
      return join(t('usage.delivered'), t('usage.items', { n: e.items }), t('usage.days', { n: e.days }))
    case 'session_opened':
      return join(t('usage.session'), e.first && t('usage.first'))
    case 'work_item_status_changed':
      return join(t('usage.status'), t('usage.fromTo', { from: t(`status.${e.from}`), to: t(`status.${e.to}`) }), e.entry && t(`usage.status.${e.entry}`))
    case 'record_corrected':
      return t('usage.corrected')
    case 'work_item_edited':
      return join(t('usage.edited'), e.fields.map((f) => t(`usage.field.${f}`)).join(t('cfg.listSep')), e.entry && t(`usage.edit.${e.entry}`))
    case 'progress_updated':
      return join(t('usage.progress'), t(`usage.by.${e.by}`))
    case 'assistant_spoke_in_session':
      return join(t('usage.spoke'), t(`usage.spoke.${e.when}`))
    case 'reminder_action':
      return join(t('usage.reminder'), t(`usage.reminder.${e.kind}`))
    case 'engine_error':
      return join(t('usage.error', { engine: engineName(t, e.engine) }), t(`usage.error.${e.kind}`))
    case 'output_exported':
      return t('usage.exportedAll')
  }
}

export function DataBroken({ kind }: { kind: 'unreadable' | 'too_new' }) {
  const t = useT()
  const [latest, setLatest] = useState<BackupInfo | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void call('backup.list', undefined).then(
      (list) => setLatest(list.find((b) => b.kind !== 'before_restore') ?? list[0] ?? null),
      () => setLatest(null)
    )
  }, [])
  if (latest === undefined) return null

  async function use(pick: () => Promise<BackupInfo | null>) {
    setBusy(true)
    setError(null)
    try {
      const backup = await pick()
      if (backup) return await restoreFrom(backup)
    } catch (e) {
      setError(explain(t, e))
      setLatest(null)
    }
    setBusy(false)
  }

  const canRestore = kind === 'unreadable'
  return (
    <div className="overlay">
      <div className="ask" role="alertdialog" aria-modal="true" aria-labelledby="broken-heading">
        <h2 id="broken-heading">{t('broken.title')}</h2>
        <div className="body">{!canRestore ? t('broken.tooNew') : latest ? t('broken.body', { when: whenLabel(t, latest.createdAt) }) : t('broken.noBackup')}</div>
        {error && <div className="inline-error">{error}</div>}
        <div className="btns">
          <button className="btn-cancel h-white" disabled={busy} onClick={() => void call('app.quit', undefined)}>
            {t('broken.quit')}
          </button>
          {canRestore && (
            <button className="btn-ok h-primary" disabled={busy} autoFocus onClick={() => void use(() => (latest ? Promise.resolve(latest) : call('backup.pick', undefined)))}>
              {t(latest ? 'broken.restore' : 'data.restore.pick')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
