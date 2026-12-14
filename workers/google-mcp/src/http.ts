const NO_STORE = "no-store";

export function json(body: unknown, status = 200, extra?: Readonly<Record<string, string>>): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": NO_STORE });
  if (extra !== undefined) {
    for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function html(body: string, status = 200, cookies: readonly string[] = []): Response {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": NO_STORE,
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(body, { status, headers });
}

export function redirect(location: string, cookies: readonly string[] = []): Response {
  const headers = new Headers({ location, "cache-control": NO_STORE });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export function empty(status: number, extra?: Readonly<Record<string, string>>): Response {
  const headers = new Headers({ "cache-control": NO_STORE });
  if (extra !== undefined) {
    for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  }
  return new Response(null, { status, headers });
}

export function oauthError(error: string, description: string, status: number): Response {
  return json({ error, error_description: description }, status);
}

export function readCookie(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) return decodeURIComponent(trimmed.slice(eq + 1));
  }
  return null;
}

export function setCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  const suffix = secure ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(maxAge)}${suffix}`;
}

export async function readLimited(request: Request, max: number): Promise<string | null> {
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > max) return null;
  const text = await request.text();
  if (text.length > max) return null;
  return text;
}

export function clientIp(request: Request): string {
  const header = request.headers.get("cf-connecting-ip");
  if (header === null) return "unknown";
  const value = header.trim();
  if (value.length < 1 || value.length > 64) return "unknown";
  return value;
}

export function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-expose-headers", "WWW-Authenticate");
  return new Response(response.body, { status: response.status, headers });
}

export function corsPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
      "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
      "access-control-max-age": "600",
      "cache-control": NO_STORE,
    },
  });
}
