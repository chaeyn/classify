import { useEffect, useRef } from 'react'
import { botDisplayName } from '../../shared/botDisplayName'
import type { TeamMemberName } from '../../shared/teamRouting'
import { useT } from '../i18n'
import { AgentAvatar } from './Avatar'
import { mentionOptionId } from './teamMentions'

export function MentionPicker({
  id,
  members,
  activeIndex,
  onHover,
  onSelect,
}: {
  id: string
  members: readonly TeamMemberName[]
  activeIndex: number
  onHover(index: number): void
  onSelect(member: TeamMemberName): void
}) {
  const t = useT()
  const listRef = useRef<HTMLDivElement>(null)
  const activeMember = members[activeIndex]

  useEffect(() => {
    if (!activeMember) return
    const option = listRef.current?.querySelector<HTMLElement>(
      `#${CSS.escape(mentionOptionId(id, activeMember.id))}`,
    )
    option?.scrollIntoView?.({ block: 'nearest' })
  }, [activeMember, id])

  if (members.length === 0) return null

  return (
    <div
      ref={listRef}
      id={id}
      className="mention-picker"
      role="listbox"
      aria-label={t('composer.mentionMember')}
    >
      {members.map((member, index) => {
        const selected = index === activeIndex
        const visible = botDisplayName(member.displayName, member.name)
        return (
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
          <div
            key={member.id}
            id={mentionOptionId(id, member.id)}
            role="option"
            aria-selected={selected}
            className="mention-option"
            data-highlighted={selected || undefined}
            onMouseDown={(event) => event.preventDefault()}
            onPointerMove={() => onHover(index)}
            onClick={() => onSelect(member)}
          >
            <AgentAvatar id={member.id} name={visible} size="sm" />
            <span className="mention-option-name">{visible}</span>
          </div>
        )
      })}
    </div>
  )
}
