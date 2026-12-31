#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  chmodSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, launch } from "./bench-desktop.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const classifyBin = path.join(root, "apps", "server", "dist", "cli", "bin.js");
const rendererIndex = path.join(
  root,
  "apps",
  "desktop",
  "out",
  "renderer",
  "index.html",
);

const REPLY = "Hello from the model the test runs.";
const GREETING = "Hi, I am your new assistant. What do you need?";
const GREETING_PROMPT = "The user just created you and has not written yet.";
const SUGGESTED = "Write a file called today.md that lists what I should do today.";
const ARTIFACT_PAGE = [
  "<!doctype html>",
  "<title>loading</title>",
  "<h1>Budget</h1>",
  "<button id=\"pick\" type=\"button\">Option B</button>",
  "<script>",
  "fetch('https://example.com/').then(() => 'open', () => 'blocked')",
  "  .then((network) => { document.title = 'artifact ' + (1 + 1) + ' ' + network })",
  "document.getElementById('pick').addEventListener('click', () => {",
  "  const send = window.classify && window.classify.sendPrompt",
  "  if (typeof send !== 'function') { document.body.dataset.handed = 'missing'; return }",
  "  send('Option B').then(",
  "    () => { document.body.dataset.handed = 'yes' },",
  "    () => { document.body.dataset.handed = 'no' },",
  "  )",
  "})",
  "</script>",
].join("\n");

const FOLDER_INDEX = [
  "<!doctype html>",
  "<title>loading</title>",
  '<script src="app.js"></script>',
  "<script>",
  "fetch('data.json').then(function (response) { return response.json() }).then(function (data) {",
  "  return fetch('nope.txt').then(function (missing) { return missing.status }).catch(function () { return 0 }).then(function (status) {",
  "    document.title = 'folder ' + data.n + ' ' + window.board + ' ' + status",
  "  })",
  "})",
  "</script>",
].join("\n");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = { shots: null, keep: false };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--keep") options.keep = true;
    else if (arg === "--shots") {
      const dir = argv[++at];
      if (!dir) throw new Error("--shots needs a folder");
      options.shots = path.resolve(dir);
    } else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

function sse(frames) {
  return frames
    .map(
      ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
    )
    .join("");
}

function replyFrames(text) {
  return [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_e2e_0001",
          type: "message",
          role: "assistant",
          model: "test-model",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 24, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 9 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
}

function toolFrames(name, input) {
  return [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_e2e_tool",
          type: "message",
          role: "assistant",
          model: "test-model",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 24, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_e2e_0001", name, input: {} },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
      },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 9 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
}

function chatFrames(reply) {
  const chunk = (delta, finish) => [
    "message",
    {
      id: "chatcmpl_e2e_0001",
      object: "chat.completion.chunk",
      model: "test-model",
      choices: [{ index: 0, delta, finish_reason: finish }],
    },
  ];
  if (reply.tool) {
    return [
      chunk(
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_e2e_0001",
              type: "function",
              function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.input) },
            },
          ],
        },
        null,
      ),
      chunk({}, "tool_calls"),
    ];
  }
  return [chunk({ role: "assistant", content: reply.text }, null), chunk({}, "stop")];
}

function chatSse(reply) {
  return `${chatFrames(reply)
    .map(([, data]) => `data: ${JSON.stringify(data)}\n\n`)
    .join("")}data: [DONE]\n\n`;
}

function messagesSse(reply) {
  return sse(reply.tool ? toolFrames(reply.tool.name, reply.tool.input) : replyFrames(reply.text));
}

function isTitleRequest(body) {
  const request = JSON.parse(body);
  const format = request.output_config?.format ?? request.response_format?.json_schema;
  const schema = format?.schema ?? format;
  return "title" in (schema?.properties ?? {});
}

export async function startModel() {
  const requests = [];
  const queued = [];
  const server = createHttpServer((req, res) => {
    const url = req.url ?? "";
    if (req.method === "GET" && url.startsWith("/v1/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ id: "test-model", display_name: "Test model" }],
          has_more: false,
        }),
      );
      return;
    }
    const wire = url.startsWith("/v1/chat/completions")
      ? chatSse
      : url.startsWith("/v1/messages")
        ? messagesSse
        : null;
    if (req.method === "POST" && wire) {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        if (isTitleRequest(body)) {
          res.end(wire({ text: JSON.stringify({ title: "Test chat" }) }));
          return;
        }
        requests.push(body);
        res.end(wire(queued.shift() ?? { text: REPLY }));
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        error: { type: "not_found_error", message: "no such route" },
      }),
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${String(port)}/v1`,
    requests,
    useTool: (name, input) => queued.push({ tool: { name, input } }),
    say: (text) => queued.push({ text }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function serverEnv(world) {
  return {
    PATH: `${world.bin}:${process.env.PATH ?? ""}`,
    HOME: world.serverHome,
    MARU_HOME: world.dataDir,
    CREDENTIALS_DIRECTORY: world.credentials,
    // Its own tmux socket: the default one is the person's, and this server's
    // tmux calls (and its cleanup) must never reach it.
    TMUX_TMPDIR: world.tmux,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: "en_US.UTF-8",
  };
}

function classify(world, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [classifyBin, ...args], {
      env: serverEnv(world),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else
        reject(
          new Error(
            `classify ${args.join(" ")} exited ${String(code)}: ${`${stderr}${stdout}`.trim()}`,
          ),
        );
    });
    child.stdin.end(input ?? "");
  });
}

async function startDaemon(world) {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [classifyBin, "serve", "--port", String(port)],
    {
      env: serverEnv(world),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += String(chunk)));
  child.stderr.on("data", (chunk) => (output += String(chunk)));
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`classify serve exited:\n${output}`);
    if (output.includes('"event":"listening"')) {
      return {
        url: `ws://127.0.0.1:${String(port)}`,
        close: async () => {
          if (child.exitCode !== null) return;
          child.kill("SIGTERM");
          await Promise.race([
            new Promise((resolve) => child.once("exit", resolve)),
            sleep(5000).then(() => child.kill("SIGKILL")),
          ]);
        },
      };
    }
    await sleep(50);
  }
  child.kill("SIGKILL");
  throw new Error(`classify serve did not start listening:\n${output}`);
}

function steps() {
  return [...document.querySelectorAll(".get-started-step")].map((step) => ({
    state: step.dataset.state,
    text: step.textContent,
    buttons: [...step.querySelectorAll("button")].map((button) =>
      button.textContent.trim(),
    ),
  }));
}

function clickButton(label) {
  const button = [...document.querySelectorAll("button")].find(
    (element) =>
      element.textContent.trim() === label ||
      element.getAttribute("aria-label") === label,
  );
  if (!button || button.disabled) return false;
  button.click();
  return true;
}

function clickSelector(selector) {
  const element = document.querySelector(selector);
  if (!element) return false;
  element.click();
  return true;
}

function placeCards() {
  return [...document.querySelectorAll(".place-card")].map(
    (card) => card.dataset.choice,
  );
}

function placeStages() {
  const rows = [...document.querySelectorAll(".place-stage")];
  return {
    states: rows.map((row) => row.dataset.state),
    lines: rows.map(
      (row) => row.querySelector(".place-stage-line")?.textContent ?? "",
    ),
    failed:
      document.querySelector(".place-stage-line[role='alert']")?.textContent ??
      null,
    result:
      document.querySelector(".place-dialog [role='status']")?.textContent ??
      null,
  };
}

function installedServer(world, daemon) {
  const dataHome = path.join(world.appHome, ".local", "share");
  const serverDir = path.join(dataHome, "maru-server");
  mkdirSync(path.join(serverDir, "bin"), { recursive: true });
  mkdirSync(path.join(serverDir, "app"), { recursive: true });
  writeFileSync(path.join(serverDir, "version"), "e2e\n");
  const env = Object.entries(serverEnv(world))
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    .join(" ");
  const classifyCommand = path.join(serverDir, "bin", "maru");
  writeFileSync(
    classifyCommand,
    `#!/bin/sh\nexec env -i ${env} ${JSON.stringify(process.execPath)} ${JSON.stringify(classifyBin)} "$@"\n`,
  );
  chmodSync(classifyCommand, 0o755);
  mkdirSync(path.join(world.appHome, ".maru"), { recursive: true });
  writeFileSync(
    path.join(world.appHome, ".maru", "config.json"),
    `${JSON.stringify({ port: Number(new URL(daemon.url).port) })}\n`,
  );
  return dataHome;
}

function typeInto(label, value) {
  const field = document.querySelector(`[aria-label="${label}"]`);
  if (!field) return false;
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

async function sendChat(cdp, text) {
  const typed = await cdp.evaluate((value) => {
    const field = document.querySelector(".composer-input");
    if (!(field instanceof HTMLTextAreaElement)) return false;
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    ).set.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, text);
  if (!typed) throw new Error("composer is missing");
  await until(
    "Send is ready",
    () =>
      cdp.evaluate(() => {
        const button = document.querySelector("button.send-button[type='submit']");
        return button !== null && !button.disabled;
      }),
    Boolean,
  );
  await cdp.evaluate(clickButton, "Send");
}

function typeIntoPlaceholder(fields) {
  const inputs = fields.map(([placeholder]) =>
    document.querySelector(`.models-key-form input[placeholder="${placeholder}"]`),
  );
  if (inputs.some((input) => input === null)) return false;
  fields.forEach(([, value], at) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
      inputs[at],
      value,
    );
    inputs[at].dispatchEvent(new Event("input", { bubbles: true }));
  });
  return true;
}

function pageText() {
  return document.body.innerText;
}

function composerState() {
  const field = document.querySelector(".composer-input");
  const users = [...document.querySelectorAll('[data-role="user"]')].map(
    (node) => node.textContent ?? "",
  );
  return {
    draft: field instanceof HTMLTextAreaElement ? field.value : "",
    focused: document.activeElement === field,
    userOptionB: users.filter((text) => text.includes("Option B")).length,
  };
}

async function artifactGuest(targetsUrl) {
  const list = await fetch(targetsUrl).then((response) => response.json());
  const target = list.find(
    (entry) =>
      typeof entry.url === "string" && entry.url.startsWith("maru-artifact:"),
  );
  if (!target?.webSocketDebuggerUrl) return null;
  return connect(target.webSocketDebuggerUrl);
}

async function clickGuest(guestCdp, selector) {
  const box = await guestCdp.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, selector);
  if (!box) throw new Error(`no ${selector} in the artifact page`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await guestCdp.send("Input.dispatchMouseEvent", {
      type,
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  }
}

function dialogOpen() {
  return document.querySelector('[role="dialog"]') !== null;
}

function nameNewBot(value) {
  const field = document.querySelector(".new-bot-dialog input.new-bot-name");
  if (!field) return null;
  const before = field.value;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
    field,
    value,
  );
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return before;
}

async function until(what, read, test, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (test(last)) return last;
    await sleep(100);
  }
  throw new Error(`${what}: timed out; last: ${JSON.stringify(last)}`);
}

async function press(cdp, key, code, keyCode) {
  for (const type of ["keyDown", "keyUp"]) {
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key,
      code,
      windowsVirtualKeyCode: keyCode,
    });
  }
}

const states = (list) => list.map((step) => step.state);

function check(log, label, ok, detail = "") {
  log.push({ label, ok });
  const mark = ok ? "ok  " : "FAIL";
  console.log(`${mark} ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) throw new Error(`failed: ${label}${detail ? `: ${detail}` : ""}`);
}

async function shot(cdp, options, name) {
  if (!options.shots) return;
  mkdirSync(options.shots, { recursive: true });
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(
    path.join(options.shots, `${name}.png`),
    Buffer.from(data, "base64"),
  );
}

async function firstRun(world, options, log, model, daemon) {
  process.env.XDG_DATA_HOME = installedServer(world, daemon);
  const app = await launch({ fake: false, home: world.appHome });
  const { cdp } = app;
  try {
    const first = await until(
      "Get started appears",
      () => cdp.evaluate(steps),
      (list) => list.length === 5,
    );
    check(
      log,
      "a new install opens on the server step after the language row",
      states(first).join() === "done,current,waiting,waiting,waiting",
      states(first).join(),
    );
    check(
      log,
      "the first row is Language",
      (first[0]?.text ?? "").includes("Language"),
      first[0]?.text ?? "",
    );
    check(
      log,
      "the server step offers three places",
      (await cdp.evaluate(placeCards)).join() === "local,ssh,address",
      (await cdp.evaluate(placeCards)).join(),
    );
    await shot(cdp, options, "1-server-step");

    await cdp.evaluate(clickSelector, ".place-card[data-choice='local']");
    await until(
      "Install and connect is clickable",
      () => cdp.evaluate(clickButton, "Install and connect"),
      Boolean,
    );
    const connected = await until(
      "This computer connects",
      () => cdp.evaluate(placeStages),
      (rows) => rows.result !== null || rows.failed !== null,
      60_000,
    );
    check(
      log,
      "This computer runs every stage",
      connected.failed === null &&
        connected.states.join() === "done,done,done,done",
      JSON.stringify(connected),
    );
    check(
      log,
      "an installed server is not installed again",
      connected.lines.some((line) => line.startsWith("Classify Server is already installed")),
      connected.lines.join(" | "),
    );
    const stored = JSON.parse(
      readFileSync(path.join(world.appHome, "user-data", "maru-server.json"), "utf8"),
    );
    check(
      log,
      "the paired-server file holds the local address",
      stored.version === 3 &&
        stored.server?.reaches?.[0]?.url === daemon.url,
      JSON.stringify(stored.server?.reaches),
    );
    await shot(cdp, options, "2-paired");
    await cdp.evaluate(clickButton, "Done");
    await until(
      "the dialog closes",
      () => cdp.evaluate(dialogOpen),
      (open) => !open,
    );

    const paired = await until(
      "the server step ticks off",
      () => cdp.evaluate(steps),
      (list) => list[1]?.state === "done",
    );
    check(
      log,
      "pairing moves Get started to the account step",
      states(paired).join() === "done,done,current,waiting,waiting",
      states(paired).join(),
    );
    await shot(cdp, options, "3-account-step");

    await cdp.evaluate(clickButton, "Connect an account");
    await until(
      "the provider list opens inside the account step",
      () => cdp.evaluate(() => document.querySelector(".get-started-connect .models-connect") !== null),
      Boolean,
    );
    check(
      log,
      "the account step opens Connect in place, without Settings",
      (await cdp.evaluate(() => document.querySelector(".modal") === null)),
    );
    await until(
      "the custom provider form opens",
      () => cdp.evaluate(clickButton, "Add custom provider"),
      Boolean,
    );
    await shot(cdp, options, "3b-connect-provider");
    await until(
      "the custom provider form is filled",
      () =>
        cdp.evaluate(typeIntoPlaceholder, [
          ["My provider", "Test model"],
          ["https://api.example.com/v1", model.baseUrl],
          ["Paste your API key", "sk-test-0000000000000000"],
        ]),
      Boolean,
    );
    await cdp.evaluate(clickSelector, ".models-key-form button[type=submit]");
    const withAccount = await until(
      "the account step ticks off after the key is tested in place",
      () => cdp.evaluate(steps),
      (list) => list[2]?.state === "done",
    );
    check(
      log,
      "an account added in the step ticks the account step",
      states(withAccount).join() === "done,done,done,current,waiting",
      states(withAccount).join(),
    );
    await shot(cdp, options, "4-bot-step");

    await cdp.evaluate(clickButton, "Create your first bot");
    const before = await until(
      "New bot opens",
      () => cdp.evaluate(nameNewBot, "Assistant"),
      (name) => name !== null,
    );
    check(log, "New bot opens with an empty name", before === "", before);
    await shot(cdp, options, "5-new-bot");
    const beforeCreate = model.requests.length;
    model.say(GREETING);
    await cdp.evaluate(clickButton, "Create");
    await until(
      "the bot's chat opens with the suggested first message",
      () =>
        cdp.evaluate(
          () => document.querySelector(".starter-task[data-suggested='true']") !== null,
        ),
      Boolean,
    );
    check(log, "Create opens the new bot's chat", true);

    const greeted = await until(
      "the greeting arrives before anyone writes",
      () =>
        cdp.evaluate(
          () => [...document.querySelectorAll('.thread[role="log"] .message[data-role]')]
            .map((row) => row.innerText).join("\n"),
        ),
      (text) => text.includes(GREETING),
      30_000,
    );
    check(
      log,
      "the new bot says hello first, before the suggested message is sent",
      !greeted.includes(SUGGESTED),
    );
    const greetingRequest = model.requests[beforeCreate] ?? "";
    check(
      log,
      "the first model request is the greeting",
      model.requests.length === beforeCreate + 1 &&
        greetingRequest.includes(GREETING_PROMPT),
      String(model.requests.length - beforeCreate),
    );
    const chips = await cdp.evaluate(() =>
      [...document.querySelectorAll(".starter-task")].map((el) => el.textContent ?? ""),
    );
    check(
      log,
      "the greeted chat offers four starter tasks as chips",
      chips.length === 4,
      chips.join(" | "),
    );
    const suggested = await cdp.evaluate(
      () => document.querySelector(".starter-task[data-suggested='true']")?.textContent ?? "",
    );
    check(
      log,
      "the today.md chip is marked Try this first",
      suggested.includes("Try this first") && suggested.includes("today.md"),
      suggested,
    );
    await shot(cdp, options, "5b-greeting");

    const bots = (await classify(world, ["bot", "ls"])).trim().split("\n");
    check(log, "the server has one bot", bots.length === 1, bots.join(" | "));
    const botId = bots[0].split(/\s+/)[0];
    const instructions = await classify(world, [
      "bot",
      "file",
      "read",
      botId,
      "instructions.md",
    ]);
    check(
      log,
      "a new bot starts blank: its instructions are only its name",
      instructions === "# Assistant\n",
      JSON.stringify(instructions),
    );

    await cdp.evaluate(clickSelector, ".starter-task[data-suggested='true']");
    await until(
      "the reply arrives in the chat",
      () => cdp.evaluate(pageText),
      (text) => text.includes(REPLY),
      30_000,
    );
    check(log, "the suggested message gets the model's reply in the app", true);
    check(
      log,
      "the starter chips are gone once the person has written",
      (await cdp.evaluate(() => document.querySelectorAll(".starter-task").length)) === 0,
    );
    const chat = await cdp.evaluate(
      () => document.querySelector('.thread[role="log"]')?.innerText ?? "",
    );
    check(
      log,
      "the greeting stays the bot's first message, above the suggested message",
      chat.indexOf(GREETING) !== -1 && chat.indexOf(GREETING) < chat.indexOf(SUGGESTED),
    );
    const sent = model.requests.at(-1) ?? "";
    check(
      log,
      "the model request carries the greeting and the suggested message",
      sent.includes(SUGGESTED) && sent.includes(GREETING),
    );
    const extras = await until(
      "the apps and keys block shows under the first reply",
      () =>
        cdp.evaluate(
          () => document.querySelector(".first-run-extras")?.textContent ?? "",
        ),
      (text) => text.includes("Optional: apps and keys"),
      30_000,
    );
    check(
      log,
      "the first reply offers apps and keys",
      extras.includes("Connect apps") &&
        extras.includes("Web search key") &&
        extras.includes("TypeSafe key"),
      extras,
    );
    const openRecord = JSON.parse(
      readFileSync(path.join(app.userData, "setup-check.json"), "utf8"),
    ).getStarted;
    check(
      log,
      "the flow stays open while the apps and keys block is open",
      openRecord?.closedAt === null,
      JSON.stringify(openRecord),
    );
    await shot(cdp, options, "6-first-reply");

    await cdp.evaluate(
      clickSelector,
      '.first-run-extras [data-row="apps"] button',
    );
    const connectApps = await until(
      "Connect apps opens from the apps row",
      () =>
        cdp.evaluate(
          () => document.querySelector(".connect-apps")?.textContent ?? "",
        ),
      (text) => text.includes("Recommended for you"),
      30_000,
    );
    check(
      log,
      "the apps row opens Connect apps on Recommended for you",
      connectApps.includes("Recommended for you"),
    );
    await cdp.evaluate(
      clickSelector,
      '.connect-apps button[aria-label="Close"]',
    );
    await until(
      "Connect apps closes",
      () => cdp.evaluate(() => document.querySelector(".connect-apps") === null),
      Boolean,
    );

    await cdp.evaluate(
      clickSelector,
      '.first-run-extras [data-row="typesafe"] button',
    );
    await until(
      "the TypeSafe key form opens in the row",
      () =>
        cdp.evaluate(
          () =>
            document.querySelector(
              '.first-run-extras [data-row="typesafe"] form',
            ) !== null,
        ),
      Boolean,
    );
    await cdp.evaluate(clickButton, "Cancel");
    await until(
      "Cancel closes the TypeSafe form",
      () =>
        cdp.evaluate(
          () =>
            document.querySelector(
              '.first-run-extras [data-row="typesafe"] form',
            ) === null,
        ),
      Boolean,
    );
    check(log, "Cancel closes the TypeSafe form", true);

    await cdp.evaluate(clickButton, "Not now");
    await until(
      "the apps and keys block closes",
      () =>
        cdp.evaluate(() => document.querySelector(".first-run-extras") === null),
      Boolean,
    );
    const firstReplyRecord = await until(
      "the flow is stored as completed after the block closes",
      () =>
        JSON.parse(
          readFileSync(path.join(app.userData, "setup-check.json"), "utf8"),
        ).getStarted,
      (stored) => stored?.outcome === "completed",
    );
    check(
      log,
      "Not now closes the flow as completed",
      typeof firstReplyRecord.closedAt === "number",
    );
    check(
      log,
      "the person stays in the chat after the block closes",
      (await cdp.evaluate(
        () => document.querySelector(".thread")?.textContent ?? "",
      )).includes(REPLY),
    );
    await shot(cdp, options, "6-first-reply-done");

    await classify(world, ["bot", "file", "write", botId, "page.html", "--text", ARTIFACT_PAGE]);
    model.useTool("shell", { command: "maru send --file page.html 'Here is the page.'" });
    await cdp.evaluate(typeInto, "Message Assistant", "Make me a page");
    await until("Send is clickable again", () => cdp.evaluate(clickButton, "Send"), Boolean);
    await until(
      "the page arrives as a card",
      () => cdp.evaluate(() => document.querySelector(".artifact-card")?.textContent ?? ""),
      (text) => text.includes("page") && text.includes("Open"),
      30_000,
    );
    check(log, "a file the bot sends arrives as a page card", true);
    await shot(cdp, options, "7-artifact-card");
    await cdp.evaluate(clickButton, "Open page");
    const guest = await until(
      "the page runs in a pane",
      () =>
        cdp.evaluate(() => {
          const view = document.querySelector("webview");
          if (!view) return null;
          let title = "";
          try {
            title = view.getTitle();
          } catch {
            title = "";
          }
          return { src: view.getAttribute("src") ?? view.src, partition: view.getAttribute("partition"), title };
        }),
      (state) => state !== null && state.title.startsWith("artifact "),
      30_000,
    );
    check(
      log,
      "Open runs the page beside the chat in the artifact session",
      guest.partition === "persist:maru-artifacts" && String(guest.src).startsWith("maru-artifact://"),
      JSON.stringify(guest),
    );
    check(
      log,
      "the page's script ran, and its request to another site was refused",
      guest.title === "artifact 2 blocked",
      guest.title,
    );
    let guestCdp = null;
    try {
      guestCdp = await until(
        "the artifact page can be debugged",
        () => artifactGuest(app.targetsUrl),
        (value) => value !== null,
        10_000,
      );
      const bridge = await guestCdp.evaluate(() => ({
        keys: window.classify ? Object.keys(window.classify) : null,
        send: typeof window.classify?.sendPrompt,
        clipboard: typeof window.classify?.clipboard,
      }));
      check(
        log,
        "the artifact page exposes only sendPrompt",
        bridge.send === "function" &&
          Array.isArray(bridge.keys) &&
          bridge.keys.length === 1 &&
          bridge.keys[0] === "sendPrompt" &&
          bridge.clipboard === "undefined",
        JSON.stringify(bridge),
      );
      const early = await guestCdp.evaluate(async () => {
        try {
          await window.classify.sendPrompt("loaded");
          return "accepted";
        } catch (error) {
          return error instanceof Error ? error.message : "refused";
        }
      });
      check(
        log,
        "a call before a click is refused",
        early !== "accepted",
        early,
      );
      const before = await cdp.evaluate(composerState);
      await clickGuest(guestCdp, "#pick");
      const handed = await until(
        "the button hands Option B to the composer",
        async () => ({
          ...(await cdp.evaluate(composerState)),
          handed: await guestCdp.evaluate(
            () => document.body.dataset.handed ?? "",
          ),
        }),
        (state) =>
          state.draft === "Option B" &&
          state.handed === "yes" &&
          state.focused === true,
        10_000,
      );
      check(
        log,
        "the button fills the composer with Option B and sends nothing",
        handed.draft === "Option B" &&
          handed.focused === true &&
          handed.userOptionB === before.userOptionB &&
          handed.userOptionB === 0,
        JSON.stringify(handed),
      );
    } finally {
      guestCdp?.close();
    }
    const header = await until(
      "the pane shows the page's title",
      () =>
        cdp.evaluate(() => {
          const view = document.querySelector('webview[partition="persist:maru-artifacts"]')?.closest(".browser-view");
          const name = view?.querySelector(".browser-view-page-name");
          if (!view || !name) return null;
          name.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          name.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          return {
            name: name.textContent ?? "",
            fields: view.querySelectorAll("input, [role='combobox']").length,
            suggestions: view.querySelectorAll("[role='listbox']").length,
            text: view.querySelector(".browser-view-header")?.textContent ?? "",
          };
        }),
      (state) => state !== null && state.name === "artifact 2 blocked",
      10_000,
    );
    check(
      log,
      "the artifact pane names the page as plain text, with no address to edit",
      header.fields === 0 && header.suggestions === 0 && !header.text.includes("maru-artifact:"),
      JSON.stringify(header),
    );
    await shot(cdp, options, "8-artifact-open");

    await classify(world, ["bot", "file", "write", botId, "board/index.html", "--text", FOLDER_INDEX]);
    await classify(world, ["bot", "file", "write", botId, "board/app.js", "--text", 'window.board = "js"']);
    await classify(world, ["bot", "file", "write", botId, "board/data.json", "--text", '{"n":3}']);
    model.useTool("shell", { command: "maru send --file board 'Here is the folder.'" });
    await cdp.evaluate(typeInto, "Message Assistant", "Make me a folder");
    await until("Send is clickable for the folder", () => cdp.evaluate(clickButton, "Send"), Boolean);
    await until(
      "the folder arrives as one card",
      () =>
        cdp.evaluate(() =>
          [...document.querySelectorAll(".artifact-card")].map((card) => card.textContent ?? ""),
        ),
      (cards) => cards.filter((text) => text.includes("board") && text.includes("Open")).length === 1,
      30_000,
    );
    check(log, "a folder the bot sends arrives as one page card", true);
    await cdp.evaluate(clickButton, "Open board");
    const folderGuest = await until(
      "the folder page runs in a pane",
      () =>
        cdp.evaluate(() =>
          [...document.querySelectorAll("webview")].map((view) => {
            let title = "";
            try {
              title = view.getTitle();
            } catch {
              title = "";
            }
            return {
              src: view.getAttribute("src") ?? view.src,
              partition: view.getAttribute("partition"),
              title,
            };
          }),
        ),
      (views) => views.some((view) => view.title === "folder 3 js 404"),
      30_000,
    );
    const folderPage = folderGuest.find((view) => view.title === "folder 3 js 404");
    check(
      log,
      "Open runs the folder page, its script, and fetch of a listed file; a missing path is 404",
      folderPage?.partition === "persist:maru-artifacts" &&
        String(folderPage.src).startsWith("maru-artifact://"),
      JSON.stringify(folderGuest),
    );

    const record = await until(
      "the flow is stored as completed",
      () =>
        JSON.parse(
          readFileSync(path.join(app.userData, "setup-check.json"), "utf8"),
        ).getStarted,
      (stored) => stored?.outcome === "completed",
    );
    check(
      log,
      "setup-check.json records the flow as completed",
      typeof record.closedAt === "number",
    );
  } finally {
    await app.close();
  }
}

async function designRun(world, options, log, model, daemon) {
  process.env.XDG_DATA_HOME = installedServer(world, daemon);
  const app = await launch({ fake: false, home: world.appHome });
  const { cdp } = app;
  try {
    await until(
      "Get started appears for the Designer run",
      () => cdp.evaluate(steps),
      (list) => list.length === 5,
    );
    await cdp.evaluate(clickSelector, ".place-card[data-choice='local']");
    await until(
      "Install and connect is clickable",
      () => cdp.evaluate(clickButton, "Install and connect"),
      Boolean,
    );
    await until(
      "This computer connects",
      () => cdp.evaluate(placeStages),
      (rows) => rows.result !== null || rows.failed !== null,
      60_000,
    );
    await cdp.evaluate(clickButton, "Done");
    await until(
      "the dialog closes",
      () => cdp.evaluate(dialogOpen),
      (open) => !open,
    );
    await until(
      "the Designer run reaches the account step",
      () => cdp.evaluate(steps),
      (list) => list[1]?.state === "done" && list[2]?.state === "current",
    );
    await cdp.evaluate(clickButton, "Connect an account");
    await until(
      "the provider list opens",
      () =>
        cdp.evaluate(
          () => document.querySelector(".get-started-connect .models-connect") !== null,
        ),
      Boolean,
    );
    await until(
      "the custom provider form opens",
      () => cdp.evaluate(clickButton, "Add custom provider"),
      Boolean,
    );
    await until(
      "the custom provider form is filled",
      () =>
        cdp.evaluate(typeIntoPlaceholder, [
          ["My provider", "Test model"],
          ["https://api.example.com/v1", model.baseUrl],
          ["Paste your API key", "sk-test-0000000000000000"],
        ]),
      Boolean,
    );
    await cdp.evaluate(clickSelector, ".models-key-form button[type=submit]");
    await until(
      "the Designer run reaches the bot step",
      () => cdp.evaluate(steps),
      (list) => list[2]?.state === "done" && list[3]?.state === "current",
    );
    await shot(cdp, options, "design-1-bot-step");

    const questions = [
      "What do you want help with?",
      "Which apps do you use?",
      "How should a bot reach you?",
      "What must a bot never do?",
    ];
    const answers = [
      "Fix bugs and write docs",
      "None",
      "In Classify",
      "Never send mail",
    ];
    model.say(questions[0]);
    await cdp.evaluate(clickButton, "Design my bots");
    await until(
      "Designer asks the first question",
      () => cdp.evaluate(pageText),
      (text) => text.includes(questions[0]),
      30_000,
    );
    for (let index = 1; index < questions.length; index += 1) {
      model.say(questions[index]);
      await sendChat(cdp, answers[index - 1]);
      await until(
        `Designer asks question ${String(index + 1)}`,
        () => cdp.evaluate(pageText),
        (text) => text.includes(questions[index]),
        30_000,
      );
    }
    const recommend = [
      "classify designer recommend --origin onboarding --answers",
      `'{"help":"fix bugs and write docs","apps":[],"reach":"classify","never":"send mail"}'`,
    ].join(" ");
    model.useTool("shell", { command: recommend });
    await sendChat(cdp, answers[3]);
    await until(
      "the Designer card appears",
      () => cdp.evaluate(() => document.querySelector(".design-card") !== null),
      Boolean,
      30_000,
    );
    await shot(cdp, options, "design-2-card");

    const before = (await classify(world, ["bot", "ls"])).trim().split("\n").filter(Boolean);
    check(
      log,
      "the card exists before any bot is created, and Designer is the only bot",
      before.length === 1 && before[0].includes("classify-designer"),
      before.join(" | "),
    );
    const stepBefore = await cdp.evaluate(steps);
    check(
      log,
      "Designer does not tick the Get started bot step",
      stepBefore.length === 0,
      String(stepBefore.length),
    );

    await cdp.evaluate(clickButton, "Create");
    const after = await until(
      "the proposal creates a bot",
      async () => (await classify(world, ["bot", "ls"])).trim().split("\n").filter(Boolean),
      (list) => list.length === 2,
      30_000,
    );
    check(
      log,
      "Create makes the proposed bot beside Designer",
      after.some((line) => line.includes("classify-designer")) &&
        after.some((line) => !line.includes("classify-designer")),
      after.join(" | "),
    );
    await shot(cdp, options, "design-3-created");

    await cdp.evaluate(() => localStorage.removeItem("maru.last-chat"));
    await app.close();
    const reopened = await launch({ fake: false, home: world.appHome });
    try {
      const firstChat = await until(
        "Get started opens step five in the new bot's chat",
        () => reopened.cdp.evaluate(() => ({
          suggested: document.querySelector(".starter-task[data-suggested='true']")?.textContent ?? "",
        })),
        (chat) => chat.suggested.includes("today.md"),
        30_000,
      );
      check(
        log,
        "the first real bot offers the suggested first message after Design my bots",
        firstChat.suggested.includes("Try this first") && firstChat.suggested.includes(SUGGESTED),
        firstChat.suggested,
      );
      await shot(reopened.cdp, options, "design-4-first-chat");
    } finally {
      await reopened.close();
    }
  } finally {
    await app.close();
  }
}

async function secondRun(world, options, log) {
  const app = await launch({ fake: false, home: world.appHome });
  const { cdp } = app;
  try {
    await until(
      "the sidebar lists the bot after a restart",
      () => cdp.evaluate(pageText),
      (text) => text.includes("Assistant"),
    );
    await sleep(1500);
    const list = await cdp.evaluate(steps);
    check(
      log,
      "Get started stays away after a restart",
      list.length === 0,
      String(list.length),
    );
    await shot(cdp, options, "7-after-restart");
  } finally {
    await app.close();
  }
}

async function skipRun(world, options, log, daemon) {
  process.env.XDG_DATA_HOME = installedServer(world, daemon);
  const app = await launch({ fake: false, home: world.appHome });
  const { cdp } = app;
  try {
    await until(
      "Get started appears for the skip run",
      () => cdp.evaluate(steps),
      (list) => list.length === 5,
    );
    await cdp.evaluate(clickSelector, ".place-card[data-choice='local']");
    await until(
      "Install and connect is clickable",
      () => cdp.evaluate(clickButton, "Install and connect"),
      Boolean,
    );
    await until(
      "This computer connects",
      () => cdp.evaluate(placeStages),
      (rows) => rows.result !== null || rows.failed !== null,
      60_000,
    );
    await cdp.evaluate(clickButton, "Done");
    await until(
      "the dialog closes",
      () => cdp.evaluate(dialogOpen),
      (open) => !open,
    );
    await until(
      "the skip run reaches the account step",
      () => cdp.evaluate(steps),
      (list) => list[1]?.state === "done" && list[2]?.state === "current",
    );
    await cdp.evaluate(clickButton, "Skip setup");
    const record = await until(
      "Skip setup stores the flow as dismissed",
      () =>
        JSON.parse(
          readFileSync(path.join(app.userData, "setup-check.json"), "utf8"),
        ).getStarted,
      (stored) => stored?.outcome === "dismissed",
    );
    check(
      log,
      "Skip setup at the account step closes the flow as dismissed",
      typeof record.closedAt === "number",
    );
    await shot(cdp, options, "skip-account");
  } finally {
    await app.close();
  }
}

async function skipSecondRun(world, options, log) {
  const app = await launch({ fake: false, home: world.appHome });
  const { cdp } = app;
  try {
    await sleep(1500);
    const list = await cdp.evaluate(steps);
    check(
      log,
      "Get started stays away after a dismissed restart",
      list.length === 0,
      String(list.length),
    );
    await shot(cdp, options, "skip-after-restart");
  } finally {
    await app.close();
  }
}

function newWorld(base, name) {
  const root = path.join(base, name);
  const world = {
    base: root,
    serverHome: path.join(root, "server-home"),
    dataDir: path.join(root, "data"),
    credentials: path.join(root, "cred"),
    tmux: path.join(root, "tmux"),
    appHome: path.join(root, "app-home"),
    bin: path.join(root, "bin"),
  };
  for (const dir of [world.serverHome, world.credentials, world.appHome, world.bin, world.tmux])
    mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(world.bin, "maru"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(classifyBin)} "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(world.credentials, "maru-sealing-key"),
    Buffer.alloc(32, 7),
  );
  return world;
}

export async function run(options) {
  for (const [file, hint] of [
    [classifyBin, "npm run build -w @chaeyn/classify-server"],
    [rendererIndex, "npm run build -w @chaeyn/classify-desktop"],
  ]) {
    if (!existsSync(file)) throw new Error(`${file} is missing; run ${hint}`);
  }
  const base = mkdtempSync(path.join(tmpdir(), "classify-gs-"));
  const world = newWorld(base, "main");
  const designWorld = newWorld(base, "design");
  const skipWorld = newWorld(base, "skip");
  const log = [];
  const model = await startModel();
  let daemon = null;
  let designDaemon = null;
  let skipDaemon = null;
  try {
    daemon = await startDaemon(world);
    await firstRun(world, options, log, model, daemon);
    await secondRun(world, options, log);
    designDaemon = await startDaemon(designWorld);
    await designRun(designWorld, options, log, model, designDaemon);
    skipDaemon = await startDaemon(skipWorld);
    await skipRun(skipWorld, options, log, skipDaemon);
    await skipSecondRun(skipWorld, options, log);
  } finally {
    await skipDaemon?.close();
    await designDaemon?.close();
    await daemon?.close();
    await model.close();
    if (options.keep) console.log(`kept ${base}`);
    else rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
  return log;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const log = await run(options);
  console.log(`\nget-started e2e passed: ${String(log.length)} checks`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
