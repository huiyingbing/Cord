import { type ConversationView, countChars, MAX_MESSAGE_CHARS } from '../../../../contracts/conversation.js'
import type { T } from './store.js'

const comma = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ',')

export const queuedChars = ({ messages }: Pick<ConversationView, 'messages'>): number =>
  messages.reduce((sum, m) => (m.author === 'user' && m.delivery === 'queued' ? sum + countChars(m.text) : sum), 0)

export function limitHint(t: T, n: number, queued: number, session: boolean): string | null {
  if (n === 0 || n + queued <= MAX_MESSAGE_CHARS) return null
  const max = comma(MAX_MESSAGE_CHARS)
  if (n <= MAX_MESSAGE_CHARS) return t('limit.queued', { max, n: comma(n + queued) })
  return t(session ? 'limit.session' : 'limit.main', { max, n: comma(n) })
}
