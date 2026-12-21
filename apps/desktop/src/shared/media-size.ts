export const MEDIA_SIZE_CHANNEL = 'media:size'

type MediaSizeView = {
  readonly files: number
  readonly bytes: number
}

export type MediaSizeResult =
  { readonly ok: true; readonly size: MediaSizeView } | { readonly ok: false }

export type MediaApi = {
  size(): Promise<MediaSizeResult>
}
