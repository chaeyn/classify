import type { ToolEffect } from "@chaeyn/classify-protocol";
import type { McpToolList } from "../connectors/connectors.js";

const SELECTOR_HELP =
  'An element: its exact label ("Settings"), or terms such as label~="contains", role=button, within="<selector>", index=N. An object works too: {label, label_contains, role, within, index}. More than one match is an error that lists the candidates.';
const SELECTOR = { type: ["string", "object"], description: SELECTOR_HELP } as const;
const POINT = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } as const;
const NONE = { type: "object", properties: {}, additionalProperties: false } as const;

interface IphoneTool extends McpToolList {
  readonly iph: string;
  readonly effect: ToolEffect;
  readonly fields: readonly string[];
}

function tool(name: string, effect: ToolEffect, description: string, properties: Readonly<Record<string, unknown>>, required: readonly string[] = []): IphoneTool {
  return {
    name: `iphone_${name}`,
    iph: name,
    effect,
    fields: Object.keys(properties),
    title: "",
    description,
    inputSchema: Object.keys(properties).length === 0 ? NONE : { type: "object", properties, required, additionalProperties: false },
  };
}

export const IPHONE_TOOLS: readonly IphoneTool[] = [
  tool("read", "read", "Read the iPhone's screen as elements (id, role, label, value, frame in points, enabled). Read before acting. Only on-screen elements unless all is true.", {
    app: { type: "boolean", description: "Only the front app's elements." },
    all: { type: "boolean", description: "Include elements outside the screen." },
    full: { type: "boolean", description: "Wait a little longer for accessibility identifiers." },
  }),
  tool("find", "read", "Find elements on the screen that match a selector.", { selector: SELECTOR, all: { type: "boolean" } }, ["selector"]),
  tool("screenshot", "read", "Take a PNG screenshot of the iPhone's screen. Use iphone_read for text; this is for what labels cannot tell.", {}),
  tool("apps", "read", "List the apps installed on the iPhone with their bundle ids.", {}),
  tool("devices", "read", "List the iPhones this computer sees, and whether each is reached by USB or Wi-Fi.", {}),
  tool(
    "tap",
    "write",
    'Tap an element (selector) or a point ("x,y" in points), then return the screen it brings up. Never repeat a tap whose outcome is "unknown": read the screen first.',
    {
      target: { type: ["string", "object"], description: `A selector, or "x,y". ${SELECTOR_HELP}` },
      long_ms: { type: "integer", minimum: 1, maximum: 10_000, description: "Hold this long instead of a short tap." },
      double: { type: "boolean" },
      no_wait: { type: "boolean", description: "Read once right after the tap instead of waiting for the screen to settle." },
    },
    ["target"],
  ),
  tool("swipe", "write", "Swipe up, down, left, or right across the middle of the screen, or from one point to another.", {
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    from: POINT,
    to: POINT,
    duration_ms: { type: "integer", minimum: 1, maximum: 10_000 },
    drag: { type: "boolean", description: "Slow to a stop before lifting instead of flicking." },
  }),
  tool("pinch", "write", "Pinch in or out to zoom, or turn two fingers to rotate, in the middle of the screen or at an element.", {
    direction: { type: "string", enum: ["in", "out"] },
    scale: { type: "number", minimum: 0.25, maximum: 4 },
    rotate: { type: "number", minimum: -180, maximum: 180 },
    at: { type: ["string", "object"], description: `Where the fingers meet: a selector or "x,y". ${SELECTOR_HELP}` },
    duration_ms: { type: "integer", minimum: 100, maximum: 10_000 },
  }),
  tool(
    "scroll",
    "write",
    'Scroll the content. "down" shows what is further down. With until, keep scrolling until that element is on the screen.',
    { direction: { type: "string", enum: ["up", "down"] }, until: SELECTOR, max: { type: "integer", minimum: 1, maximum: 50 } },
    ["direction"],
  ),
  tool(
    "type",
    "write",
    "Type text into the field that has the keyboard (tap the field first). clear replaces what the field holds. submit presses Return afterwards, which can send a message, a form, or an order, so it always asks the user first.",
    { text: { type: "string", maxLength: 10_000 }, clear: { type: "boolean" }, submit: { type: "boolean" } },
    ["text"],
  ),
  tool(
    "key",
    "write",
    "Press a key: return, esc, tab, space, backspace, delete, an arrow, or a combination like cmd+a. Return can send, so it always asks the user first.",
    { key: { type: "string", minLength: 1, maxLength: 40 } },
    ["key"],
  ),
  tool("button", "write", "Press a hardware button.", { button: { type: "string", enum: ["home", "lock", "volume_up", "volume_down"] } }, ["button"]),
  tool(
    "launch",
    "write",
    "Bring an app to the front by bundle id (com.apple.Preferences) or by its name.",
    { app: { type: "string", minLength: 1, maxLength: 200 }, restart: { type: "boolean", description: "Quit the app first so it starts from its first screen." } },
    ["app"],
  ),
];

export const REFUSED_TOOLS: ReadonlySet<string> = new Set(["iphone_script", "iphone_run", "iphone_batch"]);

export const REFUSED_TEXT =
  "Scripts, saved runs, and batches are refused on this connection: each can chain many steps, a submit among them, and each step needs its own approval. Call the tools one at a time.";

const BY_NAME = new Map(IPHONE_TOOLS.map((entry) => [entry.name, entry]));

export function iphoneTool(name: string): IphoneTool | undefined {
  return BY_NAME.get(name);
}

export function iphoneToolList(): McpToolList[] {
  return IPHONE_TOOLS.map((entry) => ({ name: entry.name, title: entry.title, description: entry.description, inputSchema: entry.inputSchema }));
}

const RETURN_KEYS: ReadonlySet<string> = new Set(["return", "enter"]);

export function iphoneCallEffect(name: string, args: Readonly<Record<string, unknown>>): "send" | null {
  if (name === "iphone_type") return args["submit"] === true ? "send" : null;
  if (name !== "iphone_key") return null;
  const key = typeof args["key"] === "string" ? args["key"].toLowerCase().replace(/\s+/g, "") : "";
  return key.split("+").some((part) => RETURN_KEYS.has(part)) ? "send" : null;
}
