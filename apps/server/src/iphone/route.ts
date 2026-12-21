import type { DatabaseSync } from "node:sqlite";
import { readConnection, readConnector, type CallToolOutcome, type McpClient } from "../connectors/connectors.js";
import { listDevices, readDevice, readPrimary } from "../devices/devices.js";
import type { DeviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import type { IphoneAccess, IphoneCallResult, IphoneCheck, IphoneDevice, IphoneWaiting } from "./device.js";
import { iphoneTool, iphoneToolList, REFUSED_TEXT, REFUSED_TOOLS } from "./tools.js";

export const IPHONE_CONNECTOR = "iphone";
const IPHONE_PLUGIN = "iphone";
const IPHONE_FIELD = "host";

const ACCESS_ANSWER_MS = 300_000;
const CALL_ANSWER_MS = 120_000;

interface IphoneRoute {
  readonly db: () => DatabaseSync | null;
  readonly asks: () => DeviceAsks | null;
  readonly local: IphoneDevice | null;
}

type Target = { readonly kind: "local"; readonly name: string } | { readonly kind: "device"; readonly id: string; readonly name: string };

type Way =
  | {
      readonly ok: true;
      readonly name: string;
      readonly access: (waiting: IphoneWaiting) => Promise<IphoneAccess>;
      readonly call: (tool: string, args: unknown, chunk: (data: string) => void) => Promise<IphoneCallResult>;
    }
  | { readonly ok: false; readonly message: string };

export function withIphoneDevice(inner: McpClient, route: IphoneRoute): McpClient {
  const callTool = inner.callTool?.bind(inner);
  return {
    async listTools(input) {
      const target = input.session === undefined ? null : targetOf(route, input.session);
      if (target === null) return inner.listTools(input);
      input.onAttempt?.();
      const way = wayTo(route, target);
      if (!way.ok) return { ok: false, error: way.message, kind: "error" };
      let access: IphoneAccess;
      try {
        access = await way.access((check) => input.onAttempt?.(waitingText(way.name, check)));
      } catch (error) {
        return { ok: false, error: failureText(error, way.name), kind: "error" };
      }
      const report = accessReport(way.name, access);
      if (!access.ready) return { ok: false, error: report, kind: "permission" };
      return { ok: true, tools: iphoneToolList(), note: report };
    },
    deferred: (session) => inner.deferred?.(session) ?? false,
    stop: (session) => {
      inner.stop?.(session);
    },
    close: () => inner.close?.() ?? Promise.resolve(),
    async callTool(input): Promise<CallToolOutcome> {
      const target = input.session === undefined ? null : targetOf(route, input.session);
      if (target === null) {
        if (callTool === undefined) return { ok: false, error: "the MCP client is not available yet", kind: "error" };
        return callTool(input);
      }
      if (REFUSED_TOOLS.has(input.name)) return toolResult(false, REFUSED_TEXT);
      if (iphoneTool(input.name) === undefined) return toolResult(false, "This connection has no tool with that name.");
      const way = wayTo(route, target);
      if (!way.ok) return toolResult(false, way.message);
      const chunks: string[] = [];
      try {
        const answer = await way.call(input.name, input.arguments, (data) => chunks.push(data));
        if (answer.ok && answer.image !== null) {
          return { ok: true, result: { content: [{ type: "text", text: answer.text }, { type: "image", mimeType: answer.image, data: chunks.join("") }] } };
        }
        return toolResult(answer.ok, answer.text);
      } catch (error) {
        return toolResult(false, failureText(error, way.name));
      }
    },
  };
}

function toolResult(ok: boolean, text: string): CallToolOutcome {
  return { ok: true, result: { content: [{ type: "text", text }], ...(ok ? {} : { isError: true }) } };
}

function targetOf(route: IphoneRoute, session: string): Target | null {
  const db = route.db();
  if (db === null) return null;
  const connection = readConnection(db, session);
  if (connection === null || connection.connector !== IPHONE_CONNECTOR) return null;
  const connector = readConnector(db, IPHONE_CONNECTOR);
  if (connector === null || connector.plugin !== IPHONE_PLUGIN || !fromCatalog(db, IPHONE_PLUGIN)) return null;
  const host = connection.settings.find((setting) => setting.field === IPHONE_FIELD)?.value.trim() ?? "";
  const device = host === "" ? null : (readDevice(db, host) ?? listDevices(db).find((item) => !item.revoked && item.name === host) ?? null);
  if (device === null) return { kind: "device", id: "", name: "that computer" };
  if (device.kind === "primary" && readPrimary(db) === device.id) return { kind: "local", name: device.name };
  return { kind: "device", id: device.id, name: device.name };
}

function fromCatalog(db: DatabaseSync, plugin: string): boolean {
  const row = db.prepare("SELECT source FROM plugins WHERE id = ?").get(plugin) as { source?: unknown } | undefined;
  return row?.source === "catalog";
}

function wayTo(route: IphoneRoute, target: Target): Way {
  if (target.kind === "local") {
    const local = route.local;
    if (local === null) return { ok: false, message: notSupportedText(target.name) };
    return { ok: true, name: target.name, access: (waiting) => local.access(waiting), call: (tool, args, chunk) => local.call(tool, args, chunk) };
  }
  const db = route.db();
  const asks = route.asks();
  const device = db === null || target.id === "" ? null : readDevice(db, target.id);
  if (device === null || device.revoked || device.kind !== "joined" || asks === null) {
    return { ok: false, message: "The computer for this iPhone connection is no longer joined to Classify. Connect the iPhone again from the computer it plugs into." };
  }
  if (!asks.online(device.id)) return { ok: false, message: offlineText(device.name) };
  return {
    ok: true,
    name: device.name,
    access: (waiting) =>
      asks.ask(
        device.id,
        "iphone.access",
        {},
        {
          timeoutMs: ACCESS_ANSWER_MS,
          onPart: (part) => {
            waiting(part.waiting);
          },
        },
      ),
    call: (tool, args, chunk) =>
      asks.ask(
        device.id,
        "iphone.call",
        { tool, ...(args === undefined ? {} : { arguments: args }) },
        {
          timeoutMs: CALL_ANSWER_MS,
          onPart: (part) => {
            chunk(part.data);
          },
        },
      ),
  };
}

export function offlineText(name: string): string {
  return `${name} is offline, and the iPhone on this connection is reached through that computer. Open Classify on ${name} or wake it, then try again.`;
}

function notSupportedText(name: string): string {
  return `${name} cannot reach an iPhone: iph runs only on a Mac or a Windows computer. Connect the iPhone from a Mac that runs Classify.`;
}

function failureText(error: unknown, name: string): string {
  if (error instanceof MethodError) {
    if (error.code === "unavailable" && /did not answer in time/.test(error.message)) return `${name} did not answer in time. Try again.`;
    if (error.code === "unavailable" && /^device \S+ /.test(error.message)) return offlineText(name);
    return `${name}: ${error.message}`.slice(0, 2000);
  }
  return `${name} could not reach the iPhone.`;
}

const STEPS: Readonly<Record<string, (name: string) => string>> = {
  pairing: (name) => `Connect the iPhone to ${name} by USB, unlock it, and tap Trust on it.`,
  connection: (name) =>
    `Plug the iPhone into ${name} by USB, or put it on the same Wi-Fi as ${name} and wake its screen. If ${name} still cannot find it on Wi-Fi, run iph connect --ip with the iPhone's IP address once on ${name}.`,
  developer_mode: () => "Turn on Developer Mode on the iPhone in Settings → Privacy & Security → Developer Mode, restart it, and confirm Turn On.",
  screen_unlocked: () => "Unlock the iPhone.",
};

function stepText(name: string, check: IphoneCheck): string {
  const fixed = STEPS[check.check];
  if (fixed !== undefined) return fixed(name);
  return check.action ?? `The ${check.check.replace(/_/g, " ")} check failed. Test the connection again.`;
}

export function waitingText(name: string, check: string): string {
  const step = STEPS[check]?.(name) ?? `Finish the ${check.replace(/_/g, " ")} step.`;
  return `Waiting for the iPhone on ${name}. ${step}`;
}

export function accessReport(name: string, access: IphoneAccess): string {
  if (!access.ready) {
    const failing = access.checks.find((check) => check.required && check.status !== "ok" && !(check.check === "touch_input" && check.status === "skipped"));
    if (failing === undefined) return `The iPhone on ${name} is not ready. Test the connection again.`;
    return `The iPhone on ${name} is not ready. ${stepText(name, failing)}`;
  }
  if (access.connection === "wifi") return `The iPhone on ${name} is ready over Wi-Fi.`;
  const wifi = access.checks.find((check) => check.check === "wifi");
  if (wifi === undefined || wifi.status === "ok") return `The iPhone on ${name} is ready by USB and over Wi-Fi.`;
  return `The iPhone on ${name} is ready by USB. Wi-Fi is not set up yet, so it works only by cable. Keep it plugged into ${name} and test the connection again.`;
}
