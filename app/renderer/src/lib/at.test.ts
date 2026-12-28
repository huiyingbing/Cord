// Mentions are tested with Chinese text on purpose: it has no spaces around names, and input methods add their own cases.

import { expect, it } from 'vitest'
import type { FileRef } from '../../../../contracts/conversation.js'
import { atWord, cutRefs, oldRefs, pasteRefs, putBack, recall, remember, shiftRefs, splitRefs, trimRefs, type Past } from './at.js'

const at = (value: string) => atWord(value, value.length)

it('@ starts a file mention at the beginning or after a space or line break', () => {
  expect(at('@')).toEqual({ start: 0, end: 1, query: '' })
  expect(at('看一下 @报价')).toEqual({ start: 4, end: 7, query: '报价' })
  expect(at('第一行\n@')).toEqual({ start: 4, end: 5, query: '' })
})

it("@ also works right after Chinese text or punctuation, where people don't type a space", () => {
  expect(at('看一下@')).toEqual({ start: 3, end: 4, query: '' })
  expect(at('看一下，@报价')).toEqual({ start: 4, end: 7, query: '报价' })
  expect(at('（@')).toEqual({ start: 1, end: 2, query: '' })
})

it('accepts the full-width ＠ from a Chinese input method', () => {
  expect(at('＠')).toEqual({ start: 0, end: 1, query: '' })
  expect(at('看一下＠报价')).toEqual({ start: 3, end: 6, query: '报价' })
})

it('ignores @ in an email address, or when the cursor is on another word', () => {
  for (const text of ['name@', 'name@example', 'a.b-c_d+1@', '发到name@', '@报价 之后', '没有']) expect(at(text)).toBeNull()
  expect(atWord('@报价 之后', 3)).toEqual({ start: 0, end: 3, query: '报价' })
})

function make(marked: string): { text: string; refs: FileRef[] } {
  const refs: FileRef[] = []
  let text = ''
  for (const part of marked.split(/(【[^】]*】)/)) {
    if (part.startsWith('【')) {
      const [name, dir] = part.slice(1, -1).split('|') as [string, string?]
      refs.push({ start: text.length, end: text.length + name.length + 1, path: `/w/${dir ? dir + '/' : ''}${name}` })
      text += '@' + name
    } else text += part
  }
  return { text, refs }
}
function after(from: string, to: string) {
  const a = make(from)
  const caret = to.includes('|') ? to.indexOf('|') : to.length
  const b = to.replace('|', '')
  return shiftRefs(a.refs, a.text, b, caret).map((r) => {
    expect(b[r.start]).toBe('@')
    expect(b.slice(r.start + 1, r.end)).toBe(r.path.slice(r.path.lastIndexOf('/') + 1))
    return `${r.start}:${r.path}`
  })
}

it("typing after a chosen mention doesn't reopen the list", () => {
  const { text, refs } = make('看【合同.doc】里')
  expect(atWord(text, text.length, refs)).toBeNull()
  expect(atWord(text, 4, refs)).toBeNull()
  expect(atWord(text + ' @', text.length + 2, refs)).toMatchObject({ query: '' })
})

it("a chosen file name that contains @ doesn't reopen the list", () => {
  const { text, refs } = make('看【合同@终稿.pdf】')
  expect(atWord(text, text.length, refs)).toBeNull()
  expect(atWord(text + '，@', text.length + 2, refs)).toMatchObject({ query: '' })
})

it('mentions move when text is typed before or after them', () => {
  expect(after('看【a.md】', '再看|@a.md')).toEqual(['2:/w/a.md'])
  expect(after('【a.md】', '看|@a.md')).toEqual(['1:/w/a.md'])
  expect(after('【a.md】', '@a.md 的价格')).toEqual(['0:/w/a.md'])
  expect(after('【a.md】和【b.md】', '@a.md，|和@b.md')).toEqual(['0:/w/a.md', '7:/w/b.md'])
  expect(after('第一行\n【a.md】', '|@a.md')).toEqual(['0:/w/a.md'])
})

it('editing inside a name turns that mention into plain text and leaves the others alone', () => {
  expect(after('【合同.doc】和【b.md】', '@合|.doc和@b.md')).toEqual(['7:/w/b.md'])
  expect(after('【合同.doc】', '|合同.doc')).toEqual([])
  expect(after('【合同.doc】', '@合同.do|')).toEqual([])
  expect(after('【a.md】', '')).toEqual([])
})

it("letters, digits or an extension right after a name make it another file; Chinese, punctuation and line breaks don't", () => {
  for (const tail of ['x', '2', '_v2', '.gz']) expect(after('【合同.doc】', '@合同.doc' + tail), tail).toEqual([])
  for (const tail of [' ', '里的价格', '，对吗', '.', '. Thanks', ')', '\n第二行', "'s total"]) expect(after('【合同.doc】', '@合同.doc' + tail), tail).toEqual(['0:/w/合同.doc'])
})

it("pinyin still being composed after a name doesn't break the mention; the final characters decide", () => {
  const a = make('看【合同.pdf】')
  const typing = '看@合同.pdfli mian'
  const kept = shiftRefs(a.refs, a.text, typing, typing.length, true)
  expect(kept).toEqual(a.refs)
  const done = '看@合同.pdf里面'
  expect(shiftRefs(shiftRefs(kept, typing, done, done.length, true), done, done, done.length)).toEqual(a.refs)
  const english = '看@合同.pdfok'
  expect(shiftRefs(shiftRefs(kept, typing, english, english.length, true), english, english, english.length)).toEqual([])
})

it("deleting one of two mentions with the same name keeps the other one's path", () => {
  const both = '【合同.pdf|河畔】和【合同.pdf|城西】'
  expect(after(both, '|和@合同.pdf')).toEqual(['1:/w/城西/合同.pdf'])
  expect(after(both, '@合同.pdf和|')).toEqual(['0:/w/河畔/合同.pdf'])
  const tight = '【合同.pdf|河畔】【合同.pdf|城西】'
  expect(after(tight, '|@合同.pdf')).toEqual(['0:/w/城西/合同.pdf'])
  expect(after(tight, '@合同.pdf|')).toEqual(['0:/w/河畔/合同.pdf'])
})

it('matches the shared ending when the cursor position is off, as with undo or an input method', () => {
  const a = make('看【a.md】')
  expect(shiftRefs(a.refs, a.text, '再看@a.md', 0)).toEqual([{ start: 2, end: 7, path: '/w/a.md' }])
})

it("cutting and pasting a mention keeps it; pasting something else doesn't", () => {
  const a = make('先看【a.md】再说')
  const clip = { text: a.text.slice(2, 7), refs: cutRefs(a.refs, 2, 7) }
  expect(clip).toEqual({ text: '@a.md', refs: [{ start: 0, end: 5, path: '/w/a.md' }] })
  expect(cutRefs(a.refs, 3, 7)).toEqual([])
  expect(pasteRefs([], '先看再说', '先看再说@a.md', 9, clip)).toEqual([{ start: 4, end: 9, path: '/w/a.md' }])
  expect(pasteRefs(a.refs, a.text, '@a.md' + a.text, 5, clip).map((r) => r.start)).toEqual([0, 7])
  expect(pasteRefs([], 'x', '@a.mdx', 5, clip)).toEqual([])
  expect(pasteRefs([], '', '@b.md', 5, clip)).toEqual([])
})

it('pasting over a mention with the same name switches it to the pasted path', () => {
  const a = make('【合同.pdf|河畔】和【合同.pdf|城西】')
  const clip = { text: '@合同.pdf', refs: cutRefs(a.refs, 8, 15) }
  expect(pasteRefs(a.refs, a.text, a.text, 7, clip).map((r) => r.path)).toEqual(['/w/城西/合同.pdf', '/w/城西/合同.pdf'])
})

function history(...steps: string[]) {
  const past: Past = { list: [], at: 0 }
  const list = steps.map(make)
  list.forEach((now, i) => i > 0 && remember(past, list[i - 1]!, now))
  let now = list.at(-1)!
  const go = (step: -1 | 1, text: string) => {
    const refs = recall(past, now.text, text, step)
    now = { text, refs: refs ?? [] }
    return refs?.map((r) => `${r.start}:${r.path}`) ?? null
  }
  return { past, undo: (text: string) => go(-1, text), redo: (text: string) => go(1, text), type: (marked: string) => (remember(past, now, make(marked)), (now = make(marked))) }
}

it("undo restores each step's mentions, even when two steps look the same but point to different files", () => {
  const h = history('看 ', '看 【合同.pdf|河畔】 ', '看 【合同.pdf|河畔】', '看 ', '看 【合同.pdf|城西】 ')
  expect(h.undo('看 ')).toEqual([])
  expect(h.undo('看 @合同.pdf')).toEqual(['2:/w/河畔/合同.pdf'])
  expect(h.undo('看 @合同.pdf ')).toEqual(['2:/w/河畔/合同.pdf'])
  expect(h.redo('看 @合同.pdf')).toEqual(['2:/w/河畔/合同.pdf'])
  expect(h.redo('看 ')).toEqual([])
  expect(h.redo('看 @合同.pdf ')).toEqual(['2:/w/城西/合同.pdf'])
})

it('undo also restores mentions that were dragged past or replaced', () => {
  const drag = history('把', '把【a.md】 ', '把【a.md】 放前面', '把【a.md】 ', '把放前面【a.md】 ')
  expect(drag.undo('把@a.md 放前面')).toEqual(['1:/w/a.md'])
  const same = history('【合同.pdf|河畔】和【合同.pdf|城西】', '【合同.pdf|城西】和【合同.pdf|城西】')
  expect(same.undo('@合同.pdf和@合同.pdf')).toEqual(['0:/w/河畔/合同.pdf', '8:/w/城西/合同.pdf'])
})

it('stays correct after undoing several steps at once and typing again', () => {
  const h = history('【a.md】', '【a.md】 ', '【a.md】 好', '【a.md】 好的', '')
  expect(h.undo('@a.md 好的')).toEqual(['0:/w/a.md'])
  expect(h.undo('@a.md ')).toEqual(['0:/w/a.md'])
  h.type('【a.md】 不')
  h.type('')
  expect(h.undo('@a.md 不')).toEqual(['0:/w/a.md'])
  expect(h.undo('没记过的')).toBeNull()
})

it('records nothing without mentions, and drops the oldest entries when there are too many', () => {
  const past: Past = { list: [], at: 0 }
  remember(past, make('a'), make('ab'))
  expect(past.list).toHaveLength(0)
  for (let i = 0; i < 1200; i++) remember(past, make('【a.md】' + ' '.repeat(i)), make('【a.md】' + ' '.repeat(i + 1)))
  expect(past.list.length).toBeLessThanOrEqual(1000)
  expect(past.at).toBe(past.list.length - 1)
  expect(recall(past, make('【a.md】' + ' '.repeat(1200)).text, '@a.md' + ' '.repeat(1199), -1)).toHaveLength(1)
})

it('trimming a message moves its mentions with the text', () => {
  const a = make('  \n看【a.md】 ')
  expect(trimRefs(a.text, a.refs)).toEqual({ text: '看@a.md', refs: [{ start: 1, end: 6, path: '/w/a.md' }] })
})

it('an unsent message returns to the box, with newer text after it', () => {
  const [a, b] = [make('看【a.md】'), make('再看【b.md】')]
  expect(putBack(a, { text: '', refs: [] })).toEqual(a)
  const both = putBack(a, b)
  expect(both.text).toBe('看@a.md\n再看@b.md')
  expect(both.refs.map((r) => both.text.slice(r.start, r.end))).toEqual(['@a.md', '@b.md'])
})

it('for older messages without positions, matches by file name and skips ambiguous names', () => {
  const names = (text: string, ...files: string[]) => oldRefs(text, files).map((r) => `${r.start}:${r.path}`)
  expect(names('@合同.docx 和 @合同.doc', '/w/合同.doc', '/w/合同.docx')).toEqual(['0:/w/合同.docx', '11:/w/合同.doc'])
  expect(names('@报告 终稿.pdf', '/w/报告', '/w/报告 终稿.pdf')).toEqual(['0:/w/报告 终稿.pdf'])
  expect(names('@合同.pdf 和 @a.md', '/w/河畔/合同.pdf', '/w/城西/合同.pdf', '/w/a.md')).toEqual(['10:/w/a.md'])
  expect(names('@a.md 再看 @a.md', '/w/a.md')).toEqual(['0:/w/a.md', '9:/w/a.md'])
  expect(names('没有引用')).toEqual([])
})

it('splits text around its mentions', () => {
  const a = make('看【a.md】和【b.md】')
  expect(splitRefs(a.text, a.refs).map((p) => (p.ref ? p.name : `“${p.text}”`))).toEqual(['“看”', 'a.md', '“和”', 'b.md'])
  expect(splitRefs('没有', [])).toEqual([{ text: '没有' }])
  expect(splitRefs('', [])).toEqual([])
})
