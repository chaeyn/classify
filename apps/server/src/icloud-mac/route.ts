import type { DatabaseSync } from "node:sqlite";
import { readConnection, readConnector, type CallToolOutcome, type McpClient } from "../connectors/connectors.js";
import { readDevice, readPrimary } from "../devices/devices.js";
import type { DeviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { SERVICE_TITLE, settingsPath, type ICloudAccess, type ICloudWaiting, type MacICloud } from "./device.js";
import { ICLOUD_SERVICES, macTool, macToolList, type ICloudService } from "./tools.js";

const MAC_CONNECTOR = "icloud-mac";
const MAC_PLUGIN = "icloud";
const MAC_FIELD = "mac";

const ACCESS_ANSWER_MS = 300_000;
const CALL_ANSWER_MS = 120_000;

interface MacICloudRoute {
  readonly db: () => DatabaseSync | null;
  readonly asks: () => DeviceAsks | null;
  readonly local: MacICloud | null;
}

type Target = { readonly kind: "local"; readonly name: string } | { readonly kind: "device"; readonly id: string; readonly name: string };

type Way =
  | { readonly ok: true; readonly name: string; readonly access: (prompt: boolean, waiting?: ICloudWaiting) => Promise<ICloudAccess>; readonly call: (tool: string, args: unknown) => Promise<{ ok: boolean; text: string }> }
  | { readonly ok: false; readonly message: string };

export function withMacICloud(inner: McpClient, route: MacICloudRoute): McpClient {
  const callTool = inner.callTool?.bind(inner);
  return {
    async listTools(input) {
      const target = input.session === undefined ? null : targetOf(route, input.session);
      if (target === null) return inner.listTools(input);
      input.onAttempt?.();
      const way = wayTo(route, target);
      if (!way.ok) return { ok: false, error: way.message, kind: "error" };
      let access: ICloudAccess;
      try {
        access = await way.access(true, (service) => input.onAttempt?.(waitingText(way.name, service)));
      } catch (error) {
        return { ok: false, error: failureText(error, way.name), kind: "error" };
      }
      const report = accessReport(way.name, access);
      if (!ICLOUD_SERVICES.some((service) => access[service] === "granted")) {
        return { ok: false, error: report ?? `No iCloud service is allowed on ${way.name}.`, kind: "permission" };
      }
      return { ok: true, tools: macToolList(), ...(report === null ? {} : { note: report }) };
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
      if (macTool(input.name) === undefined) return toolResult(false, "This connection has no tool with that name.");
      const way = wayTo(route, target);
      if (!way.ok) return toolResult(false, way.message);
      try {
        const answer = await way.call(input.name, input.arguments);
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

function targetOf(route: MacICloudRoute, session: string): Target | null {
  const db = route.db();
  if (db === null) return null;
  const connection = readConnection(db, session);
  if (connection === null || connection.connector !== MAC_CONNECTOR) return null;
  const connector = readConnector(db, MAC_CONNECTOR);
  if (connector === null || connector.plugin !== MAC_PLUGIN || !fromCatalog(db, MAC_PLUGIN)) return null;
  const id = connection.settings.find((setting) => setting.field === MAC_FIELD)?.value.trim() ?? "";
  const device = id === "" ? null : readDevice(db, id);
  if (device === null) return { kind: "device", id, name: "that Mac" };
  if (device.kind === "primary" && readPrimary(db) === device.id) return { kind: "local", name: device.name };
  return { kind: "device", id: device.id, name: device.name };
}

function fromCatalog(db: DatabaseSync, plugin: string): boolean {
  const row = db.prepare("SELECT source FROM plugins WHERE id = ?").get(plugin) as { source?: unknown } | undefined;
  return row?.source === "catalog";
}

function wayTo(route: MacICloudRoute, target: Target): Way {
  if (target.kind === "local") {
    const local = route.local;
    if (local === null) return { ok: false, message: `${target.name} is not a Mac, so it cannot reach iCloud through macOS. ${PASSWORD_WAY}` };
    return { ok: true, name: target.name, access: (prompt, waiting) => local.access(prompt, waiting), call: (tool, args) => local.call(tool, args) };
  }
  const db = route.db();
  const asks = route.asks();
  const device = db === null || target.id === "" ? null : readDevice(db, target.id);
  if (device === null || device.revoked || device.kind !== "joined" || asks === null) {
    return { ok: false, message: `The Mac for this iCloud connection is no longer joined to Classify. ${PASSWORD_WAY}` };
  }
  if (!asks.online(device.id)) return { ok: false, message: offlineText(device.name) };
  return {
    ok: true,
    name: device.name,
    access: (prompt, waiting) =>
      asks.ask(
        device.id,
        "icloud.access",
        { prompt },
        {
          timeoutMs: ACCESS_ANSWER_MS,
          onPart: (part) => {
            if (part.waiting !== undefined) waiting?.(part.waiting);
          },
        },
      ),
    call: (tool, args) =>
      asks.ask(
        device.id,
        "icloud.call",
        { tool, ...(args === undefined ? {} : { arguments: args }) },
        { timeoutMs: CALL_ANSWER_MS },
      ),
  };
}

const PASSWORD_WAY = "To reach iCloud while the Mac is off, connect iCloud with an app-specific password (Connect apps → iCloud → App-specific password).";

export function waitingText(name: string, service: ICloudService): string {
  const prompt = service === "mail" ? "the prompt to let Classify control Mail" : `the ${SERVICE_TITLE[service]} prompt`;
  return `Waiting for ${prompt} on ${name}. Answer it on that Mac.`;
}

export function offlineText(name: string): string {
  return `${name} is offline, and iCloud on this connection runs on that Mac. Open Classify on ${name} or wake it, then try again. ${PASSWORD_WAY}`;
}

function failureText(error: unknown, name: string): string {
  if (error instanceof MethodError) {
    if (error.code === "unavailable" && /did not answer in time/.test(error.message)) return `${name} did not answer in time. Try again.`;
    if (error.code === "unavailable" && /^device \S+ /.test(error.message)) return offlineText(name);
    return `${name}: ${error.message}`.slice(0, 2000);
  }
  return `${name} could not reach iCloud.`;
}

export function accessReport(name: string, access: ICloudAccess): string | null {
  const parts = ICLOUD_SERVICES.map((service) => `${SERVICE_TITLE[service]} ${stateWord(access[service])}`);
  const blocked = ICLOUD_SERVICES.filter((service) => access[service] === "denied" || access[service] === "restricted");
  const missing = ICLOUD_SERVICES.filter((service) => access[service] === "no_account");
  const pending = ICLOUD_SERVICES.filter((service) => access[service] === "not_determined");
  if (blocked.length === 0 && missing.length === 0 && pending.length === 0 && access.mail !== "unknown") return null;
  const lines = [`On ${name}: ${parts.join(", ")}.`];
  for (const service of blocked) lines.push(`To allow ${SERVICE_TITLE[service]}, open ${settingsPath(service)}.`);
  if (missing.length > 0) lines.push(`Sign in to iCloud for ${missing.map((service) => SERVICE_TITLE[service]).join(" and ")} on that Mac.`);
  if (pending.length > 0) lines.push("Answer the macOS prompt on that Mac, then test the connection again.");
  return lines.join(" ");
}

function stateWord(state: string): string {
  switch (state) {
    case "granted":
      return "allowed";
    case "denied":
      return "denied";
    case "restricted":
      return "restricted";
    case "not_determined":
      return "not answered";
    case "no_account":
      return "has no iCloud account";
    default:
      return "not checked";
  }
}
