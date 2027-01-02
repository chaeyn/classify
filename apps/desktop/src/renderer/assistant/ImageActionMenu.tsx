import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { isRemoteMedia } from '../../shared/local-files'
import { writeClipboardText } from '../clipboard'
import { useT } from '../i18n'
import type { PreviewImage } from './attachmentModel'
import { usePortalContainer } from './context'
import { PointerMenuAnchor } from './PointerMenuAnchor'
import { Icon } from './icons'
import { openImageTarget, previewOpenTarget, revealLocalImage, saveImageAs } from './imageActions'
import { showToast } from './toasts'
import { useImageCopy } from './useImageCopy'

export type MenuAnchor = { x: number; y: number }

export type ImageZoomAction = {
  readonly label: string
  readonly icon: 'zoomIn' | 'zoomOut'
  readonly disabled?: boolean
  readonly onSelect: () => void
}

export type ImageDetailEntry = {
  readonly key: string
  readonly label: string
  readonly value: string
}

async function copyDetailValue(value: string): Promise<boolean> {
  try {
    await writeClipboardText(value)
    return true
  } catch {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false
  }
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

export function ImageActionMenu({
  image,
  open,
  onOpenChange,
  anchor,
  onOpenInPane,
  revealLabel,
  localRevealOnly = false,
  zoomAction,
  details,
}: {
  image: PreviewImage
  open: boolean
  onOpenChange(open: boolean): void
  anchor: MenuAnchor | null
  onOpenInPane?: (() => void) | null
  revealLabel?: string
  localRevealOnly?: boolean
  zoomAction?: ImageZoomAction | null
  details?: readonly ImageDetailEntry[] | null
}) {
  const t = useT()
  const container = usePortalContainer()
  const openTarget = previewOpenTarget(image)
  const canReveal =
    Boolean(image.localPath) && (!localRevealOnly || !isRemoteMedia(image.localPath))
  const { copied, copy, reset } = useImageCopy()
  const hasDetails = Boolean(details && details.length > 0)

  return (
    <DropdownMenu.Root
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) reset()
      }}
    >
      <DropdownMenu.Trigger asChild>
        <PointerMenuAnchor
          className="attachment-thumb-menu-anchor"
          x={anchor?.x}
          y={anchor?.y}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content
          className={hasDetails ? 'menu lightbox-menu' : 'menu'}
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
        >
          <DropdownMenu.Item className="menu-item" onSelect={() => copy(image)}>
            <Icon name={copied ? 'check' : 'copy'} />
            <span className="menu-item-title">
              {copied ? t('common.copied') : t('composer.image.copy')}
            </span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" onSelect={() => saveImageAs(image)}>
            <Icon name="download" />
            <span className="menu-item-title">{t('composer.image.saveAs')}</span>
          </DropdownMenu.Item>
          {onOpenInPane && (
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => {
                onOpenChange(false)
                onOpenInPane()
              }}
            >
              <Icon name="globe" />
              <span className="menu-item-title">{t('composer.image.openDrawing')}</span>
            </DropdownMenu.Item>
          )}
          {openTarget && (
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => {
                void openImageTarget(openTarget, image.name)
              }}
            >
              <Icon name={openTarget.kind === 'http' ? 'globe' : 'file'} />
              <span className="menu-item-title">{t('composer.image.openInDefaultApp')}</span>
            </DropdownMenu.Item>
          )}
          {canReveal && (
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => {
                void revealLocalImage(image.localPath, image.name)
              }}
            >
              <Icon name="folder" />
              <span className="menu-item-title">{revealLabel ?? t('composer.image.reveal')}</span>
            </DropdownMenu.Item>
          )}
          {zoomAction && (
            <>
              <DropdownMenu.Separator className="menu-separator" />
              <DropdownMenu.Item
                className="menu-item"
                disabled={zoomAction.disabled}
                onSelect={zoomAction.onSelect}
              >
                <Icon name={zoomAction.icon} />
                <span className="menu-item-title">{zoomAction.label}</span>
              </DropdownMenu.Item>
            </>
          )}
          {hasDetails && details && (
            <>
              <DropdownMenu.Label className="menu-group-label">
                {t('composer.image.details')}
              </DropdownMenu.Label>
              {details.map((entry) => (
                <DropdownMenu.Item
                  key={entry.key}
                  className="menu-item lightbox-detail-row"
                  title={t('composer.image.copyDetailHint', { label: entry.label })}
                  onSelect={() => {
                    void copyDetailValue(entry.value).then((ok) => {
                      if (ok) showToast(t('composer.image.copiedDetail', { label: entry.label }))
                    })
                  }}
                >
                  <span className="lightbox-detail-label">{entry.label}</span>
                  <span className="lightbox-detail-value" data-untranslated="">
                    {entry.value}
                  </span>
                </DropdownMenu.Item>
              ))}
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
