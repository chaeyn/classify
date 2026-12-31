import type { ElicitationAction, ElicitationState } from '../../shared/elicitations'
import type { MessageKey } from '../i18n'

export type ElicitationOutcome =
  'accepted' | 'declined' | 'cancelled' | 'expired' | 'already-answered'

export const OUTCOME_KEYS: Record<ElicitationOutcome, MessageKey> = {
  accepted: 'elicitations.resolved.accepted',
  declined: 'elicitations.resolved.declined',
  cancelled: 'elicitations.resolved.cancelled',
  expired: 'elicitations.resolved.expired',
  'already-answered': 'elicitations.resolved.alreadyAnswered',
}

export function outcomeOfState(state: ElicitationState): ElicitationOutcome | null {
  switch (state) {
    case 'accepted':
      return 'accepted'
    case 'declined':
      return 'declined'
    case 'cancelled':
      return 'cancelled'
    case 'expired':
      return 'expired'
    case 'pending':
      return null
  }
}

export function outcomeOfAction(action: ElicitationAction): ElicitationOutcome {
  switch (action) {
    case 'accept':
      return 'accepted'
    case 'decline':
      return 'declined'
    case 'cancel':
      return 'cancelled'
  }
}
