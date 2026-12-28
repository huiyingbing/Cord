import { describe, expect, it } from 'vitest'
import { autoFolder, freeFolder, workspaceNameKey } from './workspace.js'

describe('matching names', () => {
  it('ignores case and surrounding spaces, and treats / and : as -', () => {
    for (const same of [' Annual Party ', 'Annual Party']) expect(workspaceNameKey(same)).toBe(workspaceNameKey('Annual Party'))
    expect(workspaceNameKey('Q4 Party: Plan')).toBe(workspaceNameKey('q4 party- plan'))
    expect(workspaceNameKey('12/9 party')).toBe(workspaceNameKey('12-9 party'))
    expect(workspaceNameKey('Annual  Party')).not.toBe(workspaceNameKey('Annual Party'))
    expect(workspaceNameKey('Annual Party 2')).not.toBe(workspaceNameKey('Annual Party'))
  })
})

describe('the folder suggested for a new Workspace', () => {
  it("sits in the default folder under the Workspace's name, or is the default folder while the name is empty", () => {
    expect(autoFolder('/Users/me/Documents/Cord', 'Annual Party', [])).toBe('/Users/me/Documents/Cord/Annual Party')
    expect(autoFolder('/Users/me/Documents/Cord/', '  Annual Party ', [])).toBe('/Users/me/Documents/Cord/Annual Party')
    expect(autoFolder('/Users/me/Documents/Cord', '   ', ['/Users/me/Documents/Cord'])).toBe('/Users/me/Documents/Cord')
  })

  it('turns / and : in a name into - so it stays in the default folder', () => {
    expect(autoFolder('/a', '12/9 party: plan', [])).toBe('/a/12-9 party- plan')
    expect(autoFolder('/a', '..', [])).toBe('/a/-')
    expect(autoFolder('/a', '../x', [])).toBe('/a/..-x')
  })

  it('adds a number when another Workspace uses the folder, ignoring case and a trailing /', () => {
    expect(autoFolder('/a', 'Party', ['/a/Party'])).toBe('/a/Party 2')
    expect(autoFolder('/a', 'Party', ['/a/Party/', '/a/Party 2'])).toBe('/a/Party 3')
    expect(autoFolder('/a', 'trip', ['/a/Trip'])).toBe('/a/trip 2')
    expect(freeFolder('/a/Party', ['/b/Party', '/a'])).toBe('/a/Party')
  })
})
