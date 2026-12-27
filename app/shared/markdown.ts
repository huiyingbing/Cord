import type { Link, Paragraph, PhrasingContent, RootContent, TableCell, Text } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmTaskListItemFromMarkdown } from 'mdast-util-gfm-task-list-item'
import { cjkFriendlyExtension } from 'micromark-extension-cjk-friendly'
import { gfmStrikethroughCjkFriendly } from 'micromark-extension-cjk-friendly-gfm-strikethrough'
import { gfmTable } from 'micromark-extension-gfm-table'
import { gfmTaskListItem } from 'micromark-extension-gfm-task-list-item'
import { AFTER_URL, BEFORE_NAME, COUNTING, JOINERS, LONG_SURNAME, SURNAMES, TITLES, WEEK } from './chinese-words.js'

const extensions = [
  gfmTable(),
  gfmTaskListItem(),
  gfmStrikethroughCjkFriendly({ singleTilde: false }),
  cjkFriendlyExtension(),
  { disable: { null: ['setextUnderline', 'codeIndented', 'htmlFlow', 'htmlText', 'definition'] } }
]
const mdastExtensions = [gfmTableFromMarkdown(), gfmTaskListItemFromMarkdown(), gfmStrikethroughFromMarkdown()]

export type Stage = 'live' | 'cut'

declare module 'mdast' {
  interface ListItemData {
    number?: number
  }
}

const [MARK, END] = ['\uE000', '\uE001']
const TOKEN = /\uE000(\d+)\uE001/g
const HELD = ['*', ' ', '|', '_', '\\*', '\\_']
const hold = (c: string) => String.fromCharCode(0xe002 + HELD.indexOf(c))
const unhold = (s: string, code = false) => s.replace(/[\uE002-\uE007]/g, (c) => (code ? HELD : HELD.map((h) => h.at(-1)))[c.charCodeAt(0) - 0xe002]!)
const CODEX_MARK = /(?<![\w:]):(?::[a-z][\w-]*|codex-[a-z-]+)(?:\[[^\]\n]*\])?\{\s*[\w-]+=(?:"(?:\\.|[^"\\\n])*"|[^\s"{}]+)(?:\s+[\w-]+=(?:"(?:\\.|[^"\\\n])*"|[^\s"{}]+))*\s*\}/g

export function parseReply(text: string, stage?: Stage): RootContent[] {
  const marks: string[] = []
  let source = maskedNames(
    text
      .replaceAll('\r\n', '\n')
      .replace(/[\uE000-\uE007]/g, '')
      .replace(CODEX_MARK, (mark) => MARK + (marks.push(mark) - 1) + END)
      .replace(/\*{4,}|(?<=[a-z0-9])\*{3}(?=[a-z0-9@])|(?<=\/)\*\*(?=\/)|\*\*(?=\/\*)|(?<=\d)\*\*(?=\d)/gi, (s, at: number, all: string) => (onlyStars(all, at, s) ? s : s.replaceAll('*', hold('*')))),
    stage
  )
    .replace(/\\\*(?=\.\w)/g, hold('\\*'))
    .replace(/(?<=[\p{L}\p{N}_)）%])\*(?=[\p{L}\p{N}_(（¥$])|(?<!\*)\*(?=\.\w)/gu, hold('*'))
    .replace(/^[ \t]*(?:_[ \t]*){3,}$|\\?_/gm, (s) => (s.endsWith('_') && s.length < 3 ? hold(s) : s))
    .replace(/(?<=\]\()(?:[^()\n<>"]|\([^()\n<>"]*\))+(?=\))/g, (to) => (/^(?:~?\/|\.{1,2}\/|file:\/\/)|\.\w{1,8}(?::\d+)?$/.test(to) ? to.replaceAll(' ', hold(' ')) : to))
    .replace(/^[ \t]*\|.*$/gm, (row) => row.replace(/(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/g, (code) => code.replace(/(?<!\\)\|/g, hold('|'))))
  if (stage) source = withoutHalf(source, stage)
  try {
    const nodes = indented(fromMarkdown(source, { extensions, mdastExtensions }).children, source)
    return restore(stage ? closeTail(nodes) : nodes, { marks, source }, false)
  } catch {
    return [{ type: 'paragraph', children: [{ type: 'text', value: text }] }]
  }
}

const onlyStars = (all: string, at: number, s: string) => /^[ \t>]*$/.test(all.slice(all.lastIndexOf('\n', at - 1) + 1, at)) && /^[ \t]*(?:\n|$)/.test(all.slice(at + s.length, at + s.length + 200))

const ONE = `(?!(?<=[\\d${COUNTING}]\\s*)${WEEK})[${SURNAMES}]`
const NAME = new RegExp(ONE + '$')
const LONE_NAME = new RegExp(`(?<=^|[^\\p{L}\\p{N}]|${BEFORE_NAME})(?:${LONG_SURNAME}|${ONE})$`, 'u')
const TITLE = new RegExp(`^(?:${TITLES})(?!\\*)`)
const NOT_OPENING = /^(?:[\s、，。；：！？）】》」』”’)\]|,;]|[.:!?](?!\w))/
const STARS = /(?<!`)(`+)(?!`)[^\n]*?[^`]\1(?!`)|(?<![\\*])\*{2,3}(?!\*)|\n(?=[ \t>]*(?:\n|$|[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|\||`{3}|~{3}))/g

function maskedNames(text: string, stage?: Stage, cutOff = false): string {
  const blocks: { at: number; end: number }[][] = [[]]
  for (const m of text.matchAll(STARS)) {
    if (m[0] === '\n') blocks.push([])
    else if (m[0][0] === '*') blocks.at(-1)!.push({ at: m.index, end: m.index + m[0].length })
  }
  const literal: { at: number; end: number }[] = []
  blocks.forEach((stars, n) => {
    let [open, masked] = [cutOff && n === 0, false]
    const before = (i: number) => (stars[i] ? text.slice(Math.max(0, stars[i].at - 5), stars[i].at) : '')
    stars.forEach((star, i) => {
      const after = text.slice(star.end, star.end + 4)
      if (open && /\S$/.test(before(i))) return void (open = false)
      const [mine, next] = [before(i), before(i + 1)]
      const odd = (stars.length - i) % 2 === 1 && !(stage && stars.at(-1)!.end === text.length)
      const word = cutOff ? NAME.test(mine) : /[\p{L}\p{N}]$/u.test(mine)
      const sign = !NAME.test(mine) && !!stars[i + 1] && /^[^\p{L}\p{N}\s]{1,3}$/u.test(text.slice(star.end, stars[i + 1]!.at))
      const name =
        (word && !sign && (after ? NOT_OPENING.test(after) : !stage || masked)) ||
        (NAME.test(mine) && (LONE_NAME.test(next) || (odd && after !== '' && (LONE_NAME.test(mine) || TITLE.test(after)))))
      if (name) [masked] = [true, literal.push(star)]
      else open = /^\S/.test(after)
    })
  })
  let [out, at] = ['', 0]
  for (const star of literal) {
    out += text.slice(at, star.at) + hold('*').repeat(star.end - star.at)
    at = star.end
  }
  return out + text.slice(at)
}

const widthOf = (lead: string) => [...lead].reduce((n, c) => (c === '\t' ? n + 4 - (n % 4) : n + 1), 0)

function indented<T extends RootContent>(nodes: T[], source: string, base = 0, inList = false): T[] {
  return nodes.map((node) => {
    if (node.type === 'paragraph') return { ...node, children: withIndent(node, source, base, inList) }
    if (node.type !== 'list' && node.type !== 'listItem' && node.type !== 'blockquote') return node
    const from = node.children[0]?.position?.start.offset ?? 0
    const inner = node.type === 'list' ? base : widthOf(source.slice(source.lastIndexOf('\n', from - 1) + 1, from))
    return { ...node, children: indented(node.children as RootContent[], source, inner, inList || node.type === 'listItem') } as T
  })
}

function withIndent({ children, position }: Paragraph, source: string, base: number, inList: boolean): PhrasingContent[] {
  const [from, end] = [position?.start.offset ?? 0, position?.end.offset ?? 0]
  const before = source.slice(source.lastIndexOf('\n', from - 1) + 1, from)
  const first = /^[ \t>]*$/.test(before) ? Math.max(0, widthOf(before) - base) : 0
  const origin = first >= 4 ? 0 : first
  const wide = (at: number) => widthOf(/^[ \t>]*/.exec(source.slice(at + 1, at + 200))![0]) - base - origin
  const breaks: number[] = []
  for (let at = source.indexOf('\n', from); at >= 0 && at < end; at = source.indexOf('\n', at + 1)) breaks.push(at)
  if (inList && first < 4 && !breaks.some((at) => wide(at) >= 4)) return children
  const space = (at: number) => (at >= 0 && wide(at) >= 2 ? ' '.repeat(wide(at)) : '')

  let lead = first - origin >= 4 ? ' '.repeat(first) : ''
  const put = (nodes: PhrasingContent[]): PhrasingContent[] =>
    nodes.flatMap((node): PhrasingContent[] => {
      const start = node.position?.start.offset ?? 0
      const mine = lead
      lead = ''
      if (node.type === 'text') {
        let at = start - 1
        return [{ ...node, value: mine + node.value.replaceAll('\n', () => ((at = source.indexOf('\n', at + 1)), '\n' + space(at))) }]
      }
      if (node.type === 'break') lead = space(source.indexOf('\n', start))
      const own = 'children' in node ? ({ ...node, children: put(node.children) } as PhrasingContent) : node
      return mine ? [textNode(mine), own] : [own]
    })
  return put(children)
}

export function hasWords(text: string, stage?: Stage): boolean {
  if (stage && text.length < 2000) return parseReply(text, stage).length > 0
  return text.replace(CODEX_MARK, (mark) => filePlace(mark) ?? '').trim() !== ''
}

interface Origin {
  marks: string[]
  source: string
}
const textNode = (value: string): Text => ({ type: 'text', value })

function restore<T extends RootContent>(nodes: T[], origin: Origin, linked: boolean): T[] {
  const { marks, source } = origin
  const raw = (s: string, code = false) => unhold(s.replace(TOKEN, (_, i) => marks[Number(i)]!), code)
  const out: RootContent[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      const value = node.value
        .replace(/^(?:[ \t]*\uE000(\d+)\uE001[ \t]*\n)+/, (all) => ([...all.matchAll(TOKEN)].some((m) => filePlace(marks[Number(m[1])]!)) ? all : ''))
        .replace(/\n[ \t]*\uE000(\d+)\uE001[ \t]*(?=\n|$)/g, (all, i) => (filePlace(marks[Number(i)]!) ? all : ''))
      let at = 0
      const plain = (s: string) => {
        for (const p of linked ? [unhold(s)] : bareLinks(unhold(s))) out.push(typeof p === 'string' ? textNode(p) : { type: 'link', url: p.url, children: [textNode(p.url)] })
      }
      for (const m of value.matchAll(TOKEN)) {
        plain(value.slice(at, m.index))
        const path = filePlace(marks[Number(m[1])]!)
        if (path) out.push(...linkNodes(path, [textNode(path.split('/').at(-1)!)], linked))
        at = m.index + m[0].length
      }
      plain(value.slice(at))
    } else if (node.type === 'inlineCode') {
      const value = raw(node.value, true)
      const [only, more] = linked ? [] : bareLinks(value)
      out.push(typeof only === 'object' && more === undefined ? { type: 'link', url: only.url, children: [textNode(value)] } : { ...node, value })
    } else if (node.type === 'code') out.push({ ...node, value: raw(node.value, true), lang: node.lang ? raw(node.lang, true) : null })
    else if (node.type === 'image') {
      const url = raw(node.url)
      out.push(...linkNodes(url, [textNode(raw(node.alt ?? '') || (url.startsWith('data:') ? '' : url))], linked))
    } else if (node.type === 'link') {
      const url = raw(node.url)
      const children = restore(node.children, origin, true)
      const angled = source[node.position?.start.offset ?? -1] === '<' && linkTarget(url) !== 'web'
      out.push(...(angled ? [textNode(`<${url}>`)] : linkNodes(url, children, linked)))
    } else if (node.type === 'table') {
      const rows = restore(node.children, origin, linked)
      const columns = rows[0]?.children.length ?? 0
      out.push({ ...node, children: rows.map((row) => ({ ...row, children: fitted(row.children, columns) })) })
    } else if (node.type === 'tableCell') {
      out.push({ ...node, children: withBreaks(restore(node.children, origin, linked)) })
    } else if (node.type === 'emphasis' && !emphatic(node.children.map(inlinePlain).join(''))) {
      out.push(textNode('*'), ...restore(node.children, origin, linked), textNode('*'))
    } else if (node.type === 'list') {
      const numbers = node.children.map((item) => Number(/^\d+/.exec(source.slice(item.position?.start.offset ?? 0).slice(0, 12))?.[0] ?? NaN))
      const kept = new Set(numbers).size === numbers.length
      const children = restore(node.children, origin, linked).map((item, i) => (node.ordered ? { ...item, data: { number: kept ? numbers[i]! : (node.start ?? 1) + i } } : item))
      out.push({ ...node, children })
    } else if ('children' in node) {
      const children = restore(node.children as RootContent[], origin, linked)
      if (node.type !== 'paragraph' || children.some((c) => c.type !== 'text' || c.value.trim())) out.push({ ...node, children } as RootContent)
    } else out.push(node)
  }
  return out.filter((n) => n.type !== 'text' || n.value) as T[]
}

const emphatic = (s: string) => !/^[\s、，。；：！？）】》”’,.;:!?)\]]|[\s、，；：（【《“‘,;:([]$/.test(s)

function withBreaks(nodes: PhrasingContent[]): PhrasingContent[] {
  return nodes.flatMap((n): PhrasingContent[] => {
    if (n.type !== 'text') return ['children' in n ? ({ ...n, children: withBreaks(n.children) } as PhrasingContent) : n]
    return n.value.split(/<br\s*\/?>/i).flatMap((value, i): PhrasingContent[] => [...(i ? [{ type: 'break' } as const] : []), ...(value ? [textNode(value)] : [])])
  })
}

function linkNodes(url: string, children: PhrasingContent[], linked: boolean): PhrasingContent[] {
  if (linked) return children
  if (linkTarget(url)) return [{ type: 'link', url, children } as Link]
  return /^(?:#|data:)/.test(url) || !url ? children : [...children, textNode(aside(children.map(inlinePlain).join(''), url))]
}

function fitted(row: TableCell[], columns: number): TableCell[] {
  if (row.length <= columns || columns === 0) return row
  const last = row.slice(columns - 1).flatMap((c, i) => [...(i ? [textNode(' | ')] : []), ...c.children])
  return [...row.slice(0, columns - 1), { ...row[columns - 1]!, children: last }]
}

function filePlace(mark: string): string | null {
  if (!mark.startsWith(':codex-file-citation')) return null
  const path = /[{\s]path=(?:"((?:\\.|[^"\\\n])*)"|([^\s"{}]+))/.exec(mark)
  return path ? (path[1]?.replace(/\\(["\\])/g, '$1') ?? path[2] ?? '') || null : null
}

const URL_CHARS = "\\w!#$%&'()*+,\\-./:;=?@[\\]~"
const HAN = '\\u3400-\\u9FFF\\u3040-\\u30FF'
const BARE = new RegExp(`(?<!\\w)https?:\\/\\/[${URL_CHARS}]+(?:[${HAN}]+[${URL_CHARS}]*)*`, 'gi')
const SAYING = new RegExp(`^(?:${AFTER_URL})`)
const JOINING = new RegExp(`^(?:${JOINERS})$`)

function withHan(found: string): string {
  let taken = false
  for (const m of found.matchAll(new RegExp(`[${HAN}]+`, 'g'))) {
    const before = found.slice(0, m.index)
    const rest = found.slice(m.index + m[0].length, m.index + m[0].length + 12)
    const saying = SAYING.test(m[0])
    const own = /[/=_+#-]$/.test(before)
    const file = /^\.[a-z]\w{0,5}(?!\w)/i.test(rest)
    const inside =
      (own && (file || /^[/&=%_+?#-]/.test(rest))) || (file && !saying) || (/\/\d+$/.test(before) && rest[0] === '/') ||
      /\/(?:wiki|item|topics?|tags?)\/$/.test(before) || (!saying && ((own && (taken || before.endsWith('='))) || (taken && hanInLast(before))))
    if (!/^https?:\/\/[^/?#]+[/?#]/i.test(before) || /^https?:\/\//i.test(rest) || JOINING.test(m[0]) || !inside) return before
    taken = true
  }
  return found
}
const hanInLast = (before: string) => {
  const last = /[^/?&=#]*$/.exec(before)![0]
  return new RegExp(`[${HAN}]`).test(last) && !/\.\w{1,6}$/.test(last)
}

export function bareLinks(text: string): (string | { url: string })[] {
  const out: (string | { url: string })[] = []
  let at = 0
  BARE.lastIndex = 0
  for (let m = BARE.exec(text); m; m = BARE.exec(text)) {
    const found = withHan(m[0])
    BARE.lastIndex = m.index + found.length
    const spare: Record<string, number> = { ')': 0, ']': 0 }
    for (const c of found) {
      if (c === ')' || c === ']') spare[c]!++
      else if (c === '(') spare[')']!--
      else if (c === '[') spare[']']!--
    }
    let end = found.length
    for (; end > 0; end--) {
      const last = found[end - 1]!
      if (/[.,;:!?'*]/.test(last)) continue
      if (!(spare[last]! > 0)) break
      spare[last]!--
    }
    const url = found.slice(0, end)
    if (linkTarget(url) !== 'web') continue
    if (m.index > at) out.push(text.slice(at, m.index))
    out.push({ url })
    at = m.index + url.length
  }
  if (at < text.length || out.length === 0) out.push(text.slice(at))
  return out
}

function withoutHalf(text: string, stage: Stage): string {
  const lines = text.split('\n')
  let [fence, openedAt] = ['', -1]
  lines.forEach((line, i) => {
    const m = /^(?:\s|>|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/.exec(line)
    if (!m) return
    const [mark, rest] = [m[1]!, m[2]!]
    if (!fence) [fence, openedAt] = mark[0] === '`' && rest.includes('`') ? ['', -1] : [mark, i]
    else if (mark.startsWith(fence) && !rest.trim()) fence = ''
  })
  const last = lines.length - 1
  const without = (from: number) => lines.slice(0, from).join('\n')
  if (fence) return openedAt === last || new RegExp(`^\\s*${fence[0]}+$`).test(lines[last]!) ? without(last) : text

  const end = lines[last]!.trim() === '' ? last : lines.length
  let from = end
  while (from > 0 && /^\s*\|/.test(lines[from - 1]!)) from--
  const [head, rule] = [lines[from], lines[from + 1]]
  const rows = end - from
  const half = (rows === 1 && /\|[^|]{0,20}$/.test(head!)) || (rows === 2 && /^[\s|:-]*$/.test(rule!) && !(cells(rule!).length === cells(head!).length && cells(rule!).every((c) => /^:?-+:?$/.test(c))))
  if (half && stage === 'live') return without(from)
  if (half && cells(head!).length > 1) return [...lines.slice(0, from + 1), /^\s*/.exec(head!)![0] + '|' + ' - |'.repeat(cells(head!).length)].join('\n')

  if (/^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]*(?:\[[ xX]?\]?[ \t]*)?|#{1,6}[ \t]*|[-*_][-*_ \t]+|\|[ \t]*)?$/.test(lines[last]!)) return without(last)

  const colon = /(?<![\w:])::?[^:\n]*$/.exec(text)
  if (colon && colon[0].length > 1 && (':codex-file-citation'.startsWith(colon[0]) || /^:(?::[\w-]*|codex-[\w-]*)(?:\[[^\]]*\]?)?(?:\{[^}]*)?$/.test(colon[0]))) return text.slice(0, colon.index)
  return text
}

const cells = (line: string) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim())

function closeTail(nodes: RootContent[]): RootContent[] {
  const last = nodes.at(-1)
  if (!last || !('children' in last)) return nodes
  const inline = last.type === 'paragraph' || last.type === 'heading' || last.type === 'tableCell'
  const children = inline ? closeInline(last.children) : closeTail(last.children as RootContent[])
  const keep = children.length > 0 || last.type === 'tableCell' || last.type === 'tableRow'
  return [...nodes.slice(0, -1), ...(keep ? [{ ...last, children } as RootContent] : [])]
}

function closeInline(nodes: PhrasingContent[]): PhrasingContent[] {
  for (const [i, node] of nodes.entries()) {
    if (node.type !== 'text') continue
    for (const m of node.value.matchAll(/\*{1,3}|~~?|`+|!?\[|<(?=https?:)|\\$/g)) {
      const after = node.value.slice(m.index + m[0].length)
      const rest = [...(after ? [{ type: 'text', value: after } as Text] : []), ...nodes.slice(i + 1)]
      const head: PhrasingContent[] = [...nodes.slice(0, i), ...(m.index ? [{ type: 'text', value: node.value.slice(0, m.index) } as Text] : [])]
      if (rest.length === 0) return head
      if (/^\s/.test(after) || m[0] === '~' || m[0] === '\\' || (m[0] === '*' && after)) continue
      if (m[0][0] === '`') return [...head, { type: 'inlineCode', value: rest.map(inlinePlain).join('') }]
      if (m[0] === '<') return [...head, ...rest]
      if (m[0].endsWith('[')) {
        const label = linkLabel(rest)
        if (label) return [...head, ...closeInline(label)]
        continue
      }
      const inner = m[0] === '*' && rest[0]?.type === 'emphasis' ? [...rest[0].children, ...rest.slice(1)] : rest
      return [...head, { type: m[0] === '~~' ? 'delete' : 'strong', children: closeInline(inner) }]
    }
  }
  return nodes
}

function linkLabel(rest: PhrasingContent[]): PhrasingContent[] | null {
  for (const [i, node] of rest.entries()) {
    const at = node.type === 'text' ? node.value.indexOf(']') : -1
    if (node.type !== 'text' || at < 0) continue
    const after = node.value.slice(at + 1)
    if (after ? !/^\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$/.test(after) : i < rest.length - 1) return null
    return [...rest.slice(0, i), ...(at ? [{ type: 'text', value: node.value.slice(0, at) } as Text] : [])]
  }
  const label = rest.map(inlinePlain).join('')
  const count = (c: RegExp) => label.match(c)?.length ?? 0
  return label.length > 120 || /[。；\n]/.test(label) || count(/[)）]/g) > count(/[(（]/g) ? null : rest
}

const withoutLine = (path: string) => path.replace(/(?<=[./][^:#]*)(?::\d+(?:[:-]\d+)*|#L\d+(?:-L?\d+)?)$/i, '')

export function linkTarget(url: string): 'web' | 'file' | null {
  if (/^(?:https?:\/\/[^\s/]|mailto:[^\s@]+@|www\.[^\s/]+\.)/i.test(url)) return 'web'
  if (/^file:\/\/\/./i.test(url)) return 'file'
  const path = withoutLine(url)
  return !path || /^(?:\/\/|#|\?|[a-z][a-z\d+.-]*:)/i.test(path) ? null : 'file'
}

export const webUrl = (url: string) => (/^www\./i.test(url) ? 'https://' + url : url)

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
export const linkedPath = (url: string) => decoded(url.replace(/^file:\/\//i, ''))
export function linkedPaths(url: string): string[] {
  const path = url.replace(/^file:\/\//i, '')
  return [...new Set([path, withoutLine(path), path.replace(/#[^/]*$/, '')].flatMap((p) => [p, decoded(p)]))].filter(Boolean)
}

export function linksIn(nodes: RootContent[]): string[] {
  return nodes.flatMap((n) => [...(n.type === 'link' && linkTarget(n.url) ? [n.url] : []), ...('children' in n ? linksIn(n.children as RootContent[]) : [])])
}

const SEE = /[\u3400-\u9FFF]/
function inlinePlain(n: PhrasingContent): string {
  if (n.type === 'text' || n.type === 'inlineCode') return n.value
  if (n.type === 'break') return '\n'
  if (!('children' in n)) return ''
  const label = n.children.map(inlinePlain).join('')
  if (n.type !== 'link' || linkTarget(n.url) !== 'web' || n.url.replace(/^mailto:/i, '') === label) return label
  return label + aside(label, n.url)
}
const aside = (label: string, url: string) => (SEE.test(label) ? `（${url}）` : ` (${url})`)
const cellPlain = (c: TableCell) => c.children.map(inlinePlain).join('').replace(/\s+/g, ' ').trim()

export function toPlain(nodes: RootContent[]): string {
  return nodes.map(blockPlain).filter(Boolean).join('\n\n')
}
function blockPlain(n: RootContent): string {
  switch (n.type) {
    case 'paragraph':
    case 'heading':
      return n.children.map(inlinePlain).join('')
    case 'code':
      return n.value
    case 'blockquote':
      return toPlain(n.children)
    case 'table':
      return n.children.map((row) => row.children.map(cellPlain).join('\t')).join('\n')
    case 'list':
      return n.children
        .map((item, i) => {
          const mark = typeof item.checked === 'boolean' ? (item.checked ? '✓ ' : '○ ') : n.ordered ? `${item.data?.number ?? i + 1}. ` : '• '
          return mark + item.children.map(blockPlain).join('\n').replaceAll('\n', '\n' + ' '.repeat(mark.length))
        })
        .join('\n')
    default:
      return ''
  }
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const lines = (s: string) =>
  escape(s)
    .replace(/(?<=\n) +|^ {2,}/g, (space) => '&nbsp;'.repeat(space.length))
    .replaceAll('\n', '<br>')
function inlineHtml(n: PhrasingContent): string {
  if (n.type === 'text') return lines(n.value)
  if (n.type === 'inlineCode') return `<code>${escape(n.value)}</code>`
  if (n.type === 'break') return '<br>'
  if (!('children' in n)) return ''
  const inner = n.children.map(inlineHtml).join('')
  if (n.type === 'link') return linkTarget(n.url) === 'web' ? `<a href="${escape(webUrl(n.url))}">${inner}</a>` : inner
  return n.type === 'delete' ? `<s>${inner}</s>` : `<strong>${inner}</strong>`
}

export function toHtml(nodes: RootContent[]): string {
  return nodes.map(blockHtml).join('')
}
function blockHtml(n: RootContent): string {
  switch (n.type) {
    case 'paragraph':
      return `<p>${n.children.map(inlineHtml).join('')}</p>`
    case 'heading':
      return `<h${n.depth}>${n.children.map(inlineHtml).join('')}</h${n.depth}>`
    case 'code':
      return `<pre><code>${escape(n.value)}</code></pre>`
    case 'blockquote':
      return `<blockquote>${toHtml(n.children)}</blockquote>`
    case 'thematicBreak':
      return '<hr>'
    case 'table': {
      const rows = n.children.map((row, i) => `<tr>${row.children.map((c) => (i ? `<td>${c.children.map(inlineHtml).join('')}</td>` : `<th align="left">${c.children.map(inlineHtml).join('')}</th>`)).join('')}</tr>`)
      return `<table border="1" cellspacing="0" cellpadding="6">${rows.join('')}</table>`
    }
    case 'list': {
      const tag = n.ordered ? 'ol' : 'ul'
      const items = n.children.map((item, i) => {
        const box = typeof item.checked === 'boolean' ? (item.checked ? '✓ ' : '○ ') : ''
        const number = item.data?.number
        const body = item.children.map((c, j) => (c.type === 'paragraph' && j === 0 ? c.children.map(inlineHtml).join('') : blockHtml(c)))
        const next = (n.children[i - 1]?.data?.number ?? 0) + 1
        return `<li${number !== undefined && number !== next ? ` value="${number}"` : ''}>${box}${body.join('')}</li>`
      })
      return `<${tag}>${items.join('')}</${tag}>`
    }
    default:
      return ''
  }
}

export function stripMarks(text: string): string {
  const kept = maskedNames(text.replace(/[\uE000-\uE007]/g, ''), undefined, text.startsWith('…'))
    .replace(/\*{4,}/g, (s) => hold('*').repeat(s.length))
    .replace(CODEX_MARK, (mark) => filePlace(mark)?.split('/').at(-1) ?? '')
    .replace(/!?\[([^\]]+)\]\([^)\s]*\)/g, '$1')
    .replace(/!?\[([^\][]*)(?:\]\([^)\s]*)?…$/, '$1…')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\|[\s|:]*-{3,}[\s|:-]*(?:\||$)/g, ' ')
    .replace(/(^|[\s…])- \[([ xX])\](?=\s)/g, (_, before: string, done: string) => before + (done === ' ' ? '○' : '✓'))
    .replace(/(^|\s)-{3,}(?=\s|$)/g, '$1')
    .replace(/(?<!\*)\*\*(?!\*)|~~|`+/g, '')
    .replace(/(^|[\s…])#{1,6}(?=\s)/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return unhold(kept)
}

export type { Link, PhrasingContent, RootContent }
