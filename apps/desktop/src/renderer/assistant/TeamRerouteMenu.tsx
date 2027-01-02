import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import type { TeamRoute } from '@chaeyn/classify-protocol'
import { useContext } from 'react'
import { useT } from '../i18n'
import { useTypesafeStatus } from '../typesafe/client'
import { useServerFeature } from '../update/useServerFeature'
import { Icon } from './icons'
import { requestOpenSettings } from './settingsNav'
import { SubMenu } from './SubMenu'
import { ThreadContext } from './thread-context'

export function TeamRerouteMenuItem({
  route,
  busy,
  onSelect,
}: {
  route: TeamRoute
  busy: boolean
  onSelect(bot: string): void
}) {
  const t = useT()
  const { mentionMembers } = useContext(ThreadContext)
  const feature = useServerFeature('team.reroute')
  const typesafe = useServerFeature('typesafe.get')
  const askKey = typesafe.kind === 'ready' && route.backend !== 'jev'
  const jevOff = useTypesafeStatus(askKey) === 'none' && askKey
  const answering = new Set(
    route.roles.filter((item) => item.role === 'answer').map((item) => item.bot),
  )
  const candidates = mentionMembers.filter((member) => !answering.has(member.id))
  if (feature.kind !== 'ready' || candidates.length === 0) return null
  return (
    <>
      <DropdownMenu.Separator className="menu-separator" />
      <SubMenu
        trigger={
          <>
            <Icon name="subagents" />
            <span className="menu-item-title">{t('chat.teamRoute.letAnswer')}</span>
            <Icon name="chevronRight" size={12} />
          </>
        }
        disabled={busy}
      >
        {candidates.map((member) => (
          <DropdownMenu.Item
            key={member.id}
            className="menu-item"
            disabled={busy}
            onSelect={() => onSelect(member.id)}
          >
            <span className="menu-item-title">
              {t('chat.teamRoute.letNameAnswer', { name: member.displayName || member.name })}
            </span>
          </DropdownMenu.Item>
        ))}
        {jevOff && (
          <>
            <DropdownMenu.Separator className="menu-separator" />
            <DropdownMenu.Item className="menu-item" onSelect={() => requestOpenSettings('keys')}>
              <span className="menu-item-title">{t('typesafe.hint')}</span>
            </DropdownMenu.Item>
          </>
        )}
      </SubMenu>
    </>
  )
}
