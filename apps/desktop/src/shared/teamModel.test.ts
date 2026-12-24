import { describe, expect, it } from 'vitest'
import {
  buildTeamSessionKey,
  isTeamSessionKey,
  MAX_TEAM_MEMBERS,
  MIN_TEAM_MEMBERS,
  normalizeTeamMembers,
  parseTeamSessionKey,
  slugifyTeamName,
} from './teamModel'

describe('group session keys', () => {
  it('builds and parses agent:<coordinator>:group-<slug>', () => {
    const key = buildTeamSessionKey('chief', 'research-desk')
    expect(key).toBe('agent:chief:group-research-desk')
    expect(isTeamSessionKey(key)).toBe(true)
    expect(parseTeamSessionKey(key)).toEqual({
      coordinatorId: 'chief',
      slug: 'research-desk',
    })
    expect(isTeamSessionKey('agent:chief:main')).toBe(false)
  })

  it('slugifies names for session keys', () => {
    expect(slugifyTeamName(' Research Desk! ')).toBe('research-desk')
    expect(slugifyTeamName('@@@')).toBe('group')
  })

  it('normalizes members with coordinator first and enforces 2–8', () => {
    expect(normalizeTeamMembers('chief', ['research', 'chief'])).toEqual(['chief', 'research'])
    expect(normalizeTeamMembers('chief', ['chief'])).toBeNull()
    const seven = ['chief', 'a', 'b', 'c', 'd', 'e', 'f']
    const eight = ['chief', 'a', 'b', 'c', 'd', 'e', 'f', 'g']
    const nine = ['chief', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    expect(normalizeTeamMembers('chief', seven)).toEqual(seven)
    expect(normalizeTeamMembers('chief', eight)).toEqual(eight)
    expect(normalizeTeamMembers('chief', nine)).toBeNull()
    expect(MIN_TEAM_MEMBERS).toBe(2)
    expect(MAX_TEAM_MEMBERS).toBe(8)
  })
})
