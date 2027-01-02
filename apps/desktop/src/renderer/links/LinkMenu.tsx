import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { usePortalContainer } from '../assistant/context'
import { PointerMenuAnchor } from '../assistant/PointerMenuAnchor'
import { useT } from '../i18n'
import { copyLink, openLinkInAside, openLinkInBrowserPane } from './openLink'
import { useAsideLabel } from './useAsideLabel'

export type LinkMenuAnchor = { readonly x: number; readonly y: number }

type LinkMenuProps = {
  readonly url: string
  readonly open: boolean
  readonly anchor: LinkMenuAnchor | null
  readonly onOpenChange: (open: boolean) => void
  readonly asideLabel?: string
}

export function LinkMenu({ url, open, anchor, onOpenChange, asideLabel }: LinkMenuProps) {
  const t = useT()
  const container = usePortalContainer()
  const defaultAside = useAsideLabel()
  const aside = asideLabel ?? defaultAside

  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <PointerMenuAnchor className="link-menu-anchor" x={anchor?.x} y={anchor?.y} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content className="menu" side="bottom" align="start" sideOffset={4}>
          <DropdownMenu.Item className="menu-item" onSelect={() => openLinkInBrowserPane(url)}>
            {t('browser.openInBrowserPane')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" onSelect={() => openLinkInAside(url)}>
            {aside}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => {
              void copyLink(url)
            }}
          >
            {t('browser.copyLink')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
