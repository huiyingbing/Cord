import type { TextKey } from '../i18n/index.js'
import type { T } from './store.js'

export function parseDate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}

export function toValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function dateLabel(t: T, value: string): string {
  const date = parseDate(value)
  return t('date.short', { m: date.getMonth() + 1, d: date.getDate(), w: t(`week.${date.getDay()}` as TextKey) })
}

export function monthTitle(t: T, month: Date): string {
  return t('date.month', { y: month.getFullYear(), m: month.getMonth() + 1, name: t(`month.${month.getMonth()}` as TextKey) })
}

export interface DayCell {
  value: string
  day: number
  inMonth: boolean
}

export function monthCells(month: Date, rows?: number): DayCell[] {
  const y = month.getFullYear()
  const m = month.getMonth()
  const lead = (new Date(y, m, 1).getDay() + 6) % 7
  const days = new Date(y, m + 1, 0).getDate()
  const count = (rows ?? Math.ceil((lead + days) / 7)) * 7
  const cells: DayCell[] = []
  for (let i = 0; i < count; i++) {
    const date = new Date(y, m, 1 - lead + i)
    cells.push({ value: toValue(date), day: date.getDate(), inMonth: date.getMonth() === m })
  }
  return cells
}

export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const

export function whenLabel(t: T, at: number, now = Date.now()): string {
  const d = new Date(at)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000)
  if (diff === 0) return t('time.today', { hm })
  if (diff === 1) return t('time.yesterday', { hm })
  return t('time.date', { date: t('date.short', { m: d.getMonth() + 1, d: d.getDate(), w: t(`week.${d.getDay()}` as TextKey) }), hm })
}
