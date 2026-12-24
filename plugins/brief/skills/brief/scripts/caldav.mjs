const ROOT = 'https://caldav.icloud.com/'

const tag = (name) => `<(?:[\\w-]+:)?${name}\\b[^>]*>`
const close = (name) => `</(?:[\\w-]+:)?${name}>`

function xmlUnescape(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#13;/g, '\r')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
}

function inner(xml, name) {
  const match = xml.match(new RegExp(`${tag(name)}([\\s\\S]*?)${close(name)}`))
  if (!match) return undefined
  const cdata = match[1].match(/<!\[CDATA\[([\s\S]*?)\]\]>/)
  return cdata ? cdata[1] : xmlUnescape(match[1].trim())
}

export function parseMultistatus(xml) {
  return [
    ...xml.matchAll(new RegExp(`${tag('response')}([\\s\\S]*?)${close('response')}`, 'g')),
  ].map(([, body]) => ({
    href: inner(body, 'href'),
    displayName: inner(body, 'displayname'),
    isCalendar: new RegExp(tag('calendar')).test(inner(body, 'resourcetype') ?? ''),
    supportsEvents: /name=["']VEVENT["']/.test(
      inner(body, 'supported-calendar-component-set') ?? 'name="VEVENT"',
    ),
    principal: inner(inner(body, 'current-user-principal') ?? '', 'href'),
    calendarHome: inner(inner(body, 'calendar-home-set') ?? '', 'href'),
    calendarData: inner(body, 'calendar-data'),
  }))
}

function unfold(ics) {
  return ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
}

function icsUnescape(value) {
  return value.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')
}

export function zonedToUtc(fields, timeZone) {
  const guess = Date.UTC(...fields)
  const offsetAt = (instant) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
        .formatToParts(new Date(instant))
        .map((part) => [part.type, Number(part.value)]),
    )
    return (
      Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) -
      instant
    )
  }
  const first = guess - offsetAt(guess)
  return new Date(guess - offsetAt(first))
}

export function parseIcsDate(value, params, fallbackZone) {
  if (/^\d{8}$/.test(value) || params.VALUE === 'DATE') {
    return { allDay: true, value: `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` }
  }
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/)
  if (!m) return { allDay: false, value }
  const fields = [
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ]
  const date = m[7]
    ? new Date(Date.UTC(...fields))
    : zonedToUtc(fields, params.TZID ?? fallbackZone)
  return { allDay: false, value: date.toISOString() }
}

export function parseEvents(ics, fallbackZone) {
  const events = []
  let current = null
  for (const line of unfold(ics)) {
    if (line === 'BEGIN:VEVENT') current = {}
    else if (line === 'END:VEVENT') {
      if (current) events.push(current)
      current = null
    } else if (current) {
      const colon = line.indexOf(':')
      if (colon < 0) continue
      const [name, ...rawParams] = line.slice(0, colon).split(';')
      const params = Object.fromEntries(
        rawParams
          .map((p) => p.split('='))
          .map(([k, v]) => [k.toUpperCase(), v?.replace(/^"|"$/g, '')]),
      )
      const value = line.slice(colon + 1)
      const key = name.toUpperCase()
      if (key === 'DTSTART' || key === 'DTEND')
        current[key] = parseIcsDate(value, params, fallbackZone)
      else if (key === 'RECURRENCE-ID') current[key] = value
      else if (!(key in current)) current[key] = icsUnescape(value)
    }
  }
  return events
    .filter((event) => event.STATUS !== 'CANCELLED')
    .map((event) => ({
      uid: event.UID,
      recurrenceId: event['RECURRENCE-ID'],
      title: event.SUMMARY ?? '(제목 없음)',
      start: event.DTSTART?.value,
      end: event.DTEND?.value,
      allDay: event.DTSTART?.allDay ?? false,
      location: event.LOCATION,
      link: event.URL,
    }))
}

const utcStamp = (iso) =>
  new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')

async function dav(url, method, depth, body, auth) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: auth,
      Depth: String(depth),
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body,
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status !== 207) throw new Error(`CalDAV ${method} ${response.status}`)
  return parseMultistatus(await response.text())
}

export async function icloudEvents({ user, password }, window, { calendars = [] } = {}) {
  const auth = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
  const propfind = (props) =>
    `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>${props}</d:prop></d:propfind>`
  const [root] = await dav(ROOT, 'PROPFIND', 0, propfind('<d:current-user-principal/>'), auth)
  const principalUrl = new URL(root.principal, ROOT)
  const [principal] = await dav(
    principalUrl,
    'PROPFIND',
    0,
    propfind('<c:calendar-home-set/>'),
    auth,
  )
  const home = new URL(principal.calendarHome, principalUrl)
  const listing = await dav(
    home,
    'PROPFIND',
    1,
    propfind('<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/>'),
    auth,
  )
  const wanted = listing.filter(
    (entry) =>
      entry.isCalendar &&
      entry.supportsEvents &&
      (!calendars.length || calendars.includes(entry.displayName)),
  )
  const range = `start="${utcStamp(window.from)}" end="${utcStamp(window.to)}"`
  const query = `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data><c:expand ${range}/></c:calendar-data></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range ${range}/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`
  const perCalendar = await Promise.all(
    wanted.map(async (calendar) => {
      const results = await dav(new URL(calendar.href, home), 'REPORT', 1, query, auth)
      return results.flatMap((result) =>
        parseEvents(result.calendarData ?? '', window.tz).map((event) => ({
          id: `ical:${event.uid}:${event.recurrenceId ?? event.start}`,
          source: 'calendar',
          account: `iCloud · ${calendar.displayName ?? 'calendar'}`,
          title: event.title,
          start: event.start,
          end: event.end,
          allDay: event.allDay,
          location: event.location,
          link: event.link,
        })),
      )
    }),
  )
  return perCalendar.flat()
}
