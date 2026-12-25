import { localDate } from '../assistant/instructions.js'

export function dayDifference(from: number, to: string | number) {
  const start = localDate(new Date(from))
  const end = typeof to === 'string' ? to : localDate(new Date(to))
  return (Date.parse(end) - Date.parse(start)) / 86_400_000
}

export function localTime(at: number) {
  const date = new Date(at)
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0'))
  return localDate(date) + ' ' + time.join(':')
}

export function usageCutoff(now: number) {
  const date = new Date(now)
  const month = date.getMonth() - 3
  const last = new Date(date.getFullYear(), month + 1, 0).getDate()
  date.setMonth(month, Math.min(date.getDate(), last))
  return date.getTime()
}
