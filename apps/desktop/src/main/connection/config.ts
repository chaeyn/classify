import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

export type CloudflareAccess = { clientId: string; clientSecret: string }

export type SecretBox = {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plain: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string }>
}

const SECURE_STORAGE_DEADLINE_MS = 10_000

function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error(`secure storage did not answer within ${String(ms / 1000)} s (${what})`)),
      ms,
    )
  })
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer))
}

export function boundedSecrets(secrets: SecretBox, ms = SECURE_STORAGE_DEADLINE_MS): SecretBox {
  return {
    isAsyncEncryptionAvailable: () =>
      withDeadline(secrets.isAsyncEncryptionAvailable(), ms, 'availability check'),
    encryptStringAsync: (plain) => withDeadline(secrets.encryptStringAsync(plain), ms, 'encrypt'),
    decryptStringAsync: (sealed) => withDeadline(secrets.decryptStringAsync(sealed), ms, 'decrypt'),
  }
}

export type SettingsFile = {
  read(): string | null
  write(text: string): void
}

export function settingsFile(path: string): SettingsFile {
  return {
    read() {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return null
      }
    },
    write(text) {
      const temp = `${path}.${String(process.pid)}.tmp`
      rmSync(temp, { force: true })
      writeFileSync(temp, text, { mode: 0o600 })
      renameSync(temp, path)
    },
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '[::1]', '::1'])

export function cloudflareAccessHeaders(
  url: string,
  access: CloudflareAccess | undefined,
): Record<string, string> | undefined {
  if (!access) return undefined
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'wss:') return undefined
  if (LOOPBACK_HOSTS.has(parsed.hostname) || /^127(\.\d{1,3}){3}$/.test(parsed.hostname)) {
    return undefined
  }
  return { 'CF-Access-Client-Id': access.clientId, 'CF-Access-Client-Secret': access.clientSecret }
}

function pair(
  clientId: string | undefined,
  clientSecret: string | undefined,
): CloudflareAccess | undefined {
  const id = clientId?.trim()
  const secret = clientSecret?.trim()
  return id && secret ? { clientId: id, clientSecret: secret } : undefined
}

type CloudflareAccessDeps = {
  file: SettingsFile
  secrets: SecretBox
  env: Record<string, string | undefined>
  log?: (message: string) => void
}

async function unseal(deps: CloudflareAccessDeps, sealed: unknown): Promise<string | undefined> {
  if (typeof sealed !== 'string') return undefined
  try {
    return (await deps.secrets.decryptStringAsync(Buffer.from(sealed, 'base64'))).result
  } catch {
    deps.log?.('a saved Cloudflare Access credential could not be decrypted, so it is ignored')
    return undefined
  }
}

export async function loadCloudflareAccess(
  deps: CloudflareAccessDeps,
): Promise<CloudflareAccess | undefined> {
  const fromEnv = () => {
    const classifyId = deps.env['CLASSIFY_CF_ACCESS_CLIENT_ID']?.trim()
    const classifySecret = deps.env['CLASSIFY_CF_ACCESS_CLIENT_SECRET']?.trim()
    if ((classifyId?.length ?? 0) > 0 || (classifySecret?.length ?? 0) > 0) {
      return pair(classifyId, classifySecret)
    }
    return pair(deps.env['MARU_CF_ACCESS_CLIENT_ID'], deps.env['MARU_CF_ACCESS_CLIENT_SECRET'])
  }
  const text = deps.file.read()
  if (!text) return fromEnv()
  let stored: { cfAccessClientId?: unknown; cfAccessClientSecret?: unknown }
  try {
    stored = JSON.parse(text) as typeof stored
  } catch {
    deps.log?.('the saved connection settings could not be read, so they are ignored')
    return fromEnv()
  }
  if (
    typeof stored.cfAccessClientId !== 'string' &&
    typeof stored.cfAccessClientSecret !== 'string'
  ) {
    return fromEnv()
  }
  const secure = await deps.secrets.isAsyncEncryptionAvailable().catch(() => false)
  if (!secure) {
    deps.log?.('secure storage is unavailable, so the saved Cloudflare Access token cannot be read')
    return undefined
  }
  return pair(
    await unseal(deps, stored.cfAccessClientId),
    await unseal(deps, stored.cfAccessClientSecret),
  )
}
