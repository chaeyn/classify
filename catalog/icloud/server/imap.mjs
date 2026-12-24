import tls from "node:tls";

const REJECTED = "The app-specific password was rejected. Open https://appleid.apple.com, then Sign-In and Security, then App-Specific Passwords. Do not use the Apple ID password.";
const NEEDS = "iCloud needs an Apple ID email and an app-specific password.";
const HOST = "iCloud Mail only connects to imap.mail.me.com.";
const READ = "iCloud Mail could not read the mailbox.";
const CONNECT = "iCloud Mail could not connect.";
const LINE_BREAK = "iCloud Mail will not send a credential or a name that contains a line break.";
const WRITE = "iCloud Mail could not change the message.";
const NO_MOVE = "iCloud Mail cannot move messages on this account.";
const NO_BOX = "iCloud Mail has no mailbox with that name.";
const NO_TRASH = "iCloud Mail did not list a Trash mailbox.";
const IN_TRASH = "That message is already in Trash. Classify does not delete mail for good.";
const TO_TRASH = "Use icloud_mail_delete to move a message to Trash.";

const LINE_CAP = 1_000_000;
const BUFFER_CAP = 8_000_000;
const LITERAL_CAP = 2_000_000;
const CONNECT_MS = 15_000;
const COMMAND_MS = 20_000;

const FETCH_HEADERS = "(UID FLAGS BODY.PEEK[HEADER.FIELDS (DATE FROM SUBJECT)])";
const FETCH_BODY = "(UID FLAGS BODY.PEEK[])";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export async function openLoggedIn(env) {
  const creds = credentials(env);
  const dest = endpoint(env);
  const session = await ImapSession.connect(dest, creds);
  try {
    await session.login();
    return session;
  } catch (error) {
    session.close();
    throw error;
  }
}

export function credentials(env) {
  const appleId = typeof env.ICLOUD_APPLE_ID === "string" ? env.ICLOUD_APPLE_ID.trim() : "";
  const password = typeof env.ICLOUD_APP_PASSWORD === "string" ? env.ICLOUD_APP_PASSWORD : "";
  if (appleId.length === 0 || password.length === 0) throw new Error(NEEDS);
  return { appleId, password };
}

export function endpoint(env) {
  const host = typeof env.ICLOUD_IMAP_HOST === "string" && env.ICLOUD_IMAP_HOST.length > 0
    ? env.ICLOUD_IMAP_HOST
    : "imap.mail.me.com";
  if (host === "imap.mail.me.com") {
    if (env.ICLOUD_IMAP_PORT !== undefined && env.ICLOUD_IMAP_PORT !== "993") throw new Error(HOST);
    return { host, port: 993, rejectUnauthorized: true };
  }
  if (host === "127.0.0.1" || host === "localhost") {
    const raw = typeof env.ICLOUD_IMAP_PORT === "string" ? env.ICLOUD_IMAP_PORT : "";
    if (!/^\d+$/.test(raw)) throw new Error(HOST);
    const port = Number(raw);
    if (port < 1 || port > 65535) throw new Error(HOST);
    return { host, port, rejectUnauthorized: false };
  }
  throw new Error(HOST);
}

export function trashOf(boxes) {
  const special = boxes.find((box) => box.flags.some((flag) => flag.toLowerCase() === "\\trash"));
  const named = boxes.find((box) => ["deleted messages", "trash"].includes(box.name.toLowerCase()));
  const found = special ?? named;
  if (found === undefined) throw new Error(NO_TRASH);
  return found.name;
}

export function requireMailbox(boxes, name) {
  const found = boxes.find((box) => box.name === name);
  if (found === undefined) throw new Error(NO_BOX);
  return found.name;
}

export const IMAP_SENTENCES = { IN_TRASH, TO_TRASH };

export function encodeMailbox(name) {
  let out = "";
  let index = 0;
  while (index < name.length) {
    const code = name.charCodeAt(index);
    if (code >= 0x20 && code <= 0x7e && code !== 0x26) {
      out += name[index];
      index += 1;
      continue;
    }
    if (code === 0x26) {
      out += "&-";
      index += 1;
      continue;
    }
    const codes = [];
    while (index < name.length) {
      const next = name.charCodeAt(index);
      if (next >= 0x20 && next <= 0x7e) break;
      codes.push(next);
      index += 1;
    }
    const buf = Buffer.alloc(codes.length * 2);
    for (let unit = 0; unit < codes.length; unit += 1) buf.writeUInt16BE(codes[unit] ?? 0, unit * 2);
    const b64 = buf.toString("base64").replace(/\//g, ",").replace(/=+$/g, "");
    out += `&${b64}-`;
  }
  return out;
}

export function decodeMailbox(name) {
  let out = "";
  let index = 0;
  while (index < name.length) {
    if (name[index] !== "&") {
      out += name[index];
      index += 1;
      continue;
    }
    const end = name.indexOf("-", index + 1);
    if (end < 0) return out + name.slice(index);
    const payload = name.slice(index + 1, end);
    if (payload.length === 0) out += "&";
    else {
      let b64 = payload.replace(/,/g, "/");
      while (b64.length % 4 !== 0) b64 += "=";
      const buf = Buffer.from(b64, "base64");
      for (let unit = 0; unit + 1 < buf.length; unit += 2) out += String.fromCharCode(buf.readUInt16BE(unit));
    }
    index = end + 1;
  }
  return out;
}

export function imapDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) throw new Error("since must be a date, YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    throw new Error("since must be a date, YYYY-MM-DD");
  }
  return `${String(day).padStart(2, "0")}-${MONTHS[month - 1]}-${String(year)}`;
}

class ImapSession {
  static async connect(dest, creds) {
    const socket = tls.connect({
      host: dest.host,
      port: dest.port,
      servername: dest.host === "127.0.0.1" || dest.host === "localhost" ? "localhost" : dest.host,
      rejectUnauthorized: dest.rejectUnauthorized,
    });
    const session = new ImapSession(socket, creds);
    try {
      await session.waitSecure();
      await session.readGreeting();
      return session;
    } catch (error) {
      session.close();
      throw error;
    }
  }

  constructor(socket, creds) {
    this.socket = socket;
    this.creds = creds;
    this.caps = null;
    this.seq = 0;
    this.reader = createReader(socket);
  }

  waitSecure() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.socket.destroy();
        reject(new Error(CONNECT));
      }, CONNECT_MS);
      this.socket.once("secureConnect", () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.once("error", () => {
        clearTimeout(timer);
        reject(new Error(CONNECT));
      });
    });
  }

  async readGreeting() {
    const line = await this.reader.readLine();
    if (!line.startsWith("* OK")) throw new Error(CONNECT);
    this.learn(line);
  }

  learn(text) {
    const match = /\[CAPABILITY ([^\]]*)\]/i.exec(text) ?? /^\* CAPABILITY (.*)$/i.exec(text);
    if (match === null) return;
    this.caps = new Set((match[1] ?? "").toUpperCase().split(/\s+/).filter((item) => item.length > 0));
  }

  async login() {
    const result = await this.command(["LOGIN", { raw: this.creds.appleId }, { raw: this.creds.password }]);
    if (result.status !== "OK") throw new Error(REJECTED);
    this.learn(result.text);
    for (const line of result.untagged) this.learn(line);
  }

  async listMailboxes(pattern) {
    const result = await this.command(["LIST", { raw: "" }, { raw: pattern }]);
    if (result.status !== "OK") throw new Error(READ);
    const boxes = [];
    for (const line of result.untagged) {
      const parsed = parseList(line);
      if (parsed !== null) boxes.push(parsed);
    }
    return boxes;
  }

  async examine(mailbox) {
    const result = await this.command(["EXAMINE", { raw: encodeMailbox(mailbox) }]);
    if (result.status !== "OK") throw new Error(READ);
  }

  async select(mailbox) {
    const result = await this.command(["SELECT", { raw: encodeMailbox(mailbox) }]);
    if (result.status !== "OK") throw new Error(READ);
  }

  async store(uid, change) {
    const add = [];
    const remove = [];
    if (change.seen !== undefined) (change.seen ? add : remove).push("\\Seen");
    if (change.flagged !== undefined) (change.flagged ? add : remove).push("\\Flagged");
    for (const [sign, flags] of [["+", add], ["-", remove]]) {
      if (flags.length === 0) continue;
      const result = await this.command(["UID", "STORE", String(uid), `${sign}FLAGS.SILENT`, `(${flags.join(" ")})`]);
      if (result.status !== "OK") throw new Error(WRITE);
    }
  }

  async move(uid, destination) {
    if (this.caps === null || this.caps.has("MOVE")) {
      const result = await this.command(["UID", "MOVE", String(uid), { raw: encodeMailbox(destination) }]);
      if (result.status === "OK") return;
      if (result.status !== "BAD" || this.caps !== null) throw new Error(WRITE);
    }
    if (this.caps === null || !this.caps.has("UIDPLUS")) throw new Error(NO_MOVE);
    const copied = await this.command(["UID", "COPY", String(uid), { raw: encodeMailbox(destination) }]);
    if (copied.status !== "OK") throw new Error(WRITE);
    const marked = await this.command(["UID", "STORE", String(uid), "+FLAGS.SILENT", "(\\Deleted)"]);
    if (marked.status !== "OK") throw new Error(WRITE);
    const gone = await this.command(["UID", "EXPUNGE", String(uid)]);
    if (gone.status !== "OK") throw new Error(WRITE);
  }

  async append(mailbox, message) {
    const result = await this.command(["APPEND", { raw: encodeMailbox(mailbox) }, "(\\Seen \\Draft)", { literal: Buffer.from(message, "latin1") }]);
    if (result.status !== "OK") throw new Error(WRITE);
    const uid = /\[APPENDUID \d+ (\d+)\]/i.exec(result.text);
    return uid === null ? null : Number(uid[1]);
  }

  async search(mailbox, criteria) {
    await this.examine(mailbox);
    const parts = ["UID", "SEARCH"];
    if (criteria.unread === true) parts.push("UNSEEN");
    if (criteria.since !== undefined) parts.push("SINCE", criteria.since);
    const result = await this.command(parts);
    if (result.status !== "OK") throw new Error(READ);
    const line = result.untagged.find((item) => item.startsWith("* SEARCH"));
    if (line === undefined) return [];
    return line.slice("* SEARCH".length).trim().split(/\s+/).filter((item) => item.length > 0).map(Number).filter((uid) => Number.isInteger(uid) && uid > 0);
  }

  async fetchHeaders(uids) {
    if (uids.length === 0) return [];
    const result = await this.command(["UID", "FETCH", uids.join(","), FETCH_HEADERS]);
    if (result.status !== "OK") throw new Error(READ);
    return result.untagged.map(parseFetch).filter((item) => item !== null && item.uid !== null);
  }

  async fetchMessage(uid) {
    const result = await this.command(["UID", "FETCH", String(uid), FETCH_BODY]);
    if (result.status !== "OK") throw new Error(READ);
    return result.untagged.map(parseFetch).find((item) => item !== null && item.uid === uid) ?? null;
  }

  async logout() {
    try {
      await this.command(["LOGOUT"]);
    } catch {} // oxlint-disable-line no-empty
    this.close();
  }

  close() {
    this.reader.fail(new Error(READ));
    this.socket.destroy();
  }

  alive() {
    return !this.socket.destroyed && this.socket.writable;
  }

  async command(parts) {
    assertAllowed(parts);
    const tag = `A${String(++this.seq)}`;
    await writeCommand(this.socket, this.reader, tag, parts);
    const untagged = [];
    while (true) {
      const line = await this.reader.readLine();
      if (line.startsWith(`${tag} `)) {
        const rest = line.slice(tag.length + 1);
        const status = rest.split(" ")[0] ?? "";
        return { status, untagged, text: rest };
      }
      if (line.startsWith("* ")) {
        untagged.push(line);
        continue;
      }
      throw new Error(READ);
    }
  }
}

export const IMAP_ALLOWLIST = [
  "LOGIN",
  "LIST",
  "EXAMINE",
  "SELECT",
  "APPEND",
  "LOGOUT",
  "UID SEARCH",
  "UID FETCH",
  "UID STORE",
  "UID MOVE",
  "UID COPY",
  "UID EXPUNGE",
];

const STORE_FLAGS = /^[+-]FLAGS\.SILENT$/;
const STORE_LISTS = new Set(["(\\Seen)", "(\\Flagged)", "(\\Seen \\Flagged)", "(\\Deleted)"]);

function assertAllowed(parts) {
  const verb = typeof parts[0] === "string" ? parts[0] : "";
  if (verb === "LOGIN" || verb === "LIST" || verb === "EXAMINE" || verb === "SELECT" || verb === "LOGOUT") return;
  if (verb === "APPEND" && parts.length === 4 && parts[2] === "(\\Seen \\Draft)") return;
  if (verb !== "UID") throw new Error(READ);
  const sub = parts[1];
  if (sub === "SEARCH") return;
  if (sub === "FETCH" && parts.join(" ").includes("BODY.PEEK")) return;
  const single = typeof parts[2] === "string" && /^\d+$/.test(parts[2]);
  if (sub === "STORE" && single && parts.length === 5 && STORE_FLAGS.test(String(parts[3])) && STORE_LISTS.has(String(parts[4]))) return;
  if ((sub === "MOVE" || sub === "COPY") && single && parts.length === 4) return;
  if (sub === "EXPUNGE" && single && parts.length === 3) return;
  throw new Error(READ);
}

async function writeCommand(socket, reader, tag, parts) {
  let prefix = tag;
  for (const part of parts) {
    prefix += " ";
    if (typeof part === "string") {
      if (!isSafeAtom(part)) throw new Error(READ);
      prefix += part;
      continue;
    }
    if (part.literal !== undefined) {
      if (part.literal.length > LITERAL_CAP) throw new Error(READ);
      prefix += `{${String(part.literal.length)}}`;
      await writeRaw(socket, Buffer.from(`${prefix}\r\n`, "utf8"));
      const go = await reader.readLine();
      if (!go.startsWith("+")) throw new Error(READ);
      await writeRaw(socket, part.literal);
      prefix = "";
      continue;
    }
    const quoted = quoteAscii(part.raw);
    if (quoted !== null) {
      prefix += quoted;
      continue;
    }
    const bytes = Buffer.from(part.raw, "utf8");
    if (bytes.length > LITERAL_CAP) throw new Error(READ);
    prefix += `{${String(bytes.length)}}`;
    await writeRaw(socket, Buffer.from(`${prefix}\r\n`, "utf8"));
    const cont = await reader.readLine();
    if (!cont.startsWith("+")) throw new Error(READ);
    await writeRaw(socket, bytes);
    prefix = "";
  }
  await writeRaw(socket, Buffer.from(`${prefix}\r\n`, "utf8"));
}

function isSafeAtom(part) {
  if (part === FETCH_HEADERS || part === FETCH_BODY) return true;
  if (/^[A-Z]+$/.test(part)) return true;
  if (/^\d{2}-[A-Z][a-z]{2}-\d{4}$/.test(part)) return true;
  if (/^\d+(,\d+)*$/.test(part)) return true;
  if (STORE_FLAGS.test(part) || STORE_LISTS.has(part) || part === "(\\Seen \\Draft)") return true;
  return false;
}

function quoteAscii(value) {
  if (/[\r\n\u0000]/.test(value)) throw new Error(LINE_BREAK);
  let out = "\"";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) return null;
    const ch = value[index];
    if (ch === "\\" || ch === "\"") out += "\\";
    out += ch;
  }
  return `${out}"`;
}

function writeRaw(socket, bytes) {
  return new Promise((resolve, reject) => {
    socket.write(bytes, (error) => {
      if (error) reject(new Error(READ));
      else resolve();
    });
  });
}

function createReader(socket) {
  let buf = Buffer.alloc(0);
  let failed = null;
  const waiters = [];
  const reader = {
    readLine() {
      if (failed !== null) return Promise.reject(failed);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reader.fail(new Error(READ));
        }, COMMAND_MS);
        waiters.push({ resolve, reject, timer, acc: "", need: null });
        pump();
      });
    },
    fail(error) {
      if (failed !== null) return;
      failed = error instanceof Error ? error : new Error(READ);
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(failed);
      }
    },
  };
  socket.on("data", (chunk) => {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (buf.length + piece.length > BUFFER_CAP) {
      reader.fail(new Error(READ));
      return;
    }
    buf = Buffer.concat([buf, piece]);
    pump();
  });
  socket.on("error", () => {
    reader.fail(new Error(READ));
  });
  socket.on("end", () => {
    pump();
    if (waiters.length > 0) reader.fail(new Error(READ));
  });
  return reader;

  function pump() {
    const waiter = waiters[0];
    if (waiter === undefined || failed !== null) return;
    try {
      while (true) {
        if (waiter.need !== null) {
          if (buf.length < waiter.need) return;
          waiter.acc += buf.subarray(0, waiter.need).toString("latin1");
          buf = buf.subarray(waiter.need);
          waiter.need = null;
          continue;
        }
        const crlf = buf.indexOf("\r\n");
        if (crlf < 0) {
          if (buf.length > LINE_CAP) throw new Error(READ);
          return;
        }
        if (crlf > LINE_CAP) throw new Error(READ);
        const segment = buf.subarray(0, crlf).toString("latin1");
        buf = buf.subarray(crlf + 2);
        const literal = /\{(\d+)\}$/.exec(segment);
        waiter.acc += segment;
        if (literal !== null) {
          const size = Number(literal[1]);
          if (!Number.isInteger(size) || size > LITERAL_CAP) throw new Error(READ);
          waiter.acc += "\r\n";
          waiter.need = size;
          continue;
        }
        const line = waiter.acc;
        clearTimeout(waiter.timer);
        waiters.shift();
        waiter.resolve(line);
        pump();
        return;
      }
    } catch (error) {
      reader.fail(error instanceof Error ? error : new Error(READ));
    }
  }
}

function parseList(line) {
  if (!line.startsWith("* LIST ")) return null;
  let index = "* LIST ".length;
  const flags = readGroup(line, index);
  index = skipSpace(line, flags.next);
  const delim = readImapString(line, index);
  index = skipSpace(line, delim.next);
  const name = readImapString(line, index);
  return {
    name: decodeMailbox(name.value),
    flags: flags.text.split(" ").filter((flag) => flag.length > 0),
  };
}

export function parseFetch(line) {
  if (!/^\* \d+ FETCH /.test(line)) return null;
  const head = line.split("\r\n", 1)[0] ?? line;
  const uid = /(?:^|[\s(])UID (\d+)/.exec(head);
  const flags = /FLAGS \(([^)]*)\)/.exec(head);
  const body = /BODY\[(?:HEADER\.FIELDS \([^)]*\))?\] \{(\d+)\}\r\n/.exec(line);
  let literal = "";
  if (body !== null) {
    const size = Number(body[1]);
    const start = body.index + body[0].length;
    literal = line.slice(start, start + size);
  }
  return {
    uid: uid === null ? null : Number(uid[1]),
    flags: flags === null ? [] : flags[1].split(" ").filter((flag) => flag.length > 0),
    body: literal,
  };
}

function readGroup(line, index) {
  if (line[index] !== "(") return { text: "", next: index };
  let depth = 0;
  for (let cursor = index; cursor < line.length; cursor += 1) {
    if (line[cursor] === "(") depth += 1;
    else if (line[cursor] === ")") {
      depth -= 1;
      if (depth === 0) return { text: line.slice(index + 1, cursor), next: cursor + 1 };
    }
  }
  throw new Error(READ);
}

function readImapString(line, index) {
  if (line[index] === "\"") {
    let out = "";
    let cursor = index + 1;
    while (cursor < line.length) {
      if (line[cursor] === "\\") {
        cursor += 1;
        out += line[cursor] ?? "";
        cursor += 1;
        continue;
      }
      if (line[cursor] === "\"") return { value: out, next: cursor + 1 };
      out += line[cursor];
      cursor += 1;
    }
    throw new Error(READ);
  }
  if (line[index] === "{") {
    const match = /^\{(\d+)\}\r\n/.exec(line.slice(index));
    if (match === null) throw new Error(READ);
    const size = Number(match[1]);
    const start = index + match[0].length;
    return { value: line.slice(start, start + size), next: start + size };
  }
  const atom = /^[^\s()]+/.exec(line.slice(index));
  if (atom === null) throw new Error(READ);
  return { value: atom[0], next: index + atom[0].length };
}

function skipSpace(line, index) {
  let cursor = index;
  while (line[cursor] === " ") cursor += 1;
  return cursor;
}
