import type { App } from 'electron'
import { RETURN_SCHEME } from './sign-in-return'

type ProtocolApp = Pick<
  App,
  'isPackaged' | 'isDefaultProtocolClient' | 'setAsDefaultProtocolClient'
>

export function benchMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['MARU_BENCH'] === '1'
}

export function registerReturnScheme(
  app: ProtocolApp,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (benchMode(env)) return false
  if (!app.isPackaged || app.isDefaultProtocolClient(RETURN_SCHEME)) return false
  return app.setAsDefaultProtocolClient(RETURN_SCHEME)
}

export function startMacServer<M extends { run(): Promise<void> }>(
  env: NodeJS.ProcessEnv,
  create: () => M,
): M | null {
  if (benchMode(env)) return null
  const manager = create()
  void manager.run()
  return manager
}
