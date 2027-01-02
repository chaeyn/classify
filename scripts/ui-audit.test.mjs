import assert from "node:assert/strict";
import { test } from "node:test";
import { googleMcpEnabled } from "../packages/protocol/src/google-mcp.ts";

const GOOGLE_MCP_ENABLED = googleMcpEnabled();
import {
  SCENARIOS,
  SHOTS,
  SHOT_SIZE,
  STATES,
  SIZES,
  enterState,
  parseArgs,
  renderMarkdown,
  selectMatrix,
  shotName,
  untranslatedSummary,
} from "./ui-audit.mjs";

test("parseArgs keeps the defaults and reads lists", () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.skipBuild, false);
  assert.equal(defaults.only, null);
  assert.match(defaults.out, /\.ui-audit[/\\]latest$/);
  const options = parseArgs([
    "--skip-build",
    "--only",
    "chat, palette",
    "--sizes",
    "min",
    "--themes",
    "dark",
  ]);
  assert.equal(options.skipBuild, true);
  assert.deepEqual(options.only, ["chat", "palette"]);
  assert.deepEqual(options.sizes, ["min"]);
  assert.deepEqual(options.themes, ["dark"]);
  assert.throws(() => parseArgs(["--nope"]), /unknown option/);
  assert.throws(() => parseArgs(["--only"]), /needs a value/);
});

test("desktop profiles keep their CSS dimensions and leave the default sweep unchanged", () => {
  const { sizes } = selectMatrix(
    parseArgs(["--sizes", "desktop1512,desktop1800,uhd"]),
  );
  assert.deepEqual(
    sizes.map(({ width, height }) => [width, height]),
    [
      [1512, 982],
      [1800, 1169],
      [3840, 2160],
    ],
  );
  assert.deepEqual(selectMatrix(parseArgs([])).sizes, SIZES);
});

test("selectMatrix filters and rejects unknown names", () => {
  const all = selectMatrix(parseArgs([]));
  assert.equal(all.states.length, STATES.length);
  assert.equal(all.sizes.length, SIZES.length);
  const some = selectMatrix(parseArgs(["--only", "chat", "--sizes", "min"]));
  assert.deepEqual(
    some.states.map((state) => state.id),
    ["chat"],
  );
  assert.deepEqual(
    some.sizes.map((size) => size.id),
    ["min"],
  );
  assert.throws(
    () => selectMatrix(parseArgs(["--only", "nope"])),
    /unknown state: nope/,
  );
});

test("dsh model start states cover no pick, a default, and an empty account", () => {
  const none = STATES.find((state) => state.id === "worker-start-dsh-model-none");
  const withDefault = STATES.find(
    (state) => state.id === "worker-start-dsh-model-default",
  );
  const empty = STATES.find((state) => state.id === "worker-start-dsh-model-empty");
  assert.equal(none?.scenario, "server-dsh-ready");
  assert.equal(withDefault?.scenario, "server-dsh-default");
  assert.equal(empty?.scenario, "server-dsh-no-models");
  assert.deepEqual(SCENARIOS["server-dsh-default"]?.query, {
    fakeServer: "1",
    fakeDsh: "default",
  });
  assert.deepEqual(SCENARIOS["server-dsh-no-models"]?.query, {
    fakeServer: "1",
    fakeDsh: "no-models",
  });
  for (const state of [none, withDefault, empty]) {
    assert.deepEqual(state?.enter, ["server-workers", "start-dsh-model"]);
  }
});

test("every state has a unique id and a known scenario", () => {
  const ids = STATES.map((state) => state.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of [
    "artifacts-link-completion",
    "artifacts-backlinks",
    "artifacts-search-results",
    "artifacts-search-offline",
    "artifacts-empty",
    "artifacts-math",
    "settings-memory",
    "settings-keys",
    "settings-general-server",
    "bot-info-rail-handoff",
    "chat-failed-send",
    "chat-failed-send-delete-only",
    "chat-handoff-one",
    "chat-handoff-two",
    "chat-handoff-auto",
    "chat-handoff-counting",
    "chat-handoff-keep",
    "choice-card-after-message",
    "choice-card-undo",
    "draft-card-mapped",
    "draft-card-table",
    "draft-card-table-observed",
    "draft-card-table-tool",
    "draft-card-table-details",
    "draft-card-mapped-editor",
    "draft-card-table-editor",
    "draft-card-sent",
    "draft-card-discarded",
    "draft-card-expired",
    "draft-card-edited",
    "chat-catch-up",
    "chat-catch-up-structure",
    "run-card-ran",
    "run-card-failed",
    "run-card-pending",
    "memory-empty",
    "memory-few",
    "memory-files",
    "memory-delete-fact",
    "memory-delete-all-facts",
    "memory-delete-all-files",
    "memory-many",
    "memory-korean",
    "memory-from-bot-info",
    "memory-records-active",
    "memory-records-pending",
    "memory-records-empty",
    "memory-records-detail",
    "memory-records-edit",
    "memory-records-retire",
    "memory-records-new",
    "memory-records-many",
    "memory-records-project",
    "memory-records-team",
    "memory-team-empty",
    "memory-team-eight",
    "memory-team-full",
    "team-memory-row",
    "team-routing-row",
    "composer-images",
    "composer-direct",
    "model-picker-open",
    "model-picker-older",
    "model-picker-search",
    "model-picker-no-match",
    "model-picker-follow-bot",
    "model-picker-scope",
    "model-picker-signed-out",
    "model-picker-failed",
    "bot-info-rail-model-narrow",
    "sent-mention",
    "image-viewer-fit",
    "image-viewer-zoomed",
    "image-viewer-menu",
    "chat-images-two",
    "chat-images-three",
    "chat-images-four",
    "image-group-viewer-first",
    "image-group-viewer-middle",
    "image-group-viewer-last",
    "connect-apps-open",
    "connect-apps-custom-icon",
    "connect-apps-add-account",
    "connect-apps-add-account-waiting",
    "quick-chat-empty",
    "quick-chat-exchange",
    "quick-chat-refused",
    "quick-chat-outdated",
    "quick-chat-korean",
    "quick-chat-stop-tooltip",
    "composer-stop-tooltip",
    "composer-voice-recording",
    "composer-voice-unavailable",
    "reply-read-aloud",
    "launch-saved-tabs",
    "launch-saved-tabs-open",
    "settings-keys",
    "settings-web-search-empty",
    "settings-web-search-outdated",
    "settings-web-search-refused",
    "settings-team-routing-set",
    "settings-team-routing-invalid",
    "settings-team-routing-outdated",
    "team-reroute-menu-jev-off",
    "usage-web-search",
    "usage-tokens",
    "usage-tokens-outdated",
    "chat-search-suggestions",
    "team-tagged-thread",
    "team-reroute-menu",
    "team-answered-line",
    "team-answered-for-line",
    "team-bot-answer-thread",
    "team-classifying",
    "team-activity-pair",
    "team-activity-pair-open",
    "team-activity-mixed",
    "team-activity-mixed-open",
    "models-engine-on-device",
    "selection-chat",
    "selection-file-pdf",
    "selection-file-text",
    "worker-start-dsh",
    "worker-start-dsh-not-installed",
    "worker-start-dsh-no-account",
    "worker-start-dsh-model-none",
    "worker-start-dsh-model-default",
    "worker-start-dsh-model-open",
    "worker-start-dsh-model-empty",
    "sidebar-hidden-bots-reorder",
    "sidebar-hidden-bots-drag-target",
    "sidebar-hidden-bots-tooltip",
  ]) {
    assert.ok(ids.includes(id), id);
  }
  for (const state of STATES)
    assert.ok(
      [
        "default",
        "roster-cached",
        "saved-tabs",
        "queue",
        "failed-send",
        "failed-send-delete-only",
        "long",
        "older",
        "long-routines",
        "team",
        "team-draft",
        "team-elicitation",
        "team-elicitation-resolved",
        "team-elicitation-expired",
        "team-paused",
        "team-origin",
        "team-crowd",
        "team-classify",
        "team-workers",
        "team-queue",
        "team-bot-mentions",
        "team-models-mixed",
        "team-models-no-seats",
        "demo",
        "home",
        "server",
        "server-usage",
        "server-dsh-ready",
        "server-dsh-missing",
        "server-dsh-no-account",
        "server-dsh-default",
        "server-dsh-no-models",
        "server-signed-out",
        "server-models-failed",
        "bot-model-tier",
        "bot-model-overrides",
        "connect-refused",
        "connect-empty",
        "server-settings",
        "design",
        "import-design",
        "designer-settings",
        "terminal-wait",
        "refused",
        "pair-error",
        "move-error",
        "comments",
        "imported",
        "install-running",
        "install-failed",
        "semantic-down",
        "signin-preparing",
        "signin-device-code",
        "signin-check-timeout",
        "signin-codex-failed",
        "signin-chatgpt-failed",
        "signin-chatgpt-plan",
        "codex-only",
        "chatgpt-single",
        "antigravity-two",
        "first-run",
        "first-run-offline",
        "get-started-offers",
        "place-checking",
        "place-failed",
        "first-run-bot",
        "first-run-chat",
        "first-run-extras",
        "mac-setup-working",
        "mac-setup-waiting",
        "mac-setup-failed",
        "mac-setup-ready",
        "mac-setup-off",
        "moved",
        "moved-ssh",
        "devices",
        "devices-direct",
        "devices-relay",
        "devices-tailscale",
        "devices-relay-limit",
        "devices-blocked",
        "devices-moving",
        "devices-reconnect-failed",
        "devices-moved",
        "devices-moved-far",
        "devices-computer",
        "devices-computer-ready",
        "devices-merged",
        "devices-app-only",
        "devices-cua-warning",
        "devices-unmerged",
        "devices-pair-key",
        "devices-mac",
        "devices-mac-missing",
        "devices-mac-not-on-path",
        "devices-mac-shadowed",
        "devices-mac-foreign",
        "devices-mac-failed",
        "devices-mac-mismatch",
        "devices-mac-off",
        "import-conflict",
        "media-size",
        "media-size-empty",
        "media-size-error",
        "usage-unknown",
        "usage-ring",
        "signin-not-installed",
        "signin-install-failed",
        "usage-error",
        "usage-seats",
        "usage-tokens-empty",
        "usage-tokens-error",
        "usage-tokens-outdated",
        "work-steps",
        "exchange-live",
        "exchange-ending",
        "usage-limit",
        "wide",
        "visualize",
        "line-breaks",
        "code-blocks",
        "newer-kind",
        "file-posts",
        "image-groups",
        "quiet-turns",
        "worker-quiet",
        "file-reply",
        "soul",
        "catch-up",
        "catch-up-structure",
        "suggestion",
        "suggestion-long",
        "handoff-one",
        "handoff-two",
        "handoff-auto",
        "handoff-counting",
        "handoff-keep",
        "choice-after-message",
        "update-ready",
        "update-downloading",
        "update-server-behind",
        "update-several",
        "update-devices",
        "update-waiting",
        "uuid-bots",
        "memory-empty",
        "memory-many",
        "memory-korean",
        "memory-records",
        "memory-records-empty",
        "memory-records-many",
        "memory-records-team",
        "memory-hub",
        "memory-hub-attention",
        "memory-hub-partial",
        "memory-overview",
        "memory-overview-empty",
        "memory-overview-conflict",
        "memory-overview-error",
        "memory-sources",
        "memory-sources-empty",
        "memory-sources-add-laptop",
        "memory-history",
        "memory-history-empty",
        "memory-history-failed",
        "memory-team-empty",
        "memory-team-eight",
        "memory-team-full",
        "team-memory-row",
        "team-routing-row",
        "quick-empty",
        "quick-exchange",
        "quick-refused",
        "quick-outdated",
        "quick-korean",
        "quick-running",
        "web-search-empty",
        "web-search-outdated",
        "typesafe-set",
        "typesafe-invalid",
        "typesafe-outdated",
        "voice-unavailable",
        "voice-installing",
        "voice-failed",
        "voice-external",
        "voice-unsupported",
        "voice-minjun",
        "call-listening",
        "call-thinking",
        "call-speaking",
        "call-working",
        "call-muted",
        "call-waiting",
        "call-error",
        "call-error-mic",
        "call-mode-menu-available",
        "call-mode-menu-unavailable",
        "call-preparing",
        "call-duplex",
        "call-fallback",
        "call-other-chat",
        "call-recap",
        "call-team-listening",
        "call-team-recap",
        "search-suggestions",
      ].includes(state.scenario),
      state.id,
    );
  for (const [id, scenario] of [
    ["first-run", "first-run"],
    ["first-run-offline", "first-run-offline"],
    ["first-run-bot", "first-run-bot"],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, scenario, id);
    assert.equal(state?.enter, null, id);
  }
  assert.equal(
    STATES.find((state) => state.id === "composer-voice-notice"),
    undefined,
  );
  for (const [id, scenario, arg] of [
    ["composer-voice-recording", "default", "recording"],
    ["composer-voice-unavailable", "voice-unavailable", "notice"],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, scenario, id);
    assert.deepEqual(state?.enter, ["composer-voice", arg], id);
  }
  assert.equal(SCENARIOS["voice-unavailable"]?.query?.fakeVoice, "unavailable");
  assert.deepEqual(
    STATES.find((state) => state.id === "team-reroute-menu-jev-off")?.enter,
    ["team-reroute-menu", "leader"],
  );
  const teamDraft = STATES.find((state) => state.id === "team-seat-draft-card");
  assert.equal(teamDraft?.scenario, "team-draft");
  assert.deepEqual(teamDraft?.enter, ["team-seat"]);
  assert.equal(
    teamDraft?.reveal,
    ".draft-card[data-message-id='draft:fake-draft-seat']",
  );
  assert.equal(SCENARIOS["team-draft"]?.query?.fakeTeamDraft, "1");
  for (const [id, scenario, arg] of [
    ["team-seat-elicitation", "team-elicitation", "pending"],
    ["team-seat-elicitation-resolved", "team-elicitation-resolved", "resolved"],
    ["team-seat-elicitation-expired", "team-elicitation-expired", "expired"],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, scenario, id);
    assert.deepEqual(state?.enter, ["team-seat-elicitation", arg], id);
  }
  assert.deepEqual(SCENARIOS["team-elicitation"]?.query, {
    fakeTeam: "1",
    fakeElicitation: "1",
  });
  assert.deepEqual(SCENARIOS["team-elicitation-resolved"]?.query, {
    fakeTeam: "1",
    fakeElicitation: "resolved",
  });
  assert.deepEqual(SCENARIOS["team-elicitation-expired"]?.query, {
    fakeTeam: "1",
    fakeElicitation: "expired",
  });
  const teamPaused = STATES.find((state) => state.id === "team-paused-banner");
  assert.equal(teamPaused?.scenario, "team-paused");
  assert.deepEqual(teamPaused?.enter, [
    "team",
    "button[aria-label^='Design review']",
  ]);
  assert.equal(SCENARIOS["team-paused"]?.query?.fakeTeamPaused, "1");
  for (const variant of ["set", "invalid", "outdated"]) {
    assert.equal(
      SCENARIOS[`typesafe-${variant}`]?.query?.fakeTypesafe,
      variant,
    );
    assert.deepEqual(
      STATES.find((state) => state.id === `settings-team-routing-${variant}`)
        ?.enter,
      ["settings", "Keys"],
    );
  }
  for (const [id, enter] of [
    ["feedback", ["feedback"]],
    ["feedback-preview", ["feedback", "preview"]],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, "default", id);
    assert.deepEqual(state?.enter, enter, id);
  }
  assert.equal(
    STATES.find((state) => state.id === "feedback-preview")?.reveal,
    ".feedback-preview-body",
  );
  for (const [id, enter, reveal] of [
    [
      "draft-card-table-observed",
      ["draft-card"],
      `.draft-card[data-message-id='draft:fake-draft-table-observed']`,
    ],
    [
      "draft-card-table-tool",
      ["draft-card"],
      `.draft-card[data-message-id='draft:fake-draft-table-tool']`,
    ],
    [
      "draft-card-mapped-editor",
      ["draft-card"],
      ".draft-card[data-message-id='draft:fake-draft-mapped'] .draft-card-edit-area",
    ],
    [
      "draft-card-table-editor",
      ["draft-card"],
      ".draft-card[data-message-id='draft:fake-draft-table-observed'] .draft-card-edit-input",
    ],
    [
      "draft-card-edited",
      ["draft-card"],
      ".draft-card[data-message-id='draft:fake-draft-edited']",
    ],
    [
      "draft-card-table-details",
      ["draft-card", "details"],
      ".draft-card[data-message-id='draft:fake-draft-table-observed'] .draft-card-details-body",
    ],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, "server", id);
    assert.deepEqual(state?.enter, enter, id);
    assert.equal(state?.reveal, reveal, id);
  }
  const readAloud = STATES.find((state) => state.id === "reply-read-aloud");
  assert.equal(readAloud?.scenario, "default");
  assert.deepEqual(readAloud?.enter, ["read-aloud", "playing"]);
  const live = STATES.find((state) => state.id === "team-live");
  assert.equal(live?.scenario, "team");
  assert.deepEqual(live?.enter, ["team-live"]);
  const reply = STATES.find((state) => state.id === "team-live-reply");
  assert.equal(reply?.scenario, "team");
  assert.deepEqual(reply?.enter, ["team-live-reply"]);
  const classifying = STATES.find((state) => state.id === "team-classifying");
  assert.equal(classifying?.scenario, "team-classify");
  assert.deepEqual(classifying?.enter, ["team-classifying"]);
  assert.equal(SCENARIOS["team-classify"]?.query?.fakeTeamClassify, "1");
  for (const [id, action] of [
    ["team-tagged-thread", "team-tagged"],
    ["team-reroute-menu", "team-reroute-menu"],
    ["team-answered-line", "team-answered"],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, "team", id);
    assert.deepEqual(state?.enter, [action], id);
  }
  for (const [id, action] of [
    ["team-answered-for-line", "team-answered-for"],
    ["team-bot-answer-thread", "team-bot-answer"],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, "team-origin", id);
    assert.deepEqual(state?.enter, [action], id);
  }
  const pins = STATES.find((state) => state.id === "sidebar-pins");
  assert.equal(pins?.scenario, "default");
  assert.deepEqual(pins?.enter, ["roster"]);
  for (const [id, arg, reveal] of [
    ["sidebar-hidden-bots", "closed", ".hidden-bots .sidebar-section-toggle"],
    ["sidebar-hidden-bots-open", "open", ".hidden-bots .bot-list .bot-row"],
    ["sidebar-hidden-bots-reorder", "reorder", ".hidden-bots .bot-list"],
    ["sidebar-hidden-bots-drag-target", "drag-target", ".hidden-bots"],
    [
      "sidebar-hidden-bots-tooltip",
      "closed",
      ".hidden-bots .sidebar-section-toggle",
    ],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, "team", id);
    assert.deepEqual(state?.enter, ["hidden-bots", arg], id);
    assert.equal(state?.reveal, reveal, id);
  }
  const sectionsClosed = STATES.find(
    (entry) => entry.id === "sidebar-sections-closed",
  );
  assert.equal(sectionsClosed?.scenario, "team");
  assert.deepEqual(sectionsClosed?.enter, ["sidebar-sections", "closed"]);
  assert.equal(
    sectionsClosed?.reveal,
    ".teams-section .sidebar-section-toggle",
  );
  const hiddenTooltip = STATES.find(
    (entry) => entry.id === "sidebar-hidden-bots-tooltip",
  );
  assert.equal(hiddenTooltip?.tooltip, true);
  assert.equal(hiddenTooltip?.hover, ".hidden-bots .sidebar-section-toggle");
  const noUpdate = STATES.find((state) => state.id === "sidebar-no-update");
  assert.equal(noUpdate?.scenario, "default");
  assert.equal(noUpdate?.enter, null);
  const updateReady = STATES.find(
    (state) => state.id === "sidebar-update-ready",
  );
  assert.equal(updateReady?.scenario, "update-ready");
  assert.equal(updateReady?.enter, null);
  assert.equal(SCENARIOS["update-ready"]?.query?.fakeUpdate, "ready");
  const downloading = STATES.find(
    (state) => state.id === "sidebar-update-downloading",
  );
  assert.equal(downloading?.scenario, "update-downloading");
  assert.equal(
    SCENARIOS["update-downloading"]?.query?.fakeUpdate,
    "downloading",
  );
  for (const [id, kind] of [
    ["cleanup-media", "large"],
    ["cleanup-media-empty", "empty"],
    ["cleanup-media-error", "error"],
  ]) {
    const state = STATES.find((candidate) => candidate.id === id);
    assert.deepEqual(state?.enter, ["settings", "Cleanup"]);
    assert.equal(SCENARIOS[state?.scenario ?? ""]?.query?.fakeMediaSize, kind);
  }
  const serverBehind = STATES.find(
    (state) => state.id === "sidebar-update-server-behind",
  );
  assert.equal(serverBehind?.scenario, "update-server-behind");
  assert.equal(
    SCENARIOS["update-server-behind"]?.query?.fakeUpdate,
    "server-behind",
  );
  for (const [id, scenario, kind] of [
    ["sidebar-update-hint-one", "update-ready", "ready"],
    ["sidebar-update-hint-several", "update-several", "several"],
  ]) {
    const hint = STATES.find((state) => state.id === id);
    assert.equal(hint?.scenario, scenario, id);
    assert.equal(hint?.hover, ".sidebar-footer-update", id);
    assert.equal(hint?.tooltip, true, id);
    assert.equal(SCENARIOS[scenario]?.query?.fakeUpdate, kind, id);
  }
  const restarting = STATES.find(
    (state) => state.id === "sidebar-update-restarting",
  );
  assert.equal(restarting?.scenario, "update-ready");
  assert.deepEqual(restarting?.enter, ["update-restart"]);
  for (const [id, kind] of [
    ["avatar-idle", "idle"],
    ["avatar-working", "working"],
    ["avatar-unread", "unread"],
    ["avatar-computer", "computer"],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, "default", id);
    assert.deepEqual(state?.enter, ["avatar-roster", kind], id);
  }
  const mention = STATES.find((state) => state.id === "team-mention");
  assert.equal(mention?.scenario, "team");
  assert.deepEqual(mention?.enter, ["team-mention"]);
  const mentionUuid = STATES.find((state) => state.id === "mention-uuid");
  assert.equal(mentionUuid?.scenario, "uuid-bots");
  assert.deepEqual(mentionUuid?.enter, ["mention-uuid"]);
  assert.equal(SCENARIOS["uuid-bots"]?.query?.fakeUuidBots, "1");
  const singleImg = STATES.find((state) => state.id === "chat-image-single");
  assert.equal(singleImg?.scenario, "default");
  assert.deepEqual(singleImg?.enter, ["bot-image", 4]);
  const gridImg = STATES.find((state) => state.id === "chat-image-grid");
  assert.equal(gridImg?.scenario, "default");
  assert.deepEqual(gridImg?.enter, ["bot-image", 5]);
  for (const [id, mode] of [
    ["image-viewer-fit", "fit"],
    ["image-viewer-zoomed", "zoomed"],
    ["image-viewer-menu", "menu"],
  ]) {
    const viewer = STATES.find((state) => state.id === id);
    assert.equal(viewer?.scenario, "default", id);
    assert.deepEqual(viewer?.enter, ["image-viewer", mode], id);
  }
  const queueEdit = STATES.find((state) => state.id === "queue-edit");
  assert.equal(queueEdit?.scenario, "queue");
  assert.deepEqual(queueEdit?.enter, ["queue-edit", 2]);
  const connectAppsOpen = STATES.find(
    (state) => state.id === "connect-apps-open",
  );
  assert.equal(connectAppsOpen?.scenario, "server");
  assert.deepEqual(connectAppsOpen?.enter, ["connect-apps", "open"]);
  assert.equal(SCENARIOS["connect-empty"]?.query?.fakeConnectors, "empty");
  if (GOOGLE_MCP_ENABLED) {
    for (const [id, arg] of [
      ["connect-apps-google-docs", "google-docs"],
      ["connect-apps-google-docs-own-client", "google-docs-own-client"],
      ["connect-apps-google-sheets", "google-sheets"],
      ["connect-apps-google-slides", "google-slides"],
    ]) {
      const state = STATES.find((entry) => entry.id === id);
      assert.equal(state?.scenario, "connect-empty", id);
      assert.deepEqual(state?.enter, ["connect-apps", arg], id);
    }
  }
  const addAccount = STATES.find(
    (state) => state.id === "connect-apps-add-account",
  );
  assert.equal(addAccount?.scenario, "server");
  assert.deepEqual(addAccount?.enter, ["connect-apps", "add-account"]);
  assert.equal(addAccount?.reveal, ".connector-signin");
  const addAccountWaiting = STATES.find(
    (state) => state.id === "connect-apps-add-account-waiting",
  );
  assert.equal(addAccountWaiting?.scenario, "server");
  assert.deepEqual(addAccountWaiting?.enter, [
    "connect-apps",
    "add-account-waiting",
  ]);
  assert.equal(addAccountWaiting?.reveal, ".connector-signin");
  const queueStrip = STATES.find((state) => state.id === "queue-strip");
  assert.equal(queueStrip?.scenario, "queue");
  assert.deepEqual(queueStrip?.enter, ["queue", 2]);
  assert.equal(SCENARIOS.queue?.query?.fakeQueue, "1");
  const newTeam = STATES.find((state) => state.id === "new-team");
  assert.equal(newTeam?.scenario, "default");
  assert.deepEqual(newTeam?.enter, ["click", "button[aria-label='New team']"]);
  const terminalTab = STATES.find(
    (state) => state.id === "workspace-terminal-tab",
  );
  assert.equal(terminalTab?.scenario, "default");
  assert.deepEqual(terminalTab?.enter, ["terminal-tab"]);
  const sidePane = STATES.find((state) => state.id === "chat-side-pane");
  assert.equal(sidePane?.scenario, "default");
  assert.deepEqual(sidePane?.enter, ["terminal-tab"]);
  const longTab = STATES.find((state) => state.id === "workspace-long-tab");
  assert.equal(longTab?.scenario, "default");
  assert.deepEqual(longTab?.enter, ["long-tab"]);
  const models = STATES.find((state) => state.id === "models-providers");
  assert.equal(models?.scenario, "default");
  assert.deepEqual(models?.enter, ["models-page"]);
  const connect = STATES.find((state) => state.id === "models-connect");
  assert.equal(connect?.scenario, "default");
  assert.deepEqual(connect?.enter, ["models-page", "connect"]);
  const usage = STATES.find((state) => state.id === "models-usage");
  assert.equal(usage?.scenario, "default");
  assert.deepEqual(usage?.enter, ["models-page", "usage"]);
  assert.deepEqual(SCENARIOS["codex-only"]?.query, {
    fakeSubscriptions: "codex-only",
  });
  assert.deepEqual(SCENARIOS["chatgpt-single"]?.query, {
    fakeSubscriptions: "chatgpt-single",
  });
  assert.equal(
    STATES.find((state) => state.id === "models-codex-only")?.scenario,
    "codex-only",
  );
  assert.equal(
    STATES.find((state) => state.id === "models-chatgpt-signed-in")?.reveal,
    ".models-row[data-provider='chatgpt']",
  );
  const antigravityTwo = STATES.find(
    (state) => state.id === "models-antigravity-accounts",
  );
  assert.equal(antigravityTwo?.scenario, "antigravity-two");
  assert.deepEqual(antigravityTwo?.enter, ["models-page"]);
  assert.equal(
    antigravityTwo?.reveal,
    ".models-row[data-provider='antigravity']",
  );
  assert.deepEqual(SCENARIOS["antigravity-two"]?.query, {
    fakeSubscriptions: "antigravity-two",
  });
  for (const id of ["worker-codex-sign-in", "worker-codex-signing-in"]) {
    const state = STATES.find((candidate) => candidate.id === id);
    assert.equal(state?.scenario, "server", id);
    assert.deepEqual(state?.enter, [
      "server-workers",
      id.replace("worker-", ""),
    ]);
  }
  const workerTerminal = STATES.find(
    (candidate) => candidate.id === "worker-pane-terminal",
  );
  assert.equal(workerTerminal?.scenario, "server");
  assert.deepEqual(workerTerminal?.enter, ["server-workers", "terminal"]);
  const workerReport = STATES.find(
    (candidate) => candidate.id === "worker-progress-report",
  );
  assert.equal(workerReport?.scenario, "server");
  assert.deepEqual(workerReport?.enter, ["server-workers", "report"]);
  const workerCommand = STATES.find(
    (candidate) => candidate.id === "worker-command-report",
  );
  assert.equal(workerCommand?.scenario, "server");
  assert.deepEqual(workerCommand?.enter, ["server-workers", "command"]);
  const status = STATES.find((state) => state.id === "models-needs-sign-in");
  assert.equal(status?.scenario, "default");
  assert.deepEqual(status?.enter, ["models-page", "status"]);
  const directory = STATES.find((state) => state.id === "models-directory");
  assert.equal(directory?.scenario, "server");
  assert.deepEqual(directory?.enter, ["models-page", "directory"]);
  assert.equal(directory?.reveal, ".models-directory-providers");
  const directorySearch = STATES.find(
    (state) => state.id === "models-directory-search",
  );
  assert.equal(directorySearch?.scenario, "server");
  assert.deepEqual(directorySearch?.enter, ["models-page", "directory-search"]);
  assert.equal(directorySearch?.reveal, ".models-directory-results");
  const defaultCard = STATES.find(
    (state) => state.id === "models-new-bot-default",
  );
  assert.equal(defaultCard?.scenario, "server");
  assert.deepEqual(defaultCard?.enter, ["models-page", "new-bot-default"]);
  assert.equal(defaultCard?.reveal, ".models-new-bot-default");
  assert.equal(
    STATES.find((state) => state.id === "new-bot")?.reveal,
    ".new-bot-model",
  );
  for (const [id, scenario] of [
    ["settings-connection", "default"],
    ["settings-connection-paired", "server"],
    ["settings-connection-refused", "refused"],
  ]) {
    const state = STATES.find((candidate) => candidate.id === id);
    assert.equal(state?.scenario, scenario, id);
    assert.deepEqual(state?.enter, ["settings", "Connection"]);
  }
  const linkInvalid = STATES.find(
    (candidate) => candidate.id === "settings-connection-link-invalid",
  );
  assert.equal(linkInvalid?.scenario, "default");
  assert.deepEqual(linkInvalid?.enter, ["connection-link", "invalid"]);
  for (const [id, enter, reveal] of [
    ["routine-message", ["routine-card", "message"], ".message-routine"],
    ["routine-quiet", ["routine-card", "quiet"], ".message-routine"],
    ["routine-run-progress", ["routine-run", "running"], undefined],
    ["routine-run-done", ["routine-run", "done"], undefined],
    ["routine-card", ["routine-card", "result"], ".briefing-card"],
    ["routine-card-open", ["routine-card", "open"], ".briefing-card .work"],
    [
      "routine-card-error",
      ["routine-card", "error"],
      ".briefing-card[data-state='error']",
    ],
    ["routine-dialog-weekly", ["routine-dialog", "weekly"], undefined],
    ["routine-dialog-interval", ["routine-dialog", "interval"], undefined],
    ["routine-dialog-once", ["routine-dialog", "once"], undefined],
  ]) {
    const state = STATES.find((candidate) => candidate.id === id);
    assert.equal(state?.scenario, "server", id);
    assert.deepEqual(state?.enter, enter);
    assert.equal(state?.reveal, reveal, id);
  }
  assert.equal(SCENARIOS["work-steps"]?.query?.fakeWork, "1");
  for (const [id, arg, reveal] of [
    ["work-running-search", "search", ".work[data-run='running']"],
    [
      "work-running-thinking",
      "thinking",
      ".work[data-run='running'] .work-live-thinking",
    ],
    ["work-finished", "finished", ".work[data-run='done']"],
    ["work-finished-open", "open", ".step-list"],
    ["work-summary-command", "summary-command", ".work-toggle[data-summary]"],
    ["work-summary-search", "summary-search", ".work-toggle[data-summary]"],
    [
      "work-progress-header",
      "progress-header",
      ".work[data-run='done'] .work-toggle",
    ],
    [
      "work-trace-timeline",
      "trace-timeline",
      ".work[data-run='done'] .work-activity",
    ],
    [
      "work-trace-accordion",
      "trace-accordion",
      ".work[data-run='done'] .step-code",
    ],
    [
      "work-trace-live",
      "trace-live",
      ".work[data-run='running'] .step[data-status='running'] .step-row",
    ],
    [
      "work-trace-subagents",
      "trace-subagents",
      ".work[data-run='running'] .subagent-group",
    ],
    [
      "work-trace-report",
      "trace-report",
      ".work[data-run='done'] .work-report",
    ],
    [
      "work-trace-error",
      "trace-error",
      ".work[data-run='done'] .step-code-block[data-error]",
    ],
    [
      "work-trace-denied",
      "trace-denied",
      ".work[data-run='done'] .step-code-block[data-error]",
    ],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, "work-steps", id);
    assert.deepEqual(state?.enter, ["work-steps", arg]);
    assert.equal(state?.reveal, reveal, id);
  }
  const replyReference = STATES.find((state) => state.id === "reply-reference");
  assert.equal(replyReference?.scenario, "default");
  assert.equal(replyReference?.enter, null);
  assert.equal(replyReference?.reveal, ".reply-quote");
  const replyStrip = STATES.find((state) => state.id === "reply-strip");
  assert.equal(replyStrip?.scenario, "default");
  assert.deepEqual(replyStrip?.enter, ["reply-strip"]);
  for (const [id, scenario, arg, reveal] of [
    ["exchange-closed", "default", "closed", ".exchange-row"],
    ["exchange-open", "default", "open", ".exchange-row"],
    ["exchange-single", "default", "single", ".system-event-delivered"],
    ["exchange-running", "exchange-live", "running", ".system-event-delivered"],
    ["exchange-ended", "exchange-ending", "ended", ".system-event-delivered"],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, scenario, id);
    assert.deepEqual(state?.enter, ["exchange", arg]);
    assert.equal(state?.reveal, reveal, id);
  }
  for (const [id, scenario, enter] of [
    ["settings-devices-merged", "devices-merged", ["settings", "Devices"]],
    ["settings-devices-app-only", "devices-app-only", ["settings", "Devices"]],
    ["settings-devices-pair", "devices", ["settings", "Devices"]],
    ["settings-devices-pair-key", "devices-pair-key", ["settings", "Devices"]],
    [
      "settings-devices-cua-warning",
      "devices-cua-warning",
      ["devices", "cua-warning"],
    ],
    ["settings-devices-unmerged", "devices-unmerged", ["settings", "Devices"]],
    [
      "settings-devices-revoke-confirm",
      "devices-merged",
      ["devices", "revoke"],
    ],
    ["settings-devices-mac", "devices-mac", ["settings", "Devices"]],
    ["settings-devices-mac-off", "devices-mac-off", ["settings", "Devices"]],
  ]) {
    const state = STATES.find((entry) => entry.id === id);
    assert.equal(state?.scenario, scenario, id);
    assert.deepEqual(state?.enter, enter, id);
  }
});

test("group-live waits for the group activity row instead of data-streaming", async () => {
  const source = enterState.toString();
  const groupAt = source.indexOf('action === "team-live"');
  const scrollAt = source.indexOf('action === "scroll-up"');
  assert.ok(groupAt >= 0 && scrollAt > groupAt);
  assert.doesNotMatch(source.slice(groupAt, scrollAt), /data-streaming/);
  const streamAt = source.indexOf('arg === "stream"');
  const draftAt = source.indexOf('action === "draft-card"');
  assert.ok(streamAt >= 0 && draftAt > streamAt);
  assert.match(
    source.slice(streamAt, draftAt),
    /worker-pane \[data-streaming="true"\]/,
  );
  let clicked = false;
  let activityReady = false;
  const button = {
    getAttribute: (name) => (name === "aria-label" ? "Desk" : null),
    click: () => {
      clicked = true;
      setTimeout(() => {
        activityReady = true;
      }, 25);
    },
  };
  const activityRow = {
    getAttribute: (name) =>
      name === "aria-label"
        ? 'Chief of Staff: Searching memory for "shared notes decision"'
        : null,
    textContent: 'Searching memory for "shared notes decision"',
    querySelector: () => null,
  };
  const thread = {
    get textContent() {
      return activityReady
        ? 'What did we decide about the shared notes? Searching memory for "shared notes decision"'
        : "What did we decide about the shared notes?";
    },
    querySelectorAll: (selector) =>
      selector === ".typing-row button.typing-row-toggle" && activityReady
        ? [activityRow]
        : [],
  };
  const previousDocument = globalThis.document;
  globalThis.document = {
    querySelectorAll: (selector) => (selector === "button" ? [button] : []),
    querySelector: (selector) =>
      selector === ".thread-scroll" && clicked ? thread : null,
  };
  try {
    assert.equal(await enterState("team-live"), true);
    assert.equal(clicked, true);
    assert.equal(activityReady, true);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("group-live-reply waits for the labelled activity row while the bot writes", async () => {
  let clicked = false;
  let dots = 0;
  let label = "";
  const button = {
    getAttribute: (name) => (name === "aria-label" ? "Studio" : null),
    click: () => {
      clicked = true;
      setTimeout(() => {
        dots = 0;
      }, 10);
      setTimeout(() => {
        label = 'Searching memory for "launch brief"';
      }, 25);
    },
  };
  const activityRow = {
    getAttribute: (name) =>
      name === "aria-label"
        ? 'Writing: Searching memory for "launch brief"'
        : null,
    get textContent() {
      return label;
    },
    querySelectorAll: (selector) =>
      selector === ".typing-row-dot" ? Array.from({ length: dots }) : [],
  };
  const thread = {
    textContent: "Draft the launch note from the brief.",
    querySelectorAll: (selector) =>
      selector === ".typing-row button.typing-row-toggle" ? [activityRow] : [],
  };
  const previousDocument = globalThis.document;
  globalThis.document = {
    querySelectorAll: (selector) => (selector === "button" ? [button] : []),
    querySelector: (selector) =>
      selector === ".thread-scroll" && clicked ? thread : null,
  };
  try {
    assert.equal(await enterState("team-live-reply"), true);
    assert.equal(dots, 0);
    assert.equal(label, 'Searching memory for "launch brief"');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

function serverBotDocument({ onEdit, card }) {
  let opened = false;
  let menuOpen = false;
  const bot = {
    getAttribute: (name) =>
      name === "aria-label" ? "Operations, Classify Server" : null,
    click: () => {
      opened = true;
    },
    dispatchEvent: () => {
      menuOpen = true;
    },
  };
  const botInfoItem = { textContent: "Bot info", click() {} };
  return {
    activeElement: null,
    querySelectorAll: (selector) => {
      if (selector === ".sidebar button") return [bot];
      if (selector === "[role='menuitem']")
        return menuOpen ? [botInfoItem] : [];
      if (selector === ".thread-scroll .briefing-card" && opened) return [card];
      return [];
    },
    querySelector: (selector) => {
      if (selector === ".assistant[data-rail='closed']") return null;
      if (selector === ".assistant[data-rail='open']") return null;
      if (selector === ".bot-info [aria-label='Routines']") return {};
      if (selector === ".thread-scroll .message-routine")
        return opened ? {} : null;
      if (selector.startsWith(".briefing-card")) return card;
      return onEdit(selector);
    },
  };
}

test("routine-dialog opens Edit on the routine of each kind and waits for its fields", async () => {
  const previousDocument = globalThis.document;
  const expected = {
    weekly: ["Morning digest", ".schedule-day-chips"],
    interval: ["Check the deploy queue", ".schedule-interval"],
    once: ["Release notes reminder", ".schedule-once-input"],
  };
  const previousElement = globalThis.HTMLElement;
  const previousMouseEvent = globalThis.MouseEvent;
  globalThis.HTMLElement = class {};
  globalThis.MouseEvent = class {};
  try {
    for (const [kind, [name, fields]] of Object.entries(expected)) {
      let dialogOpen = false;
      globalThis.document = serverBotDocument({
        card: {},
        onEdit: (selector) => {
          if (selector === `.bot-info button[aria-label='Edit ${name}']`)
            return {
              click: () => {
                setTimeout(() => {
                  dialogOpen = true;
                }, 10);
              },
            };
          if (selector === `.routine-dialog ${fields}`)
            return dialogOpen ? {} : null;
          return null;
        },
      });
      assert.equal(await enterState("routine-dialog", kind), true, kind);
      assert.equal(dialogOpen, true, kind);
    }
    globalThis.document = serverBotDocument({ card: {}, onEdit: () => null });
    await assert.rejects(
      enterState("routine-dialog", "nope"),
      /unknown routine kind nope/,
    );
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousElement === undefined) delete globalThis.HTMLElement;
    else globalThis.HTMLElement = previousElement;
    if (previousMouseEvent === undefined) delete globalThis.MouseEvent;
    else globalThis.MouseEvent = previousMouseEvent;
  }
});

test("routine-card open waits for the card's step", async () => {
  let steps = 0;
  const card = {
    querySelector: (selector) =>
      selector === ".work-toggle"
        ? {
            click: () => {
              setTimeout(() => {
                steps = 1;
              }, 10);
            },
          }
        : null,
    querySelectorAll: (selector) =>
      selector === ".step-list .step" ? Array.from({ length: steps }) : [],
  };
  const previousDocument = globalThis.document;
  globalThis.document = serverBotDocument({ card, onEdit: () => null });
  try {
    assert.equal(await enterState("routine-card", "open"), true);
    assert.equal(steps, 1);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("a message with two, three, or four images and the viewer at first, middle, and last have their own states", () => {
  assert.deepEqual(SCENARIOS["image-groups"], {
    messages: 0,
    query: { fakeImageGroups: "1" },
  });
  for (const [id, first] of [
    ["chat-images-two", "pair-1.png"],
    ["chat-images-three", "trio-1.png"],
    ["chat-images-four", "group-1.png"],
  ]) {
    const state = STATES.find((candidate) => candidate.id === id);
    assert.equal(state?.scenario, "image-groups", id);
    assert.equal(state?.enter, null, id);
    assert.equal(
      state?.reveal,
      `.message:has(button[aria-label='Open ${first}'])`,
      id,
    );
  }
  for (const position of ["first", "middle", "last"]) {
    const state = STATES.find(
      (candidate) => candidate.id === `image-group-viewer-${position}`,
    );
    assert.equal(state?.scenario, "image-groups", position);
    assert.deepEqual(state?.enter, ["image-group-viewer", position], position);
  }
});

test("image-group-viewer opens the four-image message at the asked image and waits for its position", async () => {
  const previousDocument = globalThis.document;
  try {
    for (const [position, name, count] of [
      ["first", "group-1.png", "1 / 4"],
      ["middle", "group-2.png", "2 / 4"],
      ["last", "group-4.png", "4 / 4"],
    ]) {
      let opened = null;
      const loaded = { complete: true, naturalWidth: 800 };
      globalThis.document = {
        querySelector: (selector) => {
          if (selector.startsWith(".message-images button[aria-label='Open ")) {
            const asked = selector.slice(
              ".message-images button[aria-label='Open ".length,
              -"']".length,
            );
            return {
              querySelector: () => loaded,
              click: () => setTimeout(() => (opened = asked), 10),
            };
          }
          if (selector === ".lightbox img.lightbox-image")
            return opened ? loaded : null;
          if (selector === ".lightbox-count")
            return opened
              ? { textContent: `${String(Number(opened.slice(6, 7)))} / 4` }
              : null;
          return null;
        },
      };
      assert.equal(
        await enterState("image-group-viewer", position),
        true,
        position,
      );
      assert.equal(opened, name, position);
      assert.equal(`${opened.slice(6, 7)} / 4`, count, position);
    }
    await assert.rejects(
      enterState("image-group-viewer", "nope"),
      /unknown image-group-viewer position nope/,
    );
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("file posts, quiet turns, quiet Worker-end turns and a reply after a file post have their own chat states", () => {
  for (const [id, scenario, query, reveal] of [
    [
      "chat-file-posts",
      "file-posts",
      { fakeFiles: "1" },
      ".message[data-file-only]",
    ],
    ["chat-quiet-turns", "quiet-turns", { fakeQuiet: "1" }, ".work"],
    ["chat-file-reply", "file-reply", { fakeFileReply: "1" }, ".work"],
    [
      "chat-worker-quiet",
      "worker-quiet",
      { fakeWorkerQuiet: "1" },
      '.message[data-role="assistant"]',
    ],
  ]) {
    const state = STATES.find((candidate) => candidate.id === id);
    assert.equal(state?.scenario, scenario, id);
    assert.equal(state?.enter, null, id);
    assert.equal(state?.reveal, reveal, id);
    assert.deepEqual(SCENARIOS[scenario], { messages: 0, query }, id);
  }
});

test("routine-card quiet waits for one folded routine quiet line", async () => {
  let lines = 0;
  const server = serverBotDocument({ card: {}, onEdit: () => null });
  const previousDocument = globalThis.document;
  globalThis.document = {
    ...server,
    querySelectorAll: (selector) => {
      if (selector === ".thread-scroll .routine-quiet-line") {
        setTimeout(() => {
          lines = 1;
        }, 10);
        return Array.from({ length: lines });
      }
      return server.querySelectorAll(selector);
    },
  };
  try {
    assert.equal(await enterState("routine-card", "quiet"), true);
    assert.equal(lines, 1);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("scroll-up accepts a round overlay button and rejects a text label", async () => {
  const scrolled = STATES.find((state) => state.id === "chat-scrolled");
  assert.equal(scrolled?.scenario, "long");
  assert.deepEqual(scrolled?.enter, ["scroll-up"]);

  const button = {
    textContent: "",
    inert: true,
    closest: (selector) => (selector === ".scroll-to-bottom-bar" ? {} : null),
  };
  const box = {
    scrollTop: 400,
    scrollHeight: 2400,
    clientHeight: 400,
    dispatchEvent() {},
  };
  const previous = {
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
    WheelEvent: globalThis.WheelEvent,
    Event: globalThis.Event,
  };
  globalThis.WheelEvent = class WheelEvent {};
  globalThis.Event = class Event {};
  globalThis.document = {
    querySelector: (selector) => {
      if (selector === ".thread-scroll") return box;
      if (selector === "button.scroll-to-bottom") return button;
      return null;
    },
  };
  globalThis.getComputedStyle = (el) =>
    el === button
      ? {
          width: "30px",
          height: "30px",
          borderRadius: "999px",
          borderTopLeftRadius: "999px",
        }
      : { position: "absolute", backgroundColor: "rgba(0, 0, 0, 0)" };
  const arm = setTimeout(() => {
    button.inert = false;
  }, 30);
  try {
    assert.equal(await enterState("scroll-up"), true);
    assert.equal(box.scrollTop, 0);

    button.textContent = "2 new messages";
    await assert.rejects(enterState("scroll-up"), /text label/);

    button.textContent = "";
    globalThis.getComputedStyle = (el) =>
      el === button
        ? {
            width: "160px",
            height: "30px",
            borderRadius: "999px",
            borderTopLeftRadius: "999px",
          }
        : { position: "absolute", backgroundColor: "rgba(0, 0, 0, 0)" };
    await assert.rejects(enterState("scroll-up"), /expected a circle/);
  } finally {
    clearTimeout(arm);
    if (previous.document === undefined) delete globalThis.document;
    else globalThis.document = previous.document;
    if (previous.getComputedStyle === undefined)
      delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle = previous.getComputedStyle;
    if (previous.WheelEvent === undefined) delete globalThis.WheelEvent;
    else globalThis.WheelEvent = previous.WheelEvent;
    if (previous.Event === undefined) delete globalThis.Event;
    else globalThis.Event = previous.Event;
  }
});

test("renderMarkdown lists findings by kind and every shot", () => {
  const results = [
    {
      shot: `shots/${shotName("default", "chat", "min", "dark")}`,
      scenario: "default",
      state: "chat",
      size: "min",
      viewport: "640x400",
      theme: "dark",
      change: "changed",
      findings: [
        { kind: "past-window-edge", element: "div.a|b", detail: "too wide" },
      ],
    },
    {
      shot: "shots/x.png",
      scenario: "default",
      state: "palette",
      size: "min",
      viewport: "640x400",
      theme: "dark",
      change: "unchanged",
      findings: [],
    },
  ];
  const markdown = renderMarkdown(results, { baseline: null });
  assert.match(markdown, /2 screenshots, 1 with machine findings/);
  assert.match(markdown, /\| past-window-edge \| 1 \|/);
  assert.match(markdown, /default__chat__min__dark\.png/);
  assert.match(markdown, /div\.a\/b: too wide/);
  assert.match(markdown, /No machine findings\./);
});

test("the sweep runs both languages and names Korean shots apart", () => {
  const all = selectMatrix(parseArgs([]));
  assert.deepEqual(all.langs, ["en", "ko"]);
  const ko = selectMatrix(parseArgs(["--langs", "ko"]));
  assert.deepEqual(ko.langs, ["ko"]);
  assert.throws(
    () => selectMatrix(parseArgs(["--langs", "fr"])),
    /unknown language: fr/,
  );
  assert.equal(
    shotName("default", "chat", "min", "dark"),
    "default__chat__min__dark.png",
  );
  assert.equal(
    shotName("default", "chat", "min", "dark", "ko"),
    "default__chat__min__dark__ko.png",
  );
});

test("untranslatedSummary counts English text left in Korean shots", () => {
  assert.equal(untranslatedSummary([{ state: "chat", untranslated: [] }]), "");
  const summary = untranslatedSummary([
    { state: "chat", untranslated: ["Send"] },
    { state: "palette", untranslated: ["Send", "title=Close"] },
  ]);
  assert.match(summary, /\| Send \| 2 \| chat, palette \|/);
  assert.match(summary, /\| title=Close \| 1 \| palette \|/);
});

test("--readme selects the demo shots at 1440x900 @2x in English", () => {
  const { states, sizes, themes, langs } = selectMatrix(
    parseArgs(["--readme"]),
  );
  assert.deepEqual(
    states.map((state) => state.id).sort(),
    Object.keys(SHOTS).sort(),
  );
  assert.ok(states.every((state) => state.scenario === "demo"));
  assert.deepEqual(sizes, [SHOT_SIZE]);
  assert.equal(SHOT_SIZE.width, 1440);
  assert.equal(SHOT_SIZE.height, 900);
  assert.equal(SHOT_SIZE.scale, 2);
  assert.deepEqual(langs, ["en"]);
  assert.ok(themes.includes("dark"));
});

test("duplex call states open the mode menu or render the duplex bar", () => {
  const byId = new Map(STATES.map((state) => [state.id, state]));
  assert.equal(byId.get("call-mode-menu-available")?.scenario, "call-mode-menu-available");
  assert.deepEqual(byId.get("call-mode-menu-available")?.enter, ["call-mode-menu"]);
  assert.equal(byId.get("call-mode-menu-unavailable")?.scenario, "call-mode-menu-unavailable");
  assert.deepEqual(byId.get("call-mode-menu-unavailable")?.enter, ["call-mode-menu"]);
  for (const id of ["call-preparing", "call-duplex", "call-fallback"]) {
    assert.equal(byId.get(id)?.scenario, id);
    assert.equal(byId.get(id)?.reveal, ".call-card");
  }
  assert.equal(byId.get("call-other-chat")?.scenario, "call-other-chat");
  assert.deepEqual(byId.get("call-other-chat")?.enter, ["call-other-chat"]);
  assert.equal(byId.get("call-other-chat")?.reveal, ".call-card");
  assert.equal(byId.get("call-recap")?.scenario, "call-recap");
  assert.equal(byId.get("call-recap")?.reveal, ".voice-recap");
  assert.equal(byId.get("call-transcript")?.scenario, "call-recap");
  assert.deepEqual(byId.get("call-transcript")?.enter, ["click", ".voice-recap-transcript"]);
  assert.equal(byId.get("call-transcript")?.reveal, ".voice-transcript");
  assert.equal(byId.get("call-team-listening")?.scenario, "call-team-listening");
  assert.deepEqual(byId.get("call-team-listening")?.enter, ["call-team"]);
  assert.equal(byId.get("call-team-listening")?.reveal, ".call-card");
  assert.equal(byId.get("call-team-recap")?.scenario, "call-team-recap");
  assert.deepEqual(byId.get("call-team-recap")?.enter, ["call-team", "recap"]);
  assert.equal(byId.get("call-team-recap")?.reveal, ".voice-recap");
  assert.deepEqual(SCENARIOS["call-team-listening"]?.query, {
    fakeTeam: "1",
    fakeCall: "team-listening",
  });
  assert.deepEqual(SCENARIOS["call-team-recap"]?.query, {
    fakeTeam: "1",
    fakeCall: "team-recap",
  });
});
