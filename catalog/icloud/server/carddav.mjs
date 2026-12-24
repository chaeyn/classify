import { randomUUID } from "node:crypto";
import { DavStore, MISSING, idOf } from "./caldav.mjs";
import { CARDDAV_NS, escapeXml } from "./dav.mjs";
import { allProps, escapeText, firstProp, removeProp, setProp, textOf, unescapeText, utcStamp } from "./ical.mjs";

const NO_BOOK = "iCloud has no address book to add the contact to.";
const NO_NAME = "give a first name, a last name, or an organization";
const PRODID = "-//Classify//iCloud connector 1.0//EN";
const PHONE_TYPES = { home: "HOME", work: "WORK", mobile: "CELL", main: "MAIN", other: "OTHER" };
const EMAIL_TYPES = { home: "HOME", work: "WORK", other: "OTHER" };

const SEARCHED = ["FN", "EMAIL", "TEL", "ORG", "NICKNAME"];
const SKIP_TYPES = new Set(["internet", "pref", "voice", "x400"]);

export function contactsStore(client) {
  return new DavStore(client, CARDDAV_NS, "addressbook-home-set");
}

function serverText(query) {
  const digits = query.replace(/\D/g, "");
  if (/^[\d\s+().-]+$/.test(query) && digits.length >= 4) return digits.slice(-4);
  return query;
}

function searchBody(query) {
  const filters = SEARCHED.map(
    (name) => `<a:prop-filter name="${name}"><a:text-match collation="i;unicode-casemap" match-type="contains">${escapeXml(query)}</a:text-match></a:prop-filter>`,
  ).join("");
  return `<?xml version="1.0" encoding="utf-8"?><a:addressbook-query xmlns:d="DAV:" xmlns:a="${CARDDAV_NS}"><d:prop><d:getetag/><a:address-data/></d:prop><a:filter test="anyof">${filters}</a:filter></a:addressbook-query>`;
}

function card(root) {
  return root.components.find((item) => item.name === "VCARD") ?? null;
}

function parts(value) {
  return value.split(/(?<!\\);/).map((part) => unescapeText(part).trim());
}

function typed(prop, value) {
  const types = (prop.params.TYPE ?? "")
    .split(",")
    .map((type) => type.trim().toLowerCase())
    .filter((type) => type.length > 0 && !SKIP_TYPES.has(type));
  return types.length === 0 ? { value } : { value, type: types.join(",") };
}

function nameOf(vcard) {
  const full = textOf(vcard, "FN");
  if (full !== undefined && full.trim().length > 0) return full.trim();
  const n = firstProp(vcard, "N");
  if (n === null) return "";
  const [family = "", given = ""] = parts(n.value);
  return [given, family].filter(Boolean).join(" ");
}

function contactOf(id, vcard, full) {
  const org = firstProp(vcard, "ORG");
  const contact = {
    id,
    name: nameOf(vcard),
    emails: allProps(vcard, "EMAIL").map((prop) => typed(prop, unescapeText(prop.value).replace(/^mailto:/i, ""))),
    phones: allProps(vcard, "TEL").map((prop) => typed(prop, unescapeText(prop.value).replace(/^tel:/i, ""))),
    organization: org === null ? undefined : parts(org.value).filter(Boolean).join(", "),
  };
  if (!full) return contact;
  const note = textOf(vcard, "NOTE");
  return {
    ...contact,
    nickname: textOf(vcard, "NICKNAME"),
    title: textOf(vcard, "TITLE"),
    birthday: textOf(vcard, "BDAY"),
    addresses: allProps(vcard, "ADR").map((prop) => typed(prop, parts(prop.value).filter(Boolean).join(", "))),
    urls: allProps(vcard, "URL").map((prop) => unescapeText(prop.value)),
    note: note !== undefined && note.length > 4_000 ? `${note.slice(0, 4_000)}…` : note,
  };
}

function matches(contact, nickname, query) {
  const needle = query.toLowerCase();
  const text = [contact.name, nickname, contact.organization, ...contact.emails.map((item) => item.value)]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  if (text.includes(needle)) return true;
  const digits = query.replace(/\D/g, "");
  if (digits.length < 3) return contact.phones.some((item) => item.value.toLowerCase().includes(needle));
  return contact.phones.some((item) => item.value.replace(/\D/g, "").includes(digits));
}

export async function searchContacts(store, query, limit) {
  const books = (await store.collections("addressbook")).map((item) => item.id);
  const found = await store.report(books, searchBody(serverText(query)), CARDDAV_NS, "address-data");
  const contacts = [];
  for (const item of found) {
    const vcard = card(item.root);
    if (vcard === null) continue;
    const contact = contactOf(item.id, vcard, false);
    if (!matches(contact, textOf(vcard, "NICKNAME"), query)) continue;
    contacts.push(contact);
  }
  contacts.sort((left, right) => left.name.localeCompare(right.name));
  return { query, contacts: contacts.slice(0, limit), more: contacts.length > limit };
}

export async function getContact(store, id) {
  const item = await store.read(id, "id");
  const vcard = card(item.root);
  if (vcard === null) throw new Error(MISSING);
  return contactOf(id, vcard, true);
}

function labelled(items, name, types, field) {
  return items.map((item, index) => {
    const type = item.type === undefined ? undefined : types[item.type];
    if (item.type !== undefined && type === undefined) throw new Error(`${field}[${String(index)}].type must be one of ${Object.keys(types).join(", ")}`);
    return { name, params: type === undefined ? {} : { TYPE: type }, value: escapeText(item.value) };
  });
}

function dropAll(vcard, name) {
  const groups = new Set(allProps(vcard, name).flatMap((prop) => (prop.group === undefined ? [] : [prop.group])));
  removeProp(vcard, name);
  vcard.props = vcard.props.filter((prop) => prop.group === undefined || !groups.has(prop.group));
}

function replaceAll(vcard, props) {
  const first = vcard.props.findIndex((prop) => prop.name === props[0]?.name);
  dropAll(vcard, props[0]?.name ?? "");
  vcard.props.splice(first < 0 ? vcard.props.length : first, 0, ...props);
}

function applyFields(vcard, args) {
  if (args.first_name !== undefined || args.last_name !== undefined) {
    const old = firstProp(vcard, "N");
    const [family = "", given = "", ...rest] = old === null ? [] : parts(old.value);
    const next = [args.last_name ?? family, args.first_name ?? given, ...rest];
    while (next.length < 5) next.push("");
    setProp(vcard, "N", next.map(escapeText).join(";"));
    const full = [args.first_name ?? given, args.last_name ?? family].filter((item) => item.length > 0).join(" ");
    if (full.length > 0) setProp(vcard, "FN", escapeText(full));
  }
  if (args.organization !== undefined) {
    if (args.organization.length === 0) removeProp(vcard, "ORG");
    else setProp(vcard, "ORG", `${escapeText(args.organization)};`);
  }
  for (const [field, name] of [["title", "TITLE"], ["nickname", "NICKNAME"], ["birthday", "BDAY"], ["note", "NOTE"]]) {
    const value = args[field];
    if (value === undefined) continue;
    if (value.length === 0) removeProp(vcard, name);
    else setProp(vcard, name, name === "BDAY" ? value : escapeText(value));
  }
  if (args.emails !== undefined) {
    if (args.emails.length === 0) dropAll(vcard, "EMAIL");
    else replaceAll(vcard, labelled(args.emails, "EMAIL", EMAIL_TYPES, "emails"));
  }
  if (args.phones !== undefined) {
    if (args.phones.length === 0) dropAll(vcard, "TEL");
    else replaceAll(vcard, labelled(args.phones, "TEL", PHONE_TYPES, "phones"));
  }
}

function stamp(vcard) {
  setProp(vcard, "REV", utcStamp(Date.now()));
}

export async function createContact(store, args) {
  const home = await store.ensureHome();
  const books = await store.collections("addressbook");
  const book = args.addressbook === undefined ? books[0] : books.find((item) => item.id === args.addressbook);
  if (book === undefined) throw new Error(args.addressbook === undefined ? NO_BOOK : "addressbook: That id was not given by this connector.");
  if ([args.first_name, args.last_name, args.organization].every((item) => item === undefined || item.length === 0)) throw new Error(NO_NAME);
  const uid = randomUUID().toUpperCase();
  const vcard = {
    name: "VCARD",
    props: [
      { name: "VERSION", params: {}, value: "3.0" },
      { name: "PRODID", params: {}, value: PRODID },
      { name: "UID", params: {}, value: uid },
      { name: "N", params: {}, value: ";;;;" },
      { name: "FN", params: {}, value: escapeText([args.first_name, args.last_name].filter(Boolean).join(" ") || args.organization || "") },
    ],
    components: [],
  };
  applyFields(vcard, args);
  if (firstProp(vcard, "ORG") !== null && ![args.first_name, args.last_name].some((item) => item !== undefined && item.length > 0)) {
    vcard.props.push({ name: "X-ABShowAs", params: {}, value: "COMPANY" });
  }
  stamp(vcard);
  const url = new URL(`${encodeURIComponent(uid)}.vcf`, new URL(book.id.endsWith("/") ? book.id : `${book.id}/`, home));
  await store.write(url, vcard, null, "text/vcard");
  return contactOf(idOf(home, url), vcard, true);
}

export async function updateContact(store, args) {
  const item = await store.read(args.id, "id");
  const vcard = card(item.root);
  if (vcard === null) throw new Error(MISSING);
  applyFields(vcard, args);
  stamp(vcard);
  await store.write(item.url, item.root, item.etag ?? undefined, "text/vcard");
  return contactOf(args.id, vcard, true);
}

export async function deleteContact(store, id) {
  const contact = await getContact(store, id);
  await store.remove(id, "id");
  return { deleted: id, name: contact.name };
}
