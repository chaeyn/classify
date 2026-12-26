import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { join } from "node:path";
import type { Account, SignInPhase, UsageWindow } from "@chaeyn/classify-protocol";
import { AGENT_ENGINES, ANTIGRAVITY_ACCOUNTS_FEATURE, FeatureMissingError, HTTP_PROVIDERS, SIGN_IN_ENGINES, engineName } from "@chaeyn/classify-protocol";
import { derivedAccountLabel, unsignedSignIn } from "../accounts/display-name.js";
import { engineTokenId } from "../accounts/engine-token.js";
import { acpEngineEntry } from "../engines/acp-engines.js";
import { ENGINES } from "../engines/worker.js";
import { CHAT_ENGINES, chatEngineName } from "../providers/agent/engines.js";
import { UsageError } from "../daemon/errors.js";
import { serverVersion } from "../release/version.js";
import { readOrCreateHostId, SIGNIN_HOST_ID_FILENAME } from "../daemon/host-id.js";
import { resolveDataDir } from "../daemon/paths.js";
import { passphraseFromText, promptPassphrase, readStdin } from "../secrets/passphrase.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type AccountArgs =
  | { readonly action: "ls" }
  | { readonly action: "rm"; readonly id: string }
  | { readonly action: "rename"; readonly id: string; readonly label: string }
  | { readonly action: "test"; readonly id: string }
  | {
      readonly action: "add";
      readonly id: string;
      readonly provider: (typeof HTTP_PROVIDERS)[number];
      readonly label: string;
      readonly baseUrl?: string;
    }
  | { readonly action: "add-subscription"; readonly id: string; readonly engine: (typeof AGENT_ENGINES)[number]; readonly label: string; readonly implicit?: true }
  | { readonly action: "signin"; readonly id: string; readonly label: string }
  | { readonly action: "signin-claude"; readonly id: string }
  | { readonly action: "signin-engine"; readonly id: string; readonly engine: DeviceEngine; readonly apiKey: boolean; readonly account?: string }
  | { readonly action: "signin-cancel"; readonly id: string; readonly engine?: DeviceEngine; readonly account?: string };

type DeviceEngine = Exclude<(typeof SIGN_IN_ENGINES)[number], "claude">;

export const ACCOUNT_USAGE = `  account ls                           list accounts
  account add <id> --provider <name> [--label <label>] [--base-url <url>]
                                       read an API key and store it; the label defaults to the provider
  account add <id> --engine claude [--label <label>]
                                       add a Claude subscription that uses Claude Code on this server
  account add <id> --engine antigravity [--label <label>]
                                       add an Antigravity account with its own agy CLI folder
  account add --engine antigravity [--label <label>]
                                       add the signed-in Antigravity CLI of this server as the shared account
  account add --engine grok [--label <label>]
                                       add the signed-in Grok Build CLI of this server as a chat account
  account rm <id>                      remove an account and its key
  account rename <id> <label>          change the name an account shows
  account test <id>                    check that the key is accepted
  account signin <id> [--label <label>]
                                       sign in with ChatGPT; an existing Claude subscription opens Claude's page
  account signin <id>                  sign in a Claude subscription: open the page, paste the code
  account signin <id> --cancel         end an open Claude sign-in
  account signin <device> --engine codex
                                       sign in the Codex CLI on the primary: show the page and the code, wait
  account signin <device> --engine codex --api-key
                                       sign in the Codex CLI with an API key read from the terminal
  account signin <device> --engine codex --cancel
                                       end an open Codex sign-in
  account signin <device> --engine copilot
                                       sign in GitHub Copilot on the primary: show the page and the code, wait
  account signin <device> --engine copilot --api-key
                                       seal a GitHub token read from the terminal for Copilot Workers
  account signin <device> --engine copilot --cancel
                                       end an open GitHub Copilot sign-in
  account signin <device> --engine auggie
                                       sign in Auggie on the primary: open the link, paste the JSON it shows
  account signin <device> --engine auggie --api-key
                                       seal the session JSON from a signed-in machine for Auggie Workers
  account signin <device> --engine auggie --cancel
                                       end an open Auggie sign-in
  account signin <device> --engine kiro
                                       sign in Kiro on the primary: show the page and the code, wait
  account signin <device> --engine kiro --api-key
                                       seal a Kiro API key read from the terminal for Kiro Workers
  account signin <device> --engine kiro --cancel
                                       end an open Kiro sign-in
  account signin <device> --engine grok
                                       sign in Grok Build on the primary: show the page and the code, wait
  account signin <device> --engine grok --api-key
                                       seal an xAI API key read from the terminal for Grok Build Workers
  account signin <device> --engine grok --cancel
                                       end an open Grok Build sign-in
  account signin <device> --engine antigravity [--account <account-id>]
                                       sign in Antigravity on the primary: open the Google link, paste the code; defaults to the shared account
  account signin <device> --engine antigravity [--account <account-id>] --cancel
                                       end an open Antigravity sign-in
`;

const SIGN_IN_TIMEOUT_MS = 90_000;

const DEVICE_WAIT_CALL_MS = 60_000;

const TEST_TIMEOUT_MS = 30_000;

export function parseAccountArgs(argv: readonly string[]): AccountArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("account ls takes no arguments");
    return { action };
  }
  if (action === "rm") return { action, id: oneId(rest, "usage: classify account rm <id>") };
  if (action === "test") return { action, id: oneId(rest, "usage: classify account test <id>") };
  if (action === "rename") return parseRename(rest);
  if (action === "add") return parseAdd(rest);
  if (action === "signin") return parseSignin(rest);
  throw new UsageError("usage: classify account ls | add | rm | rename | test | signin");
}

export async function runAccount(args: AccountArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  switch (args.action) {
    case "ls": {
      const { accounts } = await callMethod(socketPath, "account.list", {}, undefined, options.env);
      return { exitCode: 0, stdout: formatAccounts(accounts), stderr: "" };
    }
    case "add": {
      const apiKey = await readApiKey(options);
      const added = await callMethod(socketPath, "account.add", {
        kind: "api-key",
        id: args.id,
        label: args.label,
        provider: args.provider,
        apiKey,
        ...(args.baseUrl === undefined ? {} : { baseUrl: args.baseUrl }),
      }, undefined, options.env);
      return { exitCode: 0, stdout: `added ${added.id} (${addedDetail(added)})\n`, stderr: "" };
    }
    case "add-subscription": {
      if (args.implicit === true && args.engine === "antigravity") {
        const { accounts } = await callMethod(socketPath, "account.list", {}, undefined, options.env);
        if (accounts.some((account) => account.kind === "subscription" && account.engine === "antigravity")) {
          throw new UsageError("usage: classify account add <id> --engine antigravity [--label <label>]");
        }
      }
      const added = await callMethod(
        socketPath,
        "account.add",
        { kind: "subscription", id: args.id, label: args.label, engine: args.engine },
        SIGN_IN_TIMEOUT_MS,
        options.env,
      );
      return { exitCode: 0, stdout: `added ${added.id} (${addedDetail(added)})\n`, stderr: "" };
    }
    case "signin":
      return signIn(args, socketPath, options);
    case "signin-claude":
      return signInClaude(args.id, socketPath, options);
    case "signin-engine":
      return signInEngine(args, socketPath, options);
    case "signin-cancel": {
      const id = args.engine === undefined ? args.id : await deviceIdFor(args.id, socketPath, options);
      const target = args.engine === "antigravity" ? await antigravityAccountTarget(args, socketPath, options) : {};
      const params = args.engine === undefined ? { id } : { id, engine: args.engine, ...target };
      await callMethod(socketPath, "account.signIn.cancel", params, undefined, options.env);
      return { exitCode: 0, stdout: `cancelled ${args.id}\n`, stderr: "" };
    }
    case "rm":
      await callMethod(socketPath, "account.remove", { id: args.id, key: randomUUID() }, undefined, options.env);
      return { exitCode: 0, stdout: `removed ${args.id}\n`, stderr: "" };
    case "rename": {
      const renamed = await callMethod(socketPath, "account.rename", { id: args.id, key: randomUUID(), label: args.label }, undefined, options.env);
      return { exitCode: 0, stdout: `renamed ${renamed.id} to ${renamed.label}\n`, stderr: "" };
    }
    case "test": {
      const result = await callMethod(socketPath, "account.test", { id: args.id }, TEST_TIMEOUT_MS, options.env);
      if (result.outcome === "failed") return { exitCode: 1, stdout: `failed: ${result.error}\n`, stderr: "" };
      return { exitCode: 0, stdout: "ok\n", stderr: "" };
    }
  }
}

function parseAdd(argv: readonly string[]): AccountArgs {
  let id: string | undefined;
  let provider: string | undefined;
  let label: string | undefined;
  let baseUrl: string | undefined;
  let engine: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--key" || token.startsWith("--key=")) {
      throw new UsageError("the API key is read from the terminal, not from an argument");
    }
    if (token === "--engine" || token.startsWith("--engine=")) {
      const read = readOption(argv, index, "--engine");
      engine = read.value;
      index = read.index;
      continue;
    }
    if (token === "--provider" || token.startsWith("--provider=")) {
      const read = readOption(argv, index, "--provider");
      provider = read.value;
      index = read.index;
      continue;
    }
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      label = read.value;
      index = read.index;
      continue;
    }
    if (token === "--base-url" || token.startsWith("--base-url=")) {
      const read = readOption(argv, index, "--base-url");
      baseUrl = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id !== undefined) throw new UsageError("usage: classify account add <id> --provider <name> [--label <label>]");
    id = token;
  }
  if (engine !== undefined) {
    const agent = AGENT_ENGINES.find((item) => item === engine);
    if (agent === undefined) throw new UsageError(`unknown engine ${engine}`);
    const chat = chatEngineName(agent);
    const own = chat === null || CHAT_ENGINES[chat].ownId === null ? null : CHAT_ENGINES[chat];
    const implicitId = agent === "antigravity" ? engineTokenId("antigravity") : own?.ownId;
    const accountId = id ?? implicitId ?? undefined;
    if (accountId === undefined || provider !== undefined || baseUrl !== undefined) {
      throw new UsageError("usage: classify account add <id> --engine claude [--label <label>]");
    }
    return {
      action: "add-subscription",
      id: accountId,
      engine: agent,
      label: label ?? own?.label ?? derivedAccountLabel(agent),
      ...(id === undefined ? { implicit: true as const } : {}),
    };
  }
  if (id === undefined || provider === undefined) {
    throw new UsageError("usage: classify account add <id> --provider <name> [--label <label>] [--base-url <url>]");
  }
  const known = HTTP_PROVIDERS.find((item) => item === provider);
  if (known === undefined) throw new UsageError(`unknown provider ${provider}`);
  const parsed: AccountArgs = { action: "add", id, provider: known, label: label ?? derivedAccountLabel(known) };
  if (baseUrl !== undefined) return { ...parsed, baseUrl };
  return parsed;
}

function parseRename(argv: readonly string[]): AccountArgs {
  const [id, label, ...extra] = argv;
  const usage = "usage: classify account rename <id> <label>";
  if (id === undefined || id.startsWith("-") || label === undefined || extra.length > 0) throw new UsageError(usage);
  const trimmed = label.trim();
  if (trimmed.length === 0) throw new UsageError(usage);
  return { action: "rename", id, label: trimmed };
}

function oneId(argv: readonly string[], usage: string): string {
  const [id, ...extra] = argv;
  if (id === undefined || id.startsWith("-") || extra.length > 0) throw new UsageError(usage);
  return id;
}

function readOption(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(`missing value for ${flag}`);
  const prefix = `${flag}=`;
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
    return { value, index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}

export async function readApiKey(options: RunOptions): Promise<string> {
  const text = options.stdinText !== undefined
    ? passphraseFromText(options.stdinText)
    : process.stdin.isTTY
      ? await promptPassphrase("API key: ")
      : passphraseFromText(await readStdin());
  if (text.length < 1 || text.length > 4096) {
    throw new UsageError("an API key is one line of 1 to 4096 characters");
  }
  return text;
}

async function readEngineKey(options: RunOptions, engine: DeviceEngine): Promise<string> {
  if (acpEngineEntry(engine)?.signIn.tokenFormat !== "json") return readApiKey(options);
  const text = options.stdinText ?? (process.stdin.isTTY ? await promptPassphrase("Session JSON: ") : await readStdin());
  const trimmed = text.trim();
  if (trimmed.length < 1 || trimmed.length > 4096) throw new UsageError("the session JSON is 1 to 4096 characters");
  return trimmed;
}

function parseSignin(argv: readonly string[]): AccountArgs {
  let id: string | undefined;
  let label: string | undefined;
  let engine: string | undefined;
  let account: string | undefined;
  let cancel = false;
  let apiKey = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--cancel") {
      cancel = true;
      continue;
    }
    if (token === "--api-key") {
      apiKey = true;
      continue;
    }
    if (token.startsWith("--api-key=")) throw new UsageError("the API key is read from the terminal, not from an argument");
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      label = read.value;
      index = read.index;
      continue;
    }
    if (token === "--engine" || token.startsWith("--engine=")) {
      const read = readOption(argv, index, "--engine");
      engine = engineName(read.value);
      index = read.index;
      continue;
    }
    if (token === "--account" || token.startsWith("--account=")) {
      const read = readOption(argv, index, "--account");
      account = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id !== undefined) throw new UsageError("usage: classify account signin <id> [--label <label>]");
    id = token;
  }
  if (id === undefined) throw new UsageError("usage: classify account signin <id> [--label <label>] [--engine codex|copilot|auggie|kiro|grok|antigravity] [--cancel]");
  if (engine !== undefined && !isSignInEngine(engine)) throw new UsageError(`unknown engine ${engine}`);
  if (engine !== undefined && label !== undefined) throw new UsageError("--engine takes no --label");
  if (account !== undefined && engine !== "antigravity") throw new UsageError("--account requires --engine antigravity");
  if (account !== undefined && apiKey) throw new UsageError("--account takes no --api-key");
  const device = engine === undefined || engine === "claude" ? null : engine;
  if (apiKey && device === null) throw new UsageError("--api-key signs in a device engine only: add --engine codex, --engine copilot, --engine auggie, --engine kiro or --engine grok");
  const withAccount = account === undefined ? {} : { account };
  if (cancel) {
    if (label !== undefined) throw new UsageError("--cancel takes no --label");
    if (apiKey) throw new UsageError("--cancel takes no --api-key");
    return device === null ? { action: "signin-cancel", id } : { action: "signin-cancel", id, engine: device, ...withAccount };
  }
  if (device !== null) return { action: "signin-engine", id, engine: device, apiKey, ...withAccount };
  return label === undefined ? { action: "signin-claude", id } : { action: "signin", id, label };
}

async function signInClaude(id: string, socketPath: string, options: RunOptions): Promise<CliResult> {
  const { accounts } = await callMethod(socketPath, "account.list", {}, undefined, options.env);
  const existing = accounts.find((account) => account.id === id);
  const choice = unsignedSignIn(existing?.kind, existing?.label);
  if (choice.kind === "api-key") throw new UsageError(`${id} is an API key`);
  if (choice.kind === "chatgpt") return signIn({ action: "signin", id, label: choice.label }, socketPath, options);
  writePhase(options, "preparing");
  const { url } = await callMethod(socketPath, "account.signIn", { id }, SIGN_IN_TIMEOUT_MS, options.env);
  writePhase(options, "waiting-for-code");
  const opener = options.open ?? ((page: string) => openBrowser(page, options.platform ?? process.platform));
  const opened = await Promise.resolve(opener(url)).catch(() => false);
  writePrompt(options, `${opened ? "Opened" : "Open"} this page, sign in, and paste the code it shows:\n${url}\n`);
  const abort = new AbortController();
  try {
    const code = await (options.readPaste ? options.readPaste() : readRedirectLine(options, abort.signal));
    if (code.trim().length === 0) {
      await callMethod(socketPath, "account.signIn.cancel", { id }, undefined, options.env);
      return { exitCode: 1, stdout: "", stderr: "classify: no code was pasted\n" };
    }
    writePhase(options, "verifying");
    const result = await callMethod(socketPath, "account.signIn.code", { id, code: code.trim() }, SIGN_IN_TIMEOUT_MS, options.env);
    writePhase(options, result.outcome === "failed" ? "failed" : "done");
    if (result.outcome === "failed") return { exitCode: 1, stdout: "", stderr: `classify: ${result.error}\n` };
    return { exitCode: 0, stdout: `signed in ${id}\n`, stderr: "" };
  } finally {
    abort.abort();
  }
}

function writePhase(options: RunOptions, phase: SignInPhase): void {
  writePrompt(options, `sign-in: ${phase}\n`);
}

async function deviceIdFor(name: string, socketPath: string, options: RunOptions): Promise<string> {
  const { devices } = await callMethod(socketPath, "device.list", {}, undefined, options.env);
  const byId = devices.find((device) => device.id === name);
  if (byId !== undefined) return byId.id;
  const byName = devices.filter((device) => device.name === name);
  const [only, ...others] = byName;
  if (only === undefined) throw new UsageError(`no device ${name}`);
  if (others.length > 0) throw new UsageError(`more than one device is named ${name}; use its id`);
  return only.id;
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | null> {
  if (signal === undefined) return work;
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      work.catch(() => undefined);
      resolve(null);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function writePrompt(options: RunOptions, text: string): void {
  if (options.stderr) options.stderr(text);
  else process.stderr.write(text);
}

function isSignInEngine(engine: string): engine is (typeof SIGN_IN_ENGINES)[number] {
  return (SIGN_IN_ENGINES as readonly string[]).includes(engine);
}

async function antigravityAccountTarget(
  args: { readonly account?: string },
  socketPath: string,
  options: RunOptions,
): Promise<{ readonly account?: string }> {
  const version = serverVersion();
  const answer = await callMethod(socketPath, "app.version", { version, minServer: version }, undefined, options.env);
  if (answer.features?.includes(ANTIGRAVITY_ACCOUNTS_FEATURE) !== true) {
    if (args.account !== undefined) throw new FeatureMissingError({ side: "server", feature: ANTIGRAVITY_ACCOUNTS_FEATURE });
    return {};
  }
  return { account: args.account ?? engineTokenId("antigravity") };
}

function engineSignInParams(id: string, engine: DeviceEngine, account?: string): { readonly id: string; readonly engine: DeviceEngine; readonly account?: string } {
  return account === undefined ? { id, engine } : { id, engine, account };
}

async function signInEngine(
  args: Extract<AccountArgs, { action: "signin-engine" }>,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult> {
  const id = await deviceIdFor(args.id, socketPath, options);
  const engine = args.engine;
  const label = ENGINES[engine].label;
  if (args.apiKey) {
    const apiKey = await readEngineKey(options, engine);
    writePhase(options, "preparing");
    const result = await callMethod(socketPath, "account.signIn.key", { id, engine, apiKey }, SIGN_IN_TIMEOUT_MS, options.env);
    writePhase(options, result.outcome === "failed" ? "failed" : "done");
    if (result.outcome === "failed") return { exitCode: 1, stdout: "", stderr: `classify: ${result.error}\n` };
    const done = engine === "codex" ? `signed in ${label} on ${args.id}` : `sealed the ${label} token on ${args.id}`;
    return { exitCode: 0, stdout: `${done}\n`, stderr: "" };
  }
  const target = engine === "antigravity" ? await antigravityAccountTarget(args, socketPath, options) : {};
  if (acpEngineEntry(engine)?.signIn.pasteCodeArgs !== undefined) return signInPastedCode(id, args.id, engine, socketPath, options, target.account);
  const params = engineSignInParams(id, engine, target.account);
  writePhase(options, "preparing");
  const { url, userCode } = await callMethod(socketPath, "account.signIn", params, SIGN_IN_TIMEOUT_MS, options.env);
  writePhase(options, "waiting-for-browser");
  const opener = options.open ?? ((page: string) => openBrowser(page, options.platform ?? process.platform));
  const opened = await Promise.resolve(opener(url)).catch(() => false);
  const asked = userCode === undefined ? "and sign in" : `sign in, and enter the code ${userCode}`;
  writePrompt(options, `${opened ? "Opened" : "Open"} this page on any device, ${asked}:\n${url}\nWaiting for the sign-in. Ctrl-C cancels.\n`);
  for (;;) {
    const result = await unlessAborted(
      callMethod(socketPath, "account.signIn.wait", { id, engine }, DEVICE_WAIT_CALL_MS, options.env),
      options.signal,
    );
    if (result === null) {
      await callMethod(socketPath, "account.signIn.cancel", params, undefined, options.env);
      return { exitCode: 130, stdout: "", stderr: "classify: the sign-in was cancelled\n" };
    }
    if (result.outcome === "pending") continue;
    writePhase(options, result.outcome === "failed" ? "failed" : "done");
    if (result.outcome === "failed") return { exitCode: 1, stdout: "", stderr: `classify: ${result.error}\n` };
    return { exitCode: 0, stdout: `signed in ${label} on ${args.id}\n`, stderr: "" };
  }
}

async function signInPastedCode(
  id: string,
  name: string,
  engine: DeviceEngine,
  socketPath: string,
  options: RunOptions,
  account?: string,
): Promise<CliResult> {
  const label = ENGINES[engine].label;
  const json = acpEngineEntry(engine)?.signIn.pasteCodeFormat === "json";
  const params = engineSignInParams(id, engine, account);
  writePhase(options, "preparing");
  const { url } = await callMethod(socketPath, "account.signIn", params, SIGN_IN_TIMEOUT_MS, options.env);
  writePhase(options, "waiting-for-code");
  const opener = options.open ?? ((page: string) => openBrowser(page, options.platform ?? process.platform));
  const opened = await Promise.resolve(opener(url)).catch(() => false);
  const asked = json ? "sign in, then paste the entire JSON response it shows" : "sign in with Google, then paste the authorization code or the full URL of the page you land on";
  writePrompt(options, `${opened ? "Opened" : "Open"} this link on any device, ${asked}:\n${url}\n`);
  const abort = new AbortController();
  try {
    const read = json ? readPastedJson : readRedirectLine;
    const code = await unlessAborted(Promise.resolve(options.readPaste ? options.readPaste() : read(options, abort.signal)), options.signal);
    if (code === null || code.trim().length === 0) {
      await callMethod(socketPath, "account.signIn.cancel", params, undefined, options.env);
      return code === null
        ? { exitCode: 130, stdout: "", stderr: "classify: the sign-in was cancelled\n" }
        : { exitCode: 1, stdout: "", stderr: "classify: no code was pasted\n" };
    }
    writePhase(options, "verifying");
    const result = await callMethod(socketPath, "account.signIn.code", { ...params, code: code.trim() }, SIGN_IN_TIMEOUT_MS, options.env);
    writePhase(options, result.outcome === "failed" ? "failed" : "done");
    if (result.outcome === "failed") return { exitCode: 1, stdout: "", stderr: `classify: ${result.error}\n` };
    return { exitCode: 0, stdout: `signed in ${label} on ${name}\n`, stderr: "" };
  } finally {
    abort.abort();
  }
}

async function signIn(
  args: Extract<AccountArgs, { action: "signin" }>,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult> {
  const dataDir = resolveDataDir(options.env ?? process.env, options.home);
  const hostId = await readOrCreateHostId(join(dataDir, SIGNIN_HOST_ID_FILENAME));
  const { ChatGptSignInError, CHATGPT_ISSUER, signInWithChatGpt } = await import("@chaeyn/classify-sign-in");
  const { accounts } = await callMethod(socketPath, "account.list", {}, undefined, options.env);
  const existing = accounts.find((account) => account.id === args.id);
  const clientId = existing?.kind === "chatgpt" ? existing.clientId : undefined;
  const pasteAbort = new AbortController();
  let pasted = "";
  try {
    const credential = await signInWithChatGpt({
      fetch: options.fetch ?? fetch,
      issuer: CHATGPT_ISSUER,
      hostId,
      ...(clientId === undefined ? {} : { clientId }),
      open: async (authorizeUrl) => {
        const opener = options.open ?? ((url: string) => openBrowser(url, options.platform ?? process.platform));
        const opened = await opener(authorizeUrl);
        if (!opened) pasted = `${authorizeUrl}\n`;
        return opened;
      },
      readPaste: options.readPaste ?? (() => readRedirectLine(options, pasteAbort.signal)),
      now: new Date(),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    await callMethod(socketPath, "account.add", {
      kind: "chatgpt",
      id: args.id,
      label: args.label,
      clientId: credential.clientId,
      accessToken: credential.accessToken,
      refreshToken: credential.refreshToken,
      expiresAt: credential.expiresAt,
      scopes: [...credential.scopes],
      idToken: credential.idToken,
    }, undefined, options.env);
    return { exitCode: 0, stdout: `signed in ${args.id}\n`, stderr: pasted };
  } catch (error) {
    if (error instanceof ChatGptSignInError && error.code === "scope") {
      return { exitCode: 1, stdout: "", stderr: "classify: the plan was not shared\n" };
    }
    if (error instanceof ChatGptSignInError && error.code === "plan") {
      return {
        exitCode: 1,
        stdout: "",
        stderr: "classify: your ChatGPT plan can't be shared with other apps. Sign in with a Plus or Pro plan, or add an OpenAI API key.\n",
      };
    }
    throw error;
  } finally {
    pasteAbort.abort();
  }
}

export function openBrowser(url: string, platform: NodeJS.Platform): Promise<boolean> {
  const command = platform === "darwin" ? "open" : platform === "linux" ? "xdg-open" : undefined;
  if (command === undefined) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(command, [url], { detached: true, stdio: "ignore" });
    child.once("error", () => {
      resolve(false);
    });
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

export async function readRedirectLine(options: RunOptions, signal: AbortSignal): Promise<string> {
  if (options.stdinText !== undefined) return options.stdinText.split(/\r?\n/, 1)[0] ?? "";
  const lines = createInterface({ input: process.stdin, terminal: false });
  const onAbort = (): void => {
    lines.close();
  };
  if (signal.aborted) lines.close();
  else signal.addEventListener("abort", onAbort, { once: true });
  try {
    for await (const line of lines) return line.trim();
    return "";
  } finally {
    signal.removeEventListener("abort", onAbort);
    lines.close();
  }
}

async function readPastedJson(options: RunOptions, signal: AbortSignal): Promise<string> {
  if (options.stdinText !== undefined) return options.stdinText.trim();
  const lines = createInterface({ input: process.stdin, terminal: false });
  const onAbort = (): void => {
    lines.close();
  };
  if (signal.aborted) lines.close();
  else signal.addEventListener("abort", onAbort, { once: true });
  let text = "";
  try {
    for await (const line of lines) {
      if (line.trim().length === 0) break;
      text = `${text}${line}\n`;
      if (isJson(text)) break;
    }
    return text.trim();
  } finally {
    signal.removeEventListener("abort", onAbort);
    lines.close();
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function addedDetail(account: Account): string {
  if (account.kind === "api-key") return account.provider;
  if (account.kind === "subscription") return account.engine;
  return account.clientId;
}

export function formatAccounts(accounts: readonly Account[], now: Date = new Date()): string {
  if (accounts.length === 0) return "no accounts\n";
  return accounts
    .map((account) => {
      const kind = describeAccount(account);
      const usage = usagePhrase(account, now);
      const used = usage === null ? "" : `  ${usage}`;
      const problem = account.error === null ? "" : `  ${account.error}`;
      return `${account.id}  ${account.kind}  ${kind}  ${account.label}  ${statusPhrase(account)}${used}${problem}\n`;
    })
    .join("");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function usagePhrase(account: Account, now: Date): string | null {
  let fullest: UsageWindow | null = null;
  for (const window of account.usage?.windows ?? []) {
    if (window.resetsAt !== null && Date.parse(window.resetsAt) <= now.getTime()) continue;
    if (fullest === null || window.usedPercent > fullest.usedPercent) fullest = window;
  }
  if (fullest === null) return null;
  const used = `used ${String(Math.round(fullest.usedPercent))}%`;
  return fullest.resetsAt === null ? used : `${used} · resets ${clockPhrase(new Date(fullest.resetsAt), now)}`;
}

function clockPhrase(at: Date, now: Date): string {
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  return sameDay ? clock : `${MONTHS[at.getMonth()] ?? ""} ${String(at.getDate())} ${clock}`;
}

const STATUS_PHRASE: Readonly<Record<string, string>> = {
  "signed-out": "signed out",
  "signed-in": "signed in",
  "needs-sign-in": "needs sign-in",
  "plan-sharing-not-granted": "plan sharing not granted",
  "usage-limit-reached": "usage limit reached",
};

function statusPhrase(account: Account): string {
  if (account.kind === "api-key") return account.status;
  return STATUS_PHRASE[account.status] ?? account.status;
}

function describeAccount(account: Account): string {
  if (account.kind === "api-key") {
    return `${account.provider}${account.baseUrl === null ? "" : `  ${account.baseUrl}`}`;
  }
  if (account.kind === "subscription") return account.engine;
  return account.clientId;
}
