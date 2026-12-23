import { useEffect, useRef, useState } from 'react'
import {
  ARTIFACT_MARKDOWN_PATH,
  ARTIFACT_SOURCE_PATH,
  ARTIFACT_SVG_PATH,
  artifactMediaId,
  artifactSourceUrl,
  artifactUrl,
  artifactViewPath,
} from '../../shared/artifacts'
import { artifactZipName, saveArtifactDownload } from '../assistant/saveArtifact'
import { Icon } from '../assistant/icons'
import { Hint } from '../assistant/ui'
import { t as translate, useT } from '../i18n'
import './ArtifactControls.css'

type ArtifactControlsProps = {
  url: string
  title: string
  onNavigate: (url: string) => void
}

type Mode = 'preview' | 'source'

const COPIED_MS = 1600
const NAME_MAX = 80

function modeOf(url: string): Mode {
  try {
    return new URL(url).pathname === ARTIFACT_SOURCE_PATH ? 'source' : 'preview'
  } catch {
    return 'preview'
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const SAVE_EXTENSIONS: Readonly<Record<string, string>> = {
  [ARTIFACT_MARKDOWN_PATH]: 'md',
  [ARTIFACT_SVG_PATH]: 'svg',
}

function artifactSaveName(title: string, view: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\0]/g, '')
    .trim()
    .slice(0, NAME_MAX)
  return `${cleaned || 'page'}.${SAVE_EXTENSIONS[view] ?? 'html'}`
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    const bridge = window.classify?.clipboard
    if (!bridge) throw new Error(translate('browser.clipboardUnavailable'))
    await bridge.writeText(text)
  }
}

export function ArtifactControls({ url, title, onNavigate }: ArtifactControlsProps) {
  const t = useT()
  const mediaIdOfUrl = artifactMediaId(url)
  const mode = modeOf(url)
  const [status, setStatus] = useState<{ kind: 'copied' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const timer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    }
  }, [])

  if (!mediaIdOfUrl) return null
  const mediaId = mediaIdOfUrl
  const view = artifactViewPath(url)

  function switchTo(next: Mode): void {
    if (next === mode) return
    setStatus(null)
    onNavigate(next === 'source' ? artifactSourceUrl(mediaId, view) : artifactUrl(mediaId, view))
  }

  async function copy(): Promise<void> {
    if (busy) return
    setBusy(true)
    setStatus(null)
    try {
      const result = await window.classify?.artifacts.readText(mediaId)
      if (!result) throw new Error(t('browser.appUnavailable'))
      if (!result.ok) throw new Error(result.error)
      await copyText(result.text)
      setStatus({ kind: 'copied', text: t('common.copied') })
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setStatus(null), COPIED_MS)
    } catch (error) {
      setStatus({ kind: 'error', text: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  async function save(): Promise<void> {
    if (busy) return
    setBusy(true)
    setStatus(null)
    try {
      const result = await saveArtifactDownload(
        mediaId,
        artifactSaveName(title, view),
        artifactZipName(title),
      )
      if (!result.ok) setStatus({ kind: 'error', text: result.error })
    } catch (error) {
      setStatus({ kind: 'error', text: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="artifact-controls">
      {status && (
        <span
          className="artifact-controls-note"
          data-kind={status.kind}
          title={status.kind === 'error' ? status.text : undefined}
          role={status.kind === 'error' ? 'alert' : 'status'}
        >
          {status.text}
        </span>
      )}
      <div className="artifact-controls-switch" role="group" aria-label={t('browser.artifactView')}>
        <Hint label={t('browser.preview')}>
          <button
            type="button"
            className="icon-button"
            data-size="sm"
            aria-label={t('browser.preview')}
            aria-pressed={mode === 'preview'}
            onClick={() => switchTo('preview')}
          >
            <Icon name="eye" size={16} />
          </button>
        </Hint>
        <Hint label={t('browser.source')}>
          <button
            type="button"
            className="icon-button"
            data-size="sm"
            aria-label={t('browser.source')}
            aria-pressed={mode === 'source'}
            onClick={() => switchTo('source')}
          >
            <Icon name="fileCode" size={16} />
          </button>
        </Hint>
      </div>
      <Hint label={status?.kind === 'copied' ? t('common.copied') : t('browser.copySource')}>
        <button
          type="button"
          className="icon-button"
          data-size="sm"
          aria-label={t('browser.copySource')}
          disabled={busy}
          onClick={() => void copy()}
        >
          <Icon name={status?.kind === 'copied' ? 'check' : 'copy'} size={16} />
        </button>
      </Hint>
      <Hint label={t('browser.save')}>
        <button
          type="button"
          className="icon-button"
          data-size="sm"
          aria-label={t('browser.save')}
          disabled={busy}
          onClick={() => void save()}
        >
          <Icon name="download" size={16} />
        </button>
      </Hint>
    </div>
  )
}
