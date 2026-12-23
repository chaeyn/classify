import { isRemoteMedia, type LocalFileOpenFailure } from '../../shared/local-files'
import { t } from '../i18n'
import { showToast } from './toasts'

function extensionOf(name: string | undefined, path: string): string {
  const base = (name ?? path).split(/[\\/]/).at(-1) ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 && dot < base.length - 1 ? base.slice(dot).toLowerCase() : ''
}

function canChooseApp(): boolean {
  const platform = window.classify?.platform
  return platform === 'darwin' || platform === 'win32'
}

function folderLabel(): string {
  return window.classify?.platform === 'darwin'
    ? t('composer.open.showInFinder')
    : t('composer.open.showInFolder')
}

async function saveToDownloads(path: string, name?: string): Promise<void> {
  const saved = await window.classify?.localFiles?.saveToDownloads(path, name ?? 'file')
  if (saved?.ok) showToast(t('composer.open.savedToDownloads'))
  else showToast(saved?.error ?? t('composer.appUnavailable'), undefined, { tone: 'error' })
}

export async function openFile(path: string, name?: string): Promise<void> {
  const files = window.classify?.localFiles
  if (!files) return
  const result = await files.open(path, name)
  if (result.ok) {
    if (isRemoteMedia(path)) {
      showToast(t('composer.open.readOnly'), {
        label: t('composer.open.saveToDownloads'),
        run: () => void saveToDownloads(path, name),
      })
    }
    return
  }
  explainFailure(result.reason, path, name)
}

function explainFailure(reason: LocalFileOpenFailure, path: string, name?: string): void {
  const files = window.classify?.localFiles
  if (!files) return
  if (reason === 'no-app') {
    const type = extensionOf(name, path)
    showToast(
      type ? t('composer.open.noAppType', { type }) : t('composer.open.noApp'),
      { label: folderLabel(), run: () => void files.reveal(path, name) },
      {
        tone: 'error',
        ...(canChooseApp()
          ? {
              secondaryAction: {
                label: t('composer.open.openWith'),
                run: () => void files.openWith(path, name),
              },
            }
          : {}),
      },
    )
    return
  }
  if (reason === 'missing') {
    showToast(
      t('composer.open.missing'),
      isRemoteMedia(path)
        ? undefined
        : { label: t('composer.open.showFolder'), run: () => void files.reveal(path) },
      { tone: 'error' },
    )
    return
  }
  if (reason === 'remote') {
    showToast(
      t('composer.open.remote'),
      { label: t('composer.open.downloadAndOpen'), run: () => void openFile(path, name) },
      { tone: 'error' },
    )
    return
  }
  showToast(t('composer.open.failed'), undefined, { tone: 'error' })
}
