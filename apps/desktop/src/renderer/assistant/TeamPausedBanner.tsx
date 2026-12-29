import { useRef, useState } from 'react'
import { TEAM_PLAN_CANCEL_METHOD } from '../../shared/assistant'
import { useT } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { useAssistant } from './context'
import { showToast } from './toasts'

export function TeamPausedBanner({ postId }: { postId: string }) {
  const t = useT()
  const { store } = useAssistant()
  const cancelFeature = useServerFeature(TEAM_PLAN_CANCEL_METHOD)
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const cancel = async () => {
    if (pendingRef.current) return
    pendingRef.current = true
    setPending(true)
    try {
      const result = await store.cancelTeamPlan(postId)
      if (!result.ok) {
        showToast(t('chat.teamPlan.cancelFailed', { error: result.error }), undefined, {
          tone: 'error',
        })
      }
    } catch (error) {
      showToast(
        t('chat.teamPlan.cancelFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
        undefined,
        { tone: 'error' },
      )
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }
  return (
    <div
      className="team-plan-banner"
      role="status"
      aria-label={t('chat.teamPlan.pausedLabel')}
      data-testid="team-plan-banner"
    >
      <span className="team-plan-banner-text">{t('chat.teamPlan.paused')}</span>
      {cancelFeature.kind === 'ready' && (
        <button
          type="button"
          className="team-plan-banner-cancel"
          disabled={pending}
          onClick={() => void cancel()}
        >
          {t('chat.teamPlan.cancel')}
        </button>
      )}
    </div>
  )
}
