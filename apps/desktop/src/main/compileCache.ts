import { enableCompileCache } from 'node:module'
import { join } from 'node:path'

export function compileCacheDir(dataDir: string, version: string): string {
  return join(dataDir, 'compile-cache', version)
}

export function enableCompileCacheFor(dataDir: string, version: string): boolean {
  try {
    return enableCompileCache(compileCacheDir(dataDir, version)).status === 1
  } catch {
    return false
  }
}

export function runWithCompileCache(dataDir: string, version: string, load: () => void): void {
  enableCompileCacheFor(dataDir, version)
  load()
}
