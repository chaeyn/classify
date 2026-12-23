import type { BrowserWindow, Clipboard, IpcMain, IpcMainInvokeEvent } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  HOMEBREW_INSTALL_COMMAND,
  installCommandFor,
  missingRequired,
  parseSetupProbe,
  REQUIRED_TOOLS,
  setupProbeScript,
  setupRowsFor,
  type HostOs,
  type PackageManager,
} from '../../shared/required-tools'
import {
  LOCAL_LOCATION,
  parseLocationId,
  sshLocation,
  type WorkspacesSettings,
} from '../../shared/runs'
import type {
  ClassifyServerPairInput,
  ClassifyServerPairResult,
  ClassifyServerReach,
} from '../../shared/connection'
import {
  closedGetStarted,
  firstGetStarted,
  GET_STARTED_FLOW_VERSION,
  GET_STARTED_OPEN,
  isGetStartedOutcome,
} from '../../shared/get-started'
import {
  isPlaceStage,
  parseServerPlace,
  placeError,
  SETUP_CHANNELS,
  toSetupToolRowView,
  type PlaceOutcome,
  type ServerInstallOutcome,
  type ServerPlace,
  type SetupInstallInput,
  type SetupInstallResult,
  type SetupLocationView,
  type SetupSnapshot,
} from '../../shared/setup'
import {
  createLocalExec,
  createLocalSource,
  createSshExec,
  createSshSource,
  createTmux,
  resolveLoginPath,
  type RunsSource,
  type ShellExec,
  type SshConnection,
  type WorkspacesStore,
} from '@chaeyn/classify-runner'
import type { SetupPrefs, SetupPrefsStore } from './prefs'
import {
  installClassifyServer,
  localInstallRun,
  parseServerProbe,
  SERVER_PROBE_SCRIPT,
  sshInstallRun,
  type ServerInstallTarget,
} from './server-install'
import { runPlace, sshConfigHosts, type PlaceHost } from './place'

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000
const COPY_MAX_CHARS = 16 * 1024

interface SetupIpcDeps {
  readonly ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  readonly clipboard: Pick<Clipboard, 'writeText'>
  readonly workspaces: WorkspacesStore
  readonly prefs: SetupPrefsStore
  readonly userData: string
  readonly env?: NodeJS.ProcessEnv
  readonly installScript: string | null
  readonly deviceName: string
  readonly pairedServer: () => string | null
  readonly pair: (input: ClassifyServerPairInput) => Promise<ClassifyServerPairResult>
  readonly pairAt: (reach: ClassifyServerReach, code: string) => Promise<ClassifyServerPairResult>
}

function createSources(
  settings: WorkspacesSettings,
  env: NodeJS.ProcessEnv,
  ssh: SshConnection,
): RunsSource[] {
  const tmux = createTmux(env)
  const exec = createLocalExec(env)
  return [
    createLocalSource(settings.local, { tmux, exec, shell: env['SHELL'] }),
    ...settings.remotes.map((remote) => createSshSource(remote, ssh)),
  ]
}

function allowedCommand(command: string, os: HostOs, pkg: PackageManager): boolean {
  const trimmed = command.trim()
  if (!trimmed || trimmed === HOMEBREW_INSTALL_COMMAND) return false
  for (const tool of REQUIRED_TOOLS) {
    const recipe = installCommandFor(tool, os, pkg)
    if (recipe && recipe === trimmed) return true
    if (tool.install.other && tool.install.other === trimmed) return true
  }
  return false
}

async function probeSource(source: RunsSource): Promise<SetupLocationView> {
  const result = await source.exec('sh -s', setupProbeScript())
  const probe = result.ok
    ? parseSetupProbe(result.stdout)
    : parseSetupProbe(result.stdout, result.problem)
  const server = probe.problem
    ? { installed: false, version: null }
    : await source
        .exec(SERVER_PROBE_SCRIPT)
        .then((found) => parseServerProbe(found.ok ? found.stdout : ''))
  return {
    location: source.location.id,
    label: source.location.label,
    probe,
    rows: setupRowsFor(probe).map(toSetupToolRowView),
    server,
  }
}

function installExec(
  settings: WorkspacesSettings,
  locationId: string,
  env: NodeJS.ProcessEnv,
  ssh: SshConnection,
): ShellExec | null {
  if (locationId === LOCAL_LOCATION) return createLocalExec(env, INSTALL_TIMEOUT_MS)
  const remote = settings.remotes.find((entry) => sshLocation(entry.host) === locationId)
  if (!remote) return null
  return createSshExec({ ...ssh, host: remote.host }, INSTALL_TIMEOUT_MS)
}

export function registerSetupIpc({
  window,
  deps,
}: {
  window: Pick<BrowserWindow, 'webContents'>
  deps: SetupIpcDeps
}): () => void {
  const { ipcMain } = deps
  const contents = window.webContents
  const trusted = (event: IpcMainInvokeEvent) =>
    event.sender === contents && event.senderFrame === contents.mainFrame

  const env: NodeJS.ProcessEnv = { ...(deps.env ?? process.env) }
  const ssh: SshConnection = { socketDir: join(deps.userData, 'ssh'), hostKeys: 'ssh-config' }
  const ready = resolveLoginPath(env).then((path) => {
    env['PATH'] = path
  })

  const handled: string[] = []
  function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!trusted(event)) throw new Error('Untrusted sender')
      await ready
      return fn(...args)
    })
    handled.push(channel)
  }

  handle(SETUP_CHANNELS.snapshot, async (): Promise<SetupSnapshot> => {
    const { settings } = await deps.workspaces.load()
    const sources = createSources(settings, env, ssh)
    const locations = await Promise.all(sources.map((source) => probeSource(source)))
    const local = locations.find((entry) => entry.location === LOCAL_LOCATION)
    const prefs = deps.prefs.load()
    const needsAttention = local ? missingRequired(local.probe).length > 0 : false
    return {
      locations,
      homebrewInstallCommand: HOMEBREW_INSTALL_COMMAND,
      openOnLaunch: needsAttention && prefs.dismissedAt === null,
      pairedServer: deps.pairedServer(),
    }
  })

  let running: AbortController | null = null

  function serverTarget(
    settings: WorkspacesSettings,
    source: RunsSource,
  ): ServerInstallTarget | null {
    if (source.location.id === LOCAL_LOCATION) {
      return {
        label: source.location.label,
        local: true,
        exec: createLocalExec(env, INSTALL_TIMEOUT_MS),
        run: localInstallRun(env),
      }
    }
    const remote = settings.remotes.find((entry) => sshLocation(entry.host) === source.location.id)
    if (!remote) return null
    const target = { ...ssh, host: remote.host }
    return {
      label: source.location.label,
      local: false,
      exec: createSshExec(target, INSTALL_TIMEOUT_MS),
      run: sshInstallRun(target, env),
    }
  }

  async function readScript(): Promise<string | null> {
    if (!deps.installScript) return null
    try {
      return await readFile(deps.installScript, 'utf8')
    } catch {
      return null
    }
  }

  handle(SETUP_CHANNELS.serverInstall, async (raw): Promise<ServerInstallOutcome> => {
    const location = parseLocationId(raw)
    if (!location) return { kind: 'failed', reason: 'Unknown location.' }
    if (running) return { kind: 'failed', reason: 'Classify Server is already being installed.' }

    const controller = new AbortController()
    running = controller
    try {
      const { settings } = await deps.workspaces.load()
      const source = createSources(settings, env, ssh).find(
        (entry) => entry.location.id === location,
      )
      const target = source ? serverTarget(settings, source) : null
      if (!target) return { kind: 'failed', reason: 'That location is not configured.' }
      return await installClassifyServer({
        target,
        script: readScript,
        paired: deps.pairedServer,
        pair: deps.pair,
        deviceName: deps.deviceName,
        signal: controller.signal,
        onLine: (line) => {
          if (!contents.isDestroyed()) contents.send(SETUP_CHANNELS.serverProgress, line)
        },
      })
    } finally {
      running = null
    }
  })

  handle(SETUP_CHANNELS.serverCancel, () => {
    running?.abort()
  })

  function placeHost(place: ServerPlace): PlaceHost | null {
    if (place.kind === 'local') {
      return {
        label: 'This computer',
        exec: createLocalExec(env, INSTALL_TIMEOUT_MS),
        run: localInstallRun(env),
        reach: (port) => ({ kind: 'address', url: `ws://127.0.0.1:${String(port)}` }),
      }
    }
    if (place.kind === 'ssh') {
      const target = { ...ssh, host: place.host }
      return {
        label: place.host,
        exec: createSshExec(target, INSTALL_TIMEOUT_MS, env),
        run: sshInstallRun(target, env),
        reach: (port) => ({ kind: 'ssh', host: place.host, port }),
      }
    }
    return null
  }

  let placing: AbortController | null = null

  handle(SETUP_CHANNELS.place, async (rawPlace, rawFrom): Promise<PlaceOutcome> => {
    const place = parseServerPlace(rawPlace)
    const from = isPlaceStage(rawFrom) ? rawFrom : 'check'
    if (!place) return { kind: 'failed', stage: from, reason: 'Unknown place.' }
    const invalid = placeError(place)
    if (invalid) return { kind: 'failed', stage: 'check', reason: invalid }
    if (placing || running) {
      return { kind: 'failed', stage: from, reason: 'Classify Server is already being set up.' }
    }
    const controller = new AbortController()
    placing = controller
    try {
      return await runPlace(place, from, {
        host: placeHost(place),
        script: readScript,
        pairAt: deps.pairAt,
        deviceName: deps.deviceName,
        signal: controller.signal,
        emit: (event) => {
          if (!contents.isDestroyed()) contents.send(SETUP_CHANNELS.placeEvent, event)
        },
      })
    } finally {
      placing = null
    }
  })

  handle(SETUP_CHANNELS.placeCancel, () => {
    placing?.abort()
  })

  handle(SETUP_CHANNELS.placeHosts, async (): Promise<string[]> => {
    const { settings } = await deps.workspaces.load()
    const home = env['HOME'] ?? ''
    const config = await readFile(join(home, '.ssh', 'config'), 'utf8').catch(() => '')
    return [
      ...new Set([...sshConfigHosts(config), ...settings.remotes.map((remote) => remote.host)]),
    ]
  })

  handle(SETUP_CHANNELS.install, async (raw): Promise<SetupInstallResult> => {
    const input = raw as SetupInstallInput
    const location = parseLocationId(input?.location)
    if (!location) return { ok: false, reason: 'Unknown location.' }
    const command = typeof input?.command === 'string' ? input.command.trim() : ''
    if (!command) return { ok: false, reason: 'Missing install command.' }
    if (command.length > COPY_MAX_CHARS) return { ok: false, reason: 'Command is too long.' }

    const { settings } = await deps.workspaces.load()
    const sources = createSources(settings, env, ssh)
    const source = sources.find((entry) => entry.location.id === location)
    if (!source) return { ok: false, reason: 'That location is not configured.' }

    const probed = await probeSource(source)
    if (probed.probe.problem) {
      return { ok: false, reason: probed.probe.problem }
    }
    if (!allowedCommand(command, probed.probe.os, probed.probe.packageManager)) {
      return { ok: false, reason: 'That install command is not in the Setup check catalog.' }
    }

    const exec = installExec(settings, location, env, ssh)
    if (!exec) return { ok: false, reason: 'That location is not configured.' }

    const result = await exec(command)
    if (!result.ok) {
      return {
        ok: false,
        reason: result.problem || `Install failed on ${source.location.label}.`,
      }
    }
    return { ok: true, stdout: result.stdout }
  })

  handle(SETUP_CHANNELS.dismiss, () => {
    deps.prefs.save({ ...deps.prefs.load(), dismissedAt: Date.now() })
  })

  function getStartedPrefs(): SetupPrefs {
    const prefs = deps.prefs.load()
    if (prefs.getStarted.flowVersion === GET_STARTED_FLOW_VERSION) return prefs
    const getStarted = firstGetStarted(deps.pairedServer() !== null, Date.now())
    return deps.prefs.save({ ...prefs, getStarted })
  }

  handle(SETUP_CHANNELS.getStarted, () => getStartedPrefs().getStarted)

  handle(SETUP_CHANNELS.closeGetStarted, (raw) => {
    if (!isGetStartedOutcome(raw)) throw new Error('Unknown outcome.')
    const prefs = getStartedPrefs()
    if (prefs.getStarted.closedAt !== null) return prefs.getStarted
    return deps.prefs.save({ ...prefs, getStarted: closedGetStarted(raw, Date.now()) }).getStarted
  })

  handle(
    SETUP_CHANNELS.reopenGetStarted,
    () => deps.prefs.save({ ...deps.prefs.load(), getStarted: GET_STARTED_OPEN }).getStarted,
  )

  handle(SETUP_CHANNELS.copy, (raw) => {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > COPY_MAX_CHARS) {
      throw new Error('Nothing to copy.')
    }
    deps.clipboard.writeText(raw)
  })

  return () => {
    for (const channel of handled) ipcMain.removeHandler(channel)
  }
}
