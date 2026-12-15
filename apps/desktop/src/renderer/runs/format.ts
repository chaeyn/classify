import type { LocationId, LocationView, RunState } from '../../shared/runs'
import { choiceLabel, type DeviceChoice } from '../../shared/server-devices'
import { t, type MessageKey } from '../i18n'

const LOCAL_NAMES: Readonly<Record<string, MessageKey>> = {
  'This Mac': 'system.mac.title',
  'This computer': 'system.thisComputer',
}

export function locationDisplayLabel(id: string, label: string): string {
  if (id !== 'local') return label
  const key = LOCAL_NAMES[label]
  return key ? t(key) : label || t('system.thisComputer')
}

const STATE_LABEL: Record<RunState, MessageKey> = {
  running: 'runs.state.running',
  succeeded: 'runs.state.succeeded',
  failed: 'runs.state.failed',
  stopped: 'runs.state.stopped',
  interrupted: 'runs.state.interrupted',
}

export function runStateLabel(state: RunState): string {
  return t(STATE_LABEL[state])
}

export function locationLabel(
  locations: readonly LocationView[] | undefined,
  id: LocationId,
): string {
  const found = locations?.find((location) => location.id === id)
  if (found) return locationDisplayLabel(found.id, found.label)
  return id.startsWith('ssh:') ? id.slice('ssh:'.length) : t('runs.location.thisComputer')
}

function serverLocationAutomaticLabel(): string {
  return t('runs.location.automatic')
}

export function serverLocationLabel(
  choices: readonly DeviceChoice[],
  device: string | null,
  platform: string,
): string {
  if (device === null) return serverLocationAutomaticLabel()
  const choice = choices.find((candidate) => candidate.id === device)
  return choice ? choiceLabel(choice, platform) : t('runs.location.removedDevice')
}
