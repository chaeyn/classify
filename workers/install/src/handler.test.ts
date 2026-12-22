import { describe, expect, it } from "vitest";
import {
  CACHE_CONTROL,
  CONTENT_TYPE,
  handle,
  type R2Bucket,
  type R2ObjectBody,
} from "./handler.js";

const SCRIPT = "#!/bin/sh\necho test install\n";
const LLMS = "# Test\n\nInstall with one line.\n";

function fakeBucket(
  objects: Record<string, string>,
): R2Bucket & { calls: string[] } {
  const calls: string[] = [];
  const object = (key: string, text: string): R2ObjectBody => ({
    httpEtag: `"etag-${key}"`,
    size: new TextEncoder().encode(text).byteLength,
    body: new Response(text).body as ReadableStream<Uint8Array>,
  });
  return {
    calls,
    get(key, options) {
      calls.push(`get ${key}`);
      const text = objects[key];
      if (text === undefined) return Promise.resolve(null);
      const range = options?.range;
      if (range === undefined) return Promise.resolve(object(key, text));
      const part = text.slice(range.offset, range.offset + range.length);
      return Promise.resolve({
        ...object(key, text),
        body: object(key, part).body,
      });
    },
    head(key) {
      calls.push(`head ${key}`);
      const text = objects[key];
      if (text === undefined) return Promise.resolve(null);
      const { httpEtag, size } = object(key, text);
      return Promise.resolve({ httpEtag, size });
    },
  };
}

const bucket = () =>
  fakeBucket({
    "install.sh": SCRIPT,
    "llms.txt": LLMS,
    "desktop/0/latest/latest-mac.yml": "x",
  });
const req = (path: string, init?: RequestInit) =>
  new Request(`https://test-box.example.com${path}`, init);

describe("install worker", () => {
  it.each([
    ["/install.sh", "install.sh", SCRIPT],
    ["/llms.txt", "llms.txt", LLMS],
  ])("serves GET %s from the bucket root", async (path, key, text) => {
    const b = bucket();
    const res = await handle(req(path), b);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(CONTENT_TYPE);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("etag")).toBe(`"etag-${key}"`);
    expect(await res.text()).toBe(text);
    expect(b.calls).toEqual([`get ${key}`]);
  });

  it("answers HEAD with headers and no body, without reading the object", async () => {
    const b = bucket();
    const res = await handle(req("/install.sh", { method: "HEAD" }), b);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(CONTENT_TYPE);
    expect(res.headers.get("etag")).toBe('"etag-install.sh"');
    expect(res.headers.get("content-length")).toBe(String(SCRIPT.length));
    expect(res.body).toBeNull();
    expect(b.calls).toEqual(["head install.sh"]);
  });

  it("answers 304 when If-None-Match carries the current etag", async () => {
    const res = await handle(
      req("/install.sh", {
        headers: { "if-none-match": 'W/"etag-install.sh"' },
      }),
      bucket(),
    );
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"etag-install.sh"');
    expect(await res.text()).toBe("");
    const stale = await handle(
      req("/install.sh", { headers: { "if-none-match": '"old"' } }),
      bucket(),
    );
    expect(stale.status).toBe(200);
  });

  it.each([
    "/install",
    "/install.sh/",
    "/INSTALL.SH",
    "/desktop/0/latest/latest-mac.yml",
    "/.env",
    "/site/",
  ])("answers 404 for %s without reading the bucket", async (path) => {
    const b = bucket();
    const res = await handle(req(path), b);
    expect(res.status).toBe(404);
    expect(b.calls).toEqual([]);
  });

  it.each(["POST", "PUT", "DELETE", "PATCH", "OPTIONS"])(
    "answers 405 for %s",
    async (method) => {
      const b = bucket();
      const res = await handle(req("/install.sh", { method }), b);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
      expect(b.calls).toEqual([]);
    },
  );

  it.each(["/ko", "/ko/"])("sends %s to the Korean page", async (path) => {
    const b = bucket();
    const res = await handle(req(path), b);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/ko.html");
    expect(b.calls).toEqual([]);
  });

  it("answers 404 when the object is missing", async () => {
    const empty = fakeBucket({});
    expect((await handle(req("/install.sh"), empty)).status).toBe(404);
    expect(
      (await handle(req("/llms.txt", { method: "HEAD" }), empty)).status,
    ).toBe(404);
  });

  it.each([
    ["/", "site/index.html", "text/html; charset=utf-8", "public, max-age=300"],
    [
      "/index.html",
      "site/index.html",
      "text/html; charset=utf-8",
      "public, max-age=300",
    ],
    [
      "/styles.css",
      "site/styles.css",
      "text/css; charset=utf-8",
      "public, max-age=3600",
    ],
    [
      "/assets/hero.png",
      "site/assets/hero.png",
      "image/png",
      "public, max-age=3600",
    ],
    [
      "/fonts/Geist-Variable.woff2",
      "site/fonts/Geist-Variable.woff2",
      "font/woff2",
      "public, max-age=3600",
    ],
    [
      "/oauth/client-metadata.json",
      "site/oauth/client-metadata.json",
      "application/json",
      "public, max-age=300",
    ],
    [
      "/robots.txt",
      "site/robots.txt",
      "text/plain; charset=utf-8",
      "public, max-age=300",
    ],
  ])(
    "serves the landing page file %s from %s",
    async (path, key, type, cache) => {
      const b = fakeBucket({ [key]: "page" });
      const res = await handle(req(path), b);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(type);
      expect(res.headers.get("cache-control")).toBe(cache);
      expect(await res.text()).toBe("page");
      expect(b.calls).toEqual([`get ${key}`]);
    },
  );

  it("answers 404 for a landing page file that is not in the bucket", async () => {
    const b = fakeBucket({});
    expect((await handle(req("/missing.css"), b)).status).toBe(404);
    expect(b.calls).toEqual(["get site/missing.css"]);
  });

  describe("video byte ranges", () => {
    const clip = () => fakeBucket({ "site/assets/demo.mp4": "0123456789" });
    const ask = (range: string, headers = {}) =>
      handle(
        req("/assets/demo.mp4", { headers: { range, ...headers } }),
        clip(),
      );

    it("serves a whole video and says it takes ranges", async () => {
      const res = await handle(req("/assets/demo.mp4"), clip());
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("video/mp4");
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect(await res.text()).toBe("0123456789");
    });

    it.each([
      ["bytes=0-1", "01", "bytes 0-1/10"],
      ["bytes=4-", "456789", "bytes 4-9/10"],
      ["bytes=-3", "789", "bytes 7-9/10"],
      ["bytes=8-99", "89", "bytes 8-9/10"],
    ])("answers %s with a part", async (range, text, sent) => {
      const res = await ask(range);
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(sent);
      expect(res.headers.get("content-length")).toBe(String(text.length));
      expect(await res.text()).toBe(text);
    });

    it.each(["bytes=10-", "bytes=-0"])("answers 416 for %s", async (range) => {
      const res = await ask(range);
      expect(res.status).toBe(416);
      expect(res.headers.get("content-range")).toBe("bytes */10");
    });

    it.each(["bytes=5-2", "bytes=0-1,3-4", "bytes=-", "items=0-1"])(
      "ignores %s",
      async (range) => {
        expect((await ask(range)).status).toBe(200);
      },
    );

    it("sends the whole file when if-range names an older one", async () => {
      expect((await ask("bytes=0-1", { "if-range": '"old"' })).status).toBe(
        200,
      );
    });
  });

  it("ignores the query string", async () => {
    const res = await handle(req("/install.sh?v=1"), bucket());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SCRIPT);
  });
});
