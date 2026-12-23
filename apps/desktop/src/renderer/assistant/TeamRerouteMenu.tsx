import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import type { TeamRoute } from '@chaeyn/classify-protocol'
import { useContext } from 'react'
import { useT } from '../i18n'
import { useTypesafeStatus } from '../typesafe/client'
import { useServerFeature } from '../update/useServerFeature'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import { requestOpenSettings } from './settingsNav'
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
  const container = usePortalContainer()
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
      <DropdownMenu.Sub>
        <DropdownMenu.SubTrigger className="menu-item" disabled={busy}>
          <Icon name="subagents" />
          <span className="menu-item-title">{t('chat.teamRoute.letAnswer')}</span>
          <Icon name="chevronRight" size={12} />
        </DropdownMenu.SubTrigger>
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.SubContent className="menu" sideOffset={6}>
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
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => requestOpenSettings('keys')}
                >
                  <span className="menu-item-title">{t('typesafe.hint')}</span>
                </DropdownMenu.Item>
              </>
            )}
          </DropdownMenu.SubContent>
        </DropdownMenu.Portal>
      </DropdownMenu.Sub>
    </>
  )
}
