export type MacServerStep = 'copy' | 'start' | 'swap' | 'connect' | 'join'

export type MacServerRole = 'main' | 'joined' | 'alone'

export type MacServerStatus =
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'off' }
  | { readonly kind: 'working'; readonly step: MacServerStep; readonly version: string }
  | { readonly kind: 'waiting'; readonly version: string; readonly workers: number }
  | {
      readonly kind: 'ready'
      readonly version: string
      readonly role: MacServerRole
      readonly newer: boolean
    }
  | { readonly kind: 'failed'; readonly step: MacServerStep; readonly reason: string }
  | { readonly kind: 'mismatch' }

export type CliLink =
  | { readonly kind: 'linked'; readonly path: string }
  | { readonly kind: 'missing'; readonly path: string }
  | { readonly kind: 'not-on-path'; readonly path: string }
  | { readonly kind: 'shadowed'; readonly path: string; readonly first: string }
  | { readonly kind: 'foreign'; readonly path: string }

export type MacServerView = {
  readonly status: MacServerStatus
  readonly run: boolean
  readonly cli: CliLink | null
}

export type MacServerResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

export const MAC_SERVER_UNSUPPORTED: MacServerView = {
  status: { kind: 'unsupported' },
  run: true,
  cli: null,
}

export const MAC_SERVER_CHANNELS = {
  view: 'mac-server:view',
  changed: 'mac-server:changed',
  retry: 'mac-server:retry',
  rejoin: 'mac-server:rejoin',
  setRun: 'mac-server:set-run',
  linkCli: 'mac-server:link-cli',
  addToPath: 'mac-server:add-to-path',
} as const

export interface MacServerApi {
  view(): Promise<MacServerView>
  retry(): Promise<void>
  rejoin(): Promise<MacServerResult>
  setRun(run: boolean): Promise<MacServerResult>
  linkCli(): Promise<MacServerResult>
  addToPath(): Promise<MacServerResult>
  onChange(listener: (view: MacServerView) => void): () => void
}

export function macServerActive(status: MacServerStatus): boolean {
  return status.kind !== 'unsupported' && status.kind !== 'off'
}
