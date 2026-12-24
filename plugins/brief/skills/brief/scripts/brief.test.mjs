import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseEvents, parseMultistatus } from './caldav.mjs'
import { collect, dayWindow, googleCalls, when } from './collect.mjs'
import { DEFAULTS, loadConfig, parseEnvFile } from './config.mjs'
import { mark, readSeen, unseen } from './seen.mjs'

const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'UID:utc-1',
  'SUMMARY:Standup\\, team',
  'DTSTART:20261115T000000Z',
  'DTEND:20261115T003000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:zoned-1',
  'SUMMARY:Long title that is',
  '  folded',
  'DTSTART;TZID=Asia/Seoul:20261115T090000',
  'LOCATION:Room 1',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:day-1',
  'SUMMARY:Holiday',
  'DTSTART;VALUE=DATE:20261115',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:gone-1',
  'STATUS:CANCELLED',
  'DTSTART:20261115T010000Z',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

test('ICS events parse to UTC instants, all-day dates, and skip cancelled ones', () => {
  const events = parseEvents(ICS, 'UTC')
  assert.deepEqual(
    events.map(({ uid, title, start, allDay }) => ({ uid, title, start, allDay })),
    [
      { uid: 'utc-1', title: 'Standup, team', start: '2026-11-15T00:00:00.000Z', allDay: false },
      {
        uid: 'zoned-1',
        title: 'Long title that is folded',
        start: '2026-11-15T00:00:00.000Z',
        allDay: false,
      },
      { uid: 'day-1', title: 'Holiday', start: '2026-11-15', allDay: true },
    ],
  )
})

test('multistatus parsing reads hrefs and calendar data regardless of namespace prefix', () => {
  const xml = `<?xml version="1.0"?><multistatus xmlns="DAV:"><response><href>/123/calendars/home/</href><propstat><prop>
    <displayname>Home</displayname><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
    <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name='VEVENT'/><comp name='VTODO'/></supported-calendar-component-set>
    </prop></propstat></response><D:response><D:href>/123/calendars/inbox/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
    <C:calendar-data>BEGIN:VCALENDAR&#13;
END:VCALENDAR</C:calendar-data></D:prop></D:propstat></D:response></multistatus>`
  const [home, inbox] = parseMultistatus(xml)
  assert.equal(home.href, '/123/calendars/home/')
  assert.equal(home.displayName, 'Home')
  assert.equal(home.isCalendar, true)
  assert.equal(home.supportsEvents, true)
  assert.equal(inbox.isCalendar, false)
  assert.equal(inbox.supportsEvents, false)
  assert.equal(inbox.calendarData, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR')
})

test('day window spans local midnight to midnight in the configured zone', () => {
  assert.deepEqual(dayWindow('Asia/Seoul', 1, '2026-11-15'), {
    tz: 'Asia/Seoul',
    date: '2026-11-15',
    from: '2026-11-14T15:00:00Z',
    to: '2026-11-15T15:00:00Z',
  })
  assert.equal(dayWindow('Asia/Seoul', 3, '2026-11-30').to, '2026-12-02T15:00:00Z')
})

test('calendar items get one local time label whatever zone the source used', () => {
  assert.equal(when({ allDay: true, start: '2026-11-15' }, 'Asia/Seoul'), '종일')
  assert.equal(
    when({ start: '2026-11-15T00:00:00Z', end: '2026-11-15T00:30:00Z' }, 'Asia/Seoul'),
    '2026-11-15 09:00–09:30',
  )
  assert.equal(when({ start: '2026-11-15T09:00:00+09:00' }, 'Asia/Seoul'), '2026-11-15 09:00')
})

test('env files allow comments, export prefixes and quotes', () => {
  assert.deepEqual(
    parseEnvFile(
      '# creds\nexport ICLOUD_USER="test@example.com"\nICLOUD_APP_PASSWORD=abcd-efgh\n\nbad line\n',
    ),
    {
      ICLOUD_USER: 'test@example.com',
      ICLOUD_APP_PASSWORD: 'abcd-efgh',
    },
  )
})

test('Google mail and calendar calls name the MCP connection first and the gateway as fallback', () => {
  const window = dayWindow('Asia/Seoul', 3, '2026-11-15')
  const calls = googleCalls('brief', { ...DEFAULTS, mail: { ...DEFAULTS.mail, max: 5 } }, window)
  assert.deepEqual(Object.keys(calls.mail), ['gmail-mcp', 'gmail'])
  assert.deepEqual(calls.mail['gmail-mcp'], {
    tool: 'search_threads',
    arguments: { query: DEFAULTS.mail.briefQuery, pageSize: 5, view: 'THREAD_VIEW_SUMMARY' },
  })
  assert.deepEqual(calls.mail.gmail, {
    tool: 'gmail_search_messages',
    arguments: { query: DEFAULTS.mail.briefQuery, limit: 5 },
  })
  assert.deepEqual(Object.keys(calls.calendar), ['calendar-mcp', 'calendar'])
  assert.deepEqual(calls.calendar['calendar-mcp'].arguments, {
    startTime: '2026-11-15T00:00:00',
    endTime: '2026-11-18T00:00:00',
    timeZone: 'Asia/Seoul',
    orderBy: 'startTime',
    pageSize: 250,
  })
  assert.deepEqual(calls.calendar.calendar.arguments, {
    time_min: '2026-11-14T15:00:00Z',
    time_max: '2026-11-17T15:00:00Z',
    limit: 100,
  })
  const alerts = googleCalls('alerts', DEFAULTS, window)
  assert.equal(alerts.calendar, undefined)
  assert.equal(alerts.mail.gmail.arguments.query, DEFAULTS.mail.alertQuery)
})

test('collect reads no Google data itself and runs no gwscli', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-brief-'))
  const config = {
    ...DEFAULTS,
    icloud: { envFile: join(dir, 'missing.env'), calendars: [] },
    stateFile: join(dir, 'seen.txt'),
  }
  const saved = { user: process.env.ICLOUD_USER, password: process.env.ICLOUD_APP_PASSWORD }
  delete process.env.ICLOUD_USER
  delete process.env.ICLOUD_APP_PASSWORD
  try {
    const brief = await collect('brief', { config, date: '2026-11-15' })
    assert.deepEqual(
      brief.sources.map((source) => source.name),
      ['calendar:iCloud'],
    )
    assert.deepEqual(Object.keys(brief.google), ['mail', 'calendar'])
    const alerts = await collect('alerts', { config })
    assert.deepEqual(alerts.sources, [])
  } finally {
    if (saved.user !== undefined) process.env.ICLOUD_USER = saved.user
    if (saved.password !== undefined) process.env.ICLOUD_APP_PASSWORD = saved.password
  }
  const scripts = new URL('.', import.meta.url)
  for (const name of readdirSync(scripts)) {
    if (name.endsWith('.test.mjs')) continue
    assert.doesNotMatch(readFileSync(new URL(name, scripts), 'utf8'), /gwscli|child_process/, name)
  }
})

test('seen state reports only new ids and marking twice records once', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'classify-brief-')), 'nested', 'seen.txt')
  assert.deepEqual(unseen(file, ['a', 'b']), ['a', 'b'])
  assert.equal(mark(file, ['a=first note', 'a', 'flow:42']), 2)
  assert.equal(mark(file, ['a', 'flow:42']), 0)
  assert.deepEqual(unseen(file, ['a', 'b', 'flow:42']), ['b'])
  assert.deepEqual([...readSeen(file)], ['a', 'flow:42'])
  assert.equal(readFileSync(file, 'utf8'), 'a=first note\nflow:42\n')
})

test('brief config env prefers classify and accepts legacy maru', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-brief-config-'))
  const file = join(dir, 'brief.json')
  writeFileSync(file, JSON.stringify({ weather: { location: 'Seoul' } }))
  const prevNew = process.env.CLASSIFY_BRIEF_CONFIG
  const prevOld = process.env.MARU_BRIEF_CONFIG
  process.env.CLASSIFY_BRIEF_CONFIG = file
  process.env.MARU_BRIEF_CONFIG = '/old/brief.json'
  try {
    assert.equal(loadConfig().weather.location, 'Seoul')
    delete process.env.CLASSIFY_BRIEF_CONFIG
    assert.equal(loadConfig('/old/brief.json').weather.location, DEFAULTS.weather.location)
  } finally {
    if (prevNew === undefined) delete process.env.CLASSIFY_BRIEF_CONFIG
    else process.env.CLASSIFY_BRIEF_CONFIG = prevNew
    if (prevOld === undefined) delete process.env.MARU_BRIEF_CONFIG
    else process.env.MARU_BRIEF_CONFIG = prevOld
  }
})
