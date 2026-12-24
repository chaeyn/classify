import { execFile, execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { shellJoin } from './shell.js'
import {
  describeSshFailure,
  describeSshFailureWithFix,
  sshOptions,
  sshPtyCommand,
  sshTmux,
} from './ssh.js'

const echoed = (command: string) =>
  new Promise<string>((resolve, reject) => {
    execFile('sh', ['-c', command], (error, stdout) => {
      if (error) reject(error instanceof Error ? error : new Error(error.message))
      else resolve(stdout)
    })
  })

describe('shellJoin', () => {
  it('passes every argument through a shell unchanged', async () => {
    const args = ['a b', "it's", '$(id)', '`id`', '=maru-view-1', '', 'tab\there']
    const out = await echoed(`printf '%s\\n' ${shellJoin(args)}`)
    expect(out).toBe(`${args.join('\n')}\n`)
  })
})

describe('sshOptions', () => {
  it('never prompts and shares one master connection per host', () => {
    const options = sshOptions({ host: 'test-box', socketDir: '/tmp/classify/ssh' }).join(' ')
    expect(options).toContain('-o BatchMode=yes')
    expect(options).toContain('-o ControlMaster=auto')
    expect(options).toMatch(/-S \/tmp\/classify\/ssh\/[0-9a-f]{12} /)
    expect(options).toContain('-o ControlPersist=')
    expect(options).toContain('-o StrictHostKeyChecking=yes')
    expect(options).toContain('-o UpdateHostKeys=no')
    expect(options).not.toContain('accept-new')
  })

  it.each(['/tmp/Application Support/Classify/ssh', '/tmp/Maru #"\\%h/ssh'])(
    'passes the literal socket path under %s to OpenSSH',
    (socketDir) => {
      const host = 'test-box'
      const options = sshOptions({ host, socketDir })
      const config = execFileSync('ssh', ['-G', '-F', '/dev/null', ...options, host], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const controlPath = config.split('\n').find((line) => line.startsWith('controlpath '))
      expect(controlPath).toBe(`controlpath ${socketDir}/59869962a8a6`)
    },
  )

  it('leaves host key checking to the ssh config when asked', () => {
    const options = sshOptions({
      host: 'test-box',
      socketDir: '/tmp/classify/ssh',
      hostKeys: 'ssh-config',
    }).join(' ')
    expect(options).toContain('-o BatchMode=yes')
    expect(options).not.toContain('StrictHostKeyChecking')
    expect(options).not.toContain('UpdateHostKeys')
  })

  it.each([`/${'x'.repeat(90)}`, `/${'한'.repeat(25)}`, '/tmp/${CLASSIFY_TEST}/ssh'])(
    'skips multiplexing when the socket path cannot be used: %s',
    (socketDir) => {
      const options = sshOptions({ host: 'test-box', socketDir }).join(' ')
      expect(options).toContain('-o ControlMaster=no')
      expect(options).toContain('-S none')
      expect(options).toContain('-o BatchMode=yes')
    },
  )
})

describe('sshPtyCommand', () => {
  it('forces a tty and quotes the remote command', () => {
    const [file, args] = sshPtyCommand({ host: 'test-box', socketDir: '/tmp/s' }, [
      'tmux',
      'attach-session',
      '-t',
      '=maru-view-1',
    ])
    expect(file).toBe('ssh')
    expect(args.slice(-3)).toEqual(['-tt', 'test-box', 'tmux attach-session -t =maru-view-1'])
  })
})

describe('describeSshFailure', () => {
  it.each([
    ['ssh: Could not resolve hostname test-box: Name or service not known', /Could not find/],
    ['Host key verification failed.', /not a known host/],
    ['me@test-box: Permission denied (publickey).', /refused the ssh key/],
    ['ssh: connect to host test-box port 22: Connection timed out', /Could not reach/],
    ['something new', /ssh to test-box failed: something new\./],
    [
      'Warning: x\nssh: kex_exchange_identification: read: Connection reset',
      /failed: kex_exchange/,
    ],
  ])('explains %s', (stderr, expected) => {
    expect(describeSshFailure('test-box', 255, stderr)).toMatch(expected)
  })

  it('falls back to the exit code when ssh printed nothing', () => {
    expect(describeSshFailure('test-box', 255, '')).toBe('ssh to test-box failed (exit 255).')
  })

  it('adds a next step for ssh failures but not for a failing remote command', () => {
    expect(describeSshFailureWithFix('test-box', 255, 'mystery')).toMatch(
      /failed: mystery\. Try ssh test-box in a terminal/,
    )
    expect(describeSshFailureWithFix('test-box', 255, 'Permission denied (publickey).')).toMatch(
      /ssh-add/,
    )
    expect(describeSshFailureWithFix('test-box', 2, '')).toBe(
      'The command on test-box failed (exit 2).',
    )
  })

  it('tells a remote command failure and a timeout apart from ssh errors', () => {
    expect(describeSshFailure('test-box', 2, '')).toMatch(/exit 2/)
    expect(describeSshFailure('test-box', null, '')).toMatch(/Timed out/)
  })
})

describe('sshTmux', () => {
  it('tells an answer from remote tmux apart from no answer at all', async () => {
    const answered = sshTmux(() =>
      Promise.resolve({
        ok: false,
        problem: 'The command on test-box failed (exit 1).',
        stdout: '',
        exitCode: 1,
      }),
    )
    expect(await answered(['list-windows'])).toEqual({
      ok: false,
      error: 'The command on test-box failed (exit 1).',
    })
    const stalled = sshTmux(() =>
      Promise.resolve({
        ok: false,
        problem: 'Timed out talking to test-box.',
        stdout: '',
      }),
    )
    expect(await stalled(['list-windows'])).toEqual({
      ok: false,
      error: 'Timed out talking to test-box.',
      unanswered: true,
    })
  })
})
