import {
  isPermissionMode,
  type BotModelPatch,
  type ControlsTarget,
  type SettingsPatch,
} from '../../shared/session-settings'

type Raw = Record<string, unknown>

const PATCH_FIELDS = new Set(['model', 'thinkingLevel', 'permissionMode', 'replySuggest'])

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function parseOverride(value: unknown): string | null | undefined {
  if (value === null) return null
  return str(value) ?? undefined
}

export function parseSettingsPatch(raw: unknown): SettingsPatch | null {
  if (!isRecord(raw)) return null
  const keys = Object.keys(raw)
  if (keys.length === 0 || keys.some((key) => !PATCH_FIELDS.has(key))) return null
  const patch: SettingsPatch = {}
  for (const key of ['model', 'thinkingLevel'] as const) {
    if (!(key in raw)) continue
    const value = parseOverride(raw[key])
    if (value === undefined) return null
    patch[key] = value
  }
  if ('permissionMode' in raw) {
    const mode = raw.permissionMode
    if (mode !== null && !isPermissionMode(mode)) return null
    patch.permissionMode = mode
  }
  if ('replySuggest' in raw) {
    const value = raw.replySuggest
    if (value !== null && value !== false) return null
    patch.replySuggest = value
  }
  return patch
}

export function parseBotModelPatch(raw: unknown): BotModelPatch | null {
  if (!isRecord(raw)) return null
  if (Object.keys(raw).some((key) => key !== 'model' && key !== 'thinkingLevel')) return null
  const patch: BotModelPatch = {}
  if ('model' in raw) {
    const model = str(raw.model)
    if (!model) return null
    patch.model = model
  }
  if ('thinkingLevel' in raw) {
    const value = raw.thinkingLevel
    if (value !== null && !str(value)) return null
    patch.thinkingLevel = value === null ? null : (value as string)
  }
  return patch
}

export function parseControlsTarget(raw: unknown): ControlsTarget | null {
  if (!isRecord(raw)) return null
  const flags = {
    ...(raw.refresh === true ? { refresh: true } : {}),
    ...(raw.advanced === true ? { advanced: true } : {}),
  }
  if (raw.agentId === null && raw.sessionKey === null) {
    return { agentId: null, sessionKey: null, ...flags }
  }
  const agentId = str(raw.agentId)
  if (!agentId) return null
  if (raw.sessionKey === null) return { agentId, sessionKey: null, ...flags }
  const sessionKey = str(raw.sessionKey)
  return sessionKey ? { agentId, sessionKey, ...flags } : null
}
