import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

export function resolveServerDataDir(
  env: NodeJS.ProcessEnv,
  home: string,
  exists: (path: string) => boolean = existsSync,
): string {
  const override = env.CLASSIFY_HOME?.trim() || env.MARU_HOME?.trim()
  if (override !== undefined && override.length > 0) return resolve(override)
  const classify = join(home, '.classify')
  if (exists(classify)) return classify
  return join(home, '.maru')
}
