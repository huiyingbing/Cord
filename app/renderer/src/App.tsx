import { useEffect } from 'react'
import { quotaStale } from './lib/quota.js'
import { goAssistant, goSearch, shownItem, useStore, useT } from './lib/store.js'
import { Chat } from './ui/Chat.js'
import { ConfigCardHost } from './ui/ConfigCard.js'
import { LeftPane } from './ui/LeftPane.js'
import { DataBroken } from './ui/DataPage.js'
import { CenterBar, PaneGap } from './ui/Frame.js'
import { EnginesStep, Onboarding } from './ui/Onboarding.js'
import { SessionPane } from './ui/SessionPane.js'
import { SearchPage } from './ui/Search.js'
import { SettingsPage } from './ui/Settings.js'
import { StartFailed } from './ui/Trouble.js'
import { WorkspacePage } from './ui/WorkspacePage.js'

function useCoreEvents() {
  useEffect(() => {
    let frame = 0
    let runEnded = false
    const off = window.cord.on((event) => {
      const store = useStore.getState()
      if (event.type === 'core') {
        if (event.entity === 'run') runEnded = true
        if (frame) return
        frame = requestAnimationFrame(() => {
          frame = 0
          const s = useStore.getState()
          const runs = () => [...(useStore.getState().view?.runs ?? []), ...(useStore.getState().sessionView?.runs ?? [])]
          const before = new Set(runs().filter((r) => r.status === 'running' || r.status === 'stopping').map((r) => r.id))
          s.set({ tick: s.tick + 1 })
          void s.refreshWorkspaces()
          void Promise.all([s.refreshView(), s.refreshSession()]).then(() => {
            if (runEnded && runs().some((r) => before.has(r.id) && r.status !== 'running' && r.status !== 'stopping')) void useStore.getState().refreshQuota()
            runEnded = false
          })
        })
      } else if (event.type === 'engines') {
        void store.detect()
      } else if (event.type === 'login') {
        const now = Date.now()
        store.set({
          loginFailed: { ...store.loginFailed, [event.engine]: !event.ok },
          caps: { ...store.caps, [event.engine]: undefined },
          ...(event.ok ? { loginAt: { ...store.loginAt, [event.engine]: now }, quotaAt: { ...store.quotaAt, [event.engine]: now } } : {})
        })
        void store.recheck()
      }
    })
    return () => {
      off()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
}

function useQuotaReset(ready: boolean) {
  useEffect(() => {
    if (!ready) return
    let last = 0
    const timer = setInterval(() => {
      const now = Date.now()
      if (now - last < 10 * 60_000 || !quotaStale(useStore.getState().quota, now)) return
      last = now
      void useStore.getState().refreshQuota()
    }, 30_000)
    return () => clearInterval(timer)
  }, [ready])
}

function useShortcuts(ready: boolean) {
  useEffect(() => {
    if (!ready) return
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const s = useStore.getState()
      if (s.card || s.editing || document.querySelector('[aria-modal="true"]')) return
      if (e.key === 'k') goSearch()
      else if (e.key === '1' || e.key === 'n') goAssistant()
      else if (e.key === ',') s.openSettings('profile')
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ready])
}

export function App() {
  const t = useT()
  const settings = useStore((s) => s.settings)
  const conversation = useStore((s) => s.conversation)
  const noConversation = useStore((s) => s.noConversation)
  const page = useStore((s) => s.page)
  const dataError = useStore((s) => s.dataError)
  const startError = useStore((s) => s.startError)
  const left = useStore((s) => s.panes.leftOpen || s.page.kind === 'settings')
  const right = useStore((s) => !!shownItem(s))
  useCoreEvents()
  useShortcuts(!!settings?.onboardingDone)
  useQuotaReset(!!settings?.onboardingDone)

  useEffect(() => {
    void useStore.getState().init()
  }, [])

  if (dataError) return <DataBroken kind={dataError} />
  if (startError) return <StartFailed text={startError} />
  if (!settings) return null
  if (!settings.onboardingDone) return <Onboarding />

  return (
    <div className="shell">
      {left && <LeftPane />}
      {left && <PaneGap side="left" />}
      <main className="pane pane-center">
        {page.kind !== 'workspace' && <CenterBar />}
        {page.kind === 'settings' ? (
          <SettingsPage tab={page.tab} />
        ) : page.kind === 'search' ? (
          <SearchPage />
        ) : page.kind === 'workspace' ? (
          <WorkspacePage workspaceId={page.workspaceId} />
        ) : noConversation ? (
          <div className="onb in-pane">
            <div className="onb-inner">
              <div className="inline-error">{t('main.unavailable')}</div>
              <EnginesStep
                nextLabel={t('common.back')}
                onNext={() => {
                  if (!conversation) void useStore.getState().openAssistant()
                }}
              />
            </div>
          </div>
        ) : (
          <Chat />
        )}
      </main>
      {right && <PaneGap side="right" />}
      {right && <SessionPane />}
      <ConfigCardHost />
    </div>
  )
}

