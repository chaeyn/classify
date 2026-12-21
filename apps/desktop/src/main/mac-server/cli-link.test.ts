import { chmod, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addToPath, checkCli, linkCli, parseCommandV, PATH_LINE, type CliDeps } from './cli-link'
import { LAUNCHER_MARK } from './install'

let home: string
let launcher: string
let link: string

function deps(first: string | null = null, shell = '/bin/zsh'): CliDeps {
  return { link, launcher, home, shell, commandV: async () => first }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'mac-cli-'))
  launcher = join(home, '.local', 'share', 'maru-server', 'bin', 'maru')
  link = join(home, '.local', 'bin', 'maru')
  await mkdir(join(launcher, '..'), { recursive: true })
  await writeFile(launcher, `#!/bin/sh\n${LAUNCHER_MARK}\nexec node bin.js "$@"\n`)
  await chmod(launcher, 0o755)
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('checkCli', () => {
  it('is missing with no file at ~/.local/bin/maru', async () => {
    expect(await checkCli(deps())).toEqual({ kind: 'missing', path: link })
  })

  it('is linked when the login shell finds the link first', async () => {
    await linkCli(deps())
    expect(await checkCli(deps(link))).toEqual({ kind: 'linked', path: link })
  })

  it('is not on PATH when the login shell finds no maru', async () => {
    await linkCli(deps())
    expect(await checkCli(deps(null))).toEqual({ kind: 'not-on-path', path: link })
  })

  it('is shadowed by another maru earlier on PATH', async () => {
    await linkCli(deps())
    expect(await checkCli(deps('/opt/homebrew/bin/maru'))).toEqual({
      kind: 'shadowed',
      path: link,
      first: '/opt/homebrew/bin/maru',
    })
  })

  it('is foreign when ~/.local/bin/maru is another program', async () => {
    await mkdir(join(link, '..'), { recursive: true })
    await writeFile(link, '#!/bin/sh\necho other\n')
    expect(await checkCli(deps(link))).toEqual({ kind: 'foreign', path: link })
  })
})

describe('linkCli', () => {
  it('links a missing command to the launcher', async () => {
    expect(await linkCli(deps())).toEqual({ ok: true })
    expect(await readlink(link)).toBe(launcher)
  })

  it('replaces a link to another maru-server launcher', async () => {
    const old = join(home, 'old-maru-server', 'bin', 'maru')
    await mkdir(join(old, '..'), { recursive: true })
    await writeFile(old, `#!/bin/sh\n${LAUNCHER_MARK}\n`)
    await mkdir(join(link, '..'), { recursive: true })
    await symlink(old, link)
    expect(await linkCli(deps())).toEqual({ ok: true })
    expect(await readlink(link)).toBe(launcher)
  })

  it('leaves another program in place', async () => {
    await mkdir(join(link, '..'), { recursive: true })
    await writeFile(link, '#!/bin/sh\necho other\n')
    expect(await linkCli(deps())).toEqual({
      ok: false,
      error: `${link} is another program. Classify left it.`,
    })
    expect(await readFile(link, 'utf8')).toBe('#!/bin/sh\necho other\n')
  })
})

describe('addToPath', () => {
  it('appends the marked line to ~/.zprofile once', async () => {
    await writeFile(join(home, '.zprofile'), 'eval "$(/opt/homebrew/bin/brew shellenv)"')
    await addToPath(deps())
    await addToPath(deps())
    expect(await readFile(join(home, '.zprofile'), 'utf8')).toBe(
      `eval "$(/opt/homebrew/bin/brew shellenv)"\n${PATH_LINE}\n`,
    )
  })

  it('writes ~/.bash_profile for bash', async () => {
    await addToPath(deps(null, '/bin/bash'))
    expect(await readFile(join(home, '.bash_profile'), 'utf8')).toBe(`${PATH_LINE}\n`)
  })
})

describe('parseCommandV', () => {
  it.each([
    ['/Users/test/.local/bin/maru\n', '/Users/test/.local/bin/maru'],
    ['Last login: today\n/usr/local/bin/maru\n', '/usr/local/bin/maru'],
    ['', null],
  ])('reads %j', (stdout, first) => {
    expect(parseCommandV(stdout)).toBe(first)
  })
})
