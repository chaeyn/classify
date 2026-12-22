type R2Object = {
  readonly httpEtag: string;
  readonly size: number;
};

export type R2ObjectBody = R2Object & {
  readonly body: ReadableStream<Uint8Array>;
};

type ByteRange = { readonly offset: number; readonly length: number };

export type R2Bucket = {
  get(
    key: string,
    options?: { readonly range: ByteRange },
  ): Promise<R2ObjectBody | null>;
  head(key: string): Promise<R2Object | null>;
};

export type Bindings = {
  readonly BUCKET: R2Bucket;
};

const FILES: Readonly<Record<string, string>> = {
  "/install.sh": "install.sh",
  "/llms.txt": "llms.txt",
};

export const CONTENT_TYPE = "text/plain; charset=utf-8";
export const CACHE_CONTROL = "public, max-age=300";
const SITE_PREFIX = "site/";
const ASSET_CACHE_CONTROL = "public, max-age=3600";

const HTML_TYPE = "text/html; charset=utf-8";

const SITE_TYPES: ReadonlyMap<string, string> = new Map([
  ["html", HTML_TYPE],
  ["css", "text/css; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["webp", "image/webp"],
  ["mp4", "video/mp4"],
  ["ico", "image/x-icon"],
  ["woff2", "font/woff2"],
  ["txt", CONTENT_TYPE],
  ["xml", "application/xml; charset=utf-8"],
  ["json", "application/json"],
]);

const SHORT_CACHE = new Set(["html", "txt", "xml", "json"]);

type Target = {
  readonly key: string;
  readonly type: string;
  readonly cache: string;
};

const SITE_PATH =
  /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.([a-z0-9]+)$/;

function target(path: string): Target | undefined {
  const file = Object.hasOwn(FILES, path) ? FILES[path] : undefined;
  if (file !== undefined) {
    return { key: file, type: CONTENT_TYPE, cache: CACHE_CONTROL };
  }
  if (path === "/" || path === "/index.html") {
    return {
      key: `${SITE_PREFIX}index.html`,
      type: HTML_TYPE,
      cache: CACHE_CONTROL,
    };
  }
  const ext = SITE_PATH.exec(path)?.[1];
  if (ext === undefined || path.includes("..")) return undefined;
  const type = SITE_TYPES.get(ext);
  if (type === undefined) return undefined;
  const cache = SHORT_CACHE.has(ext) ? CACHE_CONTROL : ASSET_CACHE_CONTROL;
  return { key: `${SITE_PREFIX}${path.slice(1)}`, type, cache };
}

function plain(
  status: number,
  text: string,
  extra: Record<string, string> = {},
): Response {
  return new Response(text, {
    status,
    headers: {
      "content-type": CONTENT_TYPE,
      "cache-control": "no-store",
      ...extra,
    },
  });
}

function etagMatches(header: string | null, etag: string): boolean {
  if (header === null) return false;
  const bare = (tag: string) => tag.trim().replace(/^W\//, "");
  return header
    .split(",")
    .some((tag) => tag.trim() === "*" || bare(tag) === bare(etag));
}

function byteRange(
  header: string,
  size: number,
): ByteRange | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return null;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return null;
  if (first !== "" && last !== "" && Number(last) < Number(first)) return null;
  const offset =
    first === "" ? Math.max(0, size - Number(last)) : Number(first);
  const end =
    first === "" || last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return offset > end ? "unsatisfiable" : { offset, length: end - offset + 1 };
}

function served(object: R2Object, found: Target): Record<string, string> {
  return {
    "content-type": found.type,
    "cache-control": found.cache,
    etag: object.httpEtag,
    ...(found.type.startsWith("video/") ? { "accept-ranges": "bytes" } : {}),
  };
}

export async function handle(
  request: Request,
  bucket: R2Bucket,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/ko" || path === "/ko/") {
    return plain(301, "moved to /ko.html\n", {
      location: "/ko.html",
      "cache-control": CACHE_CONTROL,
    });
  }
  const found = target(path);
  if (found === undefined) return plain(404, "not found\n");
  const key = found.key;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return plain(405, "method not allowed\n", { allow: "GET, HEAD" });
  }
  const ifNoneMatch = request.headers.get("if-none-match");
  if (request.method === "HEAD") {
    const object = await bucket.head(key);
    if (object === null) return plain(404, "not found\n");
    const status = etagMatches(ifNoneMatch, object.httpEtag) ? 304 : 200;
    return new Response(null, {
      status,
      headers: {
        ...served(object, found),
        "content-length": String(object.size),
      },
    });
  }
  const wanted = request.headers.get("range");
  if (
    wanted !== null &&
    ifNoneMatch === null &&
    found.type.startsWith("video/")
  ) {
    const whole = await bucket.head(key);
    if (whole === null) return plain(404, "not found\n");
    const ifRange = request.headers.get("if-range");
    const range =
      ifRange === null || ifRange === whole.httpEtag
        ? byteRange(wanted, whole.size)
        : null;
    if (range === "unsatisfiable") {
      return plain(416, "range not satisfiable\n", {
        "content-range": `bytes */${String(whole.size)}`,
      });
    }
    if (range !== null) {
      const part = await bucket.get(key, { range });
      if (part === null) return plain(404, "not found\n");
      if (part.httpEtag === whole.httpEtag) {
        return new Response(part.body, {
          status: 206,
          headers: {
            ...served(part, found),
            "content-length": String(range.length),
            "content-range": `bytes ${String(range.offset)}-${String(range.offset + range.length - 1)}/${String(whole.size)}`,
          },
        });
      }
      await part.body.cancel();
    }
  }
  const object = await bucket.get(key);
  if (object === null) return plain(404, "not found\n");
  if (etagMatches(ifNoneMatch, object.httpEtag)) {
    await object.body.cancel();
    return new Response(null, { status: 304, headers: served(object, found) });
  }
  return new Response(object.body, {
    status: 200,
    headers: served(object, found),
  });
}
