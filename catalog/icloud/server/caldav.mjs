import { randomUUID } from "node:crypto";
import { CALDAV_NS, CARDDAV_NS, DAV_NS, childOf, childrenOf, discoverHome, propfind } from "./dav.mjs";
import {
  allProps,
  escapeText,
  firstProp,
  parseComponents,
  readDate,
  removeProp,
  serializeComponent,
  setProp,
  textOf,
  utcStamp,
  writeDate,
} from "./ical.mjs";

export const MISSING = "iCloud has no entry with that id.";
const CHANGED = "The entry changed on iCloud after it was read. Read it again, then retry.";
const WRITE = "iCloud did not save the change.";
const READ = "iCloud did not answer as expected.";
const NOT_OURS = "That id was not given by this connector.";

const ID_PATTERN = /^[A-Za-z0-9._~%@+=,!$'()*&-]+(\/[A-Za-z0-9._~%@+=,!$'()*&-]+)*\/?$/;
const PRODID = "-//Classify//iCloud connector 1.0//EN";
const NOTE_CAP = 8_000;

export function resolveId(home, id, field) {
  if (typeof id !== "string" || id.length === 0 || id.length > 512 || !ID_PATTERN.test(id)) throw new Error(`${field}: ${NOT_OURS}`);
  if (id.split("/").some((part) => part === "." || part === "..")) throw new Error(`${field}: ${NOT_OURS}`);
  const url = new URL(id, home);
  if (url.origin !== home.origin || !url.pathname.startsWith(home.pathname) || url.pathname === home.pathname) {
    throw new Error(`${field}: ${NOT_OURS}`);
  }
  if (url.search !== "" || url.hash !== "") throw new Error(`${field}: ${NOT_OURS}`);
  return url;
}

export function idOf(home, url) {
  if (url.origin !== home.origin || !url.pathname.startsWith(home.pathname)) return null;
  const rest = url.pathname.slice(home.pathname.length);
  return rest.length === 0 ? null : rest;
}

export class DavStore {
  constructor(client, homeNs, homeLocal) {
    this.client = client;
    this.homeNs = homeNs;
    this.homeLocal = homeLocal;
    this.home = null;
  }

  async ensureHome() {
    if (this.home === null) this.home = await discoverHome(this.client, this.homeNs, this.homeLocal);
    return this.home;
  }

  async collections(kind) {
    const home = await this.ensureHome();
    const { responses } = await this.client.multistatus(
      "PROPFIND",
      home,
      1,
      propfind("<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><i:calendar-color/>"),
    );
    const out = [];
    for (const response of responses) {
      const type = response.props.get(`${DAV_NS}|resourcetype`);
      if (type === undefined) continue;
      const id = idOf(home, response.url);
      if (id === null) continue;
      const name = response.props.get(`${DAV_NS}|displayname`)?.text.trim() || id.replace(/\/$/, "");
      if (kind === "addressbook") {
        if (childOf(type, CARDDAV_NS, "addressbook") === null) continue;
        out.push({ id, name });
        continue;
      }
      if (childOf(type, CALDAV_NS, "calendar") === null) continue;
      const set = response.props.get(`${CALDAV_NS}|supported-calendar-component-set`);
      const components = set === undefined
        ? ["VEVENT", "VTODO"]
        : childrenOf(set, CALDAV_NS, "comp").map((comp) => (comp.attrs.name ?? "").toUpperCase());
      if (!components.includes(kind)) continue;
      const color = response.props.get(`http://apple.com/ns/ical/|calendar-color`)?.text.trim();
      out.push({ id, name, ...(color ? { color } : {}) });
    }
    return out;
  }

  async collectionUrl(id, kind, field) {
    const home = await this.ensureHome();
    const url = resolveId(home, id.endsWith("/") ? id : `${id}/`, field);
    const known = await this.collections(kind);
    if (!known.some((item) => new URL(item.id, home).href === url.href)) throw new Error(`${field}: ${NOT_OURS}`);
    return url;
  }

  async report(collectionIds, body, dataNs, dataLocal) {
    const home = await this.ensureHome();
    const out = [];
    for (const collection of collectionIds) {
      const { responses } = await this.client.multistatus("REPORT", new URL(collection, home), 1, body);
      for (const response of responses) {
        const data = response.props.get(`${dataNs}|${dataLocal}`);
        const id = idOf(home, response.url);
        if (data === undefined || id === null) continue;
        out.push({ id, collection, root: parseComponents(data.text) });
      }
    }
    return out;
  }

  async read(id, field) {
    const home = await this.ensureHome();
    const url = resolveId(home, id, field);
    const response = await this.client.request("GET", url);
    if (response.status === 404 || response.status === 410) throw new Error(MISSING);
    if (response.status !== 200) throw new Error(READ);
    const etag = typeof response.headers.etag === "string" ? response.headers.etag : null;
    return { id, url, etag, root: parseComponents(response.text) };
  }

  async write(url, root, etag, contentType) {
    const headers = { "Content-Type": `${contentType}; charset=utf-8` };
    if (etag === null) headers["If-None-Match"] = "*";
    else if (etag !== undefined) headers["If-Match"] = etag;
    const response = await this.client.request("PUT", url, { headers, body: serializeComponent(root) });
    if (response.status === 412) throw new Error(CHANGED);
    if (response.status < 200 || response.status > 299) throw new Error(WRITE);
  }

  async remove(id, field) {
    const home = await this.ensureHome();
    const url = resolveId(home, id, field);
    const response = await this.client.request("DELETE", url);
    if (response.status === 404 || response.status === 410) throw new Error(MISSING);
    if (response.status < 200 || response.status > 299) throw new Error(WRITE);
  }
}

export function calendarStore(client) {
  return new DavStore(client, CALDAV_NS, "calendar-home-set");
}

function calendarQuery(kind, range) {
  const window = range === undefined ? "" : `start="${utcStamp(range.from)}" end="${utcStamp(range.to)}"`;
  const data = range === undefined ? "<c:calendar-data/>" : `<c:calendar-data><c:expand ${window}/></c:calendar-data>`;
  const filter = range === undefined ? `<c:comp-filter name="${kind}"/>` : `<c:comp-filter name="${kind}"><c:time-range ${window}/></c:comp-filter>`;
  return `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="${CALDAV_NS}"><d:prop><d:getetag/>${data}</d:prop><c:filter><c:comp-filter name="VCALENDAR">${filter}</c:comp-filter></c:filter></c:calendar-query>`;
}

function components(root, kind) {
  const out = [];
  for (const calendar of root.components) {
    if (calendar.name !== "VCALENDAR") continue;
    for (const item of calendar.components) if (item.name === kind) out.push(item);
  }
  return out;
}

function master(root, kind) {
  const all = components(root, kind);
  return all.find((item) => firstProp(item, "RECURRENCE-ID") === null) ?? all[0] ?? null;
}

function byText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function clip(text, cap) {
  if (text === undefined) return undefined;
  return text.length > cap ? `${text.slice(0, cap)}…` : text;
}

function mailOf(value) {
  return value.replace(/^mailto:/i, "");
}

function eventOf(id, collection, vevent, full) {
  const start = readDate(firstProp(vevent, "DTSTART"));
  const end = readDate(firstProp(vevent, "DTEND"));
  const recurrenceId = readDate(firstProp(vevent, "RECURRENCE-ID"));
  const event = {
    id,
    calendar: collection,
    uid: textOf(vevent, "UID"),
    title: textOf(vevent, "SUMMARY") ?? "",
    start: start?.value,
    end: end?.value,
    allDay: start?.allDay ?? false,
    location: textOf(vevent, "LOCATION"),
    recurring: firstProp(vevent, "RRULE") !== null || recurrenceId !== undefined,
    ...(recurrenceId === undefined ? {} : { occurrence: recurrenceId.value }),
    status: textOf(vevent, "STATUS"),
  };
  if (!full) return event;
  const organizer = firstProp(vevent, "ORGANIZER");
  return {
    ...event,
    description: clip(textOf(vevent, "DESCRIPTION"), NOTE_CAP),
    url: textOf(vevent, "URL"),
    rule: firstProp(vevent, "RRULE")?.value,
    organizer: organizer === null ? undefined : { email: mailOf(organizer.value), name: organizer.params.CN },
    attendees: allProps(vevent, "ATTENDEE").map((prop) => ({
      email: mailOf(prop.value),
      name: prop.params.CN,
      status: prop.params.PARTSTAT,
    })),
  };
}

export async function listEvents(store, { calendar, from, to, query, limit }) {
  const ids = calendar === undefined
    ? (await store.collections("VEVENT")).map((item) => item.id)
    : [idOf(await store.ensureHome(), await store.collectionUrl(calendar, "VEVENT", "calendar"))];
  const found = await store.report(ids, calendarQuery("VEVENT", { from, to }), CALDAV_NS, "calendar-data");
  const needle = query?.toLowerCase();
  const events = [];
  for (const item of found) {
    for (const vevent of components(item.root, "VEVENT")) {
      const event = eventOf(item.id, item.collection, vevent, false);
      if (event.status?.toUpperCase() === "CANCELLED") continue;
      if (needle !== undefined) {
        const haystack = [event.title, event.location, textOf(vevent, "DESCRIPTION")].filter(Boolean).join("\n").toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      events.push(event);
    }
  }
  events.sort((left, right) => byText(String(left.start), String(right.start)));
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), events: events.slice(0, limit), more: events.length > limit };
}

export async function getEvent(store, id) {
  const item = await store.read(id, "id");
  const vevent = master(item.root, "VEVENT");
  if (vevent === null) throw new Error(MISSING);
  return eventOf(id, id.slice(0, id.lastIndexOf("/") + 1), vevent, true);
}

function attendeeProps(attendees) {
  return attendees.map((email) => ({
    name: "ATTENDEE",
    params: { ROLE: "REQ-PARTICIPANT", PARTSTAT: "NEEDS-ACTION", RSVP: "TRUE" },
    value: `mailto:${email}`,
  }));
}

function checkOrder(start, end) {
  if (start.allDay !== end.allDay) throw new Error("start and end must both be dates or both date-times");
  if (end.time <= start.time) throw new Error("end must be after start");
}

function defaultEnd(start) {
  if (start.allDay) {
    const next = new Date(start.time + 86_400_000).toISOString().slice(0, 10);
    return writeDate(next, "end");
  }
  return { allDay: false, params: {}, value: utcStamp(start.time + 3_600_000), time: start.time + 3_600_000 };
}

function calendarRoot(child) {
  return {
    name: "VCALENDAR",
    props: [
      { name: "VERSION", params: {}, value: "2.0" },
      { name: "PRODID", params: {}, value: PRODID },
      { name: "CALSCALE", params: {}, value: "GREGORIAN" },
    ],
    components: [child],
  };
}

async function newObject(store, collectionUrl, root, uid) {
  const url = new URL(`${encodeURIComponent(uid)}.ics`, collectionUrl);
  await store.write(url, root, null, "text/calendar");
  return idOf(await store.ensureHome(), url);
}

export async function createEvent(store, appleId, args) {
  const collectionUrl = await store.collectionUrl(args.calendar, "VEVENT", "calendar");
  const start = writeDate(args.start, "start");
  const end = args.end === undefined ? defaultEnd(start) : writeDate(args.end, "end");
  checkOrder(start, end);
  const uid = randomUUID().toUpperCase();
  const now = utcStamp(Date.now());
  const vevent = {
    name: "VEVENT",
    props: [
      { name: "UID", params: {}, value: uid },
      { name: "DTSTAMP", params: {}, value: now },
      { name: "CREATED", params: {}, value: now },
      { name: "SEQUENCE", params: {}, value: "0" },
      { name: "SUMMARY", params: {}, value: escapeText(args.title) },
      { name: "DTSTART", params: start.params, value: start.value },
      { name: "DTEND", params: end.params, value: end.value },
    ],
    components: [],
  };
  if (args.location !== undefined) vevent.props.push({ name: "LOCATION", params: {}, value: escapeText(args.location) });
  if (args.description !== undefined) vevent.props.push({ name: "DESCRIPTION", params: {}, value: escapeText(args.description) });
  const attendees = args.attendees ?? [];
  if (attendees.length > 0) {
    vevent.props.push({ name: "ORGANIZER", params: {}, value: `mailto:${appleId}` });
    vevent.props.push(...attendeeProps(attendees));
  }
  const id = await newObject(store, collectionUrl, calendarRoot(vevent), uid);
  return { id, uid, title: args.title, start: readDate(firstProp(vevent, "DTSTART"))?.value, end: readDate(firstProp(vevent, "DTEND"))?.value, attendees };
}

export async function updateEvent(store, appleId, args) {
  const item = await store.read(args.id, "id");
  const vevent = master(item.root, "VEVENT");
  if (vevent === null) throw new Error(MISSING);
  const startProp = firstProp(vevent, "DTSTART");
  const endProp = firstProp(vevent, "DTEND");
  const start = args.start === undefined ? existingDate(startProp) : writeDate(args.start, "start");
  const end = args.end === undefined ? existingDate(endProp) : writeDate(args.end, "end");
  if (start !== null && end !== null) checkOrder(start, end);
  if (args.start !== undefined) setProp(vevent, "DTSTART", start.value, start.params);
  if (args.end !== undefined) {
    removeProp(vevent, "DURATION");
    setProp(vevent, "DTEND", end.value, end.params);
  }
  if (args.title !== undefined) setProp(vevent, "SUMMARY", escapeText(args.title));
  if (args.location !== undefined) setProp(vevent, "LOCATION", escapeText(args.location));
  if (args.description !== undefined) setProp(vevent, "DESCRIPTION", escapeText(args.description));
  if (args.attendees !== undefined) {
    removeProp(vevent, "ATTENDEE");
    if (args.attendees.length === 0) removeProp(vevent, "ORGANIZER");
    else {
      if (firstProp(vevent, "ORGANIZER") === null) vevent.props.push({ name: "ORGANIZER", params: {}, value: `mailto:${appleId}` });
      vevent.props.push(...attendeeProps(args.attendees));
    }
  }
  bump(vevent);
  await store.write(item.url, item.root, item.etag ?? undefined, "text/calendar");
  return eventOf(args.id, args.id.slice(0, args.id.lastIndexOf("/") + 1), vevent, true);
}

function existingDate(prop) {
  const read = readDate(prop);
  if (read === undefined) return null;
  const time = Date.parse(read.allDay ? `${read.value}T00:00:00Z` : read.value);
  return Number.isNaN(time) ? null : { allDay: read.allDay, time };
}

function bump(component) {
  const now = utcStamp(Date.now());
  const sequence = Number(firstProp(component, "SEQUENCE")?.value ?? "0");
  setProp(component, "SEQUENCE", String(Number.isInteger(sequence) && sequence >= 0 ? sequence + 1 : 1));
  setProp(component, "DTSTAMP", now);
  setProp(component, "LAST-MODIFIED", now);
}

export async function deleteEvent(store, id) {
  const event = await getEvent(store, id);
  await store.remove(id, "id");
  return { deleted: id, title: event.title, start: event.start };
}

function reminderOf(id, collection, vtodo) {
  const status = textOf(vtodo, "STATUS")?.toUpperCase();
  const completedAt = readDate(firstProp(vtodo, "COMPLETED"));
  const priority = Number(firstProp(vtodo, "PRIORITY")?.value ?? "0");
  return {
    id,
    list: collection,
    uid: textOf(vtodo, "UID"),
    title: textOf(vtodo, "SUMMARY") ?? "",
    notes: clip(textOf(vtodo, "DESCRIPTION"), 2_000),
    due: readDate(firstProp(vtodo, "DUE"))?.value,
    completed: status === "COMPLETED" || completedAt !== undefined,
    ...(completedAt === undefined ? {} : { completedAt: completedAt.value }),
    ...(Number.isInteger(priority) && priority > 0 ? { priority } : {}),
  };
}

export async function listReminders(store, { list, status, limit }) {
  const ids = list === undefined
    ? (await store.collections("VTODO")).map((item) => item.id)
    : [idOf(await store.ensureHome(), await store.collectionUrl(list, "VTODO", "list"))];
  const found = await store.report(ids, calendarQuery("VTODO", undefined), CALDAV_NS, "calendar-data");
  const reminders = [];
  for (const item of found) {
    for (const vtodo of components(item.root, "VTODO")) {
      const reminder = reminderOf(item.id, item.collection, vtodo);
      if (status === "open" && reminder.completed) continue;
      if (status === "completed" && !reminder.completed) continue;
      reminders.push(reminder);
    }
  }
  reminders.sort((left, right) => byText(left.due ?? "~", right.due ?? "~") || left.title.localeCompare(right.title));
  return { status, reminders: reminders.slice(0, limit), more: reminders.length > limit };
}

export async function createReminder(store, args) {
  const collectionUrl = await store.collectionUrl(args.list, "VTODO", "list");
  const uid = randomUUID().toUpperCase();
  const now = utcStamp(Date.now());
  const vtodo = {
    name: "VTODO",
    props: [
      { name: "UID", params: {}, value: uid },
      { name: "DTSTAMP", params: {}, value: now },
      { name: "CREATED", params: {}, value: now },
      { name: "SUMMARY", params: {}, value: escapeText(args.title) },
      { name: "STATUS", params: {}, value: "NEEDS-ACTION" },
    ],
    components: [],
  };
  if (args.due !== undefined) {
    const due = writeDate(args.due, "due");
    vtodo.props.push({ name: "DUE", params: due.params, value: due.value });
  }
  if (args.notes !== undefined) vtodo.props.push({ name: "DESCRIPTION", params: {}, value: escapeText(args.notes) });
  if (args.priority !== undefined) vtodo.props.push({ name: "PRIORITY", params: {}, value: String(args.priority) });
  const id = await newObject(store, collectionUrl, calendarRoot(vtodo), uid);
  return reminderOf(id, idOf(await store.ensureHome(), collectionUrl), vtodo);
}

export async function completeReminder(store, id) {
  const item = await store.read(id, "id");
  const vtodo = master(item.root, "VTODO");
  if (vtodo === null) throw new Error(MISSING);
  const now = utcStamp(Date.now());
  setProp(vtodo, "STATUS", "COMPLETED");
  setProp(vtodo, "COMPLETED", now);
  setProp(vtodo, "PERCENT-COMPLETE", "100");
  bump(vtodo);
  await store.write(item.url, item.root, item.etag ?? undefined, "text/calendar");
  return reminderOf(id, id.slice(0, id.lastIndexOf("/") + 1), vtodo);
}
