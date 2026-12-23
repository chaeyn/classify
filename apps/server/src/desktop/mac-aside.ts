import type { ConnectorTarget } from "@chaeyn/classify-protocol";
import { browserUrl, isBrowserTask } from "./mac-plan.js";
import { mcpImage, mcpText, parseAsideReply, type MacReply } from "./mac-reply.js";

export const ASIDE_TARGET: ConnectorTarget = {
  transport: "stdio",
  command: "aside",
  args: ["mcp"],
  cwd: null,
};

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

const REF_PATTERN = /^@?[A-Za-z0-9:_-]{1,80}$/;
const KEY_PATTERN = /^[A-Za-z0-9+_-]{1,64}$/;
const NUMBER_PATTERN = /^-?\d{1,5}(\.\d{1,3})?$/;
const SCRIPT_FIELDS = ["code", "script", "source", "input"] as const;

export type AsideTool = {
  readonly name: string;
  readonly inputSchema?: unknown;
};

type AsideChoice =
  | { readonly kind: "direct"; readonly name: string; readonly arguments: Record<string, unknown> }
  | { readonly kind: "repl"; readonly field: string; readonly arguments: Record<string, unknown> }
  | { readonly kind: "refuse"; readonly text: string };

export function asideSession(bot: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(bot) ? `mac-aside-${bot}` : "mac-aside";
}

export function chooseAsideTool(name: string, fields: Record<string, unknown>, tools: readonly AsideTool[]): AsideChoice {
  if (typeof fields["url"] === "string" && browserUrl(fields["url"]) === null) {
    return { kind: "refuse", text: "A browser task needs an http or https url." };
  }
  const direct = tools.find((tool) => tool.name === name);
  if (direct !== undefined) {
    if (!allowsIncognito(direct.inputSchema)) return { kind: "refuse", text: "Aside MCP cannot confirm no-history mode." };
    return { kind: "direct", name, arguments: { ...fields, incognito: true } };
  }
  const repl = tools.find((tool) => tool.name === "repl");
  if (repl === undefined || !isBrowserTask(fields)) {
    return { kind: "refuse", text: "Aside MCP has no tool for this desktop action." };
  }
  if (!allowsIncognito(repl.inputSchema)) return { kind: "refuse", text: "Aside MCP cannot confirm no-history mode." };
  const script = asideScript(name, fields);
  if (script === null) return { kind: "refuse", text: "That browser action is not supported." };
  const field = replField(repl.inputSchema);
  return { kind: "repl", field, arguments: { [field]: script, incognito: true } };
}

export function asideResult(name: string, result: unknown): MacReply {
  const row = objectOf(result);
  if (row?.["isError"] === true) return { ok: false, text: "Aside did not confirm an incognito window." };
  const reply = parseAsideReply(mcpText(result));
  if (!reply.ok) return reply;
  const image = reply.imageBase64 ?? mcpImage(result);
  if (image === undefined) return reply;
  return { ...reply, imageBase64: image, text: name === "screenshot" ? "captured" : reply.text };
}

function asideScript(name: string, fields: Record<string, unknown>): string | null {
  const raw = typeof fields["url"] === "string" ? fields["url"] : "";
  const url = browserUrl(raw);
  if (url === null) return null;
  const body = asideBody(name, fields);
  if (body === null) return null;
  return `${openWindow(url)}\n${body}\nawait chrome.tabs.remove(tab.id);`;
}

function asideBody(name: string, fields: Record<string, unknown>): string | null {
  if (name === "snapshot") return snapshotScript();
  if (name === "screenshot") return screenshotScript();
  if (name === "click") return mouseScript(fields);
  if (name === "drag") return dragScript(fields);
  if (name === "scroll") return wheelScript(fields);
  if (name === "type") return typeScript(fields);
  if (name === "key") return keyScript(fields);
  if (name === "act") return actScript(fields);
  return null;
}

function snapshotScript(): string {
  return ["const shot = await snapshot(page, { interactive: true });", 'const tree = shot && typeof shot.tree === "string" ? shot.tree : "";', logFields("tree")].join("\n");
}

function screenshotScript(): string {
  return ['const image = await page.screenshot();', 'const imageBase64 = typeof image === "string" ? image : "";', logFields("imageBase64, scale: 1")].join("\n");
}

function actScript(fields: Record<string, unknown>): string | null {
  const action = typeof fields["action"] === "string" ? fields["action"] : "";
  if (!REF_ACTIONS.has(action)) return null;
  if (action === "press") return keyScript(fields);
  if (action === "type" || action === "set-value" || action === "select") return fillScript(fields, action === "select");
  const ref = typeof fields["ref"] === "string" ? fields["ref"] : "";
  if (!REF_PATTERN.test(ref)) return null;
  if (action === "scroll" || action === "scroll-to") {
    return `await page.locator(${JSON.stringify(ref)}).scrollIntoViewIfNeeded();\n${logFields('tree: "acted"')}`;
  }
  return `${locatorCall(action, ref)}\n${logFields('tree: "acted"')}`;
}

function locatorCall(action: string, ref: string): string {
  const target = `page.locator(${JSON.stringify(ref)})`;
  if (action === "double-click") return `await ${target}.dblclick();`;
  if (action === "right-click") return `await ${target}.click({ button: "right" });`;
  return `await ${target}.click();`;
}

function fillScript(fields: Record<string, unknown>, select: boolean): string | null {
  const ref = typeof fields["ref"] === "string" ? fields["ref"] : "";
  if (!REF_PATTERN.test(ref)) return null;
  const text = actionText(fields);
  if (text === null) return null;
  const method = select ? "selectOption" : "fill";
  return `await page.locator(${JSON.stringify(ref)}).${method}(${JSON.stringify(text)});\n${logFields('tree: "acted"')}`;
}

function typeScript(fields: Record<string, unknown>): string | null {
  const text = actionText(fields);
  if (text === null) return null;
  return `await page.keyboard.type(${JSON.stringify(text)});\n${logFields('tree: "typed"')}`;
}

function keyScript(fields: Record<string, unknown>): string | null {
  const key = keyOf(fields);
  if (!KEY_PATTERN.test(key)) return null;
  return `await page.keyboard.press(${JSON.stringify(key)});\n${logFields('tree: "pressed"')}`;
}

function mouseScript(fields: Record<string, unknown>): string | null {
  const x = num(fields["x"]);
  const y = num(fields["y"]);
  if (x === null || y === null) return null;
  return `await page.mouse.click(${String(x)}, ${String(y)});\n${logFields('tree: "clicked"')}`;
}

function dragScript(fields: Record<string, unknown>): string | null {
  const x = num(fields["x"]);
  const y = num(fields["y"]);
  const x2 = num(fields["x2"]);
  const y2 = num(fields["y2"]);
  if (x === null || y === null || x2 === null || y2 === null) return null;
  return [`await page.mouse.move(${String(x)}, ${String(y)});`, "await page.mouse.down();", `await page.mouse.move(${String(x2)}, ${String(y2)});`, "await page.mouse.up();", logFields('tree: "dragged"')].join("\n");
}

function wheelScript(fields: Record<string, unknown>): string | null {
  const x = num(fields["x"]);
  const y = num(fields["y"]);
  const dy = num(fields["dy"]);
  if (x === null || y === null || dy === null) return null;
  return `await page.mouse.move(${String(x)}, ${String(y)});\nawait page.mouse.wheel(0, ${String(dy)});\n${logFields('tree: "scrolled"')}`;
}

function openWindow(url: string): string {
  return [
    `const created = await chrome.windows.create({ incognito: true, url: ${JSON.stringify(url)} });`,
    "const tab = created && created.tabs && created.tabs[0];",
    'if (!tab || typeof tab.id !== "number") throw new Error("incognito tab was not created");',
    "const page = await attachBrowserTab(tab.id);",
  ].join("\n");
}

function logFields(fields: string): string {
  return `console.log(JSON.stringify({ history: "incognito", ok: true, ${fields} }));`;
}

function allowsIncognito(schema: unknown): boolean {
  const row = objectOf(schema);
  if (row === null) return true;
  const properties = objectOf(row["properties"]);
  if (properties === null) return true;
  if (Object.hasOwn(properties, "incognito")) return true;
  return row["additionalProperties"] !== false;
}

function replField(schema: unknown): string {
  const properties = objectOf(objectOf(schema)?.["properties"]);
  if (properties === null) return "code";
  for (const name of SCRIPT_FIELDS) {
    if (isStringSchema(properties[name])) return name;
  }
  const required = objectOf(schema)?.["required"];
  if (Array.isArray(required)) {
    for (const name of required) {
      if (typeof name === "string" && isStringSchema(properties[name])) return name;
    }
  }
  const names = Object.keys(properties).filter((name) => isStringSchema(properties[name]));
  const only = names.length === 1 ? names[0] : undefined;
  return only ?? "code";
}

function isStringSchema(value: unknown): boolean {
  const row = objectOf(value);
  return row !== null && row["type"] === "string";
}

function actionText(fields: Record<string, unknown>): string | null {
  const text = typeof fields["text"] === "string" ? fields["text"] : typeof fields["value"] === "string" ? fields["value"] : "";
  if (text.length > 20_000) return null;
  return text;
}

function keyOf(fields: Record<string, unknown>): string {
  const key = typeof fields["key"] === "string" ? fields["key"] : "";
  const text = typeof fields["text"] === "string" ? fields["text"] : "";
  const ref = typeof fields["ref"] === "string" ? fields["ref"] : "";
  if (key.length > 0) return key;
  if (text.length > 0) return text;
  return ref;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const raw = typeof value === "string" ? value.trim() : "";
  if (!NUMBER_PATTERN.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
