import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { resolveBotAppearance, type ResolvedBotAppearance } from '../../shared/bot-appearance'
import type { Agent } from '../../shared/assistant'
import type { NoticeAvatarBridge } from '../../shared/notice-avatar'
import { CharacterAvatarIcon } from './avatars'
import { useBotAppearanceMap } from './botAppearance'

const SVG_NS = 'http://www.w3.org/2000/svg'

const NOTICE_AVATAR_POINTS = 96
const NOTICE_AVATAR_SCALE = 2
export const NOTICE_AVATAR_PIXELS = NOTICE_AVATAR_POINTS * NOTICE_AVATAR_SCALE

export type NoticeAvatarFace = Pick<ResolvedBotAppearance, 'avatarId' | 'colorSlot'>

export function noticeAvatarSvg({ avatarId, colorSlot }: NoticeAvatarFace): string {
  const host = document.createElement('div')
  const root = createRoot(host)
  flushSync(() =>
    root.render(<CharacterAvatarIcon id={avatarId} colorSlot={colorSlot} animated={false} />),
  )
  const svg = host.querySelector('svg')
  svg?.setAttribute('xmlns', SVG_NS)
  svg?.setAttribute('width', String(NOTICE_AVATAR_PIXELS))
  svg?.setAttribute('height', String(NOTICE_AVATAR_PIXELS))
  const markup = svg?.outerHTML ?? ''
  root.unmount()
  return markup
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

async function drawNoticeAvatar(face: NoticeAvatarFace): Promise<string> {
  const svg = noticeAvatarSvg(face)
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
  const canvas = document.createElement('canvas')
  canvas.width = NOTICE_AVATAR_PIXELS
  canvas.height = NOTICE_AVATAR_PIXELS
  const context = canvas.getContext('2d')
  if (!context) throw new Error('no 2d canvas')
  context.drawImage(image, 0, 0, NOTICE_AVATAR_PIXELS, NOTICE_AVATAR_PIXELS)
  return canvas.toDataURL('image/png')
}

type NoticeAvatarSync = {
  sync(
    agents: readonly Pick<Agent, 'id' | 'name'>[],
    resolve: (agentId: string, agentName: string) => NoticeAvatarFace,
  ): void
}

export function createNoticeAvatarSync({
  bridge,
  draw = drawNoticeAvatar,
}: {
  bridge: NoticeAvatarBridge
  draw?: (face: NoticeAvatarFace) => Promise<string>
}): NoticeAvatarSync {
  const sent = new Map<string, string>()
  const inFlight = new Set<string>()
  return {
    sync(agents, resolve) {
      for (const agent of agents) {
        const face: NoticeAvatarFace = resolve(agent.id, agent.name)
        const key = `${face.avatarId}\n${face.colorSlot}`
        const flight = `${agent.id}\n${key}`
        if (sent.get(agent.id) === key || inFlight.has(flight)) continue
        inFlight.add(flight)
        void draw(face)
          .then(async (png) => {
            await bridge.drawn(agent.id, key, png)
            sent.set(agent.id, key)
          })
          .catch(() => undefined)
          .finally(() => inFlight.delete(flight))
      }
    },
  }
}

export function useNoticeAvatars(agents: readonly Pick<Agent, 'id' | 'name'>[]): void {
  const appearances = useBotAppearanceMap()
  const bridge =
    typeof window !== 'undefined' && window.classify?.platform === 'darwin'
      ? window.classify.noticeAvatars
      : undefined
  const sync = useRef<NoticeAvatarSync | null>(null)
  useEffect(() => {
    if (!bridge) return
    const current = (sync.current ??= createNoticeAvatarSync({ bridge }))
    current.sync(agents, (agentId, agentName) =>
      resolveBotAppearance(agentId, agentName, appearances[agentId]),
    )
  }, [bridge, agents, appearances])
}
