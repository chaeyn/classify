import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EventFrame, MethodName, Params, Result } from '@chaeyn/classify-protocol'
import type { ImportRunRequest } from '../../shared/import.js'
import { runComputerImport, type ComputerImportDeps } from './upload.js'

const TICKET = 'a'.repeat(43)
const roots: string[] = []
const servers: Server[] = []

type Received = { method: string; url: string; length: string | undefined; bytes: Buffer }

afterEach(async () => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  )
})

describe('this computer upload', () => {
  it('does not call the server when Codex data is missing', async () => {
    const call = vi.fn()
    const result = await runComputerImport(
      deps(call),
      request({ dataPath: null, dryRun: true }),
      () => undefined,
    )
    expect(result).toEqual({ ok: false, error: 'Codex data was not found on this computer.' })
    expect(call).not.toHaveBeenCalled()
  })

  it('uploads the tar and runs the import on that ticket', async () => {
    const root = scratch()
    writeFileSync(join(root, 'AGENTS.md'), 'instructions\n')
    const calls: { method: string; params: unknown }[] = []
    const lines: string[] = []
    const call: ComputerImportDeps['call'] = async (method, params) => {
      calls.push({ method, params })
      if (method === 'import.upload.start') {
        return {
          ticket: TICKET,
          path: `/import/${TICKET}`,
          expiresAt: '2026-01-02T03:14:05.000Z',
        } as Result<typeof method>
      }
      if (method === 'import.run') {
        return { report: 'report', folder: 'import/codex-2026-01-02' } as Result<typeof method>
      }
      throw new Error(method)
    }
    const server = await importServer(201)
    const result = await runComputerImport(
      deps(call, server.url),
      request({ dataPath: root, dryRun: true }),
      (line) => lines.push(line),
    )
    expect(result).toEqual({
      ok: true,
      report: 'report',
      folder: 'import/codex-2026-01-02',
      done: false,
    })
    expect(lines[0]).toBe('Uploading…')
    expect(calls.map((call) => call.method)).toEqual(['import.upload.start', 'import.run'])
    expect(calls[1]?.params).toMatchObject({
      source: 'codex',
      bot: 'bot-test',
      device: `upload:${TICKET}`,
      dryRun: true,
    })
  })

  it('streams the tar from disk with its length declared', async () => {
    const root = scratch()
    writeFileSync(join(root, 'AGENTS.md'), 'instructions\n'.repeat(50_000))
    const server = await importServer(201)
    const result = await runComputerImport(
      deps(startingCall(), server.url),
      request({ dataPath: root, dryRun: true }),
      () => undefined,
    )
    expect(result).toMatchObject({ ok: true })
    expect(server.received).toHaveLength(1)
    const [put] = server.received
    expect(put?.method).toBe('PUT')
    expect(put?.url).toBe(`/import/${TICKET}`)
    expect(put?.length).toBe(String(put?.bytes.byteLength))
    expect(put?.bytes.subarray(257, 262).toString()).toBe('ustar')
  })

  it('shows the server refusal', async () => {
    const root = scratch()
    writeFileSync(join(root, 'AGENTS.md'), 'instructions\n')
    const server = await importServer(413, { error: { message: 'The import is too large.' } })
    const result = await runComputerImport(
      deps(startingCall(), server.url),
      request({ dataPath: root, dryRun: true }),
      () => undefined,
    )
    expect(result).toEqual({ ok: false, error: 'The import is too large.' })
  })

  it('turns a conflict into the form flag', async () => {
    const root = scratch()
    writeFileSync(join(root, 'AGENTS.md'), 'instructions\n')
    const call: ComputerImportDeps['call'] = async (method) => {
      if (method === 'import.upload.start') {
        return {
          ticket: TICKET,
          path: `/import/${TICKET}`,
          expiresAt: '2026-01-02T03:14:05.000Z',
        } as Result<typeof method>
      }
      throw Object.assign(new Error('codex import is already running'), { code: 'conflict' })
    }
    const server = await importServer(201)
    const result = await runComputerImport(
      deps(call, server.url),
      request({ dataPath: root, dryRun: false }),
      () => undefined,
    )
    expect(result).toEqual({ ok: false, conflict: true })
  })
})

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'classify-upload-'))
  roots.push(root)
  mkdirSync(root, { recursive: true })
  return root
}

function request(patch: Pick<ImportRunRequest, 'dataPath' | 'dryRun'>): ImportRunRequest {
  return {
    source: 'codex',
    place: { kind: 'computer' },
    bot: 'bot-test',
    exportPath: null,
    bundlePath: null,
    dataPath: patch.dataPath,
    dryRun: patch.dryRun,
  }
}

function startingCall(): ComputerImportDeps['call'] {
  return async (method) => {
    if (method === 'import.upload.start') {
      return {
        ticket: TICKET,
        path: `/import/${TICKET}`,
        expiresAt: '2026-01-02T03:14:05.000Z',
      } as Result<typeof method>
    }
    if (method === 'import.run') {
      return { report: 'report', folder: 'import/codex-2026-01-02' } as Result<typeof method>
    }
    throw new Error(method)
  }
}

async function importServer(
  status: number,
  reply: unknown = { files: 1, bytes: 1 },
): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      received.push({
        method: req.method ?? '',
        url: req.url ?? '',
        length: req.headers['content-length'],
        bytes: Buffer.concat(chunks),
      })
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `ws://127.0.0.1:${String(port)}`, received }
}

function deps(
  call: <M extends MethodName>(method: M, params: Params<M>) => Promise<Result<M>>,
  url = 'ws://127.0.0.1:9',
): ComputerImportDeps {
  return {
    call,
    onEvent: (listener) => {
      const frame = {
        event: 'import',
        seq: 1,
        data: { source: 'codex', stage: 'reading', done: 1, total: 1 },
      } as EventFrame
      listener(frame)
      return () => undefined
    },
    target: () => ({ url, device: 'dev-test' }),
    sign: () => 'sig',
    headers: () => undefined,
    env: { HOME: scratch(), PATH: process.env.PATH ?? '' },
    platform: 'linux',
    now: () => Date.parse('2026-01-02T03:04:05.000Z'),
  }
}
