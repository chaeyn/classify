// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImportApi, ImportRunRequest } from '../../shared/import'
import type {
  ServerDevice,
  ServerDevicesSnapshot,
  ServerMachine,
  ServerMachinePart,
} from '../../shared/server-devices'
import { FAKE_IMPORT_REPORT } from './fakeImport'
import { ImportSettings } from './ImportSettings'

afterEach(() => {
  cleanup()
})

const BOTS = [{ id: 'chief', name: 'Chief of Staff' }]

describe('Import settings', () => {
  it('shows the report on Check and a done state on Import', async () => {
    const calls: ImportRunRequest[] = []
    render(
      <ImportSettings
        api={recordingApi(calls)}
        bots={BOTS}
        platform="linux"
        devices={ready([
          device({ id: 'dev-primary', kind: 'primary', name: 'Home server' }),
          device({ id: 'dev-app', kind: 'client', name: 'Maru (desktop)', self: true }),
        ])}
      />,
    )
    expect(button('Check').disabled).toBe(true)
    expect(button('Import').disabled).toBe(true)
    expect(screen.getByRole('option', { name: 'This computer' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'Maru (desktop)' })).toBeNull()

    fireEvent.change(screen.getByLabelText('Bot'), { target: { value: 'chief' } })
    expect(button('Check').disabled).toBe(false)
    fireEvent.click(button('Check'))
    expect((await screen.findByRole('region', { name: 'Report' })).textContent).toContain(
      'sessions',
    )
    expect(screen.queryByText('Imported.')).toBeNull()
    expect(calls[0]?.dryRun).toBe(true)

    fireEvent.click(button('Import'))
    expect(await screen.findByText('Imported.')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Report' }).textContent).toContain('messages')
    expect(calls[1]?.dryRun).toBe(false)
    expect(calls[1]?.bot).toBe('chief')
  })

  it('lets Grok Bot start with no bot and shows the export skill', () => {
    render(
      <ImportSettings
        api={recordingApi([])}
        bots={BOTS}
        platform="linux"
        devices={ready([device({ id: 'dev-primary', kind: 'primary', name: 'Home server' })])}
      />,
    )
    expect(button('Check').disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'grok-bot' } })
    expect(screen.queryByLabelText('Bot')).toBeNull()
    expect(button('Check').disabled).toBe(false)
    expect(button('Import').disabled).toBe(false)
    const save = button('Save the export skill')
    expect(save.disabled).toBe(false)
    const note = screen.getByText('In Grok Bot, ask "Export my bots for Classify".')
    const skillRow = note.closest('.settings-row')
    expect(skillRow).toBeTruthy()
    expect(save.closest('.settings-row')).toBe(skillRow)
    expect(save.closest('.settings-row-control')).toBeTruthy()
    expect(screen.getByLabelText('Source').classList.contains('import-field')).toBe(true)
    for (const pick of screen.getAllByRole('button', { name: 'Choose a folder' })) {
      expect(pick.classList.contains('text-button')).toBe(true)
      expect(pick.closest('.settings-row-control')).toBeTruthy()
    }
  })

  it('offers one place per machine with Classify Server and names this Mac by its daemon', () => {
    const calls: ImportRunRequest[] = []
    render(
      <ImportSettings
        api={recordingApi(calls)}
        bots={BOTS}
        platform="darwin"
        devices={ready(
          [
            device({ id: 'dev-primary', kind: 'primary', name: 'Home server' }),
            device({ id: 'dev-app', kind: 'client', name: 'Laptop', self: true }),
            device({ id: 'dev-studio', kind: 'joined', name: 'Studio' }),
            device({ id: 'dev-phone', kind: 'client', name: 'Phone' }),
          ],
          [
            machine({ id: 'home', name: 'Home server', daemon: part('dev-primary', 'primary') }),
            machine({
              id: 'mac',
              name: 'Studio',
              merged: true,
              self: true,
              app: part('dev-app', 'client'),
              daemon: part('dev-studio', 'joined'),
            }),
            machine({ id: 'phone', name: 'Phone', app: part('dev-phone', 'client') }),
          ],
        )}
      />,
    )
    const options = [...field('Place').options].map((option) => option.textContent)
    expect(options).toEqual(['Home server', 'This Mac'])

    fireEvent.change(field('Place'), { target: { value: 'dev-studio' } })
    fireEvent.change(screen.getByLabelText('Bot'), { target: { value: 'chief' } })
    fireEvent.click(button('Check'))
    expect(calls[0]?.place).toEqual({ kind: 'device', id: 'dev-studio' })
  })

  it('keeps the form when an import is already running', async () => {
    const run = vi.fn(
      async (): Promise<Extract<Awaited<ReturnType<ImportApi['run']>>, { ok: false }>> => ({
        ok: false,
        conflict: true,
      }),
    )
    render(
      <ImportSettings
        api={{ ...recordingApi([]), run }}
        bots={BOTS}
        platform="linux"
        devices={ready([device({ id: 'dev-primary', kind: 'primary', name: 'Home server' })])}
      />,
    )
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'codex' } })
    fireEvent.change(screen.getByLabelText('Bot'), { target: { value: 'chief' } })
    fireEvent.click(button('Import'))
    expect((await screen.findByRole('alert')).textContent).toContain('An import is already running')
    expect(field('Source').value).toBe('codex')
    expect(field('Bot').value).toBe('chief')
    expect(field('Place').value).toBe('dev-primary')
  })
})

describe('Import settings Designer entry', () => {
  it('checks only the import that just finished and opens Designer with it', async () => {
    const pack = (source: string, device: string, importedAt: string) => ({
      source,
      device,
      importedAt,
      projects: [
        {
          key: `${source}:classify`,
          name: 'classify',
          sessions: 4,
          firstAt: '2026-01-01T00:00:00.000Z',
          lastAt: '2026-01-02T00:00:00.000Z',
          activeWeeks: 1,
          taskKinds: { bugfix: 2, ui: 0, docs: 0, deploy: 0, research: 0 },
          tools: [],
          files: { agentFiles: [], memoryFiles: 0, skills: [] },
          schedule: null,
        },
      ],
    })
    const sources = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        packs: [pack('claude-code', 'dev-1', '2026-01-01T00:00:00.000Z')],
      })
      .mockResolvedValueOnce({
        ok: true,
        packs: [
          pack('claude-code', 'dev-1', '2026-01-02T00:00:00.000Z'),
          pack('codex', 'dev-2', '2026-01-01T00:00:00.000Z'),
        ],
      })
    const open = vi.fn(async () => ({ ok: true as const }))
    render(
      <ImportSettings
        api={recordingApi([])}
        bots={BOTS}
        platform="linux"
        devices={ready([device({ id: 'dev-primary', kind: 'primary', name: 'Home server' })])}
        designer={{ sources, open }}
      />,
    )
    fireEvent.change(screen.getByLabelText('Bot'), { target: { value: 'chief' } })
    fireEvent.click(button('Import'))
    expect(await screen.findByText('Design bots from this import')).toBeTruthy()
    const fresh = screen.getByRole('checkbox', {
      name: /claude-code\/dev-1/,
    }) as HTMLInputElement
    const other = screen.getByRole('checkbox', { name: /codex\/dev-2/ }) as HTMLInputElement
    expect(fresh.checked).toBe(true)
    expect(other.checked).toBe(false)
    fireEvent.click(button('Continue'))
    expect(open).toHaveBeenCalledWith([{ source: 'claude-code', device: 'dev-1' }])
  })
})

function button(name: string): HTMLButtonElement {
  return screen.getByRole('button', { name }) as HTMLButtonElement
}

function field(name: string): HTMLSelectElement {
  return screen.getByLabelText(name) as HTMLSelectElement
}

function recordingApi(calls: ImportRunRequest[]): ImportApi {
  return {
    run: vi.fn(async (request: ImportRunRequest) => {
      calls.push(request)
      return {
        ok: true as const,
        report: FAKE_IMPORT_REPORT,
        folder: 'import/codex-2026-01-02',
        done: !request.dryRun,
      }
    }),
    saveSkill: vi.fn(async () => ({ ok: true as const, path: 'SKILL.md' })),
    pickBundle: vi.fn(async () => ({ ok: true as const, path: 'classify-from-grok-bot.zip' })),
    pickFolder: vi.fn(async () => ({ ok: true as const, path: 'export' })),
  }
}

function ready(
  devices: ServerDevice[],
  machines: ServerMachine[] | null = null,
): ServerDevicesSnapshot {
  return {
    state: 'ready',
    devices,
    machines,
    main: { reach: null, previous: null, handover: null, move: null },
  }
}

function part(id: string, kind: ServerMachinePart['kind']): ServerMachinePart {
  return { id, kind, lastSeenAt: null, state: 'online', version: null, sshAlias: null }
}

function machine(
  patch: Pick<ServerMachine, 'id' | 'name'> & Partial<ServerMachine>,
): ServerMachine {
  return {
    merged: false,
    state: 'online',
    version: null,
    self: false,
    app: null,
    daemon: null,
    ...patch,
  }
}

function device(
  patch: Pick<ServerDevice, 'id' | 'kind' | 'name'> & { self?: boolean },
): ServerDevice {
  return {
    sshAlias: null,
    pairedAt: null,
    lastSeenAt: null,
    online: true,
    self: false,
    ...patch,
  }
}
