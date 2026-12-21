import type { DatabaseSync } from "node:sqlite";
import { readConnection, readConnector, type CallToolOutcome, type McpClient } from "../connectors/connectors.js";
import { listDevices, readDevice, readPrimary } from "../devices/devices.js";
import type { DeviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { NOT_A_MAC, statusReason, type ComputerCallResult, type ComputerGrant, type ComputerStatus, type MacComputer } from "./device.js";
import { macTool, macToolList } from "./tools.js";

export const MAC_CONNECTOR = "mac";
export const MAC_PLUGIN = "mac";
export const MAC_FIELD = "host";

const STATUS_ANSWER_MS = 30_000;
const CALL_ANSWER_MS = 60_000;

export interface MacRoute {
  readonly db: () => DatabaseSync | null;
  readonly asks: () => DeviceAsks | null;
  readonly local: MacComputer | null;
}

type MacWay =
  | {
      readonly ok: true;
      readonly name: string;
      readonly status: () => Promise<ComputerStatus>;
      readonly grant: () => Promise<ComputerGrant>;
      readonly call: (tool: string, args: unknown, chunk: (data: string) => void) => Promise<ComputerCallResult>;
    }
  | { readonly ok: false; readonly message: string };

export function withMacComputer(inner: McpClient, route: MacRoute): McpClient {
  const callTool = inner.callTool?.bind(inner);
  return {
    async listTools(input) {
      const device = input.session === undefined ? null : deviceOfConnection(route, input.session);
      if (device === null) return inner.listTools(input);
      return { ok: true, tools: macToolList() };
    },
    deferred: (session) => inner.deferred?.(session) ?? false,
    stop: (session) => {
      inner.stop?.(session);
    },
    close: () => inner.close?.() ?? Promise.resolve(),
    async callTool(input): Promise<CallToolOutcome> {
      const device = input.session === undefined ? null : deviceOfConnection(route, input.session);
      if (device === null) {
        if (callTool === undefined) return { ok: false, error: "the MCP client is not available yet", kind: "error" };
        return callTool(input);
      }
      if (macTool(input.name) === undefined) return toolResult(false, "This connection has no tool with that name.");
      const way = macWay(route, device);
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

export async function computerStatusOf(route: MacRoute, device: string): Promise<ComputerStatus & { readonly reason: string | null }> {
  const way = macWay(route, device);
  if (!way.ok) throw new MethodError("unavailable", way.message);
  const status = await way.status();
  return { ...status, reason: status.installed ? statusReason(status) : null };
}

export async function grantComputer(route: MacRoute, device: string): Promise<ComputerGrant> {
  const way = macWay(route, device);
  if (!way.ok) throw new MethodError("unavailable", way.message);
  return way.grant();
}

function toolResult(ok: boolean, text: string): CallToolOutcome {
  return { ok: true, result: { content: [{ type: "text", text }], ...(ok ? {} : { isError: true }) } };
}

function deviceOfConnection(route: MacRoute, session: string): string | null {
  const db = route.db();
  if (db === null) return null;
  const connection = readConnection(db, session);
  if (connection === null || connection.connector !== MAC_CONNECTOR) return null;
  const connector = readConnector(db, MAC_CONNECTOR);
  if (connector === null || connector.plugin !== MAC_PLUGIN) return null;
  const host = connection.settings.find((setting) => setting.field === MAC_FIELD)?.value.trim() ?? "";
  const device = host === "" ? null : (readDevice(db, host) ?? listDevices(db).find((item) => !item.revoked && item.name === host) ?? null);
  return device?.id ?? "";
}

function macWay(route: MacRoute, deviceId: string): MacWay {
  const db = route.db();
  const device = db === null || deviceId === "" ? null : readDevice(db, deviceId);
  if (db === null || device === null || device.revoked) {
    return { ok: false, message: "The Mac for this connection is no longer joined to Classify. Open Classify on that Mac and join it again." };
  }
  if (device.kind === "primary" && readPrimary(db) === device.id) {
    const local = route.local;
    if (local === null) return { ok: false, message: `${device.name}: ${NOT_A_MAC}` };
    return { ok: true, name: device.name, status: () => local.status(), grant: () => local.grant(), call: (tool, args, chunk) => local.call(tool, args, chunk) };
  }
  const asks = route.asks();
  if (device.kind !== "joined" || asks === null) return { ok: false, message: `${device.name}: ${NOT_A_MAC}` };
  if (!asks.online(device.id)) return { ok: false, message: offlineText(device.name) };
  return {
    ok: true,
    name: device.name,
    status: () => asks.ask(device.id, "computer.status", {}, { timeoutMs: STATUS_ANSWER_MS }),
    grant: () => asks.ask(device.id, "computer.grant", {}, { timeoutMs: STATUS_ANSWER_MS }),
    call: (tool, args, chunk) =>
      asks.ask(
        device.id,
        "computer.call",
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
  return `${name} is offline. Open Classify on ${name} or wake it, then try again.`;
}

function failureText(error: unknown, name: string): string {
  if (error instanceof MethodError) {
    if (error.code === "unavailable" && /did not answer in time/.test(error.message)) return `${name} did not answer in time. Try again.`;
    if (error.code === "unavailable" && /^device \S+ /.test(error.message)) return offlineText(name);
    return `${name}: ${error.message}`.slice(0, 2000);
  }
  return `${name} could not run that step.`;
}
