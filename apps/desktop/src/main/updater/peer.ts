import { MIN_SERVER_VERSION } from '@chaeyn/classify-protocol'
import type { ClassifyServerService } from '../server/service'
import type { ServerPeer } from './joint'

export function classifyServerPeer(
  server: Pick<ClassifyServerService, 'view' | 'call'>,
  appVersion: string,
): ServerPeer {
  return {
    async version() {
      if (server.view().status.kind !== 'connected') return null
      const result = await server.call('app.version', {
        version: appVersion,
        minServer: MIN_SERVER_VERSION,
      })
      return result.version
    },
    async devices() {
      if (server.view().status.kind !== 'connected') return []
      const { devices } = await server.call('device.list', {})
      return devices.flatMap((device) =>
        device.kind === 'joined' && !device.revoked && device.version !== undefined
          ? [
              {
                id: device.id,
                name: device.name,
                version: device.version,
                online: device.state === 'online',
                lastSeenAt: device.lastSeenAt,
              },
            ]
          : [],
      )
    },
    async update(version) {
      await server.call('server.update', { version })
    },
    async updateDevices(version, device) {
      const { devices } = await server.call('devices.update', {
        version,
        ...(device === undefined ? {} : { device }),
      })
      return devices
    },
  }
}
