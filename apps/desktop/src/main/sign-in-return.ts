import { parsePairingLink } from '@chaeyn/classify-protocol'
import { APP_MENU_CHANNELS, type AppMenuAction } from '../shared/app-menu'
import { parseGatewayUrl } from '../shared/google-workspace'

export const RETURN_SCHEME = 'classify'
const LEGACY_RETURN_SCHEMES: readonly string[] = ['maru']
export const RETURN_SCHEMES: readonly string[] = [RETURN_SCHEME, ...LEGACY_RETURN_SCHEMES]

const RETURN_PROTOCOLS = new Set(RETURN_SCHEMES.map((scheme) => `${scheme}:`))

type SignInReturnTarget = 'models' | 'connectors'

export const SIGN_IN_RETURN_URLS: Readonly<Record<SignInReturnTarget, string>> = {
  models: `${RETURN_SCHEME}://sign-in?to=models`,
  connectors: `${RETURN_SCHEME}://sign-in?to=connectors`,
}

const ACTIONS: Readonly<Record<SignInReturnTarget, AppMenuAction>> = {
  models: 'sign-in-models',
  connectors: 'sign-in-connectors',
}

export type ReturnWindow = {
  isDestroyed(): boolean
  isMinimized(): boolean
  isVisible(): boolean
  restore(): void
  show(): void
  focus(): void
  webContents: { send(channel: string, ...args: unknown[]): void }
}

type SignInReturnDeps = {
  readonly getWindow: () => ReturnWindow | null
  readonly focusApp: () => void
  readonly channel: string
}

type SignInReturn = {
  open(url: string): boolean
  finished(): void
  takeInvite(): string | null
  takePairLink(): string | null
}

export function isReturnUrl(raw: string): boolean {
  try {
    return RETURN_PROTOCOLS.has(new URL(raw).protocol)
  } catch {
    return false
  }
}

export function returnTarget(raw: string): SignInReturnTarget | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (!RETURN_PROTOCOLS.has(url.protocol) || url.hostname !== 'sign-in') return null
  const to = url.searchParams.get('to')
  return to === 'models' || to === 'connectors' ? to : null
}

export function inviteGateway(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (
    !RETURN_PROTOCOLS.has(url.protocol) ||
    url.hostname !== 'connect' ||
    url.pathname !== '/google'
  ) {
    return null
  }
  return parseGatewayUrl(url.searchParams.get('gateway') ?? '')
}

function pairingLinkOf(raw: string): string | null {
  return parsePairingLink(raw) === null ? null : raw.trim()
}

export function returnUrlInArgv(argv: readonly string[]): string | null {
  return argv.find((arg) => isReturnUrl(arg)) ?? null
}

function bringToFront(window: ReturnWindow | null, focusApp: () => void): boolean {
  if (!window || window.isDestroyed()) return false
  if (window.isMinimized()) window.restore()
  if (!window.isVisible()) window.show()
  focusApp()
  window.focus()
  return true
}

export function createSignInReturn(deps: SignInReturnDeps): SignInReturn {
  let invite: string | null = null
  let pairLink: string | null = null
  return {
    open(url) {
      if (!isReturnUrl(url)) return false
      const pairing = pairingLinkOf(url)
      if (pairing !== null) pairLink = pairing
      const gateway = inviteGateway(url)
      if (gateway !== null) invite = gateway
      const window = deps.getWindow()
      if (!bringToFront(window, deps.focusApp) || !window) return true
      if (pairing !== null) window.webContents.send(APP_MENU_CHANNELS.pairLink)
      const target = returnTarget(url)
      if (target !== null) window.webContents.send(deps.channel, ACTIONS[target])
      if (gateway !== null) window.webContents.send(APP_MENU_CHANNELS.invite)
      return true
    },
    finished() {
      bringToFront(deps.getWindow(), deps.focusApp)
    },
    takeInvite() {
      const taken = invite
      invite = null
      return taken
    },
    takePairLink() {
      const taken = pairLink
      pairLink = null
      return taken
    },
  }
}
