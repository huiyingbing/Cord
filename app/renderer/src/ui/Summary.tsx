import { useEffect, useState, type FormEvent } from 'react'
import type { WorkItemStatus } from '../../../../contracts/status.js'
import type { Activity, OverviewReminder, Progress, WorkItem, WorkspaceRecord } from '../../../../contracts/workspace.js'
import type { IpcOutput } from '../../../shared/ipc.js'
import markUrl from '../assets/cord-mark.svg'
import { call } from '../lib/api.js'
import { isEscape } from '../lib/dismiss.js'
import { explain } from '../lib/errors.js'
import { feedRows } from '../lib/order.js'
import { engineName, openItem, useStore, useT, type T } from '../lib/store.js'
import { whenLabel } from './SessionPane.js'
import { UserFace } from './UserFace.js'
import { STATUS_TONE } from './WorkspaceList.js'

type Records = IpcOutput<'workspace.records'>
const STATUSES: WorkItemStatus[] = ['todo', 'in_progress', 'done']

export function Summary({ workspaceId, items, delivered }: { workspaceId: string; items: WorkItem[]; delivered: boolean }) {
  const t = useT()
  const tick = useStore((s) => s.tick)
  const [data, setData] = useState<Records | null>(null)
  const [all, setAll] = useState(false)
  const [tab, setTab] = useState<'rec' | 'doc'>('rec')
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    void call('workspace.records', { workspaceId }).then((r) => live && setData(r), () => {})
    return () => {
      live = false
    }
  }, [workspaceId, tick, items.length])

  if (!data) return null
  const records = recordRows(data.activity, data.progress)
  return (
    <div className="summary">
      {delivered && (
        <div className="delivered">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#FF5B2E" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
          <span>{t('ws.deliveredBanner')}</span>
        </div>
      )}
      <ReminderCard key={workspaceId} workspaceId={workspaceId} items={items} />
      <section className="sum-card" aria-label={t('feed.title')}>
        <div className="card-head">
          <h2>{t('feed.title')}</h2>
          {records.length > 0 && (
            <button className="more h-plain" onClick={() => setAll(!all)}>
              {all ? t('feed.hideAll') : t('feed.showAll', { count: records.length })}
            </button>
          )}
        </div>
        {feedRows(items, data.progress).map(({ item, latest }) => (
          <FeedRow key={item.id} item={item} latest={latest} onError={setError} />
        ))}
        {error && <p className="err">{error}</p>}
        {all && (
          <>
            <div className="sum-tabs" role="tablist" aria-label={t('records.label')}>
              {(['rec', 'doc'] as const).map((k) => (
                <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                  {t(k === 'rec' ? 'records.all' : 'records.record')}
                </button>
              ))}
            </div>
            {tab === 'rec' ? (
              records.map((r) => <RecordRow key={r.id} row={r} items={items} />)
            ) : (
              <RecordTab key={workspaceId} workspaceId={workspaceId} record={data.record} />
            )}
          </>
        )}
      </section>
    </div>
  )
}

function ReminderCard({ workspaceId, items }: { workspaceId: string; items: WorkItem[] }) {
  const t = useT()
  const tick = useStore((s) => s.tick)
  const [data, setData] = useState<OverviewReminder | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void call('workspace.reminder', { workspaceId }).then((r) => live && setData(r), () => {})
    return () => {
      live = false
    }
  }, [workspaceId, tick])
  if (!data) return null
  const action = data.action
  const item = action?.kind === 'open_item' ? items.find((i) => i.id === action.workItemId) : undefined
  async function go() {
    setError('')
    try {
      if (item) await useStore.getState().openSession(item.id)
      else await call('workspace.deliver', { workspaceId })
    } catch (e) {
      setError(explain(t, e))
    }
  }
  return (
    <section className="sum-card remind" aria-label={t('reminder.title')}>
      <div className="remind-head">
        <img src={markUrl} alt="" />
        <h2>{t('reminder.title')}</h2>
      </div>
      <div className="remind-text">{data.text}</div>
      {(item || action?.kind === 'deliver') && (
        <div>
          <button className="remind-btn h-primary" onClick={() => void go()}>
            {item ? t(item.status === 'todo' ? 'session.enter' : 'session.open', { title: item.title }) : t('reminder.deliverBtn')}
          </button>
        </div>
      )}
      {error && <p className="err">{error}</p>}
    </section>
  )
}

function FeedRow({ item, latest, onError }: { item: WorkItem; latest: Progress | null; onError: (text: string) => void }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const tone = STATUS_TONE[item.status]

  function save(e: FormEvent) {
    e.preventDefault()
    const value = text.trim()
    if (!value) return
    if (value === (latest?.text ?? '')) return setEditing(false)
    onError('')
    void call('progress.write', { workItemId: item.id, text: value }).then(
      () => setEditing(false),
      (err) => onError(explain(t, err))
    )
  }

  function setStatus(status: WorkItemStatus) {
    onError('')
    void call('workItem.setStatus', { workItemId: item.id, status, entry: 'summary' }).catch((err) => onError(explain(t, err)))
  }

  return (
    <div className="feed-row">
      <button className="title" onClick={() => openItem(item.id)}>
        {item.title}
      </button>
      {editing ? (
        <form className="inline-edit" onSubmit={save}>
          <label htmlFor="feed-edit" className="sr">
            {t('feed.editLabel', { title: item.title })}
          </label>
          <input
            id="feed-edit"
            autoFocus
            value={text}
            placeholder={t('feed.placeholder')}
            onChange={(e) => setText(e.target.value)}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => isEscape(e.nativeEvent) && setEditing(false)}
          />
          <button type="submit" className="save h-primary">
            {t('common.save')}
          </button>
          <button type="button" className="cancel h-white" onClick={() => setEditing(false)}>
            {t('common.cancel')}
          </button>
        </form>
      ) : (
        <>
          <span className="line">{latest?.text ?? t('feed.none')}</span>
          <button
            className="link h-plain"
            aria-label={t('feed.editLabel', { title: item.title })}
            onClick={() => {
              setText(latest?.text ?? '')
              setEditing(true)
            }}
          >
            {t('feed.edit')}
          </button>
          {latest && (
            <span className="time">
              {latest.author === 'user' ? t('feed.mine', { time: whenLabel(t, latest.createdAt) }) : whenLabel(t, latest.createdAt)}
            </span>
          )}
        </>
      )}
      <select
        className="status"
        value={item.status}
        aria-label={t('feed.status', { title: item.title })}
        style={{ background: tone.bg, color: tone.fg }}
        onChange={(e) => setStatus(e.target.value as WorkItemStatus)}
      >
        {STATUSES.map((s) => (
          <option key={s} value={s}>
            {t(`status.${s}`)}
          </option>
        ))}
      </select>
    </div>
  )
}

export interface RecordView {
  id: string
  actor: Activity['actor']
  text: string
  workItemId: string | null
  createdAt: number
  wrote: boolean
}

export function recordRows(activity: Activity[], progress: Progress[]): RecordView[] {
  const rows: RecordView[] = [
    ...activity.map((a) => ({ id: a.id, actor: a.actor, text: a.text, workItemId: a.workItemId, createdAt: a.createdAt, wrote: false })),
    ...progress.map((p) => ({ id: p.id, actor: p.author, text: p.text, workItemId: p.workItemId, createdAt: p.createdAt, wrote: p.author === 'user' }))
  ]
  return rows.map((r, i) => ({ r, i })).sort((a, b) => b.r.createdAt - a.r.createdAt || a.i - b.i).map((x) => x.r)
}

function actorName(t: T, actor: Activity['actor']): string {
  if (actor === 'user') return t('left.you')
  if (actor === 'assistant') return t('left.assistant')
  return engineName(t, actor)
}

function Avatar({ actor }: { actor: Activity['actor'] }) {
  if (actor === 'assistant') return <img className="av" src={markUrl} alt="" />
  if (actor === 'user') return <span className="av you" aria-hidden="true"><UserFace small /></span>
  return <span className="av eng" aria-hidden="true">{actor === 'codex' ? 'Cx' : 'CC'}</span>
}

function RecordRow({ row, items }: { row: RecordView; items: WorkItem[] }) {
  const t = useT()
  const item = row.workItemId ? items.find((i) => i.id === row.workItemId) : undefined
  return (
    <div className="rec-row">
      <Avatar actor={row.actor} />
      <div className="body">
        <span className="text">
          <strong>{actorName(t, row.actor)}</strong> {row.wrote ? t('records.wrote', { text: row.text }) : row.text}
        </span>
        <span className="meta">
          {whenLabel(t, row.createdAt)}
          {item ? ` · ${item.title}` : ''}
        </span>
      </div>
      {item && (
        <button className="open h-white" aria-label={t('records.openLabel', { title: item.title })} onClick={() => openItem(item.id)}>
          {t('records.open')}
        </button>
      )}
    </div>
  )
}

const recordDrafts = new Map<string, { text: string; saved: string }>()

function RecordTab({ workspaceId, record }: { workspaceId: string; record: WorkspaceRecord }) {
  const t = useT()
  const [note, setNote] = useState(() => recordDrafts.get(workspaceId) ?? { text: record.text, saved: record.text })
  const [error, setError] = useState('')

  useEffect(() => {
    setNote((cur) => (cur.text === cur.saved ? { text: record.text, saved: record.text } : cur))
  }, [record.text])

  const dirty = note.text !== note.saved
  function edit(next: { text: string; saved: string }) {
    setNote(next)
    if (next.text === next.saved) recordDrafts.delete(workspaceId)
    else recordDrafts.set(workspaceId, next)
  }

  async function save() {
    setError('')
    try {
      let next = note.text
      const now = (await call('record.get', { workspaceId })).text
      if (now !== note.saved && now.startsWith(note.saved)) next = [note.text.trimEnd(), now.slice(note.saved.length).trim()].filter(Boolean).join('\n')
      const saved = await call('record.set', { workspaceId, text: next })
      edit({ text: saved.text, saved: saved.text })
    } catch (e) {
      setError(explain(t, e))
    }
  }

  return (
    <div className="rec-note">
      <p className="intro">{t('record.intro')}</p>
      <label htmlFor="ws-rec" className="sr">
        {t('records.record')}
      </label>
      <textarea id="ws-rec" rows={8} value={note.text} placeholder={t('record.placeholder')} onChange={(e) => edit({ text: e.target.value, saved: note.saved })} />
      <div className="bottom">
        <span className={`state ${dirty ? 'dirty' : ''}`} role="status">
          {dirty ? t('set.unsaved') : note.saved ? t('set.saved') : ''}
        </span>
        <button className="btn-save h-primary" onClick={() => void save()}>
          {t('common.save')}
        </button>
      </div>
      {error && <p className="err">{error}</p>}
    </div>
  )
}
