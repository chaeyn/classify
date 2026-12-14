#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireFrom = (workspace) => createRequire(path.join(root, workspace, "package.json"));
const results = [];

for (const workspace of ["apps/server", "apps/desktop"]) {
  const native = requireFrom(workspace)("node-datachannel");
  const pc = new native.PeerConnection(`probe-${workspace}`, {
    iceServers: [],
    disableAutoNegotiation: true,
  });
  const channel = pc.createDataChannel("probe", { negotiated: true, id: 0 });
  results.push({
    context: workspace === "apps/server" ? "server and joined daemon" : "desktop main module",
    library: native.getLibraryVersion(),
    channel: channel.getLabel(),
    state: pc.state(),
  });
  channel.close();
  pc.close();
  native.cleanup();
}

const electron = path.join(root, "node_modules", ".bin", "electron");
const app = path.join(root, "apps", "desktop", "scripts", "electron-main-probe");
const child = spawnSync(
  electron,
  ["--no-sandbox", "--disable-gpu", "--headless", app],
  { encoding: "utf8", timeout: 60_000 },
);
const line = `${child.stdout ?? ""}${child.stderr ?? ""}`
  .split("\n")
  .find((entry) => entry.startsWith("NATIVE_PROBE "));
if (child.status !== 0 || line === undefined) {
  console.error(child.stdout);
  console.error(child.stderr);
  throw new Error(`electron main probe failed with status ${String(child.status)}`);
}
results.push({ context: "desktop Electron main process", ...JSON.parse(line.slice("NATIVE_PROBE ".length)) });
console.log(JSON.stringify(results, null, 2));