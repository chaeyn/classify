import type { App } from 'electron'
import { RETURN_SCHEMES } from './sign-in-return'

type ProtocolApp = Pick<
  App,
  'isPackaged' | 'isDefaultProtocolClient' | 'setAsDefaultProtocolClient'
>

export function benchMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['CLASSIFY_BENCH'] === '1'
}

export function registerReturnScheme(
  app: ProtocolApp,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (benchMode(env) || !app.isPackaged) return false
  let registered = false
  for (const scheme of RETURN_SCHEMES) {
    if (app.isDefaultProtocolClient(scheme)) continue
    if (app.setAsDefaultProtocolClient(scheme)) registered = true
  }
  return registered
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
