import { join } from 'node:path'

export const APP_NAME = 'Classify'

export function userDataDir(appData: string): string {
  return join(appData, APP_NAME)
}
