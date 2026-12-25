import { useEffect, useRef, useState } from 'react'
import { autoFolder, freeFolder, type PlanConfig, type PlanItem } from '../../../../contracts/workspace.js'
import { call } from '../lib/api.js'
import { isEscape, onBackdrop } from '../lib/dismiss.js'
import { explain, failKey } from '../lib/errors.js'
import { workDefault } from '../lib/defaults.js'
import { nameTaken } from '../lib/names.js'
import { firstReady } from '../lib/picker.js'
import { tidied } from '../lib/text.js'
import { attempt, ENGINES, tildePath, useStore, useT } from '../lib/store.js'
import { DueField, toValue } from './DatePicker.js'
import { CloseIcon } from './icons.js'
import { ModelField } from './ModelCard.js'

const PICK_FOLDER = '__pick__'
const folderPicked = new Set<string>()

export function ConfigCardHost() {
  const card = useStore((s) => s.card)
  const view = useStore((s) => s.view)
  const workspaces = useStore((s) => s.workspaces)
  const [config, setConfig] = useState<PlanConfig | null>(null)

  const plan = card?.kind === 'plan' ? view?.plans.find((p) => p.id === card.planId) : undefined
  const workspace = card?.kind === 'workspace' ? workspaces.find((w) => w.workspace.id === card.workspaceId) : undefined

  useEffect(() => {
    setConfig(null)
    if (card?.kind === 'workspace')
      attempt(() =>
        call('workspace.config', { workspaceId: card.workspaceId }).then(setConfig, (e: unknown) => {
          useStore.getState().set({ card: null })
          throw e
        })
      )
  }, [card?.kind === 'workspace' ? card.workspaceId : card?.kind === 'plan' ? card.planId : null])

  if (!card) return null
  const close = () => useStore.getState().set({ card: null })
  if (card.kind === 'new') return <NewWorkspaceCard onClose={close} />
  if (card.kind === 'plan') {
    if (!plan || plan.status === 'applied') return null
    const target = plan.workspaceId ? workspaces.find((w) => w.workspace.id === plan.workspaceId) : undefined
    const auto = !plan.workspaceId && !folderPicked.has(plan.id) && plan.draft.folder === plan.proposed.folder
    return (
      <ConfigCard
        key={plan.id}
        origin={plan.proposed}
        initial={auto ? { ...plan.draft, folder: freeFolder(plan.draft.folder, workspaces.map((w) => w.workspace.folder)) } : plan.draft}
        existing={target ? target.items.map((i) => i.id) : []}
        isNew={!plan.workspaceId}
        own={target && { id: target.workspace.id, name: target.workspace.name }}
        expired={plan.status === 'expired'}
        onDraft={(draft) => call('plan.saveDraft', { planId: plan.id, draft: auto && !folderPicked.has(plan.id) ? { ...draft, folder: plan.proposed.folder } : draft })}
        onFolderChosen={() => folderPicked.add(plan.id)}
        onSubmit={async (c) => {
          const result = await call('plan.apply', { planId: plan.id, config: c })
          useStore.getState().set({ card: null, page: { kind: 'workspace', workspaceId: result.workspace.id } })
          void useStore.getState().refreshWorkspaces()
        }}
        onClose={close}
      />
    )
  }
  if (!workspace || !config) return null
  return (
    <ConfigCard
      key={workspace.workspace.id}
      initial={config}
      existing={config.items.map((i) => i.key)}
      isNew={false}
      own={{ id: workspace.workspace.id, name: config.name }}
      onSubmit={async (c) => {
        await call('workspace.update', { workspaceId: workspace.workspace.id, config: c, base: config })
        close()
        void useStore.getState().refreshWorkspaces()
      }}
      onClose={close}
    />
  )
}

function NewWorkspaceCard({ onClose }: { onClose(): void }) {
  const caps = useStore((s) => s.caps)
  const engines = useStore((s) => s.engines)
  const defaultFolder = useStore((s) => s.settings?.defaultFolder ?? null)
  useEffect(() => {
    for (const engine of ENGINES) if (caps[engine] === undefined) void useStore.getState().loadCaps(engine)
  }, [caps])
  const ready = useRef(false)
  if (ENGINES.every((e) => caps[e] !== undefined)) ready.current = true
  if (!defaultFolder || !ready.current) return null
  const engine = firstReady(engines, caps)
  const initial: PlanConfig = {
    name: '',
    folder: defaultFolder,
    goal: '',
    deliverTo: '',
    format: '',
    items: [{ key: `new-${crypto.randomUUID()}`, title: '', description: '', engine, model: workDefault(engine, caps[engine]).model, start: toValue(new Date()), due: null, priority: 'medium', dependsOn: [] }]
  }
  return (
    <ConfigCard
      initial={initial}
      existing={[]}
      isNew
      folderBase={defaultFolder}
      onSubmit={async (c) => {
        const result = await call('workspace.create', { config: c })
        const store = useStore.getState()
        store.set({ card: null, sessionOpen: false, page: { kind: 'workspace', workspaceId: result.workspace.id } })
        void store.refreshWorkspaces()
      }}
      onClose={onClose}
    />
  )
}

interface Props {
  initial: PlanConfig
  origin?: PlanConfig
  existing: string[]
  isNew: boolean
  own?: { id: string; name: string }
  expired?: boolean
  onDraft?: (draft: PlanConfig) => Promise<unknown>
  folderBase?: string
  onFolderChosen?: () => void
  onSubmit(config: PlanConfig): Promise<void>
  onClose(): void
}

function ConfigCard({ initial: given, origin, existing, isNew, own, expired = false, onDraft, folderBase, onFolderChosen, onSubmit, onClose }: Props) {
  const t = useT()
  const [initial] = useState(given)
  const [base] = useState(origin ?? given)
  const workspaces = useStore((s) => s.workspaces)
  const home = useStore((s) => s.home)
  const defaultFolder = useStore((s) => s.settings?.defaultFolder ?? null)
  const caps = useStore((s) => s.caps)
  const [config, setConfig] = useState(initial)
  const [picked, setPicked] = useState<string[]>([])
  const [folderChosen, setFolderChosen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    for (const engine of ENGINES) if (caps[engine] === undefined) void useStore.getState().loadCaps(engine)
  }, [caps])
  useEffect(() => nameRef.current?.focus(), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEscape(e)) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const latest = useRef(config)
  latest.current = config
  const saveDraft = useRef<() => Promise<unknown>>(async () => {})
  saveDraft.current = async () => {
    if (!expired)
      await onDraft?.(latest.current).catch((e: unknown) => {
        if (failKey(e) !== 'fail.planExpired') throw e
      })
  }
  useEffect(
    () => () => {
      if (!saveTimer.current) return
      clearTimeout(saveTimer.current)
      attempt(() => saveDraft.current())
    },
    []
  )

  function chooseFolder(folder: string) {
    setFolderChosen(true)
    onFolderChosen?.()
    update({ ...latest.current, folder })
  }
  function update(next: PlanConfig) {
    setConfig(next)
    setError(null)
    if (!onDraft) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      saveDraft.current().catch((e: unknown) => setError(explain(t, e)))
    }, 400)
  }
  const setItem = (key: string, patch: Partial<PlanItem>) => update({ ...config, items: config.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) })
  const move = (index: number, delta: number) => {
    const items = [...config.items]
    const [row] = items.splice(index, 1)
    if (!row) return
    items.splice(index + delta, 0, row)
    update({ ...config, items })
  }
  const remove = (key: string) =>
    update({ ...config, items: config.items.filter((i) => i.key !== key).map((i) => ({ ...i, dependsOn: i.dependsOn.filter((d) => d !== key) })) })
  const add = () => {
    const last = config.items.at(-1)
    const engine = last?.engine ?? firstReady(useStore.getState().engines, caps)
    const model = last?.model ?? workDefault(engine, caps[engine]).model
    update({
      ...config,
      items: [...config.items, { key: `new-${crypto.randomUUID()}`, title: '', description: '', engine, model, start: toValue(new Date()), due: null, priority: 'medium', dependsOn: [] }]
    })
  }

  const folders = [...new Set([initial.folder, config.folder, ...(defaultFolder ? [defaultFolder] : []), ...picked])]
  const removed = existing.filter((key) => !config.items.some((i) => i.key === key))
  const removedNames = removed.map((key) => base.items.find((i) => i.key === key)?.title ?? '').filter(Boolean)
  const missing = !config.name.trim() ? 'cfg.needName' : config.items.length === 0 ? 'cfg.needItems' : config.items.some((i) => !i.title.trim()) ? 'cfg.needTitles' : config.items.some((i) => i.start && i.due && i.start > i.due) ? 'cfg.needOrder' : null
  const renamed = !own || config.name.trim() !== own.name.trim()
  const problem = expired ? t(isNew ? 'cfg.replaced' : 'cfg.expired') : ((renamed ? nameTaken(t, workspaces, config.name, own?.id ?? null) : null) ?? (missing && t(missing)))
  const hint = problem
    ? problem
    : removedNames.length
      ? t('cfg.hintRemove', { names: removedNames.map((name) => t('cfg.quote', { name })).join(t('cfg.listSep')) })
      : t(isNew ? 'cfg.hintNew' : 'cfg.hintEdit')

  async function submit() {
    if (problem || busy) return
    setBusy(true)
    setError(null)
    const before = isNew ? null : base
    const clean = { ...config, name: tidied(config.name, before?.name), items: config.items.map((i) => ({ ...i, title: tidied(i.title, before?.items.find((x) => x.key === i.key)?.title) })) }
    try {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = null
      await onSubmit(clean)
    } catch (e) {
      setError(isNew && failKey(e) === 'fail.planExpired' ? t('cfg.replaced') : explain(t, e))
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => onBackdrop(e) && onClose()}>
      <div className="cfg" role="dialog" aria-modal="true" aria-labelledby="cfg-heading">
        <div className="cfg-head">
          <h2 id="cfg-heading">{t(isNew ? 'cfg.titleNew' : 'cfg.titleEdit')}</h2>
          <button className="icon-btn h-plain" aria-label={t('cfg.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="cfg-body">
          <div className="cfg-top">
            <label>
              {t('cfg.name')}
              <input
                ref={nameRef}
                className="cfg-name"
                value={config.name}
                onChange={(e) => {
                  const name = e.target.value
                  update({ ...config, name, ...(folderBase && !folderChosen ? { folder: autoFolder(folderBase, name, workspaces.map((w) => w.workspace.folder)) } : {}) })
                }}
              />
            </label>
            <label>
              {t('cfg.folder')}
              <select
                value={config.folder}
                onChange={(e) => {
                  if (e.target.value !== PICK_FOLDER) return chooseFolder(e.target.value)
                  void call('onboarding.pickFolder', undefined).then((path) => {
                    if (!path) return
                    setPicked((p) => [...p, path])
                    chooseFolder(path)
                  }, (err: unknown) => setError(explain(t, err)))
                }}
              >
                {folders.map((f) => (
                  <option key={f} value={f}>
                    {tildePath(home, f)}
                  </option>
                ))}
                <option value={PICK_FOLDER}>{t('cfg.folderPick')}</option>
              </select>
            </label>
          </div>
          <div className="cfg-rows">
            <div className="cfg-row cfg-row-head" aria-hidden="true">
              <span />
              <span>{t('cfg.colItems')}</span>
              <span>{t('cfg.colModel')}</span>
              <span>{t('cfg.colStart')}</span>
              <span>{t('cfg.colDue')}</span>
              <span />
            </div>
            {config.items.map((item, index) => {
              const n = index + 1
              return (
                <div key={item.key} className="cfg-row">
                  <span className="n">{n}</span>
                  <input
                    aria-label={t('cfg.rowTitle', { n })}
                    placeholder={t('cfg.itemPlaceholder')}
                    value={item.title}
                    onChange={(e) => setItem(item.key, { title: e.target.value })}
                  />
                  <ModelField label={t('cfg.rowModel', { n })} value={item} onPick={(choice) => setItem(item.key, choice)} />
                  <DueField kind="start" label={t('cfg.rowStart', { n })} value={item.start} onChange={(start) => setItem(item.key, { start })} />
                  <DueField label={t('cfg.rowDue', { n })} value={item.due} onChange={(due) => setItem(item.key, { due })} />
                  <div className="cfg-actions">
                    <button className="h-plain" aria-label={t('cfg.rowUp', { n })} disabled={index === 0} onClick={() => move(index, -1)}>
                      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#14161A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 19V5M6 11l6-6 6 6" />
                      </svg>
                    </button>
                    <button className="h-plain" aria-label={t('cfg.rowDown', { n })} disabled={index === config.items.length - 1} onClick={() => move(index, 1)}>
                      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#14161A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 5v14M6 13l6 6 6-6" />
                      </svg>
                    </button>
                    <button className="h-plain" aria-label={t('cfg.rowDelete', { n })} onClick={() => remove(item.key)}>
                      <CloseIcon />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
          <div>
            <button className="cfg-add h-white" onClick={add}>
              {t('cfg.add')}
            </button>
          </div>
        </div>
        <div className="cfg-foot">
          <span className={`hint ${error && !expired ? 'err' : ''}`}>{expired ? hint : (error ?? hint)}</span>
          <button className="btn-cancel h-white" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn-ok h-primary" disabled={!!problem || busy} onClick={() => void submit()}>
            {t(isNew ? 'cfg.create' : 'cfg.save')}
          </button>
        </div>
      </div>
    </div>
  )
}
