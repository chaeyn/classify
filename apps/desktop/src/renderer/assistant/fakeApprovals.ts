import type { ApprovalsApi, ApprovalsSnapshot } from '../../shared/approvals'
import { RELEASE_DESK_SEAT } from './fake'

export function fakeSeatApprovals(): ApprovalsApi {
  const snapshot: ApprovalsSnapshot = {
    state: 'connected',
    pending: [
      {
        id: 'fake-seat-approval',
        kind: 'plugin',
        agentId: 'trends',
        sessionKey: RELEASE_DESK_SEAT,
        action: 'npm run build:launch-page',
        detail: null,
        target: 'shell',
        severity: null,
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 10 * 60_000,
      },
    ],
  }
  return {
    snapshot: () => Promise.resolve(snapshot),
    onChange: () => () => undefined,
    resolve: () => Promise.resolve({ ok: true }),
    edit: () => Promise.resolve({ ok: false, reason: 'unsupported' }),
  }
}
