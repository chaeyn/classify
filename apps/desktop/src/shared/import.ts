import { t } from './i18n'
import { choiceLabel, type DeviceChoice } from './server-devices'

export const IMPORT_SOURCES = ['claude-code', 'codex', 'grok-bot'] as const

export type ImportSourceId = (typeof IMPORT_SOURCES)[number]

export const IMPORT_COMPUTER = 'computer'

export const IMPORT_CHANNELS = {
  run: 'import:run',
  saveSkill: 'import:save-skill',
  pickBundle: 'import:pick-bundle',
  pickFolder: 'import:pick-folder',
  progress: 'import:progress',
} as const

type ImportPlace = { kind: 'device'; id: string } | { kind: 'computer' }

export type ImportRunRequest = {
  source: ImportSourceId
  place: ImportPlace
  bot: string | null
  exportPath: string | null
  bundlePath: string | null
  dataPath: string | null
  dryRun: boolean
}

export type ImportRunResult =
  | { ok: true; report: string; folder: string; done: boolean }
  | { ok: false; conflict: true }
  | { ok: false; error: string }

export type ImportPickResult =
  { ok: true; path: string } | { ok: false; cancelled: true } | { ok: false; error: string }

export type ImportApi = {
  run(request: ImportRunRequest, onProgress: (line: string) => void): Promise<ImportRunResult>
  saveSkill(): Promise<ImportPickResult>
  pickBundle(): Promise<ImportPickResult>
  pickFolder(): Promise<ImportPickResult>
}

const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const LOCAL_PATH_MAX = 4096

export function importNeedsBot(source: ImportSourceId): boolean {
  return source !== 'grok-bot'
}

type ImportPlaceOption = { id: string; label: string }

export function importPlaces(
  choices: readonly DeviceChoice[],
  platform: string,
): ImportPlaceOption[] {
  const places = choices.map((choice) => ({ id: choice.id, label: choiceLabel(choice, platform) }))
  if (!choices.some((choice) => choice.self)) {
    places.push({ id: IMPORT_COMPUTER, label: t('system.thisComputer') })
  }
  return places
}

export function importPathLabel(path: string): string {
  const parts = path.split(/[/\\]/)
  const last = parts[parts.length - 1]
  return last !== undefined && last.length > 0 ? last : path
}

export function importProgressLine(stage: string, done: number, total: number): string {
  const params = { done: String(done), total: String(total) }
  if (stage === 'staging') return t('system.import.progress.staging', params)
  if (stage === 'reading') return t('system.import.progress.reading', params)
  if (stage === 'writing') return t('system.import.progress.writing', params)
  return t('system.import.progress.other', { stage, ...params })
}

export function parseImportRunRequest(value: unknown): ImportRunRequest | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (!isSource(record.source)) return null
  const place = parsePlace(record.place)
  if (place === null) return null
  const bot = parsePath(record.bot)
  const exportPath = parsePath(record.exportPath)
  const bundlePath = parsePath(record.bundlePath)
  const dataPath = parsePath(record.dataPath)
  if (
    bot === undefined ||
    exportPath === undefined ||
    bundlePath === undefined ||
    dataPath === undefined
  ) {
    return null
  }
  if (typeof record.dryRun !== 'boolean') return null
  return {
    source: record.source,
    place,
    bot,
    exportPath,
    bundlePath,
    dataPath,
    dryRun: record.dryRun,
  }
}

function isSource(value: unknown): value is ImportSourceId {
  return value === 'claude-code' || value === 'codex' || value === 'grok-bot'
}

function parsePlace(value: unknown): ImportPlace | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (record.kind === 'computer') return { kind: 'computer' }
  if (record.kind !== 'device' || typeof record.id !== 'string') return null
  if (record.id.length > 128 || !DEVICE_ID.test(record.id)) return null
  return { kind: 'device', id: record.id }
}

function parsePath(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (trimmed.length > LOCAL_PATH_MAX) return undefined
  return trimmed
}
