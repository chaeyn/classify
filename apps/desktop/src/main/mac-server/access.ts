import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CloudflareAccess } from '../connection/config'

export const CLOUDFLARE_ACCESS_FILE = 'cloudflare-access.json'

export const CLOUDFLARE_ACCESS_ENV_NAMES = [
  'CLASSIFY_CF_ACCESS_CLIENT_ID',
  'CLASSIFY_CF_ACCESS_CLIENT_SECRET',
  'MARU_CF_ACCESS_CLIENT_ID',
  'MARU_CF_ACCESS_CLIENT_SECRET',
] as const

const UNSAFE_HEADER_VALUE = /[\r\n\0]/

export function normalizeCloudflareAccess(
  access: CloudflareAccess | undefined,
): CloudflareAccess | undefined {
  if (access === undefined) return undefined
  const clientId = access.clientId.trim()
  const clientSecret = access.clientSecret.trim()
  if (clientId === '' || clientSecret === '') return undefined
  if (UNSAFE_HEADER_VALUE.test(clientId) || UNSAFE_HEADER_VALUE.test(clientSecret)) {
    return undefined
  }
  return { clientId, clientSecret }
}

export function stripCloudflareAccessEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  delete next.CLASSIFY_CF_ACCESS_CLIENT_ID
  delete next.CLASSIFY_CF_ACCESS_CLIENT_SECRET
  delete next.MARU_CF_ACCESS_CLIENT_ID
  delete next.MARU_CF_ACCESS_CLIENT_SECRET
  return next
}

export function joinEnvironment(
  base: NodeJS.ProcessEnv,
  access: CloudflareAccess | undefined,
): NodeJS.ProcessEnv {
  const env = stripCloudflareAccessEnv(base)
  const checked = normalizeCloudflareAccess(access)
  if (checked === undefined) return env
  env.CLASSIFY_CF_ACCESS_CLIENT_ID = checked.clientId
  env.CLASSIFY_CF_ACCESS_CLIENT_SECRET = checked.clientSecret
  return env
}

function cloudflareAccessFile(dataDir: string): string {
  return join(dataDir, CLOUDFLARE_ACCESS_FILE)
}

function cloudflareAccessText(access: CloudflareAccess): string {
  return `${JSON.stringify({ clientId: access.clientId, clientSecret: access.clientSecret }, null, 2)}\n`
}

async function filePresent(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

async function readText(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null)
}

async function writePrivateFile(dataDir: string, path: string, text: string): Promise<void> {
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  await chmod(dataDir, 0o700)
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, text, { mode: 0o600 })
    await chmod(temporary, 0o600)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function syncCloudflareAccessFile(
  dataDir: string,
  access: CloudflareAccess | undefined,
): Promise<boolean> {
  const path = cloudflareAccessFile(dataDir)
  const checked = normalizeCloudflareAccess(access)
  if (checked === undefined) {
    if (!(await filePresent(path))) return false
    await rm(path, { force: true })
    return true
  }
  const text = cloudflareAccessText(checked)
  if ((await readText(path)) === text) return false
  await writePrivateFile(dataDir, path, text)
  return true
}
