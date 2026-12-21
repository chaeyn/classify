import { randomUUID } from 'node:crypto'
import {
  macBackendFromText,
  macStatusFromText,
  type MacBackend,
  type MacComputerBackend,
  type MacComputerGuide,
  type MacComputerStatus,
} from '../../shared/mac-computer'
import type { ServerSettingsSource } from './settings'

const OFFLINE = "Connect to this Mac's Classify server."

export type MacComputerService = {
  status(): Promise<MacComputerStatus>
  guide(): Promise<MacComputerGuide>
  setBackend(backend: MacBackend): Promise<MacComputerBackend>
}

export function createMacComputerService(deps: {
  source: ServerSettingsSource
  newId?: () => string
}): MacComputerService {
  const newId = deps.newId ?? (() => randomUUID())

  async function call(
    name: 'mac_status' | 'mac_setting' | 'mac_guide',
    args: Record<string, unknown>,
  ) {
    return deps.source.call('desktop.call', {
      bot: 'local',
      name,
      key: newId(),
      arguments: args,
    })
  }

  return {
    async status() {
      if (!deps.source.isConnected()) return { ok: false, connected: false, error: OFFLINE }
      try {
        const result = await call('mac_status', {})
        const parsed = macStatusFromText(result.text)
        if (parsed === null) {
          return { ok: false, connected: true, error: 'Computer use status was not readable.' }
        }
        return { ok: true, connected: true, ...parsed }
      } catch (error) {
        return {
          ok: false,
          connected: true,
          error: error instanceof Error ? error.message : 'Computer use status failed.',
        }
      }
    },
    async guide() {
      if (!deps.source.isConnected()) return { ok: false, text: OFFLINE }
      try {
        const result = await call('mac_guide', {})
        return { ok: result.ok, text: result.text.slice(0, 200) }
      } catch (error) {
        return {
          ok: false,
          text: error instanceof Error ? error.message : 'The permission guide did not open.',
        }
      }
    },
    async setBackend(backend) {
      if (!deps.source.isConnected()) return { ok: false, backend: 'cua-driver', error: OFFLINE }
      try {
        const result = await call('mac_setting', { backend })
        const saved = macBackendFromText(result.text)
        if (!result.ok || saved === null) {
          return {
            ok: false,
            backend: 'cua-driver',
            error: 'The computer use setting was not saved.',
          }
        }
        return { ok: true, backend: saved }
      } catch (error) {
        return {
          ok: false,
          backend: 'cua-driver',
          error: error instanceof Error ? error.message : 'The computer use setting was not saved.',
        }
      }
    },
  }
}
