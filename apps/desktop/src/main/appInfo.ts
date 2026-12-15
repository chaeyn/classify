import { join } from 'node:path'

export const APP_NAME = 'Maru'

export function userDataDir(appData: string): string {
  return join(appData, APP_NAME)
}
