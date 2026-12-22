#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, loadServerFakes, pageReady, pairServer } from "./bench-desktop.mjs";
import { collapseDock, encode, pressEnter, recordSharp, typeText } from "./demo-gif.mjs";
import { ASKED, LANGUAGES, seat, seed } from "./site-screenshots-seed.mjs";
import { TEXT } from "./site-screenshots-text.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktop = path.join(root, "apps", "desktop");
const renderer = path.join(desktop, "src", "renderer");
const screenshots = path.join(root, "images", "screenshots");
const assets = path.join(root, "apps", "web", "assets");

export const SIZE = { width: 1440, height: 900, scale: 2 };
export const OG_WIDTH = 1280;
const FILM_VIEW = { width: 1152, height: 648 };
const FILM_ZOOM = 1920 / FILM_VIEW.width;

export const SHOTS = [
  { name: "team", data: "done", themes: ["dark", "light"], og: true, folded: true },
  { name: "team-room", data: "done", themes: ["light"], site: true, folded: true, size: { width: 700, height: 800 } },
  { name: "team-narrow", data: "done", themes: ["light"], site: true, folded: true, size: { width: 640, height: 760 } },
  { name: "team-menu", data: "done", themes: ["light"], site: true },
  { name: "workers", data: "done", themes: ["dark", "light"], site: true },
  { name: "approval", data: "done", themes: ["dark", "light"], site: true },
  { name: "routine", data: "done", themes: ["light"], site: true },
  { name: "models", data: "done", themes: ["dark", "light"], site: true },
  { name: "connect-apps", data: "done", themes: ["dark"] },
  { name: "notes", data: "done", themes: ["dark", "light"], site: true },
  { name: "devices", data: "done", themes: ["light"], site: true },
  { name: "new-bot", data: "done", themes: ["light"], site: true },
  { name: "team-routing", data: "routing", themes: ["light"], site: true, folded: true },
  { name: "team-asks", data: "done", themes: ["light"], site: true, folded: true, size: { width: 520, height: 720 } },
  { name: "team-workers", data: "working", themes: ["light"], site: true },
  { name: "get-started", data: "none", themes: ["light"], site: true },
  { name: "pair", data: "none", themes: ["dark"] },
  { name: "film", data: "morning", themes: ["light"], film: "demo" },
  { name: "film-dark", data: "morning", themes: ["dark"], film: "demo-dark" },
];

const LABELS = {
  account: "sidebar.accountMenu",
  settings: "sidebar.settings",
  models: "settings.section.models",
  devices: "settings.section.devices",
  apps: "sidebar.connectApps",
  search: "sidebar.titlebar.search",
  notes: "notes.open",
  bot: "sidebar.newBot",
  place: "sidebar.getStarted.step.server",
  address: "sidebar.getStarted.place.address",
  answer: "chat.teamRoute.letAnswer",
  classifying: "chat.thread.classifying",
  back: "work.pane.back",
  fold: "sidebar.collapseSidebar",
  shape: "sidebar.avatar.teardrop",
  colour: "sidebar.avatarColor.mint",
};

export function labels(lang) {
  const folder = path.join(desktop, "src", "shared", "i18n", "messages");
  const source = readdirSync(folder)
    .map((file) => readFileSync(path.join(folder, file), "utf8"))
    .join("\n");
  return Object.fromEntries(
    Object.entries(LABELS).map(([name, key]) => {
      const found = [...source.matchAll(new RegExp(`'${key.replaceAll(".", "\\.")}':\\s*(['"])(.*?)\\1`, "g"))];
      const words = found[LANGUAGES.indexOf(lang)]?.[2];
      if (!words) throw new Error(`no ${lang} text for ${key}`);
      return [name, words.split(" ({")[0]];
    }),
  );
}

const PAGE_INIT = `
  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}";
    document.head.appendChild(style);
  });
`;

function enter(name, text, ui) {
  const wait = (test, label, ms = 8000) =>
    new Promise((resolve, reject) => {
      const deadline = performance.now() + ms;
      const tick = () => {
        const found = test();
        if (found) return resolve(found);
        if (performance.now() > deadline) return reject(new Error(`timed out waiting for ${label}`));
        setTimeout(tick, 20);
      };
      tick();
    });
  const labelled = (label, root = document) =>
    [...root.querySelectorAll("button")].find((button) =>
      (button.getAttribute("aria-label") || "").startsWith(label),
    );
  const worded = (root, text) =>
    [...root.querySelectorAll("button, [role='tab'], [role='menuitem'], [role='option']")].find(
      (item) => (item.textContent || "").trim().startsWith(text),
    );
  const press = (item) => {
    item.focus();
    item.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }),
    );
    item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    item.click();
  };
  const bot = async (label) =>
    (
      await wait(() => labelled(label, document.querySelector(".sidebar")), `the ${label} row`)
    ).click();
  const settings = async (tab) => {
    press(await wait(() => labelled(ui.account), "the account menu"));
    (await wait(() => worded(document, ui.settings), "the Settings item")).click();
    const item = await wait(() => worded(document.querySelector(".modal") ?? document, tab), `the ${tab} tab`);
    press(item);
    await wait(() => item.getAttribute("aria-selected") === "true", `${tab} selected`);
  };
  const said = (text) =>
    wait(() => (document.querySelector(".thread-scroll")?.textContent || "").includes(text), text);
  const rest = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return true;
  };
  const states = {
    async workers() {
      await bot(text.bots.dev);
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find((item) =>
            (item.textContent || "").includes(text.workers.training.title),
          ),
        "the worker dock",
      );
      (row.querySelector("button") ?? row).click();
      await wait(
        () => document.body.textContent.includes(text.workers.training.prompt),
        "the worker panel",
      );
    },
    async approval() {
      await bot(text.bots.chief);
      await wait(() => document.querySelector(".thread-scroll .draft-card"), "the draft card");
    },
    async team() {
      await bot(text.team);
      for (const reply of Object.values(text.room.replies)) await said(reply);
    },
    async "team-narrow"() {
      await states.team();
      (await wait(() => labelled(ui.fold), "the sidebar button")).click();
    },
    async "team-room"() {
      await states["team-narrow"]();
    },
    async "team-asks"() {
      await states["team-narrow"]();
    },
    async "team-menu"() {
      await states.team();
      document.querySelector(".worker-dock .worker-dock-toggle[aria-expanded='true']")?.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const bubble = [...document.querySelectorAll(".thread-scroll article")].find((item) =>
        (item.textContent || "").includes(text.room.backup),
      );
      const box = bubble.getBoundingClientRect();
      bubble.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.right - 330, clientY: box.top + 24 }),
      );
      const item = await wait(() => worded(document, ui.answer), "the reroute item");
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      await wait(() => document.querySelectorAll("[role='menu']").length > 1, "the bot list");
      return "menu";
    },
    async "team-routing"() {
      await bot(text.team);
      await said(text.room.page);
    },
    async "team-workers"() {
      await bot(text.team);
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find((item) =>
            (item.textContent || "").includes(text.workers.prices.title),
          ),
        "the team's Workers",
      );
      (row.querySelector("button") ?? row).click();
      (await wait(() => labelled(ui.back), "the way back to every Worker")).click();
      await wait(() => document.querySelector(".worker-member-filters"), "the member filter");
    },
    async film() {
      await bot(text.team);
      await said(text.room.backupReply);
    },
    async models() {
      await bot(text.bots.chief);
      await settings(ui.models);
      await wait(() => document.body.textContent.includes("team@example.com"), "the providers");
    },
    async "connect-apps"() {
      await bot(text.bots.chief);
      (await wait(() => labelled(ui.apps), "Connect apps")).click();
      await wait(() => document.body.textContent.includes("Google Calendar"), "the app grid");
    },
    async notes() {
      await bot(text.bots.research);
      await said(text.research.more);
      press(await wait(() => labelled(ui.search), "the search button"));
      const input = await wait(() => document.querySelector("[cmdk-input], [role='combobox'], .palette input"), "the palette");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ui.notes);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const item = await wait(
        () => worded(document, ui.notes),
        "the Notes action",
      );
      item.click();
      const note = await wait(
        () => [...document.querySelectorAll("button, [role='treeitem']")].find((entry) => (entry.textContent || "").trim() === text.note),
        "the note entry",
      );
      note.click();
      await wait(() => document.querySelector(".notes-note-title")?.textContent === text.note, "the note");
    },
    async routine() {
      await bot(text.bots.ops);
      await said(text.ops.reply.slice(0, 20));
    },
    async devices() {
      await bot(text.bots.chief);
      await settings(ui.devices);
      await wait(() => document.body.textContent.includes(text.devices.gpu), "the devices");
    },
    async "new-bot"() {
      await bot(text.bots.chief);
      press(await wait(() => labelled(ui.bot), "New bot"));
      const input = await wait(() => document.querySelector(".modal input, [role='dialog'] input"), "the New bot form");
      const form = input.closest(".modal, [role='dialog']");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text.bots.research);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      for (const label of [ui.shape, ui.colour])
        [...form.querySelectorAll("button, [role='radio'], input")].find((item) => (item.getAttribute("aria-label") || "").startsWith(label))?.click();
    },
    async "get-started"() {
      await wait(() => document.body.textContent.includes(ui.place), "Get started");
    },
    async pair() {
      await states["get-started"]();
      (await wait(() => worded(document, ui.address), "the pair choice")).click();
      await wait(() => document.querySelector("input"), "the pair fields");
    },
  };
  return states[name]().then((open) => open === "menu" || rest());
}

function settle() {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250))),
  );
}

function waitText(words, ms = 8000) {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + ms;
    const tick = () => {
      if ((document.querySelector(".thread-scroll")?.textContent || "").includes(words)) resolve(true);
      else if (performance.now() > deadline) reject(new Error(`never appeared: ${words}`));
      else setTimeout(tick, 20);
    };
    tick();
  });
}

const METRICS = { width: SIZE.width, height: SIZE.height, deviceScaleFactor: SIZE.scale, mobile: false };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseArgs(argv) {
  const options = { skipBuild: false, only: null, out: null };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--only") options.only = (argv[++at] ?? "").split(",").filter(Boolean);
    else if (arg === "--out") options.out = path.resolve(argv[++at] ?? "");
    else throw new Error(`unknown option ${arg}`);
  }
  const unknown = (options.only ?? []).filter((name) => !SHOTS.some((shot) => shot.name === name));
  if (unknown.length > 0) throw new Error(`unknown shot: ${unknown.join(", ")}`);
  return options;
}

async function withData(data, lang, fakes, work) {
  if (data === "none") return work({ fake: false });
  const server = await fakes.FakeMaruServer.start();
  let home = null;
  try {
    const { version } = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8"));
    server.peer = { version, minDesktop: "0.1.0" };
    const [{ createMemoryVault }, { DEMO_SEED }] = await Promise.all([
      import(pathToFileURL(path.join(renderer, "notes", "memory.ts")).href),
      import(pathToFileURL(path.join(renderer, "notes", "demoVault.ts")).href),
    ]);
    const room = await seed(server, createMemoryVault(TEXT[lang].notes ?? DEMO_SEED), { lang, phase: data });
    home = await pairServer(server);
    return await work({ fake: false, home }, { server, room });
  } finally {
    await server.close();
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

const fileName = (shot, theme) => `${shot.name}-${theme}.png`;

async function reload(cdp, theme, lang) {
  await cdp.evaluate(
    (look, language) => {
      localStorage.setItem("maru.appearance", JSON.stringify({ theme: look }));
      localStorage.setItem("maru.language", language);
      localStorage.removeItem("maru.last-chat");
    },
    theme,
    lang,
  );
  await cdp.send("Page.reload", { ignoreCache: false });
  await sleep(300);
}

async function still(cdp, file, change = {}) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...METRICS, ...change });
  await cdp.evaluate(settle);
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(file, Buffer.from(data, "base64"));
}

async function shootFilm(cdp, { server, room }, lang, out) {
  const text = TEXT[lang];
  const work = mkdtempSync(path.join(tmpdir(), "classify-film-"));
  const running = {};
  const start = (bots) => {
    for (const bot of bots) running[bot] = server.startTurn(seat(bot), "user");
    room.route(bots);
    room.classify(null);
  };
  const step = async (bot, name, words) => {
    server.step(running[bot].id, `film-${name}`, "read", words, "running");
    await sleep(900);
    server.step(running[bot].id, `film-${name}`, "read", words, "done");
  };
  const speak = async (bot, name, words) => {
    for (const word of words.split(/(?<=\s)/)) {
      server.delta(running[bot].id, `film-${name}`, word);
      await sleep(55);
    }
    room.reply(bot, running[bot].id, `film-${name}`, words);
    await sleep(700);
  };
  const post = async (words, ms) => {
    await cdp.evaluate(() => {
      document.querySelector(".composer-input").focus();
      return true;
    });
    await typeText(cdp, words, ms / words.length);
    await sleep(500);
    await pressEnter(cdp);
  };
  let words = text.room.page;
  server.answers.set("conversation.send", (params) => {
    room.open(words, params.id);
    if (words === text.room.page) room.classify("chief");
    return { message: params.id, turn: `turn-${params.id}` };
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    ...FILM_VIEW,
    deviceScaleFactor: FILM_ZOOM,
    mobile: false,
  });
  await cdp.evaluate(enter, "film", text, labels(lang));
  await cdp.evaluate(collapseDock);
  await cdp.evaluate(settle);
  const { frames, end } = await recordSharp(cdp, work, async () => {
    await sleep(1000);
    await post(words, 1600);
    await sleep(1500);
    start(["design"]);
    await sleep(500);
    for (const [at, done] of text.room.pageSteps.entries()) await step("design", `page-${at}`, done);
    await speak("design", "page", text.room.pageReply);
    await sleep(900);
    words = text.room.post;
    await post(words, 3200);
    await sleep(500);
    start(ASKED);
    await sleep(700);
    await Promise.all(ASKED.map((bot, index) => sleep(index * 350).then(() => step(bot, `step-${bot}`, text.room.steps[bot]))));
    for (const bot of ASKED) await speak(bot, `reply-${bot}`, text.room.replies[bot]);
    await sleep(3000);
  });
  console.log(`  ${frames.length} frames in ${(end - frames[0].at).toFixed(1)} s`);
  encode(frames, end, out, work);
  rmSync(work, { recursive: true, force: true });
}

async function capture(shots, profile, { day, lang, out }) {
  const app = await launch(profile);
  const failed = [];
  try {
    const { cdp } = app;
    await cdp.send("Page.enable");
    const { identifier } = await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_INIT });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", METRICS);
    for (const shot of shots) {
      if (shot.film) {
        await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
        await cdp.send("Emulation.setEmulatedMedia", { features: [] });
      }
      for (const theme of shot.site ? ["dark", "light"] : shot.themes) {
        await cdp.send("Emulation.setDeviceMetricsOverride", METRICS);
        await reload(cdp, theme, lang);
        if (shot.data !== "none") await cdp.evaluate(pageReady);
        const file = shot.film ? `${shot.film}.mp4` : fileName(shot, theme);
        try {
          if (shot.film) await shootFilm(cdp, day, lang, path.join(out, file));
          else {
            await cdp.evaluate(enter, shot.name, TEXT[lang], labels(lang));
            if (shot.size) await cdp.send("Emulation.setDeviceMetricsOverride", { ...METRICS, ...shot.size });
            if (shot.folded) await cdp.evaluate(collapseDock);
            if (shot.name === "team-routing") {
              day.room.classify("chief");
              await cdp.evaluate(waitText, labels(lang).classifying);
            }
          }
        } catch (error) {
          failed.push(`${lang} ${file}: ${String(error.message || error).split("\n")[0]}`);
        }
        if (!shot.film) await still(cdp, path.join(out, file), shot.size);
        console.log(`  ${lang} ${file}`);
        if (shot.og && theme === "light") {
          await still(cdp, path.join(out, "og-image.png"), { deviceScaleFactor: OG_WIDTH / SIZE.width });
          console.log(`  ${lang} og-image.png`);
        }
      }
    }
  } finally {
    await app.close();
  }
  return failed;
}

const forKorean = (shot) => Boolean(shot.site || shot.og || shot.film);

function workdayZone(now = new Date()) {
  const behind = (now.getUTCHours() - 11 + 24) % 24;
  return behind > 12 ? `Etc/GMT-${24 - behind}` : `Etc/GMT+${behind}`;
}

function shareFonts() {
  if (process.platform !== "linux") return null;
  const listed = spawnSync("fc-list", [":lang=ko"], { encoding: "utf8" });
  if (listed.error || !listed.stdout.trim()) throw new Error("Install a Korean font first, such as Noto Sans KR.");
  const home = process.env.XDG_DATA_HOME ?? path.join(homedir(), ".local", "share");
  const data = mkdtempSync(path.join(tmpdir(), "classify-fonts-"));
  if (existsSync(path.join(home, "fonts"))) symlinkSync(path.join(home, "fonts"), path.join(data, "fonts"));
  process.env.XDG_DATA_HOME = data;
  return data;
}

function publish(shots, lang, taken) {
  const site = lang === "en" ? assets : path.join(assets, lang);
  mkdirSync(site, { recursive: true });
  for (const shot of shots) {
    if (shot.film) {
      for (const file of [`${shot.film}.mp4`, `${shot.film}-poster.webp`]) copyFileSync(path.join(taken, file), path.join(site, file));
      continue;
    }
    if (lang === "en")
      for (const theme of shot.themes) copyFileSync(path.join(taken, fileName(shot, theme)), path.join(screenshots, fileName(shot, theme)));
    if (shot.site) {
      copyFileSync(path.join(taken, fileName(shot, "light")), path.join(site, `${shot.name}.png`));
      copyFileSync(path.join(taken, fileName(shot, "dark")), path.join(site, fileName(shot, "dark")));
    }
    if (shot.og) copyFileSync(path.join(taken, "og-image.png"), path.join(site, "og-image.png"));
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    const rerun = spawnSync(
      "xvfb-run",
      ["-a", "-s", `-screen 0 ${SIZE.width}x${SIZE.height}x24`, process.execPath, ...process.execArgv, ...process.argv.slice(1)],
      { stdio: "inherit" },
    );
    if (!rerun.error) process.exit(rerun.status ?? 1);
    if (rerun.error.code !== "ENOENT") throw rerun.error;
    console.log("xvfb-run not found: capturing with Electron's headless display");
  }
  if (!options.skipBuild) {
    for (const workspace of ["@chaeyn/maru-protocol", "@chaeyn/maru-desktop"]) {
      const build = spawnSync("npm", ["run", "build", "-w", workspace], { cwd: root, stdio: "inherit" });
      if (build.status !== 0) process.exit(build.status ?? 1);
    }
  }
  const out = options.out ?? path.join(root, ".ui-audit", "screenshots");
  process.env.TZ = workdayZone();
  delete process.env.CLAUDE_CONFIG_DIR;
  const fonts = shareFonts();
  const wanted = SHOTS.filter((shot) => !options.only || options.only.includes(shot.name));
  const fakes = await loadServerFakes();
  const failed = [];
  for (const lang of LANGUAGES) {
    const taken = path.join(out, lang);
    rmSync(taken, { recursive: true, force: true });
    mkdirSync(taken, { recursive: true });
    const inLanguage = wanted.filter((shot) => lang === "en" || forKorean(shot));
    // A clip posts to its room, so each one starts from fresh data.
    const day = (shot) => shot.film ?? shot.data;
    for (const key of new Set(inLanguage.map(day))) {
      const shots = inLanguage
        .filter((shot) => day(shot) === key)
        .map((shot) => (lang === "en" || shot.film ? shot : { ...shot, themes: ["light"] }));
      const { data } = shots[0];
      failed.push(
        ...(await withData(data, lang, fakes, (profile, day) => capture(shots, profile, { day, lang, out: taken }))),
      );
    }
  }
  if (fonts) rmSync(fonts, { recursive: true, force: true });
  if (failed.length > 0) {
    console.error(`\n${failed.length} shot(s) did not reach their screen:\n${failed.join("\n")}`);
    process.exit(1);
  }
  if (options.out) return;
  for (const lang of LANGUAGES)
    publish(wanted.filter((shot) => lang === "en" || forKorean(shot)), lang, path.join(out, lang));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
