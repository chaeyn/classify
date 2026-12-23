#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, pageReady } from "./bench-desktop.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererDir = path.join(root, "apps", "desktop", "out", "renderer");
const FRAME_BUDGET_MS = 50;

function needsXvfb() {
  return process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
}

function buildDesktop() {
  console.log("==> building apps/desktop");
  const build = spawnSync("npm", ["run", "build", "-w", "@chaeyn/classify-desktop"], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (build.status) process.exit(build.status ?? 1);
}

function openBenchDocument() {
  const lines = ["# Title", ""];
  for (let index = 0; index < 2000; index += 1) {
    lines.push(`Line ${String(index)} has **bold** and [a link](https://example.com).`);
  }
  lines.push("");
  const hook = window.__classifyDocuments;
  if (!hook) throw new Error("documents hook is missing");
  hook.reset();
  hook.seed([{ id: "document-bench", title: "Bench", body: lines.join("\n") }]);
  return hook.openDocument("document-bench").then(() => {
    const deadline = performance.now() + 30_000;
    return new Promise((resolve, reject) => {
      const check = () => {
        const editor = document.querySelector(".documents-body .cm-scroller");
        if (editor && editor.clientHeight > 0) {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
          return;
        }
        if (performance.now() > deadline) reject(new Error("the document editor never opened"));
        else setTimeout(check, 20);
      };
      check();
    });
  });
}

function warmup() {
  const scroller = document.querySelector(".documents-body .cm-scroller");
  if (!scroller) throw new Error("the document scroller is missing");
  scroller.scrollTop = Math.min(400, scroller.scrollHeight);
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      scroller.scrollTop = 0;
      requestAnimationFrame(() => resolve(true));
    });
  });
}

function scrollAndType() {
  const scroller = document.querySelector(".documents-body .cm-scroller");
  const content = document.querySelector(".documents-body .cm-content");
  if (!scroller || !content) throw new Error("the document editor is missing");
  const distance = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const stepPx = Math.max(24, scroller.clientHeight);
  const steps = Math.max(1, Math.ceil(distance / stepPx));
  const gaps = [];
  let last = 0;
  let step = 0;
  return new Promise((resolve) => {
    const tick = (now) => {
      if (last > 0) gaps.push(now - last);
      last = now;
      step += 1;
      if (step <= steps) {
        scroller.scrollTop = Math.min(distance, stepPx * step);
        requestAnimationFrame(tick);
        return;
      }
      if (step === steps + 1) {
        content.focus();
        document.execCommand("insertText", false, "x");
        requestAnimationFrame(tick);
        return;
      }
      const measured = gaps.slice(1);
      const slowest = measured
        .map((gap, index) => ({ index, gap: Math.round(gap * 10) / 10 }))
        .sort((a, b) => b.gap - a.gap)
        .slice(0, 5);
      resolve({
        frames: measured,
        slowest,
        last: measured.at(-1) ?? 0,
        distance,
        stepPx,
        steps,
        lines: document.querySelectorAll(".documents-body .cm-line").length,
      });
    };
    requestAnimationFrame(tick);
  });
}

async function main() {
  const skipBuild = process.argv.includes("--skip-build");
  if (!skipBuild || !existsSync(path.join(rendererDir, "index.html"))) buildDesktop();
  const app = await launch({ fake: true });
  try {
    await app.cdp.evaluate(pageReady);
    await app.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await app.cdp.evaluate(() => window.dispatchEvent(new Event("resize")));
    await app.cdp.evaluate(openBenchDocument);
    await app.cdp.evaluate(warmup);
    const first = await app.cdp.evaluate(scrollAndType);
    await app.cdp.evaluate(warmup);
    const result = await app.cdp.evaluate(scrollAndType);
    const firstMax = first.frames.reduce((max, gap) => Math.max(max, gap), 0);
    console.log(
      `settle: ${String(first.frames.length)} frames, max ${firstMax.toFixed(1)} ms`,
    );
    const gaps = result.frames;
    const maxFrameMs = gaps.reduce((max, gap) => Math.max(max, gap), 0);
    console.log(
      `document preview: ${String(gaps.length)} frames, max ${maxFrameMs.toFixed(1)} ms (budget ${String(FRAME_BUDGET_MS)} ms), type ${Number(result.last).toFixed(1)} ms`,
    );
    if (maxFrameMs > FRAME_BUDGET_MS) {
      throw new Error(`a frame took ${maxFrameMs.toFixed(1)} ms`);
    }
  } finally {
    await app.close();
  }
}

if (needsXvfb()) {
  const probe = spawnSync("sh", ["-c", "command -v xvfb-run"]);
  if (probe.status !== 0) throw new Error("no display: install xvfb (xvfb-run) or set DISPLAY");
  const result = spawnSync(
    "xvfb-run",
    ["-a", "-s", "-screen 0 1440x900x24", process.execPath, ...process.execArgv, ...process.argv.slice(1)],
    { stdio: "inherit" },
  );
  process.exit(result.status ?? 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
