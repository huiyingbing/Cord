import { useEffect, useRef, useState } from 'react'
import type { WorkDefaultPatch } from '../../../../contracts/conversation.js'
import type { EngineId, QuotaWindow } from '../../../../contracts/engine.js'
import type { UiLanguage } from '../../../../contracts/i18n.js'
import type { UpdateResult } from '../../../shared/ipc.js'
import { INSTRUCTIONS_MAX, USER_NAME_MAX } from '../../../shared/limits.js'
import type { TextKey } from '../i18n/index.js'
import markUrl from '../assets/cord-mark.svg'
import { call } from '../lib/api.js'
import { actualApproval, approvalDesc, approvalLabel, approvalModes } from '../lib/approval.js'
import { useCaps, useCapsAgain } from '../lib/caps.js'
import { explain } from '../lib/errors.js'
import { workDefault } from '../lib/defaults.js'
import { actualEffort, effortsOf, keepEffort } from '../lib/effort.js'
import { readAvatar, type AvatarProblem } from '../lib/avatar.js'
import { KEYS } from '../lib/keys.js'
import { useNow } from '../lib/now.js'
import { pickerNote } from '../lib/picker.js'
import { limits, percentUsed, planName, quotaNote, resetText } from '../lib/quota.js'
import { ENGINES, engineName, goAssistant, tildePath, useChanges, useModelLabel, useStore, useT, type SettingsTab } from '../lib/store.js'
import { AgentLogo } from './AgentLogo.js'
import { optionLabel } from './Composer.js'
import { DataPage } from './DataPage.js'
import { FolderIcon, SearchIcon } from './icons.js'
import { SaveButton, useSave } from './SaveButton.js'
import { UserFace } from './UserFace.js'

const GROUPS: { label: TextKey; tabs: SettingsTab[] }[] = [
  { label: 'set.group.personal', tabs: ['profile', 'instr', 'memory'] },
  { label: 'set.group.agents', tabs: ['models', 'folder'] },
  { label: 'set.group.cord', tabs: ['data', 'about'] }
]
const LANGUAGES: UiLanguage[] = ['zh', 'en']

export function SettingsNav({ tab }: { tab: SettingsTab }) {
  const t = useT()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const match = (k: SettingsTab) => !q || (t(`set.${k}`) + t(`set.${k}.desc`) + t(`set.${k}.words`)).toLowerCase().includes(q)
  const groups = GROUPS.map((g) => ({ ...g, tabs: g.tabs.filter(match) })).filter((g) => g.tabs.length > 0)
  return (
    <nav className="set-nav" aria-label={t('set.sections')}>
      <button
        className="set-back h-plain"
        onClick={() => {
          useStore.getState().leaveSettings()
          if (useStore.getState().page.kind === 'assistant') goAssistant()
        }}
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 18l-6-6 6-6" />
        </svg>
        {t('set.back')}
      </button>
      <div className="set-head">{t('left.settings')}</div>
      <div className="set-search">
        <SearchIcon />
        <label htmlFor="set-search" className="sr">
          {t('set.search')}
        </label>
        <input id="set-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('set.search')} />
      </div>
      {groups.map((g) => (
        <div key={g.label} className="group">
          <div className="group-title">{t(g.label)}</div>
          {g.tabs.map((k) => (
            <button key={k} className={`set-tab h-plain ${k === tab ? 'on' : ''}`} aria-current={k === tab ? 'page' : undefined} onClick={() => useStore.getState().openSettings(k)}>
              {t(`set.${k}`)}
            </button>
          ))}
        </div>
      ))}
      {groups.length === 0 && <div className="set-none">{t('set.noMatch', { query: query.trim() })}</div>}
    </nav>
  )
}

export function SettingsPage({ tab }: { tab: SettingsTab }) {
  const t = useT()
  const group = GROUPS.find((g) => g.tabs.includes(tab))!
  return (
    <section className="set-page" aria-label={t('left.settings')}>
      <div className="set-title">
        <div className="crumb-set">{t('set.crumb', { group: t(group.label) })}</div>
        <h1>{t(`set.${tab}`)}</h1>
        <div className="desc">{t(`set.${tab}.desc`)}</div>
      </div>
      {tab === 'profile' && <Profile />}
      {tab === 'instr' && <NoteEditor key="instr" kind="instr" />}
      {tab === 'memory' && <NoteEditor key="memory" kind="memory" />}
      {tab === 'models' && <Models />}
      {tab === 'folder' && <Folders />}
      {tab === 'data' && <DataPage />}
      {tab === 'about' && <About />}
    </section>
  )
}

function Profile() {
  const t = useT()
  const language = useStore((s) => s.language)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <NameCard />
      <div className="set-sub">
        <h2>{t('set.login')}</h2>
        <div>{t('set.login.note')}</div>
      </div>
      {ENGINES.map((engine) => (
        <LoginCard key={engine} engine={engine} />
      ))}
      <div className="set-card slim">
        <div className="set-row">
          <span className="texts">
            <span>{t('set.language')}</span>
            <span className="sub">{t('set.language.note')}</span>
            {error && <span className="inline-error">{error}</span>}
          </span>
          <div className="seg-lang" role="group" aria-label={t('set.language')}>
            {LANGUAGES.map((l) => (
              <button key={l} aria-pressed={language === l} className={language === l ? 'on' : ''} onClick={() => void useStore.getState().setLanguage(l).then(() => setError(null), (e: unknown) => setError(explain(t, e)))}>
                {t(`language.${l}`)}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

function NameCard() {
  const t = useT()
  const saved = useStore((s) => s.settings?.userName ?? '')
  const [name, setName] = useState(saved)
  const avatar = useStore((s) => s.settings?.avatar ?? null)
  const [error, setError] = useState<string | null>(null)
  const [problem, setProblem] = useState<AvatarProblem | null>(null)
  const [avatarError, setAvatarError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  async function save(value: string) {
    setError(null)
    try {
      useStore.getState().set({ settings: await call('settings.setUserName', { name: value }) })
    } catch (e) {
      setError(explain(t, e))
    }
  }
  async function saveAvatar(image: string | null) {
    setProblem(null)
    setAvatarError(null)
    try {
      useStore.getState().set({ settings: await call('settings.setAvatar', { avatar: image }) })
    } catch (e) {
      setAvatarError(explain(t, e))
    }
  }
  async function pick(file: File | undefined) {
    if (!file) return
    const result = await readAvatar(file)
    if ('image' in result) return saveAvatar(result.image)
    setAvatarError(null)
    setProblem(result.problem)
  }
  const bad = problem ? t(`set.avatar.${problem.kind}`, problem.kind === 'tooLarge' ? { mb: problem.mb } : {}) : avatarError
  return (
    <div className="set-card name-card">
      <h2>{t('set.personal')}</h2>
      <div className="row">
        <span className="avatar-me big" aria-hidden="true">
          <UserFace />
        </span>
        <div className="avatar-side">
          <div className="buttons">
            <button className="btn-xs-login h-white" onClick={() => fileRef.current?.click()}>
              {t(avatar ? 'set.avatar.change' : 'set.avatar.upload')}
            </button>
            {avatar && (
              <button className="btn-xs-login h-white" onClick={() => void saveAvatar(null)}>
                {t('set.avatar.remove')}
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              void pick(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {bad ? (
            <div className="hint bad" role="alert">
              {bad}
            </div>
          ) : (
            <div className="hint">{t('set.avatar.hint')}</div>
          )}
        </div>
      </div>
      <label>
        {t('set.name')}
        <input
          value={name}
          maxLength={USER_NAME_MAX}
          placeholder={t('set.name.placeholder')}
          onChange={(e) => {
            setName(e.target.value)
            if (!(e.nativeEvent as InputEvent).isComposing) void save(e.target.value)
          }}
          onCompositionEnd={(e) => void save(e.currentTarget.value)}
        />
      </label>
      <div className="set-foot">{t('set.name.note')}</div>
      {error && <div className="inline-error">{error}</div>}
    </div>
  )
}

function LoginCard({ engine }: { engine: EngineId }) {
  const t = useT()
  const state = useStore((s) => s.engines?.find((e) => e.engine === engine))
  const quota = useStore((s) => s.quota[engine])
  const failed = useStore((s) => s.loginFailed[engine])
  const [started, setStarted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!state) return null
  const waiting = state.loginWaiting
  const done = started && !waiting && failed === false
  const name = engineName(t, engine)

  async function act(action: () => Promise<unknown>) {
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(explain(t, e))
    }
  }
  const login = () =>
    act(async () => {
      const store = useStore.getState()
      store.set({ loginFailed: { ...store.loginFailed, [engine]: undefined } })
      setStarted(true)
      await call('engines.login', { engine })
    })

  const quotaMissing = quotaNote(t, state, quota)
  const button = waiting ? t('onb.loginWaiting') : t(state.loggedIn ? 'set.switch' : 'set.signin')
  const note = waiting ? t(`onb.${engine}.waitNote`) : failed && started ? t('onb.loginFailed') : done ? t('set.loginDone') : null
  return (
    <div className="login-card">
      <div className="top">
        <AgentLogo engine={engine} className="agent-logo big" />
        <span className="names">
          <strong>{name}</strong>
          <span className="sub">
            {!state.installed ? t('tag.notInstalled') : state.loggedIn ? t('set.signedIn', { plan: planName(engine, state.plan) }) : t('set.signedOut')}
          </span>
        </span>
        {state.loggedIn && (
          <span className="quota">
            {quotaMissing ??
              limits(quota as QuotaWindow[]).map((w) => (
                <span key={w.kind} className="line">
                  <span className="label">{t(`quota.bar.${w.kind}`)}</span>
                  <span className="bar" aria-hidden="true">
                    <span style={{ width: `${percentUsed(w)}%` }} />
                  </span>
                  <span className="used">{t('quota.used', { pct: percentUsed(w) })}</span>
                </span>
              ))}
          </span>
        )}
        {state.installed ? (
          <button
            className={`login-btn ${!state.loggedIn && !waiting ? 'primary h-primary' : 'h-white'}`}
            disabled={waiting}
            aria-label={t('set.loginAria', { engine: name, action: button })}
            onClick={() => void login()}
          >
            {button}
          </button>
        ) : (
          <button className="login-btn h-white" onClick={() => void act(() => useStore.getState().detect())}>
            {t('onb.redetect')}
          </button>
        )}
      </div>
      {!state.installed && <div className="foot">{t(`onb.${engine}.notInstalled`)}</div>}
      {note && (
        <div className="foot" role="status">
          <span className="grow">
            {note}
            {waiting && engine === 'claude_code' && <> {t('onb.claude_code.pasteHint')}</>}
          </span>
          {waiting && (
            <button className="btn-xs-login h-white" onClick={() => void act(() => call('engines.cancelLogin', { engine }))}>
              {t('common.cancel')}
            </button>
          )}
        </div>
      )}
      {error && <div className="inline-error">{error}</div>}
    </div>
  )
}

const NOTE = {
  instr: { get: 'instructions.get', label: 'set.instr.label', placeholder: 'set.instr.placeholder', empty: 'set.instr.empty', notes: ['set.instr.note1', 'set.instr.note2'] },
  memory: { get: 'memory.get', label: 'set.memory.label', placeholder: 'set.memory.placeholder', empty: 'set.memory.empty', notes: ['set.memory.note1', 'set.memory.note2', 'set.memory.note3'] }
} as const satisfies Record<string, { get: string; label: TextKey; placeholder: TextKey; empty: TextKey; notes: readonly TextKey[] }>

const drafts: { instr?: { text: string; saved: string }; memory?: { text: string; saved: string } } = {}

function NoteEditor({ kind }: { kind: 'instr' | 'memory' }) {
  const t = useT()
  const spec = NOTE[kind]
  const changed = useChanges('memory')
  const [note, setNote] = useState<{ text: string; saved: string } | null>(drafts[kind] ?? null)
  const latest = useRef(note)
  latest.current = note
  const [error, setError] = useState<string | null>(null)
  const { step, run, touch } = useSave()

  useEffect(() => {
    let live = true
    void call(spec.get, undefined).then((value) => {
      const cur = latest.current
      if (live && (!cur || cur.text === cur.saved)) setNote({ text: value, saved: value })
    }, (e: unknown) => live && setError(explain(t, e)))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed, spec])

  if (!note) return error ? <div className="inline-error">{error}</div> : null
  const { text, saved } = note
  const dirty = text !== saved
  const edit = (next: { text: string; saved: string }) => {
    setNote(next)
    if (next.text === next.saved) delete drafts[kind]
    else drafts[kind] = next
  }

  function save() {
    setError(null)
    void run(async () => {
      let next = text
      if (kind === 'memory') next = await call('memory.set', { text, base: saved })
      else await call('instructions.set', { text })
      edit({ text: next, saved: next })
    }, (e) => setError(explain(t, e)))
  }

  return (
    <>
      <div className="set-card note">
        <label htmlFor={`note-${kind}`}>{t(spec.label)}</label>
        <textarea
          id={`note-${kind}`}
          rows={8}
          value={text}
          readOnly={step === 'saving'}
          maxLength={kind === 'instr' ? INSTRUCTIONS_MAX : undefined}
          placeholder={t(spec.placeholder)}
          onChange={(e) => {
            touch()
            edit({ text: e.target.value, saved })
          }}
        />
        <div className="bottom">
          <span className="state" role="status">
            {dirty ? t('set.unsaved') : saved ? t('set.saved') : t(spec.empty)}
          </span>
          {kind === 'instr' && <span className="count">{t('set.instr.count', { n: text.length, max: INSTRUCTIONS_MAX })}</span>}
          <SaveButton step={step} onSave={save} />
        </div>
        {error && <div className="inline-error">{error}</div>}
      </div>
      <div className="set-notes">
        {spec.notes.map((k) => (
          <div key={k}>{t(k)}</div>
        ))}
      </div>
    </>
  )
}

function Models() {
  const t = useT()
  return (
    <>
      <MainModel />
      {ENGINES.map((engine) => (
        <QuotaCard key={engine} engine={engine} />
      ))}
      <div className="set-foot">{t('set.models.workFoot')}</div>
      <div className="set-foot">{t('set.models.foot')}</div>
    </>
  )
}

function MainModel() {
  const t = useT()
  const conversation = useStore((s) => s.conversation)
  const engines = useStore((s) => s.engines)
  const [error, setError] = useState<string | null>(null)
  const config = conversation?.config
  const current = useCaps(config?.engine)
  const modelName = useModelLabel()
  if (!conversation || !config) return null
  const models = current?.models ?? []
  const efforts = effortsOf(current, config.model)

  async function update(patch: Partial<typeof config>) {
    setError(null)
    try {
      await call('conversation.updateConfig', { conversationId: conversation!.id, patch: patch as object })
      await useStore.getState().refreshView()
    } catch (e) {
      setError(explain(t, e))
    }
  }
  async function pickEngine(next: EngineId) {
    if (next === config!.engine) return
    const s = useStore.getState()
    const c = s.caps[next] ?? (await s.loadCaps(next))
    const model = c?.defaultModel ?? c?.models[0]?.id
    if (!c || !model) return setError(pickerNote(t, engines?.find((e) => e.engine === next), c))
    await update({ engine: next, model, effort: null, approvalMode: c.defaultApprovalMode })
  }

  return (
    <div className="set-card">
      <div className="with-logo">
        <img src={markUrl} alt="" />
        <strong>{t('set.mainModel')}</strong>
      </div>
      <div className="set-foot">{t('set.mainModel.note')}</div>
      <div className="selects">
        <label>
          {t('set.engine')}
          <select value={config.engine} onChange={(e) => void pickEngine(e.target.value as EngineId)}>
            {ENGINES.map((e) => (
              <option key={e} value={e} disabled={engines?.find((x) => x.engine === e)?.loggedIn === false}>
                {engineName(t, e)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('set.model')}
          <select value={config.model} onChange={(e) => void update({ model: e.target.value, effort: keepEffort(current, e.target.value, config.effort) })}>
            {!models.some((m) => m.id === config.model) && <option value={config.model}>{modelName(config.engine, config.model)}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        {efforts.length > 0 && (
          <label>
            {t('picker.effort')}
            <select value={actualEffort(current, config.model, config.effort) ?? ''} onChange={(e) => void update({ effort: e.target.value })}>
              {!actualEffort(current, config.model, config.effort) && <option value="" hidden />}
              {efforts.map((e) => (
                <option key={e.id} value={e.id}>
                  {optionLabel(t, 'effort', e.id, e.label)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('approval.label')}
          <select value={actualApproval(config.engine, config.approvalMode)} onChange={(e) => void update({ approvalMode: e.target.value })}>
            {approvalModes(config.engine).map((id) => (
              <option key={id} value={id}>
                {approvalLabel(t, config.engine, id)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="set-foot">{t('set.approvalNote', { mode: approvalLabel(t, config.engine, config.approvalMode), desc: approvalDesc(t, config.engine, config.approvalMode) })}</div>
      {error && <div className="inline-error">{error}</div>}
    </div>
  )
}

function QuotaCard({ engine }: { engine: EngineId }) {
  const t = useT()
  const state = useStore((s) => s.engines?.find((e) => e.engine === engine))
  const quota = useStore((s) => s.quota[engine])
  const now = useNow()
  if (!state) return null
  const missing = quotaNote(t, state, quota)
  const tag = !state.installed ? { cls: 'todo', text: t('tag.notInstalled') } : state.loggedIn ? { cls: 'ok', text: t('tag.connected') } : { cls: 'warn', text: t('tag.notLoggedIn') }
  return (
    <div className="set-card">
      <div className="with-agent">
        <AgentLogo engine={engine} className="agent-logo big" />
        <span className="names">
          <strong>{engineName(t, engine)}</strong>
          <span className="sub">{state.loggedIn ? planName(engine, state.plan) : t(state.installed ? 'set.quotaAfterLogin' : `onb.${engine}.notInstalled`)}</span>
        </span>
        <span className={`chip ${tag.cls}`}>{tag.text}</span>
      </div>
      {state.loggedIn &&
        (missing !== null ? (
          <div className="set-foot">{missing}</div>
        ) : (
          limits(quota as QuotaWindow[]).map((w) => {
            const reset = resetText(t, w.resetsAt, 'full', now)
            return (
              <div key={w.kind} className="quota-limit">
                <div className="quota-line">
                  <span>{t(`quota.limit.${w.kind}`)}</span>
                  <b>{t('quota.used', { pct: percentUsed(w) })}</b>
                </div>
                <div className="quota-bar" aria-hidden="true">
                  <div style={{ width: `${percentUsed(w)}%` }} />
                </div>
                {reset && <div className="reset">{reset}</div>}
              </div>
            )
          })
        ))}
      {state.loggedIn && <WorkModel engine={engine} />}
    </div>
  )
}

function WorkModel({ engine }: { engine: EngineId }) {
  const t = useT()
  const caps = useCaps(engine)
  useCapsAgain(engine)
  const modelName = useModelLabel()
  const saved = useStore((s) => s.settings?.workDefaults[engine])
  const [error, setError] = useState<string | null>(null)
  if (caps === undefined) return null
  const value = workDefault(engine, caps)
  const efforts = effortsOf(caps, value.model)

  async function save(patch: WorkDefaultPatch) {
    setError(null)
    try {
      useStore.getState().set({ settings: await call('settings.setWorkDefault', { engine, patch }) })
    } catch (e) {
      setError(explain(t, e))
    }
  }
  return (
    <>
      {caps && (
        <div className="work-model">
          <span>{t('set.workModel')}</span>
          <select aria-label={t('set.workModel')} value={value.model} onChange={(e) => void save({ model: e.target.value, effort: keepEffort(caps, e.target.value, value.effort) })}>
            {!caps.models.some((m) => m.id === value.model) && <option value={value.model}>{modelName(engine, value.model)}</option>}
            {caps.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          {efforts.length > 0 && (
            <select aria-label={t('picker.effort')} value={actualEffort(caps, value.model, value.effort) ?? ''} onChange={(e) => void save({ ...(value.model !== saved?.model && { model: value.model }), effort: e.target.value })}>
              {!actualEffort(caps, value.model, value.effort) && <option value="" hidden />}
              {efforts.map((e) => (
                <option key={e.id} value={e.id}>
                  {t('set.effort', { level: optionLabel(t, 'effort', e.id, e.label) })}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <div className="work-approval">
        <span className="texts">
          <span>{t('set.workApproval')}</span>
          <span className="sub">{approvalDesc(t, engine, value.approvalMode)}</span>
        </span>
        <select aria-label={t('set.workApproval')} value={actualApproval(engine, value.approvalMode)} onChange={(e) => void save({ approvalMode: e.target.value })}>
          {approvalModes(engine).map((id) => (
            <option key={id} value={id}>
              {approvalLabel(t, engine, id)}
            </option>
          ))}
        </select>
      </div>
      {error && <div className="inline-error">{error}</div>}
    </>
  )
}

function Folders() {
  const t = useT()
  const workspaces = useStore((s) => s.workspaces)
  const home = useStore((s) => s.home)
  return (
    <>
      <div className="set-card folders">
        <h2>{t('set.folders')}</h2>
        {workspaces.map(({ workspace }) => (
          <div key={workspace.id} className="folder-row">
            <FolderIcon size={18} />
            <span className="texts">
              <span className="name">{tildePath(home, workspace.folder)}</span>
              <span className="sub">{workspace.name}</span>
            </span>
          </div>
        ))}
        {workspaces.length === 0 && <div className="none">{t('set.folders.none')}</div>}
      </div>
      <div className="set-card slim">
        <div className="set-row">
          <span className="texts">
            <span>{t('set.ask')}</span>
            <span className="sub">{t('set.ask.note')}</span>
          </span>
          <span className="follow">{t('set.ask.value')}</span>
        </div>
      </div>
    </>
  )
}

const SHORTCUTS = [
  ['left.search', KEYS.search],
  ['set.key.assistant', KEYS.assistant],
  ['set.key.new', KEYS.new],
  ['left.settings', KEYS.settings]
] as const satisfies readonly (readonly [TextKey, string])[]

let checked: { found: UpdateResult; opened: boolean } | null = null

function About() {
  const t = useT()
  const version = useStore((s) => s.version)
  const language = useStore((s) => s.language)
  const [result, setResult] = useState(checked)
  const [error, setError] = useState<{ at: 'check' | 'open'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const keep = (next: typeof checked) => setResult((checked = next))

  async function check() {
    setBusy(true)
    setError(null)
    try {
      keep({ found: await call('update.check', undefined), opened: false })
    } catch (e) {
      keep(null)
      setError({ at: 'check', text: explain(t, e) })
    }
    setBusy(false)
  }

  async function open() {
    setError(null)
    try {
      await call('update.open', undefined)
      if (result) keep({ ...result, opened: true })
    } catch (e) {
      setError({ at: 'open', text: explain(t, e) })
    }
  }

  return (
    <>
      <div className="set-card about">
        <img src={markUrl} alt="" />
        <span className="texts">
          <span className="name">Cord</span>
          <span className="sub">{t('set.version', { version })}</span>
          <span role="status">
            {result && !result.found && <span className="sub">{t('update.latest')}</span>}
            {error?.at === 'check' && <span className="inline-error">{error.text}</span>}
          </span>
        </span>
        <button className="btn-data h-white" disabled={busy} onClick={() => void check()}>
          {t(result || error?.at === 'check' ? 'update.again' : 'update.check')}
        </button>
      </div>
      {result?.found && (
        <div className="set-card update">
          <span className="texts">
            <span className="name">{t('update.found', { version: result.found.version })}</span>
            <span className="notes">{t('update.notes', { notes: result.found.notes[language] })}</span>
            <span className="how">{t('update.how')}</span>
            {error?.at === 'open' && <span className="inline-error">{error.text}</span>}
          </span>
          <button className="btn-update h-primary" onClick={() => void open()}>
            {t(result.opened ? 'update.opened' : 'update.open')}
          </button>
        </div>
      )}
      <div className="set-card slim">
        <h2 className="keys">{t('set.keys')}</h2>
        {SHORTCUTS.map(([label, key]) => (
          <div key={label} className="key-row">
            <span>{t(label)}</span>
            <span className="kbd">{key}</span>
          </div>
        ))}
      </div>
    </>
  )
}
