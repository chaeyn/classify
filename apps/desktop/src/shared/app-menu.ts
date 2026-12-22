export const APP_MENU_CHANNELS = {
  action: 'app-menu:action',
  invite: 'app-menu:invite',
  takeInvite: 'app-menu:take-invite',
  pairLink: 'app-menu:pair-link',
  takePairLink: 'app-menu:take-pair-link',
} as const

export const GUIDES_URL = 'https://github.com/chaeyn/classify/blob/main/docs/guide/README.md'

export type AppMenuAction =
  | 'new-tab'
  | 'close-tab'
  | 'reopen-closed-tab'
  | 'next-tab'
  | 'previous-tab'
  | 'settings'
  | 'sign-in-models'
  | 'sign-in-connectors'
  | 'feedback'
  | 'get-started'
  | 'shortcuts'
  | 'whats-new'

export type AppMenuApi = {
  onAction(listener: (action: AppMenuAction) => void): () => void
  onInvite(listener: () => void): () => void
  takeInvite(): Promise<string | null>
  onPairLink(listener: () => void): () => void
  takePairLink(): Promise<string | null>
}

export function parseAppMenuAction(raw: unknown): AppMenuAction | null {
  if (
    raw === 'new-tab' ||
    raw === 'close-tab' ||
    raw === 'reopen-closed-tab' ||
    raw === 'next-tab' ||
    raw === 'previous-tab' ||
    raw === 'settings' ||
    raw === 'sign-in-models' ||
    raw === 'sign-in-connectors' ||
    raw === 'feedback' ||
    raw === 'get-started' ||
    raw === 'shortcuts' ||
    raw === 'whats-new'
  ) {
    return raw
  }
  return null
}
