import type { CommandRunner } from "../desktop/runner.js";
import { MethodError } from "../protocol/errors.js";
import type { ICloudService } from "./tools.js";

export const OSASCRIPT = "/usr/bin/osascript";

export type HelperAnswer =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly denied: ICloudService; readonly state: string }
  | { readonly ok: false; readonly missing: ICloudService }
  | { readonly ok: false; readonly error: string };

export async function runHelper(run: CommandRunner, request: Readonly<Record<string, unknown>>): Promise<HelperAnswer> {
  const script = `var REQUEST = ${JSON.stringify(request)};\n${HELPER_SOURCE}`;
  let output: Awaited<ReturnType<CommandRunner>>;
  try {
    output = await run(OSASCRIPT, ["-l", "JavaScript"], script);
  } catch {
    throw new MethodError("unavailable", "osascript did not start on this Mac.");
  }
  const line = output.stdout.trim().split("\n").at(-1) ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new MethodError("internal", "The iCloud helper on this Mac did not answer.");
  }
  if (typeof parsed !== "object" || parsed === null || typeof (parsed as { ok?: unknown }).ok !== "boolean") {
    throw new MethodError("internal", "The iCloud helper on this Mac did not answer.");
  }
  return parsed as HelperAnswer;
}

export const HELPER_SOURCE = String.raw`
ObjC.import("Foundation");
ObjC.import("EventKit");
ObjC.import("Contacts");

function nil(v) { return v === undefined || v === null || (typeof v.isNil === "function" && v.isNil()); }
function str(v) { if (nil(v)) return null; var x = ObjC.unwrap(v); return typeof x === "string" ? x : null; }
function list(v) { var out = []; if (nil(v)) return out; var n = Number(v.count); for (var i = 0; i < n; i++) out.push(v.objectAtIndex(i)); return out; }
function ns(ms) { return $.NSDate.dateWithTimeIntervalSince1970(ms / 1000); }
function ms(d) { return nil(d) ? null : Number(d.timeIntervalSince1970) * 1000; }
function pad(n) { return (n < 10 ? "0" : "") + n; }
function day(t) { var d = new Date(t); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function midnight(text) { var p = text.split("-"); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getTime(); }
function at(t) { return t.date ? midnight(t.date) : t.ms; }
function spin(state, seconds) {
  var end = Date.now() + seconds * 1000;
  while (!state.done && Date.now() < end) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
}
function fail(error) { var e = new Error(error); e.answer = { ok: false, error: error }; throw e; }
function stop(answer) { var e = new Error("stop"); e.answer = answer; throw e; }

var EVENT = 0, REMINDER = 1;
var store = null;
function ek() { if (store === null) store = $.EKEventStore.alloc.init; return store; }
function ekState(type) {
  var s = Number($.EKEventStore.authorizationStatusForEntityType(type));
  return s === 3 ? "granted" : s === 2 || s === 4 ? "denied" : s === 1 ? "restricted" : "not_determined";
}
function settle(asked, read, seconds) {
  var end = Date.now() + seconds * 1000;
  var state = read();
  while (state === "not_determined" && !asked.done && Date.now() < end) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2));
    state = read();
  }
  return read();
}
function ekAsk(type, seconds) {
  var asked = { done: false };
  var done = function () { asked.done = true; };
  var s = ek();
  if (type === EVENT && s.respondsToSelector("requestFullAccessToEventsWithCompletion:")) s.requestFullAccessToEventsWithCompletion(done);
  else if (type === REMINDER && s.respondsToSelector("requestFullAccessToRemindersWithCompletion:")) s.requestFullAccessToRemindersWithCompletion(done);
  else s.requestAccessToEntityTypeCompletion(type, done);
  var state = settle(asked, function () { return ekState(type); }, seconds);
  store = null;
  return state;
}
function ekNeed(type) {
  var state = ekState(type);
  if (state !== "granted") stop({ ok: false, denied: type === EVENT ? "calendar" : "reminders", state: state });
}
function cloudCalendars(type) {
  var found = list(ek().calendarsForEntityType(type)).filter(function (c) { return str(c.source.title) === "iCloud"; });
  if (found.length === 0) stop({ ok: false, missing: type === EVENT ? "calendar" : "reminders" });
  return found;
}
function calendarOf(type, id) {
  var c = cloudCalendars(type).filter(function (x) { return str(x.calendarIdentifier) === id; })[0];
  if (!c) fail(type === EVENT ? "No iCloud calendar has that id." : "No iCloud reminder list has that id.");
  return c;
}
function calendarOut(c) { return { id: str(c.calendarIdentifier), name: str(c.title), writable: Boolean(c.allowsContentModifications) }; }
function eventAt(t, allDay) { return t === null ? null : allDay ? day(t) : new Date(t).toISOString(); }
function person(p) { return { name: str(p.name), email: (str(p.URL.absoluteString) || "").replace(/^mailto:/i, "") || null }; }
function eventOut(e, full) {
  var allDay = Boolean(e.allDay);
  var out = {
    id: str(e.eventIdentifier), calendar: str(e.calendar.calendarIdentifier), title: str(e.title),
    start: eventAt(ms(e.startDate), allDay), end: eventAt(ms(e.endDate), allDay), allDay: allDay,
    location: str(e.location), repeats: Boolean(e.hasRecurrenceRules)
  };
  if (full) {
    out.description = str(e.notes);
    out.organizer = nil(e.organizer) ? null : person(e.organizer);
    out.attendees = list(e.attendees).map(person);
  }
  return out;
}
function cloudEvent(id) {
  var e = ek().eventWithIdentifier(id);
  if (nil(e) || str(e.calendar.source.title) !== "iCloud") fail("No iCloud event has that id.");
  return e;
}
function save(ok, error) { if (!ok) fail(error); }
function setTimes(e, p) {
  if (p.allDay !== undefined && p.allDay !== null) e.allDay = p.allDay;
  if (p.start) e.startDate = ns(at(p.start));
  if (p.end) e.endDate = ns(p.end.date ? midnight(p.end.date) - 1000 : p.end.ms);
}

var CONTACT_KEYS = ["identifier", "givenName", "middleName", "familyName", "nickname", "organizationName", "jobTitle", "emailAddresses", "phoneNumbers", "postalAddresses", "birthday"];
function cnState() {
  var s = Number($.CNContactStore.authorizationStatusForEntityType(0));
  return s === 3 || s === 4 ? "granted" : s === 2 ? "denied" : s === 1 ? "restricted" : "not_determined";
}
function cnAsk(seconds) {
  var asked = { done: false };
  $.CNContactStore.alloc.init.requestAccessForEntityTypeCompletionHandler(0, function () { asked.done = true; });
  return settle(asked, cnState, seconds);
}
function cloudContainers(s) {
  if (cnState() !== "granted") stop({ ok: false, denied: "contacts", state: cnState() });
  var cardDav = list(s.containersMatchingPredicateError(null, null)).filter(function (c) { return Number(c.type) === 3; });
  var named = cardDav.filter(function (c) { return str(c.name) === "iCloud"; });
  var containers = named.length > 0 ? named : cardDav;
  if (containers.length === 0) stop({ ok: false, missing: "contacts" });
  return containers;
}
function cloudContacts() {
  var s = $.CNContactStore.alloc.init;
  var out = [];
  cloudContainers(s).forEach(function (c) {
    var predicate = $.CNContact.predicateForContactsInContainerWithIdentifier(c.identifier);
    out = out.concat(list(s.unifiedContactsMatchingPredicateKeysToFetchError(predicate, $(CONTACT_KEYS), null)));
  });
  return out;
}
function contactById(id) {
  var c = cloudContacts().filter(function (x) { return str(x.identifier) === id; })[0];
  if (!c) fail("No iCloud contact has that id.");
  return c;
}
var EMAIL_LABELS = { home: "CNLabelHome", work: "CNLabelWork", other: "CNLabelOther" };
var PHONE_LABELS = { home: "CNLabelHome", work: "CNLabelWork", mobile: "CNLabelPhoneNumberMobile", main: "CNLabelPhoneNumberMain", other: "CNLabelOther" };
function labeledList(items, labels, build) {
  return $(items.map(function (item) {
    var label = item.type === null ? $.CNLabelOther : $[labels[item.type]];
    return $.CNLabeledValue.labeledValueWithLabelValue(label, build(item.value));
  }));
}
function applyContact(c, p) {
  if (p.first_name !== null) c.givenName = p.first_name;
  if (p.last_name !== null) c.familyName = p.last_name;
  if (p.organization !== null) c.organizationName = p.organization;
  if (p.title !== null) c.jobTitle = p.title;
  if (p.nickname !== null) c.nickname = p.nickname;
  if (p.birthday !== null) {
    if (p.birthday === "") c.birthday = $();
    else { var d = $.NSDateComponents.alloc.init; var b = p.birthday.split("-"); d.year = Number(b[0]); d.month = Number(b[1]); d.day = Number(b[2]); c.birthday = d; }
  }
  if (p.emails !== null) c.emailAddresses = labeledList(p.emails, EMAIL_LABELS, function (v) { return v; });
  if (p.phones !== null) c.phoneNumbers = labeledList(p.phones, PHONE_LABELS, function (v) { return $.CNPhoneNumber.phoneNumberWithStringValue(v); });
}
function saveContacts(s, req) {
  if (!s.executeSaveRequestError(req, null)) fail("Contacts did not save the change.");
}
function labeled(values, read) {
  return list(values).map(function (lv) {
    var label = nil(lv.label) ? null : str($.CNLabeledValue.localizedStringForLabel(lv.label));
    return { label: label, value: read(lv.value) };
  });
}
function contactOut(c, full) {
  var name = [str(c.givenName), str(c.middleName), str(c.familyName)].filter(function (x) { return x; }).join(" ");
  var out = {
    id: str(c.identifier), name: name || null, nickname: str(c.nickname) || null, organization: str(c.organizationName) || null,
    emails: labeled(c.emailAddresses, str),
    phones: labeled(c.phoneNumbers, function (v) { return str(v.stringValue); })
  };
  if (full) {
    out.jobTitle = str(c.jobTitle) || null;
    out.addresses = labeled(c.postalAddresses, function (v) { return str($.CNPostalAddressFormatter.stringFromPostalAddressStyle(v, 0)); });
    var b = c.birthday;
    out.birthday = nil(b) ? null : (Number(b.year) < 10000 ? b.year + "-" : "") + pad(Number(b.month)) + "-" + pad(Number(b.day));
  }
  return out;
}

function mailAccount() {
  var accounts;
  try { accounts = Application("Mail").accounts(); }
  catch (e) { if (e.errorNumber === -1743) stop({ ok: false, denied: "mail", state: "denied" }); throw e; }
  for (var i = 0; i < accounts.length; i++) if (accounts[i].accountType() === "iCloud") return accounts[i];
  stop({ ok: false, missing: "mail" });
}
function mailbox(name) {
  var box = mailAccount().mailboxes.byName(name);
  try { box.name(); } catch (e) { fail("Mail has no mailbox with that name in the iCloud account."); }
  return box;
}

function isTrash(name) { return ["trash", "deleted messages"].indexOf(String(name).toLowerCase()) >= 0; }
function subjectOf(m) {
  try { return m.subject(); } catch (e) { fail("Mail could not read that message."); }
}
function compose(p, send) {
  var Mail = Application("Mail");
  var account = mailAccount();
  var msg;
  var original = p.reply_to_uid !== null ? p.reply_to_uid : p.forward_uid;
  var subject = p.subject;
  if (original !== null) {
    var source = mailbox(p.original_mailbox).messages.byId(original);
    subjectOf(source);
    msg = p.reply_to_uid !== null ? source.reply({ openingWindow: false }) : source.forward({ openingWindow: false });
    if (subject === null) subject = msg.subject();
    var quoted = msg.content();
    msg.toRecipients().forEach(function (r) { Mail.delete(r); });
    msg.ccRecipients().forEach(function (r) { Mail.delete(r); });
    msg.content = p.text + "\n\n" + quoted;
    msg.subject = subject;
  } else {
    msg = Mail.OutgoingMessage({ subject: subject, content: p.text, visible: false });
    Mail.outgoingMessages.push(msg);
  }
  msg.sender = account.emailAddresses()[0];
  p.to.forEach(function (a) { msg.toRecipients.push(Mail.ToRecipient({ address: a })); });
  p.cc.forEach(function (a) { msg.ccRecipients.push(Mail.CcRecipient({ address: a })); });
  p.bcc.forEach(function (a) { msg.bccRecipients.push(Mail.BccRecipient({ address: a })); });
  if (!send) {
    msg.save();
    return { drafted: true, to: p.to, subject: subject };
  }
  msg.send();
  return { sent: true, to: p.to, cc: p.cc, bccCount: p.bcc.length, subject: subject };
}

var OPS = {
  access: function () {
    return { calendar: ekState(EVENT), reminders: ekState(REMINDER), contacts: cnState(), mail: "unknown" };
  },
  ask: function (p) {
    var seconds = p.seconds;
    if (p.service === "calendar") return { state: ekState(EVENT) === "not_determined" ? ekAsk(EVENT, seconds) : ekState(EVENT) };
    if (p.service === "reminders") return { state: ekState(REMINDER) === "not_determined" ? ekAsk(REMINDER, seconds) : ekState(REMINDER) };
    if (p.service === "contacts") return { state: cnState() === "not_determined" ? cnAsk(seconds) : cnState() };
    if (p.service === "mail") {
      try { mailAccount(); return { state: "granted" }; }
      catch (e) { return { state: e.answer && e.answer.denied ? "denied" : e.answer && e.answer.missing ? "no_account" : "unknown" }; }
    }
    fail("The helper does not know that service.");
  },
  mail_mailboxes: function () { return { mailboxes: mailAccount().mailboxes.name().map(function (n) { return { name: n }; }) }; },
  mail_messages: function (p) {
    var box = mailbox(p.mailbox);
    var tests = [];
    if (p.unread) tests.push({ readStatus: false });
    if (p.since !== null) tests.push({ dateReceived: { _greaterThanEquals: new Date(p.since) } });
    var chosen = tests.length === 0 ? box.messages : box.messages.whose(tests.length === 1 ? tests[0] : { _and: tests });
    var ids = chosen.id(), dates = chosen.dateReceived(), from = chosen.sender(), subjects = chosen.subject(), read = chosen.readStatus();
    var rows = ids.map(function (id, i) { return { uid: id, unread: !read[i], date: dates[i] ? dates[i].toISOString() : null, from: from[i], subject: subjects[i] }; });
    rows.sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    return { mailbox: p.mailbox, messages: rows.slice(0, p.limit) };
  },
  mail_get: function (p) {
    var m = mailbox(p.mailbox).messages.byId(p.uid);
    var text;
    try { text = m.content() || ""; } catch (e) { fail("Mail could not read that message."); }
    return {
      mailbox: p.mailbox, uid: p.uid, unread: !m.readStatus(), date: m.dateReceived() ? m.dateReceived().toISOString() : null,
      from: m.sender(), subject: m.subject(), text: text.slice(0, 20000), attachments: m.mailAttachments.name()
    };
  },
  mail_mark: function (p) {
    var m = mailbox(p.mailbox).messages.byId(p.uid);
    var subject = subjectOf(m);
    if (p.read !== null) m.readStatus = p.read;
    if (p.flagged !== null) m.flaggedStatus = p.flagged;
    var out = { mailbox: p.mailbox, uid: p.uid, subject: subject };
    if (p.read !== null) out.read = p.read;
    if (p.flagged !== null) out.flagged = p.flagged;
    return out;
  },
  mail_move: function (p) {
    if (p.to === p.mailbox) fail("The message is already in that mailbox.");
    if (isTrash(p.to)) fail("Use icloud_mail_delete to move a message to Trash.");
    var target = mailbox(p.to);
    var m = mailbox(p.mailbox).messages.byId(p.uid);
    var subject = subjectOf(m);
    Application("Mail").move(m, { to: target });
    return { moved: p.uid, subject: subject, from: p.mailbox, to: p.to };
  },
  mail_delete: function (p) {
    if (isTrash(p.mailbox)) fail("That message is already in Trash. Classify does not delete mail for good.");
    var m = mailbox(p.mailbox).messages.byId(p.uid);
    var subject = subjectOf(m), from = m.sender();
    Application("Mail").delete(m);
    return { deleted: p.uid, subject: subject, from: from };
  },
  mail_draft: function (p) { return compose(p, false); },
  mail_send: function (p) { return compose(p, true); },
  calendars: function (p) {
    var type = p.kind === "event" ? EVENT : REMINDER;
    ekNeed(type);
    var rows = cloudCalendars(type).map(calendarOut);
    return type === EVENT ? { calendars: rows } : { lists: rows };
  },
  events: function (p) {
    ekNeed(EVENT);
    var calendars = p.calendar === null ? cloudCalendars(EVENT) : [calendarOf(EVENT, p.calendar)];
    var predicate = ek().predicateForEventsWithStartDateEndDateCalendars(ns(p.from), ns(p.to), $(calendars));
    var needle = p.query === null ? null : p.query.toLowerCase();
    var rows = list(ek().eventsMatchingPredicate(predicate)).filter(function (e) {
      if (Number(e.status) === 3) return false;
      if (needle === null) return true;
      return [str(e.title), str(e.location), str(e.notes)].some(function (x) { return x && x.toLowerCase().indexOf(needle) >= 0; });
    }).map(function (e) { return eventOut(e, false); });
    rows.sort(function (a, b) { return String(a.start).localeCompare(String(b.start)); });
    return { events: rows.slice(0, p.limit), more: rows.length > p.limit };
  },
  event: function (p) { ekNeed(EVENT); return eventOut(cloudEvent(p.id), true); },
  create_event: function (p) {
    ekNeed(EVENT);
    var e = $.EKEvent.eventWithEventStore(ek());
    e.calendar = calendarOf(EVENT, p.calendar);
    e.title = p.title;
    setTimes(e, p);
    if (p.location !== null) e.location = p.location;
    if (p.description !== null) e.notes = p.description;
    save(ek().saveEventSpanCommitError(e, 0, true, null), "Calendar did not save the event.");
    return eventOut(e, true);
  },
  update_event: function (p) {
    ekNeed(EVENT);
    var e = cloudEvent(p.id);
    var length = ms(e.endDate) - ms(e.startDate);
    if (p.title !== null) e.title = p.title;
    setTimes(e, p);
    if (p.start && !p.end && !p.start.date) e.endDate = ns(p.start.ms + length);
    if (p.location !== null) e.location = p.location;
    if (p.description !== null) e.notes = p.description;
    save(ek().saveEventSpanCommitError(e, 1, true, null), "Calendar did not save the event.");
    return eventOut(e, true);
  },
  delete_event: function (p) {
    ekNeed(EVENT);
    save(ek().removeEventSpanCommitError(cloudEvent(p.id), 1, true, null), "Calendar did not delete the event.");
    return { deleted: p.id };
  },
  reminders: function (p) {
    ekNeed(REMINDER);
    var lists = p.list === null ? cloudCalendars(REMINDER) : [calendarOf(REMINDER, p.list)];
    var s = ek();
    var predicate = p.status === "open" ? s.predicateForIncompleteRemindersWithDueDateStartingEndingCalendars(null, null, $(lists))
      : p.status === "completed" ? s.predicateForCompletedRemindersWithCompletionDateStartingEndingCalendars(null, null, $(lists))
      : s.predicateForRemindersInCalendars($(lists));
    var state = { done: false, items: null };
    s.fetchRemindersMatchingPredicateCompletion(predicate, function (items) { state.items = items; state.done = true; });
    spin(state, 60);
    var rows = list(state.items).map(function (r) {
      var due = r.dueDateComponents, dueAt = null;
      if (!nil(due)) {
        var t = ms($.NSCalendar.currentCalendar.dateFromComponents(due));
        dueAt = t === null ? null : Number(due.hour) > 1e9 ? day(t) : new Date(t).toISOString();
      }
      return { id: str(r.calendarItemIdentifier), list: str(r.calendar.calendarIdentifier), title: str(r.title), notes: str(r.notes), due: dueAt, completed: Boolean(r.completed), priority: Number(r.priority) || null };
    });
    rows.sort(function (a, b) { return a.due === b.due ? 0 : a.due === null ? 1 : b.due === null ? -1 : a.due.localeCompare(b.due); });
    return { reminders: rows.slice(0, p.limit), more: rows.length > p.limit };
  },
  create_reminder: function (p) {
    ekNeed(REMINDER);
    var r = $.EKReminder.reminderWithEventStore(ek());
    r.calendar = calendarOf(REMINDER, p.list);
    r.title = p.title;
    if (p.notes !== null) r.notes = p.notes;
    if (p.priority !== null) r.priority = p.priority;
    if (p.due !== null) {
      var c;
      if (p.due.date) { var part = p.due.date.split("-"); c = $.NSDateComponents.alloc.init; c.year = Number(part[0]); c.month = Number(part[1]); c.day = Number(part[2]); }
      else c = $.NSCalendar.currentCalendar.componentsFromDate(4 | 8 | 16 | 32 | 64, ns(p.due.ms));
      r.dueDateComponents = c;
    }
    save(ek().saveReminderCommitError(r, true, null), "Reminders did not save the reminder.");
    return { id: str(r.calendarItemIdentifier), list: p.list, title: p.title };
  },
  complete_reminder: function (p) {
    ekNeed(REMINDER);
    var r = ek().calendarItemWithIdentifier(p.id);
    if (nil(r) || !r.isKindOfClass($.EKReminder) || str(r.calendar.source.title) !== "iCloud") fail("No iCloud reminder has that id.");
    r.completed = true;
    save(ek().saveReminderCommitError(r, true, null), "Reminders did not save the reminder.");
    return { id: p.id, completed: true };
  },
  contacts: function (p) {
    var needle = p.query.toLowerCase();
    var rows = cloudContacts().map(function (c) { return contactOut(c, false); }).filter(function (c) {
      var words = [c.name, c.nickname, c.organization].concat(c.emails.map(function (x) { return x.value; }), c.phones.map(function (x) { return x.value; }));
      return words.some(function (x) { return x && x.toLowerCase().indexOf(needle) >= 0; });
    });
    return { contacts: rows.slice(0, p.limit), more: rows.length > p.limit };
  },
  contact: function (p) { return contactOut(contactById(p.id), true); },
  contact_create: function (p) {
    var s = $.CNContactStore.alloc.init;
    var container = cloudContainers(s)[0];
    var c = $.CNMutableContact.alloc.init;
    applyContact(c, p);
    var req = $.CNSaveRequest.alloc.init;
    req.addContactToContainerWithIdentifier(c, container.identifier);
    saveContacts(s, req);
    return contactOut(c, true);
  },
  contact_update: function (p) {
    var s = $.CNContactStore.alloc.init;
    var c = contactById(p.id).mutableCopy;
    applyContact(c, p);
    var req = $.CNSaveRequest.alloc.init;
    req.updateContact(c);
    saveContacts(s, req);
    return contactOut(c, true);
  },
  contact_delete: function (p) {
    var s = $.CNContactStore.alloc.init;
    var c = contactById(p.id);
    var name = contactOut(c, false).name;
    var req = $.CNSaveRequest.alloc.init;
    req.deleteContact(c.mutableCopy);
    saveContacts(s, req);
    return { deleted: p.id, name: name };
  }
};

function main(request) {
  try {
    var op = OPS[request.op];
    if (!op) return { ok: false, error: "The helper does not know that request." };
    return { ok: true, result: op(request) };
  } catch (e) {
    if (e && e.answer) return e.answer;
    if (e && e.errorNumber === -1743) return { ok: false, denied: "mail", state: "denied" };
    return { ok: false, error: "The iCloud helper on this Mac failed." };
  }
}
JSON.stringify(main(REQUEST));
`;
