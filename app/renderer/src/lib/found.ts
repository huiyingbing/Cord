export interface Found {
  conversationId: string
  messageId: string
  words: string[]
}

const fold = (text: string): string => text.toLowerCase().replaceAll('ς', 'σ')

export const wordsOf = (query: string): string[] => [...new Set(fold(query).match(/\S+/gu))]

export interface Piece {
  text: string
  block: unknown
}
type Place = [piece: number, offset: number]

function folded(text: string): { text: string; from?: number[] } {
  const low = fold(text)
  if (low.length === text.length) return { text: low }
  const from: number[] = []
  let out = ''
  let i = 0
  for (const char of text) {
    const part = fold(char)
    for (let k = 0; k < part.length; k++) from.push(i)
    out += part
    i += char.length
  }
  from.push(i)
  return { text: out, from }
}

export function findWords(pieces: Piece[], words: string[], first?: string): { word: string; start: Place; end: Place }[] {
  const starts: number[] = []
  let all = ''
  pieces.forEach((p, i) => {
    if (i > 0 && p.block !== pieces[i - 1]!.block) all += '\n'
    starts.push(all.length)
    all += p.text
  })
  const { text, from } = folded(all)
  const place = (at: number, piece: number, last: boolean): Place => {
    while (piece + 1 < starts.length && (last ? starts[piece + 1]! < at : starts[piece + 1]! <= at)) piece++
    return [piece, at - starts[piece]!]
  }
  const hits: { word: string; start: Place; end: Place }[] = []
  for (const word of first ? [first, ...words.filter((w) => w !== first)] : words) {
    let piece = 0
    for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + word.length)) {
      const start = place(from ? from[i]! : i, piece, false)
      const end = place(from ? from[i + word.length]! : i + word.length, start[0], true)
      hits.push({ word, start, end })
      piece = start[0]
    }
  }
  return hits
}

const MARK = 'found'

export interface Mark {
  word: string | null
  rect(): Pick<DOMRect, 'top' | 'height'>
  show(): void
}

export function markFound(list: HTMLElement, { messageId, words }: Found, stay?: string | null): Mark | null {
  const message = list.querySelector(`[data-message="${CSS.escape(messageId)}"]`)
  if (!message) return null
  const nodes: Text[] = []
  const walk = document.createTreeWalker(message, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) if (!walk.currentNode.parentElement!.closest('button')) nodes.push(walk.currentNode as Text)
  const hits = findWords(nodes.map((n) => ({ text: n.data, block: n.parentElement!.closest('div, td, th, pre') })), words, stay ?? undefined)
  const marks = hits.map(({ start, end }) => {
    const range = new Range()
    range.setStart(nodes[start[0]]!, start[1])
    range.setEnd(nodes[end[0]]!, end[1])
    return range
  })
  const highlight = new Highlight()
  for (const m of marks) highlight.add(m)
  CSS.highlights.set(MARK, highlight)
  const first = stay === null ? undefined : marks[0]
  return {
    word: first ? hits[0]!.word : null,
    rect: () => (first ?? message).getBoundingClientRect(),
    show() {
      for (let box = first?.startContainer.parentElement; box && box !== list; box = box.parentElement) {
        if (box.scrollWidth <= box.clientWidth) continue
        const word = first!.getBoundingClientRect()
        const { left, right } = box.getBoundingClientRect()
        if (word.left < left || word.right > right) box.scrollLeft += (word.left + word.right - left - right) / 2
      }
    }
  }
}

export const clearMarks = (): void => void CSS.highlights.delete(MARK)
