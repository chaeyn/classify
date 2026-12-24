import { mkdtempSync, rmSync } from "node:fs";
import { Script, createContext } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { addConnection, callConnection, readConnection, testConnection, type McpClient } from "../connectors/connectors.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { readDevice, readPrimary, registerPrimary } from "../devices/devices.js";
import { loadCatalog, shippedCatalogRoot } from "../plugins/catalog.js";
import { installPlugin } from "../plugins/install.js";
import { readPlugin } from "../plugins/read.js";
import type { SecretStore } from "../secrets/store.js";
import { createMacICloud, deniedText } from "./device.js";
import { HELPER_SOURCE, OSASCRIPT } from "./helper.js";
import { planCall } from "./plan.js";
import { accessReport, offlineText, waitingText, withMacICloud } from "./route.js";
import { MAC_TOOLS } from "./tools.js";
import { fakeMac, fakeOsascript, jxaOsascript, type Ran } from "./fake-osascript.test-util.js";

const NOW = "2026-11-02T03:04:05.000Z";
const NOW_MS = Date.parse(NOW);
const databases: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("iCloud on a Mac: planning a call", () => {
  it("uses the app-specific password bridge's rules before anything runs on the Mac", () => {
    expect(planCall("icloud_mail_list_messages", {}, NOW_MS)).toEqual({ op: "mail_messages", mailbox: "INBOX", since: null, unread: false, limit: 20 });
    expect(planCall("icloud_mail_list_messages", { since: "2026-11-01", unread: true, limit: 5 }, NOW_MS)).toMatchObject({
      since: Date.UTC(2026, 10, 1),
      unread: true,
      limit: 5,
    });
    expect(planCall("icloud_calendar_list_events", {}, NOW_MS)).toMatchObject({ from: NOW_MS, to: NOW_MS + 7 * 86_400_000, limit: 50 });
    expect(() => planCall("icloud_calendar_list_events", { from: "2026-11-02T09:00:00" }, NOW_MS)).toThrow(/Z or an offset/);
    expect(() => planCall("icloud_calendar_list_events", { from: "2026-01-01", to: "2027-06-01" }, NOW_MS)).toThrow(/366 days/);
    expect(() => planCall("icloud_mail_list_messages", { folder: "x" }, NOW_MS)).toThrow(/unknown field folder/);
    expect(() => planCall("icloud_mail_list_messages", { limit: 51 }, NOW_MS)).toThrow(/limit/);
    expect(() => planCall("icloud_reminders_list", { status: "late" }, NOW_MS)).toThrow(/status/);
    expect(() => planCall("icloud_contacts_search", {}, NOW_MS)).toThrow(/query is required/);
    expect(() => planCall("icloud_notes_list", {}, NOW_MS)).toThrow(/no tool/);
  });

  it("keeps a whole-day event in the Mac's own days and refuses attendees", () => {
    expect(planCall("icloud_calendar_create_event", { calendar: "cal-1", title: "Trip", start: "2026-12-01" }, NOW_MS)).toEqual({
      op: "create_event",
      calendar: "cal-1",
      title: "Trip",
      start: { date: "2026-12-01" },
      end: { date: "2026-12-02" },
      allDay: true,
      location: null,
      description: null,
    });
    expect(planCall("icloud_calendar_create_event", { calendar: "cal-1", title: "Call", start: "2026-12-01T09:00:00+09:00" }, NOW_MS)).toMatchObject({
      start: { ms: Date.parse("2026-12-01T00:00:00Z") },
      end: { ms: Date.parse("2026-12-01T01:00:00Z") },
      allDay: false,
    });
    expect(() =>
      planCall("icloud_calendar_create_event", { calendar: "cal-1", title: "Call", start: "2026-12-01", end: "2026-12-01T10:00:00Z" }, NOW_MS),
    ).toThrow(/both be dates/);
    expect(() =>
      planCall("icloud_calendar_create_event", { calendar: "cal-1", title: "Call", start: "2026-12-01", attendees: ["test@example.com"] }, NOW_MS),
    ).toThrow(/app-specific password/);
    expect(() => planCall("icloud_calendar_update_event", { id: "e1" }, NOW_MS)).toThrow(/at least one field/);
    expect(() => planCall("icloud_calendar_create_event", { calendar: "c", title: "t", start: "2026-02-30" }, NOW_MS)).toThrow(/not a real date/);
  });
});

describe("iCloud on a Mac: planning Mail and Contacts writes", () => {
  it("plans mark, move, and delete with the rules of the bridge", () => {
    expect(planCall("icloud_mail_mark", { uid: 7, read: true }, NOW_MS)).toEqual({ op: "mail_mark", mailbox: "INBOX", uid: 7, read: true, flagged: null });
    expect(planCall("icloud_mail_move", { uid: 7, mailbox: "Archive", to: "Done" }, NOW_MS)).toEqual({ op: "mail_move", mailbox: "Archive", uid: 7, to: "Done" });
    expect(planCall("icloud_mail_delete", { uid: 7 }, NOW_MS)).toEqual({ op: "mail_delete", mailbox: "INBOX", uid: 7 });
    expect(() => planCall("icloud_mail_mark", { uid: 7 }, NOW_MS)).toThrow(/read, flagged, or both/);
    expect(() => planCall("icloud_mail_mark", { uid: 7, read: "yes" }, NOW_MS)).toThrow(/boolean/);
    expect(() => planCall("icloud_mail_mark", { uid: 7, read: true, expunge: true }, NOW_MS)).toThrow(/unknown field expunge/);
    expect(() => planCall("icloud_mail_move", { uid: 7 }, NOW_MS)).toThrow(/to is required/);
    expect(() => planCall("icloud_mail_delete", { uid: 0 }, NOW_MS)).toThrow(/uid/);
  });

  it("plans a draft and a send with a recipient cap, one-line subjects, and reply or forward", () => {
    expect(planCall("icloud_mail_send", { to: ["a@example.com", "a@example.com"], cc: ["b@example.com"], subject: "Hi", text: "Body" }, NOW_MS)).toEqual({
      op: "mail_send",
      to: ["a@example.com"],
      cc: ["b@example.com"],
      bcc: [],
      subject: "Hi",
      text: "Body",
      reply_to_uid: null,
      forward_uid: null,
      original_mailbox: "INBOX",
    });
    expect(planCall("icloud_mail_create_draft", { to: ["a@example.com"], text: "Body", reply_to_uid: 9 }, NOW_MS)).toMatchObject({
      op: "mail_draft",
      subject: null,
      reply_to_uid: 9,
    });
    const many = Array.from({ length: 21 }, (_, index) => `p${String(index)}@example.com`);
    expect(() => planCall("icloud_mail_send", { to: many, subject: "Hi", text: "Body" }, NOW_MS)).toThrow(/at most 20/);
    expect(() => planCall("icloud_mail_send", { to: ["a@example.com"], subject: "Hi\r\nBcc: x@example.com", text: "Body" }, NOW_MS)).toThrow(/one line/);
    expect(() => planCall("icloud_mail_send", { to: ["not an address"], subject: "Hi", text: "Body" }, NOW_MS)).toThrow(/email address/);
    expect(() => planCall("icloud_mail_send", { to: ["a@example.com"], text: "Body" }, NOW_MS)).toThrow(/subject is required/);
    expect(() => planCall("icloud_mail_send", { to: ["a@example.com"], text: "Body", reply_to_uid: 1, forward_uid: 2 }, NOW_MS)).toThrow(/not both/);
    expect(() => planCall("icloud_mail_send", { subject: "Hi", text: "Body" }, NOW_MS)).toThrow(/to is required/);
  });

  it("plans contact writes and refuses a note, which macOS needs an entitlement for", () => {
    expect(
      planCall("icloud_contacts_create", { first_name: "Test", last_name: "Person", emails: [{ value: "test@example.com", type: "work" }], birthday: "1990-02-03" }, NOW_MS),
    ).toMatchObject({
      op: "contact_create",
      first_name: "Test",
      last_name: "Person",
      organization: null,
      birthday: "1990-02-03",
      emails: [{ value: "test@example.com", type: "work" }],
      phones: null,
    });
    expect(planCall("icloud_contacts_update", { id: "c1", title: "" }, NOW_MS)).toMatchObject({ op: "contact_update", id: "c1", title: "" });
    expect(planCall("icloud_contacts_delete", { id: "c1" }, NOW_MS)).toEqual({ op: "contact_delete", id: "c1" });
    expect(() => planCall("icloud_contacts_create", { first_name: "Test", note: "x" }, NOW_MS)).toThrow(/note/);
    expect(() => planCall("icloud_contacts_create", { emails: [{ value: "test@example.com" }] }, NOW_MS)).toThrow(/first name/);
    expect(() => planCall("icloud_contacts_update", { id: "c1" }, NOW_MS)).toThrow(/at least one field/);
    expect(() => planCall("icloud_contacts_create", { first_name: "T", phones: [{ value: "abc" }] }, NOW_MS)).toThrow(/phone number/);
    expect(() => planCall("icloud_contacts_create", { first_name: "T", emails: [{ value: "t@example.com", type: "fax" }] }, NOW_MS)).toThrow(/type/);
    expect(() => planCall("icloud_contacts_create", { first_name: "T", birthday: "1990-02-30" }, NOW_MS)).toThrow(/not a real date/);
  });
});

describe("iCloud on a Mac: running the writes in a fake JXA bridge", () => {
  it("marks, moves, and deletes mail on the iCloud account, and refuses Trash as a move target", () => {
    const mail = fakeMail();
    expect(runHelper(mail, { op: "mail_mark", mailbox: "INBOX", uid: 7, read: true, flagged: false })).toEqual({
      ok: true,
      result: { mailbox: "INBOX", uid: 7, subject: "Plan", read: true, flagged: false },
    });
    expect(mail.messages.get(7)).toMatchObject({ readStatus: true, flaggedStatus: false });
    expect(runHelper(mail, { op: "mail_move", mailbox: "INBOX", uid: 7, to: "Archive" })).toEqual({
      ok: true,
      result: { moved: 7, subject: "Plan", from: "INBOX", to: "Archive" },
    });
    expect(mail.calls).toEqual(["move 7 Archive"]);
    expect(runHelper(mail, { op: "mail_move", mailbox: "INBOX", uid: 7, to: "Deleted Messages" })).toEqual({
      ok: false,
      error: "Use icloud_mail_delete to move a message to Trash.",
    });
    expect(runHelper(mail, { op: "mail_move", mailbox: "INBOX", uid: 7, to: "INBOX" })).toMatchObject({ ok: false });
    expect(runHelper(mail, { op: "mail_move", mailbox: "INBOX", uid: 7, to: "Nowhere" })).toMatchObject({ ok: false });
    expect(runHelper(mail, { op: "mail_delete", mailbox: "INBOX", uid: 7 })).toEqual({ ok: true, result: { deleted: 7, subject: "Plan", from: "Test Sender" } });
    expect(mail.calls).toEqual(["move 7 Archive", "delete 7"]);
    const refused = runHelper(mail, { op: "mail_delete", mailbox: "Deleted Messages", uid: 7 }) as { ok: boolean; error: string };
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("already in Trash");
    expect(mail.calls).toEqual(["move 7 Archive", "delete 7"]);
  });

  it("saves a draft, and sends only through the send op, with the recipients of the call", () => {
    const mail = fakeMail();
    const base = { to: ["a@example.com"], cc: ["b@example.com"], bcc: ["c@example.com"], subject: "Hello", text: "Body", reply_to_uid: null, forward_uid: null, original_mailbox: "INBOX" };
    expect(runHelper(mail, { op: "mail_draft", ...base })).toEqual({ ok: true, result: { drafted: true, to: ["a@example.com"], subject: "Hello" } });
    expect(mail.calls).toEqual(["save"]);
    expect(mail.outgoing[0]).toMatchObject({ sender: "test@example.com", to: ["a@example.com"], cc: ["b@example.com"], bcc: ["c@example.com"], subject: "Hello" });
    expect(runHelper(mail, { op: "mail_send", ...base })).toEqual({
      ok: true,
      result: { sent: true, to: ["a@example.com"], cc: ["b@example.com"], bccCount: 1, subject: "Hello" },
    });
    expect(mail.calls).toEqual(["save", "send"]);
    const reply = runHelper(mail, { op: "mail_draft", ...base, subject: null, reply_to_uid: 7 });
    expect(reply).toEqual({ ok: true, result: { drafted: true, to: ["a@example.com"], subject: "Re: Plan" } });
    expect(mail.outgoing[2]).toMatchObject({ content: "Body\n\nQuoted original", to: ["a@example.com"], cc: ["b@example.com"] });
  });

  it("creates, changes, and deletes a contact through a save request in the iCloud container", () => {
    const people = fakeContacts();
    const created = runHelper(people, { op: "contact_create", first_name: "Test", last_name: "Person", organization: null, title: null, nickname: null, birthday: null, emails: [{ value: "test@example.com", type: "work" }], phones: null });
    expect(created).toMatchObject({ ok: true, result: { name: "Test Person", emails: [{ label: "work", value: "test@example.com" }] } });
    expect(people.requests).toEqual([{ add: "container-icloud" }]);
    const changed = runHelper(people, { op: "contact_update", id: "c1", first_name: null, last_name: null, organization: "Example Org", title: "", nickname: null, birthday: null, emails: null, phones: [{ value: "+1 555 0100", type: "mobile" }] });
    expect(changed).toMatchObject({ ok: true, result: { id: "c1", organization: "Example Org", phones: [{ value: "+1 555 0100" }] } });
    expect(people.requests.at(-1)).toEqual({ update: "c1" });
    expect(runHelper(people, { op: "contact_delete", id: "c1" })).toEqual({ ok: true, result: { deleted: "c1", name: "Test Existing" } });
    expect(people.requests.at(-1)).toEqual({ delete: "c1" });
    expect(runHelper(people, { op: "contact_delete", id: "missing" })).toEqual({ ok: false, error: "No iCloud contact has that id." });
  });
});

describe("iCloud on a Mac: the helper", () => {
  it("runs osascript with the request on stdin, never in the process arguments", async () => {
    const ran: Ran[] = [];
    const mac = createMacICloud({ platform: "darwin", run: fakeOsascript(ran), now: () => new Date(NOW) });
    const result = await mac.call("icloud_contacts_search", { query: "Test Person" });
    expect(result).toEqual({ ok: true, text: JSON.stringify({ op: "contacts" }) });
    expect(ran).toEqual([{ command: OSASCRIPT, args: ["-l", "JavaScript"], request: { op: "contacts", query: "Test Person", limit: 20 } }]);
    expect(JSON.stringify(ran[0]?.args)).not.toContain("Test Person");
  });

  it("does not start osascript for a call it refuses", async () => {
    const ran: Ran[] = [];
    const mac = createMacICloud({ platform: "darwin", run: fakeOsascript(ran) });
    expect(await mac.call("icloud_calendar_list_events", { from: "2026-11-02T09:00:00" })).toMatchObject({ ok: false });
    expect(await mac.call("icloud_drive_list", {})).toEqual({ ok: false, text: "This connection has no tool with that name." });
    expect(ran).toEqual([]);
  });

  it("names the service macOS refused and where to change it", async () => {
    const ran: Ran[] = [];
    const mac = createMacICloud({
      platform: "darwin",
      run: fakeOsascript(ran, {
        contacts: { ok: false, denied: "contacts", state: "denied" },
        mail_mailboxes: { ok: false, denied: "mail", state: "denied" },
        calendars: { ok: false, missing: "calendar" },
      }),
    });
    expect(await mac.call("icloud_contacts_search", { query: "x" })).toEqual({
      ok: false,
      text: "Contacts is not allowed for Classify on this Mac. To change it, open System Settings → Privacy & Security → Contacts, and turn on Classify.",
    });
    const mail = await mac.call("icloud_mail_list_mailboxes", {});
    expect(mail.text).toContain("Privacy & Security → Automation");
    expect((await mac.call("icloud_calendar_list_calendars", {})).text).toContain("has no iCloud Calendar");
    expect(deniedText("calendar", "denied")).toContain("Privacy & Security → Calendars");
    expect(deniedText("reminders", "restricted")).toContain("restricted");
  });

  it("refuses on a device that is not a Mac", async () => {
    const ran: Ran[] = [];
    const mac = createMacICloud({ platform: "linux", run: fakeOsascript(ran) });
    await expect(mac.access(true)).rejects.toThrow(/needs macOS/);
    await expect(mac.call("icloud_calendar_list_calendars", {})).rejects.toThrow(/needs macOS/);
    expect(ran).toEqual([]);
  });

  it("is JavaScript for Automation that compiles and never uses make", () => {
    expect(HELPER_SOURCE).toContain('ObjC.import("EventKit")');
    expect(HELPER_SOURCE).toContain('ObjC.import("Contacts")');
    expect(HELPER_SOURCE).toContain("JSON.stringify(main(REQUEST))");
    expect(HELPER_SOURCE).not.toContain("make(");
    expect(() => new Script(HELPER_SOURCE)).not.toThrow();
  });
});

describe("iCloud on a Mac: the macOS prompts", () => {
  it("returns as soon as a status turns granted, though the EventKit completion never runs", async () => {
    const ran: Ran[] = [];
    const mac = fakeMac({ answerAfterMs: 60, answer: 3 });
    const logs: { event: string; fields: Readonly<Record<string, string | number>> }[] = [];
    const local = createMacICloud({
      platform: "darwin",
      run: jxaOsascript(ran, mac),
      log: (_level, event, fields) => {
        logs.push({ event, fields });
      },
    });
    const waits: string[] = [];
    const started = Date.now();
    const access = await local.access(true, (service) => {
      waits.push(service);
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(access).toEqual({ calendar: "granted", reminders: "granted", contacts: "granted", mail: "granted" });
    expect(mac.asked).toEqual(["calendar", "reminders", "contacts"]);
    expect(mac.completions).toEqual([]);
    expect(waits).toEqual(["calendar", "reminders", "contacts", "mail"]);
    expect(ran.map((entry) => entry.request.op)).toEqual(["access", "ask", "ask", "ask", "ask"]);
    const prompts = logs.filter((entry) => entry.event === "icloud-prompt").map((entry) => entry.fields);
    expect(prompts.map((fields) => [fields.service, fields.state])).toEqual([
      ["calendar", "granted"],
      ["reminders", "granted"],
      ["contacts", "granted"],
      ["mail", "granted"],
    ]);
    expect(prompts.every((fields) => typeof fields.ms === "number" && fields.ms < 1000)).toBe(true);
    expect(logs.filter((entry) => entry.event === "icloud-helper").map((entry) => entry.fields.op)).toEqual(["access", "ask", "ask", "ask", "ask"]);
  });

  it("reports a refusal, asks nothing that is already answered, and stops waiting at the limit", async () => {
    const denied = fakeMac({ answerAfterMs: 0, answer: 2 });
    expect(await createMacICloud({ platform: "darwin", run: jxaOsascript([], denied) }).access(true)).toMatchObject({
      calendar: "denied",
      reminders: "denied",
      contacts: "denied",
    });
    expect(denied.asked).toEqual(["calendar", "reminders", "contacts"]);

    const silent = fakeMac({ answerAfterMs: Number.POSITIVE_INFINITY, answer: 3 });
    const started = Date.now();
    const unanswered = await createMacICloud({ platform: "darwin", run: jxaOsascript([], silent), promptSeconds: 0.1 }).access(true);
    expect(unanswered).toMatchObject({ calendar: "not_determined", reminders: "not_determined", contacts: "not_determined" });
    expect(Date.now() - started).toBeLessThan(2000);

    const ran: Ran[] = [];
    const quiet = await createMacICloud({ platform: "darwin", run: jxaOsascript(ran, fakeMac({ answerAfterMs: 0, answer: 3 })) }).access(false);
    expect(quiet).toEqual({ calendar: "not_determined", reminders: "not_determined", contacts: "not_determined", mail: "unknown" });
    expect(ran.map((entry) => entry.request)).toEqual([{ op: "access" }]);
  });

  it("still ends a Contacts wait when its completion runs", async () => {
    const mac = fakeMac({ answerAfterMs: 0, answer: 3, completes: true });
    const access = await createMacICloud({ platform: "darwin", run: jxaOsascript([], mac) }).access(true);
    expect(access.contacts).toBe("granted");
    expect(mac.completions).toEqual(["calendar", "reminders", "contacts"]);
  });

  it("shows the prompt it waits for in the connection detail while the test runs", async () => {
    const db = open();
    registerPrimary(db, NOW);
    installPlugin(db, tempDir(), { key: "k-icloud", catalog: "icloud" }, NOW, "local");
    const secrets = memorySecrets();
    await addConnection(db, secrets, { id: "icloud-mac-here", connector: "icloud-mac", label: "this-mac", fields: [{ field: "mac", value: readPrimary(db) ?? "" }] }, NOW);
    const name = readDevice(db, readPrimary(db) ?? "")?.name ?? "";
    const ran: Ran[] = [];
    const answers = fakeOsascript(ran, { access: { ok: true, result: { calendar: "not_determined", reminders: "granted", contacts: "granted", mail: "unknown" } } });
    const held: { release?: () => void } = {};
    const run: typeof answers = (command, args, stdin) => {
      if (!(stdin ?? "").includes('"service":"calendar"')) return answers(command, args, stdin);
      return new Promise((resolve) => {
        held.release = () => {
          resolve(answers(command, args, stdin));
        };
      });
    };
    const mcp = withMacICloud(refusingClient(), { db: () => db, asks: () => null, local: createMacICloud({ platform: "darwin", run }) });
    const testing = testConnection(db, secrets, mcp, "icloud-mac-here", NOW);
    await until(() => held.release !== undefined);
    expect(readConnection(db, "icloud-mac-here")).toMatchObject({ state: "loading", detail: waitingText(name, "calendar") });
    expect(waitingText(name, "calendar")).toBe(`Waiting for the Calendar prompt on ${name}. Answer it on that Mac.`);
    expect(waitingText(name, "mail")).toContain("the prompt to let Classify control Mail");
    held.release?.();
    expect(await testing).toEqual({ outcome: "ok", tools: MAC_TOOLS.length });
    expect(readConnection(db, "icloud-mac-here")).toMatchObject({ state: "connected", detail: null });
  });
});

describe("iCloud on a Mac: the catalog", () => {
  it("has the tools and effects of the app-specific password connector, and one plain Mac field", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const entry = loadCatalog(root).find((item) => item.id === "icloud");
    if (entry === undefined) throw new Error("missing icloud");
    const manifest = readPlugin(entry.dir);
    const password = manifest.connectors.find((item) => item.id === "icloud");
    const mac = manifest.connectors.find((item) => item.id === "icloud-mac");
    if (password === undefined || mac === undefined) throw new Error("missing connector");
    const effects = (rules: typeof mac.toolRules) => Object.fromEntries(rules.map((rule) => [rule.name, rule.effect]));
    expect(effects(mac.toolRules)).toEqual(effects(password.toolRules));
    expect(MAC_TOOLS.map((tool) => tool.name).sort()).toEqual(password.toolRules.map((rule) => rule.name).sort());
    expect(mac.auth).toBe("key");
    expect(mac.keyFields).toEqual([{ id: "mac", label: "Mac", where: "env", name: "ICLOUD_MAC_DEVICE", secret: false }]);
    expect(mac.guidelines).toContain("System Settings → Privacy & Security");
    expect(mac.guidelines).toContain("app-specific password");
  });
});

describe("iCloud on a Mac: the primary is the Mac", () => {
  it("tests and calls on this machine, and reports each service macOS refused", async () => {
    const db = open();
    registerPrimary(db, NOW);
    const primary = readPrimary(db);
    if (primary === null) throw new Error("no primary");
    installPlugin(db, tempDir(), { key: "k-icloud", catalog: "icloud" }, NOW, "local");
    const secrets = memorySecrets();
    await addConnection(db, secrets, { id: "icloud-mac-here", connector: "icloud-mac", label: "this-mac", fields: [{ field: "mac", value: primary }] }, NOW);
    const ran: Ran[] = [];
    const local = createMacICloud({
      platform: "darwin",
      run: fakeOsascript(ran, {
        access: { ok: true, result: { calendar: "granted", reminders: "granted", contacts: "denied", mail: "granted" } },
        contacts: { ok: false, denied: "contacts", state: "denied" },
      }),
    });
    const inner = refusingClient();
    const mcp = withMacICloud(inner, { db: () => db, asks: () => null, local });
    expect(await testConnection(db, secrets, mcp, "icloud-mac-here", NOW)).toEqual({ outcome: "ok", tools: MAC_TOOLS.length });
    const stored = readConnection(db, "icloud-mac-here");
    expect(stored?.state).toBe("connected");
    expect(stored?.detail).toContain("Calendar allowed, Reminders allowed, Contacts denied, Mail allowed.");
    expect(stored?.detail).toContain("To allow Contacts, open System Settings → Privacy & Security → Contacts, and turn on Classify.");
    expect(ran.slice(0, 2).map((entry) => entry.request)).toEqual([{ op: "access" }, { op: "ask", service: "mail", seconds: 120 }]);
    const effects = Object.fromEntries((stored?.tools ?? []).map((tool) => [tool.name, tool.effect]));
    expect(effects.icloud_calendar_delete_event).toBe("irreversible");
    expect(effects.icloud_reminders_create).toBe("write");

    const listed = await callConnection(db, secrets, mcp, "icloud-mac-here", "icloud_calendar_list_calendars", {}, NOW);
    expect(listed).toEqual({ ok: true, result: { content: [{ type: "text", text: JSON.stringify({ op: "calendars" }) }] } });
    const denied = await callConnection(db, secrets, mcp, "icloud-mac-here", "icloud_contacts_search", { query: "x" }, NOW);
    expect(denied).toMatchObject({ ok: true, result: { isError: true } });
    expect(JSON.stringify(denied)).toContain("Privacy & Security → Contacts");
    expect(readConnection(db, "icloud-mac-here")?.state).toBe("connected");
    expect(inner.calls).toEqual([]);
  });

  it("needs permission when macOS allowed no service", async () => {
    const db = open();
    registerPrimary(db, NOW);
    installPlugin(db, tempDir(), { key: "k-icloud", catalog: "icloud" }, NOW, "local");
    const secrets = memorySecrets();
    await addConnection(db, secrets, { id: "icloud-mac-here", connector: "icloud-mac", label: "this-mac", fields: [{ field: "mac", value: readPrimary(db) ?? "" }] }, NOW);
    const none = { ok: true, result: { calendar: "denied", reminders: "denied", contacts: "denied", mail: "denied" } };
    const mcp = withMacICloud(refusingClient(), { db: () => db, asks: () => null, local: createMacICloud({ platform: "darwin", run: fakeOsascript([], { access: none }) }) });
    const outcome = await testConnection(db, secrets, mcp, "icloud-mac-here", NOW);
    expect(outcome.outcome).toBe("failed");
    expect(readConnection(db, "icloud-mac-here")?.state).toBe("needs_permission");
    expect(readConnection(db, "icloud-mac-here")?.lastError).toContain("Privacy & Security → Automation");
  });

  it("says when the server is not a Mac", async () => {
    const db = open();
    registerPrimary(db, NOW);
    installPlugin(db, tempDir(), { key: "k-icloud", catalog: "icloud" }, NOW, "local");
    const secrets = memorySecrets();
    await addConnection(db, secrets, { id: "icloud-mac-here", connector: "icloud-mac", label: "this-mac", fields: [{ field: "mac", value: readPrimary(db) ?? "" }] }, NOW);
    const mcp = withMacICloud(refusingClient(), { db: () => db, asks: () => null, local: null });
    const outcome = await testConnection(db, secrets, mcp, "icloud-mac-here", NOW);
    expect(outcome).toMatchObject({ outcome: "failed" });
    expect(JSON.stringify(outcome)).toContain("is not a Mac");
  });
});

describe("iCloud on a Mac: words", () => {
  it("reports what each service allows, and nothing when all is well", () => {
    expect(accessReport("test-mac", { calendar: "granted", reminders: "granted", contacts: "granted", mail: "granted" })).toBeNull();
    const report = accessReport("test-mac", { calendar: "granted", reminders: "not_determined", contacts: "denied", mail: "no_account" });
    expect(report).toContain("On test-mac: Calendar allowed, Reminders not answered, Contacts denied, Mail has no iCloud account.");
    expect(report).toContain("Answer the macOS prompt");
    expect(offlineText("test-mac")).toContain("test-mac is offline");
    expect(offlineText("test-mac")).toContain("app-specific password");
  });
});

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function refusingClient(): McpClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listTools() {
      calls.push("listTools");
      return Promise.resolve({ ok: false, error: "the inner client was used", kind: "error" });
    },
    callTool(input) {
      calls.push(input.name);
      return Promise.resolve({ ok: false, error: "the inner client was used", kind: "error" });
    },
  };
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-icloud-mac-"));
  directories.push(dir);
  return dir;
}

function memorySecrets(): SecretStore {
  const values = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put(id, value) {
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(values.get(id) ?? null),
    delete(id) {
      values.delete(id);
      return Promise.resolve();
    },
  } as SecretStore;
}

interface Fake {
  readonly globals: Record<string, unknown>;
}

function nsList(items: readonly unknown[]): { count: number; objectAtIndex: (index: number) => unknown } {
  return { count: items.length, objectAtIndex: (index) => items[index] };
}

function runHelper(fake: Fake, request: Record<string, unknown>): unknown {
  const context = createContext({ ObjC: { import: () => undefined, unwrap: (value: unknown) => value }, ...fake.globals });
  const output = new Script(`var REQUEST = ${JSON.stringify(request)};\n${HELPER_SOURCE}`).runInContext(context) as string;
  return JSON.parse(output) as unknown;
}

interface FakeMail extends Fake {
  readonly calls: string[];
  readonly messages: Map<number, Record<string, unknown>>;
  readonly outgoing: Record<string, unknown>[];
}

function fakeMail(): FakeMail {
  const calls: string[] = [];
  const outgoing: Record<string, unknown>[] = [];
  const messages = new Map<number, Record<string, unknown>>([[7, { uid: 7, readStatus: false, flaggedStatus: false }]]);
  const recipients = (target: string[]): unknown =>
    Object.assign(() => target.map((address) => ({ address, owner: target })), { push: (item: { address: string }) => target.push(item.address) });
  const outgoingMessage = (subject: string, content: string, seed: { to: string[]; cc: string[] }): Record<string, unknown> => {
    const sheet: Record<string, unknown> = { subject, content, to: [...seed.to], cc: [...seed.cc], bcc: [] as string[] };
    const message: Record<string, unknown> = {
      toRecipients: recipients(sheet.to as string[]),
      ccRecipients: recipients(sheet.cc as string[]),
      bccRecipients: recipients(sheet.bcc as string[]),
      save: () => calls.push("save"),
      send: () => calls.push("send"),
    };
    for (const key of ["subject", "content"]) {
      Object.defineProperty(message, key, {
        get: () => () => sheet[key],
        set: (value: string) => {
          sheet[key] = value;
        },
      });
    }
    Object.defineProperty(message, "sender", { get: () => sheet.sender, set: (value: string) => { sheet.sender = value; } });
    outgoing.push(sheet);
    return message;
  };
  const box = (name: string): unknown => ({
    name: () => name,
    messages: {
      byId: (uid: number) => {
        const state = messages.get(uid);
        return {
          ...state,
          subject: () => "Plan",
          sender: () => "Test Sender",
          reply: () => outgoingMessage("Re: Plan", "Quoted original", { to: ["old@example.com"], cc: [] }),
          forward: () => outgoingMessage("Fwd: Plan", "Quoted original", { to: [], cc: [] }),
          set readStatus(value: boolean) { if (state !== undefined) state.readStatus = value; },
          set flaggedStatus(value: boolean) { if (state !== undefined) state.flaggedStatus = value; },
          uid,
        };
      },
    },
  });
  const known = new Set(["INBOX", "Archive", "Deleted Messages"]);
  const account = {
    accountType: () => "iCloud",
    emailAddresses: () => ["test@example.com"],
    mailboxes: {
      byName: (name: string) => (known.has(name) ? box(name) : { name: () => { throw new Error("no mailbox"); }, messages: {} }),
    },
  };
  const mail = {
    accounts: () => [account],
    move: (message: { uid: number }, options: { to: { name: () => string } }) => calls.push(`move ${String(message.uid)} ${options.to.name()}`),
    delete: (item: { uid?: number; address?: string; owner?: string[] }) => {
      if (item.owner !== undefined) item.owner.splice(item.owner.indexOf(String(item.address)), 1);
      else calls.push(`delete ${String(item.uid)}`);
    },
    OutgoingMessage: (props: { subject: string; content: string }) => outgoingMessage(props.subject, props.content, { to: [], cc: [] }),
    ToRecipient: (props: { address: string }) => props,
    CcRecipient: (props: { address: string }) => props,
    BccRecipient: (props: { address: string }) => props,
    outgoingMessages: { push: () => undefined },
  };
  return { calls, messages, outgoing, globals: { $: Object.assign(() => undefined, {}), Application: () => mail } };
}

interface FakeContacts extends Fake {
  readonly requests: Record<string, string>[];
}

function fakeContacts(): FakeContacts {
  const requests: Record<string, string>[] = [];
  const existing = {
    identifier: "c1",
    givenName: "Test",
    middleName: "",
    familyName: "Existing",
    nickname: "",
    organizationName: "",
    jobTitle: "Boss",
    emailAddresses: nsList([]),
    phoneNumbers: nsList([]),
    postalAddresses: nsList([]),
    birthday: null,
  };
  const copy = (source: Record<string, unknown>): Record<string, unknown> => ({ ...source, mutableCopy: undefined });
  const labelled = (items: unknown): unknown => nsList(Array.isArray(items) ? items : []);
  const wrap = (record: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...record };
    out.mutableCopy = copy(record);
    return out;
  };
  const store = {
    containersMatchingPredicateError: () => nsList([{ type: 3, name: "iCloud", identifier: "container-icloud" }]),
    unifiedContactsMatchingPredicateKeysToFetchError: () => nsList([wrap(existing)]),
    executeSaveRequestError: () => true,
  };
  const bridge = {
    CNContactStore: { authorizationStatusForEntityType: () => 3, alloc: { init: store } },
    CNContact: { predicateForContactsInContainerWithIdentifier: (id: string) => id },
    CNMutableContact: { alloc: { get init() { return { identifier: "new-1", postalAddresses: nsList([]), phoneNumbers: nsList([]), emailAddresses: nsList([]) }; } } },
    CNSaveRequest: {
      alloc: {
        get init() {
          return {
            addContactToContainerWithIdentifier: (_contact: unknown, container: string) => requests.push({ add: container }),
            updateContact: (contact: { identifier: string }) => requests.push({ update: contact.identifier }),
            deleteContact: (contact: { identifier: string }) => requests.push({ delete: contact.identifier }),
          };
        },
      },
    },
    CNLabeledValue: {
      labeledValueWithLabelValue: (label: string, value: unknown) => ({ label, value }),
      localizedStringForLabel: (label: string) => label,
    },
    CNPhoneNumber: { phoneNumberWithStringValue: (value: string) => ({ stringValue: value }) },
    CNLabelHome: "home",
    CNLabelWork: "work",
    CNLabelOther: "other",
    CNLabelPhoneNumberMobile: "mobile",
    CNLabelPhoneNumberMain: "main",
    NSDateComponents: { alloc: { get init() { return {}; } } },
  };
  void labelled;
  const dollar = Object.assign((value?: unknown) => (Array.isArray(value) ? nsList(value) : undefined), bridge);
  return { requests, globals: { $: dollar } };
}
