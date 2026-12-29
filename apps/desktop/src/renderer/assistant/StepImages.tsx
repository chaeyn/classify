import { useEffect, useRef, useState } from 'react'
import type { AttachmentInfo } from '../../shared/assistant'
import {
  downscaleImageUrl,
  localPathOf,
  thumbSourceEdge,
  toPreviewImage,
  type PreviewImage,
} from './attachmentModel'
import { ImageLightbox } from './ImageLightbox'
import { useT } from '../i18n'

const MAX_SHOWN = 4
const DISPLAY_EDGE = 84

type ImageState = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'broken' }

type Props = {
  images: readonly AttachmentInfo[]
}

export function StepImages({ images }: Props) {
  const t = useT()
  const edge = thumbSourceEdge(DISPLAY_EDGE)
  const [inView, setInView] = useState(() => typeof IntersectionObserver !== 'function')
  const [states, setStates] = useState<Record<number, ImageState>>(() =>
    Object.fromEntries(images.map((_, index) => [index, { status: 'loading' }])),
  )
  const [lightbox, setLightbox] = useState<{ open: boolean; index: number }>({
    open: false,
    index: 0,
  })
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (inView) return
    const element = listRef.current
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
    const run = async () => {
      const entries = await Promise.all(
        images.map(async (image, index): Promise<[number, ImageState]> => {
          try {
            const source = image.url ?? null
            if (source) {
              const url = await downscaleImageUrl(source, edge, 'cover')
              return [index, { status: 'ready', url }]
            }
            const localPath = localPathOf(image)
            if (!localPath || !window.classify?.localFiles?.thumbnail) {
              return [index, { status: 'broken' }]
            }
            const result = await window.classify.localFiles.thumbnail(localPath, edge)
            if (!result.ok) return [index, { status: 'broken' }]
            return [index, { status: 'ready', url: result.url }]
          } catch {
            return [index, { status: 'broken' }]
          }
        }),
      )
      if (!cancelled) setStates(Object.fromEntries(entries))
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [inView, images, edge])

  const markBroken = (index: number) => {
    setStates((current) => ({ ...current, [index]: { status: 'broken' } }))
  }

  const shown = images.slice(0, MAX_SHOWN)
  const visible = shown.filter((_, index) => states[index]?.status !== 'broken')
  if (visible.length === 0) return null

  const gallery: PreviewImage[] = images.map((image, index) => {
    const state = states[index]
    const base = toPreviewImage(image)
    const src = state?.status === 'ready' ? state.url : (base?.src ?? image.url ?? '')
    return {
      src,
      name: image.name,
      size: image.size,
      mimeType: image.mimeType,
      alt: image.alt?.trim() || image.name,
      localPath: localPathOf(image),
      openUrl: base?.openUrl ?? null,
    }
  })

  return (
    <>
      <ul ref={listRef} className="step-images" aria-label={t('chat.work.images')}>
        {shown.map((image, index) => {
          const state = states[index]
          if (state?.status === 'broken') return null
          return (
            <li key={`${image.name}-${String(index)}`} className="step-image">
              {state?.status === 'ready' ? (
                <button
                  type="button"
                  className="step-image-button"
                  aria-label={t('chat.work.viewImage', { name: image.name })}
                  onClick={(event) => {
                    event.stopPropagation()
                    setLightbox({ open: true, index })
                  }}
                >
                  <img
                    src={state.url}
                    alt={image.alt?.trim() || image.name}
                    loading="lazy"
                    decoding="async"
                    onError={() => markBroken(index)}
                  />
                </button>
              ) : (
                <span
                  className="step-image-placeholder"
                  aria-label={t('chat.work.viewImage', { name: image.name })}
                  role="img"
                />
              )}
            </li>
          )
        })}
      </ul>
      <ImageLightbox
        images={gallery}
        index={lightbox.index}
        open={lightbox.open}
        onOpenChange={(open) => setLightbox((current) => ({ ...current, open }))}
        onIndexChange={(index) => setLightbox((current) => ({ ...current, index }))}
      />
    </>
  )
}
