import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DEFAULTS = {
  timezone: 'Asia/Seoul',
  icloud: { envFile: '~/.config/maru/icloud.env', calendars: [] },
  mail: {
    briefQuery: 'is:unread newer_than:1d -category:promotions -category:social -category:forums',
    alertQuery: 'is:unread newer_than:2h -category:promotions -category:social -category:forums',
    max: 20,
  },
  weather: { location: '' },
  stateFile: '~/.local/state/maru/brief-seen.txt',
}

export function expandHome(path) {
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

export function parseEnvFile(text) {
  const env = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '')
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const value = line.slice(eq + 1).trim()
    env[line.slice(0, eq).trim()] = value.replace(/^(['"])(.*)\1$/, '$2')
  }
  return env
}

export function loadConfig(path = process.env.CLASSIFY_BRIEF_CONFIG ?? process.env.MARU_BRIEF_CONFIG ?? '~/.config/maru/brief.json') {
  let user = {}
  try {
    user = JSON.parse(readFileSync(expandHome(path), 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`config ${path}: ${error.message}`)
  }
  return {
    ...DEFAULTS,
    ...user,
    icloud: { ...DEFAULTS.icloud, ...user.icloud },
    mail: { ...DEFAULTS.mail, ...user.mail },
    weather: { ...DEFAULTS.weather, ...user.weather },
  }
}

export function icloudCredentials(config, env = process.env) {
  let user = env.ICLOUD_USER
  let password = env.ICLOUD_APP_PASSWORD
  if (!user || !password) {
    const file = parseEnvFile(readFileSync(expandHome(config.icloud.envFile), 'utf8'))
    user ||= file.ICLOUD_USER
    password ||= file.ICLOUD_APP_PASSWORD
  }
  if (!user || !password) throw new Error('ICLOUD_USER / ICLOUD_APP_PASSWORD not set')
  return { user, password }
}
