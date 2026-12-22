import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { brotliDecompressSync } from "node:zlib";
import { decodePng } from "./app-icons.mjs";
import { labels } from "./site-screenshots.mjs";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "web");

const read = (name) => readFileSync(path.join(web, name), "utf8");
const pages = ["index.html", "ko.html"];

for (const name of pages) test(`${name}: the site has no spec banner`, () => {
  const html = read(name);
  assert.doesNotMatch(html, /spec-banner/);
  assert.doesNotMatch(html, /Every feature starts with a spec/);
  assert.doesNotMatch(html, /docs\/specs\/(0028|0006|0029)-/);
  assert.doesNotMatch(html, /tree\/main\/docs\/(specs|adr)/);
});

for (const name of pages) test(`${name}: the head links the current app icon`, () => {
  const html = read(name);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="32x32" href="\.\/favicon-32\.png" \/>/);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="192x192" href="\.\/favicon-192\.png" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\.\/apple-touch-icon\.png" \/>/);
  assert.doesNotMatch(html, /favicon\.svg/);
  assert.equal(existsSync(path.join(web, "favicon.svg")), false);
});

for (const name of pages) test(`${name}: the header mark is the app icon and the page has no spec-first text`, () => {
  const html = read(name);
  assert.match(html, /<img\s+class="brand-mark"\s+src="\.\/brand-mark\.png"/);
  assert.doesNotMatch(html, /class="brand-mark"[^>]*viewBox/);
  assert.doesNotMatch(html, /docs\/specs|spec-first|terminal-spec/);
});

test("the generated site icons are square PNGs at the linked sizes", () => {
  const icons = {
    "favicon-32.png": 32,
    "favicon-192.png": 192,
    "apple-touch-icon.png": 180,
    "brand-mark.png": 96,
  };
  for (const [name, size] of Object.entries(icons)) {
    const image = decodePng(readFileSync(path.join(web, name)));
    assert.equal(image.width, size, name);
    assert.equal(image.height, size, name);
    assert.equal(image.colorType, 6, name);
  }
});

const classes = (html) => [...html.matchAll(/<(?:div|section|article|header|footer|main|details)[^>]*? class="([^"]+)"/g)].map((match) => match[1]);
const sprite = (html) => html.slice(html.indexOf('<svg class="sprite"'), html.indexOf('<div class="hero"'));
const count = (html, pattern) => [...html.matchAll(pattern)].length;

test("both pages have the same structure, bots, and entrances", () => {
  const [en, ko] = pages.map(read);
  assert.deepEqual(classes(ko), classes(en));
  assert.equal(sprite(ko), sprite(en));
  assert.equal(count(ko, / data-enter/g), count(en, / data-enter/g));
  assert.deepEqual([...ko.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]), [...en.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
});

test("each page names itself, links to the other language, and is in the sitemap", () => {
  const site = "https://classify.chaeyn.com/";
  const expected = [
    { name: "index.html", lang: "en", locale: "en_US", url: site, link: '<a href="./ko.html" lang="ko" hreflang="ko">한국어</a>' },
    { name: "ko.html", lang: "ko", locale: "ko_KR", url: `${site}ko.html`, link: '<a href="./" lang="en" hreflang="en">English</a>' },
  ];
  for (const { name, lang, locale, url, link } of expected) {
    const html = read(name);
    assert.ok(html.includes(`<html lang="${lang}">`), name);
    assert.ok(html.includes(`<link rel="canonical" href="${url}" />`), name);
    assert.ok(html.includes(`<meta property="og:url" content="${url}" />`), name);
    assert.ok(html.includes(`<meta property="og:locale" content="${locale}" />`), name);
    assert.ok(html.includes(`<link rel="alternate" hreflang="en" href="${site}" />`), name);
    assert.ok(html.includes(`<link rel="alternate" hreflang="ko" href="${site}ko.html" />`), name);
    assert.ok(html.includes(`<link rel="alternate" hreflang="x-default" href="${site}" />`), name);
    assert.equal(html.split(link).length - 1, 3, `${name} links to the other language in the header, the menu, and the footer`);
    assert.ok(read("sitemap.xml").includes(`<loc>${url}</loc>`), name);
  }
});

function mappedCharacters(woff2) {
  const tables = [];
  let at = 48;
  const base128 = () => {
    let value = 0;
    for (;;) {
      const byte = woff2[at++];
      value = value * 128 + (byte & 127);
      if (byte < 128) return value;
    }
  };
  for (let i = 0; i < woff2.readUInt16BE(12); i += 1) {
    const flags = woff2[at++];
    const known = flags & 63;
    const tag = known === 63 ? woff2.toString("latin1", at, (at += 4)) : known;
    let size = base128();
    const outline = tag === 10 || tag === 11;
    if (outline ? flags >> 6 === 0 : flags >> 6 !== 0) size = base128();
    tables.push({ tag, size });
  }
  const data = brotliDecompressSync(woff2.subarray(at, at + woff2.readUInt32BE(20)));
  const start = tables.slice(0, tables.findIndex(({ tag }) => tag === 0)).reduce((sum, { size }) => sum + size, 0);
  const found = new Set();
  for (let i = 0; i < data.readUInt16BE(start + 2); i += 1) {
    const table = start + data.readUInt32BE(start + 8 + i * 8);
    if (data.readUInt16BE(table) !== 4) continue;
    const segments = data.readUInt16BE(table + 6);
    for (let s = 0; s < segments; s += 2) {
      const end = data.readUInt16BE(table + 14 + s);
      const first = data.readUInt16BE(table + 16 + segments + s);
      for (let code = first; code <= end && code !== 0xffff; code += 1) found.add(String.fromCharCode(code));
    }
  }
  return found;
}

test("the Korean font file has every Hangul syllable the Korean page can show", () => {
  const font = mappedCharacters(readFileSync(path.join(web, "fonts", "WantedSans-Hangul.woff2")));
  const used = new Set(`${read("ko.html")}${read("app.js")}`.match(/[가-힣]/g));
  assert.ok(used.size > 100);
  assert.deepEqual([...used].filter((syllable) => !font.has(syllable)), [], "rebuild it with the command in docs/design/web-pages.md");
});

test("only the Korean page loads the Korean font", () => {
  assert.ok(read("ko.html").includes('href="./fonts/WantedSans-Hangul.woff2"'));
  assert.ok(!read("index.html").includes("WantedSans"));
});

for (const name of pages) test(`${name}: team routing comes first after the hero, and basic features come after the demo`, () => {
  const html = read(name);
  const main = html.slice(html.indexOf('<main id="main">'));
  const sections = [...main.matchAll(/<section class="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(sections, ["routing", "proof", "features", "film", "tools", "hand", "home", "start", "bring", "jobs", "cost", "faq", "final"]);
  assert.match(html, /<h1>[^<]+<span>[^<]+<\/span><\/h1>/);
  assert.doesNotMatch(html, /Your own AI bots, <span>on your machines|testimonial|TODO/i);
});

for (const name of pages) test(`${name}: the routing diagram has four steps, and the bot that takes the post answers it`, () => {
  const html = read(name);
  assert.equal(count(html, /class="flow-step /g), 4);
  const members = [...html.matchAll(/class="member is-(\w+)"[\s\S]*?<b>([^<]+)<\/b>/g)];
  assert.deepEqual(members.map(([, role]) => role), ["skip", "read", "answer", "skip", "skip"]);
  const [, speaker] = /class="report">[\s\S]*?<b>([^<]+)<\/b>/.exec(html);
  assert.equal(speaker, members.find(([, role]) => role === "answer")[2]);
  assert.equal(count(html, /type="radio" name="mention"/g), 3);
  assert.ok(html.includes("data-fix-button"));
});

for (const name of pages) test(`${name}: the demo is an MP4 that waits for a click`, () => {
  const [tag] = /<video[^>]*>/.exec(read(name));
  assert.match(tag, /preload="none" controls muted playsinline/);
  for (const [, file] of tag.matchAll(/(?:src|poster)="\.\/([^"]+)"/g)) assert.ok(existsSync(path.join(web, file)), file);
  const clip = readFileSync(path.join(web, /src="\.\/([^"]+\.mp4)"/.exec(tag)[1]));
  assert.ok(clip.length < 2 * 1024 * 1024);
  assert.ok(clip.indexOf("moov") < clip.indexOf("mdat"), "the index comes before the frames");
});

test("only the English page opens the visitor's language, and a picked one wins", () => {
  assert.doesNotMatch(read("ko.html"), /location\.replace/);
  const [, script] = /<script>([\s\S]*?)<\/script>/.exec(read("index.html"));
  const visit = ({ language, picked = null, referrer = "", blocked = false, at = "https://example.com/" }) => {
    let went = null;
    const url = new URL(at);
    runInNewContext(script, {
      URL,
      navigator: { language },
      document: { referrer },
      location: { href: url.href, search: url.search, hash: url.hash, replace: (to) => (went = to) },
      localStorage: {
        getItem: () => {
          if (blocked) throw new Error("blocked");
          return picked;
        },
      },
    });
    return went;
  };
  const korean = "https://example.com/ko.html";
  assert.equal(visit({ language: "ko-KR" }), korean);
  assert.equal(visit({ language: "ko", at: "https://example.com/index.html?a=1#start" }), `${korean}?a=1#start`);
  assert.equal(visit({ language: "en-US" }), null);
  assert.equal(visit({ language: "kok-IN" }), null);
  assert.equal(visit({ language: "ko-KR", picked: "en" }), null);
  assert.equal(visit({ language: "en-US", picked: "ko" }), korean);
  assert.equal(visit({ language: "ko-KR", blocked: true }), korean);
  assert.equal(visit({ language: "ko-KR", blocked: true, referrer: korean }), null);
});

test("the page names the routing controls as the app does", () => {
  for (const [name, lang] of [["index.html", "en"], ["ko.html", "ko"]]) {
    const { answer, classifying } = labels(lang);
    assert.ok(read(name).includes(answer), `${name} lacks ${answer}`);
    assert.ok(read(name).includes(`<b>${classifying}</b>`), `${name} lacks ${classifying}`);
  }
});

test("the benchmark note matches the benchmark", () => {
  const doc = readFileSync(path.join(web, "..", "..", "docs", "benchmarks", "team-routing.md"), "utf8");
  const labelled = doc.slice(doc.indexOf("### Labelled set (57 posts)"), doc.indexOf("### Synthetic threads"));
  const row = (label) => labelled.split("\n").find((line) => line.startsWith(`| ${label} |`)).split("|").map((cell) => cell.trim());
  const [, , allTurns, , jevTurns] = row("Turns/post");
  const [, , allOther, , jevOther] = row("Context pollution");
  const seconds = (Number(row("Latency p50 / p95")[4].split(" / ")[0]) / 1000).toFixed(2);
  for (const name of pages) {
    const html = read(name);
    const note = html.slice(html.indexOf('class="routing-note"'), html.indexOf("</section>", html.indexOf('class="routing-note"')));
    for (const figure of ["57", allTurns, jevTurns, allOther.replace(".0%", "%"), jevOther, seconds]) assert.ok(note.includes(figure), `${name} lacks ${figure}`);
    assert.ok(note.includes("docs/benchmarks/team-routing.md"));
  }
});

test("nothing is hidden until the script has seen it below the window", () => {
  for (const name of pages) assert.doesNotMatch(read(name), /data-enter="/);
  const css = read("styles.css");
  const motion = css.indexOf("@media screen and (prefers-reduced-motion: no-preference)");
  const waiting = [...css.matchAll(/data-enter="wait"/g)].map((match) => match.index);
  assert.ok(waiting.length > 0 && waiting.every((index) => index > motion && index < css.indexOf("@media (prefers-reduced-motion: reduce)")));
});
