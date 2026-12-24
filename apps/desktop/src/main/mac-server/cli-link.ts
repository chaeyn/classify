import {
  appendFile,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { CliLink, MacServerResult } from '../../shared/mac-server'
import { LAUNCHER_MARK } from './install'

export const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH" # added by Classify'

export type CliDeps = {
  readonly link: string
  readonly launcher: string
  readonly home: string
  readonly shell: string
  commandV(): Promise<string | null>
}

type LinkState = 'missing' | 'ours' | 'foreign'

async function linkState(path: string): Promise<LinkState> {
  const info = await lstat(path).catch(() => null)
  if (info === null) return 'missing'
  if (!info.isSymbolicLink()) return 'foreign'
  const target = await readlink(path).catch(() => '')
  const text = await readFile(path, 'utf8').catch(() => null)
  if (text !== null) return text.split('\n').includes(LAUNCHER_MARK) ? 'ours' : 'foreign'
  return target.endsWith(join('classify-server', 'bin', 'maru')) ? 'ours' : 'foreign'
}

async function samePath(left: string, right: string): Promise<boolean> {
  if (left === right) return true
  const [a, b] = await Promise.all([
    realpath(left).catch(() => left),
    realpath(right).catch(() => right),
  ])
  return a === b
}

function cliPaths(link: string): { primary: string; alias: string } {
  const dir = dirname(link)
  const primary = basename(link) === 'maru' ? join(dir, 'classify') : link
  return { primary, alias: join(dirname(primary), 'maru') }
}

export async function checkCli(deps: CliDeps): Promise<CliLink> {
  const path = cliPaths(deps.link).primary
  const state = await linkState(path)
  if (state === 'missing') return { kind: 'missing', path }
  if (state === 'foreign') return { kind: 'foreign', path }
  const first = await deps.commandV()
  if (first === null) return { kind: 'not-on-path', path }
  if (await samePath(first, path)) return { kind: 'linked', path }
  return { kind: 'shadowed', path, first }
}

export async function linkCli(deps: CliDeps): Promise<MacServerResult> {
  if ((await lstat(deps.launcher).catch(() => null)) === null) {
    return { ok: false, error: 'Classify Server is not installed on this Mac.' }
  }
  const { primary, alias } = cliPaths(deps.link)
  for (const path of [primary, alias]) {
    if ((await linkState(path)) === 'foreign') {
      return { ok: false, error: `${path} is another program. Classify left it.` }
    }
  }
  await mkdir(dirname(primary), { recursive: true })
  for (const path of [primary, alias]) {
    const temporary = join(dirname(path), `.${basename(path)}.new.${String(process.pid)}`)
    await rm(temporary, { force: true })
    await symlink(deps.launcher, temporary)
    await rename(temporary, path)
  }
  return { ok: true }
}

function profileFile(home: string, shell: string): string {
  return join(home, basename(shell) === 'bash' ? '.bash_profile' : '.zprofile')
}

export async function addToPath(deps: CliDeps): Promise<MacServerResult> {
  const file = profileFile(deps.home, deps.shell)
  const text = await readFile(file, 'utf8').catch(() => '')
  if (text.split('\n').includes(PATH_LINE)) return { ok: true }
  const gap = text === '' || text.endsWith('\n') ? '' : '\n'
  await appendFile(file, `${gap}${PATH_LINE}\n`)
  return { ok: true }
}

export function parseCommandV(stdout: string): string | null {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.at(-1) ?? null
}
