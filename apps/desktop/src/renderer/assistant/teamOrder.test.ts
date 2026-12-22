// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotTeam } from '../../shared/teamModel'
import {
  TEAM_ORDER_KEY,
  loadTeamOrder,
  orderTeams,
  resetTeamOrderCache,
  saveTeamOrder,
  subscribeTeamOrder,
} from './teamOrder'

const makeTeam = (id: string): BotTeam => ({
  id,
  name: id,
  coordinatorId: 'chief',
  memberIds: ['chief', 'research'],
  sessionKey: `agent:chief:group-${id}`,
  createdAt: 1,
  updatedAt: 1,
})

describe('teamOrder', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetTeamOrderCache()
  })

  afterEach(() => {
    window.localStorage.clear()
    resetTeamOrderCache()
  })

  it('persists and restores saved team order', () => {
    expect(loadTeamOrder()).toEqual([])
    saveTeamOrder(['writing', 'chief', 'research'])
    expect(window.localStorage.getItem(TEAM_ORDER_KEY)).toBe(
      JSON.stringify(['writing', 'chief', 'research']),
    )
    resetTeamOrderCache()
    expect(loadTeamOrder()).toEqual(['writing', 'chief', 'research'])
  })

  it('deduplicates, notifies listeners, and recovers from invalid JSON', () => {
    let ticks = 0
    const stop = subscribeTeamOrder(() => {
      ticks += 1
    })
    saveTeamOrder(['a', 'b', 'a', '  '])
    expect(loadTeamOrder()).toEqual(['a', 'b'])
    expect(ticks).toBe(1)
    stop()

    window.localStorage.setItem(TEAM_ORDER_KEY, '{broken')
    resetTeamOrderCache()
    expect(loadTeamOrder()).toEqual([])
  })

  it('orders teams by saved ids, ignores unknown ids, and appends new teams in server order', () => {
    const teams = ['desk', 'editorial', 'launch', 'ops'].map(makeTeam)
    const ordered = orderTeams(teams, ['launch', 'deleted', 'desk'])
    expect(ordered.map((team) => team.id)).toEqual(['launch', 'desk', 'editorial', 'ops'])
  })
})
