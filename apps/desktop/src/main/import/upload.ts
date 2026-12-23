import { createReadStream } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import {
  MEDIA_DEVICE_HEADER,
  MEDIA_EXPIRES_HEADER,
  MEDIA_SIGNATURE_HEADER,
  MEDIA_URL_TTL_SECONDS,
  mediaSignedText,
  type EventFrame,
  type MethodName,
  type Params,
  type Result,
} from '@chaeyn/classify-protocol'
import {
  importNeedsBot,
  importProgressLine,
  type ImportRunRequest,
  type ImportRunResult,
} from '../../shared/import.js'
import { buildImportTar } from './archive.js'
import { computerRoot, missingSourceMessage } from './roots.js'

const SIGNED_FOR_SECONDS = Math.floor(MEDIA_URL_TTL_SECONDS / 2)
const TICKET = /^[A-Za-z0-9_-]{43}$/
const PROTOCOL_PATH_MAX = 1024
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000

const UPLOAD_BUNDLE_NAME = 'bundle.zip'
const UPLOAD_EXPORT_DIR = 'export'

export type ComputerImportDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  onEvent(listener: (frame: EventFrame) => void): () => void
  target(): { url: string; device: string } | null
  sign(text: string): string
  headers(url: string): Record<string, string> | undefined
  env?: NodeJS.ProcessEnv
  home?: string
  platform?: NodeJS.Platform
  now?: () => number
}

export type ImportService = {
  run(request: ImportRunRequest, onProgress: (line: string) => void): Promise<ImportRunResult>
  exportSkillText(): Promise<{ ok: true; text: string } | { ok: false; error: string }>
}

export function createImportService(deps: ComputerImportDeps): ImportService {
  return {
    run: (request, onProgress) => runImportRequest(deps, request, onProgress),
    exportSkillText: () => exportSkillText(deps),
  }
}

async function runImportRequest(
  deps: ComputerImportDeps,
  request: ImportRunRequest,
  onProgress: (line: string) => void,
): Promise<ImportRunResult> {
  if (importNeedsBot(request.source)) {
    if (request.bot === null) return { ok: false, error: 'Choose a bot.' }
  }
  if (request.place.kind === 'computer') return runComputerImport(deps, request, onProgress)
  return runDeviceImport(deps, request, onProgress)
}

export async function runComputerImport(
  deps: ComputerImportDeps,
  request: ImportRunRequest,
  onProgress: (line: string) => void,
): Promise<ImportRunResult> {
  const env = deps.env ?? process.env
  const home = deps.home ?? homeOf(env)
  const platform = deps.platform ?? process.platform
  const located = await locateComputer(request, env, home, platform)
  if (!located.ok) return located
  const packed = await buildImportTar({
    source: request.source,
    root: located.root,
    bundlePath: request.source === 'grok-bot' ? request.bundlePath : null,
    exportPath: request.source === 'grok-bot' ? request.exportPath : null,
    env,
  })
  if (!packed.ok) return packed
  try {
    const target = deps.target()
    if (target === null) return { ok: false, error: 'Not connected to a Classify Server.' }
    onProgress('Uploading…')
    let started: Result<'import.upload.start'>
    try {
      started = await deps.call('import.upload.start', { source: request.source })
    } catch (error) {
      return failed(error)
    }
    if (!TICKET.test(started.ticket) || started.path !== `/import/${started.ticket}`) {
      return { ok: false, error: 'The server sent an unexpected upload ticket.' }
    }
    const uploaded = await putTar(deps, target, started.path, packed.tarPath)
    if (!uploaded.ok) return uploaded
    const params: Params<'import.run'> = {
      source: request.source,
      device: `upload:${started.ticket}`,
      dryRun: request.dryRun,
      ...(importNeedsBot(request.source) && request.bot !== null ? { bot: request.bot } : {}),
      ...(packed.bundle ? { bundle: UPLOAD_BUNDLE_NAME } : {}),
      ...(packed.exportDir ? { export: UPLOAD_EXPORT_DIR } : {}),
    }
    return callRun(deps, params, request.source, onProgress)
  } finally {
    await packed.cleanup()
  }
}

async function runDeviceImport(
  deps: ComputerImportDeps,
  request: ImportRunRequest,
  onProgress: (line: string) => void,
): Promise<ImportRunResult> {
  if (request.place.kind !== 'device') return { ok: false, error: 'Choose where the files are.' }
  const tooLong = [request.dataPath, request.exportPath, request.bundlePath].some(
    (path) => path !== null && path.length > PROTOCOL_PATH_MAX,
  )
  if (tooLong) return { ok: false, error: 'That path is too long.' }
  const params: Params<'import.run'> = {
    source: request.source,
    device: request.place.id,
    dryRun: request.dryRun,
    ...(importNeedsBot(request.source) && request.bot !== null ? { bot: request.bot } : {}),
    ...(request.dataPath !== null ? { from: request.dataPath } : {}),
    ...(request.source === 'grok-bot' && request.exportPath !== null
      ? { export: request.exportPath }
      : {}),
    ...(request.source === 'grok-bot' && request.bundlePath !== null
      ? { bundle: request.bundlePath }
      : {}),
  }
  return callRun(deps, params, request.source, onProgress)
}

async function exportSkillText(
  deps: ComputerImportDeps,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    const result = await deps.call('import.exportSkill', {})
    return { ok: true, text: result.text }
  } catch (error) {
    return { ok: false, error: importErrorText(error) }
  }
}

async function callRun(
  deps: ComputerImportDeps,
  params: Params<'import.run'>,
  source: ImportRunRequest['source'],
  onProgress: (line: string) => void,
): Promise<ImportRunResult> {
  const stop = deps.onEvent((frame) => {
    if (frame.event !== 'import' || frame.data.source !== source) return
    onProgress(importProgressLine(frame.data.stage, frame.data.done, frame.data.total))
  })
  try {
    const result = await deps.call('import.run', params)
    return { ok: true, report: result.report, folder: result.folder, done: params.dryRun !== true }
  } catch (error) {
    return failed(error)
  } finally {
    stop()
  }
}

async function putTar(
  deps: ComputerImportDeps,
  target: { url: string; device: string },
  pathname: string,
  tarPath: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const info = await stat(tarPath)
  const expires = Math.floor((deps.now ?? Date.now)() / 1000) + SIGNED_FOR_SECONDS
  const signature = deps.sign(
    mediaSignedText({ method: 'PUT', pathname, expires, device: target.device }),
  )
  let response: Response
  try {
    response = await fetch(importUploadUrl(target.url, pathname), {
      method: 'PUT',
      headers: {
        ...deps.headers(target.url),
        [MEDIA_DEVICE_HEADER]: target.device,
        [MEDIA_EXPIRES_HEADER]: String(expires),
        [MEDIA_SIGNATURE_HEADER]: signature,
        'content-type': 'application/x-tar',
        'content-length': String(info.size),
      },
      body: Readable.toWeb(createReadStream(tarPath)) as ReadableStream,
      duplex: 'half',
      redirect: 'error',
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, error: 'Could not upload the import.' }
  }
  if (!response.ok) {
    const message = await refusal(response)
    return { ok: false, error: message }
  }
  await response.body?.cancel().catch(() => undefined)
  return { ok: true }
}

function importUploadUrl(serverUrl: string, pathname: string): string {
  const url = new URL(serverUrl)
  url.protocol = url.protocol === 'wss:' || url.protocol === 'https:' ? 'https:' : 'http:'
  url.pathname = pathname
  url.search = ''
  url.hash = ''
  return url.toString()
}

async function locateComputer(
  request: ImportRunRequest,
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
): Promise<{ ok: true; root: string | null } | { ok: false; error: string }> {
  const optional =
    request.source === 'grok-bot' && (request.bundlePath !== null || request.exportPath !== null)
  if (request.dataPath !== null) {
    const inspected = await inspectDirectory(request.dataPath)
    if (!inspected.ok) return { ok: false, error: inspected.error }
    return { ok: true, root: inspected.path }
  }
  const found = await computerRoot(request.source, env, home, platform)
  if (found === null) {
    if (optional) return { ok: true, root: null }
    return { ok: false, error: missingSourceMessage(request.source) }
  }
  const inspected = await inspectDirectory(found)
  if (!inspected.ok) {
    if (inspected.reason === 'missing' && optional) return { ok: true, root: null }
    if (inspected.reason === 'missing')
      return { ok: false, error: missingSourceMessage(request.source) }
    return { ok: false, error: inspected.error }
  }
  return { ok: true, root: inspected.path }
}

async function inspectDirectory(
  path: string,
): Promise<
  { ok: true; path: string } | { ok: false; reason: 'missing' | 'link' | 'other'; error: string }
> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink()) {
      return { ok: false, reason: 'link', error: 'That folder is a link. Choose the real folder.' }
    }
    if (!info.isDirectory()) {
      return { ok: false, reason: 'other', error: 'That path is not a folder.' }
    }
    return { ok: true, path }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { ok: false, reason: 'missing', error: 'That folder was not found on this computer.' }
    }
    return { ok: false, reason: 'other', error: 'That folder could not be read.' }
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = error.code
  return typeof code === 'string' ? code : undefined
}

function failed(error: unknown): ImportRunResult {
  if (isConflict(error)) return { ok: false, conflict: true }
  return { ok: false, error: importErrorText(error) }
}

function isConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'conflict'
}

function importErrorText(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return 'Import failed.'
}

function homeOf(env: NodeJS.ProcessEnv): string {
  const home = env.HOME ?? env.USERPROFILE
  return typeof home === 'string' && home.length > 0 ? home : ''
}

async function refusal(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message
  if (typeof message === 'string' && message.trim() !== '') return message
  return `The server answered ${String(response.status)}.`
}
