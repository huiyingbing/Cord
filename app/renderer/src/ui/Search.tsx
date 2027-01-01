import { useEffect, useRef, useState } from 'react'
import type { SearchHit, SearchResult } from '../../../../contracts/search.js'
import type { TextKey } from '../i18n/index.js'
import { SEARCH_MAX } from '../../../shared/limits.js'
import { stripMarks } from '../../../shared/markdown.js'
import { call } from '../lib/api.js'
import { dateLabel, whenLabel } from '../lib/dates.js'
import { explain } from '../lib/errors.js'
import { wordsOf } from '../lib/found.js'
import { KEYS } from '../lib/keys.js'
import { actorName } from '../lib/labels.js'
import { once } from '../lib/live.js'
import { engineName, goAssistant, say, useChanges, useStore, useT } from '../lib/store.js'
import { SearchIcon } from './icons.js'

interface Row {
  key: string
  type: TextKey
  title: string
  sub: string
  hint?: string
  go(): void | Promise<void>
}
const RECENT = 14
const PAUSE = 150

export function SearchPage() {
  const t = useT()
  const query = useStore((s) => s.query)
  const changed = useChanges('workspace', 'work_item', 'conversation', 'message', 'run')
  const workspaces = useStore((s) => s.workspaces)
  const [result, setResult] = useState<(SearchResult & { query: string }) | null>(null)
  const [error, setError] = useState('')
  const [composing, setComposing] = useState(false)
  const wanted = useRef<string | null>(null)
  const [search] = useState(() =>
    once(async () => {
      const query = wanted.current ?? ''
      try {
        const found = await call('search.query', { query })
        setResult({ ...found, query })
        setError('')
      } catch (e) {
        setError(explain(say, e))
      }
    })
  )
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)

  useEffect(() => {
    if (composing || query === wanted.current) return
    const timer = setTimeout(
      () => {
        wanted.current = query
        void search()
      },
      wanted.current?.trim() ? PAUSE : 0
    )
    return () => clearTimeout(timer)
  }, [query, composing, search])
  useEffect(() => {
    if (wanted.current !== null) void search()
  }, [changed, search])

  const s = () => useStore.getState()
  const actions: Row[] = [
    { key: 'new', type: 'search.kind.action', title: t('search.new'), sub: t('search.new.sub'), hint: KEYS.new, go: goAssistant },
    { key: 'settings', type: 'search.kind.action', title: t('search.settings'), sub: t('search.settings.sub'), hint: KEYS.settings, go: () => s().openSettings('profile') },
    { key: 'instr', type: 'search.kind.action', title: t('search.instr'), sub: t('set.instr.desc'), hint: '', go: () => s().openSettings('instr') },
    { key: 'models', type: 'search.kind.action', title: t('search.models'), sub: t('search.models.sub'), hint: '', go: () => s().openSettings('models') }
  ]

  const row = (h: SearchHit): Row => {
    const base = { key: `${h.kind}:${h.id}`, title: h.title }
    if (h.kind === 'workspace') {
      const ws = workspaces.find((w) => w.workspace.id === h.id)
      const done = ws?.items.filter((i) => i.status === 'done').length ?? 0
      const due = ws?.workspace.deadline ? t('ws.due', { date: dateLabel(t, ws.workspace.deadline) }) : t('ws.dueNone')
      const sub = [t('search.wsDone', { done, total: ws?.items.length ?? 0 }), due]
      return { ...base, type: 'search.kind.workspace', sub: sub.filter(Boolean).join(' · '), go: () => s().set({ page: { kind: 'workspace', workspaceId: h.id } }) }
    }
    if (h.kind === 'work_item') {
      const item = workspaces.flatMap((w) => w.items).find((i) => i.id === h.id)
      const sub = item ? [engineName(t, item.engine), t(`status.${item.status}`), item.due ? t('ws.due', { date: dateLabel(t, item.due) }) : ''] : [h.workspaceName]
      return { ...base, type: 'search.kind.work_item', sub: sub.filter(Boolean).join(' · '), go: () => s().openSession(h.id) }
    }
    if (h.kind === 'artifact')
      return {
        ...base,
        type: 'search.kind.artifact',
        sub: `${h.workItemTitle} · ${whenLabel(t, h.updatedAt)}`,
        go: () => s().openSession(h.workItemId, 'outputs')
      }
    if (h.author !== 'user') base.title = stripMarks(h.title)
    const who = actorName(t, h.author === 'user' || h.workItemId ? h.author : 'assistant')
    const found = { conversationId: h.conversationId, messageId: h.id, words: wordsOf(result?.query ?? '') }
    if (h.workItemId === null) return { ...base, type: 'search.kind.main', sub: who, go: () => s().set({ page: { kind: 'assistant' }, found }) }
    const id = h.workItemId
    return { ...base, type: 'search.kind.message', sub: `${h.workItemTitle} · ${who}`, go: () => s().openSession(id, 'chat', found) }
  }

  const recent: SearchHit[] = [
    ...workspaces.filter((w) => !w.workspace.hidden).map((w): SearchHit => ({ kind: 'workspace', id: w.workspace.id, title: w.workspace.name })),
    ...workspaces
      .filter((w) => !w.workspace.hidden)
      .flatMap((w) => w.items.map((i): SearchHit => ({ kind: 'work_item', id: i.id, workspaceId: w.workspace.id, workspaceName: w.workspace.name, title: i.title })))
  ]
  const searching = words.length > 0
  const actionHits = actions.filter((a) => words.every((w) => `${a.title}${a.sub}`.toLowerCase().includes(w)))
  const hits = result?.hits ?? []
  const rows = searching ? [...actionHits, ...hits.map(row)] : [...actions.slice(0, 3), ...recent.map(row)].slice(0, RECENT)
  const total = actionHits.length + (result?.total ?? 0)
  const waiting = searching && !result?.query.trim() && result?.query !== query
  const caption = waiting ? '' : searching ? (total > rows.length ? t('search.foundTop', { n: total, shown: rows.length }) : t('search.found', { n: total })) : t(workspaces.length > 0 ? 'search.recent' : 'search.start')

  return (
    <section className="search-page" aria-label={t('left.search')}>
      <h1>{t('left.search')}</h1>
      <div className="search-box">
        <SearchIcon size={17} />
        <label htmlFor="search-input" className="sr">
          {t('search.label')}
        </label>
        <input
          id="search-input"
          autoFocus
          maxLength={SEARCH_MAX}
          value={query}
          onChange={(e) => s().set({ query: e.target.value })}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          placeholder={t('search.placeholder')}
        />
      </div>
      <div className="search-caption">
        <span style={{ flex: 1 }} role="status">
          {caption}
        </span>
        {result && <span>{t('search.indexed', result.indexed)}</span>}
      </div>
      {error && <div className="inline-error">{error}</div>}
      <div className="search-list">
        {rows.map((r) => (
          <button key={r.key} className="h-plain" onClick={() => void Promise.resolve(r.go()).catch((e: unknown) => setError(explain(t, e)))}>
            <span className="type">{t(r.type)}</span>
            <span className="texts">
              <span className="name">{r.title}</span>
              <span className="sub">{r.sub}</span>
            </span>
            <span className="hint" aria-hidden="true">
              {r.hint ?? '›'}
            </span>
          </button>
        ))}
        {rows.length === 0 && result?.query === query && <div className="none">{t('search.none')}</div>}
      </div>
    </section>
  )
}
