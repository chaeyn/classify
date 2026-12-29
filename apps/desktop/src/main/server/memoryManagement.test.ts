import { FeatureMissingError } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  MEMORY_MANAGEMENT_CHANNELS,
  type MemoryManagementServerApi,
  type MemoryRecordsResult,
} from '../../shared/memoryManagement'
import type { MemoryRecordsSource } from './memoryRecords'
import { createMemoryManagementService } from './memoryManagement'
import { registerMemoryManagementIpc } from './memory-management-ipc'

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return { call, source: { isConnected: () => connected, call } as unknown as MemoryRecordsSource }
}

function ok<T>(value: T): MemoryRecordsResult<T> {
  return { ok: true, value }
}

describe('memory management service', () => {
  it('forwards each method with the typed params', async () => {
    const { call, source: server } = source((method, params) => {
      if (method === 'mcp.token.add') {
        return {
          token: 'classify_mcp_0000000000000000000000000000000000000000000',
          record: { id: 'mcp1', name: 'Memory', scope: 'read' },
        }
      }
      return { method, params }
    })
    const service = createMemoryManagementService(server, () => 'key-1')

    await service.status()
    expect(call).toHaveBeenLastCalledWith('memory.status', {})
    await service.reindex()
    expect(call).toHaveBeenLastCalledWith('memory.reindex', {})
    await service.tree()
    expect(call).toHaveBeenLastCalledWith('memory.tree', {})
    await service.search({ query: 'staging', status: 'active' })
    expect(call).toHaveBeenLastCalledWith('memory.search', { query: 'staging', status: 'active' })
    await service.documentGet({ scopeKind: 'global', scopeRef: 'default' })
    expect(call).toHaveBeenLastCalledWith('memory.document.get', {
      scopeKind: 'global',
      scopeRef: 'default',
    })
    await service.documentSave({
      scopeKind: 'global',
      scopeRef: 'default',
      markdown: '# Global memory\n',
      version: 'v1',
    })
    expect(call).toHaveBeenLastCalledWith('memory.document.save', {
      scopeKind: 'global',
      scopeRef: 'default',
      markdown: '# Global memory\n',
      version: 'v1',
    })
    await service.sources()
    expect(call).toHaveBeenLastCalledWith('memory.source.list', {})
    await service.sourceAdd({ kind: 'folder', device: 'dev-primary', path: '~/Notes' })
    expect(call).toHaveBeenLastCalledWith('memory.source.add', {
      kind: 'folder',
      device: 'dev-primary',
      path: '~/Notes',
    })
    await service.sourceSet({ id: 'src1', enabled: false })
    expect(call).toHaveBeenLastCalledWith('memory.source.set', { id: 'src1', enabled: false })
    await service.sourceRemove('src1')
    expect(call).toHaveBeenLastCalledWith('memory.source.remove', { id: 'src1' })
    await service.sourceSync('src1')
    expect(call).toHaveBeenLastCalledWith('memory.source.sync', { id: 'src1' })
    await service.sourceSync()
    expect(call).toHaveBeenLastCalledWith('memory.source.sync', {})
    await service.sourceProviders('dev-primary')
    expect(call).toHaveBeenLastCalledWith('memory.source.providers', { device: 'dev-primary' })
    await service.sourceTree('src1')
    expect(call).toHaveBeenLastCalledWith('memory.source.tree', { sourceId: 'src1' })
    await service.sourceRead('src1', 'notes.md')
    expect(call).toHaveBeenLastCalledWith('memory.source.read', {
      sourceId: 'src1',
      path: 'notes.md',
    })
    await service.exports()
    expect(call).toHaveBeenLastCalledWith('memory.export.list', {})
    await service.exportAdd({ device: 'dev-primary', path: '~/Out' })
    expect(call).toHaveBeenLastCalledWith('memory.export.add', {
      device: 'dev-primary',
      path: '~/Out',
    })
    await service.exportRun('exp1')
    expect(call).toHaveBeenLastCalledWith('memory.export.run', { id: 'exp1' })
    await service.exportRun()
    expect(call).toHaveBeenLastCalledWith('memory.export.run', {})
    await service.exportRemove('exp1')
    expect(call).toHaveBeenLastCalledWith('memory.export.remove', { id: 'exp1' })
    await service.history({ limit: 30 })
    expect(call).toHaveBeenLastCalledWith('memory.history', { limit: 30 })
    await service.consolidateRun()
    expect(call).toHaveBeenLastCalledWith('memory.consolidate.run', {})
    await service.consolidateStatus()
    expect(call).toHaveBeenLastCalledWith('memory.consolidate.status', {})
    await service.consolidateLog({ runId: 'run1' })
    expect(call).toHaveBeenLastCalledWith('memory.consolidate.log', { runId: 'run1' })
    await service.consolidateUndo('run1')
    expect(call).toHaveBeenLastCalledWith('memory.consolidate.undo', { runId: 'run1' })
    await service.settingsGet()
    expect(call).toHaveBeenLastCalledWith('memory.settings.get', {})
    await service.settingsUpdate({ keepDays: 90 })
    expect(call).toHaveBeenLastCalledWith('memory.settings.update', { keepDays: 90 })
    await service.tokenList()
    expect(call).toHaveBeenLastCalledWith('mcp.token.list', {})
    await service.tokenAdd({ name: 'Memory', readOnly: true })
    expect(call).toHaveBeenLastCalledWith('mcp.token.add', {
      name: 'Memory',
      key: 'key-1',
      readOnly: true,
    })
    await service.tokenRemove('mcp1')
    expect(call).toHaveBeenLastCalledWith('mcp.token.remove', { id: 'mcp1', key: 'key-1' })
    await service.agentEndpoint()
    expect(call).toHaveBeenLastCalledWith('memory.agent.endpoint', {})
  })

  it('maps offline, outdated, and server errors', async () => {
    const offline = createMemoryManagementService(source(() => ({}), false).source)
    expect(await offline.tree()).toEqual({
      ok: false,
      code: 'offline',
      error: 'Classify Server is not connected.',
    })
    const missing = { side: 'server' as const, feature: 'memory-documents' }
    const outdated = createMemoryManagementService(
      source(() => {
        throw new FeatureMissingError(missing)
      }).source,
    )
    expect(await outdated.tree()).toMatchObject({ ok: false, code: 'outdated', missing })
    const conflict = createMemoryManagementService(
      source(() => {
        throw Object.assign(new Error('External sync is off.'), { code: 'conflict' })
      }).source,
    )
    expect(await conflict.sourceSync('src1')).toEqual({
      ok: false,
      code: 'conflict',
      error: 'External sync is off.',
    })
  })
})

describe('memory management IPC', () => {
  function register(dialogResult?: { canceled: boolean; filePaths: string[] }) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    }
    const service = {
      status: vi.fn(async () => ok({})),
      reindex: vi.fn(async () => ok({ imported: 1, mirrored: 2, indexed: 3 })),
      tree: vi.fn(async () => ok({ scopes: [] })),
      search: vi.fn(async () => ok({ records: [], external: [], hasMore: false })),
      documentGet: vi.fn(async () => ok({})),
      documentSave: vi.fn(async () => ok({})),
      sources: vi.fn(async () => ok({ sources: [] })),
      sourceAdd: vi.fn(async () => ok({ source: {} })),
      sourceSet: vi.fn(async () => ok({ source: {} })),
      sourceRemove: vi.fn(async () => ok({ id: 'src1' })),
      sourceSync: vi.fn(async () => ok({})),
      sourceProviders: vi.fn(async () => ok({ deviceId: 'dev-primary', checkedAt: '', kinds: [] })),
      sourceTree: vi.fn(async () => ok({ files: [] })),
      sourceRead: vi.fn(async () =>
        ok({ path: 'a.md', markdown: '', mtime: '', truncated: false }),
      ),
      exports: vi.fn(async () => ok({ targets: [] })),
      exportAdd: vi.fn(async () => ok({ target: {} })),
      exportRun: vi.fn(async () => ok({})),
      exportRemove: vi.fn(async () => ok({ id: 'exp1' })),
      history: vi.fn(async () => ok({ today: '2030-01-15', runs: [], hasMore: false })),
      consolidateRun: vi.fn(async () => ok({ dryRun: false, run: null, changes: [] })),
      consolidateStatus: vi.fn(async () =>
        ok({
          enabled: true,
          lastRun: null,
          nextScheduledAt: null,
          fastModelConfigured: true,
          lastChangeCount: 0,
          pendingCount: 0,
        }),
      ),
      consolidateLog: vi.fn(async () =>
        ok({ date: '2030-01-15', runId: 'run1', logPath: null, text: '' }),
      ),
      consolidateUndo: vi.fn(async () =>
        ok({ runId: 'run1', reversed: 0, skipped: 0, skippedRecordIds: [], undoneAt: '' }),
      ),
      settingsGet: vi.fn(async () => ok({ autoGenerate: true, keepDays: null })),
      settingsUpdate: vi.fn(async () => ok({ autoGenerate: false, keepDays: 30 })),
      tokenList: vi.fn(async () => ok({ tokens: [] })),
      tokenAdd: vi.fn(async () => ok({ token: 't', record: {} })),
      tokenRemove: vi.fn(async () => ok({})),
      agentEndpoint: vi.fn(async () =>
        ok({ stdio: { command: 'classify', args: ['mcp', 'serve'] }, httpUrl: null }),
      ),
    } as unknown as MemoryManagementServerApi
    const dialog = dialogResult ? { showOpenDialog: vi.fn(async () => dialogResult) } : undefined
    const stop = registerMemoryManagementIpc({ ipc: ipc as never, service, dialog })
    const event = { sender: { getType: () => 'window' } }
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(event, ...args)
    return { handlers, service, dialog, stop, invoke }
  }

  it('validates and forwards every channel', async () => {
    const { service, dialog, invoke } = register({ canceled: false, filePaths: ['/tmp/notes.md'] })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.search, { query: 'staging', limit: 10 })
    expect(service.search).toHaveBeenCalledWith({ query: 'staging', limit: 10 })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.documentGet, {
      scopeKind: 'bot',
      scopeRef: 'chief',
      kind: 'fact',
    })
    expect(service.documentGet).toHaveBeenCalledWith({
      scopeKind: 'bot',
      scopeRef: 'chief',
      kind: 'fact',
    })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.documentSave, {
      scopeKind: 'global',
      scopeRef: 'default',
      markdown: '',
      version: 'v1',
    })
    expect(service.documentSave).toHaveBeenCalledWith({
      scopeKind: 'global',
      scopeRef: 'default',
      markdown: '',
      version: 'v1',
    })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceAdd, {
      kind: 'folder',
      device: 'dev-primary',
      path: '~/Notes',
      label: 'Notes',
    })
    expect(service.sourceAdd).toHaveBeenCalledWith({
      kind: 'folder',
      device: 'dev-primary',
      path: '~/Notes',
      label: 'Notes',
    })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceSet, { id: 'src1', enabled: true })
    expect(service.sourceSet).toHaveBeenCalledWith({ id: 'src1', enabled: true })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceSync, { id: 'src1' })
    expect(service.sourceSync).toHaveBeenCalledWith('src1')
    await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceSync, undefined)
    expect(service.sourceSync).toHaveBeenLastCalledWith(undefined)
    await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceProviders, { device: 'dev-primary' })
    expect(service.sourceProviders).toHaveBeenCalledWith('dev-primary')
    await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceRead, { sourceId: 'src1', path: 'a.md' })
    expect(service.sourceRead).toHaveBeenCalledWith('src1', 'a.md')
    await invoke(MEMORY_MANAGEMENT_CHANNELS.exportAdd, {
      device: 'dev-primary',
      path: '~/Out',
    })
    expect(service.exportAdd).toHaveBeenCalledWith({ device: 'dev-primary', path: '~/Out' })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.exportRun, { id: 'exp1' })
    expect(service.exportRun).toHaveBeenCalledWith('exp1')
    await invoke(MEMORY_MANAGEMENT_CHANNELS.history, { kind: 'extraction', limit: 50 })
    expect(service.history).toHaveBeenCalledWith({ kind: 'extraction', limit: 50 })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.consolidateLog, { runId: 'run1' })
    expect(service.consolidateLog).toHaveBeenCalledWith({ runId: 'run1' })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.consolidateUndo, { runId: 'run1' })
    expect(service.consolidateUndo).toHaveBeenCalledWith('run1')
    await invoke(MEMORY_MANAGEMENT_CHANNELS.settingsUpdate, { autoGenerate: false, keepDays: 90 })
    expect(service.settingsUpdate).toHaveBeenCalledWith({ autoGenerate: false, keepDays: 90 })
    await invoke(MEMORY_MANAGEMENT_CHANNELS.tokenAdd, { name: 'Memory', readOnly: true })
    expect(service.tokenAdd).toHaveBeenCalledWith({ name: 'Memory', readOnly: true })
    expect(await invoke(MEMORY_MANAGEMENT_CHANNELS.pickPath, 'file')).toEqual({
      ok: true,
      path: '/tmp/notes.md',
    })
    expect(dialog?.showOpenDialog).toHaveBeenCalledWith({
      properties: ['openFile'],
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    })
  })

  it('refuses invalid params and non-window senders', async () => {
    const { handlers, service, stop, invoke } = register()
    expect(await invoke(MEMORY_MANAGEMENT_CHANNELS.search, { query: '' })).toMatchObject({
      ok: false,
      code: 'invalid_params',
    })
    expect(
      await invoke(MEMORY_MANAGEMENT_CHANNELS.search, { query: 'x', limit: 51 }),
    ).toMatchObject({ ok: false })
    expect(
      await invoke(MEMORY_MANAGEMENT_CHANNELS.documentGet, { scopeKind: 'user', scopeRef: 'x' }),
    ).toMatchObject({ ok: false })
    expect(
      await invoke(MEMORY_MANAGEMENT_CHANNELS.documentSave, {
        scopeKind: 'global',
        scopeRef: 'default',
        markdown: 'x',
        version: '',
      }),
    ).toMatchObject({ ok: false })
    expect(
      await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceAdd, {
        kind: 'aside',
        device: 'dev',
        path: '',
      }),
    ).toMatchObject({ ok: false })
    expect(
      await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceSet, { id: 'src1', enabled: 'yes' }),
    ).toMatchObject({ ok: false })
    expect(await invoke(MEMORY_MANAGEMENT_CHANNELS.sourceRemove, 'bad id')).toMatchObject({
      ok: false,
    })
    expect(await invoke(MEMORY_MANAGEMENT_CHANNELS.history, { date: '2030-1-2' })).toMatchObject({
      ok: false,
    })
    expect(await invoke(MEMORY_MANAGEMENT_CHANNELS.settingsUpdate, { keepDays: 0 })).toMatchObject({
      ok: false,
    })
    expect(
      await invoke(MEMORY_MANAGEMENT_CHANNELS.tokenAdd, { name: 'Memory', readOnly: false }),
    ).toMatchObject({ ok: false })
    expect(await invoke(MEMORY_MANAGEMENT_CHANNELS.pickPath, 'other')).toEqual({
      ok: false,
      error: 'Invalid path kind.',
    })
    const fromView = handlers.get(MEMORY_MANAGEMENT_CHANNELS.status)?.({
      sender: { getType: () => 'view' },
    })
    expect(fromView).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(service.status).not.toHaveBeenCalled()
    stop()
    expect(handlers.size).toBe(0)
  })
})
