import { lstat, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ATTACHMENT_MAX_BYTES } from '@chaeyn/classify-protocol'
import { PASTE_MAX_BYTES } from '../../shared/media-upload'
import { quotePaths, shellQuote } from '../../shared/shell-quote'
import {
  DROP_TTL_MS,
  overLimitReason,
  type TerminalDropInput,
  type TerminalDropResult,
} from '../../shared/terminal-drop'

export const TERMINAL_UPLOAD_TIMEOUT_MS = 120_000

const MAX_TREE_FILES = 200
const MAX_DEPTH = 40
const DROP_TTL_MINUTES = 24 * 60

export type DropExecResult =
  { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly problem: string }

type DropWhere =
  | { readonly kind: 'local'; readonly home: string }
  | { readonly kind: 'ssh'; readonly exec: (script: string) => Promise<DropExecResult> }

type DropClock = {
  readonly now: number
  newId(): string
  toPng(bytes: Uint8Array): Uint8Array | null
}

type Write = { readonly rel: string; readonly bytes: Uint8Array }

type Payload = {
  readonly id: string
  readonly writes: readonly Write[]
  readonly printRel: string
}

type Collected =
  | { readonly kind: 'skip-size'; readonly name: string }
  | { readonly kind: 'payload'; readonly payload: Payload }
  | { readonly kind: 'fail'; readonly reason: string }

function safeDropName(name: string, fallback: string): string {
  const base = name.split(/[/\\]/).pop() ?? ''
  let cleaned = ''
  for (const char of base) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 32 && code !== 127) cleaned += char
  }
  cleaned = cleaned.trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback
  return cleaned.slice(0, 200)
}

function pngName(name: string): string {
  const base = safeDropName(name, 'paste.png')
  if (/\.png$/i.test(base)) return base
  return `${base.replace(/\.(jpe?g|gif|webp|bmp)$/i, '')}.png`
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

function safeRel(rel: string): boolean {
  if (rel === '' || rel.startsWith('/') || rel.includes('\\')) return false
  return rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

export function remoteDropScript(payloads: readonly Payload[]): string {
  const lines = [
    'set -eu',
    'root="$HOME/.cache/maru/drops"',
    'mkdir -p "$root"',
    `find "$root" -mindepth 1 -maxdepth 1 -type d -mmin +${String(DROP_TTL_MINUTES)} -exec rm -rf {} + || true`,
  ]
  for (const payload of payloads) {
    if (!/^[a-f0-9]{16}$/.test(payload.id) || !safeRel(payload.printRel)) {
      throw new Error('Invalid drop path')
    }
    lines.push(`dest="$root/${payload.id}"`, 'mkdir -p "$dest"')
    for (const write of payload.writes) {
      if (!safeRel(write.rel)) throw new Error('Invalid drop path')
      const file = `"$dest"/${shellQuote(write.rel)}`
      const body = Buffer.from(write.bytes).toString('base64')
      lines.push(
        `file=${file}`,
        'mkdir -p "$(dirname "$file")"',
        `printf '%s' '${body}' | base64 -d > "$file"`,
      )
    }
    const printed =
      payload.writes.length === 0
        ? `"$dest"/${shellQuote(payload.printRel)}`
        : `"$dest"/${shellQuote(payload.printRel)}`
    if (payload.writes.length === 0) lines.push(`mkdir -p ${printed}`)
    lines.push(`printf '%s\\n' ${printed}`)
  }
  return `${lines.join('\n')}\n`
}

function dropsRoot(home: string): string {
  return join(home, '.cache', 'maru', 'drops')
}

async function pruneDrops(root: string, now: number): Promise<void> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    return
  }
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory()) return
      const dir = join(root, entry.name)
      try {
        const info = await stat(dir)
        if (now - info.mtimeMs >= DROP_TTL_MS) await rm(dir, { recursive: true, force: true })
      } catch {} // oxlint-disable-line no-empty
    }),
  )
}

async function describe(
  path: string,
  follow: boolean,
): Promise<{ size: number; kind: 'file' | 'dir' | 'other' } | null> {
  try {
    const info = follow ? await stat(path) : await lstat(path)
    if (!follow && info.isSymbolicLink()) return { size: info.size, kind: 'other' }
    if (info.isDirectory()) return { size: info.size, kind: 'dir' }
    if (info.isFile()) return { size: info.size, kind: 'file' }
    return { size: info.size, kind: 'other' }
  } catch {
    return null
  }
}

async function readTree(
  abs: string,
  rel: string,
  bag: { bytes: number; files: number; writes: Write[] },
  maxBytes: number,
  depth: number,
): Promise<string | null> {
  const follow = depth === 0
  const info = await describe(abs, follow)
  if (!info || info.kind === 'other') {
    if (!follow) return null
    return `Could not read ${safeDropName(basename(abs), 'the file')}.`
  }
  if (info.kind === 'dir') {
    if (depth > MAX_DEPTH) return 'That folder is too deep to drop.'
    let children: string[]
    try {
      children = await readdir(abs)
    } catch {
      return `Could not read ${safeDropName(basename(abs), 'the folder')}.`
    }
    for (const child of children) {
      const name = safeDropName(child, '')
      if (!name) continue
      const error = await readTree(join(abs, child), `${rel}/${name}`, bag, maxBytes, depth + 1)
      if (error) return error
    }
    return null
  }
  if (info.size > maxBytes || bag.bytes + info.size > maxBytes) return 'over'
  if (bag.files >= MAX_TREE_FILES) return 'many'
  try {
    bag.writes.push({ rel, bytes: new Uint8Array(await readFile(abs)) })
  } catch {
    return `Could not read ${safeDropName(basename(abs), 'the file')}.`
  }
  bag.bytes += info.size
  bag.files += 1
  return null
}

function mapTreeError(error: string, name: string): Collected {
  if (error === 'over') return { kind: 'skip-size', name }
  if (error === 'many') return { kind: 'fail', reason: `${name} has too many files to drop.` }
  return { kind: 'fail', reason: error }
}

async function collectPath(
  abs: string,
  id: string,
  maxBytes: number,
  remote: boolean,
): Promise<Collected | { kind: 'local'; path: string }> {
  if (!isAbsolutePath(abs)) return { kind: 'fail', reason: 'Could not read the file.' }
  const name = safeDropName(basename(abs), 'file')
  const info = await describe(abs, true)
  if (!info || info.kind === 'other') return { kind: 'fail', reason: `Could not read ${name}.` }
  if (!remote) {
    if (info.kind === 'file' && info.size > maxBytes) return { kind: 'skip-size', name }
    return { kind: 'local', path: abs }
  }
  if (info.kind === 'file' && info.size > maxBytes) return { kind: 'skip-size', name }
  const bag = { bytes: 0, files: 0, writes: [] as Write[] }
  const error =
    info.kind === 'dir'
      ? await readTree(abs, name, bag, maxBytes, 0)
      : await readTree(abs, name, bag, maxBytes, 0)
  if (error) return mapTreeError(error, name)
  if (info.kind === 'file' && bag.writes.length !== 1) {
    return { kind: 'fail', reason: `Could not read ${name}.` }
  }
  return { kind: 'payload', payload: { id, writes: bag.writes, printRel: name } }
}

function parsePrinted(stdout: string, payloads: readonly Payload[]): string[] | null {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (lines.length < payloads.length) return null
  const paths = lines.slice(-payloads.length)
  for (let i = 0; i < payloads.length; i += 1) {
    const path = paths[i] ?? ''
    const id = payloads[i]?.id ?? ''
    if (!path.startsWith('/') || !path.includes(`/.cache/maru/drops/${id}`)) return null
  }
  return paths
}

async function upload(
  where: Extract<DropWhere, { kind: 'ssh' }>,
  payloads: readonly Payload[],
): Promise<{ ok: true; paths: string[] } | { ok: false; reason: string }> {
  if (payloads.length === 0) return { ok: true, paths: [] }
  let script: string
  try {
    script = remoteDropScript(payloads)
  } catch {
    return { ok: false, reason: 'Could not upload the file.' }
  }
  const result = await where.exec(script).catch(() => ({
    ok: false as const,
    problem: 'Could not upload the file.',
  }))
  if (!result.ok) return { ok: false, reason: result.problem }
  const paths = parsePrinted(result.stdout, payloads)
  if (!paths) return { ok: false, reason: 'Could not upload the file.' }
  return { ok: true, paths }
}

async function saveLocal(
  home: string,
  payload: Payload,
  now: number,
): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
  const root = dropsRoot(home)
  const dir = join(root, payload.id)
  try {
    await pruneDrops(root, now)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (payload.writes.length === 0) {
      const folder = join(dir, payload.printRel)
      await mkdir(folder, { recursive: true, mode: 0o700 })
      return { ok: true, path: folder }
    }
    let printed = ''
    for (const write of payload.writes) {
      if (!safeRel(write.rel)) return { ok: false, reason: 'Could not save the file.' }
      const file = join(dir, ...write.rel.split('/'))
      await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
      await writeFile(file, write.bytes, { mode: 0o600 })
      if (write.rel === payload.printRel || printed === '') printed = file
    }
    const only = payload.writes[0]
    const path =
      payload.writes.length === 1 && only
        ? join(dir, ...only.rel.split('/'))
        : join(dir, ...payload.printRel.split('/'))
    return { ok: true, path: path || printed }
  } catch {
    return { ok: false, reason: 'Could not save the file.' }
  }
}

export async function placeTerminalDrop(
  where: DropWhere,
  input: TerminalDropInput,
  clock: DropClock,
): Promise<TerminalDropResult> {
  const pathLimit = where.kind === 'local' ? ATTACHMENT_MAX_BYTES : PASTE_MAX_BYTES
  const placed: string[] = []
  const tooBig = new Map<number, string[]>()
  const skip = (name: string, limit: number) =>
    tooBig.set(limit, [...(tooBig.get(limit) ?? []), name])
  const payloads: Payload[] = []

  const take = (
    collected: Collected | { kind: 'local'; path: string },
  ): TerminalDropResult | null => {
    if (collected.kind === 'local') {
      placed.push(collected.path)
      return null
    }
    if (collected.kind === 'skip-size') {
      skip(collected.name, pathLimit)
      return null
    }
    if (collected.kind === 'fail') return { ok: false, reason: collected.reason }
    payloads.push(collected.payload)
    return null
  }

  if (where.kind === 'local') await pruneDrops(dropsRoot(where.home), clock.now)

  for (const path of input.paths) {
    const collected = await collectPath(path, clock.newId(), pathLimit, where.kind === 'ssh')
    const failed = take(collected)
    if (failed) return failed
  }

  for (const file of input.files) {
    if (file.bytes.byteLength > PASTE_MAX_BYTES) {
      skip(safeDropName(file.name, 'file'), PASTE_MAX_BYTES)
      continue
    }
    const name = file.png ? pngName(file.name) : safeDropName(file.name, 'pasted-file')
    const bytes = file.png ? clock.toPng(file.bytes) : file.bytes
    if (!bytes) return { ok: false, reason: 'Could not read the image.' }
    if (bytes.byteLength > PASTE_MAX_BYTES) {
      skip(name, PASTE_MAX_BYTES)
      continue
    }
    const payload: Payload = {
      id: clock.newId(),
      writes: [{ rel: name, bytes }],
      printRel: name,
    }
    if (where.kind === 'local') {
      const saved = await saveLocal(where.home, payload, clock.now)
      if (!saved.ok) return saved
      placed.push(saved.path)
    } else {
      payloads.push(payload)
    }
  }

  if (where.kind === 'ssh') {
    const uploaded = await upload(where, payloads)
    if (!uploaded.ok) return uploaded
    placed.push(...uploaded.paths)
  }

  const warning =
    tooBig.size > 0
      ? [...tooBig].map(([limit, names]) => overLimitReason(names, limit)).join(' ')
      : undefined
  if (placed.length === 0) {
    return { ok: false, reason: warning ?? 'Drop a file or folder.' }
  }
  return warning
    ? { ok: true, text: quotePaths(placed), warning }
    : { ok: true, text: quotePaths(placed) }
}
