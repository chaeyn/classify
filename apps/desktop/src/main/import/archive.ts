import { spawn } from 'node:child_process'
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ImportSourceId } from '../../shared/import.js'
import { allowFor, listAllowlisted } from './allow.js'

const EXPORT_NAME = /^grok-bot-export-.*\.json$/
const TAR_TIMEOUT_MS = 10 * 60 * 1000

type BuiltTar = {
  ok: true
  tarPath: string
  bundle: boolean
  exportDir: boolean
  cleanup: () => Promise<void>
}

type TarFailure = { ok: false; error: string }

export async function buildImportTar(input: {
  source: ImportSourceId
  root: string | null
  bundlePath: string | null
  exportPath: string | null
  env?: NodeJS.ProcessEnv
}): Promise<BuiltTar | TarFailure> {
  const env = input.env ?? process.env
  const work = await mkdirTemp()
  const cleanup = async (): Promise<void> => {
    await rm(work, { recursive: true, force: true })
  }
  try {
    const archive = join(work, 'import.tar')
    let exists = false
    if (input.root !== null) {
      const files = await listAllowlisted(input.root, allowFor(input.source))
      if (files.length > 0) {
        const list = join(work, 'files.list')
        await writeFile(list, Buffer.concat(files.map((file) => Buffer.from(`${file}\0`))))
        await runTar(['-cf', archive, '-C', input.root, '--null', '-T', list], env)
        exists = true
      }
    }
    let bundle = false
    if (input.bundlePath !== null) {
      const copied = await copyRegular(input.bundlePath, join(work, 'bundle.zip'))
      if (!copied) {
        await cleanup()
        return { ok: false, error: 'Choose a bundle zip.' }
      }
      await runTar([exists ? '-rf' : '-cf', archive, '-C', work, 'bundle.zip'], env)
      exists = true
      bundle = true
    }
    let exportDir = false
    if (input.exportPath !== null) {
      const names = await exportNames(input.exportPath)
      if (names === null) {
        await cleanup()
        return { ok: false, error: 'Choose an export folder.' }
      }
      if (names.length === 0) {
        await cleanup()
        return { ok: false, error: 'That folder has no Grok Bot export files.' }
      }
      for (const name of names) {
        const copied = await copyRegular(join(input.exportPath, name), join(work, 'export', name))
        if (!copied) {
          await cleanup()
          return { ok: false, error: 'Choose an export folder.' }
        }
      }
      await runTar([exists ? '-rf' : '-cf', archive, '-C', work, 'export'], env)
      exists = true
      exportDir = true
    }
    if (!exists) {
      await cleanup()
      return { ok: false, error: 'Nothing to import was found on this computer.' }
    }
    return { ok: true, tarPath: archive, bundle, exportDir, cleanup }
  } catch {
    await cleanup()
    return { ok: false, error: 'Could not pack the files on this computer.' }
  }
}

function mkdirTemp(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'classify-import-'))
}

async function exportNames(dir: string): Promise<string[] | null> {
  let info
  try {
    info = await lstat(dir)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null
    throw error
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return null
  const entries = await readdir(dir, { withFileTypes: true })
  return entries
    .filter((entry) => !entry.isSymbolicLink() && entry.isFile() && EXPORT_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort()
}

async function copyRegular(source: string, dest: string): Promise<boolean> {
  let info
  try {
    info = await lstat(source)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false
    throw error
  }
  if (info.isSymbolicLink() || !info.isFile()) return false
  await mkdir(dirname(dest), { recursive: true })
  await copyFile(source, dest)
  return true
}

function runTar(args: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', [...args], { stdio: ['ignore', 'ignore', 'pipe'], env })
    let settled = false
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, TAR_TIMEOUT_MS)
    timer.unref()
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error === undefined) resolve()
      else reject(error)
    }
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (code === 0) finish()
      else finish(new Error('tar failed'))
    })
  })
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = error.code
  return typeof code === 'string' ? code : undefined
}
