import { showToast } from '../assistant/toasts'
import { t as translate } from '../i18n'
import { openLinkInBrowserPane } from '../links/openLink'
import { registerAudioStopper } from './audioOwner'
import { readAloudDeps } from './client'
import { builtinEngine, engineName } from './engines'
import { createReadAloud, type ReadAloud, type ReadAloudNotice } from './readAloud'
import { VOICE_GUIDE_URL } from './VoiceButton'

const READ_ALOUD_GUIDE_URL = `${VOICE_GUIDE_URL}#set-up-replies-read-aloud`

export function readAloudNoticeText(notice: ReadAloudNotice): string {
  switch (notice.kind) {
    case 'outdated':
      return translate('system.updateNeeded.server')
    case 'not-installed':
      if (notice.engine === 'gpu-tts') return translate('voice.read.installGpu')
      return builtinEngine(notice.engine)
        ? translate('voice.read.installBuiltin')
        : translate('voice.read.notInstalled', { program: notice.engine })
    case 'no-model':
      return translate('voice.read.noModel', { engine: engineName(notice.engine) })
    case 'no-engine':
      return translate('voice.read.noEngine')
    case 'unspeakable':
      return translate('voice.read.unspeakable')
    case 'failed':
      return translate('voice.read.failed', { error: notice.error })
  }
}

function showReadAloudNotice(notice: ReadAloudNotice): void {
  const guide =
    notice.kind === 'not-installed' || notice.kind === 'no-model' || notice.kind === 'no-engine'
  showToast(
    readAloudNoticeText(notice),
    guide
      ? {
          label: translate('composer.voice.guide'),
          run: () => openLinkInBrowserPane(READ_ALOUD_GUIDE_URL),
        }
      : undefined,
    notice.kind === 'failed' ? { tone: 'error' } : {},
  )
}

let shared: ReadAloud | null | undefined

export function sharedReadAloud(): ReadAloud | null {
  if (shared === undefined) {
    const deps = readAloudDeps()
    shared = deps ? createReadAloud(deps, showReadAloudNotice) : null
    if (shared) {
      const reader = shared
      registerAudioStopper(() => reader.stop())
    }
  }
  return shared
}
