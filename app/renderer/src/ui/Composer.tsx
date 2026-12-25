import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { countChars, type Conversation, type ConversationConfig, type FileRef } from '../../../../contracts/conversation.js'
import type { EngineId, QuotaWindow } from '../../../../contracts/engine.js'
import type { TextKey } from '../i18n/index.js'
import { call } from '../lib/api.js'
import { approvalDesc, approvalLabel, actualApproval, approvalModes } from '../lib/approval.js'
import { explain } from '../lib/errors.js'
import { workEffort } from '../lib/defaults.js'
import { useDismiss } from '../lib/dismiss.js'
import { actualEffort, effortsOf, keepEffort } from '../lib/effort.js'
import { atWord, cutRefs, pasteRefs, putBack, recall, remember, shiftRefs, splitRefs, trimRefs, type Past } from '../lib/at.js'
import { limitHint } from '../lib/limit.js'
import { percentUsed } from '../lib/quota.js'
import { engineName, modelLabel, useStore, useT, type Draft, type T } from '../lib/store.js'
import { RefIcon, useFileTip } from './FileRefs.js'
import { ChevronIcon, CubeIcon, PlusIcon, SendIcon, ShieldIcon } from './icons.js'
import { AgentModels } from './ModelCard.js'

export function optionLabel(t: T, prefix: string, id: string, fallback: string): string {
  const text = t(`${prefix}.${id}` as TextKey)
  return text === undefined ? fallback : text
}

interface Props {
  conversation: Conversation
  onSend(text: string, refs: FileRef[]): Promise<boolean>
  error: string | null
  setError(error: string | null): void
  queuedChars: number
  quick?: React.ReactNode
  variant?: 'main' | 'session'
  workItemId?: string
}

const NO_DRAFT: Draft = { text: '', refs: [] }

let clip: (Draft & { workspaceId: string | undefined }) | null = null
const workspaceOf = (workItemId: string | undefined) => useStore.getState().workspaces.find((w) => w.items.some((i) => i.id === workItemId))?.workspace.id

type FolderFile = { name: string; path: string; output: string | null; dir: string }
export function Composer({ conversation, onSend, error, setError, queuedChars, quick, variant = 'main', workItemId }: Props) {
  const session = variant === 'session'
  const t = useT()
  const { text, refs } = useStore((s) => s.drafts[conversation.id]) ?? NO_DRAFT
  const draft = () => useStore.getState().drafts[conversation.id] ?? NO_DRAFT
  const chars = useMemo(() => countChars(text), [text])
  const over = limitHint(t, chars, queuedChars, session)
  const setDraft = (change: Partial<Draft>) => useStore.getState().setDraft(conversation.id, change)
  const [menu, setMenu] = useState<'approval' | 'picker' | null>(null)
  const caps = useStore((s) => s.caps)
  const workspaceName = useStore((s) => s.workspaces.filter((w) => !w.workspace.hidden).sort((a, b) => b.workspace.createdAt - a.workspace.createdAt)[0]?.workspace.name)
  const loadCaps = useStore((s) => s.loadCaps)
  const config = conversation.config
  const current = caps[config.engine]
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [at, setAt] = useState<{ start: number; end: number; query: string } | null>(null)
  const [files, setFiles] = useState<FolderFile[] | null>(null)
  const [filesError, setFilesError] = useState<string | null>(null)
  const [hi, setHi] = useState(0)
  const shut = useRef<number | null>(null)
  const atListRef = useRef<HTMLDivElement>(null)
  const choosing = useRef<FileRef | null>(null)
  const past = useRef<Past>({ list: refs.length > 0 ? [{ text, refs }] : [], at: 0 })
  const layer = useRef<HTMLDivElement>(null)
  const { show: showTip, hide: hideTip, tip } = useFileTip()
  const hits = at && files ? files.filter((f) => f.name.toLowerCase().includes(at.query.toLowerCase())).slice(0, 50) : []

  useEffect(() => {
    if (caps[config.engine] === undefined) void loadCaps(config.engine)
  }, [config.engine, caps, loadCaps])

  const atOpen = !!at
  useEffect(() => {
    if (!atOpen || !workItemId) return
    let live = true
    call('workspace.files', { workItemId })
      .then((list) => {
        if (!live) return
        setFilesError(null)
        setFiles(list)
      })
      .catch((e) => {
        if (!live) return
        setFilesError(explain(t, e))
        setFiles([])
      })
    return () => {
      live = false
    }
  }, [atOpen, workItemId])
  useEffect(() => {
    atListRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [hi])

  useDismiss(boxRef, !!menu, () => setMenu(null))
  useEffect(() => {
    if (!atOpen) return
    const close = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setAt(null)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [atOpen])

  useEffect(() => {
    const el = inputRef.current
    el?.focus()
    el?.setSelectionRange(el.value.length, el.value.length)
  }, [])

  async function update(patch: Partial<ConversationConfig>) {
    setError(null)
    try {
      await call('conversation.updateConfig', { conversationId: conversation.id, patch })
      await (session ? useStore.getState().refreshSession() : useStore.getState().refreshView())
    } catch (e) {
      setError(explain(t, e))
    }
  }

  async function send() {
    const value = text.trim()
    if (!value || over) return
    const sending = trimRefs(text, refs)
    setDraft(NO_DRAFT)
    setAt(null)
    hideTip()
    shut.current = null
    if (await onSend(sending.text, sending.refs)) return
    const by = draft().text ? sending.text.length + 1 : 0
    setDraft(putBack(sending, draft()))
    setAt((now) => now && { ...now, start: now.start + by, end: now.end + by })
  }

  function edit(value: string, caret: number, how = '', composing = false) {
    const old = draft()
    const added = choosing.current
    choosing.current = null
    const history = how.startsWith('history')
    const now =
      (history && recall(past.current, old.text, value, how === 'historyUndo' ? -1 : 1)) ||
      (clip && clip.workspaceId === workspaceOf(workItemId) && (how === 'insertFromPaste' || how === 'insertFromDrop')
        ? pasteRefs(old.refs, old.text, value, caret, clip)
        : [...shiftRefs(old.refs, old.text, value, caret, composing), ...(added ? [added] : [])].sort((a, b) => a.start - b.start))
    if (!history && !composing) remember(past.current, old, { text: value, refs: now })
    setDraft({ text: value, refs: now })
    hideTip()
    setMoved({ caret })
    if (!workItemId) return
    openAt(atWord(value, caret, now))
  }

  function openAt(word: ReturnType<typeof atWord>) {
    if (!word) shut.current = null
    const next = word && word.start !== shut.current ? word : null
    if (next && (!at || next.query !== at.query)) setHi(0)
    if (next && !at) setFiles(null)
    setAt(next)
  }

  function choose(f: FolderFile) {
    const el = inputRef.current
    if (!at || !el) return
    choosing.current = { start: at.start, end: at.start + f.name.length + 1, path: f.path }
    el.focus()
    el.setSelectionRange(at.start, at.end)
    document.execCommand('insertText', false, '@' + f.name + ' ')
    setAt(null)
  }

  const take = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const { selectionStart: from, selectionEnd: to, value } = e.currentTarget
    clip = { text: value.slice(from, to), refs: cutRefs(refs, from, to), workspaceId: workspaceOf(workItemId) }
  }

  const [moved, setMoved] = useState<{ caret: number } | null>(null)
  useLayoutEffect(() => {
    const box = layer.current?.parentElement?.parentElement
    const line = moved && layer.current && caretLine(layer.current, moved.caret)
    if (!box || !line) return
    const { top, bottom } = box.getBoundingClientRect()
    if (line.bottom + 7 > bottom) box.scrollTop += line.bottom + 7 - bottom
    else if (line.top - 10 < top) box.scrollTop += line.top - 10 - top
  }, [moved])

  const tipUnder = ({ clientX: x, clientY: y }: React.MouseEvent) => {
    const hit = (el: Element) => [...el.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
    const name = [...layer.current!.querySelectorAll<HTMLElement>('.ref')].find(hit)
    if (name) showTip(name, name.dataset.path!, x)
    else hideTip()
  }

  const modeLabel = approvalLabel(t, config.engine, config.approvalMode)
  const modelName = useStore((s) => modelLabel(s, config.engine, config.model))
  const effort = actualEffort(current, config.model, config.effort)
  const effortLabel = effort && optionLabel(t, 'effort', effort, effort)

  const keyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (at && !composing) {
      if (e.key === 'Escape') {
        e.preventDefault()
        shut.current = at.start
        return setAt(null)
      }
      if (hits.length > 0) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          return setHi((hi + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length)
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault()
          return choose(hits[Math.min(hi, hits.length - 1)]!)
        }
      }
    }
    if (e.key === 'Backspace' && !composing && !e.metaKey && !e.altKey && !e.ctrlKey) {
      const el = e.currentTarget
      const ref = el.selectionStart === el.selectionEnd && refs.find((r) => r.end === el.selectionEnd)
      if (ref) el.setSelectionRange(ref.start, ref.end)
      return
    }
    if (e.key !== 'Enter' || e.shiftKey || composing) return
    e.preventDefault()
    void send()
  }
  const approval = (
    <button
      className="bar-pick h-plain"
      aria-haspopup="menu"
      aria-expanded={menu === 'approval'}
      aria-label={session ? t('session.approvalLabel', { mode: modeLabel }) : undefined}
      onClick={() => setMenu(menu === 'approval' ? null : 'approval')}
    >
      <ShieldIcon />
      {modeLabel}
      <ChevronIcon />
    </button>
  )
  const approvalMenu = menu === 'approval' && (
    <ApprovalMenu
      engine={config.engine}
      value={config.approvalMode}
      session={session}
      onPick={(approvalMode) => {
        setMenu(null)
        void update({ approvalMode })
      }}
    />
  )
  const picker = (
    <button
      className="bar-pick agent h-plain"
      aria-haspopup="dialog"
      aria-expanded={menu === 'picker'}
      aria-label={t(session ? 'session.agentLabel' : 'main.agentLabel', { engine: engineName(t, config.engine), model: modelName }) + (effortLabel ? t('picker.effortLabel', { effort: effortLabel }) : '')}
      onClick={() => setMenu(menu === 'picker' ? null : 'picker')}
    >
      <CubeIcon />
      <span className="model">{modelName}</span>
      {effortLabel && <span className="effort">{effortLabel}</span>}
      <ChevronIcon />
    </button>
  )
  const sendButton = (
    <button className="send h-primary" aria-label={t('main.send')} disabled={!text.trim() || !!over} onClick={() => void send()}>
      <SendIcon />
    </button>
  )
  const pickerMenu = menu === 'picker' && (
    <Picker
      config={config}
      workItem={!!session}
      onPick={(patch) => {
        void update(patch)
      }}
    />
  )

  if (session)
    return (
      <div className="s-composer-wrap">
        {quick && <div className="quick">{quick}</div>}
        <div className="s-composer" ref={boxRef}>
          {at && files && (
            <div className="menu menu-at" role="listbox" aria-label={t('at.label')} ref={atListRef}>
              <span className="at-head">{t('at.head')}</span>
              {hits.map((f, i) => (
                <button
                  key={f.path}
                  role="option"
                  aria-selected={i === hi}
                  className={`h-plain ${i === hi ? 'on' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => choose(f)}
                >
                  <span className="texts">
                    <span className="name">{f.name}</span>
                    {(f.output || f.dir) && <span className="desc">{f.output ? t('at.output', { title: f.output }) : f.dir}</span>}
                  </span>
                </button>
              ))}
              {hits.length === 0 && <span className="at-none">{filesError ?? t(files.length === 0 ? 'at.empty' : 'at.none')}</span>}
            </div>
          )}
          <label htmlFor="sess-input" className="sr">
            {t('session.inputLabel')}
          </label>
          <div className="ref-scroll">
            <div className={`ref-box ${refs.length > 0 ? 'has' : ''}`} onMouseMove={(e) => refs.length > 0 && tipUnder(e)} onMouseLeave={hideTip}>
              <div aria-hidden="true" ref={layer} className="layer">
                {splitRefs(text || t('session.placeholder'), refs).map((part, i) =>
                  part.ref ? (
                    <span key={i} className="ref" data-path={part.ref.path}>
                      <RefIcon size={12} />
                      <span className="at">@</span>
                      <span className="name">{part.name}</span>
                    </span>
                  ) : (
                    part.text
                  )
                )}
                {'\u200b'}
              </div>
              <textarea
                id="sess-input"
                ref={inputRef}
                rows={1}
                value={text}
                placeholder={t('session.placeholder')}
                aria-autocomplete="list"
                aria-expanded={!!at && !!files}
                onInput={(e) => {
                  const { inputType, isComposing } = e.nativeEvent as InputEvent
                  edit(e.currentTarget.value, e.currentTarget.selectionEnd, inputType, isComposing)
                }}
                onCompositionEnd={(e) => edit(e.currentTarget.value, e.currentTarget.selectionEnd)}
                onSelect={(e) => at && !atWord(e.currentTarget.value, e.currentTarget.selectionStart, refs) && setAt(null)}
                onKeyDown={keyDown}
                onCopy={take}
                onCut={take}
                onDragStart={take}
              />
            </div>
          </div>
          {tip}
          <div className="composer-bar s-bar">
            <div className="picks">
              {approval}
              {picker}
            </div>
            {sendButton}
            {approvalMenu}
            {pickerMenu}
          </div>
        </div>
        {over && <div className="inline-error" role="status">{over}</div>}
        {error && <div className="inline-error">{error}</div>}
      </div>
    )

  return (
    <div className="composer-wrap">
      <div className="ctx-line">
        <span className="ctx-chip">{workspaceName ?? t('main.noWorkspace')}</span>
        <span className="hint">{approvalDesc(t, config.engine, config.approvalMode)}</span>
      </div>
      <div className="composer" ref={boxRef}>
        <label htmlFor="main-input" className="sr">
          {t('main.inputLabel')}
        </label>
        <textarea
          id="main-input"
          ref={inputRef}
          rows={2}
          value={text}
          placeholder={t('main.placeholder')}
          onChange={(e) => setDraft({ text: e.target.value })}
          onKeyDown={keyDown}
          style={{ height: Math.min(240, Math.max(2, text.split('\n').length) * 23 + 18) }}
        />
        <div className="composer-bar">
          <button className="bar-icon h-plain" aria-label={t('main.addFile')} disabled>
            <PlusIcon />
          </button>
          {approval}
          <div style={{ flex: 1 }} />
          {picker}
          {sendButton}
          {approvalMenu}
          {pickerMenu}
        </div>
      </div>
      {over && <div className="inline-error" role="status">{over}</div>}
      {error && <div className="inline-error">{error}</div>}
      {quick && <div className="quick">{quick}</div>}
    </div>
  )
}

function caretLine(layer: HTMLElement, offset: number): DOMRect | null {
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  let left = offset
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const { length } = node as Text
    if (left < length) {
      const range = document.createRange()
      range.setStart(node, left)
      range.setEnd(node, left + 1)
      return range.getClientRects()[0] ?? range.getBoundingClientRect()
    }
    left -= length
  }
  return null
}

function ApprovalMenu({ engine, value, session, onPick }: { engine: EngineId; value: string; session: boolean; onPick(id: string): void }) {
  const t = useT()
  const now = actualApproval(engine, value)
  return (
    <div className="menu menu-approval" role="menu" aria-label={t('approval.label')}>
      {approvalModes(engine).map((id) => (
        <button key={id} role="menuitemradio" aria-checked={id === now} className={`item h-plain ${id === now ? 'on' : ''}`} onClick={() => onPick(id)}>
          <span className="mark" aria-hidden="true">
            {id === now ? '●' : ''}
          </span>
          <span className="texts">
            <span className="name">{approvalLabel(t, engine, id)}</span>
            <span className="desc">{approvalDesc(t, engine, id)}</span>
          </span>
        </button>
      ))}
      <div className="menu-foot">{t(session ? 'approval.footerItem' : 'approval.footer', { engine: engineName(t, engine) })}</div>
    </div>
  )
}

function Picker({ config, workItem, onPick }: { config: ConversationConfig; workItem: boolean; onPick(patch: Partial<ConversationConfig>): void }) {
  const t = useT()
  const [tab, setTab] = useState<EngineId>(config.engine)
  const caps = useStore((s) => s.caps)
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = menuRef.current
    const list = listRef.current
    if (!menu || !list) return
    list.style.maxHeight = ''
    const over = (menu.closest('.pane')?.getBoundingClientRect().top ?? 0) - menu.getBoundingClientRect().top
    if (over > 0) list.style.maxHeight = `${Math.max(120, list.clientHeight - over)}px`
  })
  const quota = useStore((s) => s.quota)
  const tabCaps = caps[tab]

  const pickModel = (model: string) => {
    if (!tabCaps) return
    if (tab === config.engine) onPick({ model, effort: keepEffort(tabCaps, model, config.effort) })
    else onPick(workItem ? { engine: tab, model, effort: workEffort(tab, model, tabCaps) } : { engine: tab, model, effort: null, approvalMode: tabCaps.defaultApprovalMode })
  }
  const sameEngine = tab === config.engine
  const efforts = sameEngine ? effortsOf(tabCaps, config.model) : []
  const effort = actualEffort(tabCaps, config.model, config.effort)

  return (
    <div className="menu menu-picker" role="dialog" aria-label={t('picker.label')} ref={menuRef}>
      <AgentModels value={config} tab={tab} onTab={setTab} onPick={pickModel} listRef={listRef} />
      {efforts.length > 0 && (
        <div className="effort-row">
          <span className="label">{t('picker.effort')}</span>
          <div className="opts" role="group" aria-label={t('picker.effort')}>
            {efforts.map((e) => (
              <button key={e.id} aria-pressed={effort === e.id} className={`h-plain ${effort === e.id ? 'on' : ''}`} onClick={() => onPick({ effort: e.id })}>
                {optionLabel(t, 'effort', e.id, e.label)}
              </button>
            ))}
          </div>
        </div>
      )}
      {efforts.length > 0 && <div className="effort-note">{effortNote(t, tab, quota[tab])}</div>}
    </div>
  )
}

function effortNote(t: T, engine: EngineId, windows: QuotaWindow[] | null | 'loading' | undefined): string {
  const weekly = Array.isArray(windows) ? windows.find((w) => w.kind === 'weekly') : undefined
  return (weekly ? t('picker.effortUsed', { engine: engineName(t, engine), pct: percentUsed(weekly) }) : '') + t('picker.effortNote')
}
