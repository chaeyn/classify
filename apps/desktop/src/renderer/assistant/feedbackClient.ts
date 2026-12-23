import type { FeedbackApi, FeedbackDraft } from '../../shared/feedback'
import { t } from '../i18n'
import { isFake } from './demoMode'
import { createFakeFeedbackApi } from './fakeFeedback'
import { showToast } from './toasts'

let fake: FeedbackApi | null = null
let preparing = false

export function feedbackApi(): FeedbackApi | null {
  if (isFake(new URLSearchParams(window.location.search).get('fake'))) {
    return (fake ??= createFakeFeedbackApi())
  }
  return window.classify?.feedback ?? null
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
    else setTimeout(resolve, 0)
  })
}

export async function prepareFeedback(api: FeedbackApi | null): Promise<FeedbackDraft | null> {
  if (preparing) return null
  preparing = true
  try {
    if (!api) throw new Error('The desktop bridge is missing.')
    await nextFrame()
    await nextFrame()
    return await api.prepare()
  } catch {
    showToast(t('feedback.prepareFailed'), undefined, { tone: 'error' })
    return null
  } finally {
    preparing = false
  }
}
