import { dateLabel } from '../lib/dates.js'
import { STATUS_TONE } from '../lib/labels.js'
import { shownItem, tildePath, useStore, useT, WS_TABS } from '../lib/store.js'
import { EditDialog } from './EditDialog.js'
import { CenterBar } from './Frame.js'
import { Summary } from './Summary.js'
import { Board, CalendarView, Gantt, ListView } from './Views.js'

export function WorkspacePage({ workspaceId }: { workspaceId: string }) {
  const t = useT()
  const home = useStore((s) => s.home)
  const view = useStore((s) => s.workspaces.find((w) => w.workspace.id === workspaceId))
  const tab = useStore((s) => s.wsTab)
  const editing = useStore((s) => s.editing)
  const sessionItem = useStore(shownItem)
  if (!view) return null
  const { workspace, items } = view
  const done = items.filter((i) => i.status === 'done').length
  const delivered = workspace.status === 'delivered'
  const tone = STATUS_TONE[delivered ? 'done' : 'in_progress']
  return (
    <>
    <CenterBar>
      <h1>{workspace.name}</h1>
      <span className="fix">
        <span className="badge" style={{ background: tone.bg, color: tone.fg }}>
          {t(delivered ? 'ws.delivered' : 'ws.active')}
        </span>
      </span>
    </CenterBar>
    <section className="ws-page" aria-label={t('ws.page')}>
      <div className="ws-head">
        {workspace.goal && <div className="goal">{workspace.goal}</div>}
        <div className="chips">
          <span>{workspace.deadline ? t('ws.due', { date: dateLabel(t, workspace.deadline) }) : t('ws.dueNone')}</span>
          <span>{t('ws.done', { done, total: items.length })}</span>
          {workspace.format && <span>{t('ws.deliver', { value: workspace.format })}</span>}
          <span>{t('ws.folder', { path: tildePath(home, workspace.folder) })}</span>
        </div>
        <div className="tabs" role="tablist" aria-label={t('ws.views')}>
          {WS_TABS.map((name) => (
            <button
              key={name}
              role="tab"
              aria-selected={name === tab}
              className={name === tab ? 'on' : ''}
              onClick={() => useStore.getState().set({ wsTab: name })}
            >
              {t(`view.${name}`)}
            </button>
          ))}
        </div>
      </div>
      {tab === 'summary' && <Summary workspaceId={workspace.id} items={items} delivered={delivered} />}
      {tab === 'board' && <Board key={workspace.id} items={items} />}
      {tab === 'timeline' && <Gantt items={items} />}
      {tab === 'calendar' && <CalendarView items={items} />}
      {tab === 'list' && <ListView key={workspace.id} workspaceId={workspace.id} items={items} />}
      {editing && editing !== sessionItem && items.some((i) => i.id === editing) && (
        <EditDialog item={items.find((i) => i.id === editing)!} workspace={view} onClose={() => useStore.getState().set({ editing: null })} />
      )}
    </section>
    </>
  )
}
