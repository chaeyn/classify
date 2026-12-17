export const MAC_COMPUTER_CHANNELS = {
  status: 'mac-computer:status',
  guide: 'mac-computer:guide',
  backend: 'mac-computer:backend',
} as const

export type MacBackend = 'cua-driver' | 'aside'

type MacPermissionState = 'granted' | 'denied' | 'not_required' | 'unknown'

export type MacComputerReady = {
  ok: true
  connected: true
  backend: MacBackend
  cuaDriver: {
    installed: boolean
    version: string | null
    pinned: boolean
    reason: string | null
  }
  permissions: { accessibility: MacPermissionState; screenRecording: MacPermissionState }
  aside: { installed: boolean; version: string | null; reason: string | null }
  install: string
}

export type MacComputerStatus = MacComputerReady | { ok: false; connected: boolean; error: string }

export type MacComputerGuide = { ok: boolean; text: string }

export type MacComputerBackend = { ok: boolean; backend: MacBackend; error?: string }

export type MacComputerApi = {
  status(): Promise<MacComputerStatus>
  guide(): Promise<MacComputerGuide>
  setBackend(backend: MacBackend): Promise<MacComputerBackend>
}

function isState(value: unknown): value is MacPermissionState {
  return (
    value === 'granted' || value === 'denied' || value === 'not_required' || value === 'unknown'
  )
}

function isBackend(value: unknown): value is MacBackend {
  return value === 'cua-driver' || value === 'aside'
}

export function macStatusFromText(text: string): Omit<MacComputerReady, 'ok' | 'connected'> | null {
  const line = text.split('\n')[0] ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(line) as unknown
  } catch {
    return null
  }
  const row = objectOf(parsed)
  if (row === null || !isBackend(row['backend']) || typeof row['install'] !== 'string') return null
  const driver = objectOf(row['cuaDriver'])
  const permissions = objectOf(row['permissions'])
  const aside = objectOf(row['aside'])
  if (driver === null || permissions === null || aside === null) return null
  return {
    backend: row['backend'],
    cuaDriver: {
      installed: driver['installed'] === true,
      version: typeof driver['version'] === 'string' ? driver['version'] : null,
      pinned: driver['pinned'] === true,
      reason: typeof driver['reason'] === 'string' ? driver['reason'] : null,
    },
    permissions: {
      accessibility: stateOf(permissions['accessibility']),
      screenRecording: stateOf(permissions['screenRecording']),
    },
    aside: {
      installed: aside['installed'] === true,
      version: typeof aside['version'] === 'string' ? aside['version'] : null,
      reason: typeof aside['reason'] === 'string' ? aside['reason'] : null,
    },
    install: row['install'],
  }
}

export function macBackendFromText(text: string): MacBackend | null {
  try {
    const parsed = JSON.parse(text) as unknown
    const row = objectOf(parsed)
    if (row === null || !isBackend(row['backend'])) return null
    return row['backend']
  } catch {
    return null
  }
}

function stateOf(value: unknown): MacPermissionState {
  return isState(value) ? value : 'unknown'
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}
