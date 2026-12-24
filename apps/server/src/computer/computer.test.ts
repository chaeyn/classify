import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { featureMissingText, isPlainObject } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { callConnection, readConnection, removeConnection, type McpClient } from "../connectors/connectors.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { CUA_DRIVER_PIN } from "../desktop/mac-pin.js";
import { parseCuaReply, refusalCode } from "../desktop/mac-reply.js";
import type { CommandResult } from "../desktop/runner.js";
import { readPrimary, registerPrimary } from "../devices/devices.js";
import type { DeviceAsks } from "../join/ask.js";
import type { DeviceRequestHandlers } from "../join/requests.js";
import { decide } from "../permissions/decide.js";
import { loadCatalog, shippedCatalogRoot } from "../plugins/catalog.js";
import { readPlugin } from "../plugins/read.js";
import { MethodError } from "../protocol/errors.js";
import { checkArguments } from "../tools/argument-check.js";
import type { SecretStore } from "../secrets/store.js";
import { computerRequestHandlers, createMacComputer, GRANT_STEP, inUseNote, inUseText, installText } from "./device.js";
import { computerStatus } from "./methods.js";
import { computerStatusOf, grantComputer, MAC_CONNECTOR, offlineText, withMacComputer } from "./route.js";
import { seedMacConnection } from "./seed.js";
import { MAC_TOOLS, macCallEffect } from "./tools.js";

const NOW = "2026-12-03T03:04:05.000Z";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(900_000, 7)]).toString("base64");
const CUA = (name: string): string => readFileSync(new URL(`./fixtures/cua-driver-0.62.1/${name}`, import.meta.url), "utf8");
const WINDOW_STATE = JSON.parse(CUA("get-window-state.json")) as { ui_tree_revision: number };
const ACCEPTED = JSON.parse(CUA("arguments.json")) as Record<"common" | "click" | "type_text" | "get_window_state", string[]>;
const databases: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

type Ran = { readonly command: string; readonly args: readonly string[]; readonly stdin: string | undefined };

type FakeMac = {
  version?: string | null;
  accessibility?: boolean;
  screenRecording?: boolean;
  idleNs?: () => number;
  revision?: () => number;
  reply?: (tool: string) => CommandResult | undefined;
};

function unknownArgument(tool: string, input: Record<string, unknown>): string | null {
  if (tool !== "click" && tool !== "type_text" && tool !== "get_window_state") return null;
  const accepted = new Set([...ACCEPTED.common, ...ACCEPTED[tool], ...(tool === "get_window_state" ? ["include_screenshot"] : [])]);
  const unknown = Object.keys(input).find((key) => !accepted.has(key));
  return unknown ?? null;
}

function fakeCuaDriver(ran: Ran[], mac: FakeMac = {}): (command: string, args: readonly string[], stdin?: string) => Promise<CommandResult> {
  return (command, args, stdin) => {
    ran.push({ command, args, stdin });
    const ok = (stdout: string): Promise<CommandResult> => Promise.resolve({ code: 0, stdout, stderr: "" });
    if (command === "ioreg") return ok(`+-o IOHIDSystem\n    "HIDIdleTime" = ${String(mac.idleNs?.() ?? 600_000_000_000)}\n`);
    if (command === "open") return ok("");
    if (command !== "cua-driver") return Promise.reject(new Error(`spawn ${command} ENOENT`));
    const version = mac.version === undefined ? "0.62.1" : mac.version;
    if (version === null) return Promise.reject(new Error("spawn cua-driver ENOENT"));
    if (args[0] === "--version") return ok(`cua-driver ${version}\n`);
    if (args[0] === "permissions" && args[1] === "status") {
      return ok(JSON.stringify({ permissions: { accessibility: mac.accessibility ?? true, screen_recording: mac.screenRecording ?? true } }));
    }
    if (args[0] === "permissions" && args[1] === "grant") return ok(JSON.stringify({ data: { guide: "started" } }));
    const tool = args[1] ?? "";
    const input = JSON.parse(stdin ?? "{}") as Record<string, unknown>;
    const recorded = mac.reply?.(tool);
    if (recorded !== undefined) return Promise.resolve(recorded);
    const unknown = unknownArgument(tool, input);
    if (unknown === "element_index" && tool === "click") return Promise.resolve({ code: 1, stdout: CUA("click-element-index-refused.json"), stderr: "" });
    if (unknown !== null) {
      return Promise.resolve({ code: 1, stdout: JSON.stringify({ status: "refused", refusal: { code: "invalid_arguments", message: `${tool}: unknown argument ${unknown}` } }), stderr: "" });
    }
    const current = mac.revision?.() ?? WINDOW_STATE.ui_tree_revision;
    if (input["ui_tree_revision"] !== undefined && input["ui_tree_revision"] !== current) {
      return Promise.resolve({ code: 1, stdout: CUA("click-stale-revision.json"), stderr: "" });
    }
    if (tool === "list_apps") return ok(JSON.stringify({ apps: [{ name: "Classify", pid: 42 }] }));
    if (tool === "list_windows") return ok(JSON.stringify({ windows: [{ window_id: 7, title: "Classify" }] }));
    if (tool === "get_window_state") {
      if (input["include_screenshot"] === true) return ok(JSON.stringify({ screenshot_png_b64: PNG, screenshot_mime_type: "image/png" }));
      return ok(JSON.stringify({ ...WINDOW_STATE, ui_tree_revision: current }));
    }
    return ok(JSON.stringify({ ok: true }));
  };
}

describe("Mac computer use: the device side", () => {
  it("opens an app, reads a window, clicks an element by token, and keeps typed text out of argv", async () => {
    const ran: Ran[] = [];
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran) });
    expect(await mac.call("mac_open_app", { app: "Classify" })).toEqual({ ok: true, text: "opened Classify", image: null });
    expect(ran.find((entry) => entry.command === "open")?.args).toEqual(["-a", "Classify"]);
    expect(JSON.parse((await mac.call("mac_list_apps", {})).text)).toEqual({ apps: [{ name: "Classify", pid: 42 }] });
    const state = await mac.call("mac_get_window_state", { pid: 42, window_id: 7 });
    expect(state.ok).toBe(true);
    expect(state.text).toContain("- [s000000a1:13] AXButton (7) [actions=[press]]");
    expect(state.text).toContain("- AXStaticText = \"0\"");
    expect(await mac.call("mac_click", { pid: 42, window_id: 7, element_token: "s000000a1:13" })).toEqual({ ok: true, text: "ok", image: null });
    const click = ran.filter((entry) => entry.args[1] === "click").at(-1);
    expect(click?.args).toEqual(["call", "click"]);
    expect(JSON.parse(click?.stdin ?? "{}")).toEqual({
      session: "classify",
      pid: 42,
      window_id: 7,
      element_token: "s000000a1:13",
      delivery_mode: "background",
      ui_tree_revision: WINDOW_STATE.ui_tree_revision,
    });
    expect((await mac.call("mac_type_text", { text: "비밀 메모 private", pid: 42, window_id: 7, element_token: "s000000a1:12" })).ok).toBe(true);
    const typed = ran.filter((entry) => entry.args[1] === "type_text").at(-1);
    expect(JSON.stringify(typed?.args)).not.toContain("private");
    expect(JSON.parse(typed?.stdin ?? "{}")).toMatchObject({ text: "비밀 메모 private", element_token: "s000000a1:12" });
  });

  it("takes a screenshot of one window and returns it in parts that fit a join frame", async () => {
    const ran: Ran[] = [];
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran) });
    const parts: string[] = [];
    const shot = await mac.call("mac_screenshot", { pid: 42, window_id: 7 }, (data) => parts.push(data));
    expect(shot).toEqual({ ok: true, text: "window screenshot", image: "image/png" });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 699_052)).toBe(true);
    expect(parts.join("")).toBe(PNG);
    const input = JSON.parse(ran.find((entry) => entry.args[1] === "get_window_state")?.stdin ?? "{}") as Record<string, unknown>;
    expect(input).toEqual({ session: "classify", pid: 42, window_id: 7, include_screenshot: true });
    expect(ran.some((entry) => entry.args[1] === "get_desktop_state")).toBe(false);
  });

  it("does not act without the pinned cua-driver or without Accessibility, and says how to fix it", async () => {
    const missing: Ran[] = [];
    const none = createMacComputer({ platform: "darwin", run: fakeCuaDriver(missing, { version: null }) });
    expect(await none.call("mac_click", { x: 10, y: 10 })).toEqual({ ok: false, text: installText(), image: null });
    expect(missing.some((entry) => entry.args[0] === "call")).toBe(false);
    const other: Ran[] = [];
    const older = createMacComputer({ platform: "darwin", run: fakeCuaDriver(other, { version: "0.50.0" }) });
    expect((await older.call("mac_list_apps", {})).text).toBe(installText());
    const denied: Ran[] = [];
    const blocked = createMacComputer({ platform: "darwin", run: fakeCuaDriver(denied, { accessibility: false }) });
    expect(await blocked.call("mac_list_apps", {})).toEqual({ ok: false, text: `Accessibility is not allowed for cua-driver. ${GRANT_STEP}`, image: null });
    expect(denied.some((entry) => entry.args[0] === "call")).toBe(false);
    const embeddedDenied = createMacComputer({
      platform: "darwin",
      run: (command, args) => {
        if (command === "ioreg") return Promise.resolve({ code: 0, stdout: '"HIDIdleTime" = 600000000000', stderr: "" });
        if (args[0] === "--version") return Promise.resolve({ code: 0, stdout: "cua-driver 0.62.1\n", stderr: "" });
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify({
            accessibility: false,
            screen_recording: true,
            source: { attribution: "host", host_bundle_id: "com.chaeyn.maru.server", responsible_bundle_id: "com.chaeyn.maru.server" },
          }),
          stderr: "",
        });
      },
    });
    expect(await embeddedDenied.call("mac_list_apps", {})).toEqual({
      ok: false,
      text: "Accessibility is not allowed for Classify Server. Open Classify Settings > Devices and press Grant for this Mac, then allow Classify Server in System Settings > Privacy & Security.",
      image: null,
    });
  });

  it("stops before acting while the person uses the Mac, and goes on after they say yes", async () => {
    const ran: Ran[] = [];
    let clock = 1_000_000;
    let idleNs = 5_000_000_000;
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran, { idleNs: () => idleNs }), now: () => clock });
    const read = await mac.call("mac_list_apps", {});
    expect(read.ok).toBe(true);
    expect(read.text.startsWith(inUseNote(5))).toBe(true);
    expect(await mac.call("mac_click", { x: 1, y: 2 })).toEqual({ ok: false, text: inUseText(5), image: null });
    expect(ran.some((entry) => entry.args[1] === "click")).toBe(false);
    expect((await mac.call("mac_click", { x: 1, y: 2, in_use_ok: true })).ok).toBe(true);
    clock += 1_000;
    idleNs = 1_000_000_000;
    expect((await mac.call("mac_click", { x: 1, y: 2 })).ok).toBe(true);
    idleNs = 600_000_000_000;
    expect((await mac.call("mac_hotkey", { keys: ["cmd", "s"] })).ok).toBe(true);
    expect(JSON.parse(ran.filter((entry) => entry.args[1] === "hotkey").at(-1)?.stdin ?? "{}")).toMatchObject({ keys: ["cmd", "s"] });
  });

  it("runs nothing on a computer that is not a Mac, and refuses unknown or malformed calls", async () => {
    const ran: Ran[] = [];
    const linux = createMacComputer({ platform: "linux", run: fakeCuaDriver(ran) });
    expect((await linux.call("mac_list_apps", {})).ok).toBe(false);
    expect((await linux.status()).installed).toBe(false);
    expect(ran).toEqual([]);
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran) });
    expect((await mac.call("mac_shell", { command: "ls" })).text).toBe("This connection has no tool with that name.");
    expect((await mac.call("mac_open_app", { app: "Classify; rm -rf ~" })).ok).toBe(false);
    expect((await mac.call("mac_click", { element_token: "a b", pid: 1, window_id: 2 })).ok).toBe(false);
    expect((await mac.call("mac_hotkey", { keys: ["cmd", "$(x)"] })).ok).toBe(false);
    expect(ran.some((entry) => entry.args[0] === "call" || entry.command === "open")).toBe(false);
  });

  it("reports the release, the permissions, and the idle time, and opens the grant prompts", async () => {
    const ran: Ran[] = [];
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran, { screenRecording: false, idleNs: () => 42_500_000_000 }) });
    expect(await mac.status()).toEqual({ installed: true, version: "0.62.1", pinned: true, accessibility: "granted", screenRecording: "denied", idleSeconds: 42 });
    expect(await mac.grant()).toEqual({ ok: true, text: "permissions guide started" });
    expect(ran.at(-1)?.args).toEqual(["permissions", "grant"]);
    const none = createMacComputer({ platform: "darwin", run: fakeCuaDriver([], { version: null }) });
    expect(await none.grant()).toEqual({ ok: false, text: installText() });
  });
});

describe("Mac computer use: the cua-driver 0.62.1 contract", () => {
  it("refuses element_index before cua-driver runs, because 0.62.1 refuses it", async () => {
    const ran: Ran[] = [];
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran) });
    const useToken = { ok: false, text: "Use element_token from mac_get_window_state.", image: null };
    expect(await mac.call("mac_click", { pid: 42, window_id: 7, element_index: 13 })).toEqual(useToken);
    expect(await mac.call("mac_type_text", { text: "hi", pid: 42, window_id: 7, element_index: 12 })).toEqual(useToken);
    expect(ran.some((entry) => entry.args[0] === "call")).toBe(false);
  });

  it("passes the whole 0.62.1 refusal on instead of cua-driver failed", () => {
    const refusal = JSON.parse(CUA("click-element-index-refused.json")) as { refusal: { message: string } };
    expect(refusal.refusal.message.length).toBeGreaterThan(200);
    expect(parseCuaReply("click", CUA("click-element-index-refused.json"), 1)).toEqual({ ok: false, text: `invalid_arguments: ${refusal.refusal.message}` });
    expect(parseCuaReply("click", "element_token is stale; call get_window_state again to refresh\n", 1).text).toBe(
      "element_token is stale; call get_window_state again to refresh",
    );
    expect(parseCuaReply("click", "", 1, "cua-driver daemon is not running\n").text).toBe("cua-driver daemon is not running");
    expect(parseCuaReply("click", "", 1).text).toBe("cua-driver failed");
    expect(parseCuaReply("click", JSON.stringify({ status: "refused", refusal: { code: "x", message: "m".repeat(5_000) } }), 1).text.length).toBeLessThan(700);
  });

  it("sends the revision of the last read, and tells the bot when the window changed since", async () => {
    const ran: Ran[] = [];
    let revision = WINDOW_STATE.ui_tree_revision;
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran, { revision: () => revision }) });
    await mac.call("mac_get_window_state", { pid: 42, window_id: 7 });
    revision += 1;
    expect(await mac.call("mac_click", { pid: 42, window_id: 7, element_token: "s000000a1:13" })).toEqual({
      ok: false,
      text: "stale_revision: ui_tree_revision does not match the current tree of this window; call get_window_state again",
      image: null,
    });
    await mac.call("mac_get_window_state", { pid: 42, window_id: 7 });
    expect((await mac.call("mac_click", { pid: 42, window_id: 7, element_token: "s000000a1:13" })).ok).toBe(true);
  });

  it("re-reads once and clicks the same element when a token went stale", async () => {
    const calls: { tool: string; input: Record<string, unknown> }[] = [];
    let reads = 0;
    const run = (command: string, args: readonly string[], stdin?: string): Promise<CommandResult> => {
      if (command === "ioreg") return Promise.resolve({ code: 0, stdout: '"HIDIdleTime" = 600000000000', stderr: "" });
      if (args[0] === "--version") return Promise.resolve({ code: 0, stdout: `cua-driver ${CUA_DRIVER_PIN}\n`, stderr: "" });
      if (args[0] === "permissions") return Promise.resolve({ code: 0, stdout: JSON.stringify({ permissions: { accessibility: true, screen_recording: true } }), stderr: "" });
      const input = JSON.parse(stdin ?? "{}") as Record<string, unknown>;
      calls.push({ tool: args[1] ?? "", input });
      if (args[1] === "get_window_state") {
        reads += 1;
        return Promise.resolve({ code: 0, stdout: CUA(reads === 1 ? "get-window-state-classify.json" : "get-window-state-classify-churned.json"), stderr: "" });
      }
      const stale = input["element_token"] !== "s000000b2:2" && input["element_token"] !== "s000000b2:5";
      return Promise.resolve(stale ? { code: 1, stdout: CUA("click-stale-element-token.json"), stderr: "" } : { code: 0, stdout: JSON.stringify({ status: "ok" }), stderr: "" });
    };
    const mac = createMacComputer({ platform: "darwin", run });
    await mac.call("mac_get_window_state", { pid: 42, window_id: 7 });
    expect(await mac.call("mac_click", { pid: 42, window_id: 7, element_token: "s000000b1:2" })).toEqual({ ok: true, text: "ok", image: null });
    expect(calls.map((entry) => entry.tool)).toEqual(["get_window_state", "click", "get_window_state", "click"]);
    expect(calls[2]?.input).toEqual({ session: "classify", pid: 42, window_id: 7, include_screenshot: false });
    expect(calls[3]?.input).toMatchObject({ element_token: "s000000b2:2", ui_tree_revision: 1764800000000200 });
  });

  it("retries a stale type_text the same way, and the new read replaces the old", async () => {
    const calls: string[] = [];
    let reads = 0;
    const run = (command: string, args: readonly string[], stdin?: string): Promise<CommandResult> => {
      if (command === "ioreg") return Promise.resolve({ code: 0, stdout: '"HIDIdleTime" = 600000000000', stderr: "" });
      if (args[0] === "--version") return Promise.resolve({ code: 0, stdout: `cua-driver ${CUA_DRIVER_PIN}\n`, stderr: "" });
      if (args[0] === "permissions") return Promise.resolve({ code: 0, stdout: JSON.stringify({ permissions: { accessibility: true, screen_recording: true } }), stderr: "" });
      const input = JSON.parse(stdin ?? "{}") as Record<string, unknown>;
      const sent = input["element_token"];
      calls.push(`${args[1] ?? ""}:${typeof sent === "string" ? sent : ""}`);
      if (args[1] === "get_window_state") {
        reads += 1;
        return Promise.resolve({ code: 0, stdout: CUA(reads === 1 ? "get-window-state-classify.json" : "get-window-state-classify-churned.json"), stderr: "" });
      }
      const fresh = input["element_token"] === "s000000b2:3";
      return Promise.resolve(fresh ? { code: 0, stdout: JSON.stringify({ status: "ok" }), stderr: "" } : { code: 1, stdout: CUA("click-stale-element-token.json"), stderr: "" });
    };
    const mac = createMacComputer({ platform: "darwin", run });
    await mac.call("mac_get_window_state", { pid: 42, window_id: 7 });
    expect((await mac.call("mac_type_text", { text: "hi", pid: 42, window_id: 7, element_token: "s000000b1:3" })).ok).toBe(true);
    expect(calls).toEqual(["get_window_state:", "type_text:s000000b1:3", "get_window_state:", "type_text:s000000b2:3"]);
  });

  it("returns the refusal without a retry when the element is gone, changed, or ambiguous, and retries only once", async () => {
    const tree = (rows: string): string => JSON.stringify({ ...JSON.parse(CUA("get-window-state-classify.json")), snapshot_id: "s000000c1", tree_markdown: rows });
    const read = "- [0] AXWindow \"Classify\"\n  - [1] AXButton \"Settings\" [actions=[press]]\n  - [2] AXButton [actions=[press]]\n  - [3] AXButton \"Copy\" [actions=[press]]\n  - [4] AXButton \"Copy\" [actions=[press]]";
    const after: Record<string, string> = {
      gone: "- [0] AXWindow \"Classify\"\n  - [1] AXButton \"New chat\" [actions=[press]]",
      renamed: "- [0] AXWindow \"Classify\"\n  - [1] AXButton \"Preferences\" [actions=[press]]",
      moved: "- [0] AXWindow \"Classify\"\n  - [1] AXGroup\n    - [1] AXButton \"Settings\" [actions=[press]]",
      twice: "- [0] AXWindow \"Classify\"\n  - [1] AXButton \"Settings\" [actions=[press]]\n  - [2] AXButton \"Settings\" [actions=[press]]",
      same: "- [0] AXWindow \"Classify\"\n  - [1] AXButton \"Settings\" [actions=[press]]",
    };
    const attempt = async (name: string, token: string): Promise<{ text: string; clicks: number }> => {
      let reads = 0;
      let clicks = 0;
      const run = (command: string, args: readonly string[]): Promise<CommandResult> => {
        if (command === "ioreg") return Promise.resolve({ code: 0, stdout: '"HIDIdleTime" = 600000000000', stderr: "" });
        if (args[0] === "--version") return Promise.resolve({ code: 0, stdout: `cua-driver ${CUA_DRIVER_PIN}\n`, stderr: "" });
        if (args[0] === "permissions") return Promise.resolve({ code: 0, stdout: JSON.stringify({ permissions: { accessibility: true, screen_recording: true } }), stderr: "" });
        if (args[1] === "get_window_state") {
          reads += 1;
          return Promise.resolve({ code: 0, stdout: tree(reads === 1 ? read : (after[name] ?? "")), stderr: "" });
        }
        clicks += 1;
        return Promise.resolve({ code: 1, stdout: CUA("click-stale-element-token.json"), stderr: "" });
      };
      const mac = createMacComputer({ platform: "darwin", run });
      await mac.call("mac_get_window_state", { pid: 42, window_id: 7 });
      const reply = await mac.call("mac_click", { pid: 42, window_id: 7, element_token: token });
      return { text: reply.ok ? "ok" : reply.text, clicks };
    };
    const refused = "stale_element_token: element_token is stale; call get_window_state again to refresh";
    for (const name of ["gone", "renamed", "moved"]) expect(await attempt(name, "s000000c1:1")).toEqual({ text: refused, clicks: 1 });
    expect(await attempt("twice", "s000000c1:1")).toEqual({ text: refused, clicks: 1 });
    expect(await attempt("same", "s000000c1:2")).toEqual({ text: refused, clicks: 1 });
    expect(await attempt("same", "s000000c1:3")).toEqual({ text: refused, clicks: 1 });
    expect(await attempt("same", "s000000c1:1")).toEqual({ text: refused, clicks: 2 });
  });

  it("reads the refusal code from every place cua-driver puts it", () => {
    expect(refusalCode(CUA("click-stale-element-token.json"))).toBe("stale_element_token");
    expect(refusalCode(CUA("click-stale-revision.json"))).toBe("stale_revision");
    expect(refusalCode(JSON.stringify({ code: "window_id_not_found", hint: "h" }))).toBe("window_id_not_found");
    expect(refusalCode("element_token is stale")).toBeNull();
    expect(refusalCode("")).toBeNull();
  });

  it("passes a refusal on the list path too", async () => {
    const refused: CommandResult = { code: 1, stdout: JSON.stringify({ status: "refused", refusal: { code: "invalid_arguments", message: "list_windows: pid 42 is not running" } }), stderr: "" };
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver([], { reply: (tool) => (tool === "list_windows" ? refused : undefined) }) });
    expect(await mac.call("mac_list_windows", { pid: 42 })).toEqual({ ok: false, text: "invalid_arguments: list_windows: pid 42 is not running", image: null });
  });

  it("tells the bot window_id_not_found and to list windows again, for a read and a screenshot of a closed window", async () => {
    const gone: CommandResult = { code: 1, stdout: CUA("window-id-not-found.json"), stderr: "" };
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver([], { reply: (tool) => (tool === "get_window_state" ? gone : undefined) }) });
    for (const name of ["mac_get_window_state", "mac_screenshot"]) {
      const reply = await mac.call(name, { pid: 2156, window_id: 7 });
      expect(reply.ok).toBe(false);
      expect(reply.text).toContain("window_id_not_found");
      expect(reply.text).toContain("No window matches that target now.");
      expect(reply.text).toContain("the window may have closed");
      expect(reply.text.endsWith("Next: call mac_list_windows.")).toBe(true);
    }
    expect(parseCuaReply("get_window_state", gone.stdout, 0).ok).toBe(false);
    expect(parseCuaReply("screenshot", gone.stdout, 0).ok).toBe(false);
    const long = JSON.stringify({ code: "x", hint: "h".repeat(5_000), next_call: { tool: "list_windows" } });
    const clipped = parseCuaReply("click", long, 1).text;
    expect(clipped.length).toBeLessThan(700);
    expect(clipped.endsWith("Next: call mac_list_windows.")).toBe(true);
    expect(parseCuaReply("click", JSON.stringify({ code: "x", hint: "h", next_call: { tool: "rm -rf" } }), 1).text).toBe("x: h");
  });

  it("presses punctuation keys by the character cua-driver 0.62.1 accepts", async () => {
    const ran: Ran[] = [];
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran) });
    const sent = async (keys: string[]): Promise<Record<string, unknown>> => {
      expect((await mac.call("mac_hotkey", { keys })).ok).toBe(true);
      return JSON.parse(ran.filter((entry) => entry.args[0] === "call").at(-1)?.stdin ?? "{}") as Record<string, unknown>;
    };
    expect(await sent(["="])).toMatchObject({ key: "=" });
    expect(await sent(["equal"])).toMatchObject({ key: "=" });
    expect(await sent(["Comma"])).toMatchObject({ key: "," });
    expect(await sent(["left_bracket"])).toMatchObject({ key: "[" });
    expect(await sent(["cmd", "minus"])).toMatchObject({ keys: ["cmd", "-"] });
    const punctuation = (JSON.parse(CUA("arguments.json")) as { punctuation_keys: string[] }).punctuation_keys;
    for (const key of punctuation) expect(await sent([key])).toMatchObject({ key });
    expect(macCallEffect("mac_hotkey", { keys: ["Return"] })).toBe("send");
  });
});

const ARGUMENT_NAMES: ReadonlySet<string> = new Set([
  ...MAC_TOOLS.flatMap((entry) => schemaArguments(entry.name)),
  ...ACCEPTED.common,
  ...ACCEPTED.click,
  ...ACCEPTED.type_text,
  ...ACCEPTED.get_window_state,
]);

function schemaArguments(tool: string): string[] {
  const schema = MAC_TOOLS.find((entry) => entry.name === tool)?.inputSchema;
  const properties = isPlainObject(schema) ? schema["properties"] : undefined;
  return isPlainObject(properties) ? Object.keys(properties) : [];
}

function strayArguments(tool: string, hint: string): string[] {
  const named = MAC_TOOLS.filter((entry) => entry.name === tool || hint.includes(entry.name)).flatMap((entry) => schemaArguments(entry.name));
  const words = new Set(hint.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*\b/g) ?? []);
  return [...words].filter((word) => ARGUMENT_NAMES.has(word) && !named.includes(word));
}

const VALID: Readonly<Record<string, Record<string, unknown>>> = {
  mac_list_apps: {},
  mac_open_app: { app: "Classify" },
  mac_list_windows: { pid: 42 },
  mac_get_window_state: { pid: 42, window_id: 7 },
  mac_screenshot: { pid: 42, window_id: 7 },
  mac_click: { x: 1, y: 2 },
  mac_type_text: { text: "hello" },
  mac_hotkey: { keys: ["cmd", "s"] },
};

describe("Mac computer use: hints in tool results", () => {
  it("names an argument only next to a tool whose schema takes it", async () => {
    const hints: { tool: string; hint: string }[] = [];
    const busy = createMacComputer({ platform: "darwin", run: fakeCuaDriver([], { idleNs: () => 5_000_000_000 }), now: () => 1_000_000 });
    const idle = createMacComputer({ platform: "darwin", run: fakeCuaDriver([]) });
    for (const entry of MAC_TOOLS) {
      const result = await busy.call(entry.name, VALID[entry.name] ?? {}, () => undefined);
      hints.push({ tool: entry.name, hint: result.text.split("\n")[0] ?? "" });
      const refused = await idle.call(entry.name, {});
      if (!refused.ok) hints.push({ tool: entry.name, hint: refused.text });
    }
    const cut = createMacComputer({
      platform: "darwin",
      run: fakeCuaDriver([], { reply: (tool) => (tool === "get_window_state" ? { code: 0, stdout: CUA("get-window-state-truncated.json"), stderr: "" } : undefined) }),
    });
    const tree = await cut.call("mac_get_window_state", VALID["mac_get_window_state"]);
    expect(tree.text).toContain("Pass a larger max_elements, or query/max_depth to reach the rest.");
    hints.push({ tool: "mac_get_window_state", hint: tree.text });
    expect(hints.flatMap(({ tool, hint }) => strayArguments(tool, hint).map((word) => `${tool}: ${word} in "${hint.slice(0, 160)}"`))).toEqual([]);
  });

  it("tells a read that reading is fine and which tools need the person's yes", async () => {
    const busy = createMacComputer({ platform: "darwin", run: fakeCuaDriver([], { idleNs: () => 5_000_000_000 }), now: () => 1_000_000 });
    const read = await busy.call("mac_list_apps", {});
    expect(read.ok).toBe(true);
    const note = read.text.split("\n")[0] ?? "";
    expect(note).toContain("Reading is allowed");
    for (const entry of MAC_TOOLS) expect(note.includes(entry.name)).toBe(entry.effect === "write");
    expect(note).toContain("in_use_ok: true");
  });

  it("takes query, max_elements, and max_depth on a window read and passes them to cua-driver", async () => {
    const ran: Ran[] = [];
    const mac = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran) });
    const args = { pid: 42, window_id: 7, query: "Save|Cancel", max_elements: 600, max_depth: 12 };
    const schema = MAC_TOOLS.find((entry) => entry.name === "mac_get_window_state")?.inputSchema;
    expect(checkArguments(schema, args).problem).toBeNull();
    expect((await mac.call("mac_get_window_state", args)).ok).toBe(true);
    const input = JSON.parse(ran.filter((entry) => entry.args[1] === "get_window_state").at(-1)?.stdin ?? "{}") as Record<string, unknown>;
    expect(input).toEqual({ session: "classify", pid: 42, window_id: 7, include_screenshot: false, query: "Save|Cancel", max_elements: 600, max_depth: 12 });
    const before = ran.length;
    for (const bad of [{ query: "" }, { max_elements: 0 }, { max_depth: 1.5 }, { query: 3 }]) {
      expect((await mac.call("mac_get_window_state", { pid: 42, window_id: 7, ...bad })).ok).toBe(false);
    }
    expect(ran.slice(before).some((entry) => entry.args[0] === "call")).toBe(false);
  });
});

describe("Mac computer use: the effects of each tool", () => {
  it("asks for Return and for text that sends, and lets clicks and plain typing through in full mode", () => {
    expect(macCallEffect("mac_hotkey", { keys: ["return"] })).toBe("send");
    expect(macCallEffect("mac_hotkey", { keys: ["cmd", "Enter"] })).toBe("send");
    expect(macCallEffect("mac_hotkey", { keys: ["cmd", "s"] })).toBeNull();
    expect(macCallEffect("mac_type_text", { text: "please send the invoice" })).toBe("send");
    expect(macCallEffect("mac_type_text", { text: "hello" })).toBeNull();
    expect(macCallEffect("mac_click", { element_token: "s000000a1:3" })).toBeNull();
    expect(macCallEffect("mac_hotkey", { keys: ["="] })).toBeNull();
    const request = (effect: "write" | "send") => ({
      tool: "connector_call",
      effect,
      contained: false,
      command: null,
      alwaysAsk: false,
      settingsChange: false,
      review: null,
      connector: { connectorId: MAC_CONNECTOR, tool: "mac_click", address: "mac/test-mac", arguments: {} },
    });
    expect(decide("full", request("write"), { allowlist: [], orchestrator: false })).toBe("allow");
    expect(decide("full", request("send"), { allowlist: [], orchestrator: false })).toBe("ask");
  });

  it("ships every tool with its effect, and one plain field for the Mac", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const entry = loadCatalog(root).find((item) => item.id === "mac");
    if (entry === undefined) throw new Error("missing mac");
    const plugin = readPlugin(entry.dir);
    const connector = plugin.connectors.find((item) => item.id === MAC_CONNECTOR);
    if (connector === undefined) throw new Error("missing connector");
    expect(Object.fromEntries(connector.toolRules.map((rule) => [rule.name, rule.effect]))).toEqual(
      Object.fromEntries(MAC_TOOLS.map((tool) => [tool.name, tool.effect])),
    );
    expect(connector.keyFields.map((field) => ({ id: field.id, secret: field.secret }))).toEqual([{ id: "host", secret: false }]);
    expect(plugin.skills.map((skill) => skill.name)).toEqual(["mac"]);
  });
});

describe("Mac computer use: routed to the Mac", () => {
  it("connects by default when a joined Mac reports cua-driver, once, and runs the loop there", async () => {
    const db = open();
    registerPrimary(db, NOW);
    db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, 'joined', 'test-key', ?)").run("dev-mac", "Test Mac", NOW);
    const ran: Ran[] = [];
    const device = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran) });
    const secrets = memorySecrets();
    const inner = refusingClient();
    const mcp = withMacComputer(inner, { db: () => db, asks: () => linkedAsks(computerRequestHandlers(device), true), local: null });
    const host = { db, dataDir: tempDir(), secrets, mcp, now: () => new Date(NOW) };
    expect(await seedMacConnection(host, "dev-mac", [{ name: "claude" }])).toBeNull();
    const id = await seedMacConnection(host, "dev-mac", [{ name: "cua-driver" }]);
    expect(id).toBe("mac-dev-mac");
    expect(readConnection(db, "mac-dev-mac")).toMatchObject({ connector: "mac", label: "test-mac", state: "connected" });
    expect(await seedMacConnection(host, "dev-mac", [{ name: "cua-driver" }])).toBeNull();
    expect(countConnections(db)).toBe(1);

    const opened = await callConnection(db, secrets, mcp, "mac-dev-mac", "mac_open_app", { app: "Classify" }, NOW);
    expect(opened).toEqual({ ok: true, result: { content: [{ type: "text", text: "opened Classify" }] } });
    const clicked = await callConnection(db, secrets, mcp, "mac-dev-mac", "mac_click", { pid: 42, window_id: 7, element_token: "s000000a1:13" }, NOW);
    expect(JSON.stringify(clicked)).not.toContain("isError");
    const shot = await callConnection(db, secrets, mcp, "mac-dev-mac", "mac_screenshot", { pid: 42, window_id: 7 }, NOW);
    expect(shot).toEqual({ ok: true, result: { content: [{ type: "text", text: "window screenshot" }, { type: "image", mimeType: "image/png", data: PNG }] } });
    expect(inner.calls).toEqual([]);
  });

  it("does not add the connection again after the person removed it", async () => {
    const db = open();
    registerPrimary(db, NOW);
    db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, 'joined', 'test-key', ?)").run("dev-mac", "Test Mac", NOW);
    const mcp = withMacComputer(refusingClient(), { db: () => db, asks: () => null, local: null });
    const host = { db, dataDir: tempDir(), secrets: memorySecrets(), mcp, now: () => new Date(NOW) };
    await seedMacConnection(host, "dev-mac", [{ name: "cua-driver" }]);
    await removeConnection(db, host.secrets, "mac-dev-mac", NOW);
    expect(await seedMacConnection(host, "dev-mac", [{ name: "cua-driver" }])).toBeNull();
    expect(countConnections(db)).toBe(0);
  });

  it("names an offline Mac, and a Mac that has not updated, in fixed sentences", async () => {
    const db = open();
    registerPrimary(db, NOW);
    db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, 'joined', 'test-key', ?)").run("dev-mac", "Test Mac", NOW);
    const secrets = memorySecrets();
    let online = false;
    const handlers = computerRequestHandlers(createMacComputer({ platform: "darwin", run: fakeCuaDriver([]) }));
    const mcp = withMacComputer(refusingClient(), { db: () => db, asks: () => linkedAsks(handlers, online), local: null });
    await seedMacConnection({ db, dataDir: tempDir(), secrets, mcp, now: () => new Date(NOW) }, "dev-mac", [{ name: "cua-driver" }]);
    const offline = await callConnection(db, secrets, mcp, "mac-dev-mac", "mac_list_apps", {}, NOW);
    expect(offline).toEqual({ ok: true, result: { content: [{ type: "text", text: offlineText("Test Mac") }], isError: true } });
    expect(readConnection(db, "mac-dev-mac")?.state).toBe("connected");
    online = true;
    const old = withMacComputer(refusingClient(), { db: () => db, asks: () => linkedAsks({}, true), local: null });
    const outdated = await callConnection(db, secrets, old, "mac-dev-mac", "mac_list_apps", {}, NOW);
    expect(JSON.stringify(outdated)).toContain("This needs a newer Classify on Test Mac. Update Classify there.");
    await expect(computerStatusOf({ db: () => db, asks: () => linkedAsks({}, true), local: null }, "dev-mac")).rejects.toThrow("This needs a newer Classify on Test Mac. Update Classify there.");
  });

  it("tells the primary Mac's device row that cua-driver is installing, or why it failed, until it is there", async () => {
    const db = open();
    registerPrimary(db, NOW);
    const primary = readPrimary(db) ?? "";
    db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, 'joined', 'test-key', ?)").run("dev-mac", "Test Mac", NOW);
    const dataDir = tempDir();
    const services = { db, dataDir, platform: "darwin" as const, desktopRun: fakeCuaDriver([]) };
    const write = (row: object) => {
      mkdirSync(join(dataDir, "deps"), { recursive: true });
      writeFileSync(join(dataDir, "deps", "status.json"), JSON.stringify({ updatedAt: "now", enabled: true, tools: [row] }));
    };
    expect((await computerStatus(services, { device: primary })).reason).toBeNull();
    write({ id: "cua-driver", version: null, state: "installing", reason: null, command: "x" });
    expect((await computerStatus(services, { device: primary })).reason).toBe(`Installing cua-driver ${CUA_DRIVER_PIN} in the background.`);
    write({ id: "cua-driver", version: null, state: "failed", reason: "The installer exited with code 22.", command: "x" });
    expect((await computerStatus(services, { device: primary })).reason).toBe("The installer exited with code 22.");
    write({ id: "cua-driver", version: CUA_DRIVER_PIN, state: "installed", reason: null, command: null });
    expect((await computerStatus(services, { device: primary })).reason).toBeNull();
  });

  it("reads the status and opens the grant prompts on the primary Mac itself", async () => {
    const db = open();
    registerPrimary(db, NOW);
    const primary = readPrimary(db) ?? "";
    const ran: Ran[] = [];
    const local = createMacComputer({ platform: "darwin", run: fakeCuaDriver(ran, { accessibility: false }) });
    const route = { db: () => db, asks: () => null, local };
    expect(await computerStatusOf(route, primary)).toMatchObject({ installed: true, accessibility: "denied", reason: `Accessibility is not allowed for cua-driver. ${GRANT_STEP}` });
    expect(await grantComputer(route, primary)).toEqual({ ok: true, text: "permissions guide started" });
    await expect(computerStatusOf({ db: () => db, asks: () => null, local: null }, primary)).rejects.toThrow(MethodError);
  });
});

function countConnections(db: DatabaseSync): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM connections WHERE connector_id = 'mac'").get() as { n: number }).n;
}

function linkedAsks(handlers: DeviceRequestHandlers, online: boolean): DeviceAsks {
  const table = handlers as Record<string, (params: unknown, context: { signal: AbortSignal; part: (data: unknown) => void }) => unknown>;
  return {
    online: () => online,
    ask: (device: string, name: string, params: unknown, options?: { onPart?: (part: never) => void }) => {
      if (!online) return Promise.reject(new MethodError("unavailable", `device ${device} is offline`));
      const handler = table[name];
      if (handler === undefined) return Promise.reject(new MethodError("unavailable", featureMissingText({ side: "device", feature: name, deviceName: "Test Mac" })));
      return Promise.resolve(handler(params, { signal: new AbortController().signal, part: (data) => options?.onPart?.(data as never) }));
    },
    advertise: () => undefined,
    onConnect: () => () => undefined,
    attach: () => undefined,
    detach: () => undefined,
    receive: () => undefined,
  } as unknown as DeviceAsks;
}

function refusingClient(): McpClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listTools() {
      calls.push("listTools");
      return Promise.resolve({ ok: false, error: "the inner client was used", kind: "error" });
    },
    callTool(input) {
      calls.push(input.name);
      return Promise.resolve({ ok: false, error: "the inner client was used", kind: "error" });
    },
  };
}

function memorySecrets(): SecretStore {
  const values = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put(id, value) {
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(values.get(id) ?? null),
    delete(id) {
      values.delete(id);
      return Promise.resolve();
    },
  } as SecretStore;
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-mac-"));
  directories.push(dir);
  return dir;
}

