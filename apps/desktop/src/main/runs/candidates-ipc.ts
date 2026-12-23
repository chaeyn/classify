import { spawn } from 'node:child_process'
import type { IpcMain } from 'electron'
import { RUNS_CHANNEL, type HostTestResult } from '../../shared/runs'
import { testSshHost, type SshConnection, type SshRunner } from '@chaeyn/classify-runner'

const TEST_TIMEOUT_MS = 12_000

export function spawnSsh(env: NodeJS.ProcessEnv, timeoutMs = TEST_TIMEOUT_MS): SshRunner {
  return (args) =>
    new Promise((resolve) => {
      const child = spawn('ssh', [...args], { stdio: ['ignore', 'pipe', 'pipe'], env })
      let stdout = ''
      let stderr = ''
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, timeoutMs)
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
      child.on('error', () => {
        clearTimeout(timer)
        resolve({ code: null, stdout, stderr, timedOut: false })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code: timedOut ? null : code, stdout, stderr, timedOut })
      })
    })
}

interface CandidatesIpcDeps {
  readonly ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  readonly ssh: SshConnection
  readonly runSsh: SshRunner
  readonly ready?: Promise<unknown>
}

export function registerCandidatesIpc(deps: CandidatesIpcDeps): () => void {
  deps.ipcMain.handle(
    RUNS_CHANNEL.testHost,
    async (_event, raw: unknown): Promise<HostTestResult> => {
      const host = typeof raw === 'string' ? raw.trim() : ''
      await deps.ready
      return testSshHost({ ...deps.ssh, host }, deps.runSsh)
    },
  )
  return () => deps.ipcMain.removeHandler(RUNS_CHANNEL.testHost)
}
