import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DSH_WORKER } from './dsh-worker'

const serverFile = (name: string) =>
  fileURLToPath(new URL(`../../../../apps/server/src/engines/${name}`, import.meta.url))

function readServer(name: string): string {
  try {
    return readFileSync(serverFile(name), 'utf8')
  } catch {
    throw new Error(`dsh-worker test: could not read apps/server/src/engines/${name}`)
  }
}

function extract(source: string, pattern: RegExp, what: string): string {
  const found = pattern.exec(source)?.[1]
  if (found === undefined) {
    throw new Error(
      `dsh-worker test: could not find ${what} in the server source; update apps/desktop/src/shared/dsh-worker.ts`,
    )
  }
  return found
}

describe('DeepSeek Harness install requirements', () => {
  it('match the server pin, Node range, and install command', () => {
    const dsh = readServer('dsh.ts')
    const install = readServer('install.ts')
    const version = extract(dsh, /export const DSH_VERSION = "([^"]+)"/, 'DSH_VERSION')
    const nodeRange = extract(dsh, /const DSH_NODE_RANGE = "([^"]+)"/, 'DSH_NODE_RANGE')
    const command = extract(
      install,
      /dsh:\s*\{\s*command:\s*"([^"]+)"/,
      'ENGINE_INSTALL.dsh.command',
    )
    expect(command).toBe(`npm install -g @deepseek-ai/dsh@${version}`)
    expect(DSH_WORKER.installCommand).toBe(command)
    expect(DSH_WORKER.nodeRange).toBe(nodeRange)
  })
})
