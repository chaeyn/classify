import { ICLOUD_SERVICES } from "@chaeyn/classify-protocol";
import type { McpToolList } from "../connectors/connectors.js";

export { ICLOUD_SERVICES };

export type ICloudService = (typeof ICLOUD_SERVICES)[number];

const DATE_HELP = "YYYY-MM-DD for a whole day, or an ISO date-time with Z or an offset, like 2026-11-30T09:00:00+09:00.";
const ID_HELP = "An id this connector returned.";
const MAILBOX_HELP = "Mailbox name in the iCloud account of Mail on the Mac. Defaults to INBOX.";
const NONE = { type: "object", properties: {}, additionalProperties: false } as const;
const ID_ONLY = {
  type: "object",
  properties: { id: { type: "string", description: ID_HELP } },
  required: ["id"],
  additionalProperties: false,
} as const;

const ADDRESSES = { type: "array", items: { type: "string" }, description: "Email addresses." } as const;
const COMPOSE = {
  type: "object",
  properties: {
    to: ADDRESSES,
    cc: ADDRESSES,
    bcc: ADDRESSES,
    subject: { type: "string", description: "Defaults to Re: or Fwd: of the original when replying or forwarding." },
    text: { type: "string", description: "Plain text body." },
    reply_to_uid: { type: "integer", minimum: 1, description: "UID of the message this answers." },
    forward_uid: { type: "integer", minimum: 1, description: "UID of the message to forward. Its text goes below yours." },
    original_mailbox: { type: "string", description: MAILBOX_HELP },
  },
  required: ["to", "text"],
  additionalProperties: false,
} as const;

function labelled(types: readonly string[]): unknown {
  return {
    type: "array",
    items: {
      type: "object",
      properties: { value: { type: "string" }, type: { type: "string", enum: types } },
      required: ["value"],
      additionalProperties: false,
    },
    maxItems: 20,
  };
}

function contactProperties(): Record<string, unknown> {
  return {
    first_name: { type: "string" },
    last_name: { type: "string" },
    organization: { type: "string" },
    title: { type: "string" },
    nickname: { type: "string" },
    birthday: { type: "string", description: "YYYY-MM-DD." },
    note: { type: "string", description: "Not supported on this Mac. Leave it out." },
    emails: labelled(["home", "work", "other"]),
    phones: labelled(["home", "work", "mobile", "main", "other"]),
  };
}

interface MacTool extends McpToolList {
  readonly service: ICloudService;
}

function tool(service: ICloudService, name: string, description: string, inputSchema: unknown): MacTool {
  return { service, name, title: "", description, inputSchema };
}

export const MAC_TOOLS: readonly MacTool[] = [
  tool("mail", "icloud_mail_list_mailboxes", "List the mailboxes of the iCloud account in Mail on the Mac. This does not change the mailbox.", NONE),
  tool(
    "mail",
    "icloud_mail_list_messages",
    "List recent messages in a mailbox. since is YYYY-MM-DD. unread limits the list to mail that is not seen. Nothing is marked read.",
    {
      type: "object",
      properties: {
        mailbox: { type: "string", description: MAILBOX_HELP },
        since: { type: "string", description: "Only messages on or after this date, YYYY-MM-DD." },
        unread: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  ),
  tool(
    "mail",
    "icloud_mail_get_message",
    "Read one message: text body and attachment names. Attachment bytes are not returned. The message is not marked read.",
    {
      type: "object",
      properties: {
        mailbox: { type: "string", description: MAILBOX_HELP },
        uid: { type: "integer", minimum: 1 },
      },
      required: ["uid"],
      additionalProperties: false,
    },
  ),
  tool(
    "mail",
    "icloud_mail_mark",
    "Mark one message read or unread, and flag or unflag it. Give read, flagged, or both. Nothing else about the message changes.",
    {
      type: "object",
      properties: {
        mailbox: { type: "string", description: MAILBOX_HELP },
        uid: { type: "integer", minimum: 1 },
        read: { type: "boolean", description: "true marks the message read, false unread." },
        flagged: { type: "boolean", description: "true flags the message, false removes the flag." },
      },
      required: ["uid"],
      additionalProperties: false,
    },
  ),
  tool(
    "mail",
    "icloud_mail_move",
    "Move one message to another mailbox, such as Archive. To delete a message, use icloud_mail_delete instead.",
    {
      type: "object",
      properties: {
        mailbox: { type: "string", description: MAILBOX_HELP },
        uid: { type: "integer", minimum: 1 },
        to: { type: "string", description: "Name of an existing mailbox from icloud_mail_list_mailboxes." },
      },
      required: ["uid", "to"],
      additionalProperties: false,
    },
  ),
  tool(
    "mail",
    "icloud_mail_delete",
    "Delete one message by moving it to Trash. Mail already in Trash is not deleted for good. Name the message to the user first.",
    {
      type: "object",
      properties: { mailbox: { type: "string", description: MAILBOX_HELP }, uid: { type: "integer", minimum: 1 } },
      required: ["uid"],
      additionalProperties: false,
    },
  ),
  tool(
    "mail",
    "icloud_mail_create_draft",
    "Save a message in Drafts without sending it. To reply or forward, give reply_to_uid or forward_uid (and original_mailbox when it is not INBOX); the subject then defaults to Re: or Fwd: of the original.",
    COMPOSE,
  ),
  tool(
    "mail",
    "icloud_mail_send",
    "Send a message through iCloud. The user approves it in a card first. One recipient list per call, at most 20 addresses in all. To reply or forward, give reply_to_uid or forward_uid.",
    COMPOSE,
  ),
  tool("calendar", "icloud_calendar_list_calendars", "List iCloud calendars that hold events. Each has an id for the other calendar tools.", NONE),
  tool(
    "calendar",
    "icloud_calendar_list_events",
    "List or search events between from and to (default: now to 7 days on, at most 366 days). Repeating events come back once per occurrence. query matches the title, location, and notes.",
    {
      type: "object",
      properties: {
        from: { type: "string", description: DATE_HELP },
        to: { type: "string", description: DATE_HELP },
        calendar: { type: "string", description: "A calendar id. Defaults to every calendar." },
        query: { type: "string", description: "Only events whose title, location, or notes contain this text." },
        limit: { type: "integer", minimum: 1, maximum: 250 },
      },
      additionalProperties: false,
    },
  ),
  tool("calendar", "icloud_calendar_get_event", "Read one event: time, place, notes, organizer, attendees, and whether it repeats.", ID_ONLY),
  tool(
    "calendar",
    "icloud_calendar_create_event",
    "Create an event. A connection on this Mac cannot invite attendees; use an app-specific password connection for that.",
    {
      type: "object",
      properties: {
        calendar: { type: "string", description: "A calendar id from icloud_calendar_list_calendars." },
        title: { type: "string" },
        start: { type: "string", description: DATE_HELP },
        end: { type: "string", description: `${DATE_HELP} Defaults to one hour, or one day for a whole-day event.` },
        location: { type: "string" },
        description: { type: "string" },
        attendees: { type: "array", items: { type: "string" }, description: "Not supported on this Mac. Leave it out." },
      },
      required: ["calendar", "title", "start"],
      additionalProperties: false,
    },
  ),
  tool(
    "calendar",
    "icloud_calendar_update_event",
    "Change an event. Only the given fields change. A repeating event changes as a whole series. Attendees cannot be changed on this Mac.",
    {
      type: "object",
      properties: {
        id: { type: "string", description: ID_HELP },
        title: { type: "string" },
        start: { type: "string", description: DATE_HELP },
        end: { type: "string", description: DATE_HELP },
        location: { type: "string" },
        description: { type: "string" },
        attendees: { type: "array", items: { type: "string" }, description: "Not supported on this Mac. Leave it out." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  ),
  tool("calendar", "icloud_calendar_delete_event", "Delete an event. A repeating event is deleted as a whole series. This cannot be undone.", ID_ONLY),
  tool("reminders", "icloud_reminders_list_lists", "List iCloud reminder lists.", NONE),
  tool("reminders", "icloud_reminders_list", "List reminders. status is open (the default), completed, or all. Undated reminders come last.", {
    type: "object",
    properties: {
      list: { type: "string", description: "A list id. Defaults to every list." },
      status: { type: "string", enum: ["open", "completed", "all"] },
      limit: { type: "integer", minimum: 1, maximum: 250 },
    },
    additionalProperties: false,
  }),
  tool("reminders", "icloud_reminders_create", "Create a reminder in a list.", {
    type: "object",
    properties: {
      list: { type: "string", description: "A list id from icloud_reminders_list_lists." },
      title: { type: "string" },
      due: { type: "string", description: DATE_HELP },
      notes: { type: "string" },
      priority: { type: "integer", minimum: 1, maximum: 9, description: "1 is high, 5 medium, 9 low." },
    },
    required: ["list", "title"],
    additionalProperties: false,
  }),
  tool("reminders", "icloud_reminders_complete", "Mark one reminder done.", ID_ONLY),
  tool("contacts", "icloud_contacts_search", "Search iCloud contacts by name, email, phone, nickname, or company.", {
    type: "object",
    properties: {
      query: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 50 },
    },
    required: ["query"],
    additionalProperties: false,
  }),
  tool("contacts", "icloud_contacts_get", "Read one contact: emails, phones, addresses, company, and birthday. Photos are not returned.", ID_ONLY),
  tool("contacts", "icloud_contacts_create", "Add a contact. Give a first name, a last name, or an organization. emails and phones take {value, type}.", {
    type: "object",
    properties: { addressbook: { type: "string", description: "Not used on this Mac. Leave it out." }, ...contactProperties() },
    additionalProperties: false,
  }),
  tool(
    "contacts",
    "icloud_contacts_update",
    "Change a contact. Only the given fields change. emails and phones replace the whole list. An empty string clears a text field. Other details of the contact stay.",
    { type: "object", properties: { id: { type: "string", description: ID_HELP }, ...contactProperties() }, required: ["id"], additionalProperties: false },
  ),
  tool("contacts", "icloud_contacts_delete", "Delete a contact. This cannot be undone from here. Name the contact to the user first.", ID_ONLY),
];

const BY_NAME = new Map(MAC_TOOLS.map((entry) => [entry.name, entry]));

export function macTool(name: string): MacTool | undefined {
  return BY_NAME.get(name);
}

export function macToolList(): McpToolList[] {
  return MAC_TOOLS.map((entry) => ({ name: entry.name, title: entry.title, description: entry.description, inputSchema: entry.inputSchema }));
}
