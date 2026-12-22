#!/usr/bin/env node
// Draws the link preview image of each landing page from the page's own title, bots, fonts, and colours.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "./bench-desktop.mjs";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "web");

export const CARD = { width: 1200, height: 630, scale: 2 };
export const CARDS = [
  {
    page: "index.html",
    file: "assets/share-card.png",
    title: ["Your own team", "of AI bots,", "in one chat."],
    ask: "We launch Friday!",
    answers: ["Checked 3 rivals.", "Pricing is ready.", "On-call is set."],
  },
  {
    page: "ko.html",
    file: "assets/ko/share-card.png",
    title: ["한 방에 모인", "내 AI 봇 팀"],
    ask: "금요일에 출시하자!",
    answers: ["경쟁사 알아봤어요", "가격 정리했어요", "당직도 정했어요"],
  },
];

const STYLE = `
  html, body { margin: 0; width: ${CARD.width}px; height: ${CARD.height}px; overflow: hidden; }
  body { position: relative; background: var(--cl-hero); color: var(--cl-hero-ink); }
  h1 { margin: 0; font-size: 90px; line-height: 1; white-space: nowrap; }
  h1 span { display: block; }
  :lang(ko) h1 { font-size: 112px; line-height: 1.14; }
  .card-copy { position: absolute; top: 0; bottom: 0; left: 56px; display: flex; flex-direction: column; justify-content: center; gap: 36px; }
  .card-name { display: flex; align-items: center; gap: 20px; font: 800 64px/1 var(--cl-font-display); letter-spacing: -0.02em; }
  .card-name img { width: 92px; height: 92px; border-radius: 22%; }
  .card-room { position: absolute; top: 124px; right: 40px; bottom: -48px; width: 500px; }
  .card-row { position: absolute; right: 14px; bottom: calc(100% - 30px); left: 14px; display: flex; justify-content: space-between; }
  .card-row .bot { width: 118px; }
  .card-chat { position: relative; display: flex; flex-direction: column; gap: 24px; box-sizing: border-box; height: 100%; padding: 40px 28px; border-radius: 44px; background: #ffffff; box-shadow: var(--cl-shadow-window); }
  .card-chat p { margin: 0; padding: 24px 28px; border-radius: 36px; color: var(--cl-ink); font: 650 36px/1.2 var(--cl-font-body); letter-spacing: -0.01em; white-space: nowrap; }
  .card-chat .card-ask { align-self: flex-end; border-bottom-right-radius: 8px; background: var(--cl-action); color: var(--cl-action-ink); }
  .card-answer { display: flex; align-items: center; gap: 14px; }
  .card-answer .bot { flex: none; width: 84px; }
  .card-answer p { border-bottom-left-radius: 8px; }
  .card-answer:nth-child(2) p { background: var(--cl-mint); }
  .card-answer:nth-child(3) p { background: var(--cl-butter); }
  .card-answer:nth-child(4) p { background: var(--cl-lilac); }
`;

export function cardHtml(html, { title, ask, answers }) {
  const lang = /<html lang="(\w+)"/.exec(html)[1];
  const bot = (shape, colour) => {
    const [, box, drawing] = new RegExp(`<symbol id="bot-${shape}" viewBox="([^"]+)">([\\s\\S]*?)</symbol>`).exec(html);
    return `<svg id="bot-${shape}" class="bot bot-${colour}" viewBox="${box}">${drawing}</svg>`;
  };
  const answer = (drawing, words) => `<div class="card-answer">${drawing}<p>${words}</p></div>`;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8" /><base href="${pathToFileURL(web).href}/" />
<link rel="stylesheet" href="./styles.css" /><style>${STYLE}</style></head><body>
<div class="card-copy"><div class="card-name"><img src="./apple-touch-icon.png" alt="" />Classify</div><h1>${title.map((line) => `<span>${line}</span>`).join("")}</h1></div>
<div class="card-room"><div class="card-row">${bot("flower", "ink")}${bot("pebble", "mint")}${bot("block", "lilac")}${bot("hex", "butter")}</div>
<div class="card-chat"><p class="card-ask">${ask}</p>${answer(bot("pebble", "mint"), answers[0])}${answer(bot("hex", "butter"), answers[1])}${answer(bot("block", "lilac"), answers[2])}</div></div>
</body></html>`;
}

async function main() {
  const work = mkdtempSync(path.join(tmpdir(), "classify-card-"));
  const app = await launch({ blank: true });
  try {
    const { cdp } = app;
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: CARD.width, height: CARD.height, deviceScaleFactor: CARD.scale, mobile: false });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: "light" },
        { name: "prefers-reduced-motion", value: "reduce" },
      ],
    });
    // A window that has never painted does not answer a screenshot. The screencast makes it paint.
    await cdp.send("Page.startScreencast", { format: "png" });
    for (const card of CARDS) {
      const page = path.join(work, card.page);
      writeFileSync(page, cardHtml(readFileSync(path.join(web, card.page), "utf8"), card));
      const loaded = new Promise((done) => cdp.on("Page.loadEventFired", done));
      await cdp.send("Page.navigate", { url: pathToFileURL(page).href });
      await loaded;
      const missing = await cdp.evaluate(async () => {
        await document.fonts.ready;
        const fonts = [...document.fonts].filter((font) => font.status === "error").map((font) => font.family);
        const images = [...document.images].filter((image) => image.naturalWidth === 0).map((image) => image.src);
        return [...fonts, ...images];
      });
      if (missing.length > 0) throw new Error(`${card.page}: could not load ${missing.join(", ")}`);
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      const out = path.join(web, card.file);
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, Buffer.from(data, "base64"));
      console.log(`  ${card.file}`);
    }
  } finally {
    await app.close();
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
