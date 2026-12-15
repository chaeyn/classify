import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  CONNECTOR_AUTHS,
  featureMissingText,
  TOOL_EFFECTS,
  type Connector,
  type ConnectorAuth,
  type KeyField,
  type SettingValue,
  type ToolRule,
} from "@chaeyn/maru-protocol";
import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { promptPassphrase, readStdin } from "../secrets/passphrase.js";
import { openBrowser, readRedirectLine } from "./account.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type ConnectorArgs =
  | { readonly action: "ls" }
  | { readonly action: "propose"; readonly connector: string; readonly label?: string }
  | {
      readonly action: "add";
      readonly id: string;
      readonly title: string;
      readonly auth: ConnectorAuth;
      readonly target:
        | { readonly transport: "http"; readonly url: string }
        | { readonly transport: "stdio"; readonly command: string; readonly args: readonly string[]; readonly cwd: string | null };
      readonly keyFields: readonly KeyField[];
      readonly guidelines?: string;
      readonly trustReadOnly?: true;
    }
  | {
      readonly action: "set-connector";
      readonly id: string;
      readonly enabled?: boolean;
      readonly guidelines?: string;
      readonly trustReadOnly?: boolean;
      readonly toolRules?: readonly ToolRule[];
    }
  | {
      readonly action: "set-connection";
      readonly connector: string;
      readonly label: string;
      readonly nextLabel?: string;
      readonly notes?: string;
      readonly default?: true;
      readonly settings?: readonly SettingValue[];
    }
  | { readonly action: "rm"; readonly id: string }
  | {
      readonly action: "signin";
      readonly connector: string;
      readonly label: string;
      readonly id?: string;
      readonly clientId?: string;
      readonly paste?: true;
    }
  | { readonly action: "signout"; readonly connector: string; readonly label: string }
  | { readonly action: "test"; readonly connector: string; readonly label: string }
  | { readonly action: "call"; readonly connection: string; readonly tool: string; readonly arguments: Readonly<Record<string, unknown>> }
  | { readonly action: "search"; readonly query: string; readonly connection?: string; readonly catalog?: true };

export const CONNECTOR_USAGE = `  connector ls                         list connectors
  connector add <id> --title <title> (--url <url> | --command <cmd> [--arg <a>]... [--cwd <dir>])
                                       [--auth key|none|oauth|local]
                                       [--field <id>:<header|env>:<name>:<secret|plain>]
                                       [--guidelines <text>] [--trust]
  connector set <id> [--enabled true|false] [--guidelines <text>] [--trust true|false]
                                       [--tool-rule <name>:<effect>]
  connector set <connector>/<label> [--label <new>] [--notes <text>] [--default]
                                       [--setting <field>=<value>]
  connector rm <id>                    remove a connector
  connector signin <connector> --label <label> [--id <id>] [--client-id <id>] [--paste]
                                       read keys, or sign in with oauth; --paste skips the browser:
                                       open the printed link anywhere, then paste the address it ends on
  connector signout <connector>/<label>
                                       remove a connection
  connector test <connector>/<label>   check a connection
  connector propose <connector> [--label <label>]
  connector call <connection> <tool> [--json <object>]
                                       call one connector tool from a bot turn and print its result;
                                       the same approvals as connector_call apply
  connector search <query> [--connection <address>] [--catalog]
                                       search connector tools from a bot turn
`;

const TEST_TIMEOUT_MS = 30_000;
const VALUE_MAX = 4096;

export function parseConnectorArgs(argv: readonly string[]): ConnectorArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("connector ls takes no arguments");
    return { action };
  }
  if (action === "add") return parseAdd(rest);
  if (action === "set") return parseSet(rest);
  if (action === "rm") return { action: "rm", id: oneToken(rest, "usage: maru connector rm <id>") };
  if (action === "signin") return parseSignin(rest);
  if (action === "signout") return { action: "signout", ...oneAddress(rest, "usage: maru connector signout <connector>/<label>") };
  if (action === "test") return { action: "test", ...oneAddress(rest, "usage: maru connector test <connector>/<label>") };
  if (action === "propose") return parsePropose(rest);
  if (action === "call") return parseCall(rest);
  if (action === "search") return parseSearch(rest);
  throw new UsageError("usage: maru connector ls | add | set | rm | signin | signout | test | propose | call | search");
}

export async function runConnector(args: ConnectorArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  if (args.action === "propose") return propose(args, socketPath, options);
  if (args.action === "call") return callTool(args, socketPath, options);
  if (args.action === "search") return searchTools(args, socketPath, options);
  switch (args.action) {
    case "ls": {
      const { connectors } = await callMethod(socketPath, "connector.list", {}, undefined, options.env);
      return { exitCode: 0, stdout: formatConnectors(connectors), stderr: "" };
    }
    case "add": {
      const added = await callMethod(socketPath, "connector.add", {
        id: args.id,
        title: args.title,
        auth: args.auth,
        target: args.target,
        ...(args.keyFields.length > 0 ? { keyFields: [...args.keyFields] } : {}),
        ...(args.guidelines === undefined ? {} : { guidelines: args.guidelines }),
        ...(args.trustReadOnly === true ? { trustReadOnly: true } : {}),
      }, undefined, options.env);
      return { exitCode: 0, stdout: `added ${added.id}\n`, stderr: "" };
    }
    case "set-connector": {
      const updated = await callMethod(socketPath, "connector.update", {
        id: args.id,
        key: randomUUID(),
        ...(args.enabled === undefined ? {} : { enabled: args.enabled }),
        ...(args.guidelines === undefined ? {} : { guidelines: args.guidelines }),
        ...(args.trustReadOnly === undefined ? {} : { trustReadOnly: args.trustReadOnly }),
        ...(args.toolRules === undefined ? {} : { toolRules: [...args.toolRules] }),
      }, undefined, options.env);
      return { exitCode: 0, stdout: `updated ${updated.id}\n`, stderr: "" };
    }
    case "set-connection": {
      const current = await findConnection(socketPath, args.connector, args.label, options.env);
      const updated = await callMethod(socketPath, "connection.update", {
        id: current.id,
        key: randomUUID(),
        ...(args.nextLabel === undefined ? {} : { label: args.nextLabel }),
        ...(args.notes === undefined ? {} : { notes: args.notes }),
        ...(args.settings === undefined ? {} : { settings: [...args.settings] }),
        ...(args.default === true ? { default: true } : {}),
      }, undefined, options.env);
      return { exitCode: 0, stdout: `updated ${updated.connector}/${updated.label}\n`, stderr: "" };
    }
    case "rm":
      await callMethod(socketPath, "connector.remove", { id: args.id, key: randomUUID() }, undefined, options.env);
      return { exitCode: 0, stdout: `removed ${args.id}\n`, stderr: "" };
    case "signin": {
      const listed = await callMethod(socketPath, "connector.list", {}, undefined, options.env);
      const connector = listed.connectors.find((item) => item.id === args.connector);
      if (connector === undefined) throw new DaemonError("not_found", `no connector ${args.connector}`);
      if (connector.auth === "oauth") return signInOAuth(args, connector, socketPath, options);
      const device = await signInGitHubDevice(args, connector, socketPath, options);
      if (device !== null) return device;
      const fields = await readSecretFields(connector.keyFields, options);
      const added = await callMethod(socketPath, "connection.add", {
        id: args.id ?? `${args.connector}-${args.label}`,
        connector: args.connector,
        label: args.label,
        ...(fields.length > 0 ? { fields } : {}),
      }, undefined, options.env);
      return { exitCode: 0, stdout: `signed in ${added.connector}/${added.label}\n`, stderr: "" };
    }
    case "signout": {
      const current = await findConnection(socketPath, args.connector, args.label, options.env);
      await callMethod(socketPath, "connection.remove", { id: current.id, key: randomUUID() }, undefined, options.env);
      return { exitCode: 0, stdout: `signed out ${args.connector}/${args.label}\n`, stderr: "" };
    }
    case "test": {
      const current = await findConnection(socketPath, args.connector, args.label, options.env);
      const result = await callMethod(socketPath, "connection.test", { id: current.id }, TEST_TIMEOUT_MS, options.env);
      if (result.outcome === "failed") return { exitCode: 1, stdout: `failed: ${result.error}\n`, stderr: "" };
      return { exitCode: 0, stdout: "ok\n", stderr: "" };
    }
  }
}

function parseAdd(argv: readonly string[]): ConnectorArgs {
  let id: string | undefined;
  let title: string | undefined;
  let url: string | undefined;
  let command: string | undefined;
  let cwd: string | undefined;
  let auth: ConnectorAuth | undefined;
  let guidelines: string | undefined;
  let trust = false;
  const args: string[] = [];
  const keyFields: KeyField[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    rejectSecretFlag(token);
    if (token === "--title" || token.startsWith("--title=")) {
      const read = readOption(argv, index, "--title");
      title = read.value;
      index = read.index;
      continue;
    }
    if (token === "--url" || token.startsWith("--url=")) {
      const read = readOption(argv, index, "--url");
      url = read.value;
      index = read.index;
      continue;
    }
    if (token === "--command" || token.startsWith("--command=")) {
      const read = readOption(argv, index, "--command");
      command = read.value;
      index = read.index;
      continue;
    }
    if (token === "--arg" || token.startsWith("--arg=")) {
      const read = readArg(argv, index);
      args.push(read.value);
      index = read.index;
      continue;
    }
    if (token === "--cwd" || token.startsWith("--cwd=")) {
      const read = readOption(argv, index, "--cwd");
      cwd = read.value;
      index = read.index;
      continue;
    }
    if (token === "--auth" || token.startsWith("--auth=")) {
      const read = readOption(argv, index, "--auth");
      auth = parseAuth(read.value);
      index = read.index;
      continue;
    }
    if (token === "--field" || token.startsWith("--field=")) {
      const read = readOption(argv, index, "--field");
      keyFields.push(parseField(read.value));
      index = read.index;
      continue;
    }
    if (token === "--guidelines" || token.startsWith("--guidelines=")) {
      const read = readOption(argv, index, "--guidelines");
      guidelines = read.value;
      index = read.index;
      continue;
    }
    if (token === "--trust") {
      trust = true;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id !== undefined) throw new UsageError("usage: maru connector add <id> --title <title>");
    id = token;
  }
  if (id === undefined || title === undefined) throw new UsageError("usage: maru connector add <id> --title <title>");
  if (url !== undefined && command !== undefined) throw new UsageError("connector add needs --url or --command");
  const shared = {
    action: "add" as const,
    id,
    title,
    keyFields,
    ...(guidelines === undefined ? {} : { guidelines }),
    ...(trust ? { trustReadOnly: true as const } : {}),
  };
  if (url !== undefined) return { ...shared, auth: auth ?? "none", target: { transport: "http", url } };
  if (command !== undefined) {
    return { ...shared, auth: auth ?? "local", target: { transport: "stdio", command, args, cwd: cwd ?? null } };
  }
  throw new UsageError("connector add needs --url or --command");
}

function parseSet(argv: readonly string[]): ConnectorArgs {
  let address: string | undefined;
  let enabled: boolean | undefined;
  let guidelines: string | undefined;
  let trustReadOnly: boolean | undefined;
  let nextLabel: string | undefined;
  let notes: string | undefined;
  let makeDefault = false;
  const toolRules: ToolRule[] = [];
  const settings: SettingValue[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    rejectSecretFlag(token);
    if (token === "--enabled" || token.startsWith("--enabled=")) {
      const read = readOption(argv, index, "--enabled");
      enabled = parseBool(read.value, "--enabled");
      index = read.index;
      continue;
    }
    if (token === "--guidelines" || token.startsWith("--guidelines=")) {
      const read = readOption(argv, index, "--guidelines");
      guidelines = read.value;
      index = read.index;
      continue;
    }
    if (token === "--trust" || token.startsWith("--trust=")) {
      const read = readOption(argv, index, "--trust");
      trustReadOnly = parseBool(read.value, "--trust");
      index = read.index;
      continue;
    }
    if (token === "--tool-rule" || token.startsWith("--tool-rule=")) {
      const read = readOption(argv, index, "--tool-rule");
      toolRules.push(parseToolRule(read.value));
      index = read.index;
      continue;
    }
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      nextLabel = read.value;
      index = read.index;
      continue;
    }
    if (token === "--notes" || token.startsWith("--notes=")) {
      const read = readOption(argv, index, "--notes");
      notes = read.value;
      index = read.index;
      continue;
    }
    if (token === "--default") {
      makeDefault = true;
      continue;
    }
    if (token === "--setting" || token.startsWith("--setting=")) {
      const read = readOption(argv, index, "--setting");
      settings.push(parseSetting(read.value));
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (address !== undefined) throw new UsageError("usage: maru connector set <id>");
    address = token;
  }
  if (address === undefined) throw new UsageError("usage: maru connector set <id>");
  const connection = address.includes("/") ? requireAddress(address, "usage: maru connector set <connector>/<label>") : undefined;
  if (connection !== undefined) {
    if (enabled !== undefined || guidelines !== undefined || trustReadOnly !== undefined || toolRules.length > 0) {
      throw new UsageError("usage: maru connector set <connector>/<label>");
    }
    return {
      action: "set-connection",
      connector: connection.connector,
      label: connection.label,
      ...(nextLabel === undefined ? {} : { nextLabel }),
      ...(notes === undefined ? {} : { notes }),
      ...(makeDefault ? { default: true as const } : {}),
      ...(settings.length > 0 ? { settings } : {}),
    };
  }
  if (nextLabel !== undefined || notes !== undefined || makeDefault || settings.length > 0) {
    throw new UsageError("usage: maru connector set <id>");
  }
  return {
    action: "set-connector",
    id: address,
    ...(enabled === undefined ? {} : { enabled }),
    ...(guidelines === undefined ? {} : { guidelines }),
    ...(trustReadOnly === undefined ? {} : { trustReadOnly }),
    ...(toolRules.length > 0 ? { toolRules } : {}),
  };
}

function parseSignin(argv: readonly string[]): ConnectorArgs {
  let connector: string | undefined;
  let label: string | undefined;
  let id: string | undefined;
  let clientId: string | undefined;
  let paste = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    rejectSecretFlag(token);
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      label = read.value;
      index = read.index;
      continue;
    }
    if (token === "--id" || token.startsWith("--id=")) {
      const read = readOption(argv, index, "--id");
      id = read.value;
      index = read.index;
      continue;
    }
    if (token === "--client-id" || token.startsWith("--client-id=")) {
      const read = readOption(argv, index, "--client-id");
      clientId = read.value;
      index = read.index;
      continue;
    }
    if (token === "--paste") {
      paste = true;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (connector !== undefined) throw new UsageError("usage: maru connector signin <connector> --label <label>");
    connector = token;
  }
  if (connector === undefined || label === undefined) {
    throw new UsageError("usage: maru connector signin <connector> --label <label>");
  }
  return {
    action: "signin",
    connector,
    label,
    ...(id === undefined ? {} : { id }),
    ...(clientId === undefined ? {} : { clientId }),
    ...(paste ? { paste: true } : {}),
  };
}

async function signInOAuth(
  args: Extract<ConnectorArgs, { action: "signin" }>,
  connector: Connector,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult> {
  if (connector.target.transport !== "http") {
    throw new DaemonError("invalid-params", "an oauth connector needs a remote url");
  }
  const { OAuthError, clientMetadataUrl, signInConnector } = await import("@chaeyn/maru-sign-in");
  const id = args.id ?? `${args.connector}-${args.label}`;
  const existing = connector.connections.find((item) => item.id === id);
  const storedClient = existing?.clientId;
  const clientId = args.clientId ?? (storedClient === null || storedClient === undefined ? undefined : storedClient);
  const remembered = existing?.scopes ?? [];
  const scope = remembered.length > 0 ? remembered.join(" ") : undefined;
  const secret = args.clientId === undefined ? undefined : await takeClientSecret(options);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const browser = args.paste === true ? "skipped" : localBrowser(env, platform) ? "local" : "remote";
  const opener = options.open ?? ((url: string) => openBrowser(url, platform));
  const pasteAbort = new AbortController();
  try {
    const signed = await signInConnector({
      serverUrl: connector.target.url,
      fetch: options.fetch ?? fetch,
      now: new Date(),
      clientMetadataUrl: clientMetadataUrl(env),
      ...(clientId === undefined ? {} : { clientId }),
      ...(secret?.value === undefined ? {} : { clientSecret: secret.value }),
      ...(scope === undefined ? {} : { scope }),
      open: async (authorizeUrl) => {
        if (browser === "local" && (await opener(authorizeUrl))) return true;
        const reason = browser === "local" ? "could not open a browser" : browser === "remote" ? NO_BROWSER : undefined;
        writeLine(options, pasteHelp(reason, authorizeUrl));
        return false;
      },
      readPaste:
        options.readPaste ??
        (() => {
          if (secret?.hold === true && options.stdinText === secret.source) return firstLine(secret.paste);
          return readRedirectLine(options, pasteAbort.signal);
        }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.signInTimeoutMs === undefined ? {} : { timeoutMs: options.signInTimeoutMs }),
    });
    if (!signed.ok) {
      throw new Error(
        signed.reason === "registration_refused"
          ? "the server only allows approved apps to sign in this way; use another connector or a client id of your own app"
          : "a client id is required",
      );
    }
    const credential = signed.credential;
    const added = await callMethod(socketPath, "connection.add", {
      id,
      connector: args.connector,
      label: args.label,
      oauth: {
        issuer: credential.issuer,
        tokenEndpoint: credential.tokenEndpoint,
        clientId: credential.clientId,
        ...(credential.clientSecret === undefined ? {} : { clientSecret: credential.clientSecret }),
        accessToken: credential.accessToken,
        refreshToken: credential.refreshToken,
        expiresAt: credential.expiresAt,
        scopes: [...credential.scopes],
        resource: credential.resource,
        ...(credential.account === undefined ? {} : { account: credential.account }),
      },
    }, undefined, options.env);
    return { exitCode: 0, stdout: `signed in ${added.connector}/${added.label}\n`, stderr: "" };
  } catch (error) {
    if (error instanceof OAuthError && error.code === "timeout" && options.signal?.aborted !== true) {
      throw new Error(CALLBACK_TIMED_OUT, { cause: error });
    }
    throw error;
  } finally {
    pasteAbort.abort();
  }
}

const NO_BROWSER = "this machine has no browser (an ssh session or no display), so the sign-in page cannot return here by itself";

const CALLBACK_TIMED_OUT =
  "the sign-in callback timed out: the browser never came back to http://127.0.0.1 on this machine. " +
  "A browser on another computer cannot reach it. Run again with --paste, or sign in from the Maru app: Connect apps";

function pasteHelp(reason: string | undefined, authorizeUrl: string): string {
  return [
    ...(reason === undefined ? [] : [`maru: ${reason}.`]),
    "Open this link in a browser and approve:",
    authorizeUrl,
    "The browser then shows a page that does not load. Copy the whole address from its address bar, paste it here, and press Enter.",
    "Or sign in from the Maru app: Connect apps.",
    "",
  ].join("\n");
}

function localBrowser(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if (present(env.SSH_CONNECTION) || present(env.SSH_CLIENT) || present(env.SSH_TTY)) return false;
  return platform !== "linux" || present(env.DISPLAY) || present(env.WAYLAND_DISPLAY);
}

function present(value: string | undefined): boolean {
  return value !== undefined && value.length > 0;
}

async function signInGitHubDevice(
  args: Extract<ConnectorArgs, { action: "signin" }>,
  connector: Connector,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult | null> {
  if (connector.id !== "github" || connector.auth !== "key") return null;
  const field = authorizationField(connector.keyFields);
  if (field === null) return null;
  const { githubClientId, signInGitHubDevice: deviceFlow } = await import("@chaeyn/maru-sign-in");
  const clientId = githubClientId(options.env ?? process.env);
  if (clientId === undefined) return null;
  const token = await deviceFlow({
    clientId,
    fetch: options.fetch ?? fetch,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    show: async (code) => {
      writeLine(options, `open ${code.verificationUri} and enter the code ${code.userCode}\n`);
      const opener = options.open ?? ((url: string) => openBrowser(url, options.platform ?? process.platform));
      await opener(code.verificationUri);
    },
  });
  const added = await callMethod(socketPath, "connection.add", {
    id: args.id ?? `${args.connector}-${args.label}`,
    connector: args.connector,
    label: args.label,
    fields: [{ field: field.id, value: bounded(`Bearer ${token.accessToken}`) }],
  }, undefined, options.env);
  return { exitCode: 0, stdout: `signed in ${added.connector}/${added.label}\n`, stderr: "" };
}

function authorizationField(fields: readonly KeyField[]): KeyField | null {
  const secret = fields.filter((field) => field.secret);
  const only = secret[0];
  if (secret.length !== 1 || only === undefined) return null;
  return only.where === "header" && only.name.toLowerCase() === "authorization" ? only : null;
}

function writeLine(options: RunOptions, text: string): void {
  if (options.stderr) options.stderr(text);
  else process.stderr.write(text);
}

async function takeClientSecret(options: RunOptions): Promise<{ readonly value?: string; readonly hold: boolean; readonly source?: string; readonly paste: string }> {
  if (options.stdinText !== undefined) {
    const split = splitSecret(options.stdinText);
    return { ...split, source: options.stdinText };
  }
  if (process.stdin.isTTY) {
    const value = await promptPassphrase("client secret: ");
    return { hold: false, paste: "", ...(value.length === 0 ? {} : { value }) };
  }
  const split = splitSecret(await readStdin());
  return { ...split, hold: true };
}

function splitSecret(text: string): { readonly value?: string; readonly hold: boolean; readonly paste: string } {
  const parts = text.split(/\r?\n/);
  const first = parts[0] ?? "";
  const rest = parts.slice(1).join("\n");
  const url = first.startsWith("http://") || first.startsWith("https://");
  if (!url && rest.length > 0) {
    return { hold: true, paste: rest, ...(first.length === 0 ? {} : { value: first }) };
  }
  return { hold: false, paste: text };
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0] ?? "";
}

async function propose(
  args: Extract<ConnectorArgs, { action: "propose" }>,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult> {
  const env = options.env ?? {};
  const token = env[TURN_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) {
    return { exitCode: 1, stdout: "", stderr: "maru: maru connector propose runs inside a bot turn\n" };
  }
  const message = await callMethod(
    socketPath,
    "connector.propose",
    { connector: args.connector, ...(args.label === undefined ? {} : { label: args.label }) },
    undefined,
    env,
  );
  if (message.kind !== "connect") return { exitCode: 0, stdout: `proposed ${message.id}\n`, stderr: "" };
  const name = message.connector ?? message.plugin ?? message.id;
  const suffix = message.label === null ? "" : `/${message.label}`;
  return { exitCode: 0, stdout: `proposed ${name}${suffix}\n`, stderr: "" };
}

async function callTool(
  args: Extract<ConnectorArgs, { action: "call" }>,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult> {
  const env = options.env ?? {};
  const token = env[TURN_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) {
    return { exitCode: 1, stdout: "", stderr: "maru: maru connector call runs inside a bot turn\n" };
  }
  const result = await callMethod(
    socketPath,
    "connector.call",
    { connection: args.connection, tool: args.tool, arguments: args.arguments },
    undefined,
    env,
  ).catch((error: unknown) => {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new DaemonError(error.code, featureMissingText({ side: "server", feature: "connector.call" }));
    }
    throw error;
  });
  if (result.status === "done") return { exitCode: 0, stdout: `${result.text}\n`, stderr: "" };
  return { exitCode: 1, stdout: "", stderr: `maru: ${result.status}: ${result.text}\n` };
}

async function searchTools(
  args: Extract<ConnectorArgs, { action: "search" }>,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult> {
  const env = options.env ?? {};
  const token = env[TURN_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) {
    return { exitCode: 1, stdout: "", stderr: "maru: maru connector search runs inside a bot turn\n" };
  }
  const result = await callMethod(
    socketPath,
    "connector.search",
    {
      query: args.query,
      ...(args.connection === undefined ? {} : { connection: args.connection }),
      ...(args.catalog === undefined ? {} : { catalog: true }),
    },
    undefined,
    env,
  ).catch((error: unknown) => {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new DaemonError(error.code, featureMissingText({ side: "server", feature: "connector.search" }));
    }
    throw error;
  });
  if (result.status === "done") return { exitCode: 0, stdout: `${result.text}\n`, stderr: "" };
  return { exitCode: 1, stdout: "", stderr: `maru: ${result.status}: ${result.text}\n` };
}

const SEARCH_USAGE = "usage: maru connector search <query> [--connection <address>] [--catalog]";

function parseSearch(argv: readonly string[]): ConnectorArgs {
  const words: string[] = [];
  let connection: string | undefined;
  let catalog: true | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--connection" || token.startsWith("--connection=")) {
      if (connection !== undefined) throw new UsageError(SEARCH_USAGE);
      const read = readOption(argv, index, "--connection");
      connection = read.value;
      index = read.index;
      continue;
    }
    if (token === "--catalog") {
      if (catalog !== undefined) throw new UsageError(SEARCH_USAGE);
      catalog = true;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  const query = words.join(" ").trim();
  if (query.length === 0) throw new UsageError(SEARCH_USAGE);
  return { action: "search", query, ...(connection === undefined ? {} : { connection }), ...(catalog === undefined ? {} : { catalog }) };
}

const CALL_USAGE = "usage: maru connector call <connection> <tool> [--json <object>]";

function parseCall(argv: readonly string[]): ConnectorArgs {
  const words: string[] = [];
  let json: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--json" || token.startsWith("--json=")) {
      if (json !== undefined) throw new UsageError(CALL_USAGE);
      const read = readOption(argv, index, "--json");
      json = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  const [connection, tool, extra] = words;
  if (connection === undefined || tool === undefined || extra !== undefined) throw new UsageError(CALL_USAGE);
  return { action: "call", connection, tool, arguments: parseJsonObject(json ?? "{}") };
}

function parseJsonObject(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new UsageError("--json must be a JSON object");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new UsageError("--json must be a JSON object");
  return value as Record<string, unknown>;
}

function parsePropose(argv: readonly string[]): ConnectorArgs {
  let connector: string | undefined;
  let label: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    rejectSecretFlag(token);
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      label = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (connector !== undefined) throw new UsageError("usage: maru connector propose <connector>");
    connector = token;
  }
  if (connector === undefined) throw new UsageError("usage: maru connector propose <connector>");
  return { action: "propose", connector, ...(label === undefined ? {} : { label }) };
}

async function findConnection(socketPath: string, connectorId: string, label: string, env?: NodeJS.ProcessEnv) {
  const listed = await callMethod(socketPath, "connector.list", {}, undefined, env);
  const connector = listed.connectors.find((item) => item.id === connectorId);
  if (connector === undefined) throw new DaemonError("not_found", `no connector ${connectorId}`);
  const connection = connector.connections.find((item) => item.label === label);
  if (connection === undefined) throw new DaemonError("not_found", `no connection ${connectorId}/${label}`);
  return connection;
}

async function readSecretFields(fields: readonly KeyField[], options: RunOptions): Promise<SettingValue[]> {
  const secret = fields.filter((field) => field.secret);
  const plain = fields.filter((field) => !field.secret);
  if (plain.length > 0) return readMixedFields(fields, options);
  const only = secret[0];
  if (secret.length === 0 || only === undefined) return [];
  if (secret.length === 1) {
    return [{ field: only.id, value: bounded(await readOne(options, only.id)) }];
  }
  const text = options.stdinText !== undefined ? options.stdinText : process.stdin.isTTY ? undefined : await readStdin();
  if (text === undefined) {
    const values: SettingValue[] = [];
    for (const field of secret) values.push({ field: field.id, value: bounded(await promptPassphrase(`${field.id}: `)) });
    return values;
  }
  return parseSecretLines(secret, text);
}

async function readMixedFields(fields: readonly KeyField[], options: RunOptions): Promise<SettingValue[]> {
  const text = options.stdinText !== undefined ? options.stdinText : process.stdin.isTTY ? undefined : await readStdin();
  if (text === undefined) {
    const values: SettingValue[] = [];
    for (const field of fields) {
      const value = field.secret ? await promptPassphrase(`${field.id}: `) : await promptVisible(`${field.id}: `);
      values.push({ field: field.id, value: bounded(value) });
    }
    return values;
  }
  return parseSecretLines(fields, text);
}

async function promptVisible(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new UsageError("a field needs a terminal, or field=value lines on stdin");
  const lines = createInterface({ input: stdin, output: process.stdout, terminal: true });
  try {
    return await new Promise((resolve) => {
      lines.question(prompt, (value) => {
        resolve(value);
      });
    });
  } finally {
    lines.close();
  }
}

async function readOne(options: RunOptions, fieldId: string): Promise<string> {
  if (options.stdinText !== undefined) return oneLine(options.stdinText);
  if (process.stdin.isTTY) return promptPassphrase(`${fieldId}: `);
  return oneLine(await readStdin());
}

function parseSecretLines(fields: readonly KeyField[], text: string): SettingValue[] {
  const known = new Map(fields.map((field) => [field.id, field]));
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new UsageError("expected field=value");
    const id = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (!known.has(id)) throw new UsageError(`unknown field ${id}`);
    if (values.has(id)) throw new UsageError(`duplicate field ${id}`);
    values.set(id, bounded(value));
  }
  return fields.map((field) => {
    const value = values.get(field.id);
    if (value === undefined) throw new UsageError(`missing field ${field.id}`);
    return { field: field.id, value };
  });
}

function oneLine(text: string): string {
  let line = text;
  if (line.endsWith("\n")) line = line.slice(0, -1);
  if (line.endsWith("\r")) line = line.slice(0, -1);
  if (line.includes("\n") || line.includes("\r")) throw new UsageError("a field value is one line");
  return line;
}

function bounded(value: string): string {
  if (value.length > VALUE_MAX) throw new UsageError("a field value is at most 4096 characters");
  return value;
}

function formatConnectors(connectors: readonly Connector[]): string {
  if (connectors.length === 0) return "no connectors\n";
  return connectors
    .map((connector) => {
      const state = connector.enabled ? "enabled" : "disabled";
      const head = `${connector.id}  ${connector.title}  ${connector.auth}  ${connector.target.transport}  ${state}\n`;
      const lines = connector.connections.map((connection) => {
        const marker = connector.defaultConnection === connection.id ? "  default" : "";
        return `  ${connection.label}  ${connection.state}${marker}\n`;
      });
      return head + lines.join("");
    })
    .join("");
}

function parseField(value: string): KeyField {
  const parts = value.split(":");
  if (parts.length !== 4) throw new UsageError("a field is id:header|env:name:secret|plain");
  const [id, where, name, kind] = parts;
  if (id === undefined || where === undefined || name === undefined || kind === undefined) {
    throw new UsageError("a field is id:header|env:name:secret|plain");
  }
  if (where !== "header" && where !== "env") throw new UsageError("a field place is header or env");
  if (kind !== "secret" && kind !== "plain") throw new UsageError("a field is secret or plain");
  return { id, label: id, where, name, secret: kind === "secret" };
}

function parseToolRule(value: string): ToolRule {
  const parts = value.split(":");
  if (parts.length !== 2) throw new UsageError("a tool rule is name:effect");
  const [name, effect] = parts;
  const known = TOOL_EFFECTS.find((item) => item === effect);
  if (name === undefined || name.length === 0 || known === undefined) throw new UsageError("a tool rule is name:effect");
  return { name, effect: known };
}

function parseSetting(value: string): SettingValue {
  const eq = value.indexOf("=");
  if (eq <= 0) throw new UsageError("a setting is field=value");
  return { field: value.slice(0, eq), value: bounded(value.slice(eq + 1)) };
}

function parseAuth(value: string): ConnectorAuth {
  const known = CONNECTOR_AUTHS.find((item) => item === value);
  if (known === undefined) throw new UsageError(`unknown auth ${value}`);
  return known;
}

function parseBool(value: string, flag: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new UsageError(`${flag} expects true or false`);
}

function rejectSecretFlag(token: string): void {
  if (
    token === "--key" ||
    token.startsWith("--key=") ||
    token === "--token" ||
    token.startsWith("--token=") ||
    token === "--secret" ||
    token.startsWith("--secret=")
  ) {
    throw new UsageError("a secret is read from the terminal, not from an argument");
  }
}

function oneToken(argv: readonly string[], usage: string): string {
  const [token, ...extra] = argv;
  if (token === undefined || token.startsWith("-") || extra.length > 0) throw new UsageError(usage);
  return token;
}

function oneAddress(argv: readonly string[], usage: string): { readonly connector: string; readonly label: string } {
  return requireAddress(oneToken(argv, usage), usage);
}

function requireAddress(value: string, usage: string): { readonly connector: string; readonly label: string } {
  const parts = value.split("/");
  if (parts.length !== 2) throw new UsageError(usage);
  const [connector, label] = parts;
  if (connector === undefined || label === undefined || connector.length === 0 || label.length === 0) {
    throw new UsageError(usage);
  }
  return { connector, label };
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

function readArg(argv: readonly string[], index: number): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError("missing value for --arg");
  const prefix = "--arg=";
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value.length === 0) throw new UsageError("missing value for --arg");
    return { value, index };
  }
  const next = argv[index + 1];
  if (next === undefined) throw new UsageError("missing value for --arg");
  return { value: next, index: index + 1 };
}
