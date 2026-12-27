import { memo, useLayoutEffect, useRef, useState } from 'react'
import type { TextKey } from '../i18n/index.js'
import lockupUrl from '../assets/cord-lockup.svg'
import markUrl from '../assets/cord-mark.svg'
import { useDismiss } from '../lib/dismiss.js'
import { KEYS } from '../lib/keys.js'
import { useNow } from '../lib/now.js'
import { quotaRow } from '../lib/quota.js'
import { assistantNews, assistantWaiting, ENGINES, goSearch, openMain, useStore, useT, type SettingsTab } from '../lib/store.js'
import { AgentLogo } from './AgentLogo.js'
import { Lights, PaneToggle } from './Frame.js'
import { GearIcon, SearchIcon } from './icons.js'
import { SettingsNav } from './Settings.js'
import { UserFace } from './UserFace.js'
import { NewsDot, WaitingTag, WorkspaceList } from './WorkspaceList.js'

let scrolled = 0

export function LeftPane() {
  const t = useT()
  const width = useStore((s) => s.panes.left)
  return (
    <aside className="pane pane-left" style={{ flexBasis: width }} aria-label={t('left.label')}>
      <LeftBody />
    </aside>
  )
}

const LeftBody = memo(function LeftBody() {
  const page = useStore((s) => s.page)
  const inSettings = page.kind === 'settings'
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = inSettings ? 0 : scrolled
  }, [inSettings])
  return (
    <>
      <div className="pane-bar left">
        <Lights />
        {!inSettings && <PaneToggle side="left" />}
      </div>
      <div
        className="left-scroll"
        ref={listRef}
        onScroll={(e) => {
          if (!inSettings) scrolled = e.currentTarget.scrollTop
        }}
      >
        <div className="left-body">{page.kind === 'settings' ? <SettingsNav tab={page.tab} /> : <MainNav />}</div>
        <Me />
      </div>
    </>
  )
})

function MainNav() {
  const t = useT()
  const engines = useStore((s) => s.engines)
  const quota = useStore((s) => s.quota)
  const now = useNow()
  const onAssistant = useStore((s) => s.page.kind === 'assistant')
  const onSearch = useStore((s) => s.page.kind === 'search')
  const unread = useStore(assistantNews)
  const waiting = useStore(assistantWaiting)
  return (
    <>
      <div className="left-logo">
        <img src={lockupUrl} alt="cord" />
        <button className="search-btn h-white" style={{ background: onSearch ? 'var(--selected)' : undefined }} onClick={goSearch}>
          <SearchIcon />
          <span style={{ flex: 1 }}>{t('left.search')}</span>
          <span className="kbd">{KEYS.search}</span>
        </button>
      </div>
        <div className="group">
          <div className="group-title">{t('left.pinned')}</div>
          <button className="row-assistant h-plain" style={{ background: onAssistant ? undefined : 'transparent' }} onClick={openMain}>
            <img src={markUrl} alt="" />
            <span style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
              <span className="name">{t('left.assistant')}</span>
              <span className="sub">{t('left.assistantSub')}</span>
            </span>
            {unread && <NewsDot />}
            {waiting && <WaitingTag />}
          </button>
        </div>
        <WorkspaceList />
        <button className="quota-box h-plain" onClick={() => useStore.getState().openSettings('models')}>
          <span className="title">{t('left.engines')}</span>
          {ENGINES.map((engine) => {
            const row = quotaRow(t, engines?.find((e) => e.engine === engine), quota[engine], now)
            return (
              <span key={engine} className="quota-row">
                <AgentLogo engine={engine} className="agent-logo" />
                <span className="texts">
                  <span className="head">
                    <span>
                      <span className="name">{t(engine === 'codex' ? 'engine.codex' : 'engine.claude_code.short')}</span>
                      {row.plan && <span> · {row.plan}</span>}
                    </span>
                    {row.reset && <span className="small">{row.reset}</span>}
                  </span>
                  {row.note !== null ? (
                    <span>{row.note}</span>
                  ) : (
                    <span className="bars">
                      {row.bars.map((b) => (
                        <span key={b.kind} className="one">
                          <span className="small">{t(`quota.bar.${b.kind}`)}</span>
                          <span className="track" aria-hidden="true">
                            <span style={{ width: `${b.pct}%` }} />
                          </span>
                          <span className="pct">{b.pct}%</span>
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </span>
            )
          })}
        </button>
    </>
  )
}

const MENU: { label: TextKey; tab: SettingsTab; key?: string }[] = [
  { label: 'set.profile', tab: 'profile' },
  { label: 'set.instr', tab: 'instr' },
  { label: 'set.models', tab: 'models' },
  { label: 'left.settings', tab: 'profile', key: KEYS.settings },
  { label: 'left.about', tab: 'about' }
]

function Me() {
  const t = useT()
  const openSettings = useStore((s) => s.openSettings)
  const onSettings = useStore((s) => s.page.kind === 'settings')
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, () => setOpen(false))
  const name = useStore((s) => s.settings?.userName ?? '')
  const who = (
    <>
      <span className="avatar-me" aria-hidden="true">
        <UserFace />
      </span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <span className="name">{name || t('left.you')}</span>
        <span className="sub">{t('left.youSub')}</span>
      </span>
    </>
  )
  return (
    <div className="me" ref={ref}>
      {open && (
        <div className="me-menu" role="menu" aria-label={t('left.menu')}>
          <div className="me-btn head">{who}</div>
          {MENU.map((m) => (
            <button
              key={m.label}
              role="menuitem"
              className="h-plain"
              onClick={() => {
                setOpen(false)
                openSettings(m.tab)
              }}
            >
              <span style={{ flex: 1 }}>{t(m.label)}</span>
              {m.key && <span className="key">{m.key}</span>}
            </button>
          ))}
        </div>
      )}
      <button className="me-btn h-plain" style={{ background: open ? 'var(--selected)' : undefined }} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {who}
      </button>
      <button className="icon-btn h-plain" style={{ background: onSettings ? 'var(--selected)' : undefined }} aria-label={t('left.settings')} onClick={() => openSettings('profile')}>
        <GearIcon />
      </button>
    </div>
  )
}
