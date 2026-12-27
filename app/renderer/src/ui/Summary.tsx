import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { WorkItemStatus } from '../../../../contracts/status.js'
import type { Activity, OverviewReminder, Progress, WorkItem, WorkspaceRecord } from '../../../../contracts/workspace.js'
import type { IpcOutput } from '../../../shared/ipc.js'
import markUrl from '../assets/cord-mark.svg'
import { call } from '../lib/api.js'
import { whenLabel } from '../lib/dates.js'
import { isEscape } from '../lib/dismiss.js'
import { explain } from '../lib/errors.js'
import { actorName, engineInitials, STATUS_TONE, STATUSES } from '../lib/labels.js'
import { share } from '../lib/live.js'
import { feedRows, recordRows, type RecordView } from '../lib/order.js'
import { openItem, useChanges, useStore, useT } from '../lib/store.js'
import { keepAdded } from '../lib/text.js'
import { OnceButton } from './OnceButton.js'
import { UserFace } from './UserFace.js'

type Records = IpcOutput<'workspace.records'> & { reminder: OverviewReminder }

const last = new Map<string, Records>()

export function Summary(props: { workspaceId: string; items: WorkItem[]; delivered: boolean }) {
  const [all, setAll] = useState(false)
  const [tab, setTab] = useState<'rec' | 'doc'>('rec')
  return <Overview key={props.workspaceId} {...props} {...{ all, setAll, tab, setTab }} />
}

interface OverviewProps {
  workspaceId: string
  items: WorkItem[]
  delivered: boolean
  all: boolean
  setAll(all: boolean): void
  tab: 'rec' | 'doc'
  setTab(tab: 'rec' | 'doc'): void
}

function Overview({ workspaceId, items, delivered, all, setAll, tab, setTab }: OverviewProps) {
  const t = useT()
  const changed = useChanges('activity', 'work_item', 'workspace', 'workspace_record', 'reminder')
  const [data, setData] = useState(() => last.get(workspaceId) ?? null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    void Promise.all([call('workspace.records', { workspaceId }), call('workspace.reminder', { workspaceId })]).then(
      ([records, reminder]) => {
        const next = share(last.get(workspaceId), { ...records, reminder })
        last.set(workspaceId, next)
        if (live) setData(next)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [workspaceId, changed])

  if (!data) return null
  const records = recordRows(data.activity, data.progress)
  return (
    <div className="summary">
      {delivered && (
        <div className="delivered">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--news)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
          <span>{t('ws.deliveredBanner')}</span>
        </div>
      )}
      <ReminderCard reminder={data.reminder} workspaceId={workspaceId} items={items} />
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
              <RecordTab workspaceId={workspaceId} record={data.record} />
            )}
          </>
        )}
      </section>
    </div>
  )
}

function ReminderCard({ reminder, workspaceId, items }: { reminder: OverviewReminder; workspaceId: string; items: WorkItem[] }) {
  const t = useT()
  const [error, setError] = useState('')
  const { action, text } = reminder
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
      <div className="remind-text">{text}</div>
      {(item || action?.kind === 'deliver') && (
        <div>
          <OnceButton className="remind-btn h-primary" go={go}>
            {item ? t(item.status === 'todo' ? 'session.enter' : 'session.open', { title: item.title }) : t('reminder.deliverBtn')}
          </OnceButton>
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
  const saving = useRef(false)
  const tone = STATUS_TONE[item.status]

  function save(e: FormEvent) {
    e.preventDefault()
    const value = text.trim()
    if (!value || saving.current) return
    if (value === (latest?.text ?? '')) return setEditing(false)
    onError('')
    saving.current = true
    void call('progress.write', { workItemId: item.id, text: value })
      .then(
        () => setEditing(false),
        (err) => onError(explain(t, err))
      )
      .finally(() => {
        saving.current = false
      })
  }

  function setStatus(status: WorkItemStatus) {
    onError('')
    useStore.getState().setStatus(item.id, status, 'summary').catch((err) => onError(explain(t, err)))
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

function Avatar({ actor }: { actor: Activity['actor'] }) {
  const t = useT()
  if (actor === 'assistant') return <img className="av" src={markUrl} alt="" />
  if (actor === 'user') return <span className="av you" aria-hidden="true"><UserFace small /></span>
  return <span className="av eng" aria-hidden="true">{engineInitials(t, actor)}</span>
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
      const now = (await call('record.get', { workspaceId })).text
      const saved = await call('record.set', { workspaceId, text: keepAdded(note.text, note.saved, now) })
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
        <span className="state" role="status">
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
