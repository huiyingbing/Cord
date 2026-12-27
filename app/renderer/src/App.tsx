import { useEffect } from 'react'
import { pressed } from './lib/keys.js'
import { quotaStale } from './lib/quota.js'
import { goAssistant, goSearch, shownItem, useStore, useT } from './lib/store.js'
import { listen } from './lib/sync.js'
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
      const key = pressed(e)
      if (!key) return
      const s = useStore.getState()
      if (s.card || s.editing || document.querySelector('[aria-modal="true"]')) return
      if (key === 'search') goSearch()
      else if (key === 'settings') s.openSettings('profile')
      else goAssistant()
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ready])
}

export function App() {
  const t = useT()
  const onboarded = useStore((s) => s.settings?.onboardingDone)
  const noConversation = useStore((s) => s.noConversation)
  const page = useStore((s) => s.page)
  const dataError = useStore((s) => s.dataError)
  const startError = useStore((s) => s.startError)
  const left = useStore((s) => s.panes.leftOpen || s.page.kind === 'settings')
  const right = useStore((s) => !!shownItem(s))
  useEffect(listen, [])
  useShortcuts(!!onboarded)
  useQuotaReset(!!onboarded)

  useEffect(() => {
    void useStore.getState().init()
  }, [])

  if (dataError) return <DataBroken kind={dataError} />
  if (startError) return <StartFailed text={startError} />
  if (onboarded === undefined) return null
  if (!onboarded) return <Onboarding />

  return (
    <div className="shell">
      {left && <LeftPane />}
      {left && <PaneGap side="left" />}
      <main className="pane pane-center">
        {page.kind !== 'workspace' && <CenterBar />}
        {page.kind === 'settings' ? (
          <SettingsPage key={page.tab} tab={page.tab} />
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
                  const s = useStore.getState()
                  if (!s.conversation) void s.openAssistant()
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

