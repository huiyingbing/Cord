import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePopover } from '../lib/dismiss.js'
import { dateLabel, monthCells, monthTitle, parseDate, toValue, WEEK_ORDER } from '../lib/dates.js'
import { useT } from '../lib/store.js'

const HEIGHT = 318
const WIDTH = 252

interface Props {
  value: string | null
  label: string
  onChange(value: string | null): void
  kind?: 'start' | 'due'
}

export function DueField({ value, label, onChange, kind = 'due' }: Props) {
  const t = useT()
  const ref = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  const close = useCallback(() => setAt(null), [])

  function toggle() {
    if (at) return setAt(null)
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    const top = r.bottom + 4 + HEIGHT > window.innerHeight ? Math.max(8, r.top - 4 - HEIGHT) : r.bottom + 4
    setAt({ top: Math.round(top), left: Math.round(Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8))) })
  }

  return (
    <>
      <button ref={ref} type="button" className="due-field h-white" aria-label={label} aria-haspopup="dialog" aria-expanded={!!at} onClick={toggle}>
        <span>{value ? dateLabel(t, value) : t('cfg.noDue')}</span>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
          <rect x="2.5" y="3.5" width="11" height="10" rx="2" stroke="currentColor" strokeWidth="1.3" />
          <path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </button>
      {at &&
        createPortal(
          <DatePicker
            top={at.top}
            left={at.left}
            value={value}
            kind={kind}
            anchor={ref}
            onPick={(v) => {
              setAt(null)
              onChange(v)
              ref.current?.focus()
            }}
            onClose={close}
          />,
          document.body
        )}
    </>
  )
}

interface PickerProps {
  top: number
  left: number
  value: string | null
  kind: 'start' | 'due'
  anchor: React.RefObject<HTMLButtonElement | null>
  onPick(value: string | null): void
  onClose(): void
}

function DatePicker({ top, left, value, kind, anchor, onPick, onClose }: PickerProps) {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const today = toValue(new Date())
  const start = parseDate(value ?? today)
  const [month, setMonth] = useState(() => new Date(start.getFullYear(), start.getMonth(), 1))

  useLayoutEffect(() => {
    box.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"], button.today')?.focus()
  }, [])
  usePopover(anchor, box, onClose)

  const shift = (by: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + by, 1))

  return (
    <div ref={box} className="dp" role="dialog" aria-label={t(kind === 'start' ? 'dp.labelStart' : 'dp.label')} style={{ top, left }}>
      <div className="dp-head">
        <button type="button" className="h-plain" aria-label={t('dp.prev')} onClick={() => shift(-1)}>
          <Chevron d="M10 3.5 5.5 8l4.5 4.5" />
        </button>
        <span>{monthTitle(t, month)}</span>
        <button type="button" className="h-plain" aria-label={t('dp.next')} onClick={() => shift(1)}>
          <Chevron d="M6 3.5 10.5 8 6 12.5" />
        </button>
      </div>
      <div className="dp-week" aria-hidden="true">
        {WEEK_ORDER.map((w) => (
          <span key={w}>{t(`weekShort.${w}` as 'weekShort.0')}</span>
        ))}
      </div>
      <div className="dp-days">
        {monthCells(month, 6).map((c) => {
          const on = c.value === value
          const cls = ['h-plain', on ? 'on' : '', c.value === today ? 'today' : '', c.inMonth ? '' : 'other'].filter(Boolean).join(' ')
          return (
            <button key={c.value} type="button" className={cls} aria-label={dateLabel(t, c.value)} aria-pressed={on} onClick={() => onPick(c.value)}>
              {c.day}
            </button>
          )
        })}
      </div>
      <div className="dp-foot">
        <button type="button" className="h-plain" onClick={() => onPick(today)}>
          {t('dp.today')}
        </button>
        <button type="button" className="h-plain muted" onClick={() => onPick(null)}>
          {t(kind === 'start' ? 'dp.clearStart' : 'dp.clear')}
        </button>
      </div>
    </div>
  )
}

export function Chevron({ d }: { d: string }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path d={d} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
