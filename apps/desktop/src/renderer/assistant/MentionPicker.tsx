import { useEffect, useRef } from 'react'
import { botDisplayName } from '../../shared/botDisplayName'
import type { TeamMemberName } from '../../shared/teamRouting'
import { useT } from '../i18n'
import { AgentAvatar } from './Avatar'
import { mentionOptionId, type MentionTargetKind } from './teamMentions'

export function MentionPicker({
  id,
  target,
  options,
  activeIndex,
  onHover,
  onSelect,
}: {
  id: string
  target: MentionTargetKind
  options: readonly TeamMemberName[]
  activeIndex: number
  onHover(index: number): void
  onSelect(member: TeamMemberName): void
}) {
  const t = useT()
  const listRef = useRef<HTMLDivElement>(null)
  const activeMember = options[activeIndex]

  useEffect(() => {
    if (!activeMember) return
    const option = listRef.current?.querySelector<HTMLElement>(
      `#${CSS.escape(mentionOptionId(id, activeMember.id))}`,
    )
    option?.scrollIntoView?.({ block: 'nearest' })
  }, [activeMember, id])

  if (options.length === 0) return null

  return (
    <div
      ref={listRef}
      id={id}
      className="mention-picker"
      role="listbox"
      aria-label={target === 'team' ? t('composer.mentionTeam') : t('composer.mentionMember')}
    >
      {options.map((member, index) => {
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
            {target === 'team' ? (
              <span className="mention-option-mark" aria-hidden="true">
                #
              </span>
            ) : (
              <AgentAvatar id={member.id} name={visible} size="sm" />
            )}
            <span className="mention-option-name">{visible}</span>
          </div>
        )
      })}
    </div>
  )
}
