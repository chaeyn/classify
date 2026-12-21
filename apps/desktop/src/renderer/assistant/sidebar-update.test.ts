import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { UpdateDevice, UpdateGate, UpdateStatus, UpdaterSnapshot } from '../../shared/updater'
import {
  fakeSidebarUpdate,
  nextSidebarUpdate,
  sidebarUpdate,
  sidebarUpdateLabel,
  sidebarUpdateLines,
  sidebarUpdateProgress,
  sidebarUpdateActionable,
  sidebarUpdateTarget,
  sidebarUpdateWaiting,
  waitingDeviceStale,
  type SidebarUpdateRow,
} from './sidebar-update'
import { t } from '../i18n'

function view(
  status: UpdateStatus,
  gate: UpdateGate = { kind: 'hidden' },
  server: string | null = null,
  devices: readonly UpdateDevice[] = [],
): Pick<UpdaterSnapshot, 'status' | 'gate' | 'currentVersion' | 'server' | 'devices'> {
  return { status, gate, currentVersion: '0.1.0', server, devices }
}

const mac = (version: string, online = true): UpdateDevice => ({
  id: 'mac',
  name: 'Test Mac',
  version,
  online,
  lastSeenAt: '2026-03-04T09:30:00.000Z',
})

const summary = (rows: readonly SidebarUpdateRow[]) =>
  rows.map((row) => `${row.device}:${row.installed}>${row.offered}:${row.state}`)

describe('sidebarUpdate', () => {
  it('lists nothing when there is no update', () => {
    expect(sidebarUpdate(null)).toEqual([])
    expect(sidebarUpdate(undefined)).toEqual([])
    for (const status of [
      { kind: 'idle' },
      { kind: 'not-available' },
      { kind: 'checking' },
      { kind: 'disabled', reason: 'dev' },
      { kind: 'error', message: 'offline' },
    ] as const) {
      expect(sidebarUpdate(view(status))).toEqual([])
    }
    expect(
      sidebarUpdate(view({ kind: 'not-available' }, undefined, '0.1.0', [mac('0.1.0')])),
    ).toEqual([])
  })

  it('lists the app when it is behind the feed', () => {
    expect(summary(sidebarUpdate(view({ kind: 'ready', version: '0.2.0' })))).toEqual([
      'app:0.1.0>0.2.0:ready',
    ])
    expect(summary(sidebarUpdate(view({ kind: 'available', version: '0.2.1' })))).toEqual([
      'app:0.1.0>0.2.1:ready',
    ])
    expect(
      summary(
        sidebarUpdate(view({ kind: 'idle' }, { kind: 'optional', latest: '0.3.0', text: 'Notes' })),
      ),
    ).toEqual(['app:0.1.0>0.3.0:ready'])
  })

  it('prefers the updater version over the feed version and ignores a blank one', () => {
    expect(
      summary(
        sidebarUpdate(
          view(
            { kind: 'ready', version: '0.2.4' },
            { kind: 'optional', latest: '0.2.0', text: 'Notes' },
          ),
        ),
      ),
    ).toEqual(['app:0.1.0>0.2.4:ready'])
    expect(sidebarUpdate(view({ kind: 'ready', version: '   ' }))).toEqual([])
  })

  it('lists the app when the server is ahead', () => {
    expect(summary(sidebarUpdate(view({ kind: 'not-available' }, undefined, '0.2.0')))).toEqual([
      'app:0.1.0>0.2.0:ready',
    ])
  })

  it('lists the server when it is behind', () => {
    const rows = sidebarUpdate(view({ kind: 'not-available' }, undefined, '0.0.9'))
    expect(summary(rows)).toEqual(['server:0.0.9>0.1.0:ready'])
    expect(sidebarUpdateTarget(rows)).toBe('server')
  })

  it('lists a joined device that is behind and lets the button update it alone', () => {
    const rows = sidebarUpdate(view({ kind: 'not-available' }, undefined, '0.1.0', [mac('0.0.9')]))
    expect(summary(rows)).toEqual(['joined:0.0.9>0.1.0:ready'])
    expect(rows[0]).toMatchObject({ name: 'Test Mac', offline: false, deviceId: 'mac' })
    expect(sidebarUpdateTarget(rows)).toBe('devices')
  })

  it('shows each state a joined device can be in, with a retry only for a failure or a busy device', () => {
    const state = (result: UpdateDevice['result'], online = true) =>
      sidebarUpdate(
        view({ kind: 'not-available' }, undefined, '0.1.0', [
          { ...mac('0.0.9', online), ...(result ? { result } : {}) },
        ]),
      )
    const text = (rows: ReturnType<typeof state>) => sidebarUpdateLines(rows, t)[0]
    expect(text(state({ state: 'updating' }))?.state).toBe('Updating…')
    expect(text(state({ state: 'busy', workers: 2 }))).toMatchObject({
      state: 'Waiting for 2 Workers',
      retry: 'mac',
    })
    expect(text(state({ state: 'busy', workers: 1 }))?.state).toBe('Waiting for 1 Worker')
    expect(text(state({ state: 'queued' }, false))).toMatchObject({
      state: 'Offline, updates when it reconnects',
      retry: null,
    })
    expect(text(state({ state: 'old' }))).toMatchObject({
      state: 'Update Classify on Test Mac',
      retry: null,
    })
    expect(text(state({ state: 'failed', message: 'No network.' }))).toMatchObject({
      state: 'Failed: No network.',
      retry: 'mac',
    })
    expect(text(state(undefined, false))?.state).toContain('Offline, last seen')
    expect(text(state(undefined))).toMatchObject({ state: 'Ready to update', retry: null })
  })

  it('lists several devices at once, the app first and the server before joined devices', () => {
    const rows = sidebarUpdate(
      view({ kind: 'ready', version: '0.2.0' }, undefined, '0.0.9', [mac('0.1.0')]),
    )
    expect(summary(rows)).toEqual([
      'app:0.1.0>0.2.0:ready',
      'server:0.0.9>0.2.0:ready',
      'joined:0.1.0>0.2.0:ready',
    ])
    expect(sidebarUpdateTarget(rows)).toBe('app')
  })

  it('marks an offline device and keeps its last known version and time', () => {
    const rows = sidebarUpdate(
      view({ kind: 'not-available' }, undefined, '0.1.0', [mac('0.0.9', false)]),
    )
    expect(rows[0]).toMatchObject({ offline: true, installed: '0.0.9' })
    const label = sidebarUpdateLabel(rows, t)
    expect(label).toContain('Test Mac (joined device)')
    expect(label).toContain('0.0.9 → 0.1.0')
    expect(label).toContain('Offline, last seen')
  })

  it('does not keep the update pending for an offline joined device', () => {
    const offline = sidebarUpdate(
      view({ kind: 'not-available' }, undefined, '0.1.0', [mac('0.0.9', false)]),
    )
    expect(sidebarUpdateTarget(offline)).toBeNull()
    expect(sidebarUpdateActionable(offline)).toBe(false)
    expect(sidebarUpdateWaiting(offline)).toHaveLength(1)

    const mixed = sidebarUpdate(
      view({ kind: 'not-available' }, undefined, '0.1.0', [
        mac('0.0.9', false),
        { ...mac('0.0.9'), id: 'box', name: 'Test Box' },
      ]),
    )
    expect(sidebarUpdateTarget(mixed)).toBe('devices')
    expect(sidebarUpdateWaiting(mixed).map((row) => row.name)).toEqual(['Test Mac'])
  })

  it('calls a device stale when it never connected or was last seen over a week ago', () => {
    const [row] = sidebarUpdate(
      view({ kind: 'not-available' }, undefined, '0.1.0', [mac('0.0.9', false)]),
    )
    if (!row) throw new Error('no row')
    const seen = new Date('2026-03-04T09:30:00.000Z').getTime()
    expect(waitingDeviceStale(row, seen + 60_000)).toBe(false)
    expect(waitingDeviceStale(row, seen + 8 * 24 * 60 * 60 * 1000)).toBe(true)
    expect(waitingDeviceStale({ ...row, lastSeenAt: null }, seen)).toBe(true)
  })

  it('names a date version in its short form', () => {
    const rows = sidebarUpdate({
      ...view({ kind: 'ready', version: '20261204.0.0' }),
      currentVersion: '0.2.5',
    })
    expect(summary(rows)).toEqual(['app:0.2.5>20261204.0.0:ready'])
    expect(sidebarUpdateLabel(rows, t)).toContain('0.2.5 → 20261204.0')
    expect(sidebarUpdateLabel(rows, t)).not.toContain('20261204.0.0')
  })

  it('stays hidden for a forced update', () => {
    expect(
      sidebarUpdate(
        view(
          { kind: 'ready', version: '0.2.0' },
          { kind: 'forced', latest: '0.2.0', text: 'Now' },
          '0.0.9',
          [mac('0.0.9')],
        ),
      ),
    ).toEqual([])
  })

  it('keeps the last app row while a download is in progress', () => {
    const previous = sidebarUpdate(view({ kind: 'ready', version: '0.2.0' }))
    const rows = nextSidebarUpdate(previous, view({ kind: 'downloading', percent: 40.6 }))
    expect(summary(rows)).toEqual(['app:0.1.0>0.2.0:downloading'])
    expect(rows[0]?.percent).toBe(40)
    expect(nextSidebarUpdate([], view({ kind: 'downloading', percent: 40 }))).toEqual([])
    expect(
      nextSidebarUpdate(
        previous,
        view(
          { kind: 'downloading', percent: 10 },
          { kind: 'forced', latest: '0.2.0', text: 'Now' },
        ),
      ),
    ).toEqual([])
  })

  it('shows the joint update as updating on the app and the server', () => {
    const rows = sidebarUpdate(
      view({ kind: 'updating-server', version: '0.2.0' }, undefined, '0.0.9'),
    )
    expect(summary(rows)).toEqual(['app:0.1.0>0.2.0:updating', 'server:0.0.9>0.2.0:updating'])
  })
})

describe('sidebarUpdateProgress', () => {
  const rows = sidebarUpdate(
    view({ kind: 'ready', version: '0.2.0' }, undefined, '0.0.9', [mac('0.1.0')]),
  )

  it('marks every row the press starts as updating, joined devices included', () => {
    expect(summary(sidebarUpdateProgress(rows, { busy: true, failure: null }))).toEqual([
      'app:0.1.0>0.2.0:updating',
      'server:0.0.9>0.2.0:updating',
      'joined:0.1.0>0.2.0:updating',
    ])
  })

  it('does not hide a device result behind the press', () => {
    const mixed = sidebarUpdate(
      view({ kind: 'not-available' }, undefined, '0.1.0', [
        { ...mac('0.0.9'), result: { state: 'failed', message: 'No network.' } },
      ]),
    )
    expect(summary(sidebarUpdateProgress(mixed, { busy: true, failure: null }))).toEqual([
      'joined:0.0.9>0.1.0:failed',
    ])
  })

  it('puts the failure reason on the row the click started', () => {
    const failed = sidebarUpdateProgress(rows, { busy: false, failure: 'No network.' })
    expect(failed[0]).toMatchObject({ state: 'failed', reason: 'No network.' })
    expect(failed[1]?.state).toBe('ready')
    expect(sidebarUpdateLabel(failed, t)).toContain('Failed: No network.')
  })
})

describe('fakeSidebarUpdate', () => {
  it('reads only the audit query', () => {
    expect(summary(fakeSidebarUpdate('?fake=1&fakeUpdate=ready')?.update ?? [])).toEqual([
      'app:0.1.0>0.2.0:ready',
    ])
    expect(fakeSidebarUpdate('?fake=1&fakeUpdate=downloading')?.percent).toBe(58)
    expect(summary(fakeSidebarUpdate('?fake=1&fakeUpdate=server-behind')?.update ?? [])).toEqual([
      'server:0.0.9>0.2.0:ready',
    ])
    expect(fakeSidebarUpdate('?fake=1&fakeUpdate=several')?.update).toHaveLength(4)
    expect(fakeSidebarUpdate('?fakeUpdate=ready')).toBeNull()
    expect(fakeSidebarUpdate('?fake=1')).toBeNull()
    expect(fakeSidebarUpdate('')).toBeNull()
  })
})

describe('sidebar update styles', () => {
  it('uses the primary background tokens', () => {
    const css = readFileSync(new URL('./sidebar-update.css', import.meta.url), 'utf8')
    expect(css).toContain('var(--bg-primary)')
    expect(css).toContain('var(--text-inverted)')
    expect(css).not.toContain('--accent')
  })
})
