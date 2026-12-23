import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import {
  filePreviewMaxBytes,
  filePreviewOf,
  type FilePreview,
  type FilePreviewTarget,
} from '../../../shared/file-preview'
import { fileKindIcon, fileKindOf } from '../../assistant/attachmentModel'
import { formatBytes } from '../../assistant/format'
import { Icon } from '../../assistant/icons'
import { showToast } from '../../assistant/toasts'
import { IconButton } from '../../assistant/ui'
import { writeClipboardText } from '../../clipboard'
import { useT, type MessageKey } from '../../i18n'
import { delimiterOf, parseTable } from './csv'
import { openInDefaultApp, readDocText, readFileBytes, saveFileAs } from './fileClient'
import { ImageView, MediaView, playableType } from './MediaView'
import { TextView } from './TextView'
import './files.css'

const PdfView = lazy(() => import('./PdfView').then((module) => ({ default: module.PdfView })))
const DocxView = lazy(() => import('./DocxView').then((module) => ({ default: module.DocxView })))

type Loaded =
  | { readonly state: 'loading' }
  | {
      readonly state: 'ready'
      readonly bytes: Uint8Array
      readonly text: string | null
      readonly url: string | null
    }
  | { readonly state: 'failed'; readonly message: string; readonly tooLarge: boolean }

const KIND_LABEL: Record<FilePreview['kind'], MessageKey> = {
  pdf: 'artifacts.file.kind.pdf',
  text: 'artifacts.file.kind.text',
  csv: 'artifacts.file.kind.csv',
  json: 'artifacts.file.kind.json',
  office: 'artifacts.file.kind.office',
  image: 'artifacts.file.kind.image',
  audio: 'artifacts.file.kind.audio',
  video: 'artifacts.file.kind.video',
  none: 'artifacts.file.kind.none',
}

const TEXT_KINDS: ReadonlySet<FilePreview['kind']> = new Set(['text', 'csv', 'json'])

const URL_KINDS: ReadonlySet<FilePreview['kind']> = new Set(['image', 'audio', 'video'])

const EMPTY = new Uint8Array(0)

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function isDocxTarget(target: { readonly name: string; readonly mimeType: string }): boolean {
  const mime = (target.mimeType.split(';')[0] ?? '').trim().toLowerCase()
  return /\.docx$/i.test(target.name.trim()) || mime === DOCX_MIME
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

function prettyJson(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return null
  }
}

function useFileBytes(target: FilePreviewTarget, preview: FilePreview): Loaded {
  const [loaded, setLoaded] = useState<{ key: string; value: Loaded } | null>(null)
  const docx = preview.kind === 'office' && isDocxTarget(target)
  const key = `${target.mediaId}|${preview.kind}|${docx ? 'docx' : ''}`
  useEffect(() => {
    if (preview.kind === 'none') return
    let cancelled = false
    let url: string | null = null
    const read: Promise<Loaded> =
      preview.kind === 'office' && !docx
        ? readDocText(target.mediaId).then((result) =>
            result.ok
              ? { state: 'ready', bytes: EMPTY, text: result.text, url: null }
              : { state: 'failed', message: result.error, tooLarge: result.tooLarge === true },
          )
        : readFileBytes(
            target.mediaId,
            preview.kind === 'office'
              ? filePreviewMaxBytes('office')
              : filePreviewMaxBytes(preview.kind),
          ).then((result) => {
            if (!result.ok) {
              return { state: 'failed', message: result.error, tooLarge: result.tooLarge === true }
            }
            if (URL_KINDS.has(preview.kind) && !cancelled) {
              url = URL.createObjectURL(
                new Blob([result.bytes as Uint8Array<ArrayBuffer>], {
                  type: playableType(target.mimeType),
                }),
              )
            }
            return {
              state: 'ready',
              bytes: result.bytes,
              text: TEXT_KINDS.has(preview.kind) ? decodeText(result.bytes) : null,
              url,
            }
          })
    void read.then((value) => {
      if (!cancelled) setLoaded({ key, value })
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [key, target.mediaId, target.mimeType, preview.kind, docx])
  return loaded?.key === key ? loaded.value : { state: 'loading' }
}

function FileCard({ target, message }: { target: FilePreviewTarget; message: string }) {
  const t = useT()
  return (
    <div className="file-card-wrap">
      <div className="file-card">
        <span className="file-card-icon" aria-hidden>
          <Icon name={fileKindIcon(fileKindOf(target))} size={28} />
        </span>
        <span className="file-card-name">{target.name}</span>
        <span className="file-card-meta">
          {[target.mimeType || null, target.size > 0 ? formatBytes(target.size) : null]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <p className="file-card-note">{message}</p>
        <button
          type="button"
          className="text-button"
          data-variant="primary"
          onClick={() => openInDefaultApp(target.mediaId, target.name)}
        >
          {t('artifacts.file.openDefault')}
        </button>
      </div>
    </div>
  )
}

function TableView({ text, target }: { text: string; target: FilePreviewTarget }) {
  const t = useT()
  const table = useMemo(
    () => parseTable(text, delimiterOf(target.name, target.mimeType, text)),
    [text, target.name, target.mimeType],
  )
  const [head, ...body] = table.rows
  const width = Math.max(0, ...table.rows.map((row) => row.length))
  const cells = (row: readonly string[]) => Array.from({ length: width }, (_, i) => row[i] ?? '')
  return (
    <div className="file-table-wrap">
      <table className="file-table">
        {head && (
          <thead>
            <tr>
              {cells(head).map((cell, index) => (
                <th key={index} scope="col">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {cells(row).map((cell, index) => (
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="file-table-note">
        {table.total > table.rows.length
          ? t('artifacts.file.rowsShown', { shown: body.length, total: table.total - 1 })
          : t('artifacts.file.rows', { count: Math.max(0, table.total - 1) })}
      </p>
    </div>
  )
}

function FileBody({
  target,
  preview,
  loaded,
  onText,
}: {
  target: FilePreviewTarget
  preview: FilePreview
  loaded: Loaded
  onText(text: string): void
}) {
  const t = useT()
  const [pdfFailure, setPdfFailure] = useState<{ bytes: Uint8Array; message: string } | null>(null)
  const [docxFailure, setDocxFailure] = useState<{ bytes: Uint8Array; message: string } | null>(
    null,
  )
  const [unplayable, setUnplayable] = useState<string | null>(null)
  const readyBytes = loaded.state === 'ready' ? loaded.bytes : null
  const pdfError = useCallback(
    (reason: 'password' | 'failed', message: string) => {
      if (!readyBytes) return
      setPdfFailure({
        bytes: readyBytes,
        message: reason === 'password' ? t('artifacts.file.password') : message,
      })
    },
    [readyBytes, t],
  )
  const docxError = useCallback(
    (message: string) => {
      if (!readyBytes) return
      setDocxFailure({ bytes: readyBytes, message })
    },
    [readyBytes],
  )
  const text = loaded.state === 'ready' ? (loaded.text ?? '') : ''

  if (preview.kind === 'none') {
    return (
      <FileCard
        target={target}
        message={
          preview.reason === 'too-large'
            ? t('artifacts.file.tooLarge')
            : t('artifacts.file.noPreview')
        }
      />
    )
  }
  if (loaded.state === 'loading') {
    return (
      <p className="file-status" role="status">
        {t('artifacts.file.loading', { name: target.name })}
      </p>
    )
  }
  if (loaded.state === 'failed') {
    return (
      <FileCard
        target={target}
        message={
          loaded.tooLarge
            ? t('artifacts.file.tooLarge')
            : t('artifacts.file.failed', { reason: loaded.message })
        }
      />
    )
  }
  if (preview.kind === 'pdf') {
    if (pdfFailure && pdfFailure.bytes === loaded.bytes) {
      return (
        <FileCard
          target={target}
          message={t('artifacts.file.failed', { reason: pdfFailure.message })}
        />
      )
    }
    return (
      <Suspense
        fallback={
          <p className="file-status" role="status">
            {t('artifacts.file.loading', { name: target.name })}
          </p>
        }
      >
        <PdfView bytes={loaded.bytes} onError={pdfError} />
      </Suspense>
    )
  }
  if (preview.kind === 'image' && loaded.url) {
    return <ImageView url={loaded.url} name={target.name} />
  }
  if ((preview.kind === 'audio' || preview.kind === 'video') && loaded.url) {
    const url = loaded.url
    if (unplayable === url) {
      return <FileCard target={target} message={t('artifacts.file.cannotPlay')} />
    }
    return (
      <MediaView
        kind={preview.kind}
        url={url}
        name={target.name}
        onError={() => setUnplayable(url)}
      />
    )
  }
  if (preview.kind === 'office') {
    if (!isDocxTarget(target)) return <OfficeView text={text} />
    if (docxFailure && docxFailure.bytes === loaded.bytes) {
      return <OfficeFallback target={target} message={docxFailure.message} onText={onText} />
    }
    return (
      <Suspense
        fallback={
          <p className="file-status" role="status">
            {t('artifacts.file.loading', { name: target.name })}
          </p>
        }
      >
        <DocxView bytes={loaded.bytes} onError={docxError} onText={onText} />
      </Suspense>
    )
  }
  if (preview.kind === 'csv') return <TableView text={text} target={target} />
  if (preview.kind === 'json') return <JsonView text={text} name={target.name} />
  return <TextView text={text} name={target.name} />
}

function OfficeFallback({
  target,
  message,
  onText,
}: {
  target: FilePreviewTarget
  message: string
  onText(text: string): void
}) {
  const t = useT()
  const [state, setState] = useState<Loaded>({ state: 'loading' })
  useEffect(() => {
    let cancelled = false
    void readDocText(target.mediaId).then((result) => {
      if (cancelled) return
      if (result.ok) {
        setState({ state: 'ready', bytes: EMPTY, text: result.text, url: null })
        onText(result.text)
      } else {
        setState({
          state: 'failed',
          message: result.error,
          tooLarge: result.tooLarge === true,
        })
      }
    })
    return () => {
      cancelled = true
    }
  }, [target.mediaId, onText])
  if (state.state === 'loading') {
    return (
      <p className="file-status" role="status">
        {t('artifacts.file.loading', { name: target.name })}
      </p>
    )
  }
  if (state.state === 'failed') {
    return (
      <FileCard
        target={target}
        message={
          state.tooLarge
            ? t('artifacts.file.tooLarge')
            : t('artifacts.file.failed', { reason: state.message || message })
        }
      />
    )
  }
  return <OfficeView text={state.text ?? ''} />
}

function OfficeView({ text }: { text: string }) {
  const t = useT()
  return (
    <div className="file-json file-office">
      <p className="file-json-note">{t('artifacts.file.officeNote')}</p>
      {text.trim() === '' ? (
        <p className="file-status">{t('artifacts.file.officeEmpty')}</p>
      ) : (
        <TextView text={text} name="extracted.txt" wrap />
      )}
    </div>
  )
}

function JsonView({ text, name }: { text: string; name: string }) {
  const t = useT()
  const pretty = useMemo(() => prettyJson(text), [text])
  return (
    <div className="file-json">
      {pretty === null && <p className="file-json-note">{t('artifacts.file.jsonInvalid')}</p>}
      <TextView text={pretty ?? text} name={pretty === null ? 'file.txt' : name} />
    </div>
  )
}

export function FilePane({ target }: { target: FilePreviewTarget }) {
  const t = useT()
  const preview = useMemo(() => filePreviewOf(target), [target])
  const loaded = useFileBytes(target, preview)
  const [docxText, setDocxText] = useState<{ key: string; text: string } | null>(null)
  const docxKey = `${target.mediaId}|${target.name}|${target.mimeType}`
  const onDocxText = useCallback(
    (text: string) => {
      setDocxText({ key: docxKey, text })
    },
    [docxKey],
  )
  const renderedText = docxText?.key === docxKey ? docxText.text : null
  const copyText = loaded.state === 'ready' ? (loaded.text ?? renderedText) : null
  const copyable = loaded.state === 'ready' && copyText !== null && copyText.trim() !== ''

  return (
    <div className="file-pane" data-preview={preview.kind}>
      <div className="file-pane-bar" role="toolbar" aria-label={t('artifacts.file.toolbar')}>
        <span className="file-pane-icon" aria-hidden>
          <Icon name={fileKindIcon(fileKindOf(target))} size={14} />
        </span>
        <span className="file-pane-name" title={target.name}>
          {target.name}
        </span>
        <span className="file-pane-meta">
          {[t(KIND_LABEL[preview.kind]), target.size > 0 ? formatBytes(target.size) : null]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="file-pane-actions">
          {copyable && (
            <IconButton
              label={t('artifacts.file.copyText')}
              icon="copy"
              iconSize={14}
              className="icon-button file-bar-button"
              onClick={() => {
                const text = copyText ?? ''
                void writeClipboardText(
                  preview.kind === 'json' ? (prettyJson(text) ?? text) : text,
                ).then(
                  () => showToast(t('common.copied')),
                  () => undefined,
                )
              }}
            />
          )}
          <IconButton
            label={t('artifacts.file.saveAs')}
            icon="download"
            iconSize={14}
            className="icon-button file-bar-button"
            onClick={() => void saveFileAs(target.mediaId, target.name)}
          />
          <IconButton
            label={t('artifacts.file.openDefault')}
            icon="file"
            iconSize={14}
            className="icon-button file-bar-button"
            onClick={() => openInDefaultApp(target.mediaId, target.name)}
          />
        </span>
      </div>
      <div className="file-pane-body">
        <FileBody target={target} preview={preview} loaded={loaded} onText={onDocxText} />
      </div>
    </div>
  )
}
