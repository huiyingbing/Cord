import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Activity, Artifact, WorkItem, WorkspaceView } from '../../../../contracts/workspace.js'
import type { TextKey } from '../i18n/index.js'
import markUrl from '../assets/cord-mark.svg'
import { call } from '../lib/api.js'
import { useDismiss } from '../lib/dismiss.js'
import { actualEffort } from '../lib/effort.js'
import { explain } from '../lib/errors.js'
import { queuedChars } from '../lib/limit.js'
import { engineName, modelLabel, useStore, useT, type T } from '../lib/store.js'
import { AgentLogo } from './AgentLogo.js'
import { Composer, optionLabel } from './Composer.js'
import { dateLabel } from './DatePicker.js'
import { EditDialog } from './EditDialog.js'
import { PaneToggle } from './Frame.js'
import { EditIcon, FileIcon } from './icons.js'
import { Timeline } from './Timeline.js'
import { recordRows, type RecordView } from './Summary.js'
import { UserFace } from './UserFace.js'
import { STATUS_TONE } from './WorkspaceList.js'

const TABS = ['chat', 'outputs', 'info'] as const

export function whenLabel(t: T, at: number, now = Date.now()): string {
  const d = new Date(at)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000)
  if (diff === 0) return t('time.today', { hm })
  if (diff === 1) return t('time.yesterday', { hm })
  return t('time.date', { date: t('date.short', { m: d.getMonth() + 1, d: d.getDate(), w: t(`week.${d.getDay()}` as TextKey) }), hm })
}

export function SessionPane() {
  const t = useT()
  const session = useStore((s) => s.session)
  const view = useStore((s) => s.sessionView)
  const tab = useStore((s) => s.sessionTab)
  const editing = useStore((s) => s.editing)
  const workspaces = useStore((s) => s.workspaces)
  const found = findItem(workspaces, session?.workItemId)
  const width = useStore((s) => s.panes.right)
  useStore((s) => s.caps)
  if (!session || !view || !found) return null
  const { item } = found
  const config = view.conversation.config
  const ai = engineName(t, config.engine)
  const tone = STATUS_TONE[item.status]

  return (
    <aside className="pane pane-right session" style={{ flexBasis: width }} aria-label={t('session.label')}>
      <header className="s-head">
        <div className="s-title-row">
          <Members engine={config.engine} />
          <div className="s-title">
            <span className="name">{item.title}</span>{' '}
            <span className="s-status" style={{ background: tone.bg, color: tone.fg }}>
              {t(`status.${item.status}`)}
            </span>
          </div>
          <span className="fix">
            <button className="s-edit h-white" onClick={() => useStore.getState().set({ editing: item.id, editEntry: 'session' })}>
              <EditIcon />
              {t('session.edit')}
            </button>
            <PaneToggle side="right" />
          </span>
        </div>
        <div className="s-tabs" role="tablist" aria-label={t('session.tabs')}>
          {TABS.map((x) => (
            <button key={x} role="tab" aria-selected={tab === x} className={tab === x ? 'on' : ''} onClick={() => useStore.getState().set({ sessionTab: x })}>
              {t(`session.tab.${x}`)}
            </button>
          ))}
          <span className="engine">{t('session.engineModel', { engine: ai, model: modelName(config.engine, config.model) })}</span>
        </div>
      </header>
      {tab === 'chat' && <ChatTab key={item.id} workItemId={item.id} />}
      {tab === 'outputs' && <OutputsTab item={item} artifacts={view.artifacts} />}
      {tab === 'info' && <InfoTab item={item} items={found.view.items} workspaceId={found.view.workspace.id} artifacts={view.artifacts} />}
      {editing === item.id && <EditDialog item={item} workspace={found.view} onClose={() => useStore.getState().set({ editing: null })} />}
    </aside>
  )
}

function Members({ engine }: { engine: WorkItem['engine'] }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useDismiss(box, open, () => setOpen(false))
  const ai = engineName(t, engine)
  const you = (
    <span className="face-you">
      <UserFace small />
    </span>
  )
  const assistant = (
    <span className="face-assistant">
      <img src={markUrl} alt="" />
    </span>
  )
  const agent = <AgentLogo engine={engine} className="face-agent" />
  const rows = [
    { face: you, name: t('left.you'), role: t('session.youRole') },
    { face: assistant, name: t('left.assistant'), role: t('session.assistantRole') },
    { face: agent, name: ai, role: t('session.agentRole', { engine: ai }) }
  ]
  return (
    <div ref={box}>
      <button className="s-faces h-plain" aria-haspopup="dialog" aria-expanded={open} aria-label={t('session.members')} style={{ background: open ? 'var(--selected)' : undefined }} onClick={() => setOpen(!open)}>
        {you}
        {assistant}
        {agent}
      </button>
      {open && (
        <div className="menu s-members" role="dialog" aria-label={t('session.members')}>
          {rows.map((r) => (
            <div key={r.name} className="row">
              {r.face}
              <span className="texts">
                <span className="n">{r.name}</span>
                <span className="d">{r.role}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function findItem(workspaces: WorkspaceView[], id: string | undefined) {
  for (const w of workspaces) {
    const item = w.items.find((i) => i.id === id)
    if (item) return { item, view: w }
  }
  return null
}

function modelName(engine: WorkItem['engine'], model: string): string {
  return modelLabel(useStore.getState(), engine, model)
}

function ChatTab({ workItemId }: { workItemId: string }) {
  const t = useT()
  const view = useStore((s) => s.sessionView)
  const [error, setError] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  })
  const opened = !!view
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const watch = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [opened])

  async function act(action: () => Promise<unknown>): Promise<boolean> {
    setError(null)
    try {
      await action()
      return true
    } catch (e) {
      setError(explain(t, e))
      return false
    }
  }

  if (!view) return null
  const conversationId = view.conversation.id
  return (
    <>
      <div
        className="s-messages"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        <Timeline view={view} act={act} variant="session" />
      </div>
      <Composer
        key={conversationId}
        variant="session"
        conversation={view.conversation}
        workItemId={workItemId}
        onSend={(text, refs) => {
          stick.current = true
          return act(() => call('message.send', { conversationId, text, refs }))
        }}
        error={error}
        setError={setError}
        queuedChars={queuedChars(view)}
        quick={
          view.runs.at(-1)?.status === 'stopped' ? (
            <button className="h-white" onClick={() => void act(() => call('message.send', { conversationId, text: t('run.continue') }))}>
              {t('run.continue')}
            </button>
          ) : undefined
        }
      />
    </>
  )
}

export function sizeLabel(t: T, size: number | null): string {
  if (size === null) return t('outputs.missing')
  if (size < 1024 * 1024) return t('outputs.kb', { n: Math.max(1, Math.round(size / 1024)) })
  return t('outputs.mb', { n: (size / 1024 / 1024).toFixed(1) })
}

function OutputsTab({ item, artifacts }: { item: WorkItem; artifacts: Artifact[] }) {
  const t = useT()
  const [rows, setRows] = useState<{ artifact: Artifact; size: number | null }[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const stamp = artifacts.map((a) => `${a.id}:${a.updatedAt}`).join(',')

  useEffect(() => {
    let live = true
    void call('artifact.list', { workItemId: item.id }).then(
      (list) => live && setRows(list),
      (e: unknown) => {
        if (!live) return
        setRows((cur) => cur ?? [])
        setNote(explain(t, e))
      }
    )
    return () => {
      live = false
    }
  }, [item.id, stamp])

  const run = async (kind: 'open' | 'reveal', a: Artifact) => {
    try {
      await call(kind === 'open' ? 'artifact.open' : 'artifact.reveal', { workItemId: item.id, artifactId: a.id })
      setNote(t(kind === 'open' ? 'outputs.opened' : 'outputs.revealed', { name: a.name }))
    } catch (e) {
      setNote(explain(t, e))
    }
  }

  if (!rows) return <div className="s-body" />
  return (
    <div className="s-body outputs">
      {rows.map(({ artifact: a, size }) => (
        <div key={a.id} className="out-row">
          <FileIcon />
          <span className="texts">
            <span className="name">{a.name}</span>
            <span className="meta">{t('outputs.meta', { size: sizeLabel(t, size), when: whenLabel(t, a.updatedAt) })}</span>
          </span>
          <button className="btn-xs h-white" disabled={size === null} onClick={() => void run('open', a)}>
            {t('outputs.open')}
          </button>
          <button className="btn-xs h-white" disabled={size === null} onClick={() => void run('reveal', a)}>
            {t('outputs.reveal')}
          </button>
        </div>
      ))}
      {note && (
        <div role="status" className="file-note">
          {note}
        </div>
      )}
      {rows.length === 0 && !note && <div className="out-empty">{t('outputs.empty')}</div>}
    </div>
  )
}

function actorName(t: T, actor: Activity['actor']): string {
  if (actor === 'user') return t('left.you')
  if (actor === 'assistant') return t('left.assistant')
  return engineName(t, actor)
}

function InfoTab({ item, items, workspaceId, artifacts }: { item: WorkItem; items: WorkItem[]; workspaceId: string; artifacts: Artifact[] }) {
  const t = useT()
  const caps = useStore((s) => s.caps)
  const tick = useStore((s) => s.tick)
  const [acts, setActs] = useState<RecordView[]>([])
  const stamp = `${item.title}|${item.status}|${item.engine}|${item.model}|${item.priority}|${item.start}|${item.due}|${item.description}|${item.dependsOn.join()}|${artifacts.length}`

  useEffect(() => {
    let live = true
    void call('workspace.records', { workspaceId }).then(
      (r) => live && setActs(recordRows(r.activity, r.progress).filter((a) => a.workItemId === item.id).reverse()),
      () => {}
    )
    return () => {
      live = false
    }
  }, [workspaceId, item.id, stamp, tick])

  const model = modelName(item.engine, item.model)
  const effort = actualEffort(caps[item.engine], item.model, item.effort)
  const deps = item.dependsOn.map((id) => items.find((i) => i.id === id)?.title).filter(Boolean)
  const fields: [string, string][] = [
    [t('info.status'), t(`status.${item.status}`)],
    [t('info.agent'), t('info.agentValue', { engine: engineName(t, item.engine), model }) + (effort ? t('info.agentEffort', { effort: optionLabel(t, 'effort', effort, effort) }) : '')],
    [t('info.priority'), t(`priority.${item.priority}`)],
    [t('info.start'), item.start ? dateLabel(t, item.start) : t('cfg.noDue')],
    [t('info.due'), item.due ? dateLabel(t, item.due) : t('cfg.noDue')],
    [t('info.deps'), deps.length ? deps.join(t('cfg.listSep')) : t('edit.noDeps')],
    [t('info.outputs'), artifacts.length ? artifacts.map((a) => a.name).join(t('cfg.listSep')) : t('info.noOutputs')],
    [t('info.created'), t('info.createdValue', { when: whenLabel(t, item.createdAt) })]
  ]
  return (
    <div className="s-body info">
      <div className="desc-row">
        <div className="desc">
          <span className="k">{t('info.description')}</span>
          <div className="v">{item.description || t('info.noDescription')}</div>
        </div>
        <button className="btn-sm h-white s-edit-inline" onClick={() => useStore.getState().set({ editing: item.id, editEntry: 'info' })}>
          <EditIcon />
          {t('session.edit')}
        </button>
      </div>
      <dl className="fields">
        {fields.map(([k, v]) => (
          <div key={k} className="field">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="acts">
        <h3>{t('info.activity')}</h3>
        {acts.map((a) => (
          <div key={a.id} className="act">
            <strong>{actorName(t, a.actor)}</strong> {a.wrote ? t('records.wrote', { text: a.text }) : a.text}
            <span className="time">{whenLabel(t, a.createdAt)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
