import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildTeamSessionKey } from '../../shared/teamModel'
import { createFakeAssistant } from './fake'
import { asSessionHistory } from './olderHistory'
import { loadBotTeams, resetBotTeamsCache } from './teams'

afterEach(() => {
  resetBotTeamsCache()
  vi.unstubAllGlobals()
})

describe('createFakeAssistant team images fixture', () => {
  it('seeds a six-bot image team with zero images and with ten images', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    const key = buildTeamSessionKey('chief', 'media-desk')
    const group = loadBotTeams().find((team) => team.id === 'media-desk')
    expect(group).toBeUndefined()

    const empty = createFakeAssistant({ teamImages: true, teamImageCount: 0 })
    const emptyTeam = loadBotTeams().find((team) => team.id === 'media-desk')
    expect(emptyTeam?.memberIds).toHaveLength(6)
    const emptyRows = [
      ...asSessionHistory(await empty.openSession(key)).messages,
      ...(
        await Promise.all(
          (emptyTeam?.memberIds ?? [])
            .filter((id) => id !== 'chief')
            .map((id) => empty.readSession(`agent:${id}:main`)),
        )
      ).flatMap((history) => asSessionHistory(history).messages),
    ]
    expect(emptyRows.flatMap((message) => message.attachments)).toHaveLength(0)

    resetBotTeamsCache()
    const ten = createFakeAssistant({ teamImages: true, teamImageCount: 10 })
    const tenTeam = loadBotTeams().find((team) => team.id === 'media-desk')
    const tenRows = [
      ...asSessionHistory(await ten.openSession(key)).messages,
      ...(
        await Promise.all(
          (tenTeam?.memberIds ?? [])
            .filter((id) => id !== 'chief')
            .map((id) => ten.readSession(`agent:${id}:main`)),
        )
      ).flatMap((history) => asSessionHistory(history).messages),
    ]
    const attachments = tenRows.flatMap((message) => message.attachments)
    expect(
      attachments.filter((attachment) => attachment.mimeType.startsWith('image/')),
    ).toHaveLength(10)
  })
})
