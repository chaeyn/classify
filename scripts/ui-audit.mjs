#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, pageReady } from "./bench-desktop.mjs";
import { googleMcpEnabled } from "../packages/protocol/src/google-mcp.ts";

const GOOGLE_MCP_ENABLED = googleMcpEnabled();

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      !context.parentURL ||
      !specifier.startsWith(".") ||
      !specifier.endsWith(".js")
    ) {
      return nextResolve(specifier, context);
    }
    const candidate = path.resolve(
      path.dirname(fileURLToPath(context.parentURL)),
      `${specifier.slice(0, -3)}.ts`,
    );
    if (!existsSync(candidate)) return nextResolve(specifier, context);
    return nextResolve(pathToFileURL(candidate).href, context);
  },
});

const { callbackPage } =
  await import("../packages/sign-in/src/callback-page.ts");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SIZES = [
  { id: "min", width: 640, height: 400 },
  { id: "laptop", width: 1280, height: 800 },
  { id: "wide", width: 1920, height: 1080 },
];

export const DESKTOP_SIZES = [
  { id: "desktop1512", width: 1512, height: 982 },
  { id: "desktop1800", width: 1800, height: 1169 },
  { id: "uhd", width: 3840, height: 2160 },
];

export const THEMES = ["light", "dark"];

export const SHOT_SIZE = { id: "shot", width: 1440, height: 900, scale: 2 };

export const SHOTS = {
  "demo-workers": { name: "workers", themes: ["dark", "light"] },
  "demo-approval": { name: "approval", themes: ["dark"] },
  "demo-models": { name: "models", themes: ["dark", "light"] },
  "demo-connect-apps": { name: "connect-apps", themes: ["dark"] },
  "demo-connect-accounts": { name: "connect-accounts", themes: ["dark"] },
  "demo-notes": { name: "notes", themes: ["dark", "light"] },
  "demo-team": { name: "team", themes: ["dark"] },
};

export const LANGS = ["en", "ko"];

const SETTINGS_TABS = [
  "General",
  "Notifications",
  "Updates",
  "Models",
  "Usage",
  "Memory",
  "Keys",
  "Connection",
  "Workspaces",
  "Cleanup",
];

const PLAN_TEXT = {
  en: "Your ChatGPT plan can't be shared with other apps. Sign in with a Plus or Pro plan, or add an OpenAI API key.",
  ko: "ChatGPT 요금제를 다른 앱과 공유할 수 없어요. Plus 또는 Pro 요금제로 로그인하거나 OpenAI API 키를 추가하세요.",
};

const SIGNED_IN_TEXT = {
  en: "Signed in. Your plan is shared with Classify Server.",
  ko: "로그인했어요. 요금제를 Classify Server와 공유해요.",
};

function callbackPages(build) {
  return { en: callbackPage(build("en")), ko: callbackPage(build("ko")) };
}

export const CALLBACK_PAGES = {
  ok: callbackPages((language) => ({
    state: "ok",
    language,
    message: SIGNED_IN_TEXT[language],
    returnUrl: "maru://sign-in?to=models",
  })),
  failed: callbackPages((language) => ({
    state: "failed",
    language,
    title: language === "ko" ? "ChatGPT 로그인 실패" : "ChatGPT sign-in failed",
    message: PLAN_TEXT[language],
    detail: "HTTP 400 · invalid_grant",
    returnUrl: "maru://sign-in?to=models",
  })),
  received: callbackPages((language) => ({ state: "received", language })),
};

export const STATES = [
  { id: "chat", scenario: "default", enter: null },
  { id: "chat-find", scenario: "long", enter: ["chat-find"] },
  {
    id: "chat-find-no-match",
    scenario: "long",
    enter: ["chat-find-no-match"],
  },
  {
    id: "chat-find-older",
    scenario: "older",
    enter: ["chat-find-older"],
  },
  {
    id: "chat-failed-send",
    scenario: "failed-send",
    enter: ["failed-send"],
    reveal: ".message[data-delivery='failed']",
  },
  {
    id: "chat-failed-send-delete-only",
    scenario: "failed-send-delete-only",
    enter: ["failed-send"],
    reveal: ".message[data-delivery='failed']",
  },
  { id: "launch-saved-tabs", scenario: "saved-tabs", enter: null },
  {
    id: "launch-saved-tabs-open",
    scenario: "saved-tabs",
    enter: ["saved-tabs-open"],
  },
  {
    id: "chat-wide-reply",
    scenario: "wide",
    enter: null,
    reveal: ".markdown pre",
  },
  {
    id: "chat-visualize",
    scenario: "visualize",
    enter: null,
    reveal: ".md-visualize iframe",
  },
  {
    id: "chat-line-breaks",
    scenario: "line-breaks",
    enter: null,
    reveal: ".markdown br",
  },
  {
    id: "chat-code-blocks",
    scenario: "code-blocks",
    enter: null,
    reveal: ".md-code-block",
  },
  {
    id: "chat-newer-kind",
    scenario: "newer-kind",
    enter: null,
    reveal: ".system-line",
  },
  {
    id: "chat-file-posts",
    scenario: "file-posts",
    enter: null,
    reveal: ".message[data-file-only]",
  },
  {
    id: "chat-quiet-turns",
    scenario: "quiet-turns",
    enter: null,
    reveal: ".work",
  },
  {
    id: "chat-worker-quiet",
    scenario: "worker-quiet",
    enter: null,
    reveal: '.message[data-role="assistant"]',
  },
  {
    id: "chat-file-reply",
    scenario: "file-reply",
    enter: null,
    reveal: ".work",
  },
  { id: "title-pill", scenario: "default", enter: null },
  {
    id: "home",
    scenario: "home",
    enter: ["home"],
    localizedEntry: true,
    reveal: ".home-view",
  },
  {
    id: "home-approvals-sheet",
    scenario: "home",
    enter: ["home", "sheet"],
    localizedEntry: true,
    reveal: ".home-sheet",
  },
  {
    id: "home-todos-expanded",
    scenario: "home",
    enter: ["home", "todos"],
    localizedEntry: true,
    reveal: ".home-card-todos",
  },
  {
    id: "sidebar-collapsed",
    scenario: "default",
    enter: ["collapse-sidebar"],
  },
  { id: "roster-cached", scenario: "roster-cached", enter: null },
  {
    id: "roster-cached-collapsed",
    scenario: "roster-cached",
    enter: ["collapse-sidebar"],
  },
  {
    id: "title-pill-hover",
    scenario: "default",
    enter: null,
    hover: ".titlebar button.context-chip",
  },
  { id: "bot-info", scenario: "server", enter: ["bot-info"] },
  {
    id: "routine-delete-confirm",
    scenario: "server",
    enter: ["routine-delete-confirm"],
  },
  { id: "bot-info-rail", scenario: "default", enter: ["bot-info-rail"] },
  {
    id: "title-chip-info-closed",
    scenario: "default",
    enter: ["bot-info-rail", "closed"],
  },
  {
    id: "bot-info-rail-model",
    scenario: "server-usage",
    enter: ["bot-info-rail", "model"],
  },
  {
    id: "bot-info-rail-model-tier",
    scenario: "bot-model-tier",
    enter: ["bot-info-rail", "model"],
  },
  {
    id: "bot-info-rail-model-overrides",
    scenario: "bot-model-overrides",
    enter: ["bot-info-rail", "model"],
  },
  {
    id: "bot-info-rail-model-all-bots",
    scenario: "server-usage",
    enter: ["bot-info-rail", "model-all-bots"],
  },
  { id: "bot-menu", scenario: "default", enter: ["bot-menu", "Study"] },
  {
    id: "team-menu",
    scenario: "team",
    enter: ["team-menu", "Design review"],
  },
  {
    id: "team-rename",
    scenario: "team",
    enter: ["team-rename", "Design review"],
  },
  { id: "team-info-rail", scenario: "team", enter: ["team-info-rail"] },
  {
    id: "team-info-rail-memory",
    scenario: "memory-team-eight",
    enter: ["team-info-rail", "memory"],
  },
  {
    id: "team-info-rail-memory-empty",
    scenario: "memory-team-empty",
    enter: ["team-info-rail", "memory"],
  },
  {
    id: "team-info-rail-memory-full",
    scenario: "memory-team-full",
    enter: ["team-info-rail", "memory"],
  },
  {
    id: "team-info-rail-edit",
    scenario: "team",
    enter: ["team-info-rail", "edit"],
  },
  {
    id: "team-info-rail-models",
    scenario: "team-models-mixed",
    enter: ["team-info-rail", "models"],
  },
  {
    id: "team-info-rail-models-picker",
    scenario: "team-models-mixed",
    enter: ["team-info-rail", "models-picker"],
  },
  {
    id: "team-info-rail-models-apply-confirm",
    scenario: "team-models-mixed",
    enter: ["team-info-rail", "models-apply-confirm"],
  },
  {
    id: "team-info-rail-models-no-seats",
    scenario: "team-models-no-seats",
    enter: ["team-info-rail", "models"],
  },
  {
    id: "bot-info-rail-library",
    scenario: "default",
    enter: ["bot-info-rail", "library"],
  },
  {
    id: "bot-info-rail-soul",
    scenario: "default",
    enter: ["bot-info-rail", "soul"],
    reveal: ".bot-info-soul-history",
  },
  {
    id: "chat-soul-change",
    scenario: "soul",
    enter: null,
    reveal: ".system-line-soul",
  },
  {
    id: "chat-catch-up",
    scenario: "catch-up",
    enter: null,
    reveal: ".catch-up",
  },
  {
    id: "chat-catch-up-structure",
    scenario: "catch-up-structure",
    enter: null,
    reveal: ".catch-up",
  },
  {
    id: "chat-soul-diff",
    scenario: "soul",
    enter: ["soul-view"],
    reveal: ".soul-diff-body",
  },
  {
    id: "bot-info-rail-handoff",
    scenario: "default",
    enter: ["bot-info-rail", "soul"],
  },
  {
    id: "chat-handoff-one",
    scenario: "handoff-one",
    enter: null,
    reveal: ".handoff-route",
  },
  {
    id: "chat-handoff-two",
    scenario: "handoff-two",
    enter: null,
    reveal: ".handoff-route",
  },
  {
    id: "chat-handoff-auto",
    scenario: "handoff-auto",
    enter: null,
    reveal: ".system-line-handoff",
  },
  {
    id: "chat-handoff-counting",
    scenario: "handoff-counting",
    enter: null,
    reveal: ".handoff-route",
  },
  {
    id: "chat-handoff-keep",
    scenario: "handoff-keep",
    enter: null,
    reveal: ".handoff-route",
  },
  { id: "quick-chat-empty", scenario: "quick-empty", enter: ["quick-chat"] },
  {
    id: "quick-chat-exchange",
    scenario: "quick-exchange",
    enter: ["quick-chat"],
  },
  {
    id: "quick-chat-refused",
    scenario: "quick-refused",
    enter: ["quick-chat"],
  },
  {
    id: "quick-chat-outdated",
    scenario: "quick-outdated",
    enter: ["quick-chat"],
  },
  { id: "quick-chat-korean", scenario: "quick-korean", enter: ["quick-chat"] },
  {
    id: "quick-chat-stop-tooltip",
    scenario: "quick-running",
    enter: ["quick-chat"],
    hover: "#quick-chat-pane .quick-chat-send[data-stop='true']",
    tooltip: true,
  },
  {
    id: "bot-info-rail-long-routines",
    scenario: "long-routines",
    enter: ["bot-info-rail"],
    reveal: ".routine-row",
  },
  {
    id: "reply-reference",
    scenario: "default",
    enter: null,
    reveal: ".reply-quote",
  },
  { id: "reply-strip", scenario: "default", enter: ["reply-strip"] },
  { id: "comment-sent", scenario: "comments", enter: null },
  {
    id: "comment-trigger",
    scenario: "comments",
    enter: ["comment-trigger"],
    localizedEntry: true,
    enterEachSize: true,
  },
  {
    id: "comment-popover",
    scenario: "comments",
    enter: ["comment-popover"],
    localizedEntry: true,
    enterEachSize: true,
  },
  { id: "comment-composer", scenario: "comments", enter: ["comment-composer"] },
  { id: "chat-bot2", scenario: "default", enter: ["bot", 2] },
  { id: "chat-server-refused", scenario: "refused", enter: null },
  {
    id: "design-card",
    scenario: "design",
    enter: null,
    reveal: ".design-card",
  },
  {
    id: "design-edit",
    scenario: "design",
    enter: ["click", ".design-proposal-actions button:nth-child(2)"],
  },
  {
    id: "import-design",
    scenario: "import-design",
    enter: ["import-design"],
    reveal: ".import-design-packs",
  },
  { id: "chat-bot3", scenario: "default", enter: ["bot", 3] },
  { id: "palette", scenario: "default", enter: ["palette"] },
  {
    id: "palette-artifacts",
    scenario: "default",
    enter: ["palette-artifacts"],
  },
  { id: "palette-messages", scenario: "default", enter: ["palette-messages"] },
  { id: "chat-artifacts", scenario: "default", enter: ["chat-artifacts"] },
  {
    id: "palette-artifacts-mixed",
    scenario: "default",
    enter: ["palette-artifacts-mixed"],
  },
  { id: "feedback", scenario: "default", enter: ["feedback"] },
  {
    id: "feedback-preview",
    scenario: "default",
    enter: ["feedback", "preview"],
    reveal: ".feedback-preview-body",
  },
  { id: "help-shortcuts", scenario: "default", enter: ["help", "shortcuts"] },
  { id: "help-whats-new", scenario: "default", enter: ["help", "whats-new"] },
  {
    id: "chat-artifacts-mixed",
    scenario: "default",
    enter: ["chat-artifacts-mixed"],
  },
  {
    id: "artifacts-files",
    scenario: "default",
    enter: ["artifacts", "list"],
    reveal: ".documents-files",
  },
  { id: "artifact-utf8", scenario: "default", enter: ["artifact-utf8"] },
  {
    id: "workspace-tabs",
    scenario: "default",
    enter: ["tabs"],
    hover: ".workspace-tab:not([data-active])",
  },
  {
    id: "workspace-long-tab",
    scenario: "default",
    enter: ["long-tab"],
  },
  {
    id: "workspace-terminal-tab",
    scenario: "default",
    enter: ["terminal-tab"],
  },
  {
    id: "chat-side-pane",
    scenario: "default",
    enter: ["terminal-tab"],
  },
  {
    id: "workspace-terminal-maximized",
    scenario: "default",
    enter: ["terminal-maximized"],
  },
  {
    id: "terminal-ended",
    scenario: "default",
    enter: ["terminal-ended"],
  },
  {
    id: "terminal-ended-maximized",
    scenario: "default",
    enter: ["terminal-ended-maximized"],
  },
  {
    id: "workspace-pane-zoomed",
    scenario: "default",
    enter: ["pane-zoomed"],
  },
  { id: "artifacts-list", scenario: "default", enter: ["artifacts", "list"] },
  {
    id: "artifacts-document",
    scenario: "default",
    enter: ["artifacts", "document"],
  },
  { id: "artifacts-empty", scenario: "default", enter: ["artifacts", "empty"] },
  {
    id: "artifacts-math",
    scenario: "default",
    enter: ["artifacts", "math"],
    reveal: ".cm-md-diagram",
  },
  { id: "artifacts-file", scenario: "default", enter: ["artifacts", "file"] },
  { id: "file-pane-pdf", scenario: "default", enter: ["file-pane", "pdf"] },
  {
    id: "file-pane-pdf-find",
    scenario: "default",
    enter: ["file-pane", "pdf-find"],
  },
  {
    id: "file-pane-pdf-wide",
    scenario: "default",
    enter: ["file-pane", "pdf-wide"],
  },
  { id: "file-pane-text", scenario: "default", enter: ["file-pane", "text"] },
  { id: "selection-chat", scenario: "wide", enter: ["selection", "chat"] },
  {
    id: "selection-file-pdf",
    scenario: "default",
    enter: ["selection", "pdf"],
  },
  {
    id: "selection-file-text",
    scenario: "default",
    enter: ["selection", "text"],
  },
  { id: "file-pane-csv", scenario: "default", enter: ["file-pane", "csv"] },
  { id: "file-pane-json", scenario: "default", enter: ["file-pane", "json"] },
  {
    id: "file-pane-unknown",
    scenario: "default",
    enter: ["file-pane", "unknown"],
  },
  {
    id: "file-pane-office",
    scenario: "default",
    enter: ["file-pane", "office"],
  },
  { id: "file-pane-image", scenario: "default", enter: ["file-pane", "image"] },
  { id: "file-pane-audio", scenario: "default", enter: ["file-pane", "audio"] },
  { id: "file-pane-video", scenario: "default", enter: ["file-pane", "video"] },
  {
    id: "file-pane-from-library",
    scenario: "default",
    enter: ["file-pane-library"],
  },
  {
    id: "collection-table",
    scenario: "default",
    enter: ["artifacts", "collection-table"],
  },
  {
    id: "collection-board",
    scenario: "default",
    enter: ["artifacts", "collection-board"],
  },
  {
    id: "collection-list",
    scenario: "default",
    enter: ["artifacts", "collection-list"],
  },
  {
    id: "collection-filter",
    scenario: "default",
    enter: ["artifacts", "collection-filter"],
  },
  {
    id: "collection-empty",
    scenario: "default",
    enter: ["artifacts", "collection-empty"],
  },
  {
    id: "artifacts-saved-device",
    scenario: "default",
    enter: ["artifacts", "saved-device"],
  },
  {
    id: "artifacts-saved-server",
    scenario: "default",
    enter: ["artifacts", "saved-server"],
  },
  {
    id: "artifacts-backed-up",
    scenario: "default",
    enter: ["artifacts", "backed-up"],
  },
  {
    id: "artifacts-offline",
    scenario: "default",
    enter: ["artifacts", "offline"],
  },
  {
    id: "artifacts-backup-stale",
    scenario: "default",
    enter: ["artifacts", "backup-stale"],
  },
  {
    id: "artifacts-same-disk",
    scenario: "default",
    enter: ["artifacts", "same-disk"],
  },
  {
    id: "artifacts-revision",
    scenario: "default",
    enter: ["artifacts", "revision"],
  },
  {
    id: "artifacts-trashed-remote",
    scenario: "default",
    enter: ["artifacts", "trashed-remote"],
  },
  {
    id: "artifacts-not-saved",
    scenario: "default",
    enter: ["artifacts", "not-saved"],
  },
  {
    id: "artifacts-move-refused",
    scenario: "default",
    enter: ["artifacts", "move-refused"],
  },
  {
    id: "artifacts-pending",
    scenario: "default",
    enter: ["artifacts", "pending"],
  },
  {
    id: "artifacts-preview",
    scenario: "default",
    enter: ["artifacts", "preview"],
  },
  {
    id: "artifacts-preview-callout",
    scenario: "default",
    enter: ["artifacts", "preview"],
    reveal: ".cm-md-callout",
  },
  {
    id: "artifacts-preview-details",
    scenario: "default",
    enter: ["artifacts", "preview"],
    reveal: ".cm-md-details",
  },
  {
    id: "artifacts-preview-table",
    scenario: "default",
    enter: ["artifacts", "preview"],
    reveal: ".cm-md-table",
  },
  {
    id: "artifacts-link-completion",
    scenario: "default",
    enter: ["artifacts", "link-completion"],
  },
  {
    id: "artifacts-backlinks",
    scenario: "default",
    enter: ["artifacts", "backlinks"],
  },
  {
    id: "artifacts-search-results",
    scenario: "default",
    enter: ["artifacts", "search-results"],
  },
  {
    id: "artifacts-search-offline",
    scenario: "default",
    enter: ["artifacts", "search-offline"],
  },
  { id: "notes-note", scenario: "default", enter: ["notes", "note"] },
  { id: "notes-edit", scenario: "default", enter: ["notes", "edit"] },
  { id: "notes-stale", scenario: "default", enter: ["notes", "stale"] },
  {
    id: "notes-outdated-server",
    scenario: "default",
    enter: ["notes", "outdated"],
  },
  {
    id: "settings-web-search-empty",
    scenario: "web-search-empty",
    enter: ["settings", "Keys"],
  },
  {
    id: "settings-web-search-outdated",
    scenario: "web-search-outdated",
    enter: ["settings", "Keys"],
  },
  {
    id: "settings-team-routing-set",
    scenario: "typesafe-set",
    enter: ["settings", "Keys"],
  },
  {
    id: "settings-team-routing-invalid",
    scenario: "typesafe-invalid",
    enter: ["settings", "Keys"],
  },
  {
    id: "settings-team-routing-outdated",
    scenario: "typesafe-outdated",
    enter: ["settings", "Keys"],
  },
  {
    id: "settings-web-search-refused",
    scenario: "default",
    enter: ["web-search", "refused"],
    reveal: ".websearch-field-error",
  },
  {
    id: "usage-web-search",
    scenario: "default",
    enter: ["usage", "detailed"],
    reveal: ".usage-websearch",
  },
  {
    id: "usage-tokens",
    scenario: "default",
    enter: ["usage", "detailed"],
    reveal: ".usage-tokens",
  },
  {
    id: "usage-tokens-empty",
    scenario: "usage-tokens-empty",
    enter: ["usage", "detailed"],
    reveal: ".usage-tokens",
  },
  {
    id: "usage-tokens-error",
    scenario: "usage-tokens-error",
    enter: ["usage", "detailed"],
    reveal: ".usage-tokens",
  },
  {
    id: "usage-tokens-outdated",
    scenario: "usage-tokens-outdated",
    enter: ["usage", "detailed"],
    reveal: ".usage-tokens",
  },
  {
    id: "chat-search-suggestions",
    scenario: "search-suggestions",
    enter: null,
    reveal: ".search-suggestions",
  },
  {
    id: "new-bot",
    scenario: "default",
    enter: ["click", ".titlebar-new-bot"],
    reveal: ".new-bot-model",
  },
  { id: "edit-bot", scenario: "default", enter: ["edit-bot", "Chief"] },
  {
    id: "edit-bot-server",
    scenario: "server",
    enter: ["edit-bot", "Operations"],
  },
  {
    id: "new-team",
    scenario: "default",
    enter: ["click", "button[aria-label='New team']"],
  },
  ...SETTINGS_TABS.map((tab) => ({
    id: `settings-${tab.toLowerCase().replace(/\s+/g, "-")}`,
    scenario: "default",
    enter: ["settings", tab],
  })),
  {
    id: "settings-search",
    scenario: "default",
    localizedEntry: true,
    enter: ["settings-search"],
  },
  {
    id: "settings-advanced-collapsed",
    scenario: "default",
    localizedEntry: true,
    enter: ["settings-advanced-collapsed"],
  },
  {
    id: "settings-general-server",
    scenario: "server-settings",
    enter: ["settings", "General"],
    reveal: ".settings-group:has(.switch)",
  },
  {
    id: "get-started-offers",
    scenario: "get-started-offers",
    enter: null,
    reveal: ".get-started-offers",
  },
  {
    id: "sidebar-account-chip",
    scenario: "server-settings",
    enter: null,
    reveal: ".user-chip-row",
  },
  {
    id: "sidebar-account-menu",
    scenario: "server-settings",
    enter: ["account-menu"],
  },
  { id: "memory-empty", scenario: "memory-empty", enter: ["memory"] },
  {
    id: "memory-few",
    scenario: "default",
    enter: ["memory"],
    reveal: ".memory-facts-group",
  },
  {
    id: "memory-files",
    scenario: "default",
    enter: ["memory", "files"],
    reveal: ".memory-files-group",
  },
  {
    id: "memory-delete-fact",
    scenario: "default",
    enter: ["memory", "fact-delete"],
  },
  {
    id: "memory-delete-all-facts",
    scenario: "default",
    enter: ["memory", "all-facts"],
  },
  {
    id: "memory-delete-all-files",
    scenario: "default",
    enter: ["memory", "all-files"],
  },
  {
    id: "memory-many",
    scenario: "memory-many",
    enter: ["memory", "files"],
    reveal: ".memory-files-group",
  },
  { id: "memory-korean", scenario: "memory-korean", enter: ["memory"] },
  {
    id: "memory-records-active",
    scenario: "memory-records",
    enter: ["memory-records", "active"],
    reveal: ".memory-records-card",
  },
  {
    id: "memory-records-pending",
    scenario: "memory-records",
    enter: ["memory-records", "pending"],
    reveal: ".memory-records-card",
  },
  {
    id: "memory-records-empty",
    scenario: "memory-records-empty",
    enter: ["memory-records", "active"],
    reveal: ".memory-records-card",
  },
  {
    id: "memory-records-detail",
    scenario: "memory-records",
    enter: ["memory-records", "detail"],
    reveal: ".memory-record-detail",
  },
  {
    id: "memory-records-edit",
    scenario: "memory-records",
    enter: ["memory-records", "edit"],
    reveal: ".memory-record-edit",
  },
  {
    id: "memory-records-retire",
    scenario: "memory-records",
    enter: ["memory-records", "retire"],
    reveal: ".memory-record-retire",
  },
  {
    id: "memory-records-new",
    scenario: "memory-records",
    enter: ["memory-records", "new"],
    reveal: ".memory-record-form",
  },
  {
    id: "memory-records-many",
    scenario: "memory-records-many",
    enter: ["memory-records", "active"],
    reveal: ".memory-records-card",
  },
  {
    id: "memory-records-project",
    scenario: "memory-records",
    enter: ["memory-records", "project"],
    reveal: ".memory-records-card",
  },
  {
    id: "memory-records-team",
    scenario: "memory-records-team",
    enter: ["memory-records", "team"],
    reveal: ".memory-records-card",
  },
  {
    id: "memory-hub",
    scenario: "memory-hub",
    enter: ["memory-management", "hub"],
  },
  {
    id: "memory-hub-attention",
    scenario: "memory-hub-attention",
    enter: ["memory-management", "hub-attention"],
  },
  {
    id: "memory-hub-partial",
    scenario: "memory-hub-partial",
    enter: ["memory-management", "hub-partial"],
  },
  {
    id: "memory-overview",
    scenario: "memory-overview",
    enter: ["memory-management", "overview"],
    reveal: ".memory-overview-body",
  },
  {
    id: "memory-overview-empty",
    scenario: "memory-overview-empty",
    enter: ["memory-management", "overview-empty"],
  },
  {
    id: "memory-overview-edit",
    scenario: "memory-overview",
    enter: ["memory-management", "overview-edit"],
    reveal: ".memory-document-editor",
  },
  {
    id: "memory-overview-conflict",
    scenario: "memory-overview-conflict",
    enter: ["memory-management", "overview-conflict"],
    reveal: ".memory-conflict-banner",
  },
  {
    id: "memory-overview-error",
    scenario: "memory-overview-error",
    enter: ["memory-management", "overview-error"],
    reveal: ".memory-document-editor-wrap",
  },
  {
    id: "memory-overview-search",
    scenario: "memory-overview",
    enter: ["memory-management", "overview-search"],
    reveal: ".memory-search-results",
  },
  {
    id: "memory-overview-external",
    scenario: "memory-overview",
    enter: ["memory-management", "overview-external"],
    reveal: ".memory-document-external",
  },
  {
    id: "memory-overview-pending",
    scenario: "memory-overview",
    enter: ["memory-management", "overview-pending"],
    reveal: ".memory-overview-list",
  },
  {
    id: "memory-overview-archived",
    scenario: "memory-overview",
    enter: ["memory-management", "overview-archived"],
    reveal: ".memory-overview-list",
  },
  {
    id: "memory-sources",
    scenario: "memory-sources",
    enter: ["memory-management", "sources"],
  },
  {
    id: "memory-sources-empty",
    scenario: "memory-sources-empty",
    enter: ["memory-management", "sources-empty"],
  },
  {
    id: "memory-sources-add",
    scenario: "memory-sources",
    enter: ["memory-management", "sources-add"],
    reveal: ".memory-provider-list",
  },
  {
    id: "memory-sources-add-laptop",
    scenario: "memory-sources-add-laptop",
    enter: ["memory-management", "sources-add-laptop"],
    reveal: ".memory-provider-list",
  },
  {
    id: "memory-sources-add-folder",
    scenario: "memory-sources",
    enter: ["memory-management", "sources-add-folder"],
    reveal: ".memory-add-form",
  },
  {
    id: "memory-exports-add",
    scenario: "memory-sources",
    enter: ["memory-management", "exports-add"],
    reveal: ".memory-export-add",
  },
  {
    id: "memory-history",
    scenario: "memory-history",
    enter: ["memory-management", "history"],
  },
  {
    id: "memory-history-empty",
    scenario: "memory-history-empty",
    enter: ["memory-management", "history-empty"],
  },
  {
    id: "memory-history-detail",
    scenario: "memory-history",
    enter: ["memory-management", "history-detail"],
    reveal: ".memory-history-details",
  },
  {
    id: "memory-history-log",
    scenario: "memory-history",
    enter: ["memory-management", "history-log"],
    reveal: ".memory-history-log",
  },
  {
    id: "memory-history-undo-confirm",
    scenario: "memory-history",
    enter: ["memory-management", "history-undo-confirm"],
  },
  {
    id: "memory-history-run",
    scenario: "memory-history",
    enter: ["memory-management", "history-run"],
  },
  {
    id: "memory-history-failed",
    scenario: "memory-history-failed",
    enter: ["memory-management", "history-failed"],
  },
  {
    id: "memory-connect",
    scenario: "memory-hub",
    enter: ["memory-management", "connect"],
  },
  {
    id: "memory-connect-token",
    scenario: "memory-hub",
    enter: ["memory-management", "connect-token"],
    reveal: ".memory-connect-config",
  },
  {
    id: "memory-from-bot-info",
    scenario: "server",
    enter: ["memory-from-bot-info"],
  },
  {
    id: "memory-team-empty",
    scenario: "memory-team-empty",
    enter: ["memory-team", "Design review"],
    reveal: ".memory-team-group",
  },
  {
    id: "memory-team-eight",
    scenario: "memory-team-eight",
    enter: ["memory-team", "Design review"],
    reveal: ".memory-team-group",
  },
  {
    id: "memory-team-full",
    scenario: "memory-team-full",
    enter: ["memory-team", "Design review"],
    reveal: ".memory-team-group",
  },
  {
    id: "memory-routing-empty",
    scenario: "memory-team-empty",
    enter: ["memory-team", "Design review"],
    reveal: ".memory-routing-group",
  },
  {
    id: "memory-routing-eight",
    scenario: "memory-team-eight",
    enter: ["memory-team", "Design review"],
    reveal: ".memory-routing-group",
  },
  {
    id: "memory-routing-full",
    scenario: "memory-team-full",
    enter: ["memory-team", "Design review"],
    reveal: ".memory-routing-group",
  },
  {
    id: "team-memory-row",
    scenario: "team-memory-row",
    enter: ["team", "button[aria-label^='Design review']"],
    reveal: ".system-line-team-memory",
  },
  {
    id: "team-routing-row",
    scenario: "team-routing-row",
    enter: ["team", "button[aria-label^='Design review']"],
    reveal: ".system-line-team-routing",
  },
  { id: "chat-long", scenario: "long", enter: null },
  { id: "chat-history-loaded", scenario: "older", enter: ["history-loaded"] },
  {
    id: "chat-imported",
    scenario: "imported",
    enter: null,
    reveal: ".thread-scroll .day-stamp",
  },
  { id: "chat-imported-latest", scenario: "imported", enter: null },
  {
    id: "composer-attach",
    scenario: "default",
    enter: null,
    hover: ".composer-row button[aria-label='Attach files']",
  },
  {
    id: "composer-voice-recording",
    scenario: "default",
    enter: ["composer-voice", "recording"],
    localizedEntry: true,
  },
  {
    id: "composer-voice-unavailable",
    scenario: "voice-unavailable",
    enter: ["composer-voice", "notice"],
    localizedEntry: true,
    reveal: ".toast-host[data-placement='titlebar'] .toast",
  },
  {
    id: "reply-read-aloud",
    scenario: "default",
    enter: ["read-aloud", "playing"],
    localizedEntry: true,
    reveal: ".message:has(.read-aloud-button[data-phase='playing'])",
  },
  {
    id: "call-listening",
    scenario: "call-listening",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-thinking",
    scenario: "call-thinking",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-speaking",
    scenario: "call-speaking",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-working",
    scenario: "call-working",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-muted",
    scenario: "call-muted",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-waiting",
    scenario: "call-waiting",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-other-chat",
    scenario: "call-other-chat",
    enter: ["call-other-chat"],
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-error",
    scenario: "call-error",
    enter: null,
    localizedEntry: true,
    reveal: ".call-bar",
  },
  {
    id: "call-error-mic",
    scenario: "call-error-mic",
    enter: null,
    localizedEntry: true,
    reveal: ".call-bar",
  },
  {
    id: "call-mode-menu-available",
    scenario: "call-mode-menu-available",
    enter: ["call-mode-menu"],
    localizedEntry: true,
    reveal: ".call-mode-menu",
  },
  {
    id: "call-mode-menu-unavailable",
    scenario: "call-mode-menu-unavailable",
    enter: ["call-mode-menu"],
    localizedEntry: true,
    reveal: ".call-mode-menu",
  },
  {
    id: "call-preparing",
    scenario: "call-preparing",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-duplex",
    scenario: "call-duplex",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-fallback",
    scenario: "call-fallback",
    enter: null,
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-recap",
    scenario: "call-recap",
    enter: null,
    localizedEntry: true,
    reveal: ".voice-recap",
  },
  {
    id: "call-transcript",
    scenario: "call-recap",
    enter: ["click", ".voice-recap-transcript"],
    localizedEntry: true,
    reveal: ".voice-transcript",
  },
  {
    id: "call-team-listening",
    scenario: "call-team-listening",
    enter: ["call-team"],
    localizedEntry: true,
    reveal: ".call-card",
  },
  {
    id: "call-team-recap",
    scenario: "call-team-recap",
    enter: ["call-team", "recap"],
    localizedEntry: true,
    reveal: ".voice-recap",
  },
  {
    id: "open-file-no-app-toast",
    scenario: "default",
    enter: ["open-file-toast", "no-app"],
    localizedEntry: true,
    reveal: ".toast[data-tone='error'] .toast-actions",
  },
  {
    id: "open-file-missing-toast",
    scenario: "default",
    enter: ["open-file-toast", "missing"],
    localizedEntry: true,
    reveal: ".toast[data-tone='error'] .toast-message",
  },
  {
    id: "open-file-remote-toast",
    scenario: "default",
    enter: ["open-file-toast", "remote"],
    localizedEntry: true,
    reveal: ".toast[data-tone='error'] .toast-actions",
  },
  {
    id: "composer-suggestion",
    scenario: "suggestion",
    enter: null,
  },
  {
    id: "composer-suggestion-long",
    scenario: "suggestion-long",
    enter: null,
  },
  {
    id: "composer-multiline",
    scenario: "default",
    enter: ["composer-lines", 8],
  },
  {
    id: "composer-images",
    scenario: "default",
    enter: ["composer-images", 4],
    reveal: ".composer .attachment-thumb",
  },
  {
    id: "composer-upload-progress",
    scenario: "default",
    enter: ["composer-upload", "progress"],
    reveal: ".composer .attachment-progress",
  },
  {
    id: "composer-upload-failed",
    scenario: "default",
    enter: ["composer-upload", "failed"],
    reveal: ".composer [data-upload='failed']",
  },
  {
    id: "team-thread",
    scenario: "team",
    enter: ["team", "button[aria-label^='Design review']"],
  },
  { id: "team-tagged-thread", scenario: "team", enter: ["team-tagged"] },
  {
    id: "team-bot-mentions",
    scenario: "team-bot-mentions",
    enter: ["team-bot-mentions"],
    reveal: ".message-addressee",
  },
  {
    id: "team-wide-answer-actions",
    scenario: "team",
    enter: ["team", "button[aria-label^='Design review']"],
    hover:
      ".message:is([data-actions-aside='below'], [data-actions-aside='corner']) > .bubble",
  },
  { id: "team-queue-waiting", scenario: "team-queue", enter: ["team-queue"] },
  { id: "team-reroute-menu", scenario: "team", enter: ["team-reroute-menu"] },
  {
    id: "team-reroute-menu-jev-off",
    scenario: "team",
    enter: ["team-reroute-menu", "leader"],
  },
  { id: "team-seat-approval-and-ask", scenario: "team", enter: ["team-seat"] },
  {
    id: "team-seat-elicitation",
    scenario: "team-elicitation",
    enter: ["team-seat-elicitation", "pending"],
  },
  {
    id: "team-seat-elicitation-resolved",
    scenario: "team-elicitation-resolved",
    enter: ["team-seat-elicitation", "resolved"],
  },
  {
    id: "team-seat-elicitation-expired",
    scenario: "team-elicitation-expired",
    enter: ["team-seat-elicitation", "expired"],
  },
  {
    id: "team-seat-draft-card",
    scenario: "team-draft",
    enter: ["team-seat"],
    reveal: ".draft-card[data-message-id='draft:fake-draft-seat']",
  },
  {
    id: "team-paused-banner",
    scenario: "team-paused",
    enter: ["team", "button[aria-label^='Design review']"],
  },
  {
    id: "team-answered-line",
    scenario: "team",
    enter: ["team-answered"],
    reveal: ".day-stamp:has(+ [data-team-answer])",
  },
  {
    id: "team-answered-for-line",
    scenario: "team-origin",
    enter: ["team-answered-for"],
    reveal: ".day-stamp:has(+ [data-team-answer])",
  },
  {
    id: "team-bot-answer-thread",
    scenario: "team-origin",
    enter: ["team-bot-answer"],
  },
  { id: "chat-scrolled", scenario: "long", enter: ["scroll-up"] },
  { id: "sidebar-team-and-personal-unread", scenario: "team", enter: null },
  { id: "sidebar-pins", scenario: "default", enter: ["roster"] },
  {
    id: "sidebar-hidden-bots",
    scenario: "team",
    enter: ["hidden-bots", "closed"],
    reveal: ".hidden-bots .sidebar-section-toggle",
  },
  {
    id: "sidebar-hidden-bots-open",
    scenario: "team",
    enter: ["hidden-bots", "open"],
    reveal: ".hidden-bots .bot-list .bot-row",
  },
  {
    id: "sidebar-hidden-bots-reorder",
    scenario: "team",
    enter: ["hidden-bots", "reorder"],
    reveal: ".hidden-bots .bot-list",
  },
  {
    id: "sidebar-hidden-bots-drag-target",
    scenario: "team",
    enter: ["hidden-bots", "drag-target"],
    reveal: ".hidden-bots",
  },
  {
    id: "sidebar-hidden-bots-tooltip",
    scenario: "team",
    enter: ["hidden-bots", "closed"],
    reveal: ".hidden-bots .sidebar-section-toggle",
    hover: ".hidden-bots .sidebar-section-toggle",
    tooltip: true,
  },
  {
    id: "sidebar-sections-closed",
    scenario: "team",
    enter: ["sidebar-sections", "closed"],
    reveal: ".teams-section .sidebar-section-toggle",
  },
  { id: "sidebar-no-update", scenario: "default", enter: null },
  { id: "sidebar-update-ready", scenario: "update-ready", enter: null },
  {
    id: "sidebar-update-downloading",
    scenario: "update-downloading",
    enter: null,
  },
  {
    id: "sidebar-update-server-behind",
    scenario: "update-server-behind",
    enter: null,
  },
  {
    id: "sidebar-update-hint-one",
    scenario: "update-ready",
    enter: null,
    hover: ".sidebar-footer-update",
    tooltip: true,
  },
  {
    id: "sidebar-update-hint-several",
    scenario: "update-several",
    enter: null,
    hover: ".sidebar-footer-update",
    tooltip: true,
  },
  {
    id: "sidebar-update-hint-devices",
    scenario: "update-devices",
    enter: null,
    hover: ".sidebar-footer-update",
    tooltip: true,
  },
  {
    id: "sidebar-update-waiting",
    scenario: "update-waiting",
    enter: null,
  },
  {
    id: "sidebar-update-restarting",
    scenario: "update-ready",
    enter: ["update-restart"],
  },
  {
    id: "avatar-idle",
    scenario: "default",
    enter: ["avatar-roster", "idle"],
    reveal: "[aria-label='Pinned bots'] button[aria-label='Projects']",
  },
  {
    id: "avatar-working",
    scenario: "default",
    enter: ["avatar-roster", "working"],
    reveal: "[aria-label='Pinned bots'] button[aria-label^='Research']",
  },
  {
    id: "avatar-waiting",
    scenario: "default",
    enter: ["avatar-roster", "waiting"],
    reveal: "[aria-label='Pinned bots'] button[aria-label^='Study']",
  },
  {
    id: "avatar-unread",
    scenario: "default",
    enter: ["avatar-roster", "unread"],
    reveal: "[aria-label='Pinned bots'] button[aria-label^='Writing']",
  },
  {
    id: "avatar-computer",
    scenario: "default",
    enter: ["avatar-roster", "computer"],
    reveal: "[aria-label='Pinned bots'] button[aria-label^='Chief of Staff']",
  },
  { id: "team-live", scenario: "team", enter: ["team-live"] },
  { id: "team-live-reply", scenario: "team", enter: ["team-live-reply"] },
  { id: "sidebar-collapsed-teams", scenario: "team", enter: ["collapse-sidebar"] },
  {
    id: "team-classifying",
    scenario: "team-classify",
    enter: ["team-classifying"],
  },
  {
    id: "team-activity-pair",
    scenario: "team-crowd",
    enter: ["team-activity", "Desk"],
  },
  {
    id: "team-activity-pair-open",
    scenario: "team-crowd",
    enter: ["team-activity-open", "Desk"],
  },
  {
    id: "team-activity-mixed",
    scenario: "team-crowd",
    enter: ["team-activity", "Design review"],
  },
  {
    id: "team-activity-mixed-open",
    scenario: "team-crowd",
    enter: ["team-activity-open", "Design review"],
  },
  { id: "team-mention", scenario: "team", enter: ["team-mention"] },
  {
    id: "team-mention-delete",
    scenario: "team",
    enter: ["team-mention-delete"],
  },
  {
    id: "sent-mention",
    scenario: "team",
    enter: ["sent-mention", "button[aria-label^='Design review']"],
    reveal: ".message[data-role='user']:has(button.mention-chip[data-team-id])",
  },
  {
    id: "team-hash-mention",
    scenario: "team",
    enter: ["hash-mention", "team"],
  },
  {
    id: "chat-hash-mention",
    scenario: "team",
    enter: ["hash-mention", "direct"],
  },
  {
    id: "sent-hash-mention",
    scenario: "team",
    enter: ["sent-hash-mention"],
    reveal: ".message[data-role='user']:has(button.mention-chip[data-team-id])",
  },
  { id: "mention-uuid", scenario: "uuid-bots", enter: ["mention-uuid"] },
  {
    id: "chat-image-single",
    scenario: "default",
    enter: ["bot-image", 4],
    hover:
      ".message[data-role='assistant'] .message-images .attachment-thumb-button",
  },
  {
    id: "chat-image-grid",
    scenario: "default",
    enter: ["bot-image", 5],
    hover:
      ".message[data-role='assistant'] .message-images .attachment-thumb-button",
  },
  {
    id: "image-viewer-fit",
    scenario: "default",
    enter: ["image-viewer", "fit"],
  },
  {
    id: "image-viewer-zoomed",
    scenario: "default",
    enter: ["image-viewer", "zoomed"],
  },
  {
    id: "image-viewer-menu",
    scenario: "default",
    enter: ["image-viewer", "menu"],
  },
  {
    id: "chat-images-two",
    scenario: "image-groups",
    enter: null,
    reveal: ".message:has(button[aria-label='Open pair-1.png'])",
  },
  {
    id: "chat-images-three",
    scenario: "image-groups",
    enter: null,
    reveal: ".message:has(button[aria-label='Open trio-1.png'])",
  },
  {
    id: "chat-images-four",
    scenario: "image-groups",
    enter: null,
    reveal: ".message:has(button[aria-label='Open group-1.png'])",
  },
  {
    id: "image-group-viewer-first",
    scenario: "image-groups",
    enter: ["image-group-viewer", "first"],
  },
  {
    id: "image-group-viewer-middle",
    scenario: "image-groups",
    enter: ["image-group-viewer", "middle"],
  },
  {
    id: "image-group-viewer-last",
    scenario: "image-groups",
    enter: ["image-group-viewer", "last"],
  },
  {
    id: "models-providers",
    scenario: "default",
    enter: ["models-page"],
  },
  {
    id: "models-engine-clis",
    scenario: "default",
    enter: ["models-page"],
    reveal: ".subscription-device-cli[data-installed='false']",
  },
  {
    id: "models-codex-only",
    scenario: "codex-only",
    enter: ["models-page"],
  },
  {
    id: "models-chatgpt-signed-in",
    scenario: "chatgpt-single",
    enter: ["models-page"],
    reveal: ".models-row[data-provider='chatgpt']",
  },
  {
    id: "models-antigravity-accounts",
    scenario: "antigravity-two",
    enter: ["models-page"],
    reveal: ".models-row[data-provider='antigravity']",
  },
  {
    id: "models-chatgpt-sign-in-failed",
    scenario: "signin-chatgpt-failed",
    enter: ["models-page", "chatgpt-failed"],
    reveal: ".models-row[data-provider='chatgpt']",
  },
  {
    id: "models-chatgpt-plan",
    scenario: "signin-chatgpt-plan",
    enter: ["models-page", "chatgpt-plan"],
    reveal: ".models-row[data-provider='chatgpt']",
  },
  {
    id: "models-engine-not-installed",
    scenario: "signin-not-installed",
    enter: ["models-page", "not-installed"],
    reveal: ".models-signin-missing",
  },
  {
    id: "models-engine-on-device",
    scenario: "default",
    enter: ["models-page", "on-device"],
    reveal: ".models-row[data-provider='opencode']",
  },
  {
    id: "models-engine-install-failed",
    scenario: "signin-install-failed",
    enter: ["models-page", "install-failed"],
    reveal: ".models-signin-missing",
  },
  {
    id: "signin-page-ok",
    scenario: "default",
    enter: ["callback-page", CALLBACK_PAGES.ok],
  },
  {
    id: "signin-page-failed",
    scenario: "default",
    enter: ["callback-page", CALLBACK_PAGES.failed],
  },
  {
    id: "signin-page-received",
    scenario: "default",
    enter: ["callback-page", CALLBACK_PAGES.received],
  },
  {
    id: "models-connect",
    scenario: "default",
    enter: ["models-page", "connect"],
    reveal: ".models-connect",
  },
  {
    id: "models-connect-custom",
    scenario: "default",
    enter: ["models-page", "connect-custom"],
    reveal: ".models-connect",
  },
  {
    id: "models-usage",
    scenario: "default",
    enter: ["models-page", "usage"],
    reveal: ".models-usage",
  },
  {
    id: "models-rename",
    scenario: "default",
    enter: ["models-page", "rename"],
    reveal: ".models-rename",
  },
  {
    id: "models-needs-sign-in",
    scenario: "default",
    enter: ["models-page", "status"],
  },
  {
    id: "models-directory",
    scenario: "server",
    enter: ["models-page", "directory"],
    reveal: ".models-directory-providers",
  },
  {
    id: "models-directory-search",
    scenario: "server",
    enter: ["models-page", "directory-search"],
    reveal: ".models-directory-results",
  },
  {
    id: "models-new-bot-default",
    scenario: "server",
    enter: ["models-page", "new-bot-default"],
    reveal: ".models-new-bot-default",
  },
  {
    id: "composer-direct",
    scenario: "default",
    enter: null,
    reveal: ".composer-row",
  },
  {
    id: "model-picker-open",
    scenario: "server",
    enter: ["server-model-menu"],
  },
  {
    id: "model-picker-changed",
    scenario: "server",
    enter: ["server-model-menu", "change"],
    reveal: ".bot-model-trigger",
  },
  {
    id: "model-picker-older",
    scenario: "server",
    enter: ["server-model-menu", "older"],
    reveal: ".menu",
  },
  {
    id: "model-picker-search",
    scenario: "server",
    enter: ["server-model-menu", "search"],
    reveal: ".menu",
  },
  {
    id: "model-picker-no-match",
    scenario: "server",
    enter: ["server-model-menu", "no-match"],
    reveal: ".menu",
  },
  {
    id: "model-picker-scope",
    scenario: "server",
    enter: ["server-model-menu", "scope"],
    reveal: ".menu",
  },
  {
    id: "model-picker-follow-bot",
    scenario: "team-models-mixed",
    enter: ["team-info-rail", "models-picker"],
    reveal: ".menu",
  },
  {
    id: "model-picker-signed-out",
    scenario: "server-signed-out",
    enter: ["server-model-menu"],
    reveal: ".menu",
  },
  {
    id: "model-picker-failed",
    scenario: "server-models-failed",
    enter: ["server-model-menu"],
    reveal: ".menu",
  },
  {
    id: "bot-info-rail-model-narrow",
    scenario: "server-usage",
    enter: ["bot-info-rail", "model"],
    reveal: ".bot-model-source",
  },
  { id: "queue-strip", scenario: "queue", enter: ["queue", 2] },
  { id: "queue-edit", scenario: "queue", enter: ["queue-edit", 2] },
  {
    id: "routine-message",
    scenario: "server",
    enter: ["routine-card", "message"],
    reveal: ".message-routine",
  },
  {
    id: "routine-run-progress",
    scenario: "server",
    enter: ["routine-run", "running"],
  },
  {
    id: "routine-run-done",
    scenario: "server",
    enter: ["routine-run", "done"],
  },
  {
    id: "routine-quiet",
    scenario: "server",
    enter: ["routine-card", "quiet"],
    reveal: ".message-routine",
  },
  {
    id: "routine-card",
    scenario: "server",
    enter: ["routine-card", "result"],
    reveal: ".briefing-card",
  },
  {
    id: "routine-card-open",
    scenario: "server",
    enter: ["routine-card", "open"],
    reveal: ".briefing-card .work",
  },
  {
    id: "routine-card-error",
    scenario: "server",
    enter: ["routine-card", "error"],
    reveal: ".briefing-card[data-state='error']",
  },
  {
    id: "routine-dialog-weekly",
    scenario: "server",
    enter: ["routine-dialog", "weekly"],
  },
  {
    id: "routine-dialog-interval",
    scenario: "server",
    enter: ["routine-dialog", "interval"],
  },
  {
    id: "routine-dialog-once",
    scenario: "server",
    enter: ["routine-dialog", "once"],
  },
  {
    id: "settings-connection-paired",
    scenario: "server",
    enter: ["settings", "Connection"],
  },
  {
    id: "settings-connection-change-address",
    scenario: "server",
    enter: ["connection-change", "address"],
  },
  {
    id: "settings-connection-change-ssh",
    scenario: "server",
    enter: ["connection-change", "ssh"],
  },
  {
    id: "settings-connection-link-invalid",
    scenario: "default",
    enter: ["connection-link", "invalid"],
  },
  {
    id: "settings-connection-refused",
    scenario: "refused",
    enter: ["settings", "Connection"],
  },
  {
    id: "settings-connection-pair-error",
    scenario: "pair-error",
    enter: ["connection-error", "pair"],
  },
  {
    id: "settings-connection-move-error",
    scenario: "move-error",
    enter: ["connection-error", "move"],
  },
  { id: "chat-server-moved", scenario: "moved", enter: null },
  { id: "chat-server-moved-ssh", scenario: "moved-ssh", enter: null },
  {
    id: "settings-connection-moved",
    scenario: "moved-ssh",
    enter: ["settings", "Connection"],
  },
  {
    id: "settings-devices",
    scenario: "devices",
    enter: ["settings", "Devices"],
  },
  {
    id: "settings-devices-direct",
    scenario: "devices-direct",
    enter: ["settings", "Devices"],
  },
  {
    id: "settings-devices-relay",
    scenario: "devices-relay",
    enter: ["settings", "Devices"],
  },
  {
    id: "settings-devices-tailscale",
    scenario: "devices-tailscale",
    enter: ["settings", "Devices"],
  },
  {
    id: "settings-devices-pair",
    scenario: "devices",
    enter: ["settings", "Devices"],
    reveal: ".pair-phone-qr",
  },
  {
    id: "settings-devices-pair-key",
    scenario: "devices-pair-key",
    enter: ["settings", "Devices"],
    reveal: ".pair-phone-qr",
  },
  {
    id: "chat-relay-limit",
    scenario: "devices-relay-limit",
    enter: null,
    reveal: ".toast-host .toast",
  },
  {
    id: "settings-import",
    scenario: "devices",
    enter: ["settings", "Import"],
  },
  {
    id: "settings-import-grok",
    scenario: "devices",
    enter: ["import-settings", "grok"],
    reveal: ".import-skill",
  },
  {
    id: "settings-import-report",
    scenario: "devices",
    enter: ["import-settings", "report"],
  },
  {
    id: "settings-import-done",
    scenario: "devices",
    enter: ["import-settings", "done"],
  },
  {
    id: "settings-import-conflict",
    scenario: "import-conflict",
    enter: ["import-settings", "conflict"],
  },
  {
    id: "settings-devices-computer",
    scenario: "devices-computer",
    enter: ["settings", "Devices"],
  },
  {
    id: "settings-devices-computer-ready",
    scenario: "devices-computer-ready",
    enter: ["settings", "Devices"],
  },
  {
    id: "settings-devices-merged",
    scenario: "devices-merged",
    enter: ["settings", "Devices"],
    reveal: ".devices-row[data-merged='true']",
  },
  {
    id: "settings-devices-app-only",
    scenario: "devices-app-only",
    enter: ["settings", "Devices"],
    reveal: ".devices-row:has(.devices-app-only)",
  },
  {
    id: "settings-devices-cua-warning",
    scenario: "devices-cua-warning",
    enter: ["devices", "cua-warning"],
    reveal: ".devices-row[data-merged='true']",
  },
  ...[
    ["settings-devices-mac", "devices-mac"],
    ["settings-devices-mac-missing", "devices-mac-missing"],
    ["settings-devices-mac-not-on-path", "devices-mac-not-on-path"],
    ["settings-devices-mac-shadowed", "devices-mac-shadowed"],
    ["settings-devices-mac-foreign", "devices-mac-foreign"],
    ["settings-devices-mac-failed", "devices-mac-failed"],
    ["settings-devices-mac-mismatch", "devices-mac-mismatch"],
    ["settings-devices-mac-off", "devices-mac-off"],
  ].map(([id, scenario]) => ({
    id,
    scenario,
    enter: ["settings", "Devices"],
    reveal: ".devices-mac",
  })),
  {
    id: "settings-devices-unmerged",
    scenario: "devices-unmerged",
    enter: ["settings", "Devices"],
    reveal: ".devices-row[data-kind='joined']",
  },
  {
    id: "settings-devices-revoke-confirm",
    scenario: "devices-merged",
    enter: ["devices", "revoke"],
  },
  {
    id: "settings-devices-old-main",
    scenario: "devices-moved",
    enter: ["settings", "Devices"],
  },
  {
    id: "devices-go-back",
    scenario: "devices-moved",
    enter: ["devices", "go-back"],
  },
  {
    id: "devices-go-back-manual",
    scenario: "devices-moved-far",
    enter: ["devices", "go-back"],
  },
  {
    id: "devices-move-check",
    scenario: "devices",
    enter: ["devices", "check"],
  },
  {
    id: "devices-move-blocked",
    scenario: "devices-blocked",
    enter: ["devices", "check"],
  },
  {
    id: "devices-move-confirm",
    scenario: "devices",
    enter: ["devices", "confirm"],
  },
  {
    id: "devices-move-progress",
    scenario: "devices-moving",
    enter: ["devices", "move"],
  },
  {
    id: "devices-move-reconnect-failed",
    scenario: "devices-reconnect-failed",
    enter: ["devices", "move"],
  },
  {
    id: "devices-move-done",
    scenario: "devices",
    enter: ["devices", "done"],
  },
  { id: "connect-apps", scenario: "server", enter: ["connect-apps", "marks"] },
  {
    id: "connect-apps-open",
    scenario: "server",
    enter: ["connect-apps", "open"],
  },
  {
    id: "connect-apps-all-apps",
    scenario: "server",
    enter: ["connect-apps"],
    reveal: '.connect-apps-section[aria-label="All apps"]',
  },
  {
    id: "connect-apps-empty",
    scenario: "server",
    enter: ["connect-apps", "empty"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-productivity",
    scenario: "server",
    enter: ["connect-apps", "productivity"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-detail",
    scenario: "server",
    enter: ["connect-apps", GOOGLE_MCP_ENABLED ? "detail-google" : "detail"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-figma",
    scenario: "server",
    enter: ["connect-apps", "figma"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-registration-refused",
    scenario: "connect-refused",
    enter: ["connect-apps", "registration-refused"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-registration-refused-token",
    scenario: "connect-refused",
    enter: ["connect-apps", "registration-refused-token"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-gateway",
    scenario: "server",
    enter: ["connect-apps", "gateway"],
    reveal: ".connect-apps",
  },
  ...(GOOGLE_MCP_ENABLED
    ? [
        {
          id: "connect-apps-own-client",
          scenario: "server",
          enter: ["connect-apps", "own-client"],
          reveal: ".connect-apps",
        },
        {
          id: "connect-apps-needs-client",
          scenario: "server",
          enter: ["connect-apps", "needs-client"],
          reveal: ".connect-apps",
        },
        {
          id: "connect-apps-google-docs",
          scenario: "connect-empty",
          enter: ["connect-apps", "google-docs"],
          reveal: ".connect-apps",
        },
        {
          id: "connect-apps-google-docs-own-client",
          scenario: "connect-empty",
          enter: ["connect-apps", "google-docs-own-client"],
          reveal: ".connect-apps",
        },
        {
          id: "connect-apps-google-sheets",
          scenario: "connect-empty",
          enter: ["connect-apps", "google-sheets"],
          reveal: ".connect-apps",
        },
        {
          id: "connect-apps-google-slides",
          scenario: "connect-empty",
          enter: ["connect-apps", "google-slides"],
          reveal: ".connect-apps",
        },
      ]
    : []),
  {
    id: "connect-apps-icloud",
    scenario: "server",
    enter: ["connect-apps", "icloud"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-icloud-password",
    scenario: "server",
    enter: ["connect-apps", "icloud-password"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-icloud-allowed",
    scenario: "server",
    enter: ["connect-apps", "icloud-allowed"],
    reveal: '.connect-apps-section[aria-label="Accounts"]',
  },
  {
    id: "connect-apps-icloud-permissions",
    scenario: "server",
    enter: ["connect-apps", "icloud-permissions"],
    reveal: '.connect-apps-section[aria-label="Permissions"]',
  },
  {
    id: "connect-apps-iphone",
    scenario: "server",
    enter: ["connect-apps", "iphone"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-iphone-ready",
    scenario: "server",
    enter: ["connect-apps", "iphone-ready"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-connecting",
    scenario: "server",
    enter: ["connect-apps", "connecting"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-toast",
    scenario: "server",
    enter: ["connect-apps", "toast"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-error",
    scenario: "server",
    enter: ["connect-apps", "error"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-connected",
    scenario: "server",
    enter: ["connect-apps", "connected"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-custom-icon",
    scenario: "server",
    enter: ["connect-apps", "custom-icon"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-attention",
    scenario: "server",
    enter: ["connect-apps", "attention"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-connected-attention",
    scenario: "server",
    enter: ["connect-apps", "connected-attention"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-apps-accounts",
    scenario: "server",
    enter: ["connect-apps", "accounts"],
    reveal: '.connect-apps-section[aria-label="Accounts"]',
  },
  {
    id: "connect-apps-add-account",
    scenario: "server",
    enter: ["connect-apps", "add-account"],
    reveal: ".connector-signin",
  },
  {
    id: "connect-apps-add-account-waiting",
    scenario: "server",
    enter: ["connect-apps", "add-account-waiting"],
    reveal: ".connector-signin",
  },
  {
    id: "connect-apps-account-error",
    scenario: "server",
    enter: ["connect-apps", "account-error"],
    reveal: '.connect-apps-section[aria-label="Accounts"]',
  },
  {
    id: "connect-apps-permissions",
    scenario: "server",
    enter: ["connect-apps", "permissions"],
    reveal: '.connect-apps-section[aria-label="Permissions"]',
  },
  {
    id: "connect-apps-custom",
    scenario: "server",
    enter: ["connect-apps", "custom"],
    reveal: ".connect-apps",
  },
  {
    id: "connect-card-install",
    scenario: "server",
    enter: ["connect-card", "list"],
    reveal: ".connect-card[data-reason='install']",
  },
  {
    id: "connect-card-signin",
    scenario: "server",
    enter: ["connect-card", "list"],
    reveal: ".connect-card[data-reason='sign-in']",
  },
  {
    id: "connect-card-permission",
    scenario: "server",
    enter: ["connect-card", "list"],
    reveal: ".connect-card[data-reason='permission']",
  },
  {
    id: "connect-card-connected",
    scenario: "server",
    enter: ["connect-card", "list"],
    reveal: ".connect-card[data-state='connected']",
  },
  {
    id: "connect-card-key",
    scenario: "server",
    enter: ["connect-card", "key"],
    reveal: ".connect-card:has(.connect-card-form)",
  },
  ...[
    "mapped",
    "table",
    "table-observed",
    "table-tool",
    "sent",
    "discarded",
    "expired",
    "edited",
  ].map((name) => ({
    id: `draft-card-${name}`,
    scenario: "server",
    enter: ["draft-card"],
    reveal: `.draft-card[data-message-id='draft:fake-draft-${name}']`,
  })),
  {
    id: "draft-card-mapped-editor",
    scenario: "server",
    enter: ["draft-card"],
    reveal:
      ".draft-card[data-message-id='draft:fake-draft-mapped'] .draft-card-edit-area",
  },
  {
    id: "draft-card-table-editor",
    scenario: "server",
    enter: ["draft-card"],
    reveal:
      ".draft-card[data-message-id='draft:fake-draft-table-observed'] .draft-card-edit-input",
  },
  {
    id: "draft-card-table-details",
    scenario: "server",
    enter: ["draft-card", "details"],
    reveal:
      ".draft-card[data-message-id='draft:fake-draft-table-observed'] .draft-card-details-body",
  },
  ...["open", "picked", "text"].map((name) => ({
    id: `choice-card-${name}`,
    scenario: "server",
    enter: ["draft-card"],
    ...(name === "open" ? { delay: 1000 } : {}),
    reveal: `.choice-card[data-message-id='choice:fake-${name}']`,
  })),
  {
    id: "choice-card-undo",
    scenario: "server",
    enter: ["draft-card"],
    delay: 1000,
    reveal: ".choice-card[data-message-id='choice:fake-open']",
    pick: ".choice-card[data-message-id='choice:fake-open'] .choice-card-option[data-choice-key='B']",
  },
  {
    id: "choice-card-several",
    scenario: "server",
    enter: ["draft-card"],
    reveal: ".choice-card[data-message-id='choice:fake-several-first']",
  },
  {
    id: "choice-card-after-message",
    scenario: "choice-after-message",
    enter: null,
  },
  ...["open", "ran", "failed", "pending", "dismissed", "device", "running"].map(
    (name) => ({
      id: `run-card-${name}`,
      scenario: "server",
      enter: ["draft-card"],
      reveal: `.run-card[data-message-id='run:fake-${name}']`,
    }),
  ),
  {
    id: "run-card-device-app",
    scenario: "devices-merged",
    enter: ["draft-card"],
    reveal: ".run-card[data-message-id='run:fake-device-app']",
  },
  {
    id: "run-card-device-os",
    scenario: "devices-unmerged",
    enter: ["draft-card"],
    reveal: ".run-card[data-message-id='run:fake-device-os']",
  },
  ...["open", "error", "saved", "cancelled", "expired"].map((name) => ({
    id: `secret-card-${name}`,
    scenario: "server",
    enter: name === "error" ? ["secret-card", "error"] : ["draft-card"],
    reveal: `.secret-card[data-message-id='secret:fake-${name}']`,
  })),
  {
    id: "terminal-wait-notice",
    scenario: "terminal-wait",
    enter: ["draft-card"],
    reveal: ".terminal-wait-notice",
  },
  {
    id: "team-workers-pane",
    scenario: "team-workers",
    enter: ["team-workers"],
  },
  {
    id: "worker-device-chip",
    scenario: "server",
    enter: ["server-workers", "dock"],
  },
  {
    id: "worker-pane-detail",
    scenario: "server",
    enter: ["server-workers", "detail"],
  },
  {
    id: "worker-progress-report",
    scenario: "server",
    enter: ["server-workers", "report"],
  },
  {
    id: "worker-command-report",
    scenario: "server",
    enter: ["server-workers", "command"],
  },
  {
    id: "worker-pane-terminal",
    scenario: "server",
    enter: ["server-workers", "terminal"],
  },
  {
    id: "worker-start-dialog",
    scenario: "server",
    enter: ["server-workers", "start"],
  },
  {
    id: "worker-start-account",
    scenario: "server",
    enter: ["server-workers", "start-account"],
  },
  {
    id: "worker-start-dsh",
    scenario: "server-dsh-ready",
    enter: ["server-workers", "start-dsh"],
  },
  {
    id: "worker-start-dsh-not-installed",
    scenario: "server-dsh-missing",
    enter: ["server-workers", "start-dsh"],
  },
  {
    id: "worker-start-dsh-no-account",
    scenario: "server-dsh-no-account",
    enter: ["server-workers", "start-dsh"],
  },
  {
    id: "worker-start-dsh-model-none",
    scenario: "server-dsh-ready",
    enter: ["server-workers", "start-dsh-model"],
    enterEachSize: true,
  },
  {
    id: "worker-start-dsh-model-default",
    scenario: "server-dsh-default",
    enter: ["server-workers", "start-dsh-model"],
    enterEachSize: true,
  },
  {
    id: "worker-start-dsh-model-open",
    scenario: "server-dsh-default",
    enter: ["server-workers", "start-dsh-model-open"],
    enterEachSize: true,
  },
  {
    id: "worker-start-dsh-model-empty",
    scenario: "server-dsh-no-models",
    enter: ["server-workers", "start-dsh-model"],
    enterEachSize: true,
  },
  {
    id: "worker-switch-account",
    scenario: "server",
    enter: ["server-workers", "switch-account"],
  },
  {
    id: "worker-transcript-stream",
    scenario: "server",
    enter: ["server-workers", "stream"],
  },
  {
    id: "worker-claude-stream",
    scenario: "server",
    enter: ["server-workers", "claude-stream"],
  },
  {
    id: "worker-codex-sign-in",
    scenario: "server",
    enter: ["server-workers", "codex-sign-in"],
  },
  {
    id: "worker-codex-signing-in",
    scenario: "server",
    enter: ["server-workers", "codex-signing-in"],
  },
  {
    id: "cleanup-media",
    scenario: "media-size",
    enter: ["settings", "Cleanup"],
  },
  {
    id: "cleanup-media-empty",
    scenario: "media-size-empty",
    enter: ["settings", "Cleanup"],
  },
  {
    id: "cleanup-media-error",
    scenario: "media-size-error",
    enter: ["settings", "Cleanup"],
  },
  { id: "usage-detailed", scenario: "default", enter: ["usage", "detailed"] },
  { id: "usage-compact", scenario: "default", enter: ["usage", "compact"] },
  { id: "usage-detail", scenario: "default", enter: ["usage", "detail"] },
  { id: "usage-error", scenario: "usage-error", enter: ["usage", "error"] },
  {
    id: "usage-unknown",
    scenario: "usage-unknown",
    enter: ["usage", "unknown"],
  },
  {
    id: "usage-seats",
    scenario: "usage-seats",
    enter: ["usage", "detailed"],
    reveal: ".usage-row",
  },
  {
    id: "usage-seats-compact",
    scenario: "usage-seats",
    enter: ["usage", "compact"],
    reveal: ".usage-row",
  },
  {
    id: "usage-seats-detail",
    scenario: "usage-seats",
    enter: ["usage", "detail"],
    reveal: ".usage-detail",
  },
  { id: "first-run", scenario: "first-run", enter: null },
  {
    id: "first-run-language",
    scenario: "first-run",
    enter: null,
    reveal: ".get-started-language",
  },
  { id: "first-run-offline", scenario: "first-run-offline", enter: null },
  {
    id: "first-run-account-inline",
    scenario: "first-run",
    enter: ["first-run-account"],
    reveal: ".get-started-connect",
  },
  {
    id: "first-run-chat",
    scenario: "first-run-chat",
    enter: ["first-run-chat"],
    reveal: ".starter-task[data-suggested='true']",
  },
  {
    id: "first-run-extras",
    scenario: "first-run-extras",
    enter: ["first-run-chat", "reply"],
    reveal: ".first-run-extras",
  },
  {
    id: "place-ssh-check",
    scenario: "place-checking",
    enter: ["place", "ssh"],
  },
  { id: "place-failed", scenario: "place-failed", enter: ["place", "local"] },
  { id: "first-run-mac-working", scenario: "mac-setup-working", enter: null },
  { id: "first-run-mac-waiting", scenario: "mac-setup-waiting", enter: null },
  { id: "first-run-mac-failed", scenario: "mac-setup-failed", enter: null },
  { id: "first-run-mac-ready", scenario: "mac-setup-ready", enter: null },
  {
    id: "first-run-mac-other",
    scenario: "mac-setup-working",
    enter: ["mac-other"],
  },
  { id: "first-run-mac-off", scenario: "mac-setup-off", enter: null },
  { id: "first-run-bot", scenario: "first-run-bot", enter: null },
  {
    id: "exchange-closed",
    scenario: "default",
    enter: ["exchange", "closed"],
    reveal: ".exchange-row",
  },
  {
    id: "exchange-open",
    scenario: "default",
    enter: ["exchange", "open"],
    reveal: ".exchange-row",
  },
  {
    id: "exchange-running",
    scenario: "exchange-live",
    enter: ["exchange", "running"],
    reveal: ".system-event-delivered",
  },
  {
    id: "exchange-ended",
    scenario: "exchange-ending",
    enter: ["exchange", "ended"],
    reveal: ".system-event-delivered",
  },
  {
    id: "exchange-single",
    scenario: "default",
    enter: ["exchange", "single"],
    reveal: ".system-event-delivered",
  },
  {
    id: "bot-message-queued",
    scenario: "default",
    enter: ["exchange", "queued"],
    reveal: ".system-event-wait",
  },
  {
    id: "work-running-search",
    scenario: "work-steps",
    enter: ["work-steps", "search"],
    reveal: ".work[data-run='running']",
  },
  {
    id: "composer-stop-tooltip",
    scenario: "work-steps",
    enter: ["work-steps", "search"],
    hover: ".composer .send-button[data-variant='stop']",
    tooltip: true,
  },
  {
    id: "work-step-hover",
    scenario: "work-steps",
    enter: ["work-steps", "search-open"],
    reveal: ".work[data-run='running']",
    hover: ".work[data-run='running'] .step[data-status='running'] .step-row",
  },
  {
    id: "work-running-thinking",
    scenario: "work-steps",
    enter: ["work-steps", "thinking"],
    reveal: ".work[data-run='running'] .work-live-thinking",
  },
  {
    id: "work-finished",
    scenario: "work-steps",
    enter: ["work-steps", "finished"],
    reveal: ".work[data-run='done']",
  },
  {
    id: "work-finished-open",
    scenario: "work-steps",
    enter: ["work-steps", "open"],
    reveal: ".step-list",
  },
  {
    id: "work-summary-command",
    scenario: "work-steps",
    enter: ["work-steps", "summary-command"],
    reveal: ".work-toggle[data-summary]",
  },
  {
    id: "work-summary-search",
    scenario: "work-steps",
    enter: ["work-steps", "summary-search"],
    reveal: ".work-toggle[data-summary]",
  },
  {
    id: "work-progress-header",
    scenario: "work-steps",
    enter: ["work-steps", "progress-header"],
    reveal: ".work[data-run='done'] .work-toggle",
  },
  {
    id: "work-trace-timeline",
    scenario: "work-steps",
    enter: ["work-steps", "trace-timeline"],
    reveal: ".work[data-run='done'] .work-activity",
  },
  {
    id: "work-trace-accordion",
    scenario: "work-steps",
    enter: ["work-steps", "trace-accordion"],
    reveal: ".work[data-run='done'] .step-code",
  },
  {
    id: "work-trace-live",
    scenario: "work-steps",
    enter: ["work-steps", "trace-live"],
    reveal: ".work[data-run='running'] .step[data-status='running'] .step-row",
  },
  {
    id: "work-trace-subagents",
    scenario: "work-steps",
    enter: ["work-steps", "trace-subagents"],
    reveal: ".work[data-run='running'] .subagent-group",
  },
  {
    id: "work-trace-report",
    scenario: "work-steps",
    enter: ["work-steps", "trace-report"],
    reveal: ".work[data-run='done'] .work-report",
  },
  {
    id: "work-trace-error",
    scenario: "work-steps",
    enter: ["work-steps", "trace-error"],
    reveal: ".work[data-run='done'] .step-code-block[data-error]",
  },
  {
    id: "work-trace-denied",
    scenario: "work-steps",
    enter: ["work-steps", "trace-denied"],
    reveal: ".work[data-run='done'] .step-code-block[data-error]",
  },
  {
    id: "chat-usage-limit",
    scenario: "usage-limit",
    enter: ["usage-limit"],
    reveal: ".run-error",
  },
  {
    id: "chat-model-fallback",
    scenario: "usage-limit",
    enter: ["usage-limit"],
    reveal: ".system-line",
  },
  { id: "demo-workers", scenario: "demo", enter: ["demo-workers"] },
  { id: "demo-notes", scenario: "demo", enter: ["notes", "demo"] },
  { id: "demo-approval", scenario: "demo", enter: ["demo-approval"] },
  {
    id: "demo-team",
    scenario: "demo",
    enter: ["demo-team", "button[aria-label^='Launch week']"],
  },
  { id: "demo-models", scenario: "demo", enter: ["models-page"] },
  { id: "demo-connect-apps", scenario: "demo", enter: ["connect-apps"] },
  {
    id: "demo-connect-accounts",
    scenario: "demo",
    enter: ["connect-apps", "accounts"],
  },
  {
    id: "chat-failure-toast",
    scenario: "usage-limit",
    enter: ["usage-limit", "live"],
    reveal: ".toast[data-tone='error']",
  },
];

export const SCENARIOS = {
  default: { messages: 0 },
  "roster-cached": { messages: 0, query: { fakeRosterCached: "1" } },
  comments: { messages: 0, query: { fakeComments: "1" } },
  "saved-tabs": { messages: 0, query: { fakeLayout: "saved-tabs" } },
  queue: { messages: 0, query: { fakeQueue: "1" } },
  "failed-send": { messages: 0, query: { fakeFailedSend: "retryable" } },
  "failed-send-delete-only": {
    messages: 0,
    query: { fakeFailedSend: "fatal" },
  },
  "uuid-bots": { messages: 0, query: { fakeUuidBots: "1" } },
  wide: { messages: 0, query: { fakeWide: "1" } },
  visualize: { messages: 0, query: { fakeVisualize: "1" } },
  "line-breaks": { messages: 0, query: { fakeLines: "1" } },
  "code-blocks": { messages: 0, query: { fakeCodeBlocks: "1" } },
  "newer-kind": { messages: 0, query: { fakeNewer: "1" } },
  "file-posts": { messages: 0, query: { fakeFiles: "1" } },
  "image-groups": { messages: 0, query: { fakeImageGroups: "1" } },
  "quiet-turns": { messages: 0, query: { fakeQuiet: "1" } },
  "worker-quiet": { messages: 0, query: { fakeWorkerQuiet: "1" } },
  "file-reply": { messages: 0, query: { fakeFileReply: "1" } },
  soul: { messages: 0, query: { fakeSoul: "1" } },
  "catch-up": { messages: 0, query: { fakeCatchUp: "model" } },
  "catch-up-structure": { messages: 0, query: { fakeCatchUp: "structure" } },
  suggestion: { messages: 0, query: { fakeReplySuggest: "short" } },
  "suggestion-long": { messages: 0, query: { fakeReplySuggest: "long" } },
  "web-search-empty": { messages: 0, query: { fakeWebSearch: "empty" } },
  "web-search-outdated": { messages: 0, query: { fakeWebSearch: "outdated" } },
  "typesafe-set": { messages: 0, query: { fakeTypesafe: "set" } },
  "typesafe-invalid": { messages: 0, query: { fakeTypesafe: "invalid" } },
  "typesafe-outdated": { messages: 0, query: { fakeTypesafe: "outdated" } },
  "voice-unavailable": { messages: 0, query: { fakeVoice: "unavailable" } },
  "voice-installing": { messages: 0, query: { fakeVoice: "installing" } },
  "voice-failed": { messages: 0, query: { fakeVoice: "failed" } },
  "voice-external": { messages: 0, query: { fakeVoice: "external" } },
  "voice-unsupported": { messages: 0, query: { fakeVoice: "unsupported" } },
  "voice-minjun": { messages: 0, query: { fakeVoice: "minjun" } },
  "call-listening": { messages: 0, query: { fakeCall: "listening" } },
  "call-thinking": { messages: 0, query: { fakeCall: "thinking" } },
  "call-speaking": { messages: 0, query: { fakeCall: "speaking" } },
  "call-working": { messages: 0, query: { fakeCall: "working" } },
  "call-muted": { messages: 0, query: { fakeCall: "muted" } },
  "call-waiting": { messages: 0, query: { fakeCall: "waiting" } },
  "call-error": { messages: 0, query: { fakeCall: "error-disconnected" } },
  "call-error-mic": { messages: 0, query: { fakeCall: "error-mic" } },
  "call-mode-menu-available": {
    messages: 0,
    query: { fakeCall: "mode-menu-available" },
  },
  "call-mode-menu-unavailable": {
    messages: 0,
    query: { fakeCall: "mode-menu-unavailable" },
  },
  "call-preparing": { messages: 0, query: { fakeCall: "preparing" } },
  "call-duplex": { messages: 0, query: { fakeCall: "duplex" } },
  "call-fallback": { messages: 0, query: { fakeCall: "fallback" } },
  "call-other-chat": { messages: 0, query: { fakeCall: "listening" } },
  "call-recap": { messages: 0, query: { fakeCall: "recap" } },
  "call-team-listening": {
    messages: 0,
    query: { fakeTeam: "1", fakeCall: "team-listening" },
  },
  "call-team-recap": {
    messages: 0,
    query: { fakeTeam: "1", fakeCall: "team-recap" },
  },
  "search-suggestions": { messages: 0, query: { fakeSuggestions: "1" } },
  "handoff-one": { messages: 0, query: { fakeHandoff: "one" } },
  "handoff-two": { messages: 0, query: { fakeHandoff: "two" } },
  "handoff-auto": { messages: 0, query: { fakeHandoff: "auto" } },
  "handoff-counting": { messages: 0, query: { fakeHandoff: "counting" } },
  "handoff-keep": { messages: 0, query: { fakeHandoff: "keep" } },
  "choice-after-message": {
    messages: 0,
    query: { fakeChoiceAfterMessage: "1" },
  },
  "quick-empty": { messages: 0, query: { fakeQuick: "empty" } },
  "quick-exchange": { messages: 0, query: { fakeQuick: "exchange" } },
  "quick-refused": { messages: 0, query: { fakeQuick: "refused" } },
  "quick-outdated": { messages: 0, query: { fakeQuick: "outdated" } },
  "quick-korean": { messages: 0, query: { fakeQuick: "korean" } },
  "quick-running": { messages: 0, query: { fakeQuick: "running" } },
  "update-ready": { messages: 0, query: { fakeUpdate: "ready" } },
  "update-downloading": { messages: 0, query: { fakeUpdate: "downloading" } },
  "update-server-behind": {
    messages: 0,
    query: { fakeUpdate: "server-behind" },
  },
  "update-several": { messages: 0, query: { fakeUpdate: "several" } },
  "update-devices": { messages: 0, query: { fakeUpdate: "devices" } },
  "update-waiting": { messages: 0, query: { fakeUpdate: "waiting" } },
  "media-size": { messages: 0, query: { fakeMediaSize: "large" } },
  "media-size-empty": { messages: 0, query: { fakeMediaSize: "empty" } },
  "media-size-error": { messages: 0, query: { fakeMediaSize: "error" } },
  home: {
    messages: 0,
    query: {
      fakeServer: "1",
      fakeTeam: "1",
      fakeDevices: "ready",
      fakeTodos: "ready",
    },
  },
  "usage-unknown": { messages: 0, query: { fakeUsage: "unknown" } },
  "usage-error": { messages: 0, query: { fakeUsage: "error" } },
  "usage-seats": { messages: 0, query: { fakeUsage: "seats" } },
  "usage-tokens-empty": { messages: 0, query: { fakeTokens: "empty" } },
  "usage-tokens-error": { messages: 0, query: { fakeTokens: "error" } },
  "usage-tokens-outdated": { messages: 0, query: { fakeTokens: "outdated" } },
  "usage-ring": { messages: 0, query: { fakeServer: "1", fakeUsage: "seats" } },
  "install-running": { messages: 0, query: { fakeServerInstall: "running" } },
  "install-failed": { messages: 0, query: { fakeServerInstall: "fail" } },
  "semantic-down": { messages: 0, query: { fakeSemantic: "down" } },
  long: { messages: 300 },
  older: { messages: 300, query: { fakeOlder: "1" } },
  "long-routines": { messages: 0, query: { fakeLongRoutines: "1" } },
  team: { messages: 0, query: { fakeTeam: "1" } },
  "team-draft": { messages: 0, query: { fakeTeam: "1", fakeTeamDraft: "1" } },
  "team-elicitation": {
    messages: 0,
    query: { fakeTeam: "1", fakeElicitation: "1" },
  },
  "team-elicitation-resolved": {
    messages: 0,
    query: { fakeTeam: "1", fakeElicitation: "resolved" },
  },
  "team-elicitation-expired": {
    messages: 0,
    query: { fakeTeam: "1", fakeElicitation: "expired" },
  },
  "team-paused": { messages: 0, query: { fakeTeam: "1", fakeTeamPaused: "1" } },
  "team-origin": { messages: 0, query: { fakeTeam: "1", fakeTeamOrigin: "1" } },
  "team-bot-mentions": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamBotMentions: "1" },
  },
  "team-workers": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamWorkers: "1" },
  },
  "team-crowd": { messages: 0, query: { fakeTeam: "crowd" } },
  "team-classify": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamClassify: "1" },
  },
  "team-queue": { messages: 0, query: { fakeTeam: "1", fakeQueue: "1" } },
  "team-models-mixed": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamModels: "mixed" },
  },
  "team-models-no-seats": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamModels: "no-seats" },
  },
  demo: { messages: 0, query: { fake: "demo" } },
  server: { messages: 0, query: { fakeServer: "1" } },
  "server-dsh-ready": {
    messages: 0,
    query: { fakeServer: "1", fakeDsh: "ready" },
  },
  "server-dsh-missing": {
    messages: 0,
    query: { fakeServer: "1", fakeDsh: "missing" },
  },
  "server-dsh-no-account": {
    messages: 0,
    query: { fakeServer: "1", fakeDsh: "no-account" },
  },
  "server-dsh-default": {
    messages: 0,
    query: { fakeServer: "1", fakeDsh: "default" },
  },
  "server-dsh-no-models": {
    messages: 0,
    query: { fakeServer: "1", fakeDsh: "no-models" },
  },
  "server-usage": {
    messages: 0,
    query: { fakeServer: "1", fakeUsage: "seats" },
  },
  "server-signed-out": {
    messages: 0,
    query: {
      fakeServer: "1",
      fakeServerModels: "signed-out",
      fakeUsage: "seats",
    },
  },
  "server-models-failed": {
    messages: 0,
    query: {
      fakeServer: "1",
      fakeServerModels: "failed",
      fakeUsage: "seats",
    },
  },
  "bot-model-tier": {
    messages: 0,
    query: { fakeServer: "1", fakeBotModel: "tier", fakeUsage: "seats" },
  },
  "bot-model-overrides": {
    messages: 0,
    query: { fakeServer: "1", fakeBotModel: "overrides", fakeUsage: "seats" },
  },
  "connect-refused": {
    messages: 0,
    query: { fakeConnectors: "registration-refused" },
  },
  "connect-empty": {
    messages: 0,
    query: { fakeConnectors: "empty" },
  },
  design: { messages: 0, query: { fakeDesign: "1" } },
  "import-design": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "ready" },
  },
  "server-settings": {
    messages: 0,
    query: { fakeServer: "1", fakeServerSettings: "1" },
  },
  "terminal-wait": {
    messages: 0,
    query: { fakeServer: "1", fakeTerminalWait: "1" },
  },
  "work-steps": { messages: 0, query: { fakeWork: "1" } },
  "exchange-live": { messages: 0, query: { fakeExchange: "live" } },
  "exchange-ending": { messages: 0, query: { fakeExchange: "ending" } },
  "usage-limit": { messages: 0, query: { fakeUsageLimit: "1" } },
  "memory-empty": { messages: 0, query: { fakeMemory: "empty" } },
  "memory-many": { messages: 0, query: { fakeMemory: "many" } },
  "memory-korean": { messages: 0, query: { fakeMemory: "korean" } },
  "memory-records": { messages: 0, query: { fakeMemoryRecords: "records" } },
  "memory-records-empty": {
    messages: 0,
    query: { fakeMemoryRecords: "empty", fakeMemory: "empty" },
  },
  "memory-records-many": {
    messages: 0,
    query: { fakeMemoryRecords: "many", fakeMemory: "many" },
  },
  "memory-records-team": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeTeam: "1",
      fakeTeamMemory: "eight",
      fakeTeamRouting: "eight",
    },
  },
  "memory-hub": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "full",
      fakeDevices: "ready",
    },
  },
  "memory-hub-attention": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "attention",
      fakeDevices: "ready",
    },
  },
  "memory-hub-partial": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "full",
      fakeMissingFeatures:
        "memory-source-kinds,memory-history,memory-agent-mcp",
      fakeDevices: "ready",
    },
  },
  "memory-overview": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "full",
      fakeDevices: "ready",
    },
  },
  "memory-overview-empty": {
    messages: 0,
    query: {
      fakeMemoryRecords: "empty",
      fakeMemoryManagement: "empty",
      fakeDevices: "ready",
    },
  },
  "memory-overview-conflict": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "save-conflict",
      fakeDevices: "ready",
    },
  },
  "memory-overview-error": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "save-invalid",
      fakeDevices: "ready",
    },
  },
  "memory-sources": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "full",
      fakeDevices: "ready",
    },
  },
  "memory-sources-empty": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "empty",
      fakeDevices: "ready",
    },
  },
  "memory-sources-add-laptop": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "full",
      fakeDevices: "ready",
    },
  },
  "memory-history": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "full",
      fakeDevices: "ready",
    },
  },
  "memory-history-empty": {
    messages: 0,
    query: {
      fakeMemoryRecords: "empty",
      fakeMemoryManagement: "empty",
      fakeDevices: "ready",
    },
  },
  "memory-history-failed": {
    messages: 0,
    query: {
      fakeMemoryRecords: "records",
      fakeMemoryManagement: "history-failed",
      fakeDevices: "ready",
    },
  },
  "memory-team-empty": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamMemory: "empty", fakeTeamRouting: "empty" },
  },
  "memory-team-eight": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamMemory: "eight", fakeTeamRouting: "eight" },
  },
  "memory-team-full": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamMemory: "full", fakeTeamRouting: "full" },
  },
  "team-memory-row": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamMemory: "eight", fakeTeamMemoryRow: "1" },
  },
  "team-routing-row": {
    messages: 0,
    query: { fakeTeam: "1", fakeTeamRouting: "eight", fakeTeamRoutingRow: "1" },
  },
  refused: { messages: 0, query: { fakeConnection: "refused" } },
  "pair-error": { messages: 0, query: { fakeConnection: "pair-error" } },
  "move-error": { messages: 0, query: { fakeConnection: "move-error" } },
  moved: { messages: 0, query: { fakeConnection: "moved" } },
  "moved-ssh": { messages: 0, query: { fakeConnection: "moved-ssh" } },
  devices: { messages: 0, query: { fakeServer: "1", fakeDevices: "ready" } },
  "devices-direct": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "ready", fakeConnection: "direct" },
  },
  "devices-relay": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "ready", fakeConnection: "relay" },
  },
  "devices-tailscale": {
    messages: 0,
    query: {
      fakeServer: "1",
      fakeDevices: "ready",
      fakeConnection: "tailscale",
    },
  },
  "devices-relay-limit": {
    messages: 0,
    query: { fakeConnection: "relay-limit" },
  },
  "import-conflict": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "ready", fakeImport: "conflict" },
  },
  "devices-blocked": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "blocked" },
  },
  "devices-moving": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "moving" },
  },
  "devices-reconnect-failed": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "reconnect-failed" },
  },
  "devices-moved": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "moved" },
  },
  "devices-moved-far": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "moved-far" },
  },
  "devices-computer": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "computer" },
  },
  "devices-computer-ready": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "computer-ready" },
  },
  "devices-merged": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "merged" },
  },
  "devices-app-only": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "app-only" },
  },
  "devices-cua-warning": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "cua-warning" },
  },
  "devices-unmerged": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "unmerged" },
  },
  "devices-pair-key": {
    messages: 0,
    query: { fakeServer: "1", fakeDevices: "pair-key" },
  },
  imported: { messages: 0, query: { fakeImported: "1" } },
  "signin-preparing": { messages: 0, query: { fakeSignIn: "preparing" } },
  "signin-device-code": { messages: 0, query: { fakeSignIn: "device-code" } },
  "signin-check-timeout": {
    messages: 0,
    query: { fakeSignIn: "check-timeout" },
  },
  "signin-codex-failed": { messages: 0, query: { fakeSignIn: "codex-failed" } },
  "signin-chatgpt-failed": {
    messages: 0,
    query: { fakeSignIn: "chatgpt-failed" },
  },
  "signin-chatgpt-plan": { messages: 0, query: { fakeSignIn: "chatgpt-plan" } },
  "signin-not-installed": {
    messages: 0,
    query: { fakeSignIn: "not-installed" },
  },
  "signin-install-failed": {
    messages: 0,
    query: { fakeSignIn: "install-failed" },
  },
  "codex-only": { messages: 0, query: { fakeSubscriptions: "codex-only" } },
  "chatgpt-single": {
    messages: 0,
    query: { fakeSubscriptions: "chatgpt-single" },
  },
  "antigravity-two": {
    messages: 0,
    query: { fakeSubscriptions: "antigravity-two" },
  },
  "first-run": {
    messages: 0,
    empty: true,
    query: {
      fakeEmpty: "1",
      fakeConnection: "connected",
      fakeSubscriptions: "empty",
    },
  },
  "first-run-offline": {
    messages: 0,
    empty: true,
    query: {
      fakeEmpty: "1",
      fakeConnection: "off",
      fakeSubscriptions: "empty",
    },
  },
  "get-started-offers": {
    messages: 0,
    empty: true,
    query: {
      fakeEmpty: "1",
      fakeConnection: "connected",
      fakeSubscriptions: "empty",
      fakeFirstRun: "1",
    },
  },
  "place-checking": {
    messages: 0,
    empty: true,
    query: {
      fakeEmpty: "1",
      fakeConnection: "off",
      fakeSubscriptions: "empty",
      fakePlace: "checking",
    },
  },
  "place-failed": {
    messages: 0,
    empty: true,
    query: {
      fakeEmpty: "1",
      fakeConnection: "off",
      fakeSubscriptions: "empty",
      fakePlace: "fail",
    },
  },
  ...Object.fromEntries(
    [
      ["mac-setup-working", "copying", "off"],
      ["mac-setup-waiting", "waiting", "off"],
      ["mac-setup-failed", "failed", "off"],
      ["mac-setup-ready", "ready", "connected"],
      ["mac-setup-off", "off", "off"],
    ].map(([name, fakeMacServer, fakeConnection]) => [
      name,
      {
        messages: 0,
        empty: true,
        query: {
          fakeEmpty: "1",
          fakeConnection,
          fakeSubscriptions: "empty",
          fakeMacServer,
        },
      },
    ]),
  ),
  ...Object.fromEntries(
    [
      ["devices-mac", "joined", "linked"],
      ["devices-mac-missing", "joined", "missing"],
      ["devices-mac-not-on-path", "joined", "not-on-path"],
      ["devices-mac-shadowed", "joined", "shadowed"],
      ["devices-mac-foreign", "joined", "foreign"],
      ["devices-mac-failed", "failed", "linked"],
      ["devices-mac-mismatch", "mismatch", "linked"],
      ["devices-mac-off", "off", "linked"],
    ].map(([name, fakeMacServer, fakeMacCli]) => [
      name,
      {
        messages: 0,
        query: {
          fakeServer: "1",
          fakeDevices: "merged",
          fakeMacServer,
          fakeMacCli,
        },
      },
    ]),
  ),
  "first-run-bot": {
    messages: 0,
    empty: true,
    query: { fakeEmpty: "1", fakeConnection: "connected" },
  },
  "first-run-chat": {
    messages: 0,
    empty: true,
    query: { fakeEmpty: "1", fakeConnection: "connected" },
  },
  "first-run-extras": {
    messages: 0,
    empty: true,
    query: {
      fakeEmpty: "1",
      fakeConnection: "connected",
      fakeConnectors: "empty",
      fakeWebSearch: "empty",
      fakeTypesafe: "none",
    },
  },
};

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = {
    skipBuild: false,
    only: null,
    sizes: null,
    themes: null,
    langs: null,
    out: path.join(root, ".ui-audit", "latest"),
    baseline: null,
    list: false,
    readme: false,
  };
  const csv = (value, name) => {
    if (!value) throw new Error(`${name} needs a value`);
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--readme") options.readme = true;
    else if (arg === "--only") options.only = csv(argv[++at], arg);
    else if (arg === "--sizes") options.sizes = csv(argv[++at], arg);
    else if (arg === "--themes") options.themes = csv(argv[++at], arg);
    else if (arg === "--langs") options.langs = csv(argv[++at], arg);
    else if (arg === "--out") options.out = path.resolve(argv[++at] ?? "");
    else if (arg === "--baseline")
      options.baseline = path.resolve(argv[++at] ?? "");
    else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

export function selectMatrix(options) {
  if (options.readme)
    return {
      states: STATES.filter((state) => SHOTS[state.id]),
      sizes: [SHOT_SIZE],
      themes: THEMES,
      langs: ["en"],
    };
  const pick = (all, wanted, key, name) => {
    if (!wanted) return all;
    const known = new Set(all.map((item) => (key ? item[key] : item)));
    const unknown = wanted.filter((item) => !known.has(item));
    if (unknown.length)
      throw new Error(`unknown ${name}: ${unknown.join(", ")}`);
    return all.filter((item) => wanted.includes(key ? item[key] : item));
  };
  return {
    states: pick(STATES, options.only, "id", "state"),
    sizes: options.sizes
      ? pick([...SIZES, ...DESKTOP_SIZES], options.sizes, "id", "size")
      : SIZES,
    themes: pick(THEMES, options.themes, null, "theme"),
    langs: pick(LANGS, options.langs, null, "language"),
  };
}

export function shotName(scenario, state, size, theme, lang = "en") {
  const suffix = lang === "en" ? "" : `__${lang}`;
  return `${scenario}__${state}__${size}__${theme}${suffix}.png`;
}

export function setLanguage(lang) {
  localStorage.setItem("maru.language", lang);
  window.dispatchEvent(
    new StorageEvent("storage", { key: "maru.language", newValue: lang }),
  );
  return document.documentElement.lang;
}

export const PAGE_INIT = `
  window.__uiAudit = { errors: [] };
  addEventListener("error", (event) => {
    window.__uiAudit.errors.push("uncaught: " + (event.message || event.error));
  });
  addEventListener("unhandledrejection", (event) => {
    window.__uiAudit.errors.push("unhandled rejection: " + String(event.reason));
  });
  const original = console.error.bind(console);
  console.error = (...args) => {
    window.__uiAudit.errors.push("console.error: " + args.map(String).join(" ").slice(0, 300));
    original(...args);
  };
  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}";
    document.head.appendChild(style);
  });
`;

export async function enterState(action, arg, mac) {
  const assertRoundScrollButton = (button) => {
    const style = getComputedStyle(button);
    const width = parseFloat(style.width);
    const height = parseFloat(style.height);
    if (!(width > 0) || Math.abs(width - height) > 1) {
      throw new Error(
        `scroll to bottom is ${style.width} by ${style.height}, expected a circle`,
      );
    }
    const radius = parseFloat(style.borderTopLeftRadius || style.borderRadius);
    if (!(radius >= width / 2)) {
      throw new Error(
        `scroll to bottom radius is ${style.borderRadius}, expected a circle`,
      );
    }
    const bar = button.closest(".scroll-to-bottom-bar");
    const barStyle = bar ? getComputedStyle(bar) : null;
    if (!barStyle || barStyle.position !== "absolute") {
      throw new Error("scroll to bottom is not an overlay");
    }
    const background = barStyle.backgroundColor || "";
    if (
      background &&
      background !== "transparent" &&
      background !== "rgba(0, 0, 0, 0)"
    ) {
      throw new Error(`scroll to bottom bar has a background: ${background}`);
    }
    const label = (button.textContent || "").replace(/\s+/g, " ").trim();
    if (/new message/i.test(label)) {
      throw new Error(`scroll to bottom shows a text label: ${label}`);
    }
  };
  const openConversationArtifacts = async () => {
    const direct = document.querySelector("button[aria-label='Artifacts']");
    if (direct) {
      direct.click();
      return;
    }
    const menu = await wait(
      () => document.querySelector("button[aria-label='Conversation menu']"),
      "Conversation menu",
    );
    menu.focus();
    menu.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: "mouse",
      }),
    );
    const item = await wait(
      () =>
        [...document.querySelectorAll("[role='menuitem']")].find(
          (el) => (el.textContent || "").trim() === "Artifacts",
        ),
      "Artifacts menu item",
    );
    item.click();
  };
  const chatHasNoHeader = () =>
    document.querySelector(
      ".workspace-pane[data-kind='chat'] > .pane-header",
    ) === null;
  const wait = (test, label, ms = 5000) =>
    new Promise((resolve, reject) => {
      const deadline = performance.now() + ms;
      const tick = () => {
        const found = test();
        if (found) return resolve(found);
        if (performance.now() > deadline)
          return reject(new Error(`timed out waiting for ${label}`));
        setTimeout(tick, 20);
      };
      tick();
    });
  const openBotInfoDialog = async (name) => {
    const bot = [...document.querySelectorAll(".sidebar button")].find(
      (button) => (button.getAttribute("aria-label") || "").startsWith(name),
    );
    if (!bot) throw new Error(`no sidebar button matching ${name}`);
    bot.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 24,
        clientY: 24,
      }),
    );
    const item = await wait(
      () =>
        [...document.querySelectorAll("[role='menuitem']")].find(
          (el) => el.textContent.trim() === "Bot info",
        ),
      "Bot info menu item",
    );
    item.click();
  };
  const chord = (key, code, altKey = false) =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        code,
        bubbles: true,
        metaKey: mac,
        ctrlKey: !mac,
        altKey,
      }),
    );
  const settleDialog = () =>
    wait(() => document.querySelector("[role='dialog']"), "a dialog").then(
      () => true,
    );
  if (action === "callback-page") {
    const dark = document.documentElement.dataset.theme === "dark";
    const themed = (html) =>
      html.replace(
        "@media (prefers-color-scheme:dark){",
        dark ? "@media all{" : "@media not all{",
      );
    const frame = document.createElement("iframe");
    frame.title = "sign-in callback page";
    frame.style.cssText =
      "position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:2147483647;background:transparent";
    const show = (lang) =>
      new Promise((resolve) => {
        frame.addEventListener("load", () => resolve(true), { once: true });
        frame.srcdoc = themed(arg[lang] ?? arg.en);
      });
    addEventListener("storage", (event) => {
      if (event.key === "maru.language") void show(event.newValue || "en");
    });
    document.body.appendChild(frame);
    return show(localStorage.getItem("maru.language") || "en");
  }
  if (action === "bot") {
    chord(String(arg), `Digit${arg}`, true);
    return wait(() => document.querySelector(".composer-input"), "composer");
  }
  if (action === "queue" || action === "queue-edit") {
    chord(String(arg), `Digit${arg}`, true);
    await wait(
      () => document.querySelectorAll(".message-queue-item").length === 3,
      "three queued messages",
    );
    if (action === "queue") return true;
    document
      .querySelector("button[aria-label='Edit queued message 2']")
      .click();
    return wait(
      () => document.querySelector(".message-queue-text[data-editing]"),
      "queued message in edit mode",
    ).then(() => true);
  }
  if (action === "history-loaded") {
    const scroller = await wait(
      () => document.querySelector(".thread-scroll"),
      "thread scroller",
    );
    await wait(
      () => document.querySelectorAll(".message").length > 0,
      "thread rows",
    );
    scroller.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -120, clientY: 300, bubbles: true }),
    );
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    await wait(
      () =>
        document.querySelectorAll(".message").length > 100 &&
        !document.querySelector(".history-older"),
      "older page loaded and loading row gone",
    );
    return true;
  }
  if (action === "bot-image") {
    chord(String(arg), `Digit${arg}`, true);
    await wait(() => {
      const imgs = [
        ...document.querySelectorAll(
          ".message[data-role='assistant'] .message-images img",
        ),
      ];
      return imgs.length > 0 &&
        imgs.every((img) => img.complete && img.naturalWidth > 0)
        ? true
        : null;
    }, `bot ${arg} message images`);
    return true;
  }
  if (action === "image-group-viewer") {
    const asked = {
      first: ["group-1.png", "1 / 4"],
      middle: ["group-2.png", "2 / 4"],
      last: ["group-4.png", "4 / 4"],
    }[arg];
    if (!asked) throw new Error(`unknown image-group-viewer position ${arg}`);
    const [name, position] = asked;
    const thumb = await wait(() => {
      const button = document.querySelector(
        `.message-images button[aria-label='Open ${name}']`,
      );
      const img = button?.querySelector("img");
      return button && img && img.complete && img.naturalWidth > 0
        ? button
        : null;
    }, `thumbnail ${name}`);
    thumb.click();
    await wait(() => {
      const img = document.querySelector(".lightbox img.lightbox-image");
      const count = document.querySelector(".lightbox-count");
      return img &&
        img.complete &&
        img.naturalWidth > 0 &&
        count?.textContent === position
        ? img
        : null;
    }, `lightbox at ${position}`);
    return true;
  }
  if (action === "image-viewer") {
    chord("4", "Digit4", true);
    const thumb = await wait(() => {
      const button = document.querySelector(
        ".message[data-role='assistant'] .message-images button[aria-label='Open layout-annotated.png']",
      );
      const img = button?.querySelector("img");
      return button && img && img.complete && img.naturalWidth > 0
        ? button
        : null;
    }, "bot 4 assistant image thumbnail");
    thumb.click();
    const img = await wait(() => {
      const el = document.querySelector(".lightbox img.lightbox-image");
      return el && el.complete && el.naturalWidth > 0 ? el : null;
    }, "lightbox image");
    if (arg === "zoomed") {
      const rect = img.getBoundingClientRect();
      img.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      );
      await wait(
        () =>
          document.querySelector(
            ".lightbox img.lightbox-image[data-zoomed='true']",
          ),
        "zoomed lightbox image",
      );
    } else if (arg === "menu") {
      const rect = img.getBoundingClientRect();
      img.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width * 0.4,
          clientY: rect.top + rect.height * 0.2,
        }),
      );
      await wait(
        () => document.querySelector(".lightbox-menu[role='menu']"),
        "lightbox context menu",
      );
    } else if (arg !== "fit") {
      throw new Error(`unknown image-viewer mode ${arg}`);
    }
    return true;
  }
  if (action === "long-tab") {
    const pick = async (label) => {
      chord("t", "KeyT");
      const option = await wait(
        () =>
          [...document.querySelectorAll(".pane-new-option")].find((button) =>
            button.textContent.includes(label),
          ),
        `new tab ${label}`,
      );
      option.click();
    };
    await pick("New terminal");
    await wait(
      () => document.querySelector("[role='tab'][data-kind='terminal']"),
      "terminal tab",
    );
    await pick("Open URL");
    const address = await wait(
      () => document.querySelector(".browser-view-address"),
      "browser address",
    );
    const host = "quarterly-budget-review.north-campus-library.example.com";
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(address, `https://${host}/`);
    address.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    address.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    return wait(() => {
      const titles = [...document.querySelectorAll(".workspace-tab-title")].map(
        (el) => el.textContent || "",
      );
      return (
        titles.some((title) => title.includes("quarterly-budget-review")) &&
        chatHasNoHeader()
      );
    }, "a long browser tab beside the fixed chat");
  }
  if (action === "tabs") {
    const pick = async (label) => {
      chord("t", "KeyT");
      const option = await wait(
        () =>
          [...document.querySelectorAll(".pane-new-option")].find((button) =>
            button.textContent.includes(label),
          ),
        `new tab ${label}`,
      );
      option.click();
    };
    await pick("New terminal");
    await wait(
      () => document.querySelector("[role='tab'][data-kind='terminal']"),
      "terminal tab",
    );
    await pick("Open URL");
    await wait(
      () => document.querySelector(".browser-view-address"),
      "browser address",
    );
    document.querySelector(".workspace-tab-new")?.click();
    return wait(
      () =>
        document.querySelectorAll("[role='tablist'] [role='tab'][data-tab-id]")
          .length >= 3 &&
        Boolean(document.querySelector(".pane-header-merged")) &&
        chatHasNoHeader(),
      "three tabs with the merged header and no chat header",
    );
  }
  if (action === "pane-zoomed") {
    const field = await wait(
      () =>
        document.querySelector(
          ".workspace-slot textarea, .workspace-slot [contenteditable]",
        ),
      "a field in the chat pane",
    );
    field.focus();
    for (let step = 0; step < 3; step += 1)
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "=",
          code: "Equal",
          bubbles: true,
          metaKey: mac,
          ctrlKey: !mac,
          shiftKey: !mac,
        }),
      );
    return wait(
      () =>
        [...document.querySelectorAll(".workspace-pane-body")].some(
          (body) => body.style.zoom === "1.3",
        ),
      "the chat pane at 130%",
    );
  }
  if (action === "terminal-maximized") {
    await enterState("terminal-tab", undefined, mac);
    const maximize = await wait(
      () =>
        document.querySelector(
          ".workspace-tabs .pane-header-merged button[aria-label^='Maximize pane']",
        ),
      "a terminal tab with Maximize pane",
    );
    maximize.click();
    return wait(() => {
      const workspace = document
        .querySelector(".workspace")
        ?.getBoundingClientRect();
      const group = document.querySelector(".workspace-tabs[data-maximized]");
      const strip = group
        ?.querySelector(".workspace-tab-strip")
        ?.getBoundingClientRect();
      const box = group?.getBoundingClientRect();
      if (!workspace || !box || !strip) return false;
      const fills =
        Math.abs(box.width - workspace.width) < 2 &&
        Math.abs(box.height - workspace.height) < 2;
      return (
        fills &&
        strip.height > 0 &&
        Boolean(group.querySelector("button[aria-label^='Restore pane']"))
      );
    }, "the maximized terminal group fills the workspace and keeps Restore pane");
  }
  if (action === "saved-tabs-open") {
    await wait(
      () =>
        document.querySelector(".workspace[data-side-collapsed='true']") &&
        document.querySelector(".assistant[data-rail='closed']"),
      "collapsed launch with saved tabs",
    );
    chord("1", "Digit1");
    await wait(
      () =>
        document.querySelectorAll("[role='tablist'] [role='tab'][data-tab-id]")
          .length >= 2 &&
        document.querySelector(".workspace:not([data-side-collapsed])") &&
        document.querySelector(".assistant[data-rail='closed']"),
      "expanded restored tabs",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "terminal-tab") {
    chord("t", "KeyT");
    const option = await wait(
      () =>
        [...document.querySelectorAll(".pane-new-option")].find((button) =>
          button.textContent.includes("New terminal"),
        ),
      "new tab terminal option",
    );
    option.click();
    return wait(
      () =>
        Boolean(
          document.querySelector(
            "[role='tablist'] [role='tab'][data-kind='terminal']",
          ),
        ) &&
        Boolean(document.querySelector(".pane-header-merged")) &&
        chatHasNoHeader(),
      "single terminal tab with tab strip and no chat header",
    );
  }
  if (action === "terminal-ended" || action === "terminal-ended-maximized") {
    const before = await window.classify.runs.list();
    const existing = new Set(before.terminals.map((terminal) => terminal.key));
    await enterState("terminal-tab", undefined, mac);
    if (action === "terminal-ended-maximized") {
      const maximize = await wait(
        () =>
          document.querySelector(
            ".workspace-tabs .pane-header-merged button[aria-label^='Maximize pane']",
          ),
        "a terminal tab with Maximize pane",
      );
      maximize.click();
      await wait(
        () => document.querySelector(".workspace-tabs[data-maximized]"),
        "the maximized terminal group",
      );
    }
    await wait(() => {
      const state = document.querySelector(
        ".workspace-tabs .pane-header-state",
      );
      return state && state.textContent === "Live";
    }, "a live terminal");
    const listing = await window.classify.runs.list();
    const terminal = listing.terminals.find(
      (candidate) => !existing.has(candidate.key),
    );
    if (!terminal) throw new Error("the new terminal was not listed");
    const command =
      "i=1; while [ $i -le 220 ]; do if [ $i -eq 210 ]; then printf 'long %0500d\\n' 0; else printf '%04d\\n' \"$i\"; fi; i=$((i+1)); done; exit";
    window.classify.runs.input(terminal.key, command + "\r");
    return wait(
      () => {
        const output = document.querySelector(".pane-terminal-output");
        return Boolean(output && output.textContent.includes("0220"));
      },
      "the ended terminal with its last output",
      10000,
    );
  }
  if (action === "update-restart") {
    return wait(
      () => document.querySelector("button.sidebar-footer-update"),
      "update button",
    ).then((button) => {
      button.click();
      return wait(
        () => document.querySelector(".sidebar-footer-update[aria-busy='true']"),
        "update in progress",
      ).then(() => true);
    });
  }
  if (action === "collapse-sidebar") {
    return wait(
      () => document.querySelector(".titlebar-start > button:first-child"),
      "sidebar toggle",
    ).then((button) => {
      button.click();
      return wait(
        () =>
          Boolean(
            document.querySelector('.sidebar[data-roster-layout="rail"]'),
          ),
        "collapsed sidebar",
      );
    });
  }
  if (action === "click") {
    return wait(() => document.querySelector(arg), arg).then((button) => {
      button.click();
      return settleDialog();
    });
  }
  if (action === "call-other-chat") {
    const row = await wait(
      () => document.querySelector(".sidebar button[data-bot-id='research']"),
      "Research bot row",
    );
    row.click();
    await wait(
      () =>
        row.getAttribute("aria-pressed") === "true" &&
        document.querySelector(".sidebar-call") &&
        document.querySelector(".call-card") &&
        document.querySelector(".composer .call-bar"),
      "call running in another chat",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "call-mode-menu") {
    const trigger = await wait(
      () => document.querySelector(".call-mode-menu-trigger"),
      "call mode menu trigger",
    );
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    return wait(
      () => {
        const menu = document.querySelector(".call-mode-menu");
        const item = menu?.querySelector(".call-mode-item");
        return menu &&
          item &&
          item.getAttribute("data-duplex-status") !== "loading"
          ? menu
          : null;
      },
      "call mode menu status",
    ).then(() => true);
  }
  if (action === "call-team") {
    const button = await wait(
      () => document.querySelector("button[aria-label^='Launch desk']"),
      "Launch desk team",
    );
    button.click();
    if (arg === "recap") {
      await wait(
        () =>
          document.querySelector(".voice-recap") &&
          document.querySelector(".voice-recap-team"),
        "team call recap in Launch desk",
      );
    } else {
      await wait(
        () => {
          const text = document.querySelector(".thread-scroll")?.textContent || "";
          return text.includes("Kickoff is Friday") &&
            document.querySelector(".call-card .call-card-team") &&
            document.querySelector(".call-bar .call-bar-team") &&
            document.querySelector(".sidebar-call")
            ? true
            : null;
        },
        "team call running in Launch desk",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "account-menu") {
    const trigger = await wait(
      () => document.querySelector(".user-chip"),
      "account chip",
    );
    trigger.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: "mouse",
      }),
    );
    await wait(
      () => document.querySelector(".sidebar-account-menu"),
      "account menu",
    );
    return true;
  }
  if (action === "demo-approval") {
    await wait(
      () => document.querySelector(".thread-scroll .draft-card"),
      "approval card",
    );
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        ?.click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "demo-team") {
    const button = await wait(() => document.querySelector(arg), arg);
    button.click();
    await wait(() => {
      const text = document.querySelector(".thread-scroll")?.textContent || "";
      return text.includes("Both are back.") ? true : null;
    }, "demo team transcript");
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "team-workers") {
    await enterState(
      "team",
      "button[aria-label^='Design review']",
      mac,
    );
    await wait(
      () => document.querySelector(".worker-dock .worker-row .avatar"),
      "team worker dock with owner avatars",
    );
    const summary = await wait(
      () => document.querySelector(".worker-dock .worker-dock-summary"),
      "team finished worker summary",
    );
    summary.click();
    await wait(
      () => document.querySelector(".worker-pane .worker-member-filters"),
      "team workers pane with member filter chips",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "team") {
    return wait(() => document.querySelector(arg), arg).then((button) => {
      button.click();
      return wait(() => {
        const text =
          document.querySelector(".thread-scroll")?.textContent || "";
        return text.includes("Please review the layout.") &&
          text.includes("Both themes clear 4.5:1") &&
          !text.includes("[Classify group:") &&
          !text.includes("[Maru group:")
          ? true
          : null;
      }, "team transcript");
    });
  }
  if (action === "team-info-rail") {
    const row = await wait(
      () =>
        document.querySelector("button[aria-label^='Release desk']"),
      "Release desk team",
    );
    row.click();
    const chip = await wait(
      () =>
        document.querySelector(
          ".titlebar button.context-chip[aria-controls='team-info-rail']",
        ),
      "team settings chip",
    );
    chip.click();
    const rail = await wait(() => {
      const rail = document.querySelector("#team-info-rail");
      if (!rail) return null;
      const name = rail
        .querySelector("#team-info-rail-name")
        ?.textContent?.trim();
      return name === "Release desk" ? rail : null;
    }, "team settings rail");
    if (arg === "memory") {
      const tab = rail.querySelectorAll('[role="tab"]')[2];
      tab.focus();
      await wait(
        () =>
          tab.getAttribute("aria-selected") === "true" &&
          rail.querySelector("[role='tabpanel']:not([hidden]) .team-memory"),
        "team memory tab",
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    if (arg === "edit") {
      const edit = await wait(
        () => rail.querySelector("header button[aria-label='Edit team']"),
        "team edit button",
      );
      edit.click();
      await wait(
        () => document.querySelector(".team-dialog"),
        "team edit dialog",
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    if (
      arg === "models" ||
      arg === "models-picker" ||
      arg === "models-apply-confirm"
    ) {
      const tab = rail.querySelectorAll('[role="tab"]')[1];
      tab.focus();
      await wait(
        () =>
          tab.getAttribute("aria-selected") === "true" &&
          rail.querySelector(
            "[role='tabpanel']:not([hidden]) .team-info-member-model",
          ),
        "team models tab",
      );
      if (arg === "models") {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        return true;
      }
      if (arg === "models-picker") {
        const trigger = await wait(
          () =>
            rail.querySelector(
              "[role='tabpanel']:not([hidden]) [role='group'] button.control-chip[aria-label^='Model and effort:']",
            ),
          "first member model trigger",
        );
        trigger.focus();
        trigger.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerType: "mouse",
          }),
        );
        await wait(
          () =>
            document.querySelector("[role='menu'] .model-picker-scope-pills"),
          "member model picker with scope pills",
        );
        return true;
      }
      const apply = await wait(() => {
        const button = rail.querySelector(
          ".team-info-models-apply button.text-button[data-variant='primary']",
        );
        return button && !button.disabled ? button : null;
      }, "Apply to all members button");
      apply.focus();
      apply.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerType: "mouse",
        }),
      );
      await wait(
        () => document.querySelector("[role='menu'] .model-picker-choices"),
        "Apply to all members picker",
      );
      const model = await wait(
        () =>
          document.querySelector(
            "[role='menu'] .model-picker-choices [role='menuitemradio']:not([data-disabled])",
          ),
        "first member model choice",
      );
      model.click();
      await wait(
        () => document.querySelector(".confirm-dialog"),
        "Apply to all members confirm dialog",
      );
      return true;
    }
    return wait(
      () =>
        rail.querySelector(".team-info-members .team-member-row") ? true : null,
      "team settings rail",
    );
  }
  if (action === "team-queue") {
    const button = await wait(
      () => document.querySelector("button[aria-label^='Desk']"),
      "Desk team",
    );
    button.click();
    return wait(
      () =>
        document.querySelector(".message-queue-item[data-waiting]") &&
        document
          .querySelector(".thread-scroll")
          ?.textContent.includes("check the contrast numbers too"),
      "waiting team delivery with its post in the thread",
    ).then(() => true);
  }
  if (action === "team-seat") {
    const button = await wait(
      () =>
        document.querySelector("button[aria-label^='Release desk']"),
      "Release desk team",
    );
    button.click();
    return wait(() => {
      const text = document.querySelector(".thread-scroll")?.textContent || "";
      return text.includes("Which PR should go first?") &&
        text.includes("The page builds.") &&
        document
          .querySelector(".composer-dock .approval-dock")
          ?.textContent?.includes("npm run build:launch-page")
        ? true
        : null;
    }, "team seat thread with an approval and an ask card");
  }
  if (action === "team-seat-elicitation") {
    const button = await wait(
      () =>
        document.querySelector("button[aria-label^='Release desk']"),
      "Release desk team",
    );
    button.click();
    return wait(() => {
      const dock = document.querySelector(
        ".composer-dock .elicitation-dock",
      );
      if (!dock) return null;
      const text = dock.textContent || "";
      if (arg === "resolved") return text.includes("Accepted") ? true : null;
      if (arg === "expired") return text.includes("Expired") ? true : null;
      const approval = document.querySelector(
        ".composer-dock .approval-dock",
      );
      const afterApproval =
        approval !== null &&
        (approval.compareDocumentPosition(dock) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0;
      return afterApproval &&
        text.includes("Reply text") &&
        text.includes("Extra replies") &&
        text.includes("Google Drive asks you to confirm this reply.")
        ? true
        : null;
    }, `team seat thread with an elicitation ${arg || "form"} card`);
  }
  if (action === "team-bot-mentions") {
    const button = await wait(
      () =>
        document.querySelector("button[aria-label='Design review']"),
      "Design review team",
    );
    button.click();
    return wait(() => {
      const root = document.querySelector(".thread-scroll");
      if (!root) return null;
      const addressees = [
        ...root.querySelectorAll(".message-addressee .mention-chip"),
      ].map((chip) => [
        chip.textContent?.trim(),
        chip.getAttribute("data-agent-id"),
      ]);
      const text = root.textContent || "";
      const existing = [...root.querySelectorAll(".message")].find((message) =>
        (message.textContent || "").includes("I tightened the intro."),
      );
      return addressees.length === 2 &&
        addressees[0]?.[0] === "@Writing" &&
        addressees[0]?.[1] === "writing" &&
        addressees[1]?.[0] === "@Research" &&
        addressees[1]?.[1] === "research" &&
        text.includes("Can you check the launch note length?") &&
        text.includes("Writing, please confirm the final page count.") &&
        existing?.querySelector(".message-addressee") === null &&
        existing?.querySelector(".markdown .mention-chip")?.textContent ===
          "@Research"
        ? true
        : null;
    }, "team bot-to-bot messages with recipient mentions");
  }
  if (action === "team-tagged") {
    const button = await wait(
      () => document.querySelector("button[aria-label^='Launch desk']"),
      "Launch desk team",
    );
    button.click();
    return wait(() => {
      const text = document.querySelector(".thread-scroll")?.textContent || "";
      return text.includes("what moved in short-form video last week?") &&
        text.includes("Lead with a 30-second vertical explainer.") &&
        text.split("which short-form format should lead the launch?").length ===
          2 &&
        document.querySelector(".team-route") === null
        ? true
        : null;
    }, "tagged team thread");
  }
  if (action === "team-reroute-menu") {
    await enterState("team-tagged", undefined, mac);
    const post = await wait(
      () =>
        [
          ...document.querySelectorAll(
            ".thread-scroll .message[data-role='user']",
          ),
        ].find((el) =>
          (el.textContent || "").includes(
            arg === "leader"
              ? "Kickoff is Friday. What is still open?"
              : "which short-form format should lead the launch?",
          ),
        ),
      "team post",
    );
    const postRect = post.getBoundingClientRect();
    post.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(postRect.left + Math.min(postRect.width / 2, 120)),
        clientY: Math.round(postRect.top + Math.min(postRect.height / 2, 32)),
      }),
    );
    const sub = await wait(
      () =>
        [...document.querySelectorAll("[role='menuitem']")].find((item) => {
          const text = (item.textContent || "").trim();
          return (
            text.includes("Let another bot answer") ||
            text.includes("다른 봇에게 답변 맡기기")
          );
        }),
      "Let another bot answer item",
    );
    sub.focus();
    sub.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    const member = arg === "leader" ? "Trends" : "Chief of Staff";
    await wait(
      () =>
        [...document.querySelectorAll("[role='menuitem']")].find((item) =>
          (item.textContent || "").includes(member),
        ),
      `${member} reroute item`,
    );
    if (arg === "leader") {
      await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find((item) => {
            const text = item.textContent || "";
            return (
              text.includes("Jev routing is off") ||
              text.includes("Jev 라우팅 꺼짐")
            );
          }),
        "Jev routing hint item",
      );
    }
    return true;
  }
  if (action === "team-answered") {
    const button = await wait(
      () => document.querySelector(".sidebar button[aria-label^='Trends']"),
      "Trends bot",
    );
    button.click();
    return wait(() => {
      const thread = document.querySelector(".thread-scroll");
      if (!thread) return null;
      const text = thread.textContent || "";
      return thread.querySelectorAll("[data-team-answer]").length === 1 &&
        text.includes("Answered in Launch desk") &&
        text.includes("Move my Monday digest to 8 AM.") &&
        !text.includes("which short-form format should lead the launch?") &&
        !text.includes("Lead with a 30-second vertical explainer.")
        ? true
        : null;
    }, "answered-in-team line");
  }
  if (action === "team-answered-for") {
    const button = await wait(
      () => document.querySelector(".sidebar button[aria-label^='Projects']"),
      "Projects bot",
    );
    button.click();
    return wait(() => {
      const thread = document.querySelector(".thread-scroll");
      if (!thread) return null;
      const text = thread.textContent || "";
      return thread.querySelectorAll("[data-team-answer]").length === 1 &&
        text.includes("Answered for Launch desk") &&
        !text.includes("Projects pulled the launch chart.")
        ? true
        : null;
    }, "answered-for-team line");
  }
  if (action === "team-bot-answer") {
    const button = await wait(
      () => document.querySelector("button[aria-label^='Launch desk']"),
      "Launch desk team",
    );
    button.click();
    return wait(() => {
      const thread = document.querySelector(".thread-scroll");
      if (!thread) return null;
      const text = thread.textContent || "";
      const speakers = [
        ...thread.querySelectorAll(
          ".message[data-role='assistant'] .message-speaker-name",
        ),
      ].map((node) => node.textContent?.trim());
      return text.split("Projects pulled the launch chart.").length === 2 &&
        speakers.includes("Projects")
        ? true
        : null;
    }, "team thread bot answer");
  }
  if (action === "palette") {
    const search = document.querySelector(
      ".titlebar button[aria-label^='Search']",
    );
    if (search) search.click();
    else chord("k", "KeyK");
    return wait(() => document.querySelector(".palette"), "palette").then(
      () => true,
    );
  }
  if (action === "feedback") {
    await enterState("palette", undefined, mac);
    const input = await wait(
      () => document.querySelector(".palette-input"),
      "palette",
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (setter) setter.call(input, "feedback");
    else input.value = "feedback";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const option = await wait(
      () => document.getElementById("palette-action:open:feedback"),
      "Send feedback",
    );
    option.click();
    const dialog = await wait(
      () => document.querySelector(".feedback-dialog"),
      "feedback dialog",
    );
    if (arg !== "preview") return true;
    dialog.querySelector(".feedback-preview-toggle")?.click();
    return wait(
      () =>
        document.querySelector(".feedback-preview-shot") &&
        document.querySelectorAll(".feedback-preview-log").length === 3
          ? true
          : null,
      "feedback preview",
    );
  }
  if (action === "help") {
    await enterState("palette", undefined, mac);
    const input = await wait(
      () => document.querySelector(".palette-input"),
      "palette",
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    const query = arg === "shortcuts" ? "keyboard shortcuts" : "changes";
    if (setter) setter.call(input, query);
    else input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const option = await wait(
      () => document.getElementById(`palette-action:open:${arg}`),
      "help action",
    );
    option.click();
    return wait(
      () => document.querySelector(".help-dialog"),
      "help dialog",
    ).then(() => true);
  }
  if (action === "palette-messages") {
    await enterState("palette", undefined, mac);
    const input = await wait(
      () => document.querySelector(".palette-input"),
      "palette",
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (setter) setter.call(input, "proposal draft");
    else input.value = "proposal draft";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return wait(
      () =>
        document.querySelector(
          ".palette [role='group'][aria-label='Messages'] [role='option']",
        ),
      "message hits",
    ).then(() => true);
  }
  if (action === "palette-artifacts") {
    const search = document.querySelector(
      ".titlebar button[aria-label^='Search']",
    );
    if (search) search.click();
    else chord("k", "KeyK");
    const input = await wait(
      () => document.querySelector(".palette-input"),
      "palette",
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (setter) setter.call(input, "artifact");
    else input.value = "artifact";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const option = await wait(
      () =>
        [...document.querySelectorAll(".palette [role='option']")].find((row) =>
          (row.textContent || "").includes("Open artifact"),
        ),
      "Open artifact",
    );
    option.click();
    return wait(
      () =>
        [...document.querySelectorAll(".palette [role='option']")].find((row) =>
          (row.textContent || "").includes("weekly-report.html"),
        ),
      "artifact list",
    ).then(() => true);
  }
  if (action === "chat-artifacts") {
    await openConversationArtifacts();
    return wait(() => {
      const dialog = document.querySelector(".pane-library-dialog");
      if (!dialog) return null;
      return (dialog.textContent || "").includes("weekly-report.html")
        ? true
        : null;
    }, "conversation artifacts");
  }
  if (action === "palette-artifacts-mixed") {
    const hook = window.__classifyDocuments;
    if (!hook) throw new Error("documents audit hook is missing");
    hook.reset();
    hook.seed([
      {
        id: "document-plan",
        title: "Field report",
        updated: "2026-11-22T12:00:00.000Z",
      },
      {
        id: "document-gone",
        title: "Old report",
        trashed: true,
        updated: "2026-11-22T12:00:00.000Z",
      },
    ]);
    await enterState("palette-artifacts", undefined, mac);
    return wait(() => {
      const text = [...document.querySelectorAll(".palette [role='option']")]
        .map((row) => row.textContent || "")
        .join("\n");
      return text.includes("weekly-report.html") &&
        text.includes("Field report") &&
        !text.includes("Old report")
        ? true
        : null;
    }, "mixed artifact list").then(() => true);
  }
  if (action === "chat-artifacts-mixed") {
    const hook = window.__classifyDocuments;
    if (!hook) throw new Error("documents audit hook is missing");
    hook.reset();
    hook.seed([
      {
        id: "document-weekly",
        title: "Weekly brief",
        conversation: "conv-weekly",
        updated: "2026-11-21T12:00:00.000Z",
      },
      {
        id: "document-other",
        title: "Other plan",
        conversation: "conv-battery",
      },
      { id: "document-own", title: "Personal page" },
      {
        id: "document-gone",
        title: "Gone brief",
        conversation: "conv-weekly",
        trashed: true,
      },
    ]);
    await openConversationArtifacts();
    return wait(() => {
      const dialog = document.querySelector(".pane-library-dialog");
      if (!dialog) return null;
      const text = dialog.textContent || "";
      return text.includes("weekly-report.html") &&
        text.includes("Weekly brief") &&
        !text.includes("Other plan") &&
        !text.includes("Personal page") &&
        !text.includes("Gone brief")
        ? true
        : null;
    }, "mixed conversation artifacts").then(() => true);
  }
  if (action === "artifact-utf8") {
    await enterState("palette-artifacts", undefined, mac);
    const option = await wait(
      () =>
        [...document.querySelectorAll(".palette [role='option']")].find((row) =>
          (row.textContent || "").includes("노트-검색어-각도"),
        ),
      "Korean artifact",
    );
    option.click();
    return wait(
      () => document.querySelector(".browser-view-state button"),
      "artifact load error",
      15000,
    ).then(() => true);
  }
  if (action === "team-live" || action === "team-live-reply") {
    const writing = action === "team-live-reply";
    const team = writing ? "Studio" : "Desk";
    const name = writing
      ? 'Writing: Searching memory for "launch brief"'
      : 'Chief of Staff: Searching memory for "shared notes decision"';
    const prompt = writing
      ? "Draft the launch note from the brief."
      : "What did we decide about the shared notes?";
    return wait(
      () =>
        [...document.querySelectorAll("button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith(team),
        ),
      `${team} team`,
    ).then((button) => {
      button.click();
      return wait(
        () => {
          const thread = document.querySelector(".thread-scroll");
          if (!thread) return null;
          const text = thread.textContent || "";
          const activity = [
            ...thread.querySelectorAll(".typing-row button.typing-row-toggle"),
          ].find((row) => {
            if (row.getAttribute("aria-label") !== name) return false;
            const label = (row.textContent || "").trim();
            const dots = row.querySelectorAll?.(".typing-row-dot").length ?? 0;
            return (
              dots === 0 &&
              label.includes(
                writing ? "launch brief" : "shared notes decision",
              ) &&
              !label.includes("is typing")
            );
          });
          return activity && text.includes(prompt) ? true : null;
        },
        writing ? "labelled team activity row" : "live team activity row",
      ).then(() => true);
    });
  }
  if (action === "team-classifying") {
    const button = await wait(
      () => document.querySelector("button[aria-label^='Launch desk']"),
      "Launch desk team",
    );
    button.click();
    await wait(() => {
      const row = document.querySelector(
        ".thread-scroll .typing-row button.typing-row-toggle",
      );
      if (!row) return null;
      return row.getAttribute("aria-label") ===
        "Chief of Staff: Classifying..." &&
        (row.textContent || "").trim() === "Classifying..." &&
        row.hasAttribute("disabled")
        ? true
        : null;
    }, "classifying team row");
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "team-activity" || action === "team-activity-open") {
    const team = await wait(
      () =>
        [...document.querySelectorAll("button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith(arg),
        ),
      `${arg} team`,
    );
    team.click();
    const toggle = await wait(
      () =>
        document.querySelector(
          ".thread-scroll .typing-group > .typing-row-toggle",
        ),
      "grouped team activity row",
    );
    if (action === "team-activity-open") {
      toggle.click();
      await wait(
        () =>
          document.querySelectorAll(
            ".typing-group .typing-group-rows .typing-row",
          ).length > 1,
        "expanded team activity rows",
      );
    }
    return true;
  }
  if (
    action === "chat-find" ||
    action === "chat-find-no-match" ||
    action === "chat-find-older"
  ) {
    const pane = document.querySelector(".workspace-pane[data-kind='chat']");
    if (pane instanceof HTMLElement) pane.focus();
    chord("f", "KeyF");
    const input = await wait(
      () => document.querySelector(".chat-find-input"),
      "chat find input",
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(
      input,
      action === "chat-find-no-match" ? "zzzz-not-found" : "yesterday",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(() => {
      const status =
        document.querySelector(".chat-find-status")?.textContent || "";
      if (action === "chat-find-no-match") return status === "No matches";
      return /\d/.test(status);
    }, "chat find status");
    if (action === "chat-find-older") {
      const button = document.querySelector(".chat-find-older");
      if (!(button instanceof HTMLElement))
        throw new Error("chat find older button is missing");
      button.click();
      await wait(
        () =>
          (
            document.querySelector(".chat-find-scope")?.textContent || ""
          ).includes("200"),
        "chat find older window",
      );
      await wait(
        () => document.querySelectorAll(".message").length > 100,
        "older page loaded",
      );
    }
    return true;
  }
  if (action === "scroll-up") {
    return wait(() => document.querySelector(".thread-scroll"), "thread").then(
      (box) => {
        box.scrollTop = 0;
        box.dispatchEvent(
          new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
        );
        const away = box.scrollHeight - box.scrollTop - box.clientHeight > 96;
        if (away) box.dispatchEvent(new Event("scroll", { bubbles: true }));
        return wait(() => {
          const button = document.querySelector("button.scroll-to-bottom");
          return button && !button.inert ? button : null;
        }, "scroll to bottom button").then((button) => {
          assertRoundScrollButton(button);
          return true;
        });
      },
    );
  }
  if (action === "roster") {
    const bot = (needle) =>
      [...document.querySelectorAll(".sidebar button")].find((button) =>
        (button.getAttribute("aria-label") || "").includes(needle),
      );
    const item = (name) =>
      [...document.querySelectorAll("[role='menuitem']")].find(
        (el) => el.textContent.trim() === name,
      );
    const openMenu = (needle) => {
      const button = bot(needle);
      if (!button) throw new Error(`no sidebar button matching ${needle}`);
      button.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 24,
          clientY: 24,
        }),
      );
      return wait(() => item("Bot info"), `menu for ${needle}`);
    };
    const choose = async (name) => {
      const el = item(name);
      if (!el) throw new Error(`missing menu item ${name}`);
      el.click();
      await wait(
        () => document.querySelector("[role='menuitem']") == null,
        `menu closed after ${name}`,
      );
    };
    const pinnedAlready = (needle) =>
      [...document.querySelectorAll("[aria-label='Pinned bots'] button")].some(
        (button) => (button.getAttribute("aria-label") || "").includes(needle),
      );
    const dismiss = async () => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: 8,
          clientY: 8,
        }),
      );
      await wait(
        () => document.querySelector("[role='menuitem']") == null,
        "menu dismissed",
      );
    };
    const pin = async (needle) => {
      if (pinnedAlready(needle)) return;
      await openMenu(needle);
      if (item("Unpin")) {
        await dismiss();
        return;
      }
      await choose("Pin");
      await wait(() => pinnedAlready(needle), `${needle} pinned`);
    };
    const mute = async (needle) => {
      await openMenu(needle);
      if (item("Unmute notifications")) {
        await dismiss();
        return;
      }
      await choose("Mute notifications");
    };
    await pin("Literature review");
    await pin("Chief of Staff");
    await pin("Writing");
    await mute("Writing");
    await mute("Study");
    return wait(() => {
      const pinned = [
        ...document.querySelectorAll("[aria-label='Pinned bots'] button"),
      ];
      const labeled = (needle) =>
        pinned.find((button) =>
          (button.getAttribute("aria-label") || "").includes(needle),
        );
      const study = bot("Study");
      const writing = labeled("Writing");
      return (
        labeled("Literature review") &&
        labeled("Chief of Staff") &&
        writing &&
        !writing.querySelector(".count-badge") &&
        study &&
        !study.querySelector(".count-badge")
      );
    }, "pinned roster with muted badges hidden").then(() => true);
  }
  if (action === "avatar-roster") {
    const subjects = {
      idle: "Projects",
      working: "Research",
      waiting: "Study",
      unread: "Writing",
      computer: "Chief of Staff",
    };
    const subject = subjects[arg];
    if (!subject) throw new Error(`unknown avatar roster ${arg}`);
    const bot = (needle) =>
      [...document.querySelectorAll(".sidebar button")].find((button) =>
        (button.getAttribute("aria-label") || "").includes(needle),
      );
    const item = (name) =>
      [...document.querySelectorAll("[role='menuitem']")].find(
        (el) => el.textContent.trim() === name,
      );
    const dismiss = async () => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: 8,
          clientY: 8,
        }),
      );
      await wait(
        () => document.querySelector("[role='menuitem']") == null,
        "menu dismissed",
      );
    };
    const pinnedAlready = (needle) =>
      [...document.querySelectorAll("[aria-label='Pinned bots'] button")].some(
        (button) => (button.getAttribute("aria-label") || "").includes(needle),
      );
    const pin = async (needle) => {
      if (pinnedAlready(needle)) return;
      const button = bot(needle);
      if (!button) throw new Error(`no sidebar button matching ${needle}`);
      button.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 24,
          clientY: 24,
        }),
      );
      await wait(() => item("Bot info"), `menu for ${needle}`);
      if (item("Unpin")) {
        await dismiss();
        return;
      }
      const pinItem = item("Pin");
      if (!pinItem) throw new Error(`missing Pin for ${needle}`);
      pinItem.click();
      await wait(
        () => document.querySelector("[role='menuitem']") == null,
        `menu closed after Pin ${needle}`,
      );
      await wait(() => pinnedAlready(needle), `${needle} pinned`);
    };
    const names = ["Projects", "Research", "Writing", "Chief of Staff"];
    if (arg === "waiting") names.push("Study");
    for (const name of names) await pin(name);
    return wait(() => {
      const pinned = [
        ...document.querySelectorAll("[aria-label='Pinned bots'] button"),
      ];
      const button = pinned.find((entry) =>
        (entry.getAttribute("aria-label") || "").includes(subject),
      );
      if (!button) return null;
      button.scrollIntoView({ block: "nearest" });
      const badge = button.querySelector(".count-badge");
      const mark = button.querySelector(".bot-status-mark");
      const status = mark?.getAttribute("data-status") ?? null;
      const bars = mark?.querySelectorAll(".status-mark-bar").length ?? 0;
      if (arg === "idle") return !badge && !mark ? button : null;
      if (arg === "working")
        return !badge && status === "working" && bars === 3 ? button : null;
      if (arg === "waiting")
        return status === "waiting" && bars === 0 ? button : null;
      if (arg === "unread") return badge && !mark ? button : null;
      return status === "working" && bars === 3 ? button : null;
    }, `${arg} avatar`).then(() => true);
  }
  if (action === "composer-upload") {
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "composer",
    );
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 900;
    const context = canvas.getContext("2d");
    context.fillStyle = "hsl(210 30% 92%)";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#1d2433";
    context.font = "bold 300px sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText("B2", canvas.width / 2, canvas.height / 2);
    const plan = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    const megabytes = (count) => new Uint8Array(count * 1024 * 1024);
    const files =
      arg === "failed"
        ? [
            new File([megabytes(6)], "failing-dataset-export-2026-11.zip", {
              type: "application/zip",
            }),
            new File(["# Notes"], "meeting-notes.md", {
              type: "text/markdown",
            }),
          ]
        : [
            new File(
              [megabytes(8)],
              "uploading-site-walkthrough-final-cut.mov",
              {
                type: "video/quicktime",
              },
            ),
            new File([plan], "uploading-floor-plan.png", { type: "image/png" }),
            new File(["# Notes"], "meeting-notes.md", {
              type: "text/markdown",
            }),
          ];
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    composer.focus();
    composer.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
    if (arg === "failed") {
      await wait(
        () => document.querySelector(".composer [data-upload='failed']"),
        "failed upload chip",
      );
      await wait(
        () => document.querySelector(".composer-error"),
        "upload error",
      );
    } else {
      await wait(() => {
        const bars = document.querySelectorAll(
          ".composer .attachment-progress",
        );
        return bars.length === 2 ? bars : null;
      }, "upload progress");
      await wait(
        () => document.querySelector(".composer .attachment-thumb-image"),
        "uploading image preview",
      );
    }
    composer.blur();
    return true;
  }
  if (action === "composer-images") {
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "composer",
    );
    const files = [];
    for (let index = 0; index < arg; index += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = 2400;
      canvas.height = 1350;
      const context = canvas.getContext("2d");
      context.fillStyle = `hsl(${String(200 + index * 12)} 30% 94%)`;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.strokeStyle = "rgba(30, 40, 60, 0.35)";
      context.lineWidth = 3;
      for (let x = 0; x < canvas.width; x += 60) {
        context.beginPath();
        context.moveTo(x, 0);
        context.lineTo(x, canvas.height);
        context.stroke();
      }
      context.fillStyle = "#1d2433";
      context.font = "bold 520px sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(
        `v${String(index + 1)}`,
        canvas.width / 2,
        canvas.height / 2,
      );
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      files.push(
        new File([blob], `layout-v${String(index + 1)}.png`, {
          type: "image/png",
        }),
      );
    }
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    composer.focus();
    composer.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
    const images = await wait(() => {
      const found = [
        ...document.querySelectorAll(".composer .attachment-thumb-image"),
      ];
      return found.length === arg &&
        found.every(
          (img) =>
            img.complete && img.naturalWidth > 0 && img.src.startsWith("blob:"),
        )
        ? found
        : null;
    }, "composer image previews");
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    for (const img of images) {
      const box = img.getBoundingClientRect();
      const need = 2 * Math.max(box.width, box.height);
      const short = Math.min(img.naturalWidth, img.naturalHeight);
      if (short < need * ratio - 1) {
        throw new Error(
          `composer preview ${img.alt} is ${String(img.naturalWidth)}x${String(img.naturalHeight)} for a ${String(box.width)}px box`,
        );
      }
    }
    composer.blur();
    return true;
  }
  if (action === "failed-send") {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "composer",
    );
    composer.focus();
    setter?.call(composer, "Please send the launch numbers to the team.");
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    const send = await wait(
      () =>
        document.querySelector(
          "button.send-button[type='submit']:not(:disabled)",
        ),
      "enabled send button",
    );
    send.click();
    await wait(
      () =>
        document.querySelector(
          ".message[data-delivery='failed'] .message-actions",
        ),
      "failed send actions",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "composer-lines") {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "composer",
    );
    const lines = Math.max(1, Number(arg) || 8);
    const text = Array.from(
      { length: lines },
      (_, index) => `Line ${index + 1}`,
    ).join("\n");
    composer.focus();
    setter?.call(composer, text);
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    composer.blur();
    return true;
  }
  if (action === "sent-mention") {
    await enterState("team", arg, mac);
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "team composer",
    );
    composer.focus();
    setter?.call(
      composer,
      "@Research 얘 잘 작동하고 있는지 봐줘, @Writing 도 @Studio 에서 같이. @nobody 는 빼고",
    );
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    const send = await wait(
      () =>
        document.querySelector(
          "button.send-button[type='submit']:not(:disabled)",
        ),
      "enabled send button",
    );
    send.click();
    const sendNow = await wait(
      () =>
        [...document.querySelectorAll("button")].find(
          (button) => button.textContent.trim() === "Send now",
        ) ??
        document.querySelector(
          ".message[data-role='user'] button.mention-chip[data-team-id]",
        ),
      "queued post",
    );
    if (sendNow.textContent.trim() === "Send now") sendNow.click();
    const chip = await wait(
      () =>
        document.querySelector(
          ".message[data-role='user'] button.mention-chip[data-team-id]",
        ),
      "sent team mention",
    );
    composer.blur();
    return Boolean(chip);
  }
  if (action === "hash-mention") {
    const setReactValue = (el, value) => {
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const frame = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    if (arg === "direct") {
      await enterState("bot", 1, mac);
    } else {
      const groupButton = await wait(
        () =>
          [...document.querySelectorAll(".sidebar button")].find((button) =>
            (button.getAttribute("aria-label") || "").startsWith(
              "Design review,",
            ),
          ),
        "Design review team",
      );
      groupButton.click();
      await wait(
        () =>
          (document.querySelector(".titlebar")?.textContent || "").includes(
            "Design review",
          ),
        "Design review team open",
      );
    }
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "composer",
    );
    composer.focus();
    setReactValue(composer, "#");
    await frame();
    composer.setSelectionRange(1, 1);
    composer.dispatchEvent(new Event("select", { bubbles: true }));
    const picker = await wait(
      () => document.querySelector(".mention-picker[role='listbox']"),
      "team mention picker",
    );
    if (picker.getAttribute("aria-label") !== "Mention a team") {
      throw new Error(`picker label is ${picker.getAttribute("aria-label")}`);
    }
    return true;
  }
  if (action === "sent-hash-mention") {
    await enterState(
      "team",
      "button[aria-label^='Design review']",
      mac,
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "team composer",
    );
    composer.focus();
    setter?.call(composer, "#Design review check the spacing");
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    const send = await wait(
      () =>
        document.querySelector(
          "button.send-button[type='submit']:not(:disabled)",
        ),
      "enabled send button",
    );
    send.click();
    const sendNow = await wait(
      () =>
        [...document.querySelectorAll("button")].find(
          (button) => button.textContent.trim() === "Send now",
        ) ??
        document.querySelector(
          ".message[data-role='user'] button.mention-chip[data-team-id]",
        ),
      "queued hash team post",
    );
    if (sendNow.textContent.trim() === "Send now") sendNow.click();
    const chip = await wait(
      () =>
        document.querySelector(
          ".message[data-role='user'] button.mention-chip[data-team-id]",
        ),
      "sent hash team mention",
    );
    composer.blur();
    return Boolean(chip);
  }
  if (action === "team-mention") {
    const setReactValue = (el, value) => {
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const groupButton = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith(
            "Design review,",
          ),
        ),
      "Design review team",
    );
    groupButton.click();
    await wait(
      () =>
        (document.querySelector(".titlebar")?.textContent || "").includes(
          "Design review",
        ),
      "Design review team open",
    );
    const frame = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    await frame();
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "team composer",
    );
    if (!document.querySelector(".message[data-role='user'] .mention-chip")) {
      composer.focus();
      setReactValue(
        composer,
        "@Research and @Writing can you review @nobody's draft?",
      );
      await frame();
      const sendButton = await wait(
        () =>
          document.querySelector(
            "button.send-button[type='submit']:not(:disabled)",
          ),
        "enabled send button",
      );
      sendButton.click();
      await wait(
        () =>
          document.querySelector(
            ".message[data-role='user'] button.mention-chip",
          ),
        "sent mention",
      );
    }
    composer.focus();
    setReactValue(composer, "Hey @");
    await frame();
    composer.setSelectionRange(5, 5);
    composer.dispatchEvent(new Event("select", { bubbles: true }));
    return wait(
      () => document.querySelector(".mention-picker[role='listbox']"),
      "mention picker",
    ).then(() => true);
  }
  if (action === "team-mention-delete") {
    await enterState("team-mention", arg, mac);
    const composer = document.querySelector("textarea.composer-input");
    const frame = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    const key = (name) =>
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: name,
          bubbles: true,
          cancelable: true,
        }),
      );
    key("Enter");
    await frame();
    const picked = composer.value;
    if (!/^Hey @\S.* $/.test(picked))
      throw new Error(`picked mention is ${picked}`);
    key("Backspace");
    await frame();
    if (composer.value !== "Hey ") {
      throw new Error(`Backspace left ${JSON.stringify(composer.value)}`);
    }
    document.execCommand("undo");
    await frame();
    if (composer.value !== picked) {
      throw new Error(`undo restored ${JSON.stringify(composer.value)}`);
    }
    await wait(
      () =>
        document.querySelector(".composer-highlight .mention-ink") ||
        Array.from(CSS.highlights.entries()).some(
          ([name, ranges]) =>
            name.startsWith("classify-composer-mention-") &&
            Array.from(ranges).some(
              (range) =>
                range.toString().startsWith("@") &&
                picked.includes(range.toString()),
            ),
        ),
      "restored mention ink",
    );
    composer.setSelectionRange(picked.length, picked.length);
    return true;
  }
  if (action === "mention-uuid") {
    const setReactValue = (el, value) => {
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const frame = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    await frame();
    const composer = await wait(
      () => document.querySelector("textarea.composer-input"),
      "composer",
    );
    composer.focus();
    setReactValue(composer, "@");
    await frame();
    composer.setSelectionRange(1, 1);
    composer.dispatchEvent(new Event("select", { bubbles: true }));
    const picker = await wait(
      () => document.querySelector(".mention-picker[role='listbox']"),
      "mention picker",
    );
    const text = picker.textContent || "";
    if (text.includes("f4b979ba")) throw new Error("picker shows a UUID");
    if (!text.includes("Field Notes"))
      throw new Error("picker is missing Field Notes");
    if (text.includes("@brief")) throw new Error("picker shows a slug id");
    const overflowX = getComputedStyle(picker).overflowX;
    if (overflowX !== "hidden" && overflowX !== "clip") {
      throw new Error(`picker scrolls sideways (${overflowX})`);
    }
    return true;
  }
  if (action === "first-run-chat") {
    const create = await wait(
      () =>
        [...document.querySelectorAll("button")].find((button) =>
          ["Create your first bot", "첫 봇 만들기"].includes(
            button.textContent.trim(),
          ),
        ),
      "Create your first bot",
    );
    create.click();
    const name = await wait(
      () => document.querySelector(".new-bot-dialog input.new-bot-name"),
      "New bot name",
    );
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setValue.call(name, "Assistant");
    name.dispatchEvent(new Event("input", { bubbles: true }));
    const submit = await wait(
      () =>
        [...document.querySelectorAll(".new-bot-dialog button")].find(
          (button) =>
            ["Create", "만들기"].includes(button.textContent.trim()) &&
            !button.disabled,
        ),
      "Create bot",
    );
    submit.click();
    const suggested = await wait(
      () => document.querySelector(".starter-task[data-suggested='true']"),
      "suggested first message",
    );
    if (arg === "reply") {
      suggested.click();
      await wait(
        () => document.querySelector(".first-run-extras"),
        "apps and keys block",
        20_000,
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "first-run-account") {
    const connect = await wait(
      () =>
        [...document.querySelectorAll("button")].find((button) =>
          ["Connect an account", "계정 연결"].includes(
            button.textContent.trim(),
          ),
        ),
      "Connect an account",
    );
    connect.click();
    await wait(
      () => document.querySelector(".get-started-connect .models-connect"),
      "inline provider list",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "models-page") {
    chord(",", "Comma");
    await wait(() => {
      const tab = [...document.querySelectorAll(".modal [role='tab']")].find(
        (item) => ["Models", "모델"].includes(item.textContent.trim()),
      );
      if (!tab) return false;
      if (tab.getAttribute("aria-selected") !== "true") {
        tab.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
        );
        tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        tab.click();
        return false;
      }
      return document.querySelector(".models-providers");
    }, "Models providers");
    if (arg === "connect" || arg === "connect-custom") {
      const connect = [...document.querySelectorAll("button")].find((button) =>
        ["+ Connect", "+ 연결"].includes(button.textContent.trim()),
      );
      if (!connect) throw new Error("no Connect button");
      connect.click();
      await wait(
        () => document.querySelector(".models-connect"),
        "connect popover",
      );
      if (arg === "connect-custom") {
        const custom = [
          ...document.querySelectorAll(".models-connect button"),
        ].find((button) =>
          ["Add custom provider", "사용자 지정 제공자 추가"].includes(
            button.textContent.trim(),
          ),
        );
        if (!custom) throw new Error("no Add custom provider button");
        custom.click();
        await wait(
          () => document.querySelector(".models-key-form"),
          "custom provider form",
        );
      }
    } else if (arg === "usage") {
      const menu = document.querySelector(
        "button[aria-label='ChatGPT actions']",
      );
      if (!menu) throw new Error("no ChatGPT actions");
      menu.focus();
      menu.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerType: "mouse",
        }),
      );
      const usage = await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find(
            (item) => item.textContent.trim() === "Usage",
          ),
        "Usage item",
      );
      usage.click();
      await wait(() => document.querySelector(".models-usage"), "usage list");
    } else if (arg === "rename") {
      const menu = document.querySelector(
        "button[aria-label='ChatGPT actions']",
      );
      if (!menu) throw new Error("no ChatGPT actions");
      menu.focus();
      menu.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerType: "mouse",
        }),
      );
      const rename = await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find(
            (item) => item.textContent.trim() === "Rename",
          ),
        "Rename item",
      );
      rename.click();
      await wait(
        () => document.querySelector(".models-rename"),
        "rename strip",
      );
    } else if (arg === "status") {
      await wait(
        () => (document.body.textContent || "").includes("Signed out"),
        "provider status",
      );
    } else if (arg === "directory") {
      await wait(
        () =>
          document.querySelector(
            ".models-directory .models-directory-providers .models-directory-provider",
          ),
        "model directory providers",
      );
    } else if (arg === "directory-search") {
      const search = await wait(
        () => document.querySelector(".models-directory-search-input"),
        "model directory search",
      );
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setValue.call(search, "sol");
      search.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(
        () =>
          document.querySelector(".models-directory-results .model-meta-chip"),
        "model directory results",
      );
    } else if (arg === "new-bot-default") {
      await wait(
        () =>
          document.querySelector(
            ".models-new-bot-default .models-default-trigger",
          ),
        "new bot default model",
      );
    } else if (arg === "chatgpt-failed") {
      await wait(
        () => document.querySelectorAll(".models-notice").length >= 2,
        "ChatGPT sign-in failure notices",
      );
    } else if (arg === "not-installed" || arg === "install-failed") {
      const menu = await wait(
        () => document.querySelector("button[aria-label='Claude actions']"),
        "Claude actions",
      );
      menu.focus();
      menu.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerType: "mouse",
        }),
      );
      const again = await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find((entry) =>
            ["Sign in again", "다시 로그인"].includes(entry.textContent.trim()),
          ),
        "Sign in again item",
      );
      again.click();
      const install = await wait(
        () =>
          [...document.querySelectorAll(".models-signin-missing button")].find(
            (button) => ["Install", "설치"].includes(button.textContent.trim()),
          ),
        "Install button",
      );
      if (arg === "install-failed") {
        install.click();
        await wait(
          () =>
            (document.body.textContent || "").includes(
              "could not reach the network",
            ),
          "install failure",
        );
      }
    } else if (arg === "on-device") {
      const menu = await wait(
        () => document.querySelector("button[aria-label='OpenCode actions']"),
        "OpenCode actions",
      );
      menu.focus();
      menu.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerType: "mouse",
        }),
      );
      const again = await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find((entry) =>
            ["Sign in again", "다시 로그인"].includes(entry.textContent.trim()),
          ),
        "Sign in again item",
      );
      again.click();
      await wait(
        () =>
          document.querySelector(
            ".models-row[data-provider='opencode'] .models-signin-message",
          ),
        "on-device sign-in step",
      );
    } else if (arg === "chatgpt-plan") {
      await wait(
        () => document.querySelector(".models-notice"),
        "ChatGPT plan notice",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "server-model-menu") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Operations"),
        ),
      "Operations server bot",
    );
    bot.click();
    const toggle = await wait(
      () => document.querySelector('.titlebar [aria-controls="bot-info-rail"]'),
      "bot info rail toggle",
    );
    if (toggle.getAttribute("aria-pressed") !== "true") {
      toggle.click();
      await wait(
        () => document.querySelector("#bot-info-rail"),
        "bot info rail",
      );
    }
    const rail = await wait(
      () => document.querySelector("#bot-info-rail"),
      "bot info rail",
    );
    const tab = rail.querySelectorAll('[role="tab"]')[1];
    tab.focus();
    await wait(
      () =>
        tab.getAttribute("aria-selected") === "true" &&
        rail.querySelector(".bot-model-trigger"),
      "bot model tab",
    );
    const trigger = await wait(
      () => rail.querySelector(".bot-model-trigger"),
      "bot model trigger",
    );
    trigger.focus();
    trigger.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        pointerId: 1,
        isPrimary: true,
        pointerType: "mouse",
      }),
    );
    await wait(
      () => document.querySelector("[role='menu'] .model-picker-choices"),
      "model picker menu",
    );
    const setSearch = async (value, expected) => {
      const input = await wait(
        () => document.querySelector(".model-picker-search-input"),
        "model search input",
      );
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      if (expected === "empty") {
        await wait(
          () => document.querySelector(".model-picker-empty"),
          "no matching model",
        );
        return;
      }
      await wait(
        () =>
          document.querySelectorAll(
            ".model-picker-choices [role='menuitemradio']",
          ).length === expected,
        `${expected} model search results`,
      );
    };
    if (arg === "change") {
      const choice = document
        .querySelector('.menu [title="claude-opus"]')
        ?.closest('[role="menuitemradio"]');
      if (!(choice instanceof HTMLElement))
        throw new Error("no Claude Opus model");
      choice.click();
      await wait(
        () => !document.querySelector("[role='menu']"),
        "model menu closed",
      );
      await wait(
        () =>
          (
            rail
              .querySelector(".bot-model-trigger")
              ?.getAttribute("aria-label") || ""
          ).startsWith("Model and effort: Claude Opus"),
        "Claude Opus model trigger",
      );
    }
    if (arg === "older") {
      const older = [...document.querySelectorAll("[role='menuitem']")].find(
        (item) => (item.textContent || "").includes("More models"),
      );
      if (!older) throw new Error("no More models row");
      older.click();
      await wait(
        () => (document.body.textContent || "").includes("GPT-4o"),
        "older model",
      );
    }
    if (arg === "search") {
      await setSearch("claude", 2);
    }
    if (arg === "no-match") {
      await setSearch("zzzz-not-found", "empty");
    }
    if (arg === "scope") {
      const pill = await wait(
        () => document.querySelector("[data-scope-pill='all']"),
        "all bots scope pill",
      );
      pill.click();
      await wait(
        () =>
          document.querySelector(
            "[data-scope-pill='all'][aria-checked='true']",
          ),
        "all bots scope checked",
      );
    }
    return true;
  }
  if (action === "work-steps") {
    const name =
      {
        thinking: "Ponder",
        "summary-command": "Shell",
        "progress-header": "Notes",
        "trace-report": "Notes",
        "trace-timeline": "Trace",
        "trace-accordion": "Trace",
        "trace-error": "Trace",
        "trace-denied": "Trace",
        "trace-live": "Live Trace",
        "trace-subagents": "Live Trace",
      }[arg] ?? "Steps";
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith(name),
        ),
      name,
    );
    bot.click();
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        ?.click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    if (arg === "search" || arg === "search-open") {
      const toggle = await wait(() => {
        const summary = document.querySelector(
          ".work[data-run='running'] .work-step-group-toggle[data-running][aria-expanded='false']",
        );
        return summary?.textContent.includes("Searching") ? summary : null;
      }, "collapsed live search summary");
      if (arg === "search-open") {
        toggle.click();
        await wait(
          () =>
            document.querySelector(
              ".work[data-run='running'][data-state='open'] .step[data-status='running']",
            ),
          "expanded live search step",
        );
      }
    } else if (arg === "summary-command" || arg === "summary-search") {
      const toggle = await wait(
        () =>
          document.querySelector(
            ".work[data-run='running'] > .work-toggle[aria-expanded='true']",
          ),
        "open live work",
      );
      toggle.click();
      await wait(
        () =>
          document.querySelector(
            ".work[data-run='running'] > .work-toggle[data-summary]",
          ),
        "collapsed summary row",
      );
      await wait(
        () =>
          document.querySelector(
            ".work-toggle[data-summary] .work-toggle-icon svg",
          ),
        "summary row icon",
      );
    } else if (arg === "progress-header") {
      await wait(
        () =>
          document
            .querySelector(".work[data-run='done'] .work-toggle")
            ?.textContent.includes("Thursday"),
        "last progress note header",
      );
    } else if (
      arg === "trace-timeline" ||
      arg === "trace-accordion" ||
      arg === "trace-error" ||
      arg === "trace-denied" ||
      arg === "trace-report" ||
      arg === "trace-live" ||
      arg === "trace-subagents"
    ) {
      if (arg === "trace-live" || arg === "trace-subagents") {
        await wait(
          () =>
            document.querySelector(".work[data-run='running'] .work-activity"),
          "running work activity summary",
        );
        for (let i = 0; i < 10; i += 1) {
          const group = document.querySelector(
            ".work[data-run='running'] .work-step-group-toggle",
          );
          if (!group || group.getAttribute("aria-expanded") === "true") break;
          group.click();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await wait(
          () =>
            document.querySelector(
              ".work[data-run='running'] .step[data-status='running'] .step-row",
            ),
          "running timeline row",
        );
      } else {
        await wait(
          () => document.querySelector(".work[data-run='done'] .work-toggle"),
          "finished work",
        );
        for (let i = 0; i < 10; i += 1) {
          const toggle = document.querySelector(
            ".work[data-run='done'] .work-toggle",
          );
          if (toggle?.getAttribute("aria-expanded") === "true") break;
          toggle?.click();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await wait(
          () => document.querySelector(".work[data-run='done'] .work-activity"),
          "work activity summary",
        );
        for (let i = 0; i < 10; i += 1) {
          const group = document.querySelector(
            ".work[data-run='done'] .work-step-group-toggle",
          );
          if (!group || group.getAttribute("aria-expanded") === "true") break;
          group.click();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await wait(
          () =>
            document.querySelector(".work[data-run='done'] .step-list .step"),
          "work timeline rows",
        );
        if (
          arg === "trace-accordion" ||
          arg === "trace-error" ||
          arg === "trace-denied"
        ) {
          const rowLabel = {
            "trace-accordion": "Update the work trace notes",
            "trace-error": "Run the flaky test",
            "trace-denied": "Delete the temporary files",
          }[arg];
          for (let i = 0; i < 10; i += 1) {
            const row = [
              ...document.querySelectorAll(
                ".work[data-run='done'] .step-list .step-row",
              ),
            ].find((button) => button.getAttribute("aria-label") === rowLabel);
            if (!row) break;
            if (row.getAttribute("aria-expanded") === "true") break;
            row.click();
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          await wait(
            () =>
              document.querySelector(
                arg === "trace-accordion"
                  ? ".work[data-run='done'] .step-code"
                  : ".work[data-run='done'] .step-code-block[data-error]",
              ),
            arg === "trace-accordion"
              ? "inline step code panel"
              : "inline error output panel",
          );
        }
      }
    } else if (arg === "thinking") {
      const line = await wait(
        () =>
          document.querySelector(
            ".work[data-run='running'] .work-live-thinking",
          ),
        "initial thinking status",
      );
      if (getComputedStyle(line).opacity !== "1" || !line.firstElementChild?.matches(".step-title")) {
        throw new Error("Expected an undimmed thinking label with no leading mark");
      }
    } else if (arg === "finished") {
      await wait(
        () => document.querySelector(".work[data-run='done'] .work-toggle"),
        "finished work",
      );
    } else if (arg === "open") {
      const toggle = await wait(
        () => document.querySelector(".work[data-run='done'] .work-toggle"),
        "finished work",
      );
      toggle.click();
      const group = await wait(() => {
        const work = document.querySelector(".work[data-run='done']");
        if (work?.dataset.state === "closed")
          work.querySelector(".work-toggle")?.click();
        return work?.querySelector(
          ".work-step-group-toggle[aria-expanded='false']",
        );
      }, "a collapsed summary inside the finished work");
      group.click();
      const row = await wait(
        () =>
          document.querySelector(
            ".work[data-run='done'] .step-row:not(:disabled)",
          ),
        "a tool inside the open group",
      );
      if (row.getAttribute("aria-expanded") !== "true") row.click();
      await wait(
        () =>
          document.querySelector(
            ".work[data-run='done'] .step-detail .step-code-block",
          ),
        "step arguments",
      );
    } else {
      throw new Error(`unknown work step ${arg}`);
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "open-file-toast") {
    const files = window.classify && window.classify.localFiles;
    if (!files) throw new Error("local files bridge is missing");
    files.open = async () => ({ ok: false, error: "x", reason: arg });
    const open = await wait(
      () =>
        [...document.querySelectorAll("button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith(
            "Open notes.txt",
          ),
        ),
      "Open notes.txt",
    );
    open.click();
    await wait(
      () => document.querySelector(".toast[data-tone='error']"),
      "open file toast",
    );
    return true;
  }
  if (action === "composer-voice") {
    const voice = await wait(
      () => document.querySelector(".composer-voice-button"),
      "voice button",
    );
    voice.click();
    if (arg === "recording") {
      await wait(
        () =>
          document.querySelector(
            ".composer-voice[data-phase='recording'] .composer-voice-time",
          ),
        "voice recording",
      );
    } else {
      await wait(
        () =>
          document.querySelector(
            ".toast-host[data-placement='titlebar'] .toast[role='status']",
          ),
        "voice notice",
      );
    }
    return true;
  }
  if (action === "read-aloud") {
    const speaker = await wait(
      () =>
        [
          ...document.querySelectorAll(
            ".message[data-role='assistant'] .read-aloud-button",
          ),
        ]
          .filter((button) => button.offsetParent)
          .at(-1),
      "Read aloud",
    );
    speaker.click();
    await wait(
      () => document.querySelector(`.read-aloud-button[data-phase='${arg}']`),
      `reply reading aloud (${arg})`,
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "usage-limit") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Limits"),
        ),
      "Limits",
    );
    bot.click();
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        ?.click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    await wait(
      () => document.querySelectorAll(".run-error").length >= 2,
      "usage limit rows",
    );
    if (document.querySelector(".toast[data-tone='error']")) {
      throw new Error("loading failure history showed a toast");
    }
    if (arg === "live") {
      const input = await wait(
        () => document.querySelector("textarea.composer-input"),
        "composer",
      );
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setValue?.call(input, "Check the model connection.");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const send = await wait(
        () =>
          document.querySelector(
            "button.send-button[type='submit']:not(:disabled)",
          ),
        "enabled send button",
      );
      send.click();
      await wait(
        () => document.querySelector(".toast[data-tone='error']"),
        "live failure toast",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "quick-chat") {
    const toggle = await wait(
      () =>
        document.querySelector('.titlebar [aria-controls="quick-chat-pane"]'),
      "quick chat toggle",
    );
    if (toggle.getAttribute("aria-pressed") !== "true") {
      toggle.click();
    }
    await wait(
      () =>
        document.querySelector(
          "#quick-chat-pane .quick-chat-empty, #quick-chat-pane .quick-chat-message, #quick-chat-pane .update-needed",
        ),
      "quick chat pane content",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "bot-info-rail") {
    if (arg === "model" || arg === "model-all-bots") {
      const bot = await wait(
        () =>
          [...document.querySelectorAll(".sidebar button")].find((button) =>
            (button.getAttribute("aria-label") || "").startsWith("Operations"),
          ),
        "Operations server bot",
      );
      bot.click();
      await wait(
        () =>
          document.querySelector('.titlebar [aria-controls="bot-info-rail"]'),
        "bot info rail toggle",
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
    }
    const toggle = await wait(
      () => document.querySelector('.titlebar [aria-controls="bot-info-rail"]'),
      "bot info rail toggle",
    );
    if (toggle.getAttribute("aria-pressed") === "true") {
      toggle.click();
      await wait(
        () => toggle.getAttribute("aria-pressed") === "false",
        "bot info rail closed",
      );
    }
    if (arg === "closed") return true;
    toggle.click();
    const rail = await wait(
      () => document.querySelector("#bot-info-rail"),
      "bot info rail",
    );
    if (
      arg === "library" ||
      arg === "soul" ||
      arg === "model" ||
      arg === "model-all-bots"
    ) {
      const index =
        arg === "model" || arg === "model-all-bots"
          ? 1
          : arg === "library"
            ? 2
            : 3;
      const tab = rail.querySelectorAll('[role="tab"]')[index];
      tab.focus();
      await wait(
        () => tab.getAttribute("aria-selected") === "true",
        `bot ${arg} tab`,
      );
    }
    if (arg === "model-all-bots") {
      const trigger = await wait(
        () => rail.querySelector(".bot-model-trigger"),
        "bot model trigger",
      );
      trigger.focus();
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          pointerId: 1,
          isPrimary: true,
          pointerType: "mouse",
        }),
      );
      await wait(
        () => document.querySelector('[role="menu"] [data-scope-pill="all"]'),
        "bot model menu",
      );
      const pill = await wait(
        () => document.querySelector("[data-scope-pill='all']"),
        "all bots scope pill",
      );
      pill.click();
      await wait(
        () =>
          document.querySelector(
            "[data-scope-pill='all'][aria-checked='true']",
          ),
        "all bots scope checked",
      );
      const choice = await wait(
        () =>
          document
            .querySelector('.menu [title="gpt-6.2-sol"]')
            ?.closest('[role="menuitemradio"]'),
        "GPT-6.2 Sol choice",
      );
      choice.click();
      await wait(
        () => document.querySelector(".bot-model-all-bots"),
        "all bots confirm dialog",
      );
    }
    return true;
  }
  if (action === "soul-view") {
    const view = await wait(
      () => document.querySelector(".system-line-soul button"),
      "SOUL change row",
    );
    view.click();
    await wait(() => document.querySelector(".soul-diff-body"), "SOUL diff");
    return true;
  }
  if (action === "bot-info") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Operations"),
        ),
      "Operations server bot",
    );
    bot.click();
    await openBotInfoDialog("Operations");
    await wait(
      () => document.querySelector(".bot-info [aria-label='Routines']"),
      "bot info routines",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "routine-delete-confirm") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Operations"),
        ),
      "Operations server bot",
    );
    bot.click();
    await openBotInfoDialog("Operations");
    const remove = await wait(
      () =>
        document.querySelector(".bot-info .routine-row .routine-delete-button"),
      "routine delete button",
    );
    remove.click();
    await wait(
      () => document.querySelector(".memory-dialog"),
      "routine delete confirm",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (
    action === "bot-menu" ||
    action === "team-menu" ||
    action === "team-rename"
  ) {
    const target = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith(arg),
        ),
      `${arg} sidebar row`,
    );
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 24,
        clientY: 24,
      }),
    );
    const find = (name) =>
      [...document.querySelectorAll("[role='menuitem']")].find(
        (el) => el.textContent.trim() === name,
      );
    if (action !== "team-rename") {
      const danger = await wait(
        () => find(action === "team-menu" ? "Delete team" : "Delete bot"),
        "delete menu item",
      );
      if (danger.getAttribute("data-tone") !== "danger") {
        throw new Error("delete menu item is not in the danger tone");
      }
      return true;
    }
    const rename = await wait(() => find("Edit team"), "Edit team menu item");
    rename.click();
    await wait(
      () => document.querySelector(".team-dialog input"),
      "team rename dialog",
    );
    return true;
  }
  if (action === "edit-bot") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith(arg),
        ),
      `${arg} sidebar bot`,
    );
    bot.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 24,
        clientY: 24,
      }),
    );
    const item = await wait(
      () =>
        [...document.querySelectorAll("[role='menuitem']")].find(
          (el) => el.textContent.trim() === "Edit bot",
        ),
      "Edit bot menu item",
    );
    item.click();
    await wait(
      () => document.querySelector(".new-bot-dialog .new-bot-preview"),
      "bot edit dialog",
    );
    return true;
  }
  if (action === "sidebar-sections") {
    for (const selector of [
      ".teams-section .sidebar-section-toggle",
      ".created-bots .sidebar-section-toggle",
    ]) {
      const toggle = await wait(
        () => document.querySelector(selector),
        `${selector} toggle`,
      );
      if (toggle.getAttribute("aria-expanded") === "true") {
        toggle.click();
        await wait(
          () => toggle.getAttribute("aria-expanded") === "false",
          `${selector} closed`,
        );
      }
    }
    if (arg === "open") {
      for (const selector of [
        ".teams-section .sidebar-section-toggle",
        ".created-bots .sidebar-section-toggle",
      ]) {
        const toggle = await wait(
          () => document.querySelector(selector),
          `${selector} toggle`,
        );
        if (toggle.getAttribute("aria-expanded") === "false") {
          toggle.click();
          await wait(
            () => toggle.getAttribute("aria-expanded") === "true",
            `${selector} opened`,
          );
        }
      }
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "hidden-bots") {
    const hide = async (name) => {
      const bot = await wait(
        () =>
          [...document.querySelectorAll(".sidebar button")].find((button) =>
            (button.getAttribute("aria-label") || "").startsWith(name),
          ),
        `${name} sidebar bot`,
      );
      bot.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 24,
          clientY: 24,
        }),
      );
      const hideItem = await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find(
            (el) => el.textContent.trim() === "Hide bot",
          ),
        "Hide bot menu item",
      );
      hideItem.click();
      await wait(
        () => document.querySelector("[role='menuitem']") == null,
        "menu closed after Hide bot",
      );
    };
    await hide("Study");
    if (arg === "reorder") await hide("Writing");
    const toggle = await wait(
      () => document.querySelector(".hidden-bots .sidebar-section-toggle"),
      "Hidden bots section toggle",
    );
    const categories = [
      ...document.querySelectorAll(".sidebar-scroll > .sidebar-category"),
    ];
    if (categories.at(-1) !== toggle.closest(".sidebar-category")) {
      throw new Error("Hidden bots is not the last sidebar section");
    }
    if (arg === "open" || arg === "reorder" || arg === "drag-target") {
      toggle.click();
      await wait(
        () => document.querySelector(".hidden-bots .bot-list .bot-row"),
        "hidden bot row visible",
      );
    }
    if (arg === "reorder" || arg === "drag-target") {
      const dragTo = (source, target, edge) => {
        const dataTransfer = new DataTransfer();
        source.dispatchEvent(
          new DragEvent("dragstart", {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          }),
        );
        const rect = target.getBoundingClientRect();
        const clientY = edge === "top" ? rect.top + 2 : rect.bottom - 2;
        target.dispatchEvent(
          new DragEvent("dragover", {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + 12,
            clientY,
            dataTransfer,
          }),
        );
      };
      if (arg === "reorder") {
        const rows = [...document.querySelectorAll(".hidden-bots .bot-row")];
        if (rows.length < 2) throw new Error("need two hidden bots to reorder");
        dragTo(rows[0], rows[1], "bottom");
        await wait(
          () =>
            document.querySelector(".hidden-bots .bot-row[data-drop-target]"),
          "hidden reorder drop target",
        );
      } else {
        const source = await wait(
          () =>
            [
              ...document.querySelectorAll(".created-bots .bot-list .bot-row"),
            ].find((button) =>
              (button.getAttribute("aria-label") || "").startsWith("Writing"),
            ),
          "Writing bot row",
        );
        const target = await wait(
          () => document.querySelector(".hidden-bots .bot-row"),
          "hidden Study row",
        );
        dragTo(source, target, "top");
        await wait(
          () =>
            document.querySelector(
              ".hidden-bots .bot-list .bot-row[data-drop-target]",
            ),
          "hidden drag target",
        );
      }
    }
    toggle.closest(".sidebar-category")?.scrollIntoView({ block: "nearest" });
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (
    action === "routine-card" ||
    action === "routine-dialog" ||
    action === "routine-run"
  ) {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Operations"),
        ),
      "Operations server bot",
    );
    bot.click();
    await wait(
      () =>
        document.querySelectorAll(".thread-scroll .briefing-card").length ===
          1 && document.querySelector(".thread-scroll .message-routine"),
      "routine card and routine message",
    );
    if (action === "routine-run") {
      if (arg === "running") globalThis.__classifyRoutinePace = "hang";
      else delete globalThis.__classifyRoutinePace;
      const before = document.querySelectorAll(
        ".thread-scroll .message-routine",
      ).length;
      await openBotInfoDialog("Operations");
      const run = await wait(
        () =>
          document.querySelector(
            ".bot-info button[aria-label='Run Morning digest now']",
          ),
        "Run Morning digest now",
      );
      run.click();
      const confirm = await wait(
        () =>
          document.querySelector(
            ".routine-run-dialog button[data-variant='primary']",
          ),
        "run now confirm",
      );
      confirm.click();
      await wait(
        () => !document.querySelector(".routine-run-dialog"),
        "run now dialog closed",
      );
      document.querySelector(".bot-info .modal-header button").click();
      await wait(() => !document.querySelector(".bot-info"), "bot info closed");
      if (document.querySelector(".assistant[data-rail='open']")) {
        document
          .querySelector(".titlebar [aria-controls='bot-info-rail']")
          .click();
        await wait(
          () => document.querySelector(".assistant[data-rail='closed']"),
          "activity rail hidden",
        );
      }
      if (arg === "running") {
        await wait(
          () =>
            (
              document.querySelector(
                ".thread-scroll .work[data-run='running'] .work-live-step",
              )?.textContent || ""
            ).includes("Writing the briefing"),
          "routine progress line",
        );
        return true;
      }
      await wait(
        () =>
          document.querySelectorAll(".thread-scroll .message-routine")
            .length ===
            before + 1 &&
          !document.querySelector(".thread-scroll .work[data-run='running']"),
        "routine result without progress line",
      );
      return true;
    }
    if (action === "routine-dialog") {
      const routine = {
        weekly: ["Morning digest", ".schedule-day-chips"],
        interval: ["Check the deploy queue", ".schedule-interval"],
        once: ["Release notes reminder", ".schedule-once-input"],
      }[arg];
      if (!routine) throw new Error(`unknown routine kind ${arg}`);
      const [name, fields] = routine;
      await openBotInfoDialog("Operations");
      await wait(
        () => document.querySelector(".bot-info [aria-label='Routines']"),
        "bot info routines",
      );
      const edit = await wait(
        () =>
          document.querySelector(`.bot-info button[aria-label='Edit ${name}']`),
        `Edit ${name}`,
      );
      edit.click();
      await wait(
        () => document.querySelector(`.routine-dialog ${fields}`),
        `${arg} routine dialog`,
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        .click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    if (arg === "quiet") {
      await wait(
        () =>
          document.querySelectorAll(".thread-scroll .routine-quiet-line")
            .length === 1,
        "one folded routine quiet line",
      );
      return true;
    }
    const card = document.querySelector(".briefing-card");
    if (arg === "result") {
      await wait(
        () => card.querySelector(".briefing-card-body") && !card.querySelector(".briefing-card-head button"),
        "routine result with a static header",
      );
    }
    if (arg === "open") {
      card.querySelector(".work-toggle").click();
      await wait(
        () => card.querySelectorAll(".step-list .step").length === 1,
        "routine card steps",
      );
    }
    return true;
  }
  if (action === "connect-card") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Operations"),
        ),
      "Operations server bot",
    );
    bot.click();
    await wait(
      () =>
        document.querySelectorAll(".thread-scroll .connect-card").length === 5,
      "five connect cards",
    );
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        .click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    if (arg === "key") {
      const card = document.querySelector(
        ".connect-card[aria-label='Sign in to Design (studio)']",
      );
      card.querySelector("button[data-variant='primary']").click();
      await wait(
        () => card.querySelector(".connect-card-form input[type='password']"),
        "key form",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "demo-workers") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Dev"),
        ),
      "Dev demo bot",
    );
    bot.click();
    await wait(
      () => document.querySelector(".worker-dock .worker-row"),
      "demo worker dock",
    );
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        ?.click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    const summary = await wait(
      () => document.querySelector(".worker-dock .worker-dock-summary"),
      "finished worker summary",
    );
    summary.click();
    await wait(() => document.querySelector(".worker-pane"), "worker pane");
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "server-workers") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Operations"),
        ),
      "Operations server bot",
    );
    bot.click();
    await wait(
      () => document.querySelector(".worker-dock .worker-device-chip"),
      "server worker dock with device chip",
    );
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        ?.click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    if (arg === "report") {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find(
            (button) =>
              (button.textContent || "").includes(
                "Evaluate classifier checkpoints",
              ),
          ),
        "progress report worker row",
      );
      row.click();
      await wait(
        () =>
          document.querySelector(
            ".worker-pane .worker-transcript-output .markdown-table table",
          ),
        "worker progress report table",
      );
    }
    if (arg === "command") {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find(
            (button) =>
              (button.textContent || "").includes("Train baseline model"),
          ),
        "command worker row",
      );
      await wait(
        () => !(row.textContent || "").includes("Training report"),
        "command worker row shows plain activity",
      );
      row.click();
      await wait(
        () =>
          document.querySelector(
            ".worker-pane .worker-transcript-output .markdown-table table",
          ),
        "command worker report table",
      );
      await wait(
        () =>
          document.querySelector(".worker-pane .worker-transcript-output code"),
        "command worker report bar",
      );
      await wait(
        () => !document.querySelector(".worker-pane-composer"),
        "command worker without follow-up composer",
      );
    }
    if (arg === "detail" || arg === "terminal") {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find(
            (button) =>
              (button.textContent || "").includes("Migrate deploy scripts"),
          ),
        "placed worker row",
      );
      row.click();
      await wait(
        () =>
          document.querySelector(
            ".worker-pane .worker-pane-placement .worker-device-chip",
          ),
        "worker detail pane with device chip",
      );
      const wanted =
        arg === "terminal" ? /terminal|터미널/i : /conversation|대화/i;
      const tab = await wait(
        () =>
          [...document.querySelectorAll(".worker-view-toggle .segment")].find(
            (button) => wanted.test(button.textContent || ""),
          ),
        arg === "terminal" ? "worker terminal tab" : "worker conversation tab",
      );
      if (tab.getAttribute("data-state") !== "checked") tab.click();
      if (arg === "terminal") {
        await wait(
          () =>
            document.querySelector(
              ".worker-pane-scroll[data-view='terminal'] .runs-terminal-frame",
            ),
          "worker terminal frame",
        );
      } else {
        await wait(
          () =>
            document.querySelector(
              ".worker-pane-scroll[data-view='conversation']",
            ),
          "worker conversation view",
        );
      }
    }
    if (
      arg === "start" ||
      arg === "start-account" ||
      arg === "start-dsh" ||
      arg === "start-dsh-model" ||
      arg === "start-dsh-model-open"
    ) {
      const summary = await wait(
        () => document.querySelector(".worker-dock .worker-dock-summary"),
        "finished worker summary",
      );
      summary.click();
      const trigger = await wait(
        () =>
          document.querySelector(
            ".worker-pane button[aria-label='New Worker']",
          ),
        "New Worker button",
      );
      trigger.click();
      await wait(
        () =>
          document.querySelector(".worker-start-dialog .worker-choice-group"),
        "New Worker dialog options",
      );
      if (arg === "start-account") {
        const choice = await wait(
          () =>
            [
              ...document.querySelectorAll(
                ".worker-start-dialog .worker-choice",
              ),
            ].find((button) => (button.textContent || "").includes("Claude 2")),
          "Claude 2 account choice",
        );
        choice.click();
        await wait(
          () => choice.getAttribute("data-state") === "checked",
          "Claude 2 account chosen",
        );
      }
      if (arg.startsWith("start-dsh")) {
        const choice = await wait(
          () =>
            [
              ...document.querySelectorAll(
                ".worker-start-dialog .worker-choice",
              ),
            ].find((button) =>
              (button.textContent || "").includes("DeepSeek Harness"),
            ),
          "DeepSeek Harness engine choice",
        );
        await wait(() => {
          const text = choice.textContent || "";
          return (
            text.includes("Installed version") ||
            text.includes("Not found on the main device") ||
            text.includes("Install state unknown")
          );
        }, "DeepSeek Harness install state");
        if (choice.getAttribute("data-disabled") === null) {
          choice.click();
          await wait(
            () => choice.getAttribute("data-state") === "checked",
            "DeepSeek Harness chosen",
          );
          await wait(
            () => {
              const field = document.querySelector(
                ".worker-start-dialog .worker-start-model",
              );
              const state = field?.getAttribute("data-model-state");
              return (
                state === "ready" ||
                state === "empty" ||
                state === "unavailable"
              );
            },
            "DeepSeek Harness models",
          );
          if (arg.startsWith("start-dsh-model")) {
            const dialog = document.querySelector(".worker-start-dialog");
            if (dialog) dialog.scrollTop = dialog.scrollHeight;
            await wait(
              () => {
                const field = document.querySelector(
                  ".worker-start-dialog .worker-start-model",
                );
                const box = field?.getBoundingClientRect();
                const dialog = document.querySelector(".worker-start-dialog");
                if (!box || !dialog) return false;
                const dialogBox = dialog.getBoundingClientRect();
                return (
                  box.top >= dialogBox.top &&
                  box.bottom <= dialogBox.bottom
                );
              },
              "DeepSeek Harness model field",
            );
            if (arg === "start-dsh-model-open") {
              document
                .querySelector(".worker-start-dialog .worker-start-model-trigger")
                .dispatchEvent(
                  new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
                );
              await wait(
                () => document.querySelector(".model-picker-menu [role='menuitemradio']"),
                "DeepSeek Harness model menu",
              );
            }
          }
        } else {
          await wait(
            () =>
              document.querySelector(
                ".worker-start-dialog .worker-start-install-command",
              ),
            "DeepSeek Harness install requirement",
          );
        }
      }
    }
    if (arg === "switch-account") {
      const summary = await wait(
        () => document.querySelector(".worker-dock .worker-dock-summary"),
        "finished worker summary",
      );
      summary.click();
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-row")].find((button) =>
            (button.textContent || "").includes("Audit container logs"),
          ),
        "Claude worker row",
      );
      row.click();
      const actions = await wait(
        () =>
          document.querySelector(
            ".worker-pane button[aria-label='Worker actions']",
          ),
        "Worker actions button",
      );
      actions.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      const sub = await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find((item) =>
            (item.textContent || "").includes("Switch account"),
          ),
        "Switch account item",
      );
      sub.focus();
      sub.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      await wait(
        () =>
          [...document.querySelectorAll("[role='menuitem']")].find((item) =>
            (item.textContent || "").includes("Claude 2"),
          ),
        "Claude 2 in the account menu",
      );
      return true;
    }
    if (arg === "codex-sign-in" || arg === "codex-signing-in") {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find(
            (button) =>
              (button.textContent || "").includes("Fix the flaky login test"),
          ),
        "Codex worker row",
      );
      row.click();
      const button = await wait(
        () => document.querySelector(".worker-pane .worker-pane-signin button"),
        "Sign in to Codex button",
      );
      if (arg === "codex-signing-in") {
        button.click();
        await wait(
          () =>
            document.querySelector(
              ".worker-pane .worker-pane-signin .models-signin",
            ),
          "Codex sign-in strip",
        );
      }
    }
    if (arg === "stream" || arg === "claude-stream") {
      const title =
        arg === "stream"
          ? "Stream the release notes"
          : "Summarize the training logs";
      const row = await wait(
        () =>
          [...document.querySelectorAll(".worker-dock .worker-row")].find(
            (button) => (button.textContent || "").includes(title),
          ),
        "streaming worker row",
      );
      row.click();
      await wait(
        () => document.querySelector('.worker-pane [data-streaming="true"]'),
        "growing assistant bubble",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "draft-card") {
    const bot = await wait(
      () =>
        [...document.querySelectorAll(".sidebar button")].find((button) =>
          (button.getAttribute("aria-label") || "").startsWith("Operations"),
        ),
      "Operations server bot",
    );
    bot.click();
    await wait(
      () =>
        document.querySelectorAll(".thread-scroll .draft-card").length === 8,
      "eight draft cards",
    );
    if (arg === "details") {
      const card = document.querySelector(
        ".draft-card[data-message-id='draft:fake-draft-table-observed']",
      );
      const toggle = await wait(
        () => card?.querySelector(".draft-card-details-toggle"),
        "draft Details toggle",
      );
      toggle.click();
      await wait(
        () => card?.querySelector(".draft-card-details-body table"),
        "draft Details rows",
      );
    }
    if (document.querySelector(".assistant[data-rail='open']")) {
      document
        .querySelector(".titlebar [aria-controls='bot-info-rail']")
        .click();
      await wait(
        () => document.querySelector(".assistant[data-rail='closed']"),
        "activity rail hidden",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "secret-card") {
    await enterState("draft-card", null, mac);
    const card = await wait(
      () =>
        document.querySelector(
          `.secret-card[data-message-id='secret:fake-${arg}']`,
        ),
      `${arg} secret card`,
    );
    const input = card.querySelector("input");
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(input, "sk-test-not-a-real-key");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const save = await wait(() => {
      const button = card.querySelector("button[type='submit']");
      return button && !button.disabled ? button : null;
    }, "Save enabled");
    save.click();
    await wait(
      () => card.querySelector(".secret-card-error"),
      "secret card error",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "connect-apps") {
    const open = await wait(
      () => document.querySelector("button[aria-label^='Connect apps']"),
      "Connect apps",
    );
    open.click();
    await wait(
      () => document.querySelector(".connect-apps"),
      "connect apps dialog",
    );
    await wait(
      () =>
        document.querySelector("input[aria-label='Search apps and skills']"),
      "search apps",
    );
    const assertUnframedMark = (mark, name) => {
      const style = getComputedStyle(mark);
      if (
        style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
        style.borderRadius !== "0px" ||
        style.boxShadow !== "none"
      ) {
        throw new Error(
          `${name} mark should have no background or rounded clipping`,
        );
      }
      return style;
    };
    if (arg === "marks") {
      for (const name of [
        "Gmail",
        "Google Calendar",
        "Google Drive",
        "Google Docs",
        "Google Sheets",
        "Google Slides",
        "Code hosting",
      ]) {
        const mark = await wait(
          () =>
            document.querySelector(
              `.connect-app-open[aria-label="${name}"] svg.app-mark-logo`,
            ),
          `${name} mark`,
        );
        const style = assertUnframedMark(mark, name);
        if (name === "Code hosting") {
          const dark = document.documentElement.dataset.theme === "dark";
          const expectedFill = dark ? style.color : "rgb(24, 23, 23)";
          if (style.fill !== expectedFill) {
            throw new Error(
              "GitHub mark should use a contrasting fill in each theme",
            );
          }
        }
      }
    }
    if (arg === "open") {
      await new Promise((resolve) => setTimeout(resolve, 600));
      const close = document.querySelector(
        ".connect-apps button[aria-label='Close']",
      );
      if (document.activeElement !== close) {
        throw new Error("expected Close button to keep initial focus");
      }
      if (document.querySelector(".tooltip, [role='tooltip']")) {
        throw new Error("unexpected tooltip shown when Connect apps opened");
      }
      return true;
    }
    if (arg === "figma") {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) => button.getAttribute("aria-label") === "Figma",
          ),
        "Figma",
      );
      row.click();
      await wait(
        () =>
          document.querySelector("input[aria-label='Personal access token']"),
        "Figma token field",
      );
      await wait(
        () =>
          document.querySelector(".connect-apps-way-note .connect-apps-link"),
        "Figma token link",
      );
    }
    if (
      arg === "registration-refused" ||
      arg === "registration-refused-token"
    ) {
      globalThis.__classifyConnectPace = "registration-refused";
      const card = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-card")].find((item) =>
            item.querySelector(".connect-app-open[aria-label='Figma']"),
          ),
        "Figma card",
      );
      card.querySelector(".connect-app-connect").click();
      await wait(
        () => document.querySelector(".connect-apps-error[role='alert']"),
        "registration refusal",
      );
      if (arg === "registration-refused-token") {
        const use = await wait(
          () =>
            [...document.querySelectorAll("button")].find(
              (button) =>
                button.textContent.trim() === "Use Figma (access token)",
            ),
          "use token button",
        );
        use.click();
        await wait(
          () =>
            document.querySelector("input[aria-label='Personal access token']"),
          "Figma token field",
        );
      }
      delete globalThis.__classifyConnectPace;
    }
    const chip = { empty: "More", productivity: "Productivity" }[arg];
    if (chip !== undefined) {
      const category = await wait(
        () =>
          [...document.querySelectorAll(".connect-apps-chip")].find(
            (button) => button.textContent.trim() === chip,
          ),
        `${chip} category`,
      );
      category.click();
    }
    if (arg === "empty") {
      await wait(
        () => document.querySelector(".connect-apps-empty"),
        "empty apps",
      );
    }
    if (arg === "productivity") {
      await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) => button.getAttribute("aria-label") === "Flow",
          ),
        "Flow card",
      );
    }
    const googleDetails = {
      "google-docs": { title: "Google Docs", ownClient: false },
      "google-docs-own-client": { title: "Google Docs", ownClient: true },
      "google-sheets": { title: "Google Sheets", ownClient: false },
      "google-slides": { title: "Google Slides", ownClient: false },
    };
    const googleDetail = googleDetails[arg];
    if (googleDetail !== undefined) {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) =>
              button.getAttribute("aria-label") === googleDetail.title,
          ),
        googleDetail.title,
      );
      row.click();
      await wait(
        () => document.querySelector("[data-view=detail]"),
        `${googleDetail.title} detail`,
      );
      await wait(
        () =>
          [...document.querySelectorAll("button")].find(
            (button) =>
              button.getAttribute("aria-label") ===
              `Connect ${googleDetail.title}`,
          ),
        `Connect ${googleDetail.title}`,
      );
      if (document.querySelector("input[aria-label='Gateway URL']")) {
        throw new Error(
          `${googleDetail.title} should have no Gateway URL field`,
        );
      }
      await wait(
        () => document.querySelector(".connect-apps-way-note"),
        `${googleDetail.title} unverified note`,
      );
      const own = await wait(
        () =>
          document.querySelector(
            "button[role=switch][aria-label='Use my own Google client']",
          ),
        `${googleDetail.title} own client switch`,
      );
      if (googleDetail.ownClient) {
        own.click();
        await wait(
          () => document.querySelector(".connect-apps .google-client-guide"),
          `${googleDetail.title} Google client guide`,
        );
        if (document.querySelector("input[aria-label='Gateway URL']")) {
          throw new Error(
            `${googleDetail.title} own-client detail should have no Gateway URL field`,
          );
        }
      }
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    const openGmail = async () => {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) => button.getAttribute("aria-label") === "Gmail",
          ),
        "Gmail",
      );
      row.click();
      await wait(
        () => document.querySelector("[data-view=detail]"),
        "app detail",
      );
    };
    if (
      [
        "detail",
        "detail-google",
        "gateway",
        "connecting",
        "error",
        "toast",
        "own-client",
        "needs-client",
      ].includes(arg)
    ) {
      await openGmail();
    }
    if (["gateway", "connecting", "error", "toast"].includes(arg)) {
      const field = await wait(
        () => document.querySelector("input[aria-label='Gateway URL']"),
        "Gateway URL field",
      );
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(field, "https://gateway.example.com");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(
        () => field.value === "https://gateway.example.com",
        "Gateway URL filled",
      );
    }
    if (arg === "detail-google") {
      await wait(
        () => document.querySelector(".connect-apps-way-note"),
        "unverified app note",
      );
    }
    if (arg === "own-client") {
      const own = await wait(
        () =>
          document.querySelector(
            "button[role=switch][aria-label='Use my own Google client']",
          ),
        "own Google client switch",
      );
      own.click();
      await wait(
        () => document.querySelector(".connect-apps .google-client-guide"),
        "Google client guide",
      );
    }
    if (
      [
        "icloud",
        "icloud-password",
        "icloud-allowed",
        "icloud-permissions",
      ].includes(arg)
    ) {
      delete globalThis.__classifyConnectPace;
      const row = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) => button.getAttribute("aria-label") === "iCloud",
          ),
        "iCloud",
      );
      row.click();
      await wait(
        () =>
          document.querySelector(
            "button[aria-label='Allow iCloud on Test Mac']",
          ),
        "Allow on this Mac",
      );
    }
    if (arg === "icloud-password") {
      const password = await wait(
        () =>
          [...document.querySelectorAll(".connect-apps-act .link-button")].find(
            (item) =>
              item.textContent.trim() ===
              "Use an app-specific password instead",
          ),
        "app-specific password link",
      );
      password.click();
      await wait(
        () => document.querySelector("input[aria-label='Apple ID email']"),
        "Apple ID field",
      );
    }
    if (arg === "icloud-allowed" || arg === "icloud-permissions") {
      document
        .querySelector("button[aria-label='Allow iCloud on Test Mac']")
        .click();
      await wait(
        () => document.querySelector(".connect-apps-access"),
        "Mac access report",
      );
      await wait(
        () =>
          document.querySelector(
            ".connect-apps-section[aria-label='Permissions']",
          ),
        "permissions",
      );
    }
    if (arg === "icloud-permissions") {
      const section = ".connect-apps-section[aria-label='Permissions']";
      document.querySelector(`${section} > .connect-fold-toggle`).click();
      const mail = await wait(
        () =>
          [
            ...document.querySelectorAll(`${section} .connect-fold-toggle`),
          ].find((button) => button.textContent.startsWith("Mail")),
        "Mail permissions",
      );
      mail.click();
      await wait(
        () =>
          document.querySelector(
            "select[aria-label='Rule for every Write tool in Mail']",
          ),
        "Mail rules",
      );
    }
    if (arg === "iphone" || arg === "iphone-ready") {
      delete globalThis.__classifyConnectPace;
      const row = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) => button.getAttribute("aria-label") === "iPhone",
          ),
        "iPhone",
      );
      row.click();
      await wait(
        () =>
          document.querySelector(
            "button[aria-label='Connect the iPhone on Test Mac']",
          ),
        "Connect the iPhone",
      );
    }
    if (arg === "iphone-ready") {
      document
        .querySelector("button[aria-label='Connect the iPhone on Test Mac']")
        .click();
      await wait(
        () => document.querySelector(".connect-apps-access"),
        "iPhone access report",
      );
    }
    if (arg === "connecting") globalThis.__classifyConnectPace = "hang";
    if (arg === "error") globalThis.__classifyConnectPace = "fail";
    if (arg === "toast") delete globalThis.__classifyConnectPace;
    if (arg === "needs-client")
      globalThis.__classifyConnectPace = "needs-client";
    if (["connecting", "error", "toast", "needs-client"].includes(arg)) {
      const connect = await wait(
        () => document.querySelector("button[aria-label='Connect Gmail']"),
        "Connect Gmail",
      );
      connect.click();
    }
    if (arg === "connecting") {
      await wait(
        () => document.querySelector("[data-connect=connecting]"),
        "connecting",
      );
    }
    if (arg === "error") {
      await wait(
        () => document.querySelector(".connect-apps-error"),
        "connect error",
      );
    }
    if (arg === "needs-client") {
      await wait(
        () => document.querySelector(".connect-apps .google-client-guide"),
        "Google client guide",
      );
      delete globalThis.__classifyConnectPace;
    }
    if (arg === "toast") {
      await wait(
        () => document.querySelector(".connect-apps-toast"),
        "added toast",
      );
    }
    const openApp = async (title) => {
      const card = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) => button.getAttribute("aria-label") === title,
          ),
        title,
      );
      card.click();
      await wait(
        () => document.querySelector("[data-view=detail]"),
        `${title} detail`,
      );
      await wait(
        () =>
          document.querySelector(
            ".connect-apps-section[aria-label='Accounts']",
          ),
        `${title} accounts`,
      );
    };
    if (arg === "attention") {
      await wait(
        () => document.querySelector(".connect-apps-attention"),
        "attention banner",
      );
    }
    if (arg === "accounts" || arg === "permissions") {
      await openApp("Notes");
    }
    if (arg === "add-account" || arg === "add-account-waiting") {
      await openApp("Google Drive");
      const add = await wait(
        () =>
          document.querySelector(
            "button[aria-label='Add Google Drive account']",
          ),
        "Add Google Drive account",
      );
      add.click();
      await wait(
        () => document.querySelector(".connector-signin"),
        "sign-in form",
      );
    }
    if (arg === "add-account-waiting") {
      globalThis.__classifyConnectPace = "hang";
      const submit = await wait(
        () =>
          document.querySelector(
            ".connector-signin button[type='submit']:not(:disabled)",
          ),
        "Sign in button",
      );
      submit.click();
      await wait(
        () =>
          document.querySelector(
            ".connector-signin button[aria-busy='true']",
          ) &&
          document.querySelector(
            ".connector-signin-footer .status-line[data-tone='pending']",
          ),
        "waiting for browser",
      );
      delete globalThis.__classifyConnectPace;
    }
    if (arg === "permissions") {
      const toggle = await wait(
        () =>
          document.querySelector(
            ".connect-apps-section[aria-label='Permissions'] > .connect-fold-toggle",
          ),
        "permissions",
      );
      toggle.click();
      const each = await wait(
        () =>
          [
            ...document.querySelectorAll(
              ".connect-apps-section[aria-label='Permissions'] .connect-fold-toggle",
            ),
          ].find((button) => button.textContent.trim() === "Each tool"),
        "Each tool",
      );
      each.click();
      await wait(
        () =>
          document.querySelector("select[aria-label='Rule for create page']"),
        "tool rules",
      );
    }
    if (arg === "account-error") {
      const list = await wait(
        () =>
          [...document.querySelectorAll("button")].find((button) =>
            /connected/.test(button.textContent || ""),
          ),
        "connected list",
      );
      list.click();
      await wait(
        () => document.querySelector("[data-view=connected]"),
        "connected apps",
      );
      await openApp("Team chat");
      await wait(
        () => document.querySelector(".connect-account[data-focused=true]"),
        "failing row",
      );
    }
    if (arg === "custom") {
      const entry = await wait(
        () =>
          document.querySelector("button[aria-label='Add a custom connector']"),
        "custom connector entry",
      );
      entry.click();
      await wait(
        () => document.querySelector(".connect-apps .settings-card"),
        "custom connector form",
      );
    }
    if (
      arg === "connected" ||
      arg === "connected-attention" ||
      arg === "custom-icon"
    ) {
      const list = await wait(
        () =>
          [...document.querySelectorAll("button")].find((button) =>
            /connected/.test(button.textContent || ""),
          ),
        "connected list",
      );
      list.click();
      await wait(
        () => document.querySelector("[data-view=connected]"),
        "connected apps",
      );
    }
    if (arg === "connected-attention") {
      await wait(
        () => document.querySelector(".connect-app-attention"),
        "attention rows",
      );
    }
    if (arg === "custom-icon") {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".connect-app-open")].find(
            (button) =>
              button.getAttribute("aria-label") === "Team wiki" &&
              button.querySelector("img.app-mark-image"),
          ),
        "Team wiki icon row",
      );
      row.click();
      const mark = await wait(
        () =>
          document.querySelector(
            "[data-view=detail] .connect-apps-hero img.app-mark-image",
          ),
        "Team wiki icon",
      );
      if (assertUnframedMark(mark, "Team wiki").objectFit !== "contain") {
        throw new Error("custom connector image should fit without stretching");
      }
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "connection-error") {
    await enterState("settings", "Connection", mac);
    const setInput = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      if (setter) setter.call(input, value);
      else input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const findButton = (name) =>
      wait(
        () =>
          [...document.querySelectorAll(".modal button")].find(
            (el) => el.textContent.trim() === name && !el.disabled,
          ) ?? null,
        `${name} button`,
      );
    if (arg === "pair") {
      const address = await wait(
        () =>
          document.querySelector(
            ".modal input[aria-label='Classify Server address']",
          ),
        "server address field",
      );
      setInput(address, "wss://classify.example.com");
      const code = await wait(
        () => document.querySelector(".modal input[aria-label='Pairing code']"),
        "pairing code field",
      );
      setInput(code, "USED01");
      (await findButton("Pair")).click();
    } else {
      (await findButton("Change address")).click();
      const address = await wait(
        () =>
          document.querySelector(
            ".modal input[aria-label='New server address']",
          ),
        "new address field",
      );
      setInput(address, "wss://other.example.com");
      (await findButton("Save")).click();
    }
    await wait(
      () => document.querySelector(".modal .status-line[data-tone='error']"),
      "connection error status line",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "connection-link") {
    await enterState("settings", "Connection", mac);
    const input = await wait(
      () => document.querySelector("input[aria-label='Pairing link']"),
      "pairing link field",
    );
    const value =
      arg === "valid"
        ? "classify://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=https%3A%2F%2Frelay.example.com&c=ABCDE-FGHJK"
        : "not a link";
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (arg === "invalid") {
      await wait(() => document.querySelector("[role='alert']"), "link error");
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "connection-change") {
    await enterState("settings", "Connection", mac);
    const change = await wait(
      () =>
        [...document.querySelectorAll(".modal button")].find(
          (el) => el.textContent.trim() === "Change address",
        ),
      "Change address button",
    );
    change.click();
    if (arg === "ssh") {
      const ssh = await wait(
        () =>
          [...document.querySelectorAll(".modal [role='radio']")].find(
            (el) => el.textContent.trim() === "Over ssh",
          ),
        "Over ssh choice",
      );
      ssh.click();
      await wait(
        () => document.querySelector("input[aria-label='ssh host']"),
        "ssh host field",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "home") {
    const home = await wait(
      () => document.querySelector(".sidebar-home button"),
      "Home sidebar item",
    );
    home.click();
    await wait(
      () =>
        document.querySelectorAll(".home-view .home-card").length >= 4 &&
        document.querySelector(".home-usage-cost") &&
        document.querySelector(".home-device-metrics"),
      "Home cards",
      10000,
    );
    if (arg === "sheet") {
      const showAll = await wait(
        () =>
          document.querySelector(
            ".home-card-approvals .home-card-head .home-link-button",
          ),
        "Home approvals Show all",
      );
      showAll.click();
      await wait(
        () => document.querySelector(".home-sheet"),
        "Home approvals sheet",
      );
    } else if (arg === "todos") {
      const more = await wait(
        () => document.querySelector(".home-todo-more"),
        "Home todos Show more",
      );
      more.click();
      await wait(
        () => document.querySelectorAll(".home-todo-row").length > 5,
        "expanded Home todos",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "devices") {
    await enterState("settings", "Devices", mac);
    const button = (root, name) =>
      [...root.querySelectorAll("button")].find(
        (el) =>
          (el.getAttribute("aria-label") ?? el.textContent.trim()) === name &&
          !el.disabled,
      );
    if (arg === "cua-warning") {
      await wait(
        () => document.querySelector(".devices-computer[data-tone='warn']"),
        "cua-driver warning",
      );
    } else if (arg === "revoke") {
      const revoke = await wait(
        () => button(document, "Revoke mac"),
        "Revoke mac",
      );
      revoke.click();
      await wait(
        () => document.querySelector("[role='alertdialog'].confirm-dialog"),
        "the revoke dialog",
      );
    } else if (arg === "go-back") {
      const back = await wait(
        () => button(document, "Go back to Laptop"),
        "Go back",
      );
      back.click();
      await wait(
        () => document.querySelector("[role='alertdialog'].old-main-dialog"),
        "the Go back dialog",
      );
    } else {
      const make = await wait(
        () => button(document, "Make this the main device…"),
        "Make this the main device",
      );
      make.click();
      const dialog = await wait(
        () => document.querySelector("[role='dialog'].main-move-dialog"),
        "the move dialog",
      );
      (await wait(() => button(dialog, "Check"), "Check")).click();
      await wait(() => dialog.querySelector(".main-move-check"), "the check");
      if (arg !== "check") {
        (await wait(() => button(dialog, "Move"), "Move")).click();
        await wait(
          () => dialog.getAttribute("data-step") === "confirm",
          "the confirmation",
        );
      }
      if (arg === "move" || arg === "done") {
        (await wait(() => button(dialog, "Move"), "Move to confirm")).click();
        await wait(
          () =>
            dialog.querySelector(
              arg === "done"
                ? ".main-move-tally"
                : ".place-stage[data-state='running'], .place-stage[data-state='failed']",
            ),
          "the move rows",
        );
      }
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "mac-other") {
    const other = await wait(
      () => document.querySelector(".mac-setup-other"),
      "Use a main device on another computer",
    );
    other.click();
    await wait(
      () => document.querySelector(".mac-setup .place-cards"),
      "the other place cards",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "place") {
    const card = await wait(
      () => document.querySelector(`.place-card[data-choice='${arg}']`),
      `the ${arg} card`,
    );
    card.click();
    const dialog = await wait(
      () => document.querySelector("[role='dialog'].place-dialog"),
      "the place dialog",
    );
    if (arg === "ssh") {
      const host = dialog.querySelector("input[aria-label='ssh host']");
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setValue.call(host, "test-box");
      host.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const start = await wait(
      () =>
        [...dialog.querySelectorAll("button")].find(
          (el) =>
            el.textContent.trim() === "Install and connect" && !el.disabled,
        ),
      "Install and connect",
    );
    start.click();
    await wait(
      () =>
        dialog.querySelector(
          arg === "ssh"
            ? ".place-stage[data-state='running']"
            : ".place-stage-line[role='alert']",
        ),
      "the stage rows",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "import-settings") {
    await enterState("settings", "Import", mac);
    const setSelect = (el, value) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value",
      )?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const source = await wait(
      () => document.querySelector(".modal select[aria-label='Source']"),
      "import source",
    );
    if (arg === "grok") {
      setSelect(source, "grok-bot");
      await wait(
        () =>
          [...document.querySelectorAll(".modal button")].find(
            (el) => el.textContent.trim() === "Save the export skill",
          ),
        "Save the export skill",
      );
      await wait(
        () =>
          [
            ...document.querySelectorAll(".modal .settings-row-description"),
          ].some((el) =>
            el.textContent.includes("Export my bots for Classify"),
          ),
        "export skill line",
      );
    } else {
      const bot = await wait(
        () => document.querySelector(".modal select[aria-label='Bot']"),
        "import bot",
      );
      setSelect(bot, "chief");
      const label = arg === "done" || arg === "conflict" ? "Import" : "Check";
      const button = await wait(
        () =>
          [...document.querySelectorAll(".import-actions button")].find(
            (el) => el.textContent.trim() === label && !el.disabled,
          ) ?? null,
        label,
      );
      button.click();
      if (arg === "conflict") {
        await wait(
          () =>
            [...document.querySelectorAll(".modal [role='alert']")].some(
              (el) => el.textContent.trim() === "An import is already running",
            ),
          "import conflict",
        );
      } else {
        await wait(
          () => document.querySelector(".modal [aria-label='Report']"),
          "import report",
        );
        if (arg === "done") {
          await wait(
            () =>
              [...document.querySelectorAll(".modal [role='status']")].some(
                (el) => el.textContent.trim() === "Imported.",
              ),
            "imported",
          );
        }
      }
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "usage") {
    chord(",", "Comma");
    const tab = await wait(
      () =>
        [...document.querySelectorAll(".modal [role='tab']")].find(
          (el) => el.textContent.trim() === "Usage",
        ),
      "usage tab",
    );
    tab.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    tab.click();
    await wait(
      () => tab.getAttribute("aria-selected") === "true",
      "usage tab selected",
    );
    const panel = await wait(
      () => document.querySelector(".usage-panel"),
      "usage panel",
    );
    if (arg === "compact") {
      const compact = [...panel.querySelectorAll(".segment")].find(
        (el) => (el.textContent || "").trim() === "Compact",
      );
      if (!compact) throw new Error("missing Compact segment");
      compact.click();
      await wait(
        () => document.querySelector(".usage-panel[data-view='compact']"),
        "compact usage",
      );
    } else if (arg === "detail") {
      const row = await wait(
        () => document.querySelector("button.usage-row[data-agent='claude']"),
        "claude usage",
      );
      row.click();
      await wait(
        () => document.querySelector(".usage-panel[data-view='detail']"),
        "usage detail",
      );
    } else if (arg === "error") {
      await wait(
        () =>
          document.querySelector(
            ".usage-panel[data-view='error'] [role='alert']",
          ),
        "usage error",
      );
    } else {
      await wait(
        () => document.querySelector(".usage-panel[data-view='detailed']"),
        "detailed usage",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "notes") {
    const hook = window.__classifyNotes;
    if (!hook) throw new Error("notes audit hook is missing");
    hook.reset();
    const type = (field, value) => {
      const proto =
        field instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const button = (root, label) =>
      wait(
        () =>
          [...root.querySelectorAll("button")].find(
            (el) => el.textContent.trim() === label && !el.disabled,
          ),
        `the ${label} button`,
      );
    if (arg === "outdated") {
      hook.outdated();
      await hook.open("Plan.md");
      await wait(
        () => document.querySelector(".notes-outdated .update-needed"),
        "the update notice",
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    if (arg === "demo") {
      await hook.open("Weekly report.md");
      await wait(
        () =>
          document.querySelector(".notes-note-title")?.textContent ===
            "Weekly report" && document.querySelector(".notes-note"),
        "the Weekly report note",
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    await hook.open("Plan.md");
    const note = await wait(
      () =>
        document.querySelector(".notes-note-title")?.textContent === "Plan" &&
        document.querySelector(".notes-note"),
      "the Plan note",
    );
    if (arg === "edit" || arg === "stale") {
      (await button(note, "Edit")).click();
      const editor = await wait(
        () => note.querySelector(".notes-editor"),
        "the note editor",
      );
      if (arg === "stale") {
        hook.touch("Plan.md");
        type(editor, `${editor.value}\n- [ ] Draft the release notes`);
        (await button(note, "Save")).click();
        await wait(
          () => note.querySelector(".notes-stale"),
          "the stale write message",
        );
      }
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "web-search") {
    await enterState("settings", "Keys", mac);
    const add = await wait(
      () =>
        [...document.querySelectorAll(".modal button")].find(
          (el) =>
            el.getAttribute("aria-label") === "Add Brave Search" &&
            !el.disabled,
        ),
      "the Add Brave Search button",
    );
    add.click();
    const field = await wait(
      () => document.querySelector(".websearch-form .websearch-secret-input"),
      "the Brave Search key field",
    );
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(field, "test-wrong-key");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const save = await wait(
      () =>
        document.querySelector(
          ".websearch-form button[type='submit']:not(:disabled)",
        ),
      "the Save button",
    );
    save.click();
    await wait(
      () => document.querySelector(".websearch-field-error"),
      "the refused key message",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "selection") {
    if (arg === "pdf" || arg === "text")
      await enterState("file-pane", arg, mac);
    const sel = getSelection();
    const textIn = (selector) => {
      const el = document.querySelector(selector);
      const walker = el && document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker?.nextNode(); node; node = walker.nextNode())
        if (/\w{4}/.test(node.textContent)) return node;
      throw new Error(`no text in ${selector}`);
    };
    const selected = (selector) => {
      const range = document.createRange();
      range.selectNodeContents(textIn(selector));
      sel.removeAllRanges();
      sel.addRange(range);
      const text = sel.toString();
      sel.removeAllRanges();
      return text;
    };
    const content = {
      chat: [".bubble", ".markdown pre code"],
      pdf: [".file-pdf .textLayer"],
      text: [".file-text .cm-line"],
    }[arg];
    const chrome = {
      chat: [".bot-row-name", ".titlebar", ".day-stamp"],
      pdf: [".file-pane-name"],
      text: [".file-pane-name"],
    }[arg];
    for (const selector of [...content, ...chrome])
      await wait(() => {
        try {
          return textIn(selector);
        } catch {
          return null;
        }
      }, selector);
    for (const selector of content) {
      const expected = textIn(selector).textContent.trim();
      if (selected(selector).trim() !== expected)
        throw new Error(`${selector} text cannot be selected`);
      const cursor = getComputedStyle(textIn(selector).parentElement).cursor;
      if (cursor !== "auto" && cursor !== "text")
        throw new Error(`${selector} shows the ${cursor} cursor over text`);
    }
    for (const selector of chrome) {
      if (selected(selector) !== "")
        throw new Error(`${selector} text can be selected`);
      const cursor = getComputedStyle(textIn(selector).parentElement).cursor;
      if (cursor === "auto" || cursor === "text")
        throw new Error(`${selector} shows the text cursor`);
    }
    if (arg === "chat") {
      const input = document.querySelector(".composer-input");
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      ).set;
      setter.call(input, "Copy this draft");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(() => !input.matches(":placeholder-shown"), "typed draft");
      if (getComputedStyle(input).userSelect === "none")
        throw new Error("typed draft cannot be selected");
      setter.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      sel.collapse(textIn(".bubble"), 1);
      document.execCommand("selectAll");
      const all = sel.toString();
      sel.removeAllRanges();
      const sidebarName = textIn(".bot-row-name").textContent.trim();
      if (
        !all.includes(textIn(".bubble").textContent) ||
        all.includes(sidebarName)
      )
        throw new Error(`Select All took chrome text: ${all.slice(0, 80)}`);
    }
    return;
  }
  if (action === "file-pane") {
    const hook = window.__classifyDocuments;
    if (!hook) throw new Error("documents audit hook is missing");
    const kind = arg === "pdf-find" || arg === "pdf-wide" ? "pdf" : arg;
    await hook.openFile(kind);
    const ready = {
      pdf: () =>
        document.querySelectorAll(".file-pdf .textLayer span").length > 0,
      text: () => document.querySelector(".file-text .cm-content .cm-line"),
      csv: () => document.querySelector(".file-table td"),
      json: () => document.querySelector(".file-json .cm-content .cm-line"),
      office: () =>
        document.querySelector(".file-docx .file-docx-pages section.docx p"),
      image: () => document.querySelector(".file-image img")?.complete || null,
      audio: () =>
        document.querySelector(".file-media audio")?.readyState >= 1 || null,
      video: () => {
        const video = document.querySelector(".file-media video");
        return video && video.readyState >= 4 && video.networkState === 1
          ? true
          : null;
      },
      unknown: () => document.querySelector(".file-card"),
    }[kind];
    await wait(() => (ready() ? true : null), `${kind} file pane`, 15000);
    if (arg === "office") {
      const pages = document.querySelector(".file-docx-pages");
      const scroller = document.querySelector(".file-docx-scroll");
      const sections = pages?.querySelectorAll("section.docx");
      if (!pages || !scroller || !sections || sections.length < 2)
        throw new Error("DOCX pages are missing");
      if (!pages.querySelector("table"))
        throw new Error("DOCX table is missing");
      const image = pages.querySelector("img");
      await wait(
        () => image && image.complete && image.naturalWidth > 0,
        "DOCX embedded image",
      );
      const page = sections[0];
      if (getComputedStyle(page).userSelect !== "text")
        throw new Error("DOCX text is not selectable");
      const label =
        document.querySelector(".file-docx-scale")?.textContent || "";
      if (!/%$/.test(label)) throw new Error("DOCX zoom label is missing");
      if (
        page.getBoundingClientRect().width >
        scroller.getBoundingClientRect().width + 1
      )
        throw new Error("DOCX page is wider than the pane");
    }
    if (arg === "pdf") {
      const scaleOf = () => {
        const viewer = document.querySelector(".file-pdf .pdfViewer");
        const factor = viewer
          ? parseFloat(
              getComputedStyle(viewer).getPropertyValue("--scale-factor"),
            )
          : Number.NaN;
        return factor / (96 / 72);
      };
      const labelText = () =>
        document.querySelector(".file-pdf-scale")?.textContent || "";
      const container = document.querySelector(".file-pdf-scroll");
      const panel = document.querySelector(".file-pdf");
      const pane = panel?.closest(".workspace-pane");
      if (!container || !panel || !pane)
        throw new Error("PDF viewer is missing");
      const initial = scaleOf();
      const initialScroll = {
        top: container.scrollTop,
        left: container.scrollLeft,
      };
      if (!(initial > 0)) throw new Error("PDF scale is not reported");
      await new Promise((resolve) => setTimeout(resolve, 500));
      pane.focus();
      for (let step = 0; step < 2; step += 1)
        pane.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "=",
            code: "Equal",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      await wait(
        () => Math.abs(scaleOf() / initial - 1.2 ** 2) < 1e-3,
        "PDF zoom shortcut",
      );
      await wait(
        () => labelText() === `${Math.round(scaleOf() * 100)}%`,
        "PDF zoom label",
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      const beforePinch = scaleOf();
      for (let step = 0; step < 10; step += 1)
        container.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -4,
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      await wait(
        () => Math.abs(scaleOf() / beforePinch - Math.exp(40 / 300)) < 1e-3,
        "PDF pinch zoom",
      );
      await wait(
        () => labelText() === `${Math.round(scaleOf() * 100)}%`,
        "PDF pinch label",
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      const spans = [...document.querySelectorAll(".file-pdf .textLayer span")];
      const target = spans.at(-1);
      if (!target) throw new Error("PDF text layer is empty");
      const view = container.getBoundingClientRect();
      const spot = target.getBoundingClientRect();
      container.scrollTop +=
        spot.top - (view.top + view.height / 2 - spot.height / 2);
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      container.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -40,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      const after = target.getBoundingClientRect();
      const bounds = container.getBoundingClientRect();
      if (
        after.bottom <= bounds.top ||
        after.top >= bounds.bottom ||
        after.right <= bounds.left ||
        after.left >= bounds.right
      )
        throw new Error("PDF zoom moved the visible text off screen");
      document.querySelector(".file-pdf-scale")?.click();
      await wait(
        () => Math.abs(scaleOf() - initial) < 1e-3,
        "PDF fit width reset",
      );
      container.scrollTop = initialScroll.top;
      container.scrollLeft = initialScroll.left;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (arg === "pdf-find" || arg === "pdf-wide") {
      const input = document.querySelector(".file-pdf-find input");
      if (!input) throw new Error("PDF find box is missing");
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(input, "budget");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(
        () => document.querySelector(".file-pdf .textLayer .highlight"),
        "PDF find highlight",
        15000,
      );
      await wait(
        () =>
          /\d/.test(
            document.querySelector(".file-pdf-matches")?.textContent || "",
          ) || null,
        "PDF match count",
      );
    }
    if (arg === "pdf-wide") {
      const assistant = document.querySelector(".assistant");
      const body = assistant.querySelector(":scope > .assistant-body");
      const sidebar = body.querySelector(":scope > .sidebar");
      const assertShell = (when) => {
        const track = getComputedStyle(assistant)
          .getPropertyValue("--sidebar-track-width")
          .trim();
        const width = getComputedStyle(sidebar).width;
        if (body.scrollLeft !== 0)
          throw new Error(
            `${when}: .assistant-body scrolled ${body.scrollLeft}px`,
          );
        if (width !== track)
          throw new Error(
            `${when}: sidebar is ${width}, --sidebar-track-width is ${track}`,
          );
      };
      const handle = document.querySelector(
        ".pane-split-handle[data-orientation='vertical']",
      );
      if (!handle) throw new Error("pane split handle is missing");
      handle.focus();
      for (let step = 0; step < 10; step += 1) {
        handle.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
        );
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const zoomIn = [
        ...document.querySelectorAll(".file-pdf-bar button"),
      ].find((button) =>
        /zoom in/i.test(button.getAttribute("aria-label") || ""),
      );
      if (!zoomIn) throw new Error("PDF zoom in button is missing");
      for (let step = 0; step < 4; step += 1) zoomIn.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assertShell("wide PDF pane");
      const toggle = document.querySelector(
        "button[aria-controls='assistant-sidebar']",
      );
      toggle.click();
      await wait(
        () => assistant.dataset.sidebar === "collapsed" || null,
        "rail sidebar",
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
      assertShell("rail with a PDF open");
      toggle.click();
      await wait(
        () => assistant.dataset.sidebar === "expanded" || null,
        "expanded sidebar",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "file-pane-library") {
    const menu = await wait(
      () => document.querySelector("button[aria-label='Conversation menu']"),
      "Conversation menu",
    );
    menu.focus();
    menu.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: "mouse",
      }),
    );
    const item = await wait(
      () =>
        [...document.querySelectorAll("[role='menuitem']")].find(
          (el) => (el.textContent || "").trim() === "Library",
        ),
      "Library menu item",
    );
    item.click();
    const row = await wait(
      () =>
        [
          ...document.querySelectorAll(
            ".pane-library-dialog button.library-row",
          ),
        ].find((el) => (el.textContent || "").includes("quarterly-plan.docx")),
      "Library file row",
    );
    row.click();
    await wait(
      () =>
        !document.querySelector(".pane-library-dialog") &&
        document.querySelector(".file-docx .file-docx-pages section.docx p")
          ? true
          : null,
      "office file pane from the Library",
      15000,
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "artifacts") {
    if (arg === "file") {
      await enterState("palette-artifacts", undefined, mac);
      const option = await wait(
        () =>
          [...document.querySelectorAll(".palette [role='option']")].find(
            (row) => (row.textContent || "").includes("weekly-report.html"),
          ),
        "file artifact",
      );
      option.click();
      await wait(
        () => document.querySelector("[aria-label='Preview']"),
        "file artifact preview",
        15000,
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    const hook = window.__classifyDocuments;
    if (!hook) throw new Error("documents audit hook is missing");
    hook.reset();
    const collectionSeed = (type, withRows) => {
      const filters =
        type === "filter"
          ? [{ property: "status", operator: "eq", value: "open" }]
          : undefined;
      const viewType = type === "filter" ? "table" : type;
      const entry = {
        id: "view-main",
        name:
          viewType === "board"
            ? "Board"
            : viewType === "list"
              ? "List"
              : "Table",
        type: viewType,
      };
      if (viewType === "board") entry.group = "status";
      if (filters) entry.filters = filters;
      const rows = withRows
        ? [
            {
              id: "document-row-open",
              title: "Write the brief",
              parent: "collection-tasks",
              position: "a0",
              props: { status: "open", rating: 3 },
            },
            {
              id: "document-row-done",
              title: "Ship the build",
              parent: "collection-tasks",
              position: "a1",
              props: { status: "done", rating: 5 },
            },
          ]
        : [];
      return [
        {
          id: "collection-tasks",
          title: "Tasks",
          kind: "collection",
          schema: {
            status: {
              type: "select",
              name: "Status",
              options: [
                { id: "open", name: "Open", color: "gray" },
                { id: "done", name: "Done", color: "green" },
              ],
            },
            rating: { type: "number", name: "Rating" },
          },
          views: [entry],
        },
        ...rows,
      ];
    };
    const textHas = (needle) =>
      (document.body.textContent || "").includes(needle);
    const setSearch = (value) => {
      const box = document.querySelector(".documents-search");
      if (!(box instanceof HTMLInputElement)) throw new Error("no search box");
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      if (!setter) throw new Error("no search box");
      setter.call(box, value);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const field = {
      id: "document-plan",
      title: "Field report",
      body: "A line about the river.",
      props: { place: "north" },
    };
    const now = new Date().toISOString();
    const recent = new Date(Date.now() - 60 * 1000).toISOString();
    const stale = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    if (arg === "list") {
      hook.seed([
        { id: "document-inbox", title: "Inbox" },
        {
          id: "document-plan",
          title: "Field report",
          body: "A line about the river.",
        },
        { id: "document-child", title: "Samples", parent: "document-plan" },
      ]);
      await hook.openHome();
      await wait(() => (textHas("Files") ? true : null), "files section");
    } else if (arg === "document") {
      hook.seed([field]);
      await hook.openDocument("document-plan");
    } else if (arg === "saved-device") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "device",
        pending: 1,
        offline: false,
        backup: { at: null, documentSeq: 0 },
      });
      await hook.openDocument("document-plan");
    } else if (arg === "saved-server") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "server",
        pending: 0,
        backup: { at: null, documentSeq: 0 },
      });
      await hook.openDocument("document-plan");
    } else if (arg === "backed-up") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "backed-up",
        pending: 0,
        backup: { at: recent, documentSeq: 9, sameDisk: false },
      });
      await hook.openDocument("document-plan");
    } else if (arg === "offline") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "device",
        pending: 2,
        offline: true,
        backup: { at: null, documentSeq: 0 },
      });
      await hook.openDocument("document-plan");
    } else if (arg === "backup-stale") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "backed-up",
        pending: 0,
        backup: { at: stale, documentSeq: 9, sameDisk: false },
      });
      await hook.openDocument("document-plan");
    } else if (arg === "same-disk") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "server",
        pending: 0,
        backup: { at: recent, documentSeq: 9, sameDisk: true },
      });
      await hook.openDocument("document-plan");
    } else if (arg === "revision") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "server",
        pending: 0,
        revision: {
          id: "rev-1",
          author: "agent",
          created: now,
          body: "hello world",
          after: "hi world",
        },
      });
      await hook.openDocument("document-plan");
    } else if (arg === "empty") {
      hook.seed([{ id: "document-empty", title: "" }]);
      await hook.openDocument("document-empty");
    } else if (arg === "math") {
      hook.seed([
        {
          id: "document-math",
          title: "Field report",
          body: [
            "---",
            "title: Field report",
            "place: north",
            "---",
            "",
            "The bank is $x^2$.",
            "",
            "$$",
            "E = mc^2",
            "$$",
            "",
            "```mermaid",
            "graph LR",
            "  A-->B",
            "```",
            "",
            "Away.",
          ].join("\n"),
        },
      ]);
      await hook.openDocument("document-math");
      const content = await wait(
        () => document.querySelector(".documents-body .cm-content"),
        "document body",
      );
      content.focus();
      content.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "End",
          code: "End",
          bubbles: true,
          cancelable: true,
          metaKey: mac,
          ctrlKey: !mac,
        }),
      );
      await wait(
        () => document.querySelector(".cm-md-frontmatter"),
        "front matter",
        20000,
      );
      await wait(() => document.querySelector(".katex"), "math", 20000);
      await wait(
        () => document.querySelector(".cm-md-diagram iframe"),
        "diagram",
        20000,
      );
      const frame =
        document.querySelector(".cm-md-diagram") ||
        document.querySelector(".katex");
      frame?.scrollIntoView({ block: "center", inline: "nearest" });
      const scroller = document.querySelector(".documents-body .cm-scroller");
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      const page = document.querySelector(".documents-page");
      if (page) page.scrollTop = page.scrollHeight;
    } else if (arg === "trashed-remote") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "server",
        pending: 0,
        trashedOn: "Phone",
      });
      await hook.openDocument("document-plan");
    } else if (arg === "not-saved") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        quarantine: [
          {
            dataId: "memory",
            id: "document-plan",
            reason: "the server has no such document",
            title: "Field report",
            body: "A line about the river.",
          },
        ],
      });
      await hook.openHome();
    } else if (arg === "move-refused") {
      hook.seed([field]);
      await hook.openHome();
      hook.warn("a document cannot move into its own subtree");
    } else if (arg === "pending") {
      hook.seed([field]);
      hook.show({
        id: "document-plan",
        level: "device",
        pending: 1,
        backup: { at: null, documentSeq: 0 },
      });
      await hook.openHome();
    } else if (arg === "preview") {
      const svg = encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="36"><rect width="96" height="36" fill="#3b82f6"/><text x="8" y="24" fill="#ffffff" font-size="14" font-family="sans-serif">Map</text></svg>',
      );
      hook.seed([
        {
          id: "document-preview",
          title: "Field report",
          body: [
            "",
            "# River",
            "",
            "The **bank** is *high* and `cold`.",
            "",
            "[Gauge](https://example.com/gauge)",
            "",
            `![Map](data:image/svg+xml,${svg})`,
            "",
            "- [ ] Sample the bank",
            "- [x] Read the gauge",
            "",
            "---",
            "",
            "> Quoted water.",
            "",
            "> [!info] High water",
            "> Stay off the bank.",
            "",
            "<details>",
            "<summary>Samples</summary>",
            "Folded reading.",
            "</details>",
            "",
            "| Name | Value |",
            "| --- | --- |",
            "| River | high |",
            "",
          ].join("\n"),
        },
      ]);
      await hook.openDocument("document-preview");
      await wait(() => document.querySelector(".cm-md-h1"), "preview heading");
      const scroller = document.querySelector(".documents-body .cm-scroller");
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      const page = document.querySelector(".documents-page");
      if (page) page.scrollTop = page.scrollHeight;
      const summary = await wait(
        () => document.querySelector(".cm-md-details summary"),
        "details summary",
      );
      summary.click();
      await wait(
        () => document.querySelector(".cm-md-details-body"),
        "details body",
      );
      if (scroller) scroller.scrollTop = 0;
    } else if (arg === "collection-table") {
      hook.seed(collectionSeed("table", true));
      await hook.openDocument("collection-tasks");
    } else if (arg === "collection-board") {
      hook.seed(collectionSeed("board", true));
      await hook.openDocument("collection-tasks");
    } else if (arg === "collection-list") {
      hook.seed(collectionSeed("list", true));
      await hook.openDocument("collection-tasks");
    } else if (arg === "collection-filter") {
      hook.seed(collectionSeed("filter", true));
      await hook.openDocument("collection-tasks");
    } else if (arg === "collection-empty") {
      hook.seed(collectionSeed("table", false));
      await hook.openDocument("collection-tasks");
    } else if (arg === "link-completion") {
      hook.seed([
        {
          id: "document-plan",
          title: "Project plan",
          props: { aliases: ["roadmap"] },
        },
        { id: "document-source", title: "Source", body: "" },
      ]);
      await hook.openDocument("document-source");
      await wait(() => document.querySelector(".cm-content"), "editor");
      hook.typeLinks("[[Pro");
      await wait(() => textHas('Create "Pro"'), "link completion");
    } else if (arg === "backlinks") {
      hook.seed([
        { id: "document-plan", title: "Project plan", body: "" },
        {
          id: "document-source",
          title: "Source",
          body: "[Project plan](maru://document/document-plan)",
        },
      ]);
      await hook.openDocument("document-plan");
      await wait(() => textHas("Linked from 1 document"), "backlinks");
    } else if (arg === "search-results") {
      hook.seed([
        { id: "document-other", title: "Other", body: "padding" },
        {
          id: "document-gauge",
          title: "Gauge",
          body: "The 하천 reading is high.",
        },
      ]);
      await hook.openHome();
      await wait(
        () => document.querySelector(".documents-search"),
        "search box",
      );
      setSearch("하천");
      await wait(() => textHas("The 하천 reading is high."), "search snippet");
    } else if (arg === "search-offline") {
      hook.seed([{ id: "document-plan", title: "계획" }]);
      hook.show({
        id: "document-plan",
        offline: true,
        backup: { at: null, documentSeq: 0 },
      });
      await hook.openHome();
      await wait(
        () => document.querySelector(".documents-search"),
        "search box",
      );
      setSearch("계획".normalize("NFD"));
      await wait(
        () => textHas("Full text search needs the server."),
        "offline search",
      );
    } else {
      await hook.openHome();
    }
    await wait(
      () =>
        document.querySelector(
          ".documents-home, .documents-editor, .collection-view",
        ),
      "artifacts",
    );
    if (arg === "collection-filter") {
      const button = [
        ...document.querySelectorAll(".collection-toolbar button"),
      ].find((el) => (el.textContent || "").trim() === "Filter");
      if (!button) throw new Error("no Filter button");
      button.click();
      await wait(
        () => document.querySelector(".collection-filters"),
        "filter editor",
      );
    } else if (arg === "collection-empty") {
      await wait(() => textHas("No rows yet."), "empty collection");
    } else if (String(arg).startsWith("collection-")) {
      await wait(
        () => document.querySelector(".collection-view[data-view]"),
        "collection view",
      );
    }
    if (arg === "saved-device") {
      await wait(
        () => textHas("Saved on this computer") || textHas("Saved on this Mac"),
        "saved on this computer",
      );
    } else if (arg === "document" || arg === "saved-server") {
      await wait(() => textHas("Saved on server"), "saved on server");
    } else if (arg === "backed-up") {
      await wait(() => textHas("Backed up "), "backed up");
    } else if (arg === "offline") {
      await wait(
        () => textHas("Offline, 2 changes waiting"),
        "offline changes",
      );
    } else if (arg === "backup-stale") {
      await wait(() => textHas("Not backed up since"), "stale backup");
    } else if (arg === "same-disk") {
      await wait(
        () => textHas("Backups are on the same disk as the data"),
        "same disk",
      );
      if (textHas("Backed up "))
        throw new Error("a same-disk backup must not read Backed up");
    } else if (arg === "revision") {
      await wait(() => textHas("Undo"), "undo");
    } else if (arg === "trashed-remote") {
      await wait(() => textHas("Moved to trash on Phone"), "moved to trash");
    } else if (arg === "not-saved") {
      await wait(() => textHas("Export as Markdown"), "export markdown");
    } else if (arg === "move-refused") {
      await wait(
        () => document.querySelector(".documents-alert"),
        "move refusal",
      );
    } else if (arg === "pending") {
      await wait(() => textHas("Waiting"), "pending changes");
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "memory-team") {
    await enterState("settings", "Memory", mac);
    const picker = await wait(
      () =>
        document.querySelector(
          ".memory-settings button[aria-label^='Bot or team:']",
        ),
      "memory target picker",
    );
    picker.focus();
    picker.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: "mouse",
      }),
    );
    const option = await wait(
      () =>
        [...document.querySelectorAll("[role='menuitemradio']")].find(
          (item) =>
            (item.textContent || "").includes(arg) &&
            (item.getAttribute("aria-label") || "").includes("Teams"),
        ),
      `team ${arg} option`,
    );
    option.click();
    await wait(
      () =>
        document.querySelector(".memory-team-group .memory-settings-list") &&
        !(
          document.querySelector(".memory-settings")?.textContent || ""
        ).includes("Loading…"),
      "team memory card",
    );
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "memory" || action === "memory-from-bot-info") {
    const buttonIn = (root, label) =>
      [...root.querySelectorAll("button")].find(
        (el) => (el.textContent || "").trim() === label,
      );
    if (action === "memory-from-bot-info") {
      await enterState("bot-info", null, mac);
      const open = await wait(
        () => buttonIn(document.querySelector(".bot-info"), "Open memory"),
        "Open memory",
      );
      open.click();
      await wait(
        () =>
          document.querySelector(
            ".memory-settings button[aria-label='Bot or team: Operations']",
          ) &&
          document.querySelector(".memory-facts-group .memory-settings-list"),
        "Memory settings for Operations",
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    await enterState("settings", "Memory", mac);
    await wait(
      () =>
        document.querySelector(".memory-facts-group .memory-settings-list") &&
        document.querySelector(".memory-files-group .memory-settings-list") &&
        !(
          document.querySelector(".memory-settings")?.textContent || ""
        ).includes("Loading…"),
      "memory facts and files",
    );
    if (arg === "fact-delete") {
      const row = await wait(
        () =>
          document.querySelector(
            ".memory-facts-group li.memory-settings-item button",
          ),
        "fact Delete button",
      );
      row.click();
      await wait(
        () => document.querySelector(".memory-confirm-dialog"),
        "delete dialog",
      );
    }
    if (arg === "all-facts") {
      const button = await wait(
        () =>
          document.querySelector(
            ".memory-facts-group .memory-settings-summary button",
          ),
        "Facts Delete all button",
      );
      button.click();
      await wait(
        () => document.querySelector(".memory-confirm-dialog"),
        "delete dialog",
      );
    }
    if (arg === "all-files") {
      const button = await wait(
        () =>
          document.querySelector(
            ".memory-files-group .memory-settings-summary button",
          ),
        "Files Delete all button",
      );
      button.click();
      await wait(
        () => document.querySelector(".memory-confirm-dialog"),
        "delete dialog",
      );
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "memory-records") {
    await enterState("settings", "Memory", mac);
    await wait(
      () =>
        document.querySelector(
          ".memory-records-card .memory-record-list, .memory-records-card .memory-record-empty, .memory-records-card .settings-card-note[role='alert']",
        ),
      "structured memory records",
    );
    const buttonIn = (root, label) =>
      [...root.querySelectorAll("button")].find((el) =>
        (el.textContent || "").replace(/\s+/g, " ").trim().startsWith(label),
      );
    const clickRecordButton = async (label) => {
      const button = await wait(
        () =>
          buttonIn(
            document.querySelector(".memory-records") || document.body,
            label,
          ),
        `${label} button`,
      );
      button.click();
    };
    if (arg === "pending") {
      await clickRecordButton("Pending review");
      await wait(
        () => document.querySelector(".memory-record-row-actions"),
        "pending review actions",
      );
    } else if (arg === "team") {
      await clickRecordButton("Team");
      await wait(
        () =>
          document.querySelector(".memory-team-group .memory-settings-list") &&
          document.querySelector(".memory-records-card .memory-record-list"),
        "team records and rules",
      );
    } else if (arg === "project") {
      await clickRecordButton("Project");
      await wait(
        () =>
          document.querySelector(".memory-records-card .memory-record-list"),
        "project records",
      );
    } else if (arg === "new") {
      await clickRecordButton("New memory");
      await wait(
        () => document.querySelector(".memory-record-form"),
        "new memory form",
      );
    } else if (arg === "detail" || arg === "edit" || arg === "retire") {
      const open = await wait(
        () => document.querySelector(".memory-record-open"),
        "memory record",
      );
      open.click();
      if (arg === "detail") {
        await wait(
          () => document.querySelector(".memory-record-detail-text"),
          "record detail",
        );
      } else {
        const label = arg === "edit" ? "Edit" : "Retire";
        const action = await wait(
          () =>
            [
              ...document.querySelectorAll(".memory-record-actions button"),
            ].find((el) => (el.textContent || "").trim() === label),
          `${label} action`,
        );
        action.click();
        await wait(
          () =>
            document.querySelector(
              arg === "edit" ? ".memory-record-edit" : ".memory-record-retire",
            ),
          `${label} form`,
        );
      }
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "settings-search") {
    const korean = document.documentElement.lang === "ko";
    await enterState("settings", korean ? "일반" : "General", mac);
    const input = await wait(
      () => document.querySelector(".modal-search-input"),
      "settings search",
    );
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setValue.call(input, korean ? "소리" : "sound");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return wait(
      () => document.querySelectorAll(".modal [role='tab']").length === 1,
      "one matching settings tab",
    );
  }
  if (action === "settings-advanced-collapsed") {
    const korean = document.documentElement.lang === "ko";
    await enterState("settings", korean ? "일반" : "General", mac);
    const toggle = await wait(
      () => document.querySelector(".modal-advanced-toggle"),
      "advanced toggle",
    );
    if (toggle.getAttribute("aria-expanded") === "true") toggle.click();
    return wait(
      () => toggle.getAttribute("aria-expanded") === "false",
      "advanced collapsed",
    );
  }
  if (action === "import-design") {
    chord(",", "Comma");
    await wait(
      () => document.querySelector(".modal-nav"),
      "settings navigation",
    );
    const findTab = () =>
      [...document.querySelectorAll(".modal [role='tab']")].find(
        (tab) => tab.textContent.trim() === "Import",
      );
    if (!findTab()) document.querySelector(".modal-advanced-toggle")?.click();
    const tab = await wait(findTab, "settings tab Import");
    tab.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    tab.click();
    const select = await wait(
      () => document.querySelector("select[aria-label='Bot']"),
      "import bot select",
    );
    const option = [...select.options].find((entry) => entry.value !== "");
    if (!option) throw new Error("no import bot option");
    const setter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )?.set;
    setter?.call(select, option.value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const importButton = await wait(
      () =>
        [...document.querySelectorAll(".import-actions button")].find(
          (button) =>
            button.textContent.trim() === "Import" && !button.disabled,
        ),
      "Import button",
    );
    importButton.click();
    return wait(
      () => document.querySelector(".import-design-packs"),
      "design packs",
    ).then(() => true);
  }
  if (action === "memory-management") {
    await enterState("settings", "Memory", mac);
    await wait(
      () =>
        document.querySelector(
          ".memory-management .memory-hub, .memory-management .memory-overview, .memory-management .memory-sources, .memory-management .memory-history",
        ),
      "memory management screen",
    );
    const buttonIn = (root, label) =>
      [...root.querySelectorAll("button")].find(
        (el) => (el.textContent || "").replace(/\s+/g, " ").trim() === label,
      ) || null;
    const clickButton = async (root, label) => {
      const button = await wait(
        () => buttonIn(root(), label),
        `button ${label}`,
      );
      button.click();
      return button;
    };
    const hubRow = (label) =>
      [...document.querySelectorAll(".memory-hub-row-main")].find(
        (el) =>
          (
            el.querySelector(".memory-hub-row-title")?.textContent || ""
          ).trim() === label,
      ) || null;
    const openOverview = async () => {
      const row = await wait(() => hubRow("Overview"), "Overview row");
      row.click();
      await wait(
        () =>
          document.querySelector(
            ".memory-overview .memory-overview-scope-head",
          ),
        "memory overview",
      );
      await wait(
        () =>
          document.querySelector(
            ".memory-document-view, .memory-overview-empty-state",
          ),
        "memory overview viewer",
      );
    };
    const selectChief = async () => {
      const node = await wait(
        () =>
          [...document.querySelectorAll(".memory-tree-node-label")]
            .find((el) => (el.textContent || "").trim() === "Chief of Staff")
            ?.closest("button") || null,
        "Chief scope",
      );
      node.click();
      await wait(
        () => document.querySelector(".memory-overview .memory-document-view"),
        "bot memory document",
      );
    };
    const openSources = async () => {
      const row = await wait(() => hubRow("Sources"), "Sources row");
      row.click();
      await wait(
        () => document.querySelector(".memory-sources .memory-section-head"),
        "memory sources",
      );
    };
    const openHistory = async () => {
      const row = await wait(() => hubRow("History"), "History row");
      row.click();
      await wait(
        () => document.querySelector(".memory-history .memory-screen-header"),
        "memory history",
      );
    };
    if (arg === "hub" || arg === "hub-attention" || arg === "hub-partial") {
      await wait(
        () => document.querySelector(".memory-hub .memory-status-card"),
        "memory status card",
      );
      await wait(
        () => document.querySelectorAll(".memory-hub-row-main").length === 4,
        "hub rows",
      );
      if (arg === "hub-partial") {
        await wait(
          () => document.querySelector(".memory-hub .update-needed"),
          "update server state",
        );
      }
      return true;
    }
    if (
      arg === "overview" ||
      arg === "overview-empty" ||
      arg === "overview-edit" ||
      arg === "overview-conflict" ||
      arg === "overview-error" ||
      arg === "overview-search" ||
      arg === "overview-external" ||
      arg === "overview-pending" ||
      arg === "overview-archived"
    ) {
      await openOverview();
      if (arg === "overview-empty") return true;
      if (arg === "overview-edit") {
        await clickButton(
          () =>
            document.querySelector(".memory-overview-scope-actions") ||
            document,
          "Edit",
        );
        await wait(
          () => document.querySelector(".memory-document-editor"),
          "memory editor",
        );
        return true;
      }
      if (arg === "overview-conflict" || arg === "overview-error") {
        await clickButton(
          () =>
            document.querySelector(".memory-overview-scope-actions") ||
            document,
          "Edit",
        );
        await wait(
          () => document.querySelector(".memory-document-editor"),
          "memory editor",
        );
        await clickButton(
          () =>
            document.querySelector(".memory-document-editor-wrap") || document,
          "Save",
        );
        await wait(
          () =>
            document.querySelector(
              arg === "overview-conflict"
                ? ".memory-conflict-banner"
                : ".memory-document-editor-wrap [role='alert']",
            ),
          "save feedback",
        );
        return true;
      }
      if (arg === "overview-search") {
        const input = await wait(
          () => document.querySelector(".memory-overview-search input"),
          "memory search input",
        );
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set;
        setValue.call(input, "staging");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await wait(
          () =>
            document.querySelector(".memory-search-hit-excerpt") &&
            document.querySelectorAll(".memory-search-hit").length >= 2,
          "memory search results",
        );
        return true;
      }
      if (arg === "overview-external") {
        const toggle = await wait(
          () => document.querySelector('button[aria-label="Expand Aside"]'),
          "Aside source toggle",
        );
        toggle.click();
        const file = await wait(
          () => document.querySelector(".memory-tree-file"),
          "Aside file",
        );
        file.click();
        await wait(
          () => document.querySelector(".memory-document-external"),
          "external file viewer",
        );
        return true;
      }
      if (arg === "overview-pending" || arg === "overview-archived") {
        await selectChief();
        await clickButton(
          () => document.querySelector(".memory-overview-header") || document,
          arg === "overview-pending" ? "Pending review" : "Archived",
        );
        await wait(
          () =>
            document.querySelector(
              arg === "overview-pending"
                ? ".memory-record-row-actions"
                : ".memory-archived-badge",
            ),
          "list rows",
        );
        return true;
      }
      return true;
    }
    if (
      arg === "sources" ||
      arg === "sources-empty" ||
      arg === "sources-add" ||
      arg === "sources-add-laptop" ||
      arg === "sources-add-folder" ||
      arg === "exports-add"
    ) {
      await openSources();
      if (arg === "sources") {
        await wait(
          () =>
            document.querySelector(".memory-source-card") ||
            document.querySelector(".memory-export-card"),
          "source cards",
        );
        return true;
      }
      if (arg === "sources-empty") {
        await wait(
          () =>
            [
              ...document.querySelectorAll(
                ".memory-sources .settings-card-note",
              ),
            ].some((el) =>
              (el.textContent || "").includes("No memory sources yet."),
            ),
          "empty sources",
        );
        return true;
      }
      if (arg === "exports-add") {
        await clickButton(
          () => document.querySelector(".memory-sources") || document,
          "Add export",
        );
        await wait(
          () => document.querySelector(".memory-export-add"),
          "export add form",
        );
        return true;
      }
      await clickButton(
        () => document.querySelector(".memory-sources") || document,
        "Add source",
      );
      await wait(
        () => document.querySelector(".memory-provider-card"),
        "provider cards",
      );
      if (arg === "sources-add-laptop") {
        const device = await wait(
          () => document.querySelector(".memory-add-card .control-chip"),
          "device picker",
        );
        device.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
        );
        const item = await wait(
          () =>
            [...document.querySelectorAll("[role='menuitemradio']")].find(
              (el) => (el.textContent || "").trim() === "Laptop",
            ),
          "Laptop menu item",
        );
        item.click();
        await wait(
          () =>
            document.querySelector(
              ".memory-provider-card:disabled .memory-provider-reason",
            ),
          "disabled provider",
        );
      }
      if (arg === "sources-add-folder") {
        const folder = await wait(
          () =>
            [...document.querySelectorAll(".memory-provider-card")].find((el) =>
              (
                el.querySelector(".memory-provider-title")?.textContent || ""
              ).startsWith("Folder"),
            ),
          "Folder provider",
        );
        folder.click();
        await wait(
          () => document.querySelector(".memory-add-form"),
          "source add form",
        );
      }
      return true;
    }
    if (
      arg === "history" ||
      arg === "history-empty" ||
      arg === "history-detail" ||
      arg === "history-log" ||
      arg === "history-undo-confirm" ||
      arg === "history-run" ||
      arg === "history-failed"
    ) {
      await openHistory();
      if (arg === "history-empty") {
        await wait(
          () => document.querySelector(".memory-history-empty"),
          "empty history",
        );
        return true;
      }
      if (arg === "history-run" || arg === "history-failed") {
        await clickButton(
          () => document.querySelector(".memory-screen-header") || document,
          "Run cleanup now",
        );
        await wait(
          () =>
            [
              ...document.querySelectorAll(
                ".memory-history .settings-card-note",
              ),
            ].some(
              (el) =>
                el.getAttribute("role") === "status" ||
                el.getAttribute("role") === "alert",
            ),
          "cleanup run notice",
        );
        return true;
      }
      await wait(
        () => document.querySelector(".memory-history-entry"),
        "history entries",
      );
      if (arg === "history") return true;
      const head = await wait(
        () =>
          document.querySelector(".memory-history-entry-head:not(:disabled)"),
        "consolidation entry",
      );
      head.click();
      await wait(
        () => document.querySelector(".memory-history-details"),
        "history details",
      );
      if (arg === "history-detail") return true;
      if (arg === "history-log") {
        await clickButton(
          () => document.querySelector(".memory-history-details") || document,
          "View log",
        );
        await wait(
          () => document.querySelector(".memory-history-log"),
          "cleanup log",
        );
        return true;
      }
      if (arg === "history-undo-confirm") {
        await clickButton(
          () => document.querySelector(".memory-history-details") || document,
          "Undo",
        );
        await wait(
          () => document.querySelector(".memory-management-dialog"),
          "undo confirmation",
        );
        return true;
      }
      return true;
    }
    if (arg === "connect" || arg === "connect-token") {
      await wait(
        () => document.querySelector(".memory-hub .memory-external-actions"),
        "external apps card",
      );
      await clickButton(
        () => document.querySelector(".memory-external-actions") || document,
        "Connect",
      );
      await wait(
        () => document.querySelector(".memory-connect-dialog"),
        "connect dialog",
      );
      if (arg === "connect-token") {
        await clickButton(
          () => document.querySelector(".memory-connect-dialog") || document,
          "Create token",
        );
        await wait(
          () =>
            document.querySelector(".memory-connect-secret") &&
            document.querySelector(".memory-connect-config"),
          "token and config",
        );
      }
      return true;
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (action === "settings") {
    chord(",", "Comma");
    await wait(
      () => document.querySelector(".modal-nav"),
      "settings navigation",
    );
    const findTab = () =>
      [...document.querySelectorAll(".modal [role='tab']")].find(
        (tab) => tab.textContent.trim() === arg,
      );
    if (!findTab()) document.querySelector(".modal-advanced-toggle")?.click();
    return wait(findTab, `settings tab ${arg}`).then((tab) => {
      tab.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      tab.click();
      return wait(
        () => tab.getAttribute("aria-selected") === "true",
        `tab ${arg} selected`,
      ).then(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        return true;
      });
    });
  }
  if (action === "exchange") {
    const button = [...document.querySelectorAll(".sidebar button")].find(
      (el) => (el.getAttribute("aria-label") || "").startsWith("Writing"),
    );
    if (!button) throw new Error("no Writing bot");
    button.click();
    if (arg === "queued") {
      await wait(
        () =>
          (
            document.querySelector(".system-event-wait")?.textContent || ""
          ).includes("#1 in line"),
        "the waiting bot message",
      );
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    if (arg === "single") {
      const row = await wait(
        () =>
          [...document.querySelectorAll(".system-event-delivered")].find((el) =>
            (el.querySelector(".system-event-label")?.textContent || "")
              .trim()
              .startsWith("Message from "),
          ) || null,
        "the delivered Message from item",
      );
      if (row.closest(".exchange-row")) {
        throw new Error(
          "a single bot message must stay outside the exchange row",
        );
      }
      if (
        !(row.querySelector(".system-event-body")?.textContent || "").includes(
          "The figures need a caption.",
        )
      ) {
        throw new Error(
          "the single message text must be visible without opening anything",
        );
      }
      if (row.querySelector("button"))
        throw new Error("a short bot message needs no disclosure");
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    if (arg === "running" || arg === "ended") {
      const delivered = await wait(
        () =>
          [...document.querySelectorAll(".system-event-delivered")].find((el) =>
            (el.textContent || "").includes("Can you also tighten the intro?"),
          ) || null,
        "the delivered bot message",
      );
      if (delivered.closest(".exchange-row"))
        throw new Error("the incoming message sits inside a fold");
      const work = await wait(
        () =>
          [...document.querySelectorAll(".work")].find(
            (el) => !el.closest(".exchange-row"),
          ) || null,
        "the turn work outside any fold",
      );
      const follows = (a, b) =>
        Boolean(
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
      if (!follows(delivered, work))
        throw new Error("the work must sit under the incoming message");
      if (arg === "running") {
        if (work.getAttribute("data-run") !== "running")
          throw new Error("the turn must show as working");
        const draft = await wait(
          () =>
            [
              ...document.querySelectorAll(
                "[data-message-id], .message, .streaming-run",
              ),
            ].find(
              (el) =>
                !el.closest(".exchange-row") &&
                (el.textContent || "").includes(
                  "The intro is two sentences now",
                ),
            ) || null,
          "the streaming reply outside any fold",
        );
        if (!follows(work, draft))
          throw new Error("the streaming reply must follow the work");
      } else {
        const reply = await wait(
          () =>
            [
              ...document.querySelectorAll(".message[data-role='assistant']"),
            ].find(
              (el) =>
                !el.closest(".exchange-row") &&
                (el.textContent || "").includes("leads with the launch date"),
            ) || null,
          "the finished reply outside any fold",
        );
        if (!follows(work, reply))
          throw new Error("the reply must follow the work");
        if (work.getAttribute("data-run") === "running")
          throw new Error("the work must be finished");
      }
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      return true;
    }
    const row = await wait(
      () => document.querySelector(".exchange-row"),
      "the exchange row",
    );
    if (arg === "open") {
      const toggle = row.querySelector("button");
      if (!toggle) throw new Error("no exchange disclosure");
      toggle.click();
      await wait(
        () =>
          document.querySelector(
            ".exchange-row[data-state='open'] .exchange-row-work .work",
          ),
        "the open exchange row with its work",
      );
      if (
        [...document.querySelectorAll(".work")].some(
          (el) => !el.closest(".exchange-row"),
        )
      ) {
        throw new Error("a folded exchange left a lone work trace");
      }
    }
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return true;
  }
  if (["comment-trigger", "comment-popover", "comment-composer"].includes(action)) {
    const selectInBubble = async (needle) => {
      for (const bubble of document.querySelectorAll(".message .bubble")) {
        const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const index = node.textContent.indexOf(needle);
          if (index < 0) continue;
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + needle.length);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          bubble.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          const trigger = await wait(
            () => document.querySelector(".comment-trigger"),
            "comment trigger",
          );
          if (action === "comment-trigger") return trigger;
          trigger.click();
          return wait(
            () => document.querySelector(".comment-popover-input")?.closest(".comment-popover"),
            "comment popover",
          );
        }
      }
      throw new Error(`no bubble text ${needle}`);
    };
    if (action === "comment-popover" || action === "comment-trigger") {
      await wait(
        () => Array.from(document.querySelectorAll(".message .bubble strong")).some(
          (node) => node.textContent === "Wednesday",
        ),
        "rendered message",
      );
      const control = await selectInBubble("proposal draft");
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      const bounds = control.getBoundingClientRect();
      if (!control.isConnected || bounds.width === 0 || bounds.top < 10)
        throw new Error("selection action lost its anchor");
      return true;
    }
    for (const [needle, comment] of [
      ["focus block", "Move this to 10:00"],
      ["Can we move", ""],
    ]) {
      const popover = await selectInBubble(needle);
      const input = popover.querySelector(".comment-popover-input");
      if (comment) {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set;
        setter.call(input, comment);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      popover.querySelector(".comment-popover-save").click();
      await wait(
        () => !document.querySelector(".comment-popover"),
        "comment popover closed",
      );
    }
    return wait(
      () => document.querySelectorAll(".composer-comment-chip").length >= 2,
      "composer comment chips",
    );
  }
  if (action === "reply-strip") {
    const button = await wait(
      () =>
        [
          ...document.querySelectorAll(
            ".message[data-role='assistant'] button[aria-label='Reply (R)']",
          ),
        ].find((button) => button.offsetParent),
      "Reply",
    );
    button.click();
    return wait(
      () => document.querySelector(".composer-context[data-kind='reply']"),
      "reply strip",
    ).then(() => true);
  }
  throw new Error(`unknown state action ${action}`);
}

export function untranslated() {
  const skip =
    "[data-message-id], .markdown, .cm-content, .cm-line, pre, code, kbd, textarea, input, [contenteditable='true'], .xterm, .ghostty, [data-untranslated]";
  const english = (text) =>
    /[A-Za-z]{3,}/.test(text) && !/[\uac00-\ud7a3]/.test(text);
  const seen = new Set();
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none";
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent || "").trim().replace(/\s+/g, " ");
    const el = node.parentElement;
    if (!text || !el || el.closest(skip) || !visible(el)) continue;
    if (english(text)) seen.add(text.slice(0, 60));
  }
  for (const el of document.querySelectorAll(
    "[aria-label], [title], [placeholder]",
  )) {
    if (el.closest(skip) && !el.matches("textarea, input")) continue;
    if (!visible(el)) continue;
    for (const name of ["aria-label", "title", "placeholder"]) {
      const value = (el.getAttribute(name) || "").trim();
      if (value && english(value)) seen.add(`${name}=${value.slice(0, 60)}`);
    }
  }
  return [...seen].slice(0, 80);
}

function tooltipShown() {
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = () => {
      if (document.querySelector(".tooltip") || Date.now() - started > 3000) {
        setTimeout(resolve, 200);
        return;
      }
      setTimeout(poll, 50);
    };
    poll();
  });
}

function settle() {
  return new Promise((resolve) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => setTimeout(resolve, 120)),
    ),
  );
}

function inspect() {
  const findings = [];
  const add = (kind, element, detail) => {
    const describe = (node) => {
      if (!node || node === document.body) return "body";
      const label =
        node.getAttribute("aria-label") ||
        node.getAttribute("title") ||
        (node.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
      const cls =
        typeof node.className === "string" && node.className
          ? "." + node.className.trim().split(/\s+/).slice(0, 2).join(".")
          : "";
      return `${node.tagName.toLowerCase()}${cls}${label ? ` "${label}"` : ""}`;
    };
    if (findings.length < 60)
      findings.push({ kind, element: describe(element), detail });
  };
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const shown = (el) => {
    for (
      let node = el;
      node && node !== document.documentElement;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number(style.opacity) === 0
      )
        return false;
    }
    return true;
  };
  const visible = (el) => {
    if (!shown(el)) return null;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? rect : null;
  };
  const onScreen = (el) => {
    const rect = visible(el);
    if (!rect) return null;
    let box = {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    };
    const cut = (other) => {
      box = {
        left: Math.max(box.left, other.left),
        top: Math.max(box.top, other.top),
        right: Math.min(box.right, other.right),
        bottom: Math.min(box.bottom, other.bottom),
      };
    };
    for (
      let node = el.parentElement;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (/(hidden|clip|auto|scroll)/.test(style.overflowX + style.overflowY))
        cut(node.getBoundingClientRect());
    }
    cut({ left: 0, top: 0, right: vw, bottom: vh });
    if (box.right - box.left < 1 || box.bottom - box.top < 1) return null;
    return {
      ...box,
      width: box.right - box.left,
      height: box.bottom - box.top,
    };
  };
  const clippedByAncestor = (el, rect) => {
    for (
      let node = el.parentElement;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (/(hidden|clip|auto|scroll)/.test(style.overflowX + style.overflowY)) {
        const box = node.getBoundingClientRect();
        if (rect.right > box.right + 1 || rect.left < box.left - 1) return true;
      }
    }
    return false;
  };

  if (document.documentElement.scrollWidth > vw + 1)
    add(
      "page-horizontal-scroll",
      document.body,
      `document is ${document.documentElement.scrollWidth}px wide in a ${vw}px window`,
    );

  const content = [...document.styleSheets]
    .flatMap((sheet) => {
      try {
        return [...sheet.cssRules];
      } catch {
        return [];
      }
    })
    .find(
      (rule) =>
        rule.selectorText?.startsWith(":where(") &&
        rule.style.userSelect === "text",
    )?.selectorText;
  if (!content)
    add(
      "selectable-chrome",
      document.body,
      "no rule opts content into selection",
    );

  const all = [...document.body.querySelectorAll("*")];
  for (const el of all) {
    if (
      el.closest(
        "[aria-hidden='true'], svg, canvas, .xterm, .sr-only, [data-ui-audit-ignore]",
      )
    )
      continue;
    const rect = visible(el);
    if (!rect || rect.width <= 1 || rect.height <= 1) continue;
    const style = getComputedStyle(el);

    if (
      (rect.right > vw + 1 || rect.left < -1) &&
      style.position !== "fixed" &&
      !clippedByAncestor(el, rect)
    )
      add(
        "past-window-edge",
        el,
        `spans x ${Math.round(rect.left)}..${Math.round(rect.right)} in a ${vw}px window`,
      );

    const ownText = [...el.childNodes].some(
      (node) => node.nodeType === 3 && node.textContent.trim(),
    );
    if (
      content &&
      ownText &&
      !el.closest(content) &&
      (style.cursor === "text" ||
        (style.userSelect !== "none" && style.userSelect !== "all"))
    )
      add(
        "selectable-chrome",
        el,
        `UI text has user-select ${style.userSelect} and cursor ${style.cursor}`,
      );

    if (
      ownText &&
      /(hidden|clip)/.test(style.overflowX) &&
      style.textOverflow !== "ellipsis" &&
      el.scrollWidth > el.clientWidth + 2
    )
      add(
        "clipped-text",
        el,
        `text needs ${el.scrollWidth}px, box is ${el.clientWidth}px, no ellipsis`,
      );
  }

  const controls = [
    ...document.querySelectorAll(
      "button, a[href], input, select, textarea, [role='button'], [role='tab'], [role='menuitem']",
    ),
  ]
    .map((el) => ({ el, rect: onScreen(el), full: visible(el) }))
    .filter(
      (item) =>
        item.rect &&
        getComputedStyle(item.el).pointerEvents !== "none" &&
        !item.el.closest("[aria-hidden='true'], [data-ui-audit-ignore]"),
    );
  for (const { el, rect, full } of controls) {
    const whole =
      Math.abs(rect.width - full.width) < 1 &&
      Math.abs(rect.height - full.height) < 1;
    const label =
      el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")
        ? el.closest("label")
        : null;
    const hit = (label && visible(label)) || full;
    if (whole && (hit.width < 16 || hit.height < 16))
      add(
        "tiny-target",
        el,
        `${Math.round(hit.width)}x${Math.round(hit.height)}px click target`,
      );
  }
  for (let a = 0; a < controls.length; a += 1) {
    for (let b = a + 1; b < controls.length; b += 1) {
      const one = controls[a];
      const two = controls[b];
      if (one.el.contains(two.el) || two.el.contains(one.el)) continue;
      const thumbOne = one.el.closest(".attachment-thumb");
      if (
        thumbOne &&
        thumbOne === two.el.closest(".attachment-thumb") &&
        ((one.el.classList.contains("attachment-thumb-button") &&
          two.el.closest(
            ".attachment-thumb-actions, .attachment-thumb-remove",
          )) ||
          (two.el.classList.contains("attachment-thumb-button") &&
            one.el.closest(
              ".attachment-thumb-actions, .attachment-thumb-remove",
            )))
      )
        continue;
      const overThread = (el) => el.closest("button.scroll-to-bottom");
      if (
        (overThread(one.el) && two.el.closest(".thread-scroll")) ||
        (overThread(two.el) && one.el.closest(".thread-scroll"))
      )
        continue;
      const menuOne = one.el.closest("[role='menu']");
      const menuTwo = two.el.closest("[role='menu']");
      if ((menuOne && !menuTwo) || (!menuOne && menuTwo)) continue;
      const popoverOne = one.el.closest("[data-comment-popover]");
      const popoverTwo = two.el.closest("[data-comment-popover]");
      if ((popoverOne && !popoverTwo) || (!popoverOne && popoverTwo)) continue;
      const overlayRail = (el) => {
        const rail = el.closest(".right-rail");
        return rail &&
          /^(absolute|fixed)$/.test(getComputedStyle(rail).position)
          ? rail
          : null;
      };
      const railOne = overlayRail(one.el);
      const railTwo = overlayRail(two.el);
      if ((railOne && !railTwo) || (!railOne && railTwo)) continue;
      const w =
        Math.min(one.rect.right, two.rect.right) -
        Math.max(one.rect.left, two.rect.left);
      const h =
        Math.min(one.rect.bottom, two.rect.bottom) -
        Math.max(one.rect.top, two.rect.top);
      if (w <= 2 || h <= 2) continue;
      const smaller = Math.min(
        one.rect.width * one.rect.height,
        two.rect.width * two.rect.height,
      );
      if ((w * h) / smaller < 0.25) continue;
      const top = document.elementFromPoint(
        Math.max(one.rect.left, two.rect.left) + w / 2,
        Math.max(one.rect.top, two.rect.top) + h / 2,
      );
      if (top && !one.el.contains(top) && !two.el.contains(top)) continue;
      add(
        "overlapping-controls",
        one.el,
        `overlaps ${two.el.tagName.toLowerCase()} "${(two.el.getAttribute("aria-label") || two.el.textContent || "").trim().slice(0, 30)}" by ${Math.round(w)}x${Math.round(h)}px`,
      );
    }
  }

  for (const actions of document.querySelectorAll(
    ".attachment-thumb-actions",
  )) {
    const actionsRect = visible(actions);
    if (!actionsRect) continue;
    const button = actions
      .closest(".attachment-thumb")
      ?.querySelector(".attachment-thumb-button");
    const buttonRect = button ? visible(button) : null;
    if (!buttonRect) continue;
    const coverage =
      (actionsRect.width * actionsRect.height) /
      (buttonRect.width * buttonRect.height);
    if (coverage >= 0.25)
      add(
        "image-actions-oversized",
        actions,
        `covers ${Math.round(coverage * 100)}% of image (${Math.round(actionsRect.width)}x${Math.round(actionsRect.height)} over ${Math.round(buttonRect.width)}x${Math.round(buttonRect.height)})`,
      );
  }

  for (const img of document.querySelectorAll("img")) {
    if (img.complete && img.naturalWidth === 0 && visible(img))
      add("broken-image", img, img.currentSrc.slice(0, 80) || "no src");
  }

  const errors = window.__uiAudit ? window.__uiAudit.errors.splice(0) : [];
  for (const message of errors)
    findings.push({ kind: "js-error", element: "window", detail: message });
  return findings;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function setSize(cdp, size) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: size.width,
    height: size.height,
    deviceScaleFactor: size.scale ?? 1,
    mobile: false,
  });
  await cdp.evaluate(() => window.dispatchEvent(new Event("resize")));
}

async function resetRosterAuditState() {
  localStorage.setItem("maru.pinned-bots", "[]");
  localStorage.setItem("maru.hidden-bots", "[]");
  const api = window.classify && window.classify.notifications;
  if (!api) return;
  const current = await api.get();
  if (!current.mutedBots || current.mutedBots.length === 0) return;
  await api.save({ ...current, mutedBots: [] });
}

function emptyPageReady() {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + 30_000;
    const check = () => {
      const render = performance.getEntriesByName("classify:app-render")[0];
      const empty = document.querySelector(".conversation-empty");
      if (render && empty) {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
        return;
      }
      if (performance.now() > deadline)
        reject(new Error("empty state never became ready"));
      else setTimeout(check, 4);
    };
    check();
  });
}

export async function reload(cdp, empty = false) {
  await cdp.evaluate(() => {
    localStorage.removeItem("maru.last-chat");
    for (const key of Object.keys(localStorage))
      if (key.startsWith("maru.composerDrafts.")) localStorage.removeItem(key);
  });
  await cdp.send("Page.reload", { ignoreCache: false });
  await sleep(150);
  await cdp.evaluate(empty ? emptyPageReady : pageReady);
}

async function runScenario(name, states, sizes, themes, langs, options, mac) {
  const results = [];
  const scenario = SCENARIOS[name];
  const app = await launch({
    messages: scenario.messages,
    query: scenario.query ?? {},
  });
  try {
    const { cdp } = app;
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: PAGE_INIT,
    });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    for (const theme of themes)
      for (const lang of langs) {
        await cdp.evaluate((value) => {
          const saved = JSON.parse(
            localStorage.getItem("maru.appearance") || "{}",
          );
          localStorage.setItem(
            "maru.appearance",
            JSON.stringify({ ...saved, theme: value }),
          );
        }, theme);
        for (const state of states) {
          const enterAtSize = async (size) => {
            await setSize(cdp, size);
            await cdp.evaluate(setLanguage, state.localizedEntry ? lang : "en");
            await reload(cdp, Boolean(scenario.empty));
            await cdp.evaluate(inspect);
            if (!state.enter) return null;
            try {
              await cdp.evaluate(
                enterState,
                state.enter[0],
                state.enter[1] ?? null,
                mac,
              );
              return null;
            } catch (error) {
              return String(error.message || error);
            }
          };
          const initialError = state.enterEachSize
            ? null
            : await enterAtSize(sizes[sizes.length - 1]);
          for (const size of sizes) {
            const enterError = state.enterEachSize
              ? await enterAtSize(size)
              : initialError;
            if (!state.enterEachSize) await setSize(cdp, size);
            await cdp.evaluate(settle);
            if (state.delay) {
              await cdp.evaluate(
                (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                state.delay,
              );
              await cdp.evaluate(settle);
            }
            if (state.reveal) {
              await cdp.evaluate((selector) => {
                const el = document.querySelector(selector);
                const scroller = el?.closest(".thread-scroll");
                scroller?.dispatchEvent(
                  new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
                );
                el?.scrollIntoView({ block: "start" });
                scroller?.dispatchEvent(new Event("scroll", { bubbles: true }));
              }, state.reveal);
              await cdp.evaluate(settle);
            }
            if (state.hover) {
              const point = await cdp.evaluate((selector) => {
                const el = document.querySelector(selector);
                if (!el) return null;
                const scroller = el.closest(".thread-scroll");
                let rect = el.getBoundingClientRect();
                const bounds = scroller
                  ? scroller.getBoundingClientRect()
                  : {
                      left: 0,
                      top: 0,
                      right: window.innerWidth,
                      bottom: window.innerHeight,
                    };
                const visibleTop = Math.max(rect.top, bounds.top);
                const visibleBottom = Math.min(rect.bottom, bounds.bottom);
                if (visibleBottom - visibleTop < 12) {
                  el.scrollIntoView({ block: "nearest" });
                  rect = el.getBoundingClientRect();
                }
                const top = Math.max(rect.top, bounds.top);
                const bottom = Math.min(rect.bottom, bounds.bottom);
                const left = Math.max(rect.left, bounds.left);
                const right = Math.min(rect.right, bounds.right);
                return {
                  x: left + (right - left) / 2,
                  y: top + (bottom - top) / 2,
                };
              }, state.hover);
              if (point) {
                await cdp.send("Input.dispatchMouseEvent", {
                  type: "mouseMoved",
                  x: point.x,
                  y: point.y,
                });
                await cdp.evaluate(settle);
                if (state.tooltip) await cdp.evaluate(tooltipShown);
              }
            }
            if (lang !== "en" && !state.localizedEntry) {
              await cdp.evaluate(setLanguage, lang);
              await cdp.evaluate(settle);
            }
            let pickMissing = false;
            if (state.pick) {
              pickMissing = !(await cdp.evaluate((selector) => {
                const el = document.querySelector(selector);
                if (!(el instanceof HTMLButtonElement) || el.disabled)
                  return false;
                el.click();
                return true;
              }, state.pick));
              await cdp.evaluate(settle);
            }
            const findings = await cdp.evaluate(inspect);
            const leftover =
              lang === "en" ? [] : await cdp.evaluate(untranslated);
            if (enterError)
              findings.unshift({
                kind: "state-not-reached",
                element: "window",
                detail: enterError,
              });
            if (pickMissing)
              findings.unshift({
                kind: "state-not-reached",
                element: state.pick,
                detail: "pick control not clickable",
              });
            const { data } = await cdp.send("Page.captureScreenshot", {
              format: "png",
            });
            const file = shotName(name, state.id, size.id, theme, lang);
            if (lang !== "en" && !state.localizedEntry)
              await cdp.evaluate(setLanguage, "en");
            const png = Buffer.from(data, "base64");
            writeFileSync(path.join(options.out, "shots", file), png);
            const hash = createHash("sha256").update(png).digest("hex");
            let change = "new";
            if (options.baseline) {
              const old = path.join(options.baseline, "shots", file);
              if (existsSync(old))
                change =
                  createHash("sha256")
                    .update(readFileSync(old))
                    .digest("hex") === hash
                    ? "unchanged"
                    : "changed";
            }
            results.push({
              shot: `shots/${file}`,
              scenario: name,
              state: state.id,
              size: size.id,
              viewport: `${size.width}x${size.height}`,
              theme,
              lang,
              change,
              findings,
              untranslated: leftover,
            });
            process.stdout.write(
              `${findings.length ? "!" : "."} ${file}${findings.length ? `  (${findings.length})` : ""}\n`,
            );
          }
          if (state.hover)
            await cdp.send("Input.dispatchMouseEvent", {
              type: "mouseMoved",
              x: 0,
              y: 0,
            });
          if (
            state.id === "sidebar-pins" ||
            state.enter?.[0] === "avatar-roster" ||
            state.enter?.[0] === "hidden-bots"
          )
            await cdp.evaluate(resetRosterAuditState);
        }
      }
  } finally {
    app.cdp.close();
    await app.close();
  }
  return results;
}

export function renderMarkdown(results, options) {
  const withFindings = results.filter((result) => result.findings.length);
  const lines = [
    "# UI audit",
    "",
    `${results.length} screenshots, ${withFindings.length} with machine findings.`,
    options.baseline
      ? `Baseline: ${path.relative(root, options.baseline)}. Changed: ${results.filter((r) => r.change === "changed").length}, new: ${results.filter((r) => r.change === "new").length}.`
      : "No baseline: every shot is new.",
    "",
    "Machine findings are hints, not verdicts. Look at the screenshot before",
    "calling something broken, and look at every changed shot even when it has",
    "no findings.",
    "",
  ];
  const byKind = {};
  for (const result of results)
    for (const finding of result.findings)
      byKind[finding.kind] = (byKind[finding.kind] ?? 0) + 1;
  if (Object.keys(byKind).length) {
    lines.push("## Findings by kind", "", "| kind | count |", "| --- | --- |");
    for (const [kind, count] of Object.entries(byKind).sort(
      (a, b) => b[1] - a[1],
    ))
      lines.push(`| ${kind} | ${count} |`);
    lines.push("");
  }
  lines.push("## Shots", "");
  for (const result of results) {
    lines.push(
      `### ${result.scenario} / ${result.state} / ${result.viewport} / ${result.theme} / ${result.lang ?? "en"} (${result.change})`,
      "",
      `![${result.state} ${result.viewport} ${result.theme} ${result.lang ?? "en"}](${result.shot})`,
      "",
    );
    if (!result.findings.length) lines.push("No machine findings.", "");
    for (const finding of result.findings)
      lines.push(
        `- **${finding.kind}** ${finding.element.replace(/\|/g, "/")}: ${finding.detail}`,
      );
    if (result.findings.length) lines.push("");
  }
  return lines.join("\n");
}

export function untranslatedSummary(results) {
  const counts = new Map();
  for (const result of results)
    for (const text of result.untranslated ?? []) {
      const entry = counts.get(text) ?? { count: 0, states: new Set() };
      entry.count += 1;
      entry.states.add(result.state);
      counts.set(text, entry);
    }
  if (!counts.size) return "";
  const lines = [
    "# English text left in translated shots",
    "",
    "Candidates only: names, data from the fake server, and product names are",
    "expected here. Anything else is a string that skipped the i18n layer.",
    "",
    "| text | shots | states |",
    "| --- | --- | --- |",
  ];
  for (const [text, entry] of [...counts].sort(
    (a, b) => b[1].count - a[1].count,
  ))
    lines.push(
      `| ${text.replace(/\|/g, "/")} | ${entry.count} | ${[...entry.states].slice(0, 4).join(", ")} |`,
    );
  return `${lines.join("\n")}\n`;
}

function needsXvfb() {
  return (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY &&
    !process.env.CLASSIFY_UI_AUDIT_XVFB
  );
}

function publishShots(results, options) {
  const dir = path.join(root, "images", "screenshots");
  mkdirSync(dir, { recursive: true });
  for (const result of results) {
    const shot = SHOTS[result.state];
    if (!shot || !shot.themes.includes(result.theme)) continue;
    const png = readFileSync(path.join(options.out, result.shot));
    const file = `${shot.name}-${result.theme}.png`;
    writeFileSync(path.join(dir, file), png);
    console.log(`  ${file}  ${Math.round(png.length / 1024)} KB`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.readme && !process.argv.includes("--out"))
    options.out = path.join(root, ".ui-audit", "readme");
  const { states, sizes, themes, langs } = selectMatrix(options);
  if (options.list) {
    console.log(`states: ${states.map((s) => s.id).join(", ")}`);
    console.log(
      `sizes:  ${sizes.map((s) => `${s.id} (${s.width}x${s.height})`).join(", ")}`,
    );
    console.log(`themes: ${themes.join(", ")}`);
    console.log(`langs:  ${langs.join(", ")}`);
    console.log(
      `shots:  ${states.length * sizes.length * themes.length * langs.length}`,
    );
    return;
  }
  if (needsXvfb()) {
    const rerun = spawnSync(
      "xvfb-run",
      ["-a", process.execPath, ...process.argv.slice(1)],
      {
        stdio: "inherit",
        env: { ...process.env, CLASSIFY_UI_AUDIT_XVFB: "1" },
      },
    );
    process.exit(rerun.status ?? 1);
  }
  if (!options.skipBuild) {
    const build = spawnSync(
      "npm",
      ["run", "build", "-w", "@chaeyn/classify-desktop"],
      {
        cwd: root,
        stdio: "inherit",
      },
    );
    if (build.status !== 0) process.exit(build.status ?? 1);
  }
  if (options.baseline && path.resolve(options.baseline) === options.out)
    throw new Error("--baseline must differ from --out");
  rmSync(options.out, { recursive: true, force: true });
  mkdirSync(path.join(options.out, "shots"), { recursive: true });

  const mac = process.platform === "darwin";
  const results = [];
  for (const scenario of Object.keys(SCENARIOS)) {
    const mine = states.filter((state) => state.scenario === scenario);
    if (mine.length)
      results.push(
        ...(await runScenario(
          scenario,
          mine,
          sizes,
          themes,
          langs,
          options,
          mac,
        )),
      );
  }
  writeFileSync(
    path.join(options.out, "report.json"),
    JSON.stringify({ createdAt: new Date().toISOString(), results }, null, 2),
  );
  writeFileSync(
    path.join(options.out, "report.md"),
    renderMarkdown(results, options),
  );
  const leftovers = untranslatedSummary(results);
  if (leftovers)
    writeFileSync(path.join(options.out, "untranslated.md"), leftovers);
  if (options.readme) publishShots(results, options);
  const flagged = results.filter((result) => result.findings.length).length;
  console.log(
    `\n${results.length} shots, ${flagged} with findings -> ${path.relative(root, path.join(options.out, "report.md"))}`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
