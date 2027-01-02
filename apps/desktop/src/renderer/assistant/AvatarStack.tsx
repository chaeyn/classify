import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { AgentAvatar, type AvatarSize } from './Avatar'
import { StatusMark, type ActiveBotStatus } from './StatusMark'

type StackMember = { id: string; name: string }

type Departing = { member: StackMember; index: number }

function sameIds(a: readonly StackMember[], b: readonly StackMember[]): boolean {
  return a.length === b.length && a.every((member, index) => member.id === b[index]?.id)
}

function useDeparting(members: readonly StackMember[]) {
  const [state, setState] = useState<{
    members: readonly StackMember[]
    departing: readonly Departing[]
  }>(() => ({ members, departing: [] }))
  let { departing } = state
  if (!sameIds(state.members, members)) {
    const present = new Set(members.map((member) => member.id))
    departing = [
      ...state.departing.filter(({ member }) => !present.has(member.id)),
      ...state.members.flatMap((member, index) =>
        present.has(member.id) ? [] : [{ member, index }],
      ),
    ]
    setState({ members, departing })
  }
  const finish = useCallback((id: string) => {
    setState((current) => ({
      ...current,
      departing: current.departing.filter(({ member }) => member.id !== id),
    }))
  }, [])
  return { departing, finish }
}

function StackItem({
  member,
  size,
  layer,
  entering,
  animated,
  onDeparted,
}: {
  member: StackMember
  size: AvatarSize
  layer: number
  entering: boolean
  animated?: boolean
  onDeparted?: (id: string) => void
}) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!onDeparted) return
    const animations = ref.current?.getAnimations?.() ?? []
    if (animations.length === 0) {
      onDeparted(member.id)
      return
    }
    let live = true
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (live) onDeparted(member.id)
    })
    return () => {
      live = false
    }
  }, [member.id, onDeparted])
  return (
    <span
      ref={ref}
      className="avatar-stack-item"
      data-entering={entering ? '' : undefined}
      data-departing={onDeparted ? '' : undefined}
      style={{ zIndex: layer }}
    >
      <AgentAvatar
        id={member.id}
        name={member.name}
        size={size}
        variant={animated ? 'animated-character' : undefined}
      />
    </span>
  )
}

type TileCell =
  | 'single'
  | 'middle-left'
  | 'middle-right'
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'more'

const GRID_CELLS: readonly TileCell[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']

const OVERFLOW_CELLS: readonly TileCell[] = ['top-left', 'top-right', 'bottom-left', 'more']

const TILE_LAYOUTS: Record<number, readonly TileCell[]> = {
  1: ['single'],
  2: ['middle-left', 'middle-right'],
  3: ['top-center', 'bottom-left', 'bottom-right'],
  4: GRID_CELLS,
}

const ACTIVE_CELLS: readonly TileCell[] = ['top-left', 'top-right', 'bottom-right']

export function TeamAvatarTile({
  members,
  status,
  statusLabel,
}: {
  members: readonly StackMember[]
  status?: ActiveBotStatus
  statusLabel?: string
}) {
  const count = members.length
  if (status) {
    return (
      <span
        className="team-avatar-tile"
        data-count={String(count)}
        data-status={status}
        aria-hidden="true"
      >
        {members.slice(0, 3).map((member, index) => (
          <span key={member.id} className="team-avatar-cell" data-cell={ACTIVE_CELLS[index]}>
            <AgentAvatar id={member.id} name={member.name} size="sm" variant="character" />
          </span>
        ))}
        <span className="team-avatar-cell team-avatar-mark" data-cell="bottom-left">
          <StatusMark status={status} label={statusLabel} className="team-status-mark" />
        </span>
      </span>
    )
  }
  const layout = count >= 5 ? OVERFLOW_CELLS : (TILE_LAYOUTS[count] ?? [])
  const shown = count >= 5 ? members.slice(0, 3) : members
  const overflow = count - shown.length
  return (
    <span className="team-avatar-tile" data-count={String(count)} aria-hidden="true">
      {layout.map((cell, index) => {
        if (cell === 'more') {
          return (
            <span key={cell} className="team-avatar-cell" data-cell={cell}>
              <span className="team-avatar-more">+{String(overflow)}</span>
            </span>
          )
        }
        const member = shown[index]
        if (!member) return null
        return (
          <span key={cell} className="team-avatar-cell" data-cell={cell}>
            <AgentAvatar
              id={member.id}
              name={member.name}
              size={count === 1 ? 'md' : 'sm'}
              variant="character"
            />
          </span>
        )
      })}
    </span>
  )
}

export function AvatarStack({
  members,
  size,
  max,
  animated = false,
}: {
  members: readonly StackMember[]
  size: AvatarSize
  max?: number
  animated?: boolean
}) {
  const shown = max === undefined ? members : members.slice(0, max)
  const overflow = members.length - shown.length
  const [initial] = useState(() => new Set(shown.map((member) => member.id)))
  const { departing, finish } = useDeparting(shown)
  const slots = shown.map((member) => ({ member, leaving: false }))
  for (const { member, index } of departing) {
    slots.splice(Math.min(index, slots.length), 0, { member, leaving: true })
  }
  return (
    <span className="avatar-stack" data-size={size} aria-hidden="true">
      {slots.map(({ member, leaving }, index) => (
        <StackItem
          key={member.id}
          member={member}
          size={size}
          layer={slots.length - index}
          entering={!initial.has(member.id)}
          animated={animated}
          onDeparted={leaving ? finish : undefined}
        />
      ))}
      {overflow > 0 && <span className="avatar-stack-more">+{String(overflow)}</span>}
    </span>
  )
}
