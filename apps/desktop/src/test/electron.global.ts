import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

export default function setup(): void {
  nodeRequire('electron')
}
