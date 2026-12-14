#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SOURCE = "apps/desktop/src/renderer/assistant/tokens.css";

const SHARED = [
  "font-sans",
  "font-mono",
  ...["xxs", "xs", "sm", "md", "lg", "xl", "2xl", "3xl", "xxxl"].flatMap((step) => [`font-size-${step}`, `font-leading-${step}`]),
  "weight-regular",
  "weight-medium",
  "weight-semibold",
  "tracking-hangul-extra",
  ...["quarter", "0", "0-75", "1", "1-5", "2", "3", "4", "5", "6", "8"].map((step) => `space-${step}`),
  ...["xs", "sm", "base", "md", "lg", "xl", "2xl", "3xl", "4xl", "full", "card"].map((step) => `radius-${step}`),
  "hairline",
  "size-button",
  "button-pad-y",
  "button-pad-x",
  "focus-ring-width",
  "focus-ring-offset",
  "dialog-width",
  "column-width",
  "duration",
  "easing",
  "ink-light",
];

const THEMED = [
  "bg-pane",
  "bg-chrome",
  "bg-sidebar",
  "bg-elevated",
  "bg-elevated-hover",
  "bg-hover",
  "bg-active",
  "bg-primary",
  "bg-primary-hover",
  "bg-secondary",
  "bg-secondary-hover",
  "bg-secondary-active",
  "bg-accent-secondary",
  "bg-success-primary",
  "bg-success-secondary",
  "bg-danger-primary",
  "text-primary",
  "text-secondary",
  "text-tertiary",
  "text-inverted",
  "text-accent-primary",
  "text-success-primary",
  "text-danger-primary",
  "border-primary-translucent",
  "border-secondary-translucent",
  "border-tertiary-translucent",
  "border-focus-primary",
];

const BLOCKS = {
  shared: ":root",
  dark: ":root,\n:root[data-theme='dark']",
  light: ":root[data-theme='light']",
};

function block(source, selector) {
  const start = source.indexOf(`\n${selector} {`);
  const from = start === -1 && source.startsWith(`${selector} {`) ? 0 : start;
  if (from === -1) throw new Error(`${SOURCE} has no ${selector} block`);
  const open = source.indexOf("{", from);
  const body = source.slice(open + 1, source.indexOf("\n}", open));
  const declarations = new Map();
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    declarations.set(match[1], match[2].replace(/\s+/g, " ").trim());
  }
  return declarations;
}

function resolver(source) {
  const shared = block(source, BLOCKS.shared);
  const themes = { dark: block(source, BLOCKS.dark), light: block(source, BLOCKS.light) };
  return (name, theme) => {
    const resolve = (token, seen) => {
      if (seen.includes(token)) throw new Error(`${token} refers to itself`);
      const value = (theme === undefined ? undefined : themes[theme].get(token)) ?? shared.get(token);
      if (value === undefined) throw new Error(`${SOURCE} does not define ${token}`);
      return value.replace(/var\((--[\w-]+)\)/g, (_, inner) => resolve(inner, [...seen, token]));
    };
    return resolve(`--${name}`, []);
  };
}

export function webTokenSheet(source) {
  const resolve = resolver(source);
  const lines = (names, theme, indent) => names.map((name) => `${indent}--${name}: ${resolve(name, theme)};`);
  return [
    ":root {",
    "  color-scheme: light dark;",
    ...lines(SHARED, undefined, "  "),
    ...lines(THEMED, "light", "  "),
    "}",
    "",
    "@media (prefers-color-scheme: dark) {",
    "  :root {",
    ...lines(THEMED, "dark", "    "),
    "  }",
    "}",
    "",
  ].join("\n");
}

export function webTokenFiles(source) {
  const sheet = webTokenSheet(source);
  return [
    { path: "apps/web/tokens.css", text: sheet },
    { path: "packages/sign-in/src/web-tokens.ts", text: `export const WEB_TOKENS = ${JSON.stringify(sheet)};\n` },
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const file of webTokenFiles(readFileSync(path.join(root, SOURCE), "utf8"))) {
    writeFileSync(path.join(root, file.path), file.text);
    console.log(`wrote ${file.path}`);
  }
}
