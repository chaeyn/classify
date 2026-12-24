import net from "node:net";
import tls from "node:tls";
import { credentials } from "./imap.mjs";

const REJECTED = "The app-specific password was rejected. Open https://appleid.apple.com, then Sign-In and Security, then App-Specific Passwords. Do not use the Apple ID password.";
const HOST = "iCloud Mail only sends through smtp.mail.me.com.";
const CONNECT = "iCloud Mail could not connect to send.";
const SEND = "iCloud Mail did not accept the message.";
const RECIPIENT = "iCloud Mail refused a recipient address.";
const SECURE = "iCloud Mail did not offer an encrypted connection to send.";

const CONNECT_MS = 15_000;
const REPLY_MS = 30_000;
const LINE_CAP = 100_000;

export function smtpEndpoint(env) {
  const host = typeof env.ICLOUD_SMTP_HOST === "string" && env.ICLOUD_SMTP_HOST.length > 0 ? env.ICLOUD_SMTP_HOST : "smtp.mail.me.com";
  if (host === "smtp.mail.me.com") {
    if (env.ICLOUD_SMTP_PORT !== undefined && env.ICLOUD_SMTP_PORT !== "587") throw new Error(HOST);
    return { host, port: 587, rejectUnauthorized: true };
  }
  if (host === "127.0.0.1" || host === "localhost") {
    const raw = typeof env.ICLOUD_SMTP_PORT === "string" ? env.ICLOUD_SMTP_PORT : "";
    if (!/^\d+$/.test(raw)) throw new Error(HOST);
    const port = Number(raw);
    if (port < 1 || port > 65535) throw new Error(HOST);
    return { host, port, rejectUnauthorized: false };
  }
  throw new Error(HOST);
}

export async function sendMail(env, envelope, message) {
  const creds = credentials(env);
  const dest = smtpEndpoint(env);
  const plain = net.connect({ host: dest.host, port: dest.port });
  let conn = createConversation(plain);
  try {
    await waitConnect(plain);
    expect(await conn.reply(), [220], CONNECT);
    let hello = await conn.say("EHLO classify.invalid");
    expect(hello, [250], CONNECT);
    if (!hello.lines.some((line) => /^STARTTLS$/i.test(line.slice(4).trim()))) throw new Error(SECURE);
    expect(await conn.say("STARTTLS"), [220], SECURE);
    conn.detach();
    const secured = tls.connect({
      socket: plain,
      servername: dest.host === "127.0.0.1" || dest.host === "localhost" ? "localhost" : dest.host,
      rejectUnauthorized: dest.rejectUnauthorized,
    });
    await new Promise((resolve, reject) => {
      secured.once("secureConnect", resolve);
      secured.once("error", () => {
        reject(new Error(SECURE));
      });
    });
    conn = createConversation(secured);
    hello = await conn.say("EHLO classify.invalid");
    expect(hello, [250], CONNECT);
    const token = Buffer.from(`\u0000${creds.appleId}\u0000${creds.password}`, "utf8").toString("base64");
    const auth = await conn.say(`AUTH PLAIN ${token}`);
    if (auth.code === 535 || auth.code === 534) throw new Error(REJECTED);
    expect(auth, [235], CONNECT);
    expect(await conn.say(`MAIL FROM:<${envelope.from}>`), [250], SEND);
    for (const to of envelope.to) expect(await conn.say(`RCPT TO:<${to}>`), [250, 251], RECIPIENT);
    expect(await conn.say("DATA"), [354], SEND);
    const stuffed = message.replace(/\r\n\./g, "\r\n..").replace(/^\./, "..");
    expect(await conn.say(`${stuffed}${stuffed.endsWith("\r\n") ? "" : "\r\n"}.`), [250], SEND);
    try {
      await conn.say("QUIT");
    } catch {} // oxlint-disable-line no-empty
    conn.close();
  } catch (error) {
    conn.close();
    plain.destroy();
    throw error instanceof Error ? error : new Error(SEND);
  }
}

function expect(reply, codes, sentence) {
  if (!codes.includes(reply.code)) throw new Error(sentence);
}

function waitConnect(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(CONNECT));
    }, CONNECT_MS);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("error", () => {
      clearTimeout(timer);
      reject(new Error(CONNECT));
    });
  });
}

function createConversation(socket) {
  let buf = "";
  let failed = null;
  let waiter = null;
  const onData = (chunk) => {
    buf += chunk.toString("latin1");
    if (buf.length > LINE_CAP) fail(new Error(SEND));
    else pump();
  };
  const onError = () => {
    fail(new Error(SEND));
  };
  const onEnd = () => {
    if (waiter !== null) fail(new Error(SEND));
  };
  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("end", onEnd);

  function fail(error) {
    if (failed !== null) return;
    failed = error;
    if (waiter !== null) {
      clearTimeout(waiter.timer);
      const pending = waiter;
      waiter = null;
      pending.reject(error);
    }
  }

  function pump() {
    if (waiter === null) return;
    const lines = [];
    let rest = buf;
    while (true) {
      const end = rest.indexOf("\r\n");
      if (end < 0) return;
      const line = rest.slice(0, end);
      rest = rest.slice(end + 2);
      lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        buf = rest;
        clearTimeout(waiter.timer);
        const pending = waiter;
        waiter = null;
        pending.resolve({ code: Number(line.slice(0, 3)), lines });
        return;
      }
    }
  }

  const conversation = {
    reply() {
      if (failed !== null) return Promise.reject(failed);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          fail(new Error(SEND));
        }, REPLY_MS);
        waiter = { resolve, reject, timer };
        pump();
      });
    },
    async say(line) {
      if (failed !== null) throw failed;
      await new Promise((resolve, reject) => {
        socket.write(`${line}\r\n`, (error) => {
          if (error) reject(new Error(SEND));
          else resolve();
        });
      });
      return conversation.reply();
    },
    detach() {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("end", onEnd);
    },
    close() {
      conversation.detach();
      socket.destroy();
    },
  };
  return conversation;
}
