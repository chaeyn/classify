import type { DeviceParams, DevicePart, DeviceRequestName, DeviceResult } from "../device-requests.js";

type DeviceRequestSamples = {
  readonly [N in DeviceRequestName]: {
    readonly params: readonly DeviceParams<N>[];
    readonly part: readonly DevicePart<N>[];
    readonly result: readonly DeviceResult<N>[];
  };
};

export const DEVICE_REQUEST_SAMPLES: DeviceRequestSamples = {
  "device.ping": {
    params: [{}, { count: 2 }],
    part: [{ index: 0 }],
    result: [{ device: "dev-1", time: "2026-01-02T03:04:05.000Z" }],
  },
  "device.update": {
    params: [{ version: "0.2.5" }, { version: "0.2.5-beta.1" }],
    part: [{}],
    result: [{ from: "0.2.3-beta.2", to: "0.2.5-beta.1" }],
  },
  "import.files": {
    params: [
      { source: "codex", from: "/work/test-box/.codex" },
      { source: "claude-code" },
    ],
    part: [{ data: "aGVsbG8K" }],
    result: [
      { files: 2, bytes: 128 },
      { files: 0, bytes: 0 },
    ],
  },
  "worker.start": {
    params: [
      { worker: "wrk-1", engine: "claude-code", folder: "/work/test-box", prompt: "say hello", env: { CLASSIFY_TEST: "1" } },
      { worker: "wrk-2", engine: "codex", folder: "~", prompt: "say hello", env: {} },
    ],
    part: [{}],
    result: [
      { tmux: "maru-runs:20260102-0304-say-hello", problem: null },
      { tmux: null, problem: "Claude Code is not installed on test-box." },
    ],
  },
  "worker.resume": {
    params: [
      {
        worker: "wrk-1",
        previous: "maru-w-wrk-1:20260102-0304-say-hello",
        engine: "claude-code",
        folder: "/work/test-box",
        prompt: "say hello",
        env: { CLASSIFY_TEST: "1" },
      },
      {
        worker: "wrk-2",
        previous: "maru-runs:20260102-0304-say-hello",
        engine: "codex",
        folder: "~",
        prompt: "say hello",
        env: {},
      },
    ],
    part: [{}],
    result: [
      { tmux: "maru-w-wrk-1:20260102-0305-continue", problem: null },
      { tmux: null, problem: "Codex is not installed on test-box." },
    ],
  },
  "worker.steer": {
    params: [{ tmux: "maru-runs:20260102-0304-say-hello", text: "keep going" }],
    part: [{}],
    result: [{}],
  },
  "worker.stop": {
    params: [{ tmux: "maru-runs:20260102-0304-say-hello" }],
    part: [{}],
    result: [{}],
  },
  "worker.acp.start": {
    params: [
      { worker: "wrk-1", engine: "grok", folder: "/work/test-box", prompt: "say hello", mode: "guarded", env: { CLASSIFY_TEST: "1" } },
      { worker: "wrk-2", engine: "cursor", folder: "/work/test-box", prompt: "say hello", mode: "read-only", env: {}, authMethod: "cursor_login" },
    ],
    part: [{}],
    result: [
      { session: "acp-01234567-89ab-4cde-8fab-0123456789ab", problem: null },
      { session: null, problem: "Grok Build is not installed on this device." },
    ],
  },
  "worker.acp.steer": {
    params: [{ session: "acp-01234567-89ab-4cde-8fab-0123456789ab", text: "keep going" }],
    part: [{}],
    result: [{}],
  },
  "worker.acp.stop": {
    params: [{ session: "acp-01234567-89ab-4cde-8fab-0123456789ab" }],
    part: [{}],
    result: [{}],
  },
  "worker.events": {
    params: [{ after: null, limit: 50 }, { after: 7, limit: 500 }],
    part: [{}],
    result: [
      {
        events: [
          {
            id: 1,
            worker: "wrk-1",
            tmux: "maru-runs:20260102-0304-say-hello",
            time: "2026-01-02T03:04:05.000Z",
            run: "running",
            turnEnded: false,
          },
          {
            id: 2,
            worker: "wrk-1",
            tmux: "maru-runs:20260102-0304-say-hello",
            time: "2026-01-02T03:05:05.000Z",
            run: "succeeded",
            turnEnded: false,
          },
        ],
      },
      { events: [] },
      {
        events: [
          {
            id: 3,
            worker: "wrk-1",
            tmux: "acp-01234567-89ab-4cde-8fab-0123456789ab",
            time: "2026-01-02T03:06:05.000Z",
            run: "running",
            turnEnded: true,
            rows: [
              { type: "insert", index: 0, row: { kind: "user", text: "say hello" } },
              { type: "insert", index: 1, row: { kind: "assistant", text: "working" } },
              {
                type: "update",
                index: 2,
                row: {
                  kind: "step",
                  callId: "call-1",
                  tool: "Read",
                  summary: "note.txt",
                  status: "done",
                  arguments: '{"file_path":"note.txt"}',
                  result: "note.txt",
                  purpose: "Read the note",
                  stepKind: "read",
                },
              },
            ],
            progress: null,
          },
        ],
      },
      {
        events: [],
        deltas: [{ worker: "wrk-1", tmux: "acp-01234567-89ab-4cde-8fab-0123456789ab", text: "working" }],
      },
      {
        events: [
          {
            id: 4,
            worker: "wrk-1",
            tmux: "maru-w-wrk-1:20260102-0304-evaluate",
            time: "2026-01-02T03:07:05.000Z",
            run: "running",
            turnEnded: false,
            progress: "# Evaluation\n`[██████░░░░] 47%` step 470/1000, loss 0.41",
          },
        ],
      },
    ],
  },
  "worker.events.ack": {
    params: [{ through: 2 }, { through: 0 }],
    part: [{}],
    result: [{}],
  },
  "terminal.new": {
    params: [
      { folder: "~/work", command: ["gh", "auth", "login"] },
      { folder: "~", command: ["echo", "ok"] },
    ],
    part: [{}],
    result: [{}],
  },
  "terminal.attach": {
    params: [
      { terminal: "term-1", tmux: "maru-runs:20260102-0304-say-hello", mode: "control", cols: 120, rows: 40 },
      { terminal: "term-2", tmux: "maru-runs:20260102-0304-say-hello", mode: "watch", cols: 80, rows: 24 },
    ],
    part: [{ data: "aGVsbG8K" }, { data: "" }],
    result: [{ exitCode: 0 }, { exitCode: null }],
  },
  "terminal.write": {
    params: [{ terminal: "term-1", data: "bHMgLWxhCg==" }],
    part: [{}],
    result: [{}],
  },
  "primary.moved": {
    params: [
      { name: "test-box", address: "wss://classify.example.com" },
      { name: "test-box", address: null },
    ],
    part: [{}],
    result: [{}],
  },
  "terminal.resize": {
    params: [{ terminal: "term-1", cols: 120, rows: 40 }],
    part: [{}],
    result: [{}],
  },
  "device.secret": {
    params: [{ path: "~/.config/test-tool/key", value: "sk-test-1234" }],
    part: [{}],
    result: [{}],
  },
  "device.exec": {
    params: [
      { exec: "exec-1", command: ["echo", "ok"], cwd: null, timeoutMs: 60_000, interactive: false },
      {
        exec: "exec-2",
        command: ["gh", "secret", "set", "TEST_KEY"],
        cwd: "/work/test-box",
        timeoutMs: 600_000,
        interactive: false,
        stdinFrom: "base64 -i ~/test.p12",
      },
    ],
    part: [{ tmux: "maru-exec:@3" }],
    result: [{ exitCode: 0, stdout: "ok\n", stderr: "" }],
  },
  "device.find": {
    params: [{ glob: "~/Downloads/AuthKey_*.p8" }, { glob: "**/*.p12", limit: 10 }],
    part: [{}],
    result: [{ paths: ["/work/test-box/AuthKey_TEST.p8"], truncated: false }],
  },
  "device.read": {
    params: [{ path: "~/.config/test/config.toml" }, { path: "/work/test-box/notes.txt", maxBytes: 1024 }],
    part: [{}],
    result: [{ text: "name = \"test\"\n", bytes: 14, truncated: false }],
  },
  "device.pull": {
    params: [{ path: "~/out/report.pdf", offset: 0 }],
    part: [{}],
    result: [{ data: "aGVsbG8K", size: 6 }, { data: "", size: 0 }],
  },
  "device.push": {
    params: [
      { transfer: "push-1", path: "~/in/report.pdf", offset: 0, data: "aGVsbG8K", end: "more" },
      { transfer: "push-1", path: "~/in/report.pdf", offset: 6, data: "", end: "last" },
    ],
    part: [{}],
    result: [{ bytes: 6 }],
  },
  "memory.aside.status": {
    params: [{}],
    part: [{}],
    result: [{ installed: true, version: "261218" }, { installed: false }],
  },
  "memory.source.probe": {
    params: [{}],
    part: [{}],
    result: [
      {
        kinds: [
          { kind: "aside", available: true, version: "261218", reason: null },
          { kind: "obsidian", available: false, version: null, reason: "not_installed" },
          { kind: "folder", available: true, version: null, reason: null },
          { kind: "file", available: true, version: null, reason: null },
        ],
      },
    ],
  },
  "memory.source.scan": {
    params: [
      {
        sourceId: "src_0123456789abcdef",
        root: "/work/test-box/Aside",
        include: ["USER.md", "MEMORY.md", "user/", "work/", "entities/", "playbooks/", "reference/", "concepts/"],
        exclude: [],
        known: [
          {
            path: "user/notes.md",
            sha256: "a".repeat(64),
            size: 256,
            mtime: "2026-01-02T03:04:05.000Z",
          },
        ],
      },
      {
        sourceId: "src_0123456789abcdef",
        root: "~/Aside",
        include: ["USER.md"],
        exclude: ["drafts/"],
        known: [],
      },
    ],
    part: [{}],
    result: [
      {
        files: [
          {
            path: "user/notes.md",
            sha256: "a".repeat(64),
            size: 256,
            mtime: "2026-01-02T03:04:05.000Z",
          },
        ],
        removed: [],
        skipped: { hidden: 0, episodic: 0, symlink: 0, oversize: 0, limit: 0, secret: 0 },
        truncated: false,
      },
      {
        files: [],
        removed: ["user/old.md"],
        skipped: { hidden: 1, episodic: 1, symlink: 0, oversize: 1, limit: 0, secret: 1 },
        truncated: true,
      },
    ],
  },
  "memory.source.read": {
    params: [
      { sourceId: "src_0123456789abcdef", root: "/work/test-box/Aside", path: "user/notes.md", offset: 0 },
      { sourceId: "src_0123456789abcdef", root: "~/Aside", path: "MEMORY.md", offset: 262144 },
    ],
    part: [{}],
    result: [
      { data: "aGVsbG8K", size: 6, nextOffset: 6 },
      { data: "", size: 262144, nextOffset: 262144 },
    ],
  },
  "memory.export.put": {
    params: [
      {
        targetId: "ext_0123456789abcdef",
        root: "/work/test-box/Aside/Export",
        path: "global/default.md",
        offset: 0,
        data: "aGVsbG8K",
        end: "more",
      },
      {
        targetId: "ext_0123456789abcdef",
        root: "~/Aside/Export",
        path: "global/default.md",
        offset: 6,
        data: "",
        end: "last",
      },
      {
        targetId: "ext_0123456789abcdef",
        root: "~/Aside/Export",
        path: "global/default.md",
        offset: 0,
        data: "",
        end: "abort",
      },
    ],
    part: [{}],
    result: [{ bytes: 6 }, { bytes: 6 }, { bytes: 0 }],
  },
  "memory.export.finish": {
    params: [
      {
        targetId: "ext_0123456789abcdef",
        root: "~/Aside/Export",
        exportedAt: "2026-01-02T03:04:05.000Z",
        recordCount: 2,
        manifestHash: "a".repeat(64),
        files: [{ path: "global/default.md", sha256: "b".repeat(64), size: 128 }],
      },
    ],
    part: [{}],
    result: [
      { written: 1, unchanged: 0, removed: 0 },
      { written: 0, unchanged: 1, removed: 2 },
    ],
  },
  "desktop.call": {
    params: [{ bot: "bot-1", name: "snapshot" }, { bot: "bot-1", name: "task", arguments: { task: "open the settings page" } }],
    part: [{ data: "aGVsbG8K" }],
    result: [
      { ok: true, text: "e1", image: false },
      { ok: true, text: "screenshot scale 2", image: true },
    ],
  },
  "desktop.stop": {
    params: [{ bot: "bot-1", remove: false }],
    part: [{}],
    result: [{}],
  },
  "usage.read": {
    params: [{ agent: "claude" }],
    part: [{}],
    result: [
      { plan: "Max", limits: [{ name: "All models", usedPercent: 46, resetsAt: "2026-03-10T23:00:00.000Z", window: 300 }], unknown: null },
      { plan: null, limits: [], unknown: "Not signed in" },
    ],
  },
  "icloud.access": {
    params: [{ prompt: false }, { prompt: true }],
    part: [{}, { waiting: "calendar" }, { waiting: "mail" }],
    result: [{ calendar: "granted", reminders: "granted", contacts: "denied", mail: "unknown" }],
  },
  "icloud.call": {
    params: [{ tool: "icloud_calendar_list_calendars" }, { tool: "icloud_contacts_search", arguments: { query: "Test Person" } }],
    part: [{}],
    result: [{ ok: true, text: "{\"calendars\":[]}" }, { ok: false, text: "Contacts is not allowed for Classify on this Mac." }],
  },
  "iphone.access": {
    params: [{}],
    part: [{ waiting: "pairing" }],
    result: [
      { ready: false, connection: null, checks: [{ check: "pairing", status: "fail", required: true, action: "Tap Trust on the iPhone." }] },
      { ready: true, connection: "wifi", checks: [{ check: "wifi", status: "ok", required: false, action: null }] },
    ],
  },
  "computer.status": {
    params: [{}],
    part: [{}],
    result: [
      { installed: true, version: "0.62.1", pinned: true, accessibility: "granted", screenRecording: "granted", idleSeconds: 12 },
      { installed: false, version: null, pinned: false, accessibility: "unknown", screenRecording: "unknown", idleSeconds: null },
    ],
  },
  "computer.grant": {
    params: [{}],
    part: [{}],
    result: [{ ok: true, text: "permissions guide started" }],
  },
  "computer.call": {
    params: [{ tool: "mac_list_apps" }, { tool: "mac_click", arguments: { pid: 42, window_id: 7, element_token: "s000000a1:3" } }],
    part: [{ data: "iVBORw0KGgo=" }],
    result: [{ ok: true, text: "{\"apps\":[]}", image: null }, { ok: true, text: "captured", image: "image/png" }],
  },
  "iphone.call": {
    params: [{ tool: "iphone_read" }, { tool: "iphone_tap", arguments: { target: "Settings" } }],
    part: [{ data: "iVBORw0KGgo=" }],
    result: [{ ok: true, text: "{\"ok\":true}", image: null }, { ok: true, text: "{\"ok\":true}", image: "image/png" }],
  },
};
