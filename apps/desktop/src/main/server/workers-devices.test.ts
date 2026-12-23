import { describe, expect, it, vi } from 'vitest'
import type { Device, EventFrame, Worker } from '@chaeyn/classify-protocol'
import type { WorkerView } from '../../shared/jobs'
import { testWorker } from './fake-server'
import { createServerWorkers, toWorkerView } from './workers'

const row = { pairedAt: null, lastSeenAt: null, revoked: false }
const primary: Device = { id: 'dev-primary', kind: 'primary', name: 'test-box', ...row }
const studio: Device = { id: 'dev-studio', kind: 'joined', name: 'Studio', ...row }

function harness(workers: Worker[], devices: Device[]) {
  let listFails = 0
  const deviceLists: number[] = []
  const call = vi.fn((method: string) => {
    if (method === 'worker.list') return Promise.resolve({ workers })
    if (method === 'device.list') {
      deviceLists.push(deviceLists.length)
      if (listFails > 0) {
        listFails -= 1
        return Promise.reject(new Error('device.list failed'))
      }
      return Promise.resolve({ devices })
    }
    return Promise.reject(new Error(`unexpected ${method}`))
  })
  const service = createServerWorkers({
    call: call as never,
    connected: () => true,
  })
  const seen: (readonly WorkerView[])[] = []
  return {
    service,
    deviceLists,
    failNextLists: (count: number) => {
      listFails = count
    },
    watch: () =>
      service.watch({ agentId: 'chief', sessionKey: 'chief' }, (s) => seen.push(s.workers)),
    last: () => seen.at(-1) ?? [],
  }
}

const deviceFrame = (data: Device): EventFrame => ({ event: 'device', seq: 1, data })

const onPrimary = testWorker('job', 'chief', {
  device: 'dev-primary',
  placement: 'pinned for this job',
})

describe('Worker device names', () => {
  it('names the device after a device frame arrives before the first device.list', async () => {
    const h = harness([onPrimary], [primary, studio])
    h.service.apply(deviceFrame(studio))
    h.watch()
    await vi.waitFor(() => expect(h.last()[0]?.deviceName).toBe('test-box'))
    expect(h.deviceLists.length).toBeGreaterThan(0)
  })

  it('retries a failed device.list', async () => {
    vi.useFakeTimers()
    try {
      const h = harness([onPrimary], [primary])
      h.failNextLists(1)
      h.watch()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.last()[0]?.deviceName).toBeUndefined()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(h.deviceLists.length).toBe(2)
      expect(h.last()[0]?.deviceName).toBe('test-box')
      h.service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('names the device again after a reconnect', async () => {
    const h = harness([onPrimary], [primary])
    h.watch()
    await vi.waitFor(() => expect(h.last()[0]?.deviceName).toBe('test-box'))
    h.service.apply(deviceFrame(studio))
    h.service.resume()
    await vi.waitFor(() => expect(h.deviceLists.length).toBe(2))
    await vi.waitFor(() => expect(h.last()[0]?.deviceName).toBe('test-box'))
  })

  it('never puts a device id in a label', () => {
    const view = toWorkerView(onPrimary, new Map())
    expect(view.deviceId).toBe('dev-primary')
    expect(view.deviceName).toBeUndefined()
    expect(view.where.label).not.toContain('dev-primary')
  })

  it('marks a Worker on the main device and not one on a joined device', () => {
    const onMain = toWorkerView(
      onPrimary,
      new Map<string, Device>([
        [primary.id, primary],
        [studio.id, studio],
      ]),
    )
    expect(onMain.devicePrimary).toBe(true)
    const onStudio = toWorkerView(
      { ...onPrimary, device: studio.id },
      new Map<string, Device>([
        [primary.id, primary],
        [studio.id, studio],
      ]),
    )
    expect(onStudio.devicePrimary).toBeUndefined()
  })
})
