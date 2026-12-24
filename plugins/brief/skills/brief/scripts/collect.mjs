#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { icloudEvents, zonedToUtc } from './caldav.mjs'
import { expandHome, icloudCredentials, loadConfig } from './config.mjs'
import { unseen } from './seen.mjs'

export function dayWindow(tz, days = 1, date) {
  const today = date ?? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date())
  const [y, m, d] = today.split('-').map(Number)
  const rfc3339 = (fields) =>
    zonedToUtc(fields, tz)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
  return {
    tz,
    date: today,
    from: rfc3339([y, m - 1, d, 0, 0, 0]),
    to: rfc3339([y, m - 1, d + days, 0, 0, 0]),
  }
}

async function weather(location) {
  const response = await fetch(
    `https://wttr.in/${encodeURIComponent(location)}?format=j1&lang=ko`,
    {
      signal: AbortSignal.timeout(15_000),
    },
  )
  if (!response.ok) throw new Error(`wttr.in ${response.status}`)
  const data = await response.json()
  const now = data.current_condition?.[0] ?? {}
  const day = data.weather?.[0] ?? {}
  return [
    {
      id: `weather:${location}:${day.date}`,
      source: 'weather',
      account: location,
      title: now.lang_ko?.[0]?.value ?? now.weatherDesc?.[0]?.value ?? '',
      tempC: Number(now.temp_C),
      minC: Number(day.mintempC),
      maxC: Number(day.maxtempC),
      rainChance: Math.max(0, ...(day.hourly ?? []).map((hour) => Number(hour.chanceofrain) || 0)),
    },
  ]
}

async function settle(name, run) {
  try {
    return { name, ok: true, items: await run() }
  } catch (error) {
    return {
      name,
      ok: false,
      error: String(error.message ?? error)
        .split('\n')[0]
        .slice(0, 200),
    }
  }
}

export function when(item, tz) {
  if (item.allDay) return '종일'
  const time = (iso) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(iso))
  const day = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso))
  const start = `${day(item.start)} ${time(item.start)}`
  return item.end ? `${start}–${time(item.end)}` : start
}

export function localBounds(window) {
  const [y, m, d] = window.date.split('-').map(Number)
  const days = Math.max(1, Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000))
  const day = (offset) => new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10)
  return { startTime: `${day(0)}T00:00:00`, endTime: `${day(days)}T00:00:00` }
}

export function googleCalls(mode, config, window) {
  const query = mode === 'alerts' ? config.mail.alertQuery : config.mail.briefQuery
  const max = Math.min(Math.max(1, Number(config.mail.max) || 20), 50)
  const mail = {
    'gmail-mcp': {
      tool: 'search_threads',
      arguments: { query, pageSize: max, view: 'THREAD_VIEW_SUMMARY' },
    },
    gmail: { tool: 'gmail_search_messages', arguments: { query, limit: max } },
  }
  if (mode === 'alerts') return { mail }
  const { startTime, endTime } = localBounds(window)
  return {
    mail,
    calendar: {
      'calendar-mcp': {
        tool: 'list_events',
        arguments: { startTime, endTime, timeZone: window.tz, orderBy: 'startTime', pageSize: 250 },
      },
      calendar: {
        tool: 'calendar_list_events',
        arguments: { time_min: window.from, time_max: window.to, limit: 100 },
      },
    },
  }
}

const byStart = (a, b) => String(a.start ?? a.date).localeCompare(String(b.start ?? b.date))

export async function collect(mode, { config, days = 1, date } = {}) {
  const window = dayWindow(config.timezone, days, date)
  const sources =
    mode === 'brief'
      ? [
          ['calendar:iCloud', () => icloudEvents(icloudCredentials(config), window, config.icloud)],
          ...(config.weather.location ? [['weather', () => weather(config.weather.location)]] : []),
        ]
      : []
  const results = await Promise.all(sources.map(([name, run]) => settle(name, run)))
  for (const result of results) {
    result.items?.sort(byStart)
    for (const item of result.items ?? [])
      if (item.source === 'calendar') item.when = when(item, window.tz)
  }
  if (mode === 'alerts') {
    const fresh = new Set(
      unseen(
        expandHome(config.stateFile),
        results.flatMap((r) => r.items ?? []).map((i) => i.id),
      ),
    )
    for (const result of results)
      if (result.items) result.items = result.items.filter((item) => fresh.has(item.id))
  }
  return {
    mode,
    generatedAt: new Date().toISOString(),
    window,
    sources: results,
    google: googleCalls(mode, config, window),
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { days: { type: 'string' }, date: { type: 'string' }, config: { type: 'string' } },
  })
  const mode = positionals[0]
  if (mode !== 'brief' && mode !== 'alerts') {
    console.error('usage: collect.mjs brief [--days N] [--date YYYY-MM-DD] | alerts')
    process.exit(2)
  }
  const result = await collect(mode, {
    config: loadConfig(values.config),
    days: values.days ? Number(values.days) : 1,
    date: values.date,
  })
  console.log(JSON.stringify(result, null, 2))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main()
