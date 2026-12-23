import type { ToolEffect } from "@chaeyn/classify-protocol";
import type { McpToolList } from "../connectors/connectors.js";
import { CUA_SESSION } from "../desktop/mac-plan.js";

interface MacTool extends McpToolList {
  readonly effect: ToolEffect;
}

type MacPlan =
  | { readonly kind: "cua"; readonly tool: string; readonly input: Record<string, unknown>; readonly reply: "json" | "tree" | "image" | "done" }
  | { readonly kind: "open"; readonly app: string }
  | { readonly kind: "refuse"; readonly text: string };

const INTEGER = { type: "integer", minimum: 0 } as const;
const PID = { ...INTEGER, description: "The app's pid from mac_list_apps." } as const;
const WINDOW = { ...INTEGER, description: "The window_id from mac_list_windows." } as const;
const ELEMENT_TOKEN = { type: "string", minLength: 1, maxLength: 80, description: "The element_token from the latest mac_get_window_state of this window, such as s000000a1:14." } as const;
const COORD = { type: "number", description: "Screen point, only when the window state has no element for the target." } as const;
const IN_USE_OK = { type: "boolean", description: "True only after the person said you may act while they use this Mac." } as const;
const QUERY = { type: "string", minLength: 1, maxLength: 200, description: "Only rows containing this text, case ignored, with their parents. a|b matches either." } as const;
const MAX_ELEMENTS = { type: "integer", minimum: 1, maximum: 20_000, description: "Most elements to read. Default 250." } as const;
const MAX_DEPTH = { type: "integer", minimum: 1, maximum: 200, description: "Deepest level to read. Default 25." } as const;

function tool(name: string, effect: ToolEffect, description: string, properties: Readonly<Record<string, unknown>>, required: readonly string[] = []): MacTool {
  return {
    name,
    effect,
    title: "",
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}

export const MAC_TOOLS: readonly MacTool[] = [
  tool("mac_list_apps", "read", "List the running apps with their pid. Start here.", {}),
  tool("mac_open_app", "write", "Open an app by its name, such as Classify or Finder, or bring it to the front.", { app: { type: "string", minLength: 1, maxLength: 64 }, in_use_ok: IN_USE_OK }, ["app"]),
  tool("mac_list_windows", "read", "List an app's windows with their window_id.", { pid: PID }, ["pid"]),
  tool(
    "mac_get_window_state",
    "read",
    "Read one window as an accessibility tree. Each element row starts with its element_token in brackets, such as [s000000a1:14], for mac_click and mac_type_text. Read again after every action, because tokens change. Narrow a large window with query, or raise max_elements when the tree is cut.",
    { pid: PID, window_id: WINDOW, query: QUERY, max_elements: MAX_ELEMENTS, max_depth: MAX_DEPTH },
    ["pid", "window_id"],
  ),
  tool("mac_screenshot", "read", "Take a PNG of one window only, never the whole screen.", { pid: PID, window_id: WINDOW }, ["pid", "window_id"]),
  tool(
    "mac_click",
    "write",
    "Click an element of a window by its element_token. Use x and y only when the window state has no element for the target.",
    { pid: PID, window_id: WINDOW, element_token: ELEMENT_TOKEN, x: COORD, y: COORD, in_use_ok: IN_USE_OK },
  ),
  tool(
    "mac_type_text",
    "write",
    "Type text into an element (pid, window_id, and element_token), or into the focused field when no element is given.",
    { text: { type: "string", minLength: 1, maxLength: 20_000 }, pid: PID, window_id: WINDOW, element_token: ELEMENT_TOKEN, in_use_ok: IN_USE_OK },
    ["text"],
  ),
  tool(
    "mac_hotkey",
    "write",
    "Press a key or a combination, such as [\"cmd\", \"s\"], [\"escape\"], or [\"=\"]. Punctuation keys are the character itself or its name, such as equal or comma. Return and Enter can send, so they ask the person first.",
    { keys: { type: "array", items: { type: "string", minLength: 1, maxLength: 20 }, minItems: 1, maxItems: 5 }, in_use_ok: IN_USE_OK },
    ["keys"],
  ),
];

const BY_NAME = new Map(MAC_TOOLS.map((entry) => [entry.name, entry]));

export function macTool(name: string): MacTool | undefined {
  return BY_NAME.get(name);
}

export function macToolList(): McpToolList[] {
  return MAC_TOOLS.map((entry) => ({ name: entry.name, title: entry.title, description: entry.description, inputSchema: entry.inputSchema }));
}

const OUTBOUND = /\b(send|post|pay|delete|publish|buy|purchase)\b/i;
const RETURN_KEYS: ReadonlySet<string> = new Set(["return", "enter"]);

export function macCallEffect(name: string, args: Readonly<Record<string, unknown>>): "send" | null {
  if (name === "mac_type_text") return typeof args["text"] === "string" && OUTBOUND.test(args["text"]) ? "send" : null;
  if (name !== "mac_hotkey") return null;
  const keys = Array.isArray(args["keys"]) ? args["keys"] : [];
  return keys.some((key) => typeof key === "string" && RETURN_KEYS.has(key.toLowerCase())) ? "send" : null;
}

const APP_PATTERN = /^[A-Za-z0-9 ._-]{1,64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9:_-]{1,80}$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;
const PUNCTUATION: ReadonlySet<string> = new Set(["=", "-", ",", ".", "/", ";", "'", "[", "]", "\\", "`"]);
const KEY_NAMES: Readonly<Record<string, string>> = {
  equal: "=",
  equals: "=",
  minus: "-",
  hyphen: "-",
  comma: ",",
  period: ".",
  dot: ".",
  slash: "/",
  semicolon: ";",
  quote: "'",
  apostrophe: "'",
  leftbracket: "[",
  rightbracket: "]",
  backslash: "\\",
  grave: "`",
  backtick: "`",
};
const USE_TOKEN = "Use element_token from mac_get_window_state.";
const DESKTOP = { kind: "desktop", display_id: "primary" } as const;

export function planMacCall(name: string, raw: unknown): MacPlan {
  const args = objectOf(raw) ?? {};
  switch (name) {
    case "mac_list_apps":
      return cua("list_apps", {}, "json");
    case "mac_open_app": {
      const app = typeof args["app"] === "string" ? args["app"].trim() : "";
      return APP_PATTERN.test(app) ? { kind: "open", app } : refuse("Give the app's name, such as Classify or Finder.");
    }
    case "mac_list_windows": {
      const pid = whole(args["pid"]);
      return pid === null ? refuse("mac_list_windows needs a pid from mac_list_apps.") : cua("list_windows", { pid }, "json");
    }
    case "mac_get_window_state": {
      const window = windowOf(args);
      if (window === null) return refuse(`${name} needs a pid and a window_id from mac_list_windows.`);
      const narrow = narrowOf(args);
      if (narrow === null) return refuse("query is 1 to 200 characters, max_elements a whole number from 1 to 20000, and max_depth one from 1 to 200.");
      return cua("get_window_state", { ...window, include_screenshot: false, ...narrow }, "tree");
    }
    case "mac_screenshot": {
      const window = windowOf(args);
      if (window === null) return refuse(`${name} needs a pid and a window_id from mac_list_windows.`);
      return cua("get_window_state", { ...window, include_screenshot: true }, "image");
    }
    case "mac_click":
      return click(args);
    case "mac_type_text":
      return typeText(args);
    case "mac_hotkey":
      return hotkey(args);
    default:
      return refuse("This connection has no tool with that name.");
  }
}

function click(args: Record<string, unknown>): MacPlan {
  if (args["element_index"] !== undefined) return refuse(USE_TOKEN);
  const element = elementOf(args);
  if (element === "bad") return refuse("element_token has characters a token never has.");
  if (element !== null) {
    const window = windowOf(args);
    if (window === null) return refuse("mac_click on an element needs its pid and window_id.");
    return cua("click", { ...window, ...element, delivery_mode: "background" }, "done");
  }
  const x = point(args["x"]);
  const y = point(args["y"]);
  if (x === null || y === null) return refuse("mac_click needs an element_token from mac_get_window_state, or x and y.");
  return cua("click", { x, y, target: DESKTOP, delivery_mode: "foreground" }, "done");
}

function typeText(args: Record<string, unknown>): MacPlan {
  const text = typeof args["text"] === "string" ? args["text"] : "";
  if (text.length === 0 || text.length > 20_000) return refuse("mac_type_text needs text of at most 20,000 characters.");
  if (args["element_index"] !== undefined) return refuse(USE_TOKEN);
  const element = elementOf(args);
  if (element === "bad") return refuse("element_token has characters a token never has.");
  if (element === null) return cua("type_text", { text, target: DESKTOP, delivery_mode: "foreground" }, "done");
  const window = windowOf(args);
  if (window === null) return refuse("mac_type_text into an element needs its pid and window_id.");
  return cua("type_text", { ...window, ...element, text, delivery_mode: "background" }, "done");
}

function hotkey(args: Record<string, unknown>): MacPlan {
  const keys = Array.isArray(args["keys"]) ? args["keys"] : [];
  const names = keys.map(keyName);
  if (names.length === 0 || names.length > 5 || !names.every((name): name is string => name !== null)) {
    return refuse("mac_hotkey needs one to five key names, such as [\"cmd\", \"s\"] or [\"=\"].");
  }
  if (names.length === 1) return cua("press_key", { key: names[0], target: DESKTOP, delivery_mode: "foreground" }, "done");
  return cua("hotkey", { keys: names, target: DESKTOP, delivery_mode: "foreground" }, "done");
}

function keyName(key: unknown): string | null {
  if (typeof key !== "string") return null;
  if (PUNCTUATION.has(key)) return key;
  if (!KEY_PATTERN.test(key)) return null;
  const lower = key.toLowerCase();
  return KEY_NAMES[lower.replace(/[_-]/g, "")] ?? lower;
}

function cua(tool: string, input: Record<string, unknown>, reply: "json" | "tree" | "image" | "done"): MacPlan {
  return { kind: "cua", tool, input: { session: CUA_SESSION, ...input }, reply };
}

function refuse(text: string): MacPlan {
  return { kind: "refuse", text };
}

function windowOf(args: Record<string, unknown>): { pid: number; window_id: number } | null {
  const pid = whole(args["pid"]);
  const windowId = whole(args["window_id"]);
  return pid === null || windowId === null ? null : { pid, window_id: windowId };
}

function narrowOf(args: Record<string, unknown>): Record<string, unknown> | null {
  const narrow: Record<string, unknown> = {};
  const query = args["query"];
  if (query !== undefined) {
    if (typeof query !== "string" || query.length === 0 || query.length > 200) return null;
    narrow["query"] = query;
  }
  for (const [key, most] of [["max_elements", 20_000], ["max_depth", 200]] as const) {
    const value = args[key];
    if (value === undefined) continue;
    const count = whole(value);
    if (count === null || count < 1 || count > most) return null;
    narrow[key] = count;
  }
  return narrow;
}

function elementOf(args: Record<string, unknown>): { element_token: string } | "bad" | null {
  const token = args["element_token"];
  if (typeof token !== "string" || token.length === 0) return null;
  const bare = token.startsWith("@") ? token.slice(1) : token;
  return TOKEN_PATTERN.test(bare) ? { element_token: bare } : "bad";
}

function whole(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function point(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 100_000 ? value : null;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
