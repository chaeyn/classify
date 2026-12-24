import type { MacBackend } from "./mac-setting.js";

export const CUA_SESSION = "classify";

export type CuaCall = {
  readonly tool: string;
  readonly input: Record<string, unknown>;
};

export type MacPlan =
  | { readonly kind: "refuse"; readonly text: string }
  | { readonly kind: "cua"; readonly call: CuaCall }
  | { readonly kind: "cua-app"; readonly app: string; readonly includeScreenshot: boolean }
  | { readonly kind: "aside"; readonly fields: Record<string, unknown> };

const REF_ACTIONS = new Set([
  "click",
  "type",
  "set-value",
  "select",
  "press",
  "focus",
  "clear",
  "toggle",
  "check",
  "uncheck",
  "expand",
  "collapse",
  "scroll",
  "scroll-to",
  "double-click",
  "right-click",
]);

const BROWSERS = new Set(["aside", "chrome", "safari", "arc", "dia", "firefox"]);

const APP_PATTERN = /^[A-Za-z0-9 ._-]{1,64}$/;
const REF_PATTERN = /^@?[A-Za-z0-9:_-]{1,80}$/;
const KEY_PATTERN = /^[A-Za-z0-9+_-]{1,64}$/;
const NUMBER_PATTERN = /^-?\d{1,5}(\.\d{1,3})?$/;

type Built =
  | { readonly kind: "refuse"; readonly text: string }
  | {
      readonly kind: "ok";
      readonly fields: Record<string, unknown>;
      readonly plan: { readonly kind: "cua"; readonly call: CuaCall } | { readonly kind: "cua-app"; readonly app: string; readonly includeScreenshot: boolean };
    };

type Field = { readonly kind: "none" } | { readonly kind: "bad" } | { readonly kind: "set"; readonly value: string };

export function isBrowserTask(args: Record<string, unknown>): boolean {
  if (typeof args["url"] === "string" && args["url"].trim().length > 0) return true;
  const app = typeof args["app"] === "string" ? args["app"].trim() : "";
  if (app.length === 0) return false;
  const lower = app.toLowerCase();
  return BROWSERS.has(lower) || lower.includes("browser");
}

export function planMacTool(name: string, args: Record<string, unknown>, backend: MacBackend): MacPlan {
  if (name === "shell") return refuse("desktop_shell runs inside the Linux desktop, not on this Mac.");
  if (name === "file_put" || name === "file_get") {
    return refuse("desktop_file_put and desktop_file_get copy files inside the Linux desktop, not on this Mac.");
  }
  const built = build(name, args);
  if (built.kind === "refuse") return built;
  if (backend === "aside") return { kind: "aside", fields: built.fields };
  return built.plan;
}

function build(name: string, args: Record<string, unknown>): Built {
  const url = urlField(args);
  if (url.kind === "bad") return refuse("A browser task needs an http or https url.");
  const app = appField(args);
  if (app.kind === "bad") return refuse("That app name is not allowed.");
  const extra: Record<string, unknown> = {};
  if (app.kind === "set") extra["app"] = app.value;
  if (url.kind === "set") extra["url"] = url.value;
  const built = buildTool(name, args, app);
  if (built.kind === "refuse") return built;
  return { kind: "ok", fields: { ...extra, ...built.fields }, plan: built.plan };
}

function buildTool(name: string, args: Record<string, unknown>, app: Field): Built {
  if (name === "snapshot" || name === "screenshot") return observe(name, app);
  if (name === "act") return act(args);
  if (name === "click") return pointer(args);
  if (name === "drag") return drag(args);
  if (name === "scroll") return scroll(args);
  if (name === "type") return typed(args);
  if (name === "key") return keyed(args);
  return refuse("That desktop tool is not available on this Mac.");
}

function observe(name: string, app: Field): Built {
  const includeScreenshot = name === "screenshot";
  if (app.kind === "set") return ok({}, { kind: "cua-app", app: app.value, includeScreenshot });
  return ok({}, cua("get_desktop_state", { include_screenshot: includeScreenshot }));
}

function act(args: Record<string, unknown>): Built {
  const action = typeof args["action"] === "string" ? args["action"] : "";
  if (!REF_ACTIONS.has(action)) return refuse("That action is not available.");
  if (action === "press") return pressAct(args);
  const token = tokenOf(typeof args["ref"] === "string" ? args["ref"] : "");
  if (token === null) return refuse("act needs a ref.");
  if (action === "type" || action === "set-value" || action === "select") return fillAct(action, token, args);
  if (action === "clear") return ok({ action, ref: token }, cua("set_value", { element_token: token, value: "", delivery_mode: "background" }));
  if (action === "scroll" || action === "scroll-to") {
    return ok({ action, ref: token }, cua("scroll", { element_token: token, direction: "down", amount: 3, delivery_mode: "background" }));
  }
  const tool = action === "double-click" ? "double_click" : action === "right-click" ? "right_click" : "click";
  return ok({ action, ref: token }, cua(tool, { element_token: token, delivery_mode: "background" }));
}

function fillAct(action: string, token: string, args: Record<string, unknown>): Built {
  const text = actionText(args);
  if (text === null) return refuse("That text is too long.");
  if (action === "type") {
    return ok({ action, ref: token, text }, cua("type_text", { element_token: token, text, delivery_mode: "background" }));
  }
  return ok({ action, ref: token, text }, cua("set_value", { element_token: token, value: text, delivery_mode: "background" }));
}

function pressAct(args: Record<string, unknown>): Built {
  const key = keyOf(args, false);
  if (!KEY_PATTERN.test(key)) return refuse("press needs a key.");
  return ok({ action: "press", key }, keyCall(key));
}

function pointer(args: Record<string, unknown>): Built {
  const x = num(args["x"]);
  const y = num(args["y"]);
  if (x === null || y === null) return refuse("click needs x and y.");
  return ok({ x, y }, cua("click", { x, y, target: desktopTarget(), delivery_mode: "foreground" }));
}

function drag(args: Record<string, unknown>): Built {
  const x = num(args["x"]);
  const y = num(args["y"]);
  const x2 = num(args["x2"]);
  const y2 = num(args["y2"]);
  if (x === null || y === null || x2 === null || y2 === null) return refuse("drag needs x, y, x2, and y2.");
  return ok(
    { x, y, x2, y2 },
    cua("drag", { from_x: x, from_y: y, to_x: x2, to_y: y2, target: desktopTarget(), delivery_mode: "foreground" }),
  );
}

function scroll(args: Record<string, unknown>): Built {
  const x = num(args["x"]);
  const y = num(args["y"]);
  const dy = num(args["dy"]);
  if (x === null || y === null || dy === null) return refuse("scroll needs x, y, and dy.");
  const direction = dy < 0 ? "up" : "down";
  return ok({ x, y, dy }, cua("scroll", { x, y, direction, amount: Math.abs(dy), target: desktopTarget(), delivery_mode: "foreground" }));
}

function typed(args: Record<string, unknown>): Built {
  const text = actionText(args);
  if (text === null) return refuse("That text is too long.");
  return ok({ text }, cua("type_text", { text, target: desktopTarget(), delivery_mode: "foreground" }));
}

function keyed(args: Record<string, unknown>): Built {
  const key = keyOf(args, true);
  if (!KEY_PATTERN.test(key)) return refuse("press needs a key.");
  return ok({ key }, keyCall(key));
}

function keyCall(key: string): { readonly kind: "cua"; readonly call: CuaCall } {
  if (key.includes("+")) return cua("hotkey", { keys: key.split("+"), target: desktopTarget(), delivery_mode: "foreground" });
  return cua("press_key", { key, target: desktopTarget(), delivery_mode: "foreground" });
}

function urlField(args: Record<string, unknown>): Field {
  const raw = typeof args["url"] === "string" ? args["url"].trim() : "";
  if (raw.length === 0) return { kind: "none" };
  const url = browserUrl(raw);
  if (url === null) return { kind: "bad" };
  return { kind: "set", value: url };
}

export function browserUrl(raw: string): string | null {
  if (raw.length === 0) return "about:blank";
  if (raw.length > 2000) return null;
  if (raw === "about:blank") return raw;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function appField(args: Record<string, unknown>): Field {
  if (typeof args["app"] !== "string") return { kind: "none" };
  const trimmed = args["app"].trim();
  if (trimmed.length === 0) return { kind: "none" };
  if (!APP_PATTERN.test(trimmed)) return { kind: "bad" };
  return { kind: "set", value: trimmed };
}

function tokenOf(ref: string): string | null {
  if (!REF_PATTERN.test(ref)) return null;
  const token = ref.startsWith("@") ? ref.slice(1) : ref;
  return token.length === 0 ? null : token;
}

function actionText(args: Record<string, unknown>): string | null {
  const text = typeof args["text"] === "string" ? args["text"] : typeof args["value"] === "string" ? args["value"] : "";
  if (text.length > 20_000) return null;
  return text;
}

function keyOf(args: Record<string, unknown>, preferKey: boolean): string {
  const key = typeof args["key"] === "string" ? args["key"] : "";
  const text = typeof args["text"] === "string" ? args["text"] : "";
  const ref = typeof args["ref"] === "string" ? args["ref"] : "";
  if (preferKey && key.length > 0) return key;
  if (text.length > 0) return text;
  if (key.length > 0) return key;
  return ref;
}

function num(value: unknown): number | null {
  const raw = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!NUMBER_PATTERN.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function desktopTarget(): Record<string, unknown> {
  return { kind: "desktop", display_id: "primary" };
}

function cua(tool: string, input: Record<string, unknown>): { readonly kind: "cua"; readonly call: CuaCall } {
  return { kind: "cua", call: { tool, input: { session: CUA_SESSION, ...input } } };
}

function ok(fields: Record<string, unknown>, plan: { readonly kind: "cua"; readonly call: CuaCall } | { readonly kind: "cua-app"; readonly app: string; readonly includeScreenshot: boolean }): Built {
  return { kind: "ok", fields, plan };
}

function refuse(text: string): { readonly kind: "refuse"; readonly text: string } {
  return { kind: "refuse", text };
}
