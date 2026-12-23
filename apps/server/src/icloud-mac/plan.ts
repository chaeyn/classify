import { isPlainObject } from "@chaeyn/classify-protocol";

type When = { readonly date: string } | { readonly ms: number };

type HelperRequest = Readonly<Record<string, unknown>> & { readonly op: string };

export class PlanError extends Error {}

const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

export function planCall(tool: string, raw: unknown, now: number): HelperRequest {
  const args = raw === undefined ? {} : raw;
  if (!isPlainObject(args)) throw new PlanError("arguments must be an object");
  switch (tool) {
    case "icloud_mail_list_mailboxes":
      only(args, []);
      return { op: "mail_mailboxes" };
    case "icloud_mail_list_messages": {
      only(args, ["mailbox", "since", "unread", "limit"]);
      if (args.unread !== undefined && typeof args.unread !== "boolean") throw new PlanError("unread must be a boolean");
      const since = optional(args, "since", 10);
      if (since !== null && !DATE.test(since)) throw new PlanError("since must be a date, YYYY-MM-DD");
      return {
        op: "mail_messages",
        mailbox: mailboxOf(args),
        since: since === null ? null : midnightUtc(since),
        unread: args.unread === true,
        limit: integer(args, "limit", 20, 1, 50),
      };
    }
    case "icloud_mail_get_message":
      only(args, ["mailbox", "uid"]);
      return { op: "mail_get", mailbox: mailboxOf(args), uid: required(integerOrNull(args, "uid", 1, Number.MAX_SAFE_INTEGER), "uid") };
    case "icloud_mail_mark": {
      only(args, ["mailbox", "uid", "read", "flagged"]);
      for (const key of ["read", "flagged"]) {
        if (args[key] !== undefined && typeof args[key] !== "boolean") throw new PlanError(`${key} must be a boolean`);
      }
      if (args.read === undefined && args.flagged === undefined) throw new PlanError("give read, flagged, or both");
      return {
        op: "mail_mark",
        mailbox: mailboxOf(args),
        uid: required(integerOrNull(args, "uid", 1, Number.MAX_SAFE_INTEGER), "uid"),
        read: args.read ?? null,
        flagged: args.flagged ?? null,
      };
    }
    case "icloud_mail_move":
      only(args, ["mailbox", "uid", "to"]);
      return {
        op: "mail_move",
        mailbox: mailboxOf(args),
        uid: required(integerOrNull(args, "uid", 1, Number.MAX_SAFE_INTEGER), "uid"),
        to: oneLine(text(args, "to", 300), "to"),
      };
    case "icloud_mail_delete":
      only(args, ["mailbox", "uid"]);
      return { op: "mail_delete", mailbox: mailboxOf(args), uid: required(integerOrNull(args, "uid", 1, Number.MAX_SAFE_INTEGER), "uid") };
    case "icloud_mail_create_draft":
      return composePlan("mail_draft", args);
    case "icloud_mail_send":
      return composePlan("mail_send", args);
    case "icloud_calendar_list_calendars":
      only(args, []);
      return { op: "calendars", kind: "event" };
    case "icloud_calendar_list_events": {
      only(args, ["from", "to", "calendar", "query", "limit"]);
      const from = args.from === undefined ? now : instant(text(args, "from", 40), "from");
      const to = args.to === undefined ? from + 7 * DAY_MS : instant(text(args, "to", 40), "to");
      if (to <= from) throw new PlanError("to must be after from");
      if (to - from > 366 * DAY_MS) throw new PlanError("the range can be at most 366 days");
      return {
        op: "events",
        from,
        to,
        calendar: optional(args, "calendar", 512),
        query: optional(args, "query", 200),
        limit: integer(args, "limit", 50, 1, 250),
      };
    }
    case "icloud_calendar_get_event":
      only(args, ["id"]);
      return { op: "event", id: text(args, "id", 512) };
    case "icloud_calendar_create_event": {
      only(args, ["calendar", "title", "start", "end", "location", "description", "attendees"]);
      noAttendees(args);
      const start = when(text(args, "start", 40), "start");
      const end = args.end === undefined ? defaultEnd(start) : when(text(args, "end", 40), "end");
      const allDay = sameKind(start, end);
      return {
        op: "create_event",
        calendar: text(args, "calendar", 512),
        title: text(args, "title", 500),
        start,
        end,
        allDay,
        location: optional(args, "location", 500),
        description: optional(args, "description", 8_000),
      };
    }
    case "icloud_calendar_update_event": {
      only(args, ["id", "title", "start", "end", "location", "description", "attendees"]);
      noAttendees(args);
      const start = args.start === undefined ? null : when(text(args, "start", 40), "start");
      const end = args.end === undefined ? null : when(text(args, "end", 40), "end");
      const allDay = start !== null && end !== null ? sameKind(start, end) : start !== null ? "date" in start : null;
      const change = {
        op: "update_event",
        id: text(args, "id", 512),
        title: optional(args, "title", 500),
        start,
        end: end ?? (start !== null && "date" in start ? defaultEnd(start) : null),
        allDay,
        location: optional(args, "location", 500),
        description: optional(args, "description", 8_000),
      };
      if (change.title === null && start === null && end === null && change.location === null && change.description === null) {
        throw new PlanError("give at least one field to change");
      }
      return change;
    }
    case "icloud_calendar_delete_event":
      only(args, ["id"]);
      return { op: "delete_event", id: text(args, "id", 512) };
    case "icloud_reminders_list_lists":
      only(args, []);
      return { op: "calendars", kind: "reminder" };
    case "icloud_reminders_list": {
      only(args, ["list", "status", "limit"]);
      const status = args.status ?? "open";
      if (status !== "open" && status !== "completed" && status !== "all") throw new PlanError("status must be open, completed, or all");
      return { op: "reminders", list: optional(args, "list", 512), status, limit: integer(args, "limit", 50, 1, 250) };
    }
    case "icloud_reminders_create": {
      only(args, ["list", "title", "due", "notes", "priority"]);
      const due = optional(args, "due", 40);
      return {
        op: "create_reminder",
        list: text(args, "list", 512),
        title: text(args, "title", 500),
        due: due === null ? null : when(due, "due"),
        notes: optional(args, "notes", 4_000),
        priority: integerOrNull(args, "priority", 1, 9),
      };
    }
    case "icloud_reminders_complete":
      only(args, ["id"]);
      return { op: "complete_reminder", id: text(args, "id", 512) };
    case "icloud_contacts_search":
      only(args, ["query", "limit"]);
      return { op: "contacts", query: text(args, "query", 200), limit: integer(args, "limit", 20, 1, 50) };
    case "icloud_contacts_get":
      only(args, ["id"]);
      return { op: "contact", id: text(args, "id", 512) };
    case "icloud_contacts_create": {
      only(args, ["addressbook", ...CONTACT_FIELDS]);
      const fields = contactFields(args);
      if ([fields.first_name, fields.last_name, fields.organization].every((item) => item === null || item === "")) {
        throw new PlanError("give a first name, a last name, or an organization");
      }
      return { op: "contact_create", ...fields };
    }
    case "icloud_contacts_update": {
      only(args, ["id", ...CONTACT_FIELDS]);
      const fields = contactFields(args);
      if (Object.values(fields).every((item) => item === null)) throw new PlanError("give at least one field to change");
      return { op: "contact_update", id: text(args, "id", 512), ...fields };
    }
    case "icloud_contacts_delete":
      only(args, ["id"]);
      return { op: "contact_delete", id: text(args, "id", 512) };
    default:
      throw new PlanError("this connection has no tool with that name");
  }
}

const CONTACT_FIELDS = ["first_name", "last_name", "organization", "title", "nickname", "birthday", "note", "emails", "phones"] as const;
const RECIPIENT_CAP = 20;
const EMAIL = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/;
const PHONE = /^[+\d\s().-]{3,40}$/;
const EMAIL_TYPES = ["home", "work", "other"];
const PHONE_TYPES = ["home", "work", "mobile", "main", "other"];

function oneLine(value: string, key: string): string {
  if (value.includes("\n") || value.includes("\r") || value.includes("\0")) throw new PlanError(`${key} must be one line`);
  return value;
}

function addresses(args: Record<string, unknown>, key: string, min: number): string[] {
  const value = args[key];
  if (value === undefined) {
    if (min > 0) throw new PlanError(`${key} is required`);
    return [];
  }
  if (!Array.isArray(value) || value.length > 50) throw new PlanError(`${key} must be a list of at most 50 email addresses`);
  const out: string[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== "string" || item.length > 254 || !EMAIL.test(item)) throw new PlanError(`each address in ${key} must be an email address`);
    if (!out.includes(item.trim())) out.push(item.trim());
  }
  if (out.length < min) throw new PlanError(`${key} is required`);
  return out;
}

function composePlan(op: string, args: Record<string, unknown>): HelperRequest {
  only(args, ["to", "cc", "bcc", "subject", "text", "reply_to_uid", "forward_uid", "original_mailbox"]);
  const to = addresses(args, "to", 1);
  const cc = addresses(args, "cc", 0);
  const bcc = addresses(args, "bcc", 0);
  if (new Set([...to, ...cc, ...bcc].map((item) => item.toLowerCase())).size > RECIPIENT_CAP) {
    throw new PlanError(`a message can go to at most ${String(RECIPIENT_CAP)} addresses`);
  }
  const subject = optional(args, "subject", 500);
  if (subject !== null) oneLine(subject, "subject");
  const reply = integerOrNull(args, "reply_to_uid", 1, Number.MAX_SAFE_INTEGER);
  const forward = integerOrNull(args, "forward_uid", 1, Number.MAX_SAFE_INTEGER);
  if (reply !== null && forward !== null) throw new PlanError("give reply_to_uid or forward_uid, not both");
  if (reply === null && forward === null && subject === null) throw new PlanError("subject is required");
  return {
    op,
    to,
    cc,
    bcc,
    subject,
    text: text(args, "text", 100_000),
    reply_to_uid: reply,
    forward_uid: forward,
    original_mailbox: mailboxOf({ mailbox: args.original_mailbox }),
  };
}

function labelled(args: Record<string, unknown>, key: string, valid: RegExp, types: readonly string[], what: string): unknown[] | null {
  const value = args[key];
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > 20) throw new PlanError(`${key} must be a list of at most 20 items`);
  return (value as unknown[]).map((item) => {
    if (!isPlainObject(item)) throw new PlanError(`each item of ${key} needs a value`);
    only(item, ["value", "type"]);
    const entry = item.value;
    if (typeof entry !== "string" || entry.length > 254 || !valid.test(entry.trim())) throw new PlanError(`each item of ${key} needs ${what} as value`);
    const type = item.type;
    if (type !== undefined && (typeof type !== "string" || !types.includes(type))) throw new PlanError(`type in ${key} must be one of ${types.join(", ")}`);
    return { value: entry.trim(), type: type ?? null };
  });
}

function contactFields(args: Record<string, unknown>): Record<string, unknown> {
  if (args.note !== undefined) {
    throw new PlanError("an iCloud connection on a Mac cannot change a contact's note. Use an app-specific password connection for that.");
  }
  const line = (key: string, max: number): string | null => {
    const value = optional(args, key, max);
    return value === null ? null : oneLine(value, key);
  };
  const birthday = optional(args, "birthday", 10);
  if (birthday !== null && birthday !== "") midnightUtc(birthday);
  return {
    first_name: line("first_name", 200),
    last_name: line("last_name", 200),
    organization: line("organization", 300),
    title: line("title", 300),
    nickname: line("nickname", 200),
    birthday,
    emails: labelled(args, "emails", EMAIL, EMAIL_TYPES, "an email address"),
    phones: labelled(args, "phones", PHONE, PHONE_TYPES, "a phone number"),
  };
}

function only(args: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw new PlanError(`unknown field ${key.slice(0, 40)}`);
  }
}

function text(args: Record<string, unknown>, key: string, max: number): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim().length === 0) throw new PlanError(`${key} is required`);
  if (value.length > max) throw new PlanError(`${key} is too long`);
  return value;
}

function optional(args: Record<string, unknown>, key: string, max: number): string | null {
  if (args[key] === undefined) return null;
  const value = args[key];
  if (typeof value !== "string") throw new PlanError(`${key} must be text`);
  if (value.length > max) throw new PlanError(`${key} is too long`);
  return value;
}

function integerOrNull(args: Record<string, unknown>, key: string, min: number, max: number): number | null {
  const value = args[key];
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new PlanError(`${key} must be a whole number from ${String(min)} to ${String(max)}`);
  }
  return value;
}

function integer(args: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  return integerOrNull(args, key, min, max) ?? fallback;
}

function required<T>(value: T | null, key: string): T {
  if (value === null) throw new PlanError(`${key} is required`);
  return value;
}

function mailboxOf(args: Record<string, unknown>): string {
  return optional(args, "mailbox", 300) ?? "INBOX";
}

function noAttendees(args: Record<string, unknown>): void {
  if (args.attendees !== undefined) {
    throw new PlanError("an iCloud connection on a Mac cannot invite attendees. Use an app-specific password connection for an event with attendees.");
  }
}

function when(value: string, key: string): When {
  if (DATE.test(value)) {
    midnightUtc(value);
    return { date: value };
  }
  return { ms: instant(value, key) };
}

function instant(value: string, key: string): number {
  if (DATE.test(value)) return midnightUtc(value);
  if (!DATE_TIME.test(value)) throw new PlanError(`${key} needs a date, YYYY-MM-DD, or a date-time with Z or an offset`);
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new PlanError(`${key} is not a real date`);
  return ms;
}

function midnightUtc(value: string): number {
  const match = DATE.exec(value);
  if (match === null) throw new PlanError("a date must be YYYY-MM-DD");
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== value) throw new PlanError(`${value} is not a real date`);
  return ms;
}

function defaultEnd(start: When): When {
  if ("date" in start) return { date: new Date(midnightUtc(start.date) + DAY_MS).toISOString().slice(0, 10) };
  return { ms: start.ms + 3_600_000 };
}

function sameKind(start: When, end: When): boolean {
  const allDay = "date" in start;
  if (allDay !== "date" in end) throw new PlanError("start and end must both be dates or both be date-times");
  const startMs = "date" in start ? midnightUtc(start.date) : start.ms;
  const endMs = "date" in end ? midnightUtc(end.date) : end.ms;
  if (endMs <= startMs) throw new PlanError("end must be after start");
  return allDay;
}
