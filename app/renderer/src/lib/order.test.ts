import { describe, expect, it } from 'vitest'
import type { Progress, WorkItem } from '../../../../contracts/workspace.js'
import { feedRows, moved, reorder } from './order.js'

describe('dragging to reorder', () => {
  const list = ['a', 'b', 'c', 'd']
  it('drops before or after the target', () => {
    expect(moved(list, 'd', 'a', 'before')).toEqual(['d', 'a', 'b', 'c'])
    expect(moved(list, 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd'])
    expect(moved(list, 'a', 'c', 'before')).toEqual(['b', 'a', 'c', 'd'])
  })
  it('shows no line when nothing would move', () => {
    expect(moved(list, 'b', 'b', 'before')).toBeNull()
    expect(moved(list, 'b', 'a', 'after')).toBeNull()
    expect(moved(list, 'b', 'c', 'before')).toBeNull()
  })
  it("won't move items between groups, such as another Workspace or pinned and unpinned", () => {
    expect(moved(list, 'x', 'a', 'before')).toBeNull()
    expect(moved(list, 'a', 'x', 'after')).toBeNull()
  })
})

it('reorder follows moved, or returns the same list when nothing can move', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  expect(reorder(list, (x) => x.id, 'c', 'a', 'before').map((x) => x.id)).toEqual(['c', 'a', 'b'])
  expect(reorder(list, (x) => x.id, 'x', 'a', 'before')).toBe(list)
})

describe('the order of latest updates', () => {
  it('follows the sidebar, not the time, with the latest update for each item and a row for items without one', () => {
    const items = ['a', 'b', 'c'].map((id) => ({ id }) as WorkItem)
    const say = (workItemId: string, text: string, createdAt: number) => ({ workItemId, text, createdAt }) as Progress
    const rows = feedRows(items, [say('c', 'latest', 9), say('a', 'old', 1), say('a', 'new', 2)])
    expect(rows.map((r) => [r.item.id, r.latest?.text ?? null])).toEqual([['a', 'new'], ['b', null], ['c', 'latest']])
  })
})
