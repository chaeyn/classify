import https from "node:https";

export const DAV_NS = "DAV:";
export const CALDAV_NS = "urn:ietf:params:xml:ns:caldav";
export const CARDDAV_NS = "urn:ietf:params:xml:ns:carddav";

const REJECTED = "The app-specific password was rejected. Open https://appleid.apple.com, then Sign-In and Security, then App-Specific Passwords. Do not use the Apple ID password.";
const NEEDS = "iCloud needs an Apple ID email and an app-specific password.";
const CONNECT = "iCloud could not connect.";
const READ = "iCloud did not answer as expected.";
const FOREIGN = "iCloud pointed to a server that is not iCloud, so the request was not sent.";

const TIMEOUT_MS = 20_000;
const BODY_CAP = 16_000_000;
const REDIRECTS = 3;

const SERVICES = {
  caldav: { host: "caldav.icloud.com", env: "ICLOUD_CALDAV_URL" },
  carddav: { host: "contacts.icloud.com", env: "ICLOUD_CARDDAV_URL" },
};

export function davEndpoint(env, service) {
  const spec = SERVICES[service];
  const raw = typeof env[spec.env] === "string" ? env[spec.env] : "";
  const refused = `iCloud only connects to ${spec.host}.`;
  if (raw.length === 0) return { base: new URL(`https://${spec.host}/`), loopback: false };
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(refused);
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") throw new Error(refused);
  if ((url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port !== "") {
    return { base: new URL(url.origin + "/"), loopback: true };
  }
  if (url.hostname === spec.host && url.port === "") return { base: new URL(`https://${spec.host}/`), loopback: false };
  throw new Error(refused);
}

export function davCredentials(env) {
  const appleId = typeof env.ICLOUD_APPLE_ID === "string" ? env.ICLOUD_APPLE_ID.trim() : "";
  const password = typeof env.ICLOUD_APP_PASSWORD === "string" ? env.ICLOUD_APP_PASSWORD : "";
  if (appleId.length === 0 || password.length === 0) throw new Error(NEEDS);
  return { appleId, password };
}

export function allowedUrl(endpoint, url) {
  if (endpoint.loopback) return url.origin === endpoint.base.origin;
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  return url.hostname === "icloud.com" || url.hostname.endsWith(".icloud.com");
}

export class DavClient {
  constructor(endpoint, creds) {
    this.endpoint = endpoint;
    this.auth = `Basic ${Buffer.from(`${creds.appleId}:${creds.password}`, "utf8").toString("base64")}`;
  }

  async request(method, target, options = {}) {
    let url = target instanceof URL ? target : new URL(target, this.endpoint.base);
    for (let hop = 0; hop <= REDIRECTS; hop += 1) {
      if (!allowedUrl(this.endpoint, url)) throw new Error(FOREIGN);
      const response = await send(method, url, this.auth, this.endpoint.loopback, options);
      if ([301, 302, 307, 308].includes(response.status) && typeof response.headers.location === "string") {
        url = new URL(response.headers.location, url);
        continue;
      }
      if (response.status === 401) throw new Error(REJECTED);
      return { ...response, url };
    }
    throw new Error(READ);
  }

  async multistatus(method, target, depth, body) {
    const response = await this.request(method, target, {
      headers: { Depth: String(depth), "Content-Type": "application/xml; charset=utf-8" },
      body,
    });
    if (response.status !== 207) throw new Error(READ);
    return { url: response.url, responses: parseMultistatus(response.text, response.url) };
  }
}

function send(method, url, auth, loopback, options) {
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : Buffer.from(options.body, "utf8");
    const headers = {
      Authorization: auth,
      "User-Agent": "classify-icloud/1.0",
      Accept: "*/*",
      ...(options.headers ?? {}),
      ...(body === undefined ? {} : { "Content-Length": String(body.length) }),
    };
    const request = https.request(
      url,
      { method, headers, rejectUnauthorized: !loopback, timeout: TIMEOUT_MS },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > BODY_CAP) {
            request.destroy();
            reject(new Error(READ));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
        response.on("error", () => {
          reject(new Error(CONNECT));
        });
      },
    );
    request.on("timeout", () => {
      request.destroy(new Error(CONNECT));
    });
    request.on("error", () => {
      reject(new Error(CONNECT));
    });
    if (body !== undefined) request.write(body);
    request.end();
  });
}

export async function discoverHome(client, homeNs, homeLocal) {
  const root = await client.multistatus(
    "PROPFIND",
    client.endpoint.base,
    0,
    propfind(`<d:current-user-principal/>`),
  );
  const principalHref = hrefIn(root.responses, DAV_NS, "current-user-principal");
  if (principalHref === null) throw new Error(READ);
  const principalUrl = new URL(principalHref, root.url);
  const prefix = homeNs === CALDAV_NS ? "c" : "a";
  const principal = await client.multistatus("PROPFIND", principalUrl, 0, propfind(`<${prefix}:${homeLocal}/>`));
  const homeHref = hrefIn(principal.responses, homeNs, homeLocal);
  if (homeHref === null) throw new Error(READ);
  const home = new URL(homeHref, principal.url);
  if (!home.pathname.endsWith("/")) home.pathname += "/";
  if (!allowedUrl(client.endpoint, home)) throw new Error(FOREIGN);
  return home;
}

export function propfind(props) {
  return `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${CALDAV_NS}" xmlns:a="${CARDDAV_NS}" xmlns:i="http://apple.com/ns/ical/"><d:prop>${props}</d:prop></d:propfind>`;
}

function hrefIn(responses, ns, local) {
  for (const response of responses) {
    const prop = response.props.get(`${ns}|${local}`);
    if (prop === undefined) continue;
    const href = childOf(prop, DAV_NS, "href");
    if (href !== null && href.text.trim().length > 0) return href.text.trim();
  }
  return null;
}

export function parseMultistatus(text, base) {
  const root = parseXml(text);
  if (root.ns !== DAV_NS || root.local !== "multistatus") throw new Error(READ);
  const out = [];
  for (const response of childrenOf(root, DAV_NS, "response")) {
    const href = childOf(response, DAV_NS, "href");
    if (href === null) continue;
    let url;
    try {
      url = new URL(href.text.trim(), base);
    } catch {
      continue;
    }
    const props = new Map();
    for (const propstat of childrenOf(response, DAV_NS, "propstat")) {
      const status = childOf(propstat, DAV_NS, "status");
      if (status !== null && !/\s2\d\d\s/.test(` ${status.text} `)) continue;
      const prop = childOf(propstat, DAV_NS, "prop");
      if (prop === null) continue;
      for (const item of prop.children) props.set(`${item.ns}|${item.local}`, item);
    }
    out.push({ url, props });
  }
  return out;
}

export function childOf(element, ns, local) {
  return element.children.find((item) => item.ns === ns && item.local === local) ?? null;
}

export function childrenOf(element, ns, local) {
  return element.children.filter((item) => item.ns === ns && item.local === local);
}

export function parseXml(text) {
  const stack = [];
  let root = null;
  let index = 0;
  const scopes = [{ xml: "http://www.w3.org/XML/1998/namespace" }];
  while (index < text.length) {
    const open = text.indexOf("<", index);
    if (open < 0) {
      if (stack.length > 0) stack[stack.length - 1].text += decodeEntities(text.slice(index));
      break;
    }
    if (open > index && stack.length > 0) stack[stack.length - 1].text += decodeEntities(text.slice(index, open));
    if (text.startsWith("<?", open)) {
      index = endOf(text, "?>", open);
      continue;
    }
    if (text.startsWith("<!--", open)) {
      index = endOf(text, "-->", open);
      continue;
    }
    if (text.startsWith("<![CDATA[", open)) {
      const end = text.indexOf("]]>", open);
      if (end < 0) throw new Error(READ);
      if (stack.length > 0) stack[stack.length - 1].text += text.slice(open + 9, end);
      index = end + 3;
      continue;
    }
    if (text.startsWith("<!", open)) throw new Error(READ);
    const close = text.indexOf(">", open);
    if (close < 0) throw new Error(READ);
    const raw = text.slice(open + 1, close);
    index = close + 1;
    if (raw.startsWith("/")) {
      const element = stack.pop();
      scopes.pop();
      if (element === undefined) throw new Error(READ);
      if (stack.length === 0) root = element;
      continue;
    }
    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (nameMatch === null) throw new Error(READ);
    const attrs = {};
    const attrPattern = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let match;
    while ((match = attrPattern.exec(body.slice(nameMatch[1].length))) !== null) {
      attrs[match[1]] = decodeEntities(match[3] ?? match[4] ?? "");
    }
    const scope = { ...scopes[scopes.length - 1] };
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "xmlns") scope[""] = value;
      else if (key.startsWith("xmlns:")) scope[key.slice(6)] = value;
    }
    const qname = nameMatch[1];
    const colon = qname.indexOf(":");
    const prefix = colon < 0 ? "" : qname.slice(0, colon);
    const local = colon < 0 ? qname : qname.slice(colon + 1);
    const element = { ns: scope[prefix] ?? "", local, attrs, children: [], text: "" };
    if (stack.length > 0) stack[stack.length - 1].children.push(element);
    if (selfClosing) {
      if (stack.length === 0) root = element;
      continue;
    }
    stack.push(element);
    scopes.push(scope);
    if (stack.length > 64) throw new Error(READ);
  }
  if (root === null || stack.length > 0) throw new Error(READ);
  return root;
}

function endOf(text, marker, from) {
  const end = text.indexOf(marker, from);
  if (end < 0) throw new Error(READ);
  return end + marker.length;
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (whole, name) => {
    if (name === "lt") return "<";
    if (name === "gt") return ">";
    if (name === "amp") return "&";
    if (name === "quot") return '"';
    if (name === "apos") return "'";
    const code = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function escapeXml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
}
