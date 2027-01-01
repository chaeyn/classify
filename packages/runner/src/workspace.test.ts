import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_LOCATION, parseRunId, sshLocation, type RunId } from './model.js'
import { createLocalExec, type ShellExec } from './shell.js'
import type { RunsSource } from './source.js'
import {
  LAUNCH_ENGINES,
  abandonLaunch,
  launch,
  launchScript,
  listTerminals,
  openTerminalScript,
  parseLaunch,
  parseLaunchWindow,
  parseOpenTerminal,
  parseProbe,
  probeScript,
  runKey,
  slugOf,
} from './workspace.js'

let home: string
let bin: string
let exec: ShellExec

async function fakeBin(name: string, body: string): Promise<void> {
  const path = join(bin, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
}

async function tmuxCalls(): Promise<string[][]> {
  const log = await readFile(join(home, 'tmux.log'), 'utf8').catch(() => '')
  return log
    .split('\n--\n')
    .filter((call) => call.trim() !== '')
    .map((call) => call.split('\n').filter((line) => line !== ''))
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'classify-workspace-'))
  bin = join(home, 'bin')
  await mkdir(bin)
  await mkdir(join(home, 'code', 'app'), { recursive: true })
  await fakeBin(
    'tmux',
    `for a in "$@"; do printf '%s\\n' "$a"; done >> "$HOME/tmux.log"; printf -- '--\\n' >> "$HOME/tmux.log"
case " $* " in *" has-session "*) exit 1 ;; esac
exit 0`,
  )
  await fakeBin(
    'claude',
    `[ "$1" = -- ] || exit 9
printf '%s' "$2" > "$HOME/claude-prompt.txt"; pwd > "$HOME/claude-cwd.txt"; printf '%s' "\${TMPDIR-}" > "$HOME/claude-tmpdir.txt"; exit 3`,
  )
  exec = createLocalExec({ PATH: `${bin}:/usr/bin:/bin`, HOME: home })
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

const key = parseRunId('20261116-0900-fix-it') as RunId
const place = { session: 'maru-runs', root: '~/runs' }

async function launchWith(prompt: string, engine: 'claude-code' | 'cursor' = 'claude-code') {
  const result = await exec(
    'sh -s',
    launchScript({
      place,
      key,
      engine,
      folder: '~/code/app',
      prompt,
      ownerSession: null,
      notify: true,
    }),
  )
  if (!result.ok) throw new Error(result.problem)
  return result.stdout
}

describe('probe', () => {
  it('finds tmux', async () => {
    const result = await exec('sh -s', probeScript())
    expect(result.ok && parseProbe(result.stdout, LOCAL_LOCATION)).toEqual({
      location: LOCAL_LOCATION,
      tmux: true,
      problem: null,
    })
  })
})

describe('launch script', () => {
  it('names the codex engine and looks for the codex CLI', () => {
    const script = launchScript({
      place,
      key,
      engine: 'codex',
      folder: '~/code/app',
      prompt: 'Say hello',
      ownerSession: null,
      notify: true,
    })
    expect(script).toContain('engine=codex\nnotify=1\n')
    expect(script).toContain('command -v codex')
    expect(script).toContain('"$cli" "$@" -- "$(cat "$dir/prompt.txt")"')
    expect(LAUNCH_ENGINES.codex).toEqual({ bins: ['codex'], label: 'Codex' })
    expect(parseLaunch('E no-engine\n', 'This Mac', 'codex')).toEqual({
      ok: false,
      reason: 'Codex is not installed on This Mac.',
    })
  })

  it('passes env through a run file and keeps it off the window command', async () => {
    const plan = { place, key, engine: 'claude-code', folder: '~/code/app', prompt: 'Say hello', ownerSession: null, notify: true } as const
    const value = `it's "a" $HOME \`value\``
    const fixed = () => 'abc'
    expect(launchScript({ ...plan, env: {} }, fixed)).toBe(launchScript(plan, fixed))
    const result = await exec(
      'sh -s',
      launchScript({ ...plan, env: { CLASSIFY_TEST_VALUE: value, 'bad name': 'dropped' }, envUnset: ['CLASSIFY_UNSET_ME'] }),
    )
    expect(result.ok && parseLaunch(result.stdout, 'This Mac', 'claude-code')).toMatchObject({ ok: true })

    const command = (await tmuxCalls()).find((call) => call[0] === 'new-session')?.at(-1) ?? ''
    expect(command).not.toContain(value)
    expect(command).not.toContain('dropped')
    const dir = join(home, 'runs', key)
    const envFile = join(dir, 'env.sh')
    const written = await readFile(envFile, 'utf8')
    expect(written).toContain('unset CLASSIFY_UNSET_ME')
    expect(written).toContain('CLASSIFY_TEST_VALUE=')
    expect(written).not.toContain('dropped')
    expect((await stat(envFile)).mode & 0o777).toBe(0o600)

    await fakeBin(
      'claude',
      'printf "%s" "$CLASSIFY_TEST_VALUE" > "$HOME/claude-env-value"; printf "%s" "${CLASSIFY_UNSET_ME-<unset>}" > "$HOME/claude-unset-value"; exit 0',
    )
    const ran = await exec(
      `CLASSIFY_UNSET_ME=present sh '${dir}/run.sh' '${dir}' '${join(home, 'code', 'app')}' '${join(bin, 'claude')}'`,
    )
    expect(ran.ok).toBe(true)
    expect(await readFile(join(home, 'claude-env-value'), 'utf8')).toBe(value)
    expect(await readFile(join(home, 'claude-unset-value'), 'utf8')).toBe('<unset>')
    expect(existsSync(envFile)).toBe(false)
  })

  it('runs the agent with a scratch TMPDIR inside the run folder even when env names another one', async () => {
    const plan = { place, key, engine: 'claude-code', folder: '~/code/app', prompt: 'Say hello', ownerSession: null, notify: true } as const
    const result = await exec('sh -s', launchScript({ ...plan, key: parseRunId('20261116-0900-scratch-it') as RunId, env: { TMPDIR: '/tmp/elsewhere' } }))
    expect(result.ok).toBe(true)
    const dir = join(home, 'runs', '20261116-0900-scratch-it')
    await fakeBin('claude', 'printf "%s" "${TMPDIR-}" > "$HOME/claude-tmpdir.txt"; printf "%s" "${CLASSIFY_RUN_DIR-}" > "$HOME/claude-run-dir.txt"; exit 0')
    const ran = await exec(`sh '${dir}/run.sh' '${dir}' '${join(home, 'code', 'app')}' '${join(bin, 'claude')}'`)
    expect(ran.ok).toBe(true)
    expect(await readFile(join(home, 'claude-tmpdir.txt'), 'utf8')).toBe(join(dir, 'tmp'))
    expect(await readFile(join(home, 'claude-run-dir.txt'), 'utf8')).toBe(dir)
    expect((await stat(join(dir, 'tmp'))).mode & 0o777).toBe(0o700)
  })

  it('runs a given absolute CLI path with its folder on PATH, and reports a missing one', async () => {
    const plan = { place, key, engine: 'codex', folder: '~/code/app', prompt: 'Say hello', ownerSession: null, notify: true } as const
    const elsewhere = join(home, 'tools dir & 100%')
    await mkdir(elsewhere)
    const cli = join(elsewhere, 'codex')
    await writeFile(cli, '#!/bin/sh\nexit 0\n')
    await chmod(cli, 0o755)
    const script = launchScript({ ...plan, bin: cli })
    expect(script).not.toContain('command -v codex')
    const result = await exec('sh -s', script)
    expect(result.ok && parseLaunch(result.stdout, 'This Mac', 'codex')).toMatchObject({ ok: true })
    const command = (await tmuxCalls()).find((call) => call[0] === 'new-session')?.at(-1) ?? ''
    const seen = await exec(`set -- ${command.slice(command.indexOf('exec env ') + 'exec env '.length)}; printf '%s|%s' "$1" "$6"`)
    expect(seen.ok && seen.stdout).toBe(`PATH=${elsewhere}:${bin}:/usr/bin:/bin:${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin|${cli}`)
    const missing = await exec('sh -s', launchScript({ ...plan, bin: join(home, 'no-such-codex') }))
    expect(missing.ok && parseLaunch(missing.stdout, 'This Mac', 'codex')).toEqual({ ok: false, reason: 'Codex is not installed on This Mac.' })
  })

  it('passes the given CLI arguments before the prompt, and none when none are given', async () => {
    const plan = { place, key, engine: 'codex', folder: '~/code/app', prompt: '-run it', ownerSession: null, notify: true } as const
    const fixed = () => 'abc'
    expect(launchScript({ ...plan, args: [] }, fixed)).toBe(launchScript(plan, fixed))
    const cli = join(bin, 'codex')
    await writeFile(cli, '#!/bin/sh\nfor a in "$@"; do printf \'%s\\n\' "$a"; done > "$HOME/codex-args.txt"\nexit 0\n')
    await chmod(cli, 0o755)
    const result = await exec('sh -s', launchScript({ ...plan, args: ['--dangerously-bypass-approvals-and-sandbox', "it's"] }))
    expect(result.ok && parseLaunch(result.stdout, 'This Mac', 'codex')).toMatchObject({ ok: true })
    const command = (await tmuxCalls()).find((call) => call[0] === 'new-session')?.at(-1) ?? ''
    const ran = await exec(`set -- ${command.slice(command.indexOf('exec env ') + 'exec env '.length)}; shift; "$@"`)
    expect(ran.ok).toBe(true)
    expect((await readFile(join(home, 'codex-args.txt'), 'utf8')).split('\n').slice(0, 3)).toEqual([
      '--dangerously-bypass-approvals-and-sandbox',
      "it's",
      '--',
    ])
  })

  it('records the owning bot session and notify flag in meta.txt', async () => {
    const stdout = await exec(
      'sh -s',
      launchScript({
        place,
        key,
        engine: 'claude-code',
        folder: '~/code/app',
        prompt: 'Notify me',
        ownerSession: 'agent:chief:main',
        notify: false,
      }),
    )
    expect(parseLaunch(stdout.stdout, 'This Mac', 'claude-code')).toMatchObject({ ok: true })
    expect(await readFile(join(home, 'runs', key, 'meta.txt'), 'utf8')).toBe(
      'engine=claude-code\nowner_session=agent:chief:main\nnotify=0\n',
    )
  })

  it('writes the spec 0005 run directory and starts the agent in its own tmux window', async () => {
    const prompt = `Fix it. Keep 'quotes', "doubles", $HOME, \`ticks\` and \\ as typed.\nCLASSIFY_PROMPT_x`
    const stdout = await launchWith(prompt)
    expect(parseLaunch(stdout, 'This Mac', 'claude-code')).toEqual({
      ok: true,
      id: key,
    })
    expect(parseLaunchWindow(stdout)).toBe(key)

    const dir = join(home, 'runs', key)
    expect((await readdir(dir)).sort()).toEqual(
      ['meta.txt', 'prompt.txt', 'run.sh', 'started_at', 'tmp', 'tmux_target'].sort(),
    )
    expect((await stat(join(dir, 'tmp'))).mode & 0o777).toBe(0o700)
    expect(await readFile(join(dir, 'started_at'), 'utf8')).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/,
    )
    expect(await readFile(join(dir, 'meta.txt'), 'utf8')).toBe('engine=claude-code\nnotify=1\n')
    expect(await readFile(join(dir, 'tmux_target'), 'utf8')).toBe(`maru-runs:${key}\n`)
    const written = await readFile(join(dir, 'prompt.txt'), 'utf8')
    expect(written.startsWith(`${prompt}\n`)).toBe(true)
    expect(written).toContain(`write a summary of at most 15 lines`)
    expect(written).toContain(`Classify run folder: ${dir}\n`)
    expect(written).toContain(`to ${dir}/result.md, then create ${dir}/.done`)
    expect(written).toContain('Write result.md and .done only in this run folder')
    expect(written).not.toContain(`${join(home, 'code', 'app')}/result.md`)

    const calls = await tmuxCalls()
    const created = calls.find((call) => call[0] === 'new-session') ?? []
    expect(created.slice(0, 8)).toEqual([
      'new-session',
      '-d',
      '-s',
      'maru-runs',
      '-n',
      key,
      '-c',
      join(home, 'code', 'app'),
    ])
    expect(created[8]).toMatch(new RegExp(`^tmux wait-for classify-start-${key}; exec env PATH=`))
    expect(calls.find((call) => call[0] === 'set-option')).toEqual([
      'set-option',
      '-w',
      '-t',
      `=maru-runs:=${key}`,
      'alternate-screen',
      'off',
    ])
    const optionAt = calls.findIndex((call) => call[0] === 'set-option')
    const pipeAt = calls.findIndex((call) => call[0] === 'pipe-pane')
    expect(optionAt).toBeLessThan(pipeAt)
    expect(calls.find((call) => call[0] === 'pipe-pane')).toEqual([
      'pipe-pane',
      '-t',
      `=maru-runs:=${key}`,
      `cat >> '${dir}/tty.log'`,
    ])
    expect(calls.at(-1)).toEqual(['wait-for', '-S', `classify-start-${key}`])
  })

  it('runs the agent with the prompt in the folder, then records its exit', async () => {
    await launchWith('Say hi')
    const dir = join(home, 'runs', key)
    const claude = join(bin, 'claude')
    const ran = await exec(`sh '${dir}/run.sh' '${dir}' '${join(home, 'code', 'app')}' '${claude}'`)

    expect(ran.ok).toBe(true)
    expect(await readFile(join(home, 'claude-prompt.txt'), 'utf8')).toMatch(/^Say hi\n/)
    expect((await readFile(join(home, 'claude-cwd.txt'), 'utf8')).trim()).toBe(
      join(home, 'code', 'app'),
    )
    expect(await readFile(join(home, 'claude-tmpdir.txt'), 'utf8')).toBe(join(dir, 'tmp'))
    expect((await readFile(join(dir, 'exit_code'), 'utf8'))).toBe('3\n')
    expect(await readFile(join(dir, 'ended_at'), 'utf8')).toMatch(/^\d{4}-\d\d-\d\dT/)
  })

  it('passes a prompt that starts with - after -- so the CLI never sees it as an option', async () => {
    await launchWith('-fix the flaky login')
    const dir = join(home, 'runs', key)
    const claude = join(bin, 'claude')
    const ran = await exec(`sh '${dir}/run.sh' '${dir}' '${join(home, 'code', 'app')}' '${claude}'`)

    expect(ran.ok).toBe(true)
    expect(await readFile(join(home, 'claude-prompt.txt'), 'utf8')).toMatch(
      /^-fix the flaky login\n/,
    )
  })

  it('starts a Worker on its own tmux server, clears TMUX, and records the Worker session target', async () => {
    const workerPlace = { session: 'maru-w-wrk-1', root: '~/runs' }
    const script = launchScript({
      place: workerPlace,
      key,
      engine: 'claude-code',
      folder: '~/code/app',
      prompt: 'Worker prompt',
      ownerSession: null,
      notify: true,
      env: { TMUX: '/tmp/other,1,1', TMUX_PANE: '%9', CLASSIFY_VISIBLE: 'kept' },
    })
    expect(script).toContain('unset TMUX TMUX_PANE')
    const result = await exec('sh -s', script)
    expect(result.ok && parseLaunch(result.stdout, 'This Mac', 'claude-code')).toEqual({ ok: true, id: key })
    const dir = join(home, 'runs', key)
    expect(await readFile(join(dir, 'tmux_target'), 'utf8')).toBe(`maru-w-wrk-1:${key}\n`)
    const envFile = await readFile(join(dir, 'env.sh'), 'utf8')
    expect(envFile).not.toContain('TMUX')
    expect(envFile).toContain('CLASSIFY_VISIBLE=')
    const calls = await tmuxCalls()
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) expect(call.slice(0, 3)).toEqual(['-L', 'maru-w-wrk-1', expect.any(String)])
    expect(calls.some((call) => call[2] === 'pipe-pane')).toBe(true)
  })

  it('clears TMUX before it calls tmux for a Worker launch', async () => {
    await fakeBin(
      'tmux',
      `printf '%s\\n' "\${TMUX-<unset>}" >> "$HOME/tmux-tmux.log"
for a in "$@"; do printf '%s\\n' "$a"; done >> "$HOME/tmux.log"
printf -- '--\\n' >> "$HOME/tmux.log"
exit 0`,
    )
    const result = await exec(
      'sh -s',
      launchScript({
        place: { session: 'maru-w-wrk-1', root: '~/runs' },
        key,
        engine: 'claude-code',
        folder: '~/code/app',
        prompt: 'Worker prompt',
        ownerSession: null,
        notify: true,
        env: { TMUX: '/tmp/other,1,1', TMUX_PANE: '%9' },
      }),
    )
    expect(result.ok && parseLaunch(result.stdout, 'This Mac', 'claude-code')).toEqual({ ok: true, id: key })
    const seen = (await readFile(join(home, 'tmux-tmux.log'), 'utf8')).trim().split('\n')
    expect(seen.length).toBeGreaterThan(0)
    expect(new Set(seen)).toEqual(new Set(['<unset>']))
  })

  it('unblocks and kills the wait-for window when pipe-pane fails mid-launch', async () => {
    await fakeBin(
      'tmux',
      `for a in "$@"; do printf '%s\\n' "$a"; done >> "$HOME/tmux.log"; printf -- '--\\n' >> "$HOME/tmux.log"
[ "$1" = has-session ] && exit 1
[ "$1" = pipe-pane ] && exit 1
exit 0`,
    )
    const result = await exec(
      'sh -s',
      launchScript({
        place,
        key,
        engine: 'claude-code',
        folder: '~/code/app',
        prompt: 'x',
        ownerSession: null,
        notify: true,
      }),
    )
    expect(result.ok).toBe(false)
    expect(parseLaunchWindow(result.stdout)).toBe(key)
    const calls = await tmuxCalls()
    expect(calls.some((call) => call[0] === 'wait-for' && call[1] === '-S')).toBe(true)
    expect(calls.some((call) => call[0] === 'kill-window')).toBe(true)
  })

  it('picks the next free name when the run folder exists', async () => {
    await launchWith('one')
    expect(parseLaunch(await launchWith('two'), 'This Mac', 'claude-code')).toEqual({
      ok: true,
      id: `${key}-2`,
    })
  })

  it('stops before writing anything when the CLI or the folder is missing', async () => {
    expect(parseLaunch(await launchWith('x', 'cursor'), 'This Mac', 'cursor')).toEqual({
      ok: false,
      reason: 'Cursor CLI is not installed on This Mac.',
    })
    const missing = await exec(
      'sh -s',
      launchScript({
        place,
        key,
        engine: 'claude-code',
        folder: '~/nope',
        prompt: 'x',
        ownerSession: null,
        notify: true,
      }),
    )
    expect(missing.ok && parseLaunch(missing.stdout, 'test-box', 'claude-code')).toEqual({
      ok: false,
      reason: 'That folder does not exist on test-box.',
    })
    await expect(readdir(join(home, 'runs'))).rejects.toThrow()
  })
})

describe('launch cleanup after exec failure', () => {
  it('abandons the half-started window when the launcher times out', async () => {
    const tmuxCallsLog: string[][] = []
    const stuck = parseRunId('20261116-0900-stuck-run') as RunId
    const source = {
      location: { id: LOCAL_LOCATION, kind: 'local' as const, label: 'This Mac' },
      tmux: (args: readonly string[]) => {
        tmuxCallsLog.push([...args])
        return Promise.resolve({ ok: true as const, stdout: '' })
      },
      exec: () =>
        Promise.resolve({
          ok: false as const,
          problem: 'A command on this computer timed out.',
          stdout: `W ${stuck}\n`,
        }),
      list: () => Promise.resolve({ records: [], problem: null }),
      find: () => Promise.resolve(null),
      readLog: () => Promise.resolve(''),
      markStopped: () => Promise.resolve(),
      markReported: () => Promise.resolve(true),
      ptyCommand: () => ['tmux', []] as [string, string[]],
      plainShell: () => ({ file: '/bin/sh', args: ['-l'] }),
      closeWindowAfterStop: true,
    } satisfies RunsSource

    const outcome = await launch(
      source,
      place,
      { engine: 'claude-code', folder: '~/code/app', prompt: 'stuck run' },
      new Date(2026, 10, 16, 9, 0),
    )

    expect(outcome).toEqual({
      ok: false,
      reason: 'A command on this computer timed out.',
    })
    expect(tmuxCallsLog).toEqual([
      ['wait-for', '-S', `classify-start-${stuck}`],
      ['kill-window', '-t', `=maru-runs:=${stuck}`],
    ])
  })

  it('signals the channel and kills the window through abandonLaunch', async () => {
    const tmuxCallsLog: string[][] = []
    const source = {
      location: { id: LOCAL_LOCATION, kind: 'local' as const, label: 'This Mac' },
      tmux: (args: readonly string[]) => {
        tmuxCallsLog.push([...args])
        return Promise.resolve({ ok: true as const, stdout: '' })
      },
      exec: () => Promise.resolve({ ok: true as const, stdout: '' }),
      list: () => Promise.resolve({ records: [], problem: null }),
      find: () => Promise.resolve(null),
      readLog: () => Promise.resolve(''),
      markStopped: () => Promise.resolve(),
      markReported: () => Promise.resolve(true),
      ptyCommand: () => ['tmux', []] as [string, string[]],
      plainShell: () => ({ file: '/bin/sh', args: ['-l'] }),
      closeWindowAfterStop: true,
    } satisfies RunsSource

    await abandonLaunch(source, 'maru-runs', key)
    expect(tmuxCallsLog).toEqual([
      ['wait-for', '-S', `classify-start-${key}`],
      ['kill-window', '-t', `=maru-runs:=${key}`],
    ])
  })

  it('abandons a Worker window through the Worker socket', async () => {
    const tmuxCallsLog: string[][] = []
    const source = {
      location: { id: LOCAL_LOCATION, kind: 'local' as const, label: 'This Mac' },
      tmux: (args: readonly string[]) => {
        tmuxCallsLog.push([...args])
        return Promise.resolve({ ok: true as const, stdout: '' })
      },
      exec: () => Promise.resolve({ ok: true as const, stdout: '' }),
      list: () => Promise.resolve({ records: [], problem: null }),
      find: () => Promise.resolve(null),
      readLog: () => Promise.resolve(''),
      markStopped: () => Promise.resolve(),
      markReported: () => Promise.resolve(true),
      ptyCommand: () => ['tmux', []] as [string, string[]],
      plainShell: () => ({ file: '/bin/sh', args: ['-l'] }),
      closeWindowAfterStop: true,
    } satisfies RunsSource

    await abandonLaunch(source, 'maru-w-wrk-1', key)
    expect(tmuxCallsLog).toEqual([
      ['-L', 'maru-w-wrk-1', 'wait-for', '-S', `classify-start-${key}`],
      ['-L', 'maru-w-wrk-1', 'kill-window', '-t', `=maru-w-wrk-1:=${key}`],
    ])
  })
})

describe('terminal script', () => {
  it('opens a window of the maru-term session in the folder', async () => {
    const id = parseRunId('term-abc-123') as RunId
    const result = await exec('sh -s', openTerminalScript(id, '~/code/app', undefined, undefined, true))

    expect(result.ok && parseOpenTerminal(result.stdout)).toEqual({
      ok: true,
      cwd: join(home, 'code', 'app'),
    })
    expect((await tmuxCalls()).find((call) => call[2] === 'new-session')).toEqual([
      '-L',
      'maru-term',
      'new-session',
      '-d',
      '-s',
      'maru-term',
      '-n',
      id,
      '-c',
      join(home, 'code', 'app'),
      'sleep 86400',
    ])
  })

  it('uses the dedicated socket for local terminals and the default server for remote ones', () => {
    const id = parseRunId('term-abc-123') as RunId
    const local = openTerminalScript(id, '~/code/app', undefined, undefined, true)
    expect(local).toContain('tmux -L maru-term has-session')
    expect(local).toContain('tmux -L maru-term new-session')
    expect(local).toContain('tmux -L maru-term set-option')
    expect(local).toContain('tmux -L maru-term respawn-window')
    expect(local).not.toContain('tmux -L maru-term -V')
    const remote = openTerminalScript(id, '~/code/app', undefined, undefined, false)
    expect(remote).toContain('if tmux has-session')
    expect(remote).not.toContain('-L maru-term')
  })

  it('turns rename off and stores the id on the new window', () => {
    const id = parseRunId('term-abc-123') as RunId
    const script = openTerminalScript(id, '~/code/app', undefined, undefined, true)
    expect(script).toContain('automatic-rename off')
    expect(script).toContain('allow-rename off')
    expect(script).toContain(`@maru-id ${id}`)
  })

  it('types the given command into the new shell and runs it', async () => {
    await fakeBin(
      'tmux',
      `printf '%s|' "$@" >> "$HOME/send-keys.log"; printf '\\n' >> "$HOME/send-keys.log"
case " $* " in *" has-session "*) exit 1 ;; esac
exit 0`,
    )
    const id = parseRunId('term-abc-123') as RunId
    const result = await exec(
      'sh -s',
      openTerminalScript(id, '~/code/app', undefined, ['echo', 'hi there'], true),
    )
    expect(result.ok && parseOpenTerminal(result.stdout)).toEqual({
      ok: true,
      cwd: join(home, 'code', 'app'),
    })
    const log = (await readFile(join(home, 'send-keys.log'), 'utf8')).split('\n')
    expect(log).toContain(`-L|maru-term|send-keys|-t|=maru-term:=${id}|-l|--|echo 'hi there'|`)
    expect(log).toContain(`-L|maru-term|send-keys|-t|=maru-term:=${id}|Enter|`)
  })

  it('still opens when tmux rejects the rename lock', async () => {
    await fakeBin(
      'tmux',
      `for a in "$@"; do printf '%s\\n' "$a"; done >> "$HOME/tmux.log"; printf -- '--\\n' >> "$HOME/tmux.log"
case " $* " in *" has-session "*) exit 1 ;; *" set-option "*) exit 1 ;; esac
exit 0`,
    )
    const id = parseRunId('term-abc-123') as RunId
    const result = await exec('sh -s', openTerminalScript(id, '~/code/app', undefined, undefined, true))
    expect(result.ok && parseOpenTerminal(result.stdout)).toEqual({
      ok: true,
      cwd: join(home, 'code', 'app'),
    })
    const locks = (await tmuxCalls()).filter(
      (call) => (call[0] === '-L' ? call[2] : call[0]) === 'set-option',
    )
    expect(locks.map((call) => call.slice(-2))).toEqual([
      ['remain-on-exit', 'on'],
      ['automatic-rename', 'off'],
      ['allow-rename', 'off'],
      ['alternate-screen', 'off'],
      ['@maru-id', id],
    ])
  })

  it('checks the folder before tmux, so a plain shell never starts in a missing folder', async () => {
    await rm(join(bin, 'tmux'))
    const bare = createLocalExec({ PATH: bin, HOME: home })
    const result = await bare(
      '/bin/sh -s',
      openTerminalScript('term-x' as RunId, '~/nope', undefined, undefined, true),
    )
    expect(result.ok && parseOpenTerminal(result.stdout)).toEqual({ ok: false, missing: 'folder' })
  })

  
  
  const hostTmux = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux'].some((p) => existsSync(p))
  it.skipIf(hostTmux)(
    'says when tmux is missing, so Maru can fall back to a plain shell',
    async () => {
      await rm(join(bin, 'tmux'))
      const bare = createLocalExec({ PATH: bin, HOME: home })
      const result = await bare(
        '/bin/sh -s',
        openTerminalScript('term-x' as RunId, '~', undefined, undefined, true),
      )
      expect(result.ok && parseOpenTerminal(result.stdout)).toEqual({ ok: false, missing: 'tmux' })
    },
  )
})

describe('listTerminals', () => {
  it('keeps a renamed window by @maru-id and a term- name that has none', async () => {
    const renamed = 'term-mwmz97bn-74eecd'
    const legacy = 'term-old-1'
    const calls: string[][] = []
    const source = {
      location: { id: LOCAL_LOCATION, kind: 'local' as const, label: 'This computer' },
      tmux: (args: readonly string[]) => {
        calls.push([...args])
        const format = args[args.indexOf('-F') + 1] ?? ''
        if (!format.includes('@maru-id')) {
          return Promise.resolve({ ok: true as const, stdout: 'zsh\t/home/work\n' })
        }
        return Promise.resolve({
          ok: true as const,
          stdout: [
            `${renamed}\tzsh\t/home/work`,
            `\t${legacy}\t/home/legacy`,
            '\tnotes\t/tmp',
            '',
          ].join('\n'),
        })
      },
      exec: () => Promise.resolve({ ok: true as const, stdout: '' }),
      list: () => Promise.resolve({ records: [], problem: null }),
      find: () => Promise.resolve(null),
      readLog: () => Promise.resolve(''),
      markStopped: () => Promise.resolve(),
      markReported: () => Promise.resolve(true),
      ptyCommand: () => ['tmux', []] as [string, string[]],
      plainShell: () => ({ file: '/bin/sh', args: ['-l'] }),
      closeWindowAfterStop: true,
    } satisfies RunsSource

    const listed = await listTerminals(source)
    expect(listed?.map((terminal) => terminal.key)).toEqual([
      `term/${LOCAL_LOCATION}/${renamed}`,
      `term/${LOCAL_LOCATION}/${legacy}`,
    ])
    expect(listed?.find((terminal) => terminal.key.endsWith(renamed))).toMatchObject({
      cwd: '/home/work',
      name: 'work',
    })
    expect(calls[0]?.slice(0, 3)).toEqual(['-L', 'maru-term', 'list-windows'])
  })

  it('reports a dead window with its exit code and last output', async () => {
    const calls: string[][] = []
    const source = {
      location: { id: LOCAL_LOCATION, kind: 'local' as const, label: 'This computer' },
      tmux: (args: readonly string[]) => {
        calls.push([...args])
        if ((args[0] === '-L' ? args[2] : args[0]) === 'capture-pane') {
          return Promise.resolve({ ok: true as const, stdout: 'bye now\n\n' })
        }
        return Promise.resolve({ ok: true as const, stdout: `term-dead-1\twork\t/tmp\t1\t3\n` })
      },
      exec: () => Promise.resolve({ ok: true as const, stdout: '' }),
      list: () => Promise.resolve({ records: [], problem: null }),
      find: () => Promise.resolve(null),
      readLog: () => Promise.resolve(''),
      markStopped: () => Promise.resolve(),
      markReported: () => Promise.resolve(true),
      ptyCommand: () => ['tmux', []] as [string, string[]],
      plainShell: () => ({ file: '/bin/sh', args: ['-l'] }),
      closeWindowAfterStop: true,
    } satisfies RunsSource

    const listed = await listTerminals(source)
    expect(listed).toMatchObject([
      {
        key: `term/${LOCAL_LOCATION}/term-dead-1`,
        ended: { code: 3, output: 'bye now' },
      },
    ])
    expect(calls.find((call) => (call[0] === '-L' ? call[2] : call[0]) === 'capture-pane')).toEqual([
      '-L',
      'maru-term',
      'capture-pane',
      '-p',
      '-S',
      '-',
      '-E',
      '-',
      '-t',
      '=maru-term:=term-dead-1',
    ])
  })

  it('keeps remote terminals on the default tmux server', async () => {
    const calls: string[][] = []
    const source = {
      location: { id: sshLocation('test-box'), kind: 'ssh' as const, label: 'test-box' },
      tmux: (args: readonly string[]) => {
        calls.push([...args])
        return Promise.resolve({ ok: true as const, stdout: 'term-remote-1\twork\t/home/work\t\t\n' })
      },
      exec: () => Promise.resolve({ ok: true as const, stdout: '' }),
      list: () => Promise.resolve({ records: [], problem: null }),
      find: () => Promise.resolve(null),
      readLog: () => Promise.resolve(''),
      markStopped: () => Promise.resolve(),
      markReported: () => Promise.resolve(true),
      ptyCommand: () => ['ssh', []] as [string, string[]],
      plainShell: () => ({ file: 'ssh', args: [] }),
      closeWindowAfterStop: false,
    } satisfies RunsSource

    const listed = await listTerminals(source)
    expect(listed).toMatchObject([{ key: 'term/ssh:test-box/term-remote-1' }])
    expect(calls[0]).toEqual([
      'list-windows',
      '-t',
      '=maru-term',
      '-F',
      '#{@maru-id}\t#{window_name}\t#{pane_current_path}\t#{pane_dead}\t#{pane_dead_status}',
    ])
  })
})

describe('run keys', () => {
  it('builds a dated key from the first words of the prompt', () => {
    expect(runKey('Fix the flaky login test, please!', new Date(2026, 10, 16, 9, 5))).toBe(
      '20261116-0905-fix-the-flaky-login-test',
    )
    expect(slugOf('한글만')).toBe('run')
  })
})
