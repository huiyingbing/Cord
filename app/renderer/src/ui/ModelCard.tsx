import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { EngineId } from '../../../../contracts/engine.js'
import { usePopover } from '../lib/dismiss.js'
import { cardSpot, pickerNote, type CardSpot } from '../lib/picker.js'
import { quotaShort } from '../lib/quota.js'
import { ENGINES, engineName, modelLabel, useStore, useT } from '../lib/store.js'
import { ChevronIcon } from './icons.js'

interface Choice {
  engine: EngineId
  model: string
}

interface CardProps {
  value: Choice
  tab: EngineId
  onTab(engine: EngineId): void
  onPick(model: string): void
  listRef?: React.RefObject<HTMLDivElement | null>
  listHeight?: number
}

export function AgentModels({ value, tab, onTab, onPick, listRef, listHeight }: CardProps) {
  const t = useT()
  const engines = useStore((s) => s.engines)
  const quota = useStore((s) => s.quota)
  const caps = useStore((s) => s.caps[tab])
  const loadCaps = useStore((s) => s.loadCaps)
  const state = engines?.find((e) => e.engine === tab)
  const note = pickerNote(t, state, caps)

  useEffect(() => {
    if (caps === undefined) void loadCaps(tab)
  }, [tab, caps, loadCaps])
  const again = caps === null && !!state?.loggedIn
  useEffect(() => {
    if (again) void loadCaps(tab)
  }, [tab])

  return (
    <>
      <div className="seg" role="tablist" aria-label={t('picker.engines')}>
        {ENGINES.map((engine) => (
          <button key={engine} type="button" role="tab" aria-selected={engine === tab} className={engine === tab ? 'on' : ''} onClick={() => onTab(engine)}>
            {engineName(t, engine)}
            <span className="left"> · {quotaShort(t, engines?.find((e) => e.engine === engine), quota[engine])}</span>
          </button>
        ))}
      </div>
      {note !== null ? (
        <div className="picker-note">{note}</div>
      ) : (
        <div key={tab} className="model-list" role="listbox" aria-label={t('picker.models')} ref={listRef} style={{ maxHeight: listHeight }}>
          {caps!.models.map((m) => {
            const on = tab === value.engine && m.id === value.model
            return (
              <button key={m.id} type="button" role="option" aria-selected={on} className={`h-plain ${on ? 'on' : ''}`} onClick={() => onPick(m.id)}>
                <span className="texts">
                  <span className="name">{m.label}</span>
                  {m.description && <span className="desc">{m.description}</span>}
                </span>
                <span aria-hidden="true">{on ? '✓' : ''}</span>
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}

export function ModelField({ value, label, onPick }: { value: Choice; label: string; onPick(next: Choice): void }) {
  const t = useT()
  const ref = useRef<HTMLButtonElement>(null)
  const [spot, setSpot] = useState<CardSpot | null>(null)
  const close = useCallback(() => setSpot(null), [])
  const name = useStore((s) => modelLabel(s, value.engine, value.model))
  const text = t('info.agentValue', { engine: engineName(t, value.engine), model: name })

  function toggle() {
    const r = ref.current?.getBoundingClientRect()
    setSpot(spot || !r ? null : cardSpot(r, { width: window.innerWidth, height: window.innerHeight }))
  }
  return (
    <>
      <button ref={ref} type="button" className="due-field model-field h-white" aria-label={t('picker.field', { label, value: text })} aria-haspopup="dialog" aria-expanded={!!spot} onClick={toggle}>
        <span>{text}</span>
        <ChevronIcon />
      </button>
      {spot &&
        createPortal(
          <ModelPopover
            spot={spot}
            value={value}
            anchor={ref}
            onPick={(next) => {
              close()
              if (next.engine !== value.engine || next.model !== value.model) onPick(next)
              ref.current?.focus()
            }}
            onClose={close}
          />,
          document.body
        )}
    </>
  )
}

interface PopoverProps {
  spot: CardSpot
  value: Choice
  anchor: React.RefObject<HTMLButtonElement | null>
  onPick(next: Choice): void
  onClose(): void
}

function ModelPopover({ spot, value, anchor, onPick, onClose }: PopoverProps) {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState(value.engine)
  usePopover(anchor, box, onClose)
  const listed = useStore((s) => !!s.caps[tab]?.models.length)
  useLayoutEffect(() => {
    if (tab !== value.engine) return
    const on = box.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ?? box.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    on?.scrollIntoView({ block: 'nearest' })
    on?.focus({ preventScroll: true })
  }, [tab, listed])
  return (
    <div ref={box} className="menu menu-model" role="dialog" aria-label={t('picker.label')} style={{ left: spot.left, top: spot.top, bottom: spot.bottom }}>
      <AgentModels value={value} tab={tab} onTab={setTab} onPick={(model) => onPick({ engine: tab, model })} listHeight={spot.list} />
    </div>
  )
}
