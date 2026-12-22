#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, loadServerFakes, pageReady, pairServer } from "./bench-desktop.mjs";
import { seed } from "./site-screenshots-seed.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktop = path.join(root, "apps", "desktop");
const renderer = path.join(desktop, "src", "renderer");
const screenshots = path.join(root, "images", "screenshots");
const assets = path.join(root, "apps", "web", "assets");

export const SIZE = { width: 1440, height: 900, scale: 2 };
export const OG_WIDTH = 1280;

export const SHOTS = [
  { name: "workers", data: "demo", themes: ["dark", "light"], site: "hero-workspace", og: true },
  { name: "approval", data: "demo", themes: ["dark"], site: "showcase-approval" },
  { name: "team", data: "demo", themes: ["dark"], site: "step-chat" },
  { name: "models", data: "demo", themes: ["dark", "light"], site: "step-models" },
  { name: "connect-apps", data: "demo", themes: ["dark"], site: "pillar-connectors" },
  { name: "notes", data: "demo", themes: ["dark", "light"], site: "pillar-workspace" },
  { name: "routine", data: "demo", themes: ["dark"], site: "pillar-routine" },
  { name: "devices", data: "demo", themes: ["dark"], site: "pillar-devices" },
  { name: "get-started", data: "none", themes: ["dark"], site: "step-setup" },
  { name: "pair", data: "none", themes: ["dark"], site: "step-pair" },
  { name: "new-bot", data: "demo", themes: ["dark"], site: "step-bot" },
];

const PAGE_INIT = `
  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}";
    document.head.appendChild(style);
  });
`;

function enter(name) {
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
    press(await wait(() => labelled("Account menu"), "the account menu"));
    (await wait(() => worded(document, "Settings"), "the Settings item")).click();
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
      await bot("Dev");
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find((item) =>
            (item.textContent || "").includes("Fix the flaky checkout test"),
          ),
        "the worker dock",
      );
      (row.querySelector("button") ?? row).click();
      await wait(
        () => document.body.textContent.includes("Find why checkout.spec.ts fails"),
        "the worker panel",
      );
    },
    async approval() {
      await bot("Chief of Staff");
      await wait(() => document.querySelector(".thread-scroll .draft-card"), "the draft card");
    },
    async team() {
      await bot("Launch week");
      await said("Both are back.");
      await said("Two of three competitors");
    },
    async models() {
      await bot("Chief of Staff");
      await settings("Models");
      await wait(() => document.body.textContent.includes("team@example.com"), "the providers");
    },
    async "connect-apps"() {
      await bot("Chief of Staff");
      (await wait(() => labelled("Connect apps"), "Connect apps")).click();
      await wait(() => document.body.textContent.includes("Google Calendar"), "the app grid");
    },
    async notes() {
      await bot("Research");
      await said("Logistics market brief");
      press(await wait(() => labelled("Search (") , "the search button"));
      const input = await wait(() => document.querySelector("[cmdk-input], [role='combobox'], .palette input"), "the palette");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Notes");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const item = await wait(
        () => worded(document, "Open notes"),
        "the Notes action",
      );
      item.click();
      const note = await wait(
        () => [...document.querySelectorAll("button, [role='treeitem']")].find((entry) => (entry.textContent || "").trim() === "Weekly report"),
        "the Weekly report entry",
      );
      note.click();
      await wait(() => document.querySelector(".notes-note-title")?.textContent === "Weekly report", "the note");
    },
    async routine() {
      await bot("Operations");
      await said("Overnight");
    },
    async devices() {
      await bot("Chief of Staff");
      await settings("Devices");
      await wait(() => document.body.textContent.includes("GPU box"), "the devices");
    },
    async "new-bot"() {
      await bot("Chief of Staff");
      press(await wait(() => labelled("New bot"), "New bot"));
      await wait(() => document.querySelector(".modal input, [role='dialog'] input"), "the New bot form");
    },
    async "get-started"() {
      await wait(() => document.body.textContent.includes("Choose where Classify lives"), "Get started");
    },
    async pair() {
      await states["get-started"]();
      (await wait(() => worded(document, "A computer that already runs Classify"), "the pair choice")).click();
      await wait(() => document.querySelector("input"), "the pair fields");
    },
  };
  return states[name]().then(rest);
}

function settle() {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250))),
  );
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

async function withData(data, fakes, work) {
  if (data === "none") return work({ fake: false });
  const server = await fakes.FakeMaruServer.start();
  let home = null;
  try {
    const { version } = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8"));
    server.peer = { version, minDesktop: "0.1.0" };
    {
      const [{ createMemoryVault }, { DEMO_SEED }] = await Promise.all([
        import(pathToFileURL(path.join(renderer, "notes", "memory.ts")).href),
        import(pathToFileURL(path.join(renderer, "notes", "demoVault.ts")).href),
      ]);
      await seed(server, createMemoryVault(DEMO_SEED));
    }
    home = await pairServer(server);
    return await work({ fake: false, home });
  } finally {
    await server.close();
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function capture(shots, profile, out) {
  const app = await launch(profile);
  const failed = [];
  try {
    const { cdp } = app;
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_INIT });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", METRICS);
    for (const shot of shots) {
      for (const theme of shot.themes) {
        await cdp.evaluate((value) => {
          localStorage.setItem("maru.appearance", JSON.stringify({ theme: value }));
          localStorage.setItem("maru.language", "en");
          localStorage.removeItem("maru.last-chat");
        }, theme);
        await cdp.send("Page.reload", { ignoreCache: false });
        await sleep(300);
        if (shot.data === "demo") await cdp.evaluate(pageReady);
        const file = `${shot.name}-${theme}.png`;
        try {
          await cdp.evaluate(enter, shot.name);
        } catch (error) {
          failed.push(`${file}: ${String(error.message || error).split("\n")[0]}`);
        }
        await cdp.evaluate(settle);
        const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(path.join(out, file), Buffer.from(data, "base64"));
        console.log(`  ${file}`);
        if (shot.og && theme === "dark") {
          await cdp.send("Emulation.setDeviceMetricsOverride", { ...METRICS, deviceScaleFactor: OG_WIDTH / SIZE.width });
          await cdp.evaluate(settle);
          const og = await cdp.send("Page.captureScreenshot", { format: "png" });
          writeFileSync(path.join(out, "og-image.png"), Buffer.from(og.data, "base64"));
          await cdp.send("Emulation.setDeviceMetricsOverride", METRICS);
          console.log("  og-image.png");
        }
      }
    }
  } finally {
    await app.close();
  }
  return failed;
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
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const wanted = SHOTS.filter((shot) => !options.only || options.only.includes(shot.name));
  const fakes = await loadServerFakes();
  const failed = [];
  for (const data of ["demo", "none"]) {
    const shots = wanted.filter((shot) => shot.data === data);
    if (shots.length === 0) continue;
    failed.push(...(await withData(data, fakes, (profile) => capture(shots, profile, out))));
  }
  if (failed.length > 0) {
    console.error(`\n${failed.length} shot(s) did not reach their screen:\n${failed.join("\n")}`);
    process.exit(1);
  }
  if (options.out) return;
  for (const shot of wanted) {
    for (const theme of shot.themes) {
      const file = `${shot.name}-${theme}.png`;
      copyFileSync(path.join(out, file), path.join(screenshots, file));
    }
    if (shot.site) copyFileSync(path.join(out, `${shot.name}-dark.png`), path.join(assets, `${shot.site}.png`));
    if (shot.og) copyFileSync(path.join(out, "og-image.png"), path.join(assets, "og-image.png"));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
