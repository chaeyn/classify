export const STICK_THRESHOLD_PX = 96

const BOTTOM_SLOP_PX = 4

export const JUMP_DISTANCE_PX = 320

export function jumpDistancePx(clientHeight: number): number {
  return Math.max(JUMP_DISTANCE_PX, clientHeight / 2)
}

export const PANE_SHOWN_EVENT = 'classify:pane-shown'

export type StickState = {
  following: boolean
  hasNew: boolean
  unseen: readonly string[]
}

const none: readonly string[] = []

export type StickEvent =
  | { type: 'opened'; pinToNewDivider: boolean }
  | { type: 'user-scroll-away' }
  | { type: 'near-bottom-changed'; near: boolean }
  | { type: 'content-grew'; newIds: readonly string[] }
  | { type: 'jump-to-latest' }
  | { type: 'user-sent' }

export type StickMetrics = {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export function distanceFromBottom(metrics: StickMetrics): number {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight
}

export function isNearBottom(metrics: StickMetrics, thresholdPx = STICK_THRESHOLD_PX): boolean {
  return distanceFromBottom(metrics) <= thresholdPx
}

export function isAtTrueBottom(metrics: StickMetrics, slopPx = BOTTOM_SLOP_PX): boolean {
  return distanceFromBottom(metrics) <= slopPx
}

export function isPastJumpDistance(metrics: StickMetrics): boolean {
  return distanceFromBottom(metrics) > jumpDistancePx(metrics.clientHeight)
}

export function resumesFollowing(metrics: StickMetrics): boolean {
  return isAtTrueBottom(metrics)
}

export function wheelScrollsAway(deltaY: number): boolean {
  return deltaY < 0
}

export function touchScrollsAway(deltaY: number): boolean {
  return deltaY > 0
}

export function reduceStick(state: StickState, event: StickEvent): StickState {
  switch (event.type) {
    case 'opened':
      return { following: !event.pinToNewDivider, hasNew: false, unseen: none }
    case 'user-scroll-away':
      return { ...state, following: false }
    case 'near-bottom-changed':
      if (event.near) return { following: true, hasNew: false, unseen: none }
      return { ...state, following: false }
    case 'content-grew': {
      if (state.following) return state
      const added = event.newIds.filter((id) => !state.unseen.includes(id))
      const unseen = added.length > 0 ? [...state.unseen, ...added] : state.unseen
      return { following: false, hasNew: true, unseen }
    }
    case 'jump-to-latest':
    case 'user-sent':
      return { following: true, hasNew: false, unseen: none }
  }
}

export function trailingUserSendId(
  items: ReadonlyArray<{
    kind: string
    message?: { id: string; role: string }
    delivery?: { state: string }
  }>,
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.kind !== 'bubble' || item.message?.role !== 'user') continue
    return item.delivery === undefined || item.delivery.state === 'sending' ? item.message.id : null
  }
  return null
}
