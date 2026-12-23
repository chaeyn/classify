import { app, clipboard, ipcMain, nativeImage, type BrowserWindow } from 'electron'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { MainLog } from '../log'
import {
  createLocalExec,
  createLocalSource,
  createRunsAudit,
  createSshExec,
  createSshSource,
  createTmux,
  createWorkspacesStore,
  resolveLoginPath,
  withFallbackPath,
  type SpawnPty,
  type SshConnection,
  type WorkspacesStore,
} from '@chaeyn/classify-runner'
import { registerCandidatesIpc, spawnSsh } from './candidates-ipc'
import { guardPty } from './guardedPty'
import { registerRunsIpc, type RunsIpc } from './ipc'
import { TERMINAL_UPLOAD_TIMEOUT_MS } from './terminalDrop'
import { nativeErrorReporter } from '../nativeCallback'

interface RunsHost {
  readonly settings?: WorkspacesStore
  readonly log?: Pick<MainLog, 'warn' | 'info' | 'error'>
}

export function registerRuns(window: BrowserWindow, host: RunsHost): RunsIpc {
  const report = host.log ? nativeErrorReporter(host.log) : () => undefined
  const spawnPty: SpawnPty = (file, args, options) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pty = require('node-pty') as typeof import('node-pty')
    return guardPty(pty.spawn(file, args, options), report)
  }
  const userData = app.getPath('userData')
  const socketDir = join(userData, 'ssh')
  mkdirSync(socketDir, { recursive: true, mode: 0o700 })
  const ssh: SshConnection = { socketDir, hostKeys: 'ssh-config' }
  const env: NodeJS.ProcessEnv = { ...process.env }
  env['PATH'] = withFallbackPath(process.env['PATH'] ?? '', process.env['HOME'] ?? '')
  const ready = resolveLoginPath(process.env).then((path) => (env['PATH'] = path))
  const tmux = createTmux(env)
  const exec = createLocalExec(env)
  const settings =
    host.settings ??
    createWorkspacesStore(
      {
        settings: join(userData, 'workspaces.json'),
        legacy: join(userData, 'runs-settings.json'),
        recent: join(userData, 'workspaces-recent.json'),
      },
      process.env,
    )
  const disposeCandidates = registerCandidatesIpc({
    ipcMain,
    ssh,
    runSsh: spawnSsh(env),
    ready,
  })
  const runs = registerRunsIpc({
    window,
    deps: {
      ipcMain,
      clipboard,
      settings,
      createSources: (settings) => [
        createLocalSource(settings.local, { tmux, exec, shell: process.env['SHELL'] }),
        ...settings.remotes.map((remote) => createSshSource(remote, ssh)),
      ],
      spawnPty,
      audit: createRunsAudit(join(userData, 'audit', 'runs.jsonl')),
      env,
      ready,
      pid: process.pid,
      log: host.log,
      home: homedir(),
      toPng: (bytes) => {
        try {
          const image = nativeImage.createFromBuffer(Buffer.from(bytes))
          if (image.isEmpty()) return null
          const png = image.toPNG()
          return png.byteLength === 0 ? null : new Uint8Array(png)
        } catch {
          return null
        }
      },
      uploadExec: (host) => createSshExec({ ...ssh, host }, TERMINAL_UPLOAD_TIMEOUT_MS, env),
    },
  })
  return {
    openTerminal: runs.openTerminal,
    dispose: () => {
      disposeCandidates()
      runs.dispose()
    },
  }
}
