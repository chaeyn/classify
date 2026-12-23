import { Facet } from '@codemirror/state'
import { mediaPreviewUrl } from '../links/pendingPreview'
import {
  MEDIA_QUERY_DEVICE,
  MEDIA_QUERY_EXPIRES,
  MEDIA_QUERY_SIGNATURE,
} from '@chaeyn/classify-protocol'

const MEDIA_ID = /^[0-9a-f]{64}$/
const MEDIA_REF = /^maru:\/\/media\/([0-9a-f]{64})$/

export type MediaSignature = {
  readonly origin: string
  readonly device: string
  readonly expires: number
  readonly signature: string
}

export const documentMediaSignature = Facet.define<MediaSignature, MediaSignature | null>({
  combine: (values) => values[0] ?? null,
})

function mediaIdFromMarkdown(url: string): string | null {
  return MEDIA_REF.exec(url)?.[1] ?? null
}

export function signedMediaUrl(id: string, sign: MediaSignature): string | null {
  if (!MEDIA_ID.test(id)) return null
  if (sign.device.trim() === '' || sign.signature.trim() === '') return null
  if (!Number.isSafeInteger(sign.expires) || sign.expires < 0) return null
  let url: URL
  try {
    url = new URL(`/media/${id}`, sign.origin)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  url.search = ''
  url.hash = ''
  url.searchParams.set(MEDIA_QUERY_DEVICE, sign.device)
  url.searchParams.set(MEDIA_QUERY_EXPIRES, String(sign.expires))
  url.searchParams.set(MEDIA_QUERY_SIGNATURE, sign.signature)
  return url.toString()
}

export function previewImageSource(raw: string, sign: MediaSignature | null): string | null {
  const id = mediaIdFromMarkdown(raw)
  if (id) return mediaPreviewUrl(id) ?? (sign ? signedMediaUrl(id, sign) : null)
  if (/^https?:\/\//i.test(raw) || /^data:image\//i.test(raw)) return raw
  return null
}
