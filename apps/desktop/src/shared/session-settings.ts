import {
  PERMISSION_MODES,
  type ModelPricing,
  type PermissionMode,
  type TaskTierName,
} from '@chaeyn/classify-protocol'
import { modelIdName } from './chat-default'
import { t, type MessageKey } from './i18n'

export { type PermissionMode, type TaskTierName }

export function isPermissionMode(value: unknown): value is PermissionMode {
  return (PERMISSION_MODES as readonly unknown[]).includes(value)
}

function permissionCopy(
  label: MessageKey,
  description: MessageKey,
): { readonly label: string; readonly description: string } {
  return {
    get label() {
      return t(label)
    },
    get description() {
      return t(description)
    },
  }
}

export const PERMISSION_COPY: Record<
  PermissionMode,
  { readonly label: string; readonly description: string }
> = {
  'read-only': permissionCopy(
    'models.permission.readOnly',
    'models.permission.readOnlyDescription',
  ),
  guarded: permissionCopy('models.permission.guarded', 'models.permission.guardedDescription'),
  workspace: permissionCopy(
    'models.permission.workspace',
    'models.permission.workspaceDescription',
  ),
  full: permissionCopy('models.permission.full', 'models.permission.fullDescription'),
}

export const DEFAULT_CHOICE = ''

export type Choice = { id: string; label: string }

export type ModelOption = {
  ref: string
  name: string
  unavailable: string | null
  thinkingLevels: Choice[]
  thinkingDefault: string | null
  group?: string
  provider?: string
  account?: string
  accountIdentity?: string
  short?: string
  status?: 'current' | 'legacy'
  isNew?: boolean
  pricing?: ModelPricing | null
  tools?: boolean
  contextWindow?: number | null
  images?: boolean
  family?: string
  description?: string
  releasedAt?: string
}

export type SessionSettings = {
  model: string | null
  thinkingLevel: string | null
  permissionMode: PermissionMode | null
}

export const NO_OVERRIDES: SessionSettings = {
  model: null,
  thinkingLevel: null,
  permissionMode: null,
}

type AgentDefaults = {
  model: string | null
  thinkingLevel: string | null
  thinkingLevels: Choice[]
  permissionMode: PermissionMode | null
  tier?: TaskTierName | null
}

export type ControlsView = {
  models: ModelOption[]
  settings: SessionSettings
  defaults: AgentDefaults
  modelsError?: string | null
  modelsNotice?: string | null
}

export type ControlsTarget = {
  agentId: string | null
  sessionKey: string | null
  refresh?: boolean
  advanced?: boolean
}

export type SettingsPatch = Partial<SessionSettings> & { replySuggest?: false | null }

export type BotModelPatch = { model?: string; thinkingLevel?: string | null }

export type PatchResult = { ok: true; view: ControlsView } | { ok: false; error: string }

const FALLBACK_THINKING_LEVELS: Choice[] = ['off', 'low', 'medium', 'high', 'max'].map((id) => ({
  id,
  label: id,
}))

const THINKING_LABELS: Partial<Record<string, MessageKey>> = {
  off: 'models.thinking.off',
  none: 'models.thinking.none',
  auto: 'models.thinking.auto',
  minimal: 'models.thinking.minimal',
  low: 'models.thinking.low',
  medium: 'models.thinking.medium',
  high: 'models.thinking.high',
  xhigh: 'models.thinking.xhigh',
  max: 'models.thinking.max',
}

export function thinkingLabel(id: string): string {
  const key = Object.hasOwn(THINKING_LABELS, id) ? THINKING_LABELS[id] : undefined
  return key ? t(key) : id.charAt(0).toUpperCase() + id.slice(1)
}

export function thinkingLevelsFor(view: ControlsView, model: string | null): Choice[] {
  const option = view.models.find((candidate) => candidate.ref === model)
  if (option?.thinkingLevels.length) return option.thinkingLevels
  if (view.defaults.thinkingLevels.length) return view.defaults.thinkingLevels
  return FALLBACK_THINKING_LEVELS
}

export function modelName(view: ControlsView, ref: string | null): string {
  if (!ref) return t('models.defaultModel')
  const option = view.models.find((candidate) => candidate.ref === ref)
  if (!option) return modelIdName(ref.slice(ref.indexOf('/') + 1))
  return option.short ?? option.name
}

export type Availability = { ok: true } | { ok: false; reason: string }

type MenuChoice = {
  id: string
  label: string
  detail?: string
  disabledReason?: string | null
}

export function permissionItems(
  agentDefault: PermissionMode | null,
  fullAccess: Availability,
  host = 'Classify Server',
): MenuChoice[] {
  return [
    {
      id: DEFAULT_CHOICE,
      label: agentDefault
        ? t('models.permission.defaultWith', { mode: PERMISSION_COPY[agentDefault].label })
        : t('models.permission.default'),
      detail: t('models.permission.defaultDetail', { host }),
    },
    ...PERMISSION_MODES.map((mode) => ({
      id: mode,
      label: PERMISSION_COPY[mode].label,
      detail: PERMISSION_COPY[mode].description,
      disabledReason: mode === 'full' && !fullAccess.ok ? fullAccess.reason : null,
    })),
  ]
}

export type ControlAccess = {
  model: Availability
  thinking: Availability
  permission: Availability
  fullAccess: Availability
}

export function controlAccess(connected: boolean): ControlAccess {
  const state: Availability = connected
    ? { ok: true }
    : { ok: false, reason: t('models.connectToChange') }
  return { model: state, thinking: state, permission: state, fullAccess: state }
}

export function applicableOverrides(
  wanted: SessionSettings,
  view: ControlsView,
  access: ControlAccess,
): SessionSettings {
  const model =
    access.model.ok &&
    view.models.some((option) => option.ref === wanted.model && !option.unavailable)
      ? wanted.model
      : null
  const levels = thinkingLevelsFor(view, model ?? view.defaults.model)
  const thinkingLevel =
    access.thinking.ok && levels.some((level) => level.id === wanted.thinkingLevel)
      ? wanted.thinkingLevel
      : null
  const permissionAccess = wanted.permissionMode === 'full' ? access.fullAccess : access.permission
  return {
    model,
    thinkingLevel,
    permissionMode: permissionAccess.ok ? wanted.permissionMode : null,
  }
}
