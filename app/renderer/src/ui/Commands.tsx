import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RunningCommand } from '../../../../contracts/engine.js'
import { call } from '../lib/api.js'
import { cardSide, commandsLine, lasted } from '../lib/commands.js'
import { useDismiss } from '../lib/dismiss.js'
import { useT } from '../lib/store.js'
import type { Act } from '../lib/talk.js'
import { ChevronIcon } from './icons.js'

const EVERY = 1000

export function Commands({ list, act }: { list: RunningCommand[]; act: Act }) {
  const t = useT()
  const [open, setOpen] = useState<ReturnType<typeof cardSide> | null>(null)
  const [shown, setShown] = useState<string[]>([])
  const box = useRef<HTMLDivElement>(null)
  useDismiss(box, !!open, () => setOpen(null))
  const none = list.length === 0
  useEffect(() => {
    if (none) setOpen(null)
  }, [none])
  if (none) return null

  const toggle = () => {
    const pane = box.current?.parentElement?.getBoundingClientRect()
    if (open || !pane) return setOpen(null)
    setShown(list.length === 1 ? [list[0]!.id] : [])
    setOpen(cardSide(pane, box.current!.getBoundingClientRect()))
  }
  return (
    <div className="cmds" ref={box}>
      <button className="line" aria-haspopup="dialog" aria-expanded={!!open} onClick={toggle}>
        {commandsLine(t, list)}
      </button>
      {open && (
        <div className={`menu ${open.side}`} role="dialog" aria-label={t('cmd.label')} style={{ maxHeight: open.height }}>
          {list.map((c) => (
            <CommandRow key={c.id} command={c} open={shown.includes(c.id)} toggle={() => setShown((now) => (now.includes(c.id) ? now.filter((id) => id !== c.id) : [...now, c.id]))} act={act} />
          ))}
        </div>
      )}
    </div>
  )
}

function CommandRow({ command: c, open, toggle, act }: { command: RunningCommand; open: boolean; toggle(): void; act: Act }) {
  const t = useT()
  const [now, setNow] = useState(Date.now)
  const [stopping, setStopping] = useState(false)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), EVERY)
    return () => clearInterval(timer)
  }, [])
  const name = c.name ?? c.command
  const stop = () => {
    setStopping(true)
    void act(() => call('command.stop', { id: c.id })).then((ok) => ok || setStopping(false))
  }
  return (
    <div className="cmd">
      <div className="top">
        <button aria-expanded={open} onClick={toggle}>
          <ChevronIcon right={!open} />
          <span className="name">{name}</span>
          <span className="time">{lasted(t, now - c.startedAt)}</span>
        </button>
        <button className="stop h-white" aria-label={t('cmd.stop', { name })} disabled={stopping} onClick={stop}>
          {t('run.stop')}
        </button>
      </div>
      {open && (
        <>
          {c.name && <div className="code">$ {c.command}</div>}
          <Output id={c.id} />
        </>
      )}
    </div>
  )
}

function Output({ id }: { id: string }) {
  const t = useT()
  const [text, setText] = useState<string | null>()
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      const now = await call('command.output', { id }).catch(() => null)
      if (!live) return
      setText((before) => now ?? before ?? null)
      timer = setTimeout(() => void read(), EVERY)
    }
    void read()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id])
  useLayoutEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])
  const onScroll = ({ currentTarget: el }: React.UIEvent<HTMLDivElement>) => {
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20
  }
  return (
    <div className="code out" ref={box} onScroll={onScroll}>
      {text === undefined ? ' ' : text || t('cmd.empty')}
    </div>
  )
}
