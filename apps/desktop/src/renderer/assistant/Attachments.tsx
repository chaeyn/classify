import { useEffect, useRef, useState, type Dispatch, type SetStateAction, useContext } from 'react'
import type { AttachmentInfo } from '../../shared/assistant'
import {
  ARTIFACT_MARKDOWN_PATH,
  ARTIFACT_PAGE_PATH,
  ARTIFACT_SVG_PATH,
  artifactKindOf,
  artifactUrl,
  type ArtifactKind,
  isArtifactFile,
} from '../../shared/artifacts'
import { isHttpUrl } from '../../shared/browser'
import { isRemoteMedia, parseServerMediaRef, PREVIEW_MAX_EDGE } from '../../shared/local-files'
import { openDocumentTab } from '../artifacts/commands'
import { openArtifactVersion, openUrlInPane } from '../workspace/workspaceStore'
import { recordArtifactOrigin, useArtifactOriginKey } from './artifactOrigins'
import { artifactZipName, saveArtifactDownload } from './saveArtifact'
import type { ArtifactVersion } from './artifactVersions'
import {
  downscaleImageUrl,
  fileKindIcon,
  THUMB_COVER_SOURCE_FACTOR,
  THUMB_DISPLAY_EDGE,
  thumbSourceEdge,
  fileKindOf,
  isPreviewable,
  localPathOf,
  messageImageEdge,
  scaledSize,
  toPreviewImage,
  uploadPercent,
  type PreviewImage,
  type UploadState,
} from './attachmentModel'
import { formatBytes } from './format'
import { Icon, type IconName } from './icons'
import { ImageActionMenu } from './ImageActionMenu'
import { openAttachment } from './openAttachment'
import { imageOpenTarget, openImageTarget, revealLocalImage, saveImageAs } from './imageActions'
import { ImageLightbox } from './ImageLightbox'
import { useT, type MessageKey } from '../i18n'
import { Hint, IconButton } from './ui'
import { ThreadContext } from './thread-context'
import { useImageCopy } from './useImageCopy'

async function revealAttachment(attachment: AttachmentInfo): Promise<void> {
  const localPath = localPathOf(attachment)
  if (!localPath || !window.classify?.localFiles) return
  await window.classify.localFiles.reveal(localPath, attachment.name)
}

type ChipProps = {
  attachment: AttachmentInfo
  removable?: boolean
  onRemove?: () => void
  upload?: UploadState
}

type Uploading = Extract<UploadState, { kind: 'uploading' }>

function UploadProgress({ name, upload }: { name: string; upload: Uploading }) {
  const t = useT()
  const percent = uploadPercent(upload)
  return (
    <span
      className="attachment-progress"
      role="progressbar"
      aria-label={t('composer.upload.uploading', { name })}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <span className="attachment-progress-fill" style={{ width: `${String(percent)}%` }} />
    </span>
  )
}

function CancelUpload({
  name,
  onCancel,
  className = 'chip-remove',
}: {
  name: string
  onCancel: () => void
  className?: string
}) {
  const t = useT()
  return (
    <IconButton
      className={className}
      label={t('composer.upload.cancelFile', { name })}
      icon="close"
      iconSize={12}
      onClick={onCancel}
    />
  )
}

function UploadChip({
  attachment,
  upload,
  onRemove,
}: {
  attachment: AttachmentInfo
  upload: Exclude<UploadState, { kind: 'ready' }>
  onRemove?: () => void
}) {
  const t = useT()
  const kind = fileKindOf(attachment)
  const name = attachment.name
  if (upload.kind === 'uploading') {
    return (
      <li className="attachment-chip" data-kind={kind} data-upload="uploading" data-removable>
        <span className="attachment-chip-static">
          <Icon name={fileKindIcon(kind)} size={14} />
          <span className="attachment-name">{name}</span>
          <span className="attachment-size attachment-percent">{`${String(uploadPercent(upload))}%`}</span>
        </span>
        <UploadProgress name={name} upload={upload} />
        {onRemove && <CancelUpload name={name} onCancel={onRemove} />}
      </li>
    )
  }
  return (
    <li className="attachment-chip" data-kind={kind} data-upload="failed" data-removable>
      <Hint label={upload.error}>
        <span className="attachment-chip-static">
          <Icon name="alert" size={14} />
          <span className="attachment-name">{name}</span>
          <span className="attachment-size attachment-failed">
            {t('composer.upload.failedShort')}
          </span>
        </span>
      </Hint>
      {onRemove && (
        <IconButton
          className="chip-remove"
          label={t('composer.removeFile', { name })}
          icon="close"
          iconSize={12}
          onClick={onRemove}
        />
      )}
    </li>
  )
}

const CARD_KINDS = {
  html: { path: ARTIFACT_PAGE_PATH, icon: 'globe', label: 'composer.artifact.page' },
  markdown: { path: ARTIFACT_MARKDOWN_PATH, icon: 'fileText', label: 'composer.artifact.markdown' },
  svg: { path: ARTIFACT_SVG_PATH, icon: 'image', label: 'composer.artifact.drawing' },
} as const satisfies Record<ArtifactKind, { path: string; icon: IconName; label: MessageKey }>

function ArtifactCard({
  attachment,
  mediaId,
  version,
}: {
  attachment: AttachmentInfo
  mediaId: string
  version?: ArtifactVersion
}) {
  const t = useT()
  const localPath = localPathOf(attachment)
  const documentId = attachment.document
  const card = documentId
    ? { path: '', icon: 'fileText' as const, label: 'composer.artifact.document' as const }
    : CARD_KINDS[artifactKindOf(attachment) ?? 'html']
  const title = attachment.name.replace(/\.(?:html?|md|markdown|svg)$/i, '') || attachment.name
  const url = artifactUrl(mediaId, card.path || ARTIFACT_MARKDOWN_PATH)
  const originKey = useArtifactOriginKey()
  const versionText =
    documentId || !version || version.total < 2
      ? null
      : t(version.isLatest ? 'composer.artifact.versionLatest' : 'composer.artifact.version', {
          index: version.index,
          total: version.total,
        })

  return (
    <li className="artifact-card">
      <span className="artifact-card-icon" aria-hidden>
        <Icon name={card.icon} size={16} />
      </span>
      <span className="artifact-card-text">
        <span className="artifact-card-title">{title}</span>
        <span className="artifact-card-meta">
          {versionText && <>{versionText} · </>}
          {t(card.label)}
          {attachment.size > 0 ? ` · ${formatBytes(attachment.size)}` : ''}
        </span>
      </span>
      {isRemoteMedia(localPath) && (
        <Hint label={t('composer.saveAs')}>
          <button
            type="button"
            className="attachment-chip-more"
            aria-label={t('composer.saveFile', { name: attachment.name })}
            onClick={() => {
              void saveArtifactDownload(mediaId, attachment.name, artifactZipName(title))
            }}
          >
            <Icon name="download" size={12} />
          </button>
        </Hint>
      )}
      <button
        type="button"
        className="text-button"
        data-variant="primary"
        aria-label={t('composer.openFile', { name: title })}
        onClick={() => {
          if (documentId) {
            openDocumentTab(documentId)
            return
          }
          recordArtifactOrigin(url, originKey)
          openArtifactVersion(url, version?.siblingUrls ?? [], { name: title })
        }}
      >
        {t('common.open')}
      </button>
    </li>
  )
}

function artifactMediaOf(attachment: AttachmentInfo): string | null {
  if (!isArtifactFile(attachment)) return null
  return parseServerMediaRef(attachment.ref)
}

function drawingUrlOf(attachment: AttachmentInfo): string | null {
  const mediaId = artifactMediaOf(attachment)
  if (!mediaId || artifactKindOf(attachment) !== 'svg') return null
  return artifactUrl(mediaId, ARTIFACT_SVG_PATH)
}

function AttachmentChip({ attachment, removable = false, onRemove, upload }: ChipProps) {
  const t = useT()
  if (upload && upload.kind !== 'ready') {
    return <UploadChip attachment={attachment} upload={upload} onRemove={onRemove} />
  }
  const kind = fileKindOf(attachment)
  const localPath = localPathOf(attachment)
  const http = attachment.url && isHttpUrl(attachment.url) ? attachment.url : null
  const canOpen = Boolean(localPath || http)
  const remote = isRemoteMedia(localPath)
  const canReveal = Boolean(localPath) && !remote

  const body = (
    <>
      <Icon name={fileKindIcon(kind)} size={14} />
      <span className="attachment-name">{attachment.name}</span>
      {attachment.size > 0 && (
        <span className="attachment-size">{formatBytes(attachment.size)}</span>
      )}
    </>
  )

  return (
    <li className="attachment-chip" data-removable={removable || undefined} data-kind={kind}>
      {canOpen ? (
        <button
          type="button"
          className="attachment-chip-open"
          onClick={() => {
            void openAttachment(attachment)
          }}
          aria-label={t('composer.openFile', { name: attachment.name })}
        >
          {body}
        </button>
      ) : (
        <span className="attachment-chip-static" title={t('composer.fileUnavailable')}>
          {body}
        </span>
      )}
      {canReveal && (
        <Hint label={t('composer.revealInFolder')}>
          <button
            type="button"
            className="attachment-chip-more"
            aria-label={t('composer.revealFileInFolder', { name: attachment.name })}
            onClick={() => {
              void revealAttachment(attachment)
            }}
          >
            <Icon name="folder" size={12} />
          </button>
        </Hint>
      )}
      {remote && (
        <Hint label={t('composer.saveAs')}>
          <button
            type="button"
            className="attachment-chip-more"
            aria-label={t('composer.saveFile', { name: attachment.name })}
            onClick={() => {
              void window.classify?.localFiles?.save(localPath, attachment.name)
            }}
          >
            <Icon name="download" size={12} />
          </button>
        </Hint>
      )}
      {removable && onRemove && (
        <button
          type="button"
          className="chip-remove"
          aria-label={t('composer.removeFile', { name: attachment.name })}
          onClick={onRemove}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </li>
  )
}

type ThumbProps = {
  attachment: AttachmentInfo
  attachmentIndex: number
  size: 'sm' | 'md'
  removable?: boolean
  onRemove?: () => void
  onOpen(): void
  setResolved: Dispatch<SetStateAction<Record<number, string>>>
  actions?: boolean
  upload?: UploadState
}

function ImageThumb({
  attachment,
  attachmentIndex,
  size,
  removable = false,
  onRemove,
  onOpen,
  setResolved,
  actions = false,
  upload,
}: ThumbProps) {
  const t = useT()
  const preview = toPreviewImage(attachment)
  const localPath = localPathOf(attachment)
  const drawingUrl = drawingUrlOf(attachment)
  const openDrawing = (): void => {
    if (!drawingUrl) return
    openUrlInPane(drawingUrl, { name: attachment.name.replace(/\.svg$/i, '') || attachment.name })
  }
  const sourceKey = preview?.src ?? null
  const resolveKey = `${sourceKey ?? ''}|${localPath ?? ''}`
  const edge = actions ? messageImageEdge() : thumbSourceEdge(THUMB_DISPLAY_EDGE[size])
  const fit = actions ? 'contain' : 'cover'
  const requestEdge = actions ? edge : Math.min(PREVIEW_MAX_EDGE, edge * THUMB_COVER_SOURCE_FACTOR)
  const thumbRef = useRef<HTMLLIElement>(null)
  const [inView, setInView] = useState(() => typeof IntersectionObserver !== 'function')
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
  const [displaySrc, setDisplaySrc] = useState<string | null>(() => sourceKey)
  const [localFailed, setLocalFailed] = useState(false)
  const [activeKey, setActiveKey] = useState(resolveKey)
  const [menuOpen, setMenuOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null)
  const { copied, copy } = useImageCopy()

  if (activeKey !== resolveKey) {
    setActiveKey(resolveKey)
    setBrokenSrc(null)
    setDisplaySrc(sourceKey)
    setLocalFailed(false)
  }
  const loadFailed = Boolean(displaySrc && brokenSrc === displaySrc)
  const unresolved = !displaySrc && !localPath

  useEffect(() => {
    if (inView) return
    const element = thumbRef.current
    if (!element) return
    const root = element.closest<HTMLElement>('.thread-scroll')
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setInView(true)
        observer.disconnect()
      },
      { root, rootMargin: '300px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [inView])

  useEffect(() => {
    if (!inView) return
    let cancelled = false
    let created: string | null = null

    const run = async () => {
      let source = sourceKey
      if (!source && localPath && window.classify?.localFiles) {
        const result = await window.classify.localFiles.thumbnail(localPath, requestEdge)
        if (cancelled) return
        if (!result.ok) {
          setDisplaySrc(null)
          setLocalFailed(true)
          return
        }
        const url = result.url
        if (scaledSize(result.width, result.height, edge, fit) === null) {
          setDisplaySrc(url)
          setResolved((current) =>
            current[attachmentIndex] === url ? current : { ...current, [attachmentIndex]: url },
          )
          return
        }
        source = url
      }
      if (!source) {
        if (!cancelled) {
          setDisplaySrc(null)
          if (localPath) setLocalFailed(true)
        }
        return
      }
      const scaled = await downscaleImageUrl(source, edge, fit)
      if (cancelled) {
        if (scaled !== source && scaled.startsWith('blob:')) URL.revokeObjectURL(scaled)
        return
      }
      if (scaled !== source && scaled.startsWith('blob:')) created = scaled
      setDisplaySrc(scaled)
      setResolved((current) =>
        current[attachmentIndex] === scaled ? current : { ...current, [attachmentIndex]: scaled },
      )
    }

    void run()
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
    }
  }, [inView, sourceKey, localPath, attachmentIndex, edge, fit, requestEdge, setResolved])

  if (loadFailed || unresolved || localFailed) {
    return (
      <AttachmentChip
        attachment={attachment}
        removable={removable}
        onRemove={onRemove}
        upload={upload}
      />
    )
  }
  const uploading = upload?.kind === 'uploading' ? upload : null

  const image: PreviewImage = {
    src: preview?.src || displaySrc || '',
    name: attachment.name,
    size: attachment.size,
    mimeType: attachment.mimeType,
    alt: preview?.alt ?? attachment.name,
    localPath,
    openUrl: preview?.openUrl ?? null,
  }
  const openTarget = imageOpenTarget(attachment)
  const canReveal = Boolean(localPath)

  const openMenuAt = (x: number, y: number) => {
    setAnchor({ x, y })
    setMenuOpen(true)
  }

  return (
    <li
      ref={thumbRef}
      className="attachment-thumb"
      data-size={size}
      data-upload={uploading ? 'uploading' : undefined}
      data-actions={actions || undefined}
      data-menu-open={menuOpen || undefined}
    >
      <div className="attachment-thumb-frame">
        <button
          type="button"
          className="attachment-thumb-button"
          onClick={onOpen}
          onContextMenu={
            actions
              ? (event) => {
                  event.preventDefault()
                  openMenuAt(event.clientX, event.clientY)
                }
              : undefined
          }
          aria-label={t('composer.openFile', { name: attachment.name })}
          aria-busy={!displaySrc || undefined}
          aria-haspopup={actions ? 'menu' : undefined}
          disabled={!displaySrc}
        >
          {displaySrc ? (
            <img
              className="attachment-thumb-image"
              src={displaySrc}
              alt={preview?.alt ?? attachment.name}
              loading="lazy"
              decoding="async"
              onError={() => setBrokenSrc(displaySrc)}
            />
          ) : null}
        </button>
        {actions && displaySrc && (
          <div
            className="attachment-thumb-actions"
            role="group"
            aria-label={t('composer.image.actionsFor', { name: attachment.name })}
          >
            <IconButton
              label={copied ? t('common.copied') : t('composer.image.copy')}
              icon={copied ? 'check' : 'copy'}
              iconSize={13}
              className="icon-button attachment-thumb-action attachment-thumb-action-direct"
              onClick={() => copy(image)}
            />
            <IconButton
              label={t('composer.saveAs')}
              icon="download"
              iconSize={13}
              className="icon-button attachment-thumb-action attachment-thumb-action-direct"
              onClick={() => saveImageAs(image)}
            />
            {openTarget && (
              <IconButton
                label={t('composer.image.openInDefaultApp')}
                icon={openTarget.kind === 'http' ? 'globe' : 'file'}
                iconSize={13}
                className="icon-button attachment-thumb-action attachment-thumb-action-direct"
                onClick={() => {
                  void openImageTarget(openTarget, attachment.name)
                }}
              />
            )}
            {canReveal && (
              <IconButton
                label={t('composer.image.reveal')}
                icon="folder"
                iconSize={13}
                className="icon-button attachment-thumb-action attachment-thumb-action-direct"
                onClick={() => {
                  void revealLocalImage(localPath, attachment.name)
                }}
              />
            )}
            {drawingUrl && (
              <IconButton
                label={t('composer.image.openDrawing')}
                icon="image"
                iconSize={13}
                className="icon-button attachment-thumb-action attachment-thumb-action-direct"
                onClick={openDrawing}
              />
            )}
            <IconButton
              label={t('composer.moreActions')}
              icon="more"
              iconSize={13}
              className="icon-button attachment-thumb-action attachment-thumb-action-more"
              onClick={(event) => {
                const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                openMenuAt(rect.left, rect.bottom)
              }}
            />
          </div>
        )}
        {uploading && (
          <div className="attachment-thumb-upload">
            <span className="attachment-percent">{`${String(uploadPercent(uploading))}%`}</span>
            <UploadProgress name={attachment.name} upload={uploading} />
          </div>
        )}
      </div>
      {uploading && onRemove ? (
        <CancelUpload
          name={attachment.name}
          onCancel={onRemove}
          className="chip-remove attachment-thumb-remove"
        />
      ) : null}
      {!uploading && removable && onRemove && (
        <button
          type="button"
          className="chip-remove attachment-thumb-remove"
          aria-label={t('composer.removeFile', { name: attachment.name })}
          onClick={onRemove}
        >
          <Icon name="close" size={12} />
        </button>
      )}
      {actions && (
        <ImageActionMenu
          image={image}
          open={menuOpen}
          onOpenChange={(next) => {
            setMenuOpen(next)
            if (!next) setAnchor(null)
          }}
          anchor={anchor}
          onOpenInPane={drawingUrl ? openDrawing : null}
        />
      )}
    </li>
  )
}

type ListProps = {
  attachments: AttachmentInfo[]
  label: string
  size?: 'sm' | 'md'
  removable?: boolean
  onRemove?(index: number): void
  placement?: 'inline' | 'above-bubble'
  uploads?: readonly UploadState[]
}

export function AttachmentList({
  attachments,
  label,
  size = 'md',
  removable = false,
  onRemove,
  placement = 'inline',
  uploads,
}: ListProps) {
  const { artifactVersions } = useContext(ThreadContext)
  const [lightbox, setLightbox] = useState<{ open: boolean; index: number }>({
    open: false,
    index: 0,
  })
  const [resolved, setResolved] = useState<Record<number, string>>({})

  if (!attachments.length) return null

  const gallery = attachments.flatMap((attachment, attachmentIndex) => {
    const base = toPreviewImage(attachment)
    const src = base?.src ?? resolved[attachmentIndex]
    if (!src || !isPreviewable(attachment)) return []
    const image: PreviewImage = {
      src,
      name: attachment.name,
      size: attachment.size,
      mimeType: attachment.mimeType,
      alt: attachment.alt?.trim() || attachment.name,
      localPath: localPathOf(attachment),
      openUrl: base?.openUrl ?? null,
    }
    return [{ attachmentIndex, image }]
  })

  const openAt = (attachmentIndex: number) => {
    const index = gallery.findIndex((entry) => entry.attachmentIndex === attachmentIndex)
    if (index >= 0) setLightbox({ open: true, index })
  }

  const message = size !== 'sm' && placement === 'above-bubble'
  const listClass =
    size === 'sm' ? 'composer-files' : message ? 'message-images' : 'attachment-list'
  const imageCount = attachments.filter(isPreviewable).length
  const columns =
    message && imageCount > 1 ? (imageCount === 2 || imageCount === 4 ? '2' : '3') : undefined

  return (
    <>
      <ul className={listClass} aria-label={label} data-columns={columns}>
        {attachments.map((attachment, index) => {
          const mediaId = artifactMediaOf(attachment)
          const upload = uploads?.[index]
          return isPreviewable(attachment) && upload?.kind !== 'failed' ? (
            <ImageThumb
              upload={upload}
              key={`${attachment.name}-${index}`}
              attachment={attachment}
              attachmentIndex={index}
              size={size}
              removable={removable}
              onRemove={onRemove ? () => onRemove(index) : undefined}
              onOpen={() => openAt(index)}
              setResolved={setResolved}
              actions={placement === 'above-bubble'}
            />
          ) : !removable && mediaId ? (
            <ArtifactCard
              key={`${attachment.name}-${index}`}
              attachment={attachment}
              mediaId={mediaId}
              version={artifactVersions.get(mediaId)}
            />
          ) : (
            <AttachmentChip
              key={`${attachment.name}-${index}`}
              attachment={attachment}
              removable={removable}
              onRemove={onRemove ? () => onRemove(index) : undefined}
              upload={upload}
            />
          )
        })}
      </ul>
      <ImageLightbox
        images={gallery.map((entry) => entry.image)}
        index={lightbox.index}
        open={lightbox.open}
        onOpenChange={(open) => setLightbox((current) => ({ ...current, open }))}
        onIndexChange={(index) => setLightbox((current) => ({ ...current, index }))}
      />
    </>
  )
}
