import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import type { WorkItemStatus } from '../../../../contracts/status.js'
import type { WorkItem } from '../../../../contracts/workspace.js'
import { call } from '../lib/api.js'
import { useAllCaps } from '../lib/caps.js'
import { dateLabel, monthCells, monthTitle, parseDate, toValue, WEEK_ORDER } from '../lib/dates.js'
import { startDrag } from '../lib/drag.js'
import { STATUS_TONE, STATUSES } from '../lib/labels.js'
import { engineName, openItem, useChanges, useModelLabel, useStore, useT, type T } from '../lib/store.js'
import { Chevron } from './DatePicker.js'
import { EditIcon } from './icons.js'

const DOT: Record<WorkItemStatus, string> = { todo: 'var(--ink)', in_progress: 'var(--progress)', done: 'var(--ok)' }

function useAgentLine(): (item: WorkItem) => string {
  const t = useT()
  useAllCaps()
  const modelName = useModelLabel()
  return (item) => t('session.engineModel', { engine: engineName(t, item.engine), model: modelName(item.engine, item.model) })
}

function depNames(t: T, item: WorkItem, items: WorkItem[]): string {
  const names = item.dependsOn.map((id) => items.find((i) => i.id === id)?.title).filter((n): n is string => !!n)
  return names.length ? names.join(t('view.sep')) : t('view.none')
}

function todayValue(): string {
  return toValue(new Date())
}

function span(item: WorkItem): [string, string] | null {
  if (item.start && item.due) return [item.start, item.due]
  const one = item.start ?? item.due
  return one ? [one, one] : null
}

export function Board({ items }: { items: WorkItem[] }) {
  const t = useT()
  const agentLine = useAgentLine()
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<WorkItemStatus | null>(null)
  const [error, setError] = useState<string | null>(null)

  const drop = (status: WorkItemStatus) => (e: DragEvent) => {
    e.preventDefault()
    const item = items.find((i) => i.id === dragging)
    setOver(null)
    setDragging(null)
    if (!item || item.status === status) return
    setError(null)
    useStore.getState().setStatus(item.id, status, 'board').catch(() => setError(t('view.moveFailed')))
  }

  return (
    <div className="view">
      <div className="board">
        {STATUSES.map((status) => {
          const col = items.filter((i) => i.status === status)
          return (
            <section
              key={status}
              className={over === status ? 'col over' : 'col'}
              aria-label={t(`status.${status}`)}
              onDragOver={(e) => {
                if (!dragging) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (over !== status) setOver(status)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null)
              }}
              onDrop={drop(status)}
            >
              <div className="col-head">
                <span className="dot" style={{ background: DOT[status] }} />
                <span className="name">{t(`status.${status}`)}</span>
                <span className="count">{col.length}</span>
              </div>
              {col.map((item) => (
                <article
                  key={item.id}
                  className={dragging === item.id ? 'card dragging' : 'card'}
                  draggable
                  onDragStart={(e) => {
                    startDrag(e, () => {
                      setDragging(null)
                      setOver(null)
                    })
                    setDragging(item.id)
                  }}
                >
                  <button className="title" onClick={() => openItem(item.id)}>
                    {item.title}
                  </button>
                  <div className="meta">{agentLine(item)}</div>
                  <div className="meta">
                    {item.due
                      ? t('view.cardDue', { date: dateLabel(t, item.due), priority: t(`priority.${item.priority}`) })
                      : t('view.cardPriority', { priority: t(`priority.${item.priority}`) })}
                  </div>
                </article>
              ))}
            </section>
          )
        })}
      </div>
      {error && <p className="view-err">{error}</p>}
    </div>
  )
}

const COL = 44
const NAME = 180

export function Gantt({ items }: { items: WorkItem[] }) {
  const t = useT()
  const scroller = useRef<HTMLDivElement>(null)
  const today = todayValue()
  const days = useMemo(() => {
    const values = [today, ...items.flatMap((i) => [i.start, i.due]).filter((v): v is string => !!v)].sort()
    const first = parseDate(values[0]!)
    const last = parseDate(values[values.length - 1]!)
    const from = new Date(first.getFullYear(), first.getMonth(), first.getDate() - 14)
    from.setDate(from.getDate() - ((from.getDay() + 6) % 7))
    const to = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 28)
    to.setDate(to.getDate() + (6 - ((to.getDay() + 6) % 7)))
    const out: Date[] = []
    for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) out.push(new Date(d))
    return out
  }, [items, today])
  const values = days.map(toValue)
  const todayIndex = values.indexOf(today)

  const toToday = () => {
    if (scroller.current) scroller.current.scrollLeft = Math.max(0, (todayIndex - 2) * COL)
  }
  useLayoutEffect(toToday, [todayIndex])

  const months: { key: string; start: number; count: number; date: Date }[] = []
  days.forEach((d, i) => {
    const last = months[months.length - 1]
    if (last && last.date.getMonth() === d.getMonth() && last.date.getFullYear() === d.getFullYear()) last.count++
    else months.push({ key: values[i]!, start: i, count: 1, date: new Date(d.getFullYear(), d.getMonth(), 1) })
  })
  const width = days.length * COL

  return (
    <div className="view">
      <div className="gantt">
        <div className="gantt-bar">
          <button className="btn-sm h-white" onClick={toToday}>
            {t('dp.today')}
          </button>
        </div>
        <div className="gantt-body" ref={scroller}>
          <div className="gantt-grid" style={{ width: NAME + width, '--day': `${COL}px`, '--name': `${NAME}px` } as CSSProperties}>
            <div className="g-head">
              <div className="g-name g-corner">{t('view.colItem')}</div>
              <div className="g-days" style={{ width }}>
                <div className="g-months">
                  {months.map((m) => (
                    <div key={m.key} className="g-month" style={{ width: m.count * COL }}>
                      <span>{monthTitle(t, m.date)}</span>
                    </div>
                  ))}
                </div>
                <div className="g-dates">
                  {days.map((d, i) => (
                    <div key={values[i]} className={values[i] === today ? 'g-date today' : 'g-date'}>
                      <span className="w">{t(`weekShort.${d.getDay()}` as 'weekShort.0')}</span>
                      <span className="d">{d.getDate()}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            {items.map((item) => {
              const s = span(item)
              const from = s ? values.indexOf(s[0]) : -1
              const to = s ? values.indexOf(s[1]) : -1
              const tone = STATUS_TONE[item.status]
              return (
                <div key={item.id} className="g-row">
                  <div className="g-name">
                    <button className="title" onClick={() => openItem(item.id)}>
                      {item.title}
                    </button>
                    <span className="deps">{t('view.deps', { names: depNames(t, item, items) })}</span>
                  </div>
                  <div className="g-track" style={{ width }}>
                    {todayIndex >= 0 && <div className="g-today" style={{ left: todayIndex * COL, width: COL }} />}
                    {s && from >= 0 && to >= 0 ? (
                      <button
                        className="g-span"
                        style={{ left: from * COL + 4, width: (to - from + 1) * COL - 8, background: tone.bg }}
                        aria-label={t('view.bar', { title: item.title, status: t(`status.${item.status}`) })}
                        onClick={() => openItem(item.id)}
                      />
                    ) : (
                      todayIndex >= 0 && (
                        <span className="g-none" style={{ left: todayIndex * COL + 6 }}>
                          {t('view.noDates')}
                        </span>
                      )
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}

export function CalendarView({ items }: { items: WorkItem[] }) {
  const t = useT()
  const language = useStore((s) => s.language)
  const today = todayValue()
  const thisMonth = () => {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), 1)
  }
  const [month, setMonth] = useState(thisMonth)
  const shift = (by: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + by, 1))
  const cells = monthCells(month)
  const spans = items.map((item) => ({ item, s: span(item) })).filter((x): x is { item: WorkItem; s: [string, string] } => !!x.s)

  return (
    <div className="view">
      <div className="cal">
        <div className="cal-head">
          <h3>{monthTitle(t, month)}</h3>
          <div className="cal-nav">
            <button className="icon-btn h-plain" aria-label={t('dp.prev')} onClick={() => shift(-1)}>
              <Chevron d="M10 3.5 5.5 8l4.5 4.5" />
            </button>
            <button className="btn-sm h-white" onClick={() => setMonth(thisMonth())}>
              {t('dp.today')}
            </button>
            <button className="icon-btn h-plain" aria-label={t('dp.next')} onClick={() => shift(1)}>
              <Chevron d="M6 3.5 10.5 8 6 12.5" />
            </button>
          </div>
        </div>
        <div className="cal-week" aria-hidden="true">
          {WEEK_ORDER.map((w) => (
            <span key={w}>{t(`weekShort.${w}` as 'weekShort.0')}</span>
          ))}
        </div>
        <div className="cal-days" lang={language === 'en' ? 'en' : undefined}>
          {cells.map((c) => (
            <div key={c.value} className={c.inMonth ? 'cal-day' : 'cal-day other'}>
              <span className={c.value === today ? 'num today' : 'num'} aria-label={dateLabel(t, c.value)}>
                {c.day}
              </span>
              {spans
                .filter(({ s }) => s[0] <= c.value && c.value <= s[1])
                .map(({ item }) => {
                  const tone = STATUS_TONE[item.status]
                  return (
                    <button key={item.id} className="cal-item" style={{ background: tone.bg, color: tone.fg }} onClick={() => openItem(item.id)}>
                      {item.title}
                    </button>
                  )
                })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function ListView({ workspaceId, items }: { workspaceId: string; items: WorkItem[] }) {
  const t = useT()
  const agentLine = useAgentLine()
  const changed = useChanges('conversation', 'work_item', 'workspace')
  const [outputs, setOutputs] = useState<Record<string, string[]> | null>(null)
  useEffect(() => {
    let live = true
    void call('artifact.names', { workspaceId }).then((names) => live && setOutputs(names), () => {})
    return () => {
      live = false
    }
  }, [workspaceId, changed])

  const dash = '—'
  return (
    <div className="view">
      <div className="list-wrap">
        <table className="wi-list">
          <thead>
            <tr>
              <th>{t('view.colItem')}</th>
              <th>{t('info.agent')}</th>
              <th>{t('info.status')}</th>
              <th>{t('info.start')}</th>
              <th>{t('info.due')}</th>
              <th>{t('info.deps')}</th>
              <th>{t('info.priority')}</th>
              <th>{t('info.outputs')}</th>
              <th>
                <span className="sr">{t('view.edit')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const tone = STATUS_TONE[item.status]
              const files = outputs?.[item.id] ?? []
              return (
                <tr key={item.id}>
                  <td>
                    <button className="title" onClick={() => openItem(item.id)}>
                      {item.title}
                    </button>
                  </td>
                  <td>{agentLine(item)}</td>
                  <td>
                    <span className="tag" style={{ background: tone.bg, color: tone.fg }}>
                      {t(`status.${item.status}`)}
                    </span>
                  </td>
                  <td>{item.start ? dateLabel(t, item.start) : dash}</td>
                  <td>{item.due ? dateLabel(t, item.due) : dash}</td>
                  <td>{depNames(t, item, items)}</td>
                  <td>{t(`priority.${item.priority}`)}</td>
                  <td>{files.length ? files.join(t('view.sep')) : outputs && dash}</td>
                  <td>
                    <button
                      className="edit h-white"
                      aria-label={t('view.editLabel', { title: item.title })}
                      onClick={() => useStore.getState().set({ editing: item.id, editEntry: 'list' })}
                    >
                      <EditIcon />
                      {t('view.edit')}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
