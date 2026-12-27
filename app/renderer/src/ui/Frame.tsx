import { useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { dragPane } from '../lib/panes.js'
import { leftNews, sessionNews, shownItem, useStore, useT } from '../lib/store.js'
import { SideIcon } from './icons.js'

export function PaneToggle({ side }: { side: 'left' | 'right' }) {
  const t = useT()
  const open = useStore((s) => (side === 'left' ? s.panes.leftOpen : !!shownItem(s)))
  const news = useStore(side === 'left' ? leftNews : sessionNews) && !open
  return (
    <button
      className="pane-toggle h-plain"
      aria-label={t(`pane.${side}.${open ? 'close' : news ? 'openNews' : 'open'}`)}
      onClick={() => (side === 'left' ? useStore.getState().toggleLeft() : useStore.getState().toggleSession())}
    >
      <SideIcon side={side} />
      {news && <span className="news" aria-hidden="true" />}
    </button>
  )
}

export function Lights() {
  return useStore((s) => s.fullScreen) ? null : <span className="lights" aria-hidden="true" />
}

export function CenterBar({ children }: { children?: ReactNode }) {
  const inSettings = useStore((s) => s.page.kind === 'settings')
  const leftClosed = useStore((s) => !s.panes.leftOpen) && !inSettings
  const rightClosed = useStore((s) => !!s.session && !s.sessionOpen) && !inSettings
  const error = useStore((s) => s.leftError)
  return (
    <>
      <div className={`pane-bar center${leftClosed ? ' left-closed' : ''}${rightClosed ? ' right-closed' : ''}`}>
        {leftClosed && (
          <span className="fix">
            <Lights />
            <PaneToggle side="left" />
          </span>
        )}
        <div className="grow">{children}</div>
        {rightClosed && (
          <span className="fix">
            <PaneToggle side="right" />
          </span>
        )}
      </div>
      {leftClosed && error && (
        <div className="inline-error bar-error" role="alert">
          {error}
        </div>
      )}
    </>
  )
}

export function PaneGap({ side }: { side: 'left' | 'right' }) {
  const [dragging, setDragging] = useState(false)
  const from = useRef<{ x: number; width: number; left: number; right: number } | null>(null)

  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    const shell = e.currentTarget.parentElement!
    const wide = (pane: string) => shell.querySelector<HTMLElement>(`:scope > .${pane}`)?.offsetWidth ?? 0
    from.current = { x: e.clientX, width: shell.clientWidth, left: wide('pane-left'), right: wide('pane-right') }
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (from.current) useStore.getState().setPanes({ [side]: dragPane(side, e.clientX - from.current.x, from.current) }, false)
  }
  function up() {
    if (!from.current) return
    from.current = null
    setDragging(false)
    useStore.getState().setPanes({})
  }
  return (
    <div className={`pane-gap${dragging ? ' drag' : ''}`} aria-hidden="true" onPointerDown={down} onPointerMove={move} onPointerUp={up} onLostPointerCapture={up}>
      <span />
    </div>
  )
}
