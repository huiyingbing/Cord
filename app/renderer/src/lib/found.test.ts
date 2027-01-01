import { describe, expect, it } from 'vitest'
import { findWords, wordsOf, type Piece } from './found.js'

const pieces = (...list: [block: string, text: string][]): Piece[] => list.map(([block, text]) => ({ block, text }))
const found = (list: Piece[], query: string) =>
  findWords(list, wordsOf(query)).map(({ start, end }) =>
    list
      .slice(start[0], end[0] + 1)
      .map((p, i, all) => p.text.slice(i === 0 ? start[1] : 0, i === all.length - 1 ? end[1] : undefined))
      .join('|')
  )

describe('finding the searched words in a message', () => {
  it('splits the query the way search does', () => {
    expect(wordsOf('  Deposit  refund deposit ')).toEqual(['deposit', 'refund'])
    expect(wordsOf('   ')).toEqual([])
  })

  it('finds every occurrence, ignoring case', () => {
    expect(found(pieces(['a', 'Deposit: the deposit is due.']), 'DEPOSIT')).toEqual(['Deposit', 'deposit'])
  })

  it('starts with the first query word that appears, which is the one the search result shows', () => {
    const text = pieces(['a', 'Refund rules, then the deposit, then a refund.'])
    expect(found(text, 'deposit refund')).toEqual(['deposit', 'Refund', 'refund'])
    expect(found(text, 'venue refund')).toEqual(['Refund', 'refund'])
  })

  it('can be told which word to start with, so a reply still being written keeps its place', () => {
    const text = pieces(['a', 'The refund comes first. Then the deposit.'])
    expect(findWords(text, wordsOf('deposit refund'))[0]?.word).toBe('deposit')
    expect(findWords(text, wordsOf('deposit refund'), 'refund').map((h) => h.word)).toEqual(['refund', 'deposit'])
  })

  it('finds a word split by formatting or a file icon', () => {
    expect(found(pieces(['a', 'See '], ['a', 'qu'], ['a', 'otes.csv'], ['a', ' for prices']), 'quotes')).toEqual(['qu|otes'])
  })

  it("doesn't join the end of one line with the start of the next", () => {
    expect(found(pieces(['a', 'after'], ['b', 'noon']), 'afternoon')).toEqual([])
    expect(found(pieces(['a', 'after'], ['b', ' '], ['a', 'noon']), 'afternoon')).toEqual([])
  })

  it('stays aligned when lowercase text is longer than the original', () => {
    expect(found(pieces(['a', 'İİ deposit ok']), 'deposit')).toEqual(['deposit'])
    expect(found(pieces(['a', 'ΛΌΓΟΣ 📎 deposit']), 'λόγοσ deposit')).toEqual(['ΛΌΓΟΣ', 'deposit'])
  })

  it('returns nothing when the word only appears in hidden markup', () => {
    expect(found(pieces(['a', 'the parking page']), 'https')).toEqual([])
  })
})
