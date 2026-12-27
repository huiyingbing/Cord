import { useRef, useState, type DragEvent, type ReactNode } from 'react'
import type { MovePlace, WorkItem, WorkspaceView } from '../../../../contracts/workspace.js'
import { call } from '../lib/api.js'
import { useDismiss } from '../lib/dismiss.js'
import { placeAt, startDrag } from '../lib/drag.js'
import { STATUS_TONE } from '../lib/labels.js'
import { moved } from '../lib/order.js'
import { attempt, itemNews, itemRunning, itemWaiting, openItem, shownItem, useStore, useT } from '../lib/store.js'
import { ConfirmDialog } from './ConfirmDialog.js'
import { ChevronIcon, MoreIcon, PinIcon, PlusIcon, Spinner } from './icons.js'

interface Dragged {
  kind: 'workspace' | 'item'
  id: string
  list: string[]
}
interface Line {
  id: string
  place: MovePlace
}
interface Drag {
  now: Dragged | null
  line: Line | null
  start(e: DragEvent<HTMLElement>, dragged: Dragged, name: { text: string; dot?: string }): void
  over(kind: Dragged['kind'], id: string, place: MovePlace): void
}

function useOrder() {
  const [now, setNow] = useState<Dragged | null>(null)
  const [line, setLine] = useState<Line | null>(null)
  const clear = () => {
    setNow(null)
    setLine(null)
  }
  const drag: Drag = {
    now,
    line,
    start(e, dragged, name) {
      startDrag(e, clear, name)
      setNow(dragged)
    },
    over(kind, id, place) {
      if (!now) return
      const next = now.kind === kind && moved(now.list, now.id, id, place) ? { id, place } : null
      if (next?.id !== line?.id || next?.place !== line?.place) setLine(next)
    }
  }
  function drop() {
    if (!now || !line) return
    const { kind, id } = now
    attempt(() => useStore.getState().move(kind, id, line.id, line.place))
  }
  return { drag, drop, leave: () => setLine(null) }
}

export function WorkspaceList() {
  const t = useT()
  const { drag, drop, leave } = useOrder()
  const workspaces = useStore((s) => s.workspaces)
  const error = useStore((s) => s.leftError)
  const showHidden = useStore((s) => s.showHidden)
  const shown = workspaces.filter((w) => !w.workspace.hidden)
  const hidden = workspaces.filter((w) => w.workspace.hidden)
  const adding = useStore((s) => s.card?.kind === 'new')

  return (
    <div
      className="group"
      onDrop={drop}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) leave()
      }}
    >
      <div className="group-title ws-title">
        <span>{t('left.workspaces')}</span>
        <button
          className="ws-add h-plain"
          aria-label={t('ws.new')}
          aria-haspopup="dialog"
          style={{ background: adding ? 'var(--todo)' : undefined }}
          onClick={() => useStore.getState().set({ card: { kind: 'new' } })}
        >
          <PlusIcon size={16} />
        </button>
      </div>
      {shown.map((w) => (
        <WorkspaceRow key={w.workspace.id} view={w} peers={shown.filter((x) => x.workspace.pinned === w.workspace.pinned).map((x) => x.workspace.id)} drag={drag} />
      ))}
      {hidden.length > 0 && (
        <>
          <button className="hidden-toggle h-plain" aria-expanded={showHidden} onClick={() => useStore.getState().set({ showHidden: !showHidden })}>
            {t('ws.hiddenCount', { count: hidden.length })}
          </button>
          {showHidden &&
            hidden.map((w) => (
              <div key={w.workspace.id} className="hidden-row">
                <span className="name">{w.workspace.name}</span>
                <button className="h-white" onClick={() => attempt(() => call('workspace.setHidden', { workspaceId: w.workspace.id, hidden: false }))}>
                  {t('ws.unhide')}
                </button>
              </div>
            ))}
        </>
      )}
      {error && (
        <div className="inline-error left-error" role="alert">
          {error}
        </div>
      )}
      {workspaces.length === 0 && <div className="empty-note">{t('left.noWorkspace')}</div>}
    </div>
  )
}

export function NewsDot() {
  const t = useT()
  return <span className="dot-new" role="img" aria-label={t('left.newsDot')} />
}

export function WaitingTag() {
  const t = useT()
  return <span className="chip warn">{t('left.waiting')}</span>
}

function ItemLabel({ item }: { item: WorkItem }) {
  const t = useT()
  const running = useStore((s) => itemRunning(s, item.id))
  const news = useStore((s) => itemNews(s, item.id))
  const waiting = useStore((s) => itemWaiting(s, item.id))
  const color = STATUS_TONE[item.status].fg
  return (
    <>
      {running ? <Spinner color={color} label={t('left.running')} /> : <span className="dot" style={{ background: color }} />}
      <span className="title">{item.title}</span>
      {news && <NewsDot />}
      {waiting ? <WaitingTag /> : <span className="status">{t(`status.${item.status}`)}</span>}
    </>
  )
}

function Slot({ id, drag, className, onDragOver, children }: { id: string; drag: Drag; className: string; onDragOver(e: DragEvent<HTMLElement>): void; children: ReactNode }) {
  const line = drag.line?.id === id ? ` line-${drag.line.place}` : ''
  return (
    <div className={`${className}${line}${drag.now?.id === id ? ' dragging' : ''}`} onDragOver={onDragOver}>
      {children}
    </div>
  )
}

function WorkspaceRow({ view, peers, drag }: { view: WorkspaceView; peers: string[]; drag: Drag }) {
  const t = useT()
  const { workspace, items } = view
  const openId = useStore(shownItem)
  const folded = useStore((s) => s.folded.includes(workspace.id))
  const here = useStore((s) => s.page.kind === 'workspace' && s.page.workspaceId === workspace.id && !shownItem(s))
  const selected = here || (folded && items.some((i) => i.id === openId))
  const news = useStore((s) => s.folded.includes(workspace.id) && items.some((i) => itemNews(s, i.id)))
  const waiting = useStore((s) => s.folded.includes(workspace.id) && items.some((i) => itemWaiting(s, i.id)))
  const [menu, setMenu] = useState(false)
  const [asking, setAsking] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const done = items.filter((i) => i.status === 'done').length
  const go = () => useStore.getState().set({ page: { kind: 'workspace', workspaceId: workspace.id } })

  useDismiss(menuRef, menu, () => setMenu(false))

  const pick = (action: () => void) => () => {
    setMenu(false)
    action()
  }
  const label = t('ws.menu.label', { name: workspace.name })
  const ids = items.map((i) => i.id)
  return (
    <>
      <Slot
        id={workspace.id}
        drag={drag}
        className="ws-block"
        onDragOver={(e) => {
          if (drag.now?.kind === 'workspace') drag.over('workspace', workspace.id, placeAt(e))
        }}
      >
        <div
          ref={menuRef}
          className={selected ? 'ws-row on' : 'ws-row'}
          draggable={!menu}
          onDragOver={() => {
            if (drag.now?.kind === 'item') drag.over('item', ids[0] ?? '', 'before')
          }}
          onDragStart={(e) => drag.start(e, { kind: 'workspace', id: workspace.id, list: peers }, { text: workspace.name })}
        >
          <button className="ws-fold" aria-label={t(folded ? 'ws.unfold' : 'ws.fold', { name: workspace.name })} aria-expanded={!folded} onClick={() => useStore.getState().toggleFold(workspace.id)}>
            <ChevronIcon right={folded} />
          </button>
          <button className="ws-main" onClick={go}>
            <span className="name">{workspace.name}</span>
            {workspace.pinned && <PinIcon label={t('ws.pinned')} />}
            {news && <NewsDot />}
            {waiting ? (
              <WaitingTag />
            ) : (
              <span className="progress">{workspace.status === 'delivered' ? t('ws.delivered') : t('ws.progress', { done, total: items.length })}</span>
            )}
          </button>
          <button
            className="ws-more"
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={menu}
            style={{ background: menu ? 'var(--todo)' : undefined }}
            onClick={() => setMenu(!menu)}
          >
            <MoreIcon />
          </button>
          {menu && (
            <div className="ws-menu" role="menu" aria-label={label}>
              <button role="menuitem" className="h-plain" onClick={pick(() => useStore.getState().set({ card: { kind: 'workspace', workspaceId: workspace.id } }))}>
                {t('ws.menu.settings')}
              </button>
              <button role="menuitem" className="h-plain" onClick={pick(() => attempt(() => call('workspace.setPinned', { workspaceId: workspace.id, pinned: !workspace.pinned })))}>
                {t(workspace.pinned ? 'ws.menu.unpin' : 'ws.menu.pin')}
              </button>
              <button role="menuitem" className="h-plain" onClick={pick(() => attempt(() => useStore.getState().hideWorkspace(workspace.id)))}>
                {t('ws.menu.hide')}
              </button>
              <button role="menuitem" className="h-plain danger" onClick={pick(() => setAsking(true))}>
                {t('ws.menu.delete')}
              </button>
            </div>
          )}
        </div>
        {!folded &&
          items.map((item) => (
            <Slot
              key={item.id}
              id={item.id}
              drag={drag}
              className="item-slot"
              onDragOver={(e) => {
                if (drag.now?.kind !== 'item') return
                e.stopPropagation()
                drag.over('item', item.id, placeAt(e))
              }}
            >
              <button
                className="item-row h-plain"
                aria-current={openId === item.id ? 'true' : undefined}
                style={{ background: openId === item.id ? 'var(--selected)' : undefined }}
                draggable
                onDragStart={(e) => {
                  e.stopPropagation()
                  drag.start(e, { kind: 'item', id: item.id, list: ids }, { text: item.title, dot: STATUS_TONE[item.status].fg })
                }}
                onClick={() => openItem(item.id)}
              >
                <ItemLabel item={item} />
              </button>
            </Slot>
          ))}
      </Slot>
      {asking && (
        <ConfirmDialog
          title={t('del.title', { name: workspace.name })}
          body={t('del.body', { count: items.length })}
          yes={t('del.yes')}
          danger
          onNo={() => setAsking(false)}
          onYes={async () => {
            await call('workspace.delete', { workspaceId: workspace.id })
            setAsking(false)
            await useStore.getState().refreshWorkspaces()
          }}
        />
      )}
    </>
  )
}
