import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const MATRIX = [
  "GTK: tree for GTK 3 and GTK 4 widgets. Coordinate fallback only for a canvas.",
  "Qt: tree when QT_ACCESSIBILITY=1. Coordinate fallback for a canvas.",
  "Chromium: tree with --force-renderer-accessibility and ACCESSIBILITY_ENABLED=1. Coordinate fallback for a canvas and for snapshot timeout (agent-desktop issue 460, open through 1.3.1).",
  "Electron: tree without a separate flag. Coordinate fallback for native dialogs and for issue 460. This image does not ship a sample Electron app.",
  "LibreOffice: gtk3 Writer menus, dialogs, toolbars, and paragraphs stay on the tree. Draw, Impress canvas, and custom-drawn formula areas use the coordinate fallback.",
];

const REQUIRED = ["agent-desktop", "xdotool", "Xvfb", "xfwm4", "x11vnc", "websockify", "thunar", "soffice"];

const envKeys = [
  "DISPLAY",
  "QT_ACCESSIBILITY",
  "GTK_MODULES",
  "ACCESSIBILITY_ENABLED",
  "SAL_USE_VCLPLUGIN",
  "LANG",
];

console.log("agent-desktop pin 1.3.1");
console.log("Pre-check source: agent-desktop Linux docs 2026-11-13. This script checks binaries and environment. It does not walk an application tree.");
for (const line of MATRIX) console.log(line);
for (const key of envKeys) console.log(`${key}=${process.env[key] ?? ""}`);

let missing = 0;
for (const bin of REQUIRED) {
  const found = spawnSync("sh", ["-c", `command -v ${bin}`], { encoding: "utf8" }).stdout.trim();
  if (found.length === 0) {
    missing += 1;
    console.log(`missing ${bin}`);
  } else {
    console.log(`found ${bin} ${found}`);
  }
}

const chromium = spawnSync("sh", ["-c", "command -v chromium || command -v google-chrome"], { encoding: "utf8" }).stdout.trim();
if (chromium.length === 0) {
  missing += 1;
  console.log("missing chromium");
} else if (existsSync(chromium)) {
  console.log(`found chromium ${chromium}`);
}

const version = spawnSync("agent-desktop", ["--version"], { encoding: "utf8" });
console.log(`agent-desktop version ${(version.stdout || version.stderr).trim()}`);
if (process.exitCode !== undefined && missing > 0) process.exitCode = 1;
process.exitCode = missing > 0 ? 1 : 0;
