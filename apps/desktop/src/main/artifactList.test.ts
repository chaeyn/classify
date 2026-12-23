import { describe, expect, it } from 'vitest'
import { FeatureMissingError, type Result } from '@chaeyn/classify-protocol'
import { mainSessionKey } from '../shared/assistant'
import { teamSessionKey } from '../shared/teams'
import { createArtifactList, type ArtifactListRoster } from './artifactList'
import { ClassifyServerCallError } from './server/client'

const roster: ArtifactListRoster = {
  bots: [
    { id: 'bot-a', name: 'Alpha' },
    { id: 'bot-b', name: 'Beta' },
  ],
  conversations: [
    { id: 'conv-a', bot: 'bot-a', kind: 'main', title: null },
    { id: 'conv-b', bot: 'bot-b', kind: 'team', title: 'Desk' },
  ],
}

describe('createArtifactList', () => {
  it('remembers a server without the method and does not ask again', async () => {
    let calls = 0
    const list = createArtifactList({
      roster: () => roster,
      call: () => {
        calls += 1
        return Promise.reject(new FeatureMissingError({ side: 'server', feature: 'artifact.list' }))
      },
    })
    expect(await list.support()).toBe('no')
    expect(await list.list({ sessionKey: mainSessionKey('bot-a') })).toEqual({
      ok: false,
      missing: true,
    })
    expect(calls).toBe(1)
  })

  it('does not remember a dropped connection', async () => {
    let calls = 0
    const list = createArtifactList({
      roster: () => roster,
      call: () => {
        calls += 1
        return Promise.reject(
          new ClassifyServerCallError('unavailable', 'Classify Server is not connected'),
        )
      },
    })
    expect(await list.support()).toBe('unknown')
    expect(await list.support()).toBe('unknown')
    expect(calls).toBe(2)
  })

  it('asks for the open conversation and names it from the roster', async () => {
    const seen: unknown[] = []
    const list = createArtifactList({
      roster: () => roster,
      call: (params): Promise<Result<'artifact.list'>> => {
        seen.push(params)
        const conversation = params.conversationId ?? 'conv-a'
        return Promise.resolve({
          artifacts: [
            {
              media: 'a'.repeat(64),
              name: conversation === 'conv-b' ? 'team.html' : 'page.html',
              type: 'text/html',
              size: 4,
              conversation,
              message: 'msg-1',
              sender: { kind: 'user' },
              time: '2026-01-02T03:04:05.000Z',
            },
          ],
          more: false,
        })
      },
    })
    const opened = await list.list({ sessionKey: mainSessionKey('bot-a') })
    expect(seen).toEqual([{ limit: 1 }, { conversationId: 'conv-a' }])
    expect(opened).toMatchObject({
      ok: true,
      page: {
        artifacts: [
          { name: 'page.html', conversationTitle: 'Alpha', sessionKey: 'agent:bot-a:main' },
        ],
      },
    })
    seen.length = 0
    const team = await list.list({ sessionKey: teamSessionKey('bot-b', 'conv-b') })
    expect(seen).toEqual([{ conversationId: 'conv-b' }])
    expect(team).toMatchObject({
      ok: true,
      page: { artifacts: [{ conversationTitle: 'Desk' }] },
    })
    const missing = await list.list({ sessionKey: 'agent:nope:main' })
    expect(missing).toEqual({ ok: true, page: { artifacts: [], more: false } })
    expect(opened).toMatchObject({ page: { conversationId: 'conv-a' } })
  })

  it('names the conversation when that chat has no file artifacts', async () => {
    const list = createArtifactList({
      roster: () => roster,
      call: (): Promise<Result<'artifact.list'>> => Promise.resolve({ artifacts: [], more: false }),
    })
    expect(await list.list({ sessionKey: mainSessionKey('bot-a') })).toEqual({
      ok: true,
      page: { artifacts: [], more: false, conversationId: 'conv-a' },
    })
  })

  it('shows an NFD Korean file name as NFC', async () => {
    const composed = '계획.html'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    const list = createArtifactList({
      roster: () => roster,
      call: (params): Promise<Result<'artifact.list'>> => {
        if (params.limit === 1) return Promise.resolve({ artifacts: [], more: false })
        return Promise.resolve({
          artifacts: [
            {
              media: 'c'.repeat(64),
              name: decomposed,
              type: 'text/html',
              size: 4,
              conversation: 'conv-a',
              message: 'msg-nfd',
              sender: { kind: 'user' },
              time: '2026-01-02T03:04:05.000Z',
            },
          ],
          more: false,
        })
      },
    })
    const opened = await list.list({ sessionKey: mainSessionKey('bot-a') })
    expect(opened).toMatchObject({ ok: true, page: { artifacts: [{ name: composed }] } })
  })
})
