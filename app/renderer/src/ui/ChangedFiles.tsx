import { useLayoutEffect, useRef, useState } from 'react'
import type { ChangedFile } from '../../../../contracts/conversation.js'
import type { ChangeLines, FileChange } from '../../../../contracts/engine.js'
import { call } from '../lib/api.js'
import { shownPath, useStore, useT } from '../lib/store.js'
import { ChevronIcon } from './icons.js'

const FIRST = 5

type Row = Omit<ChangedFile, 'runId'>
type Load = (path: string) => Promise<ChangeLines | null>

const Count = ({ add, del }: { add: number; del: number }) => (
  <>
    {add > 0 && <span className="add">+{add}</span>}
    {del > 0 && <span className="del">−{del}</span>}
  </>
)

export function ChangedFiles({ files, folder }: { files: ChangedFile[]; folder: string | null }) {
  const t = useT()
  const sum = (key: 'added' | 'removed') => files.reduce((n, f) => n + f[key], 0)
  if (files.length === 0) return null
  return (
    <FileRows
      files={files}
      folder={folder}
      head={
        <div className="head">
          <span className="grow">{t(files.length === 1 ? 'files.changedOne' : 'files.changed', { n: files.length })}</span>
          <Count add={sum('added')} del={sum('removed')} />
        </div>
      }
      load={(path) => call('run.fileChange', { runId: files[0]!.runId, path })}
    />
  )
}

export function FilesToChange({ changes, folder }: { changes: FileChange[]; folder: string | null }) {
  return <FileRows files={changes} folder={folder} load={async (path) => changes.find((c) => c.path === path) ?? null} />
}

const grew = (box: HTMLElement | null) => box?.closest('.messages, .s-messages')?.dispatchEvent(new Event('scroll'))

function FileRows({ files, folder, head, load }: { files: Row[]; folder: string | null; head?: React.ReactNode; load: Load }) {
  const t = useT()
  const [all, setAll] = useState(false)
  const shown = all ? files : files.slice(0, FIRST)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (all) grew(box.current)
  }, [all])
  return (
    <div className="files" ref={box} role="group" aria-label={t('files.label')}>
      {head}
      {shown.map((f) => (
        <FileRow key={f.path} file={f} folder={folder} load={load} />
      ))}
      {shown.length < files.length && (
        <button className="more h-plain" onClick={() => setAll(true)}>
          {t('files.more', { n: files.length - shown.length })}
        </button>
      )}
    </div>
  )
}

function FileRow({ file, folder, load }: { file: Row; folder: string | null; load: Load }) {
  const t = useT()
  const home = useStore((s) => s.home)
  const [open, setOpen] = useState(false)
  const [change, setChange] = useState<ChangeLines | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const touched = useRef(false)
  const name = (path: string) => shownPath(home, folder, path)
  useLayoutEffect(() => {
    if (touched.current) grew(box.current)
  }, [open, change])
  const toggle = () => {
    touched.current = true
    setOpen(!open)
    if (!open && !change) void load(file.path).then(setChange, () => setOpen(false))
  }
  return (
    <div className="file" ref={box}>
      <button className="h-plain" aria-expanded={open} onClick={toggle}>
        <ChevronIcon right={!open} />
        <span className="name">{file.from ? `${name(file.from)} → ${name(file.path)}` : name(file.path)}</span>
        {file.kind !== 'edit' && <span className="tag">{t(file.kind === 'add' ? 'files.added' : 'files.deleted')}</span>}
        <Count add={file.added} del={file.removed} />
      </button>
      {open && change && <Diff change={change} />}
    </div>
  )
}

function Diff({ change }: { change: ChangeLines }) {
  const lines = change.omitted > 0 ? [...change.lines, '…'] : change.lines
  return (
    <div className="diff">
      {lines.map((l, i) =>
        l === '…' ? (
          <div key={i} className="gap">
            <span className="sign" />
            <span className="line">…</span>
          </div>
        ) : (
          <div key={i} className={l[0] === '+' ? 'plus' : l[0] === '-' ? 'minus' : undefined}>
            <span className="sign">{l[0] === '-' ? '−' : l[0] === '+' ? '+' : ''}</span>
            <span className="line">{l.slice(1)}</span>
          </div>
        )
      )}
    </div>
  )
}
