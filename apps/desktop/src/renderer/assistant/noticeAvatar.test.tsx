// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { NoticeAvatarBridge } from '../../shared/notice-avatar'
import {
  createNoticeAvatarSync,
  NOTICE_AVATAR_PIXELS,
  noticeAvatarSvg,
  type NoticeAvatarFace,
} from './noticeAvatar'

function parse(svg: string): Document {
  return new DOMParser().parseFromString(svg, 'image/svg+xml')
}

describe('noticeAvatarSvg', () => {
  it('draws the sidebar character as a standalone 2x SVG', () => {
    const svg = parse(noticeAvatarSvg({ avatarId: 'ball', colorSlot: 1 })).documentElement
    expect(svg.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg')
    expect(svg.getAttribute('viewBox')).toBe('0 0 100 100')
    expect(svg.getAttribute('width')).toBe(String(NOTICE_AVATAR_PIXELS))
    expect(svg.getAttribute('height')).toBe(String(NOTICE_AVATAR_PIXELS))
    expect(svg.querySelector('path')).not.toBeNull()
  })
})

describe('createNoticeAvatarSync', () => {
  const agents = [{ id: 'chief', name: 'Chief' }]

  it('draws each bot once and sends the png to the main process', async () => {
    const drawn: [string, string, string][] = []
    const bridge: NoticeAvatarBridge = {
      drawn: async (bot, key, png) => {
        drawn.push([bot, key, png])
      },
    }
    const draw = vi.fn(async () => 'data:image/png;base64,AAAA')
    const sync = createNoticeAvatarSync({ bridge, draw })
    const resolve = () => ({ avatarId: 'ball' as const, colorSlot: 1 })
    sync.sync(agents, resolve)
    sync.sync(agents, resolve)
    await vi.waitFor(() => expect(drawn).toHaveLength(1))
    expect(drawn[0]).toEqual(['chief', 'ball\n1', 'data:image/png;base64,AAAA'])
    expect(draw).toHaveBeenCalledTimes(1)
  })

  it('redraws when the bot look changes', async () => {
    const drawn: [string, string, string][] = []
    const bridge: NoticeAvatarBridge = {
      drawn: async (bot, key, png) => {
        drawn.push([bot, key, png])
      },
    }
    const sync = createNoticeAvatarSync({
      bridge,
      draw: async () => 'data:image/png;base64,BBBB',
    })
    let face: NoticeAvatarFace = { avatarId: 'ball', colorSlot: 1 }
    sync.sync(agents, () => face)
    await vi.waitFor(() => expect(drawn).toHaveLength(1))
    face = { avatarId: 'star', colorSlot: 2 }
    sync.sync(agents, () => face)
    await vi.waitFor(() => expect(drawn).toHaveLength(2))
    expect(drawn[1]?.[1]).toBe('star\n2')
  })
})
