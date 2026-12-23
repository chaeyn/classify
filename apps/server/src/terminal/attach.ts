import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Duplex } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { isPlainObject, parseJson } from "@chaeyn/classify-protocol";
import {
  createSshExec,
  createTmux,
  ptyEnv,
  socketOfTmuxTarget,
  sshPtyCommand,
  sshTmux,
  TMUX_UTF8,
  VIEWER_PREFIX,
  type Pty,
  type SpawnPty,
  type Tmux,
} from "@chaeyn/classify-runner";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { openRemotePty, type SessionPty } from "./remote.js";
import { createTerminalStateSession, type TerminalStateSession } from "./state.js";
import { loadXterm } from "../lazy/xterm.js";
import type { TerminalGrant, TicketStore } from "./tickets.js";

export type { SpawnPty };

const TERMINAL_PREFIX = "/terminal/";

const PLACEHOLDER_WINDOW = "maru-placeholder";

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const MIN_SIZE = 2;
const MAX_SIZE = 500;

const MAX_FRAME_BYTES = 1_000_000;

const MAX_SCROLL_LINES = 500;

const SOCKET_OPEN = 1;

const CLOSE_NORMAL = 1000;
const CLOSE_GOING_AWAY = 1001;
const CLOSE_FAILED = 1011;

const CLOSE_HANDSHAKE_MS = 1_000;

interface TerminalServices {
  readonly tickets: TicketStore;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly db: DatabaseSync;
  readonly quiet?: { stream(open: boolean): void };
}

export interface TerminalHandler {
  handle(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  close(): Promise<void>;
}

export interface Source {
  readonly tmux: Tmux;
  readonly ptyCommand: (args: readonly string[]) => [string, string[]];
}

interface ViewerTarget {
  readonly tmuxTarget: string;
  readonly mode: "watch" | "control";
}

interface TermSize {
  readonly cols: number;
  readonly rows: number;
}

export function isTerminalPath(url: string | undefined): boolean {
  return url !== undefined && url.startsWith(TERMINAL_PREFIX);
}

export async function loadNodePty(): Promise<SpawnPty> {
  const module = await import("node-pty");
  return (file, args, options) => {
    const base = {
      name: options.name,
      cols: options.cols,
      rows: options.rows,
      env: options.env,
    };
    return options.cwd === undefined
      ? module.spawn(file, args, base)
      : module.spawn(file, args, { ...base, cwd: options.cwd });
  };
}

export function attachTerminals(
  services: TerminalServices,
  loadPty: () => Promise<SpawnPty>,
): TerminalHandler {
  const terminals = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
  });
  let closing: Promise<void> | undefined;

  const session = (
    socket: WebSocket,
    grant: TerminalGrant,
    spawnPty: SpawnPty | null,
  ): void => {
    services.quiet?.stream(true);
    let streamClosed = false;
    const closeStream = (): void => {
      if (streamClosed) return;
      streamClosed = true;
      services.quiet?.stream(false);
    };
    socket.once("close", closeStream);
    socket.once("error", closeStream);
    const viewer = `${VIEWER_PREFIX}${randomBytes(8).toString("hex")}`;
    const source = grant.joined ? null : sourceOf(grant, services);
    const tmuxSocket = grant.joined ? null : socketOfTmuxTarget(grant.tmuxTarget);
    const decoder = new StringDecoder("utf8");
    let size: TermSize = { cols: DEFAULT_COLS, rows: DEFAULT_ROWS };
    let pty: SessionPty | null = null;
    let exited = false;
    let ended = false;
    let copyMode = false;
    let pendingInput: Promise<void> | null = null;
    let tmuxQueue: Promise<void> = Promise.resolve();
    const enqueueTmux = (task: () => Promise<void>): Promise<void> => {
      const next = tmuxQueue.then(task, task);
      tmuxQueue = next.catch(() => undefined);
      return next;
    };
    const writeControlInput = (text: string): void => {
      if (text === "") return;
      const write = (): void => {
        if (pty !== null && !exited) pty.write(text);
      };
      if (pendingInput === null && !copyMode) {
        write();
        return;
      }
      const cancel = copyMode && source !== null;
      copyMode = false;
      const run = async (): Promise<void> => {
        if (cancel) {
          await enqueueTmux(async () => {
            await source.tmux(tmuxArgs(tmuxSocket, [
              "send-keys",
              "-t",
              `=${viewer}:`,
              "-X",
              "cancel",
            ]));
          }).catch(() => undefined);
        }
        write();
      };
      const chain = (pendingInput ?? Promise.resolve()).then(run, run);
      pendingInput = chain;
      void chain.then(
        () => {
          if (pendingInput === chain) pendingInput = null;
        },
        () => {
          if (pendingInput === chain) pendingInput = null;
        },
      );
    };
    let state: TerminalStateSession | null = null;
    if (grant.state === true) {
      state = createTerminalStateSession({
        socket,
        cols: size.cols,
        rows: size.rows,
        mode: grant.mode,
        writePty: writeControlInput,
        resizePty: (cols, rows) => {
          if (pty !== null && !exited) pty.resize(cols, rows);
        },
        onTyped: (text) => grant.typed?.(text),
      });
      state.start();
    }
    const openSession = (): Promise<SessionPty | null> => {
      if (grant.joined)
        return Promise.resolve(openRemotePty(services.db, grant, size));
      if (source === null || spawnPty === null) return Promise.resolve(null);
      return openViewer(
        source,
        grant,
        viewer,
        spawnPty,
        services.runEnv,
        () => size,
      ).catch(() => null);
    };
    const opened = openSession();
    const end = (): void => {
      if (ended) return;
      ended = true;
      state?.close();
      void opened.then(async (started) => {
        if (started !== null && !exited) started.kill();
        if (source !== null) await killViewer(source, viewer, tmuxSocket);
      });
    };
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        if (state !== null) {
          state.message(bytesOf(data));
          return;
        }
        if (grant.mode === "control" && pty !== null && !exited) {
          const typed = decoder.write(bytesOf(data));
          grant.typed?.(typed);
          writeControlInput(typed);
        }
        return;
      }
      const text = bytesOf(data).toString("utf8");
      const lines = readScroll(text);
      if (lines !== null) {
        if (source !== null && pty !== null && !exited) {
          if (lines < 0) copyMode = true;
          void enqueueTmux(() =>
            scrollViewer(source, viewer, lines, tmuxSocket),
          ).catch(() => undefined);
        }
        return;
      }
      const next = readSize(text);
      if (next === null) return;
      size = next;
      if (state !== null) {
        state.resize(next.cols, next.rows);
        return;
      }
      if (pty !== null && !exited) pty.resize(next.cols, next.rows);
    });
    socket.on("close", end);
    socket.on("error", end);
    void opened.then((started) => {
      if (started === null) {
        end();
        socket.close(CLOSE_FAILED, "attach failed");
        return;
      }
      if (ended) return;
      pty = started;
      if (state !== null) {
        started.onData((chunk) => {
          state.push(chunk);
        });
      } else {
        started.onData((chunk) => {
          if (socket.readyState === SOCKET_OPEN)
            socket.send(Buffer.from(chunk, "utf8"), { binary: true });
        });
      }
      started.onExit((event) => {
        exited = true;
        end();
        socket.close(CLOSE_NORMAL, `exit:${String(event.exitCode)}`);
      });
    });
  };

  const start = async (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    const drop = (): void => {
      socket.destroy();
    };
    socket.on("error", drop);
    const ticket = ticketOf(request.url);
    const grant = ticket === null ? null : services.tickets.redeem(ticket);
    if (grant === null) {
      refuse(socket, "403 Forbidden");
      return;
    }
    let spawnPty: SpawnPty | null = null;
    if (!grant.joined) {
      try {
        spawnPty = await loadPty();
      } catch {
        refuse(socket, "503 Service Unavailable");
        return;
      }
    }
    if (closing !== undefined || socket.destroyed) {
      socket.destroy();
      return;
    }
    socket.off("error", drop);
    if (grant.state === true) await loadXterm();
    terminals.handleUpgrade(request, socket, head, (upgraded) => {
      session(upgraded, grant, spawnPty);
    });
  };

  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    for (const socket of [...terminals.clients])
      socket.close(CLOSE_GOING_AWAY, "going away");
    closing = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        for (const socket of [...terminals.clients]) socket.terminate();
      }, CLOSE_HANDSHAKE_MS);
      terminals.close((error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      });
    });
    return closing;
  };

  return {
    handle(request, socket, head) {
      void start(request, socket, head).catch(() => {
        socket.destroy();
      });
    },
    close,
  };
}

export function localSource(runEnv: NodeJS.ProcessEnv): Source {
  return {
    tmux: createTmux(runEnv),
    ptyCommand: (args) => ["tmux", [TMUX_UTF8, ...args]],
  };
}

function sourceOf(grant: TerminalGrant, services: TerminalServices): Source {
  if (grant.sshAlias === null) return localSource(services.runEnv);
  const target = {
    host: grant.sshAlias,
    socketDir: join(services.dataDir, "ssh"),
  };
  return {
    tmux: sshTmux(createSshExec(target, undefined, services.runEnv)),
    ptyCommand: (args) => sshPtyCommand(target, ["tmux", TMUX_UTF8, ...args]),
  };
}

export async function openViewer(
  source: Source,
  target: ViewerTarget,
  viewer: string,
  spawnPty: SpawnPty,
  env: NodeJS.ProcessEnv,
  size: () => TermSize,
): Promise<Pty> {
  const window = windowOf(target.tmuxTarget);
  if (window === null) throw new Error("the target has no tmux window");
  const socket = socketOfTmuxTarget(target.tmuxTarget);
  const steps = [
    [
      "new-session",
      "-d",
      "-s",
      viewer,
      "-n",
      PLACEHOLDER_WINDOW,
      "sleep",
      "86400",
    ],
    [
      "link-window",
      "-k",
      "-s",
      window,
      "-t",
      `=${viewer}:=${PLACEHOLDER_WINDOW}`,
    ],
    ["set-option", "-t", `=${viewer}:`, "status", "off"],
  ];
  for (const args of steps) {
    const result = await source.tmux(tmuxArgs(socket, args));
    if (!result.ok) throw new Error(`tmux ${args[0] ?? ""} failed`);
  }
  const flags = target.mode === "watch" ? ["-r"] : [];
  const [file, args] = source.ptyCommand(tmuxArgs(socket, [
    "attach-session",
    ...flags,
    "-t",
    `=${viewer}`,
  ]));
  const { cols, rows } = size();
  return spawnPty(file, args, {
    name: "xterm-256color",
    cols,
    rows,
    env: ptyEnv(env),
  });
}

export async function scrollViewer(
  source: Source,
  viewer: string,
  lines: number,
  socket: string | null = null,
): Promise<void> {
  const pane = `=${viewer}:`;
  const count = String(Math.abs(lines));
  const up = lines < 0;
  if (up) await source.tmux(tmuxArgs(socket, ["copy-mode", "-e", "-t", pane]));
  await source.tmux(tmuxArgs(socket, [
    "send-keys",
    "-t",
    pane,
    "-X",
    "-N",
    count,
    up ? "scroll-up" : "scroll-down",
  ]));
}

export async function killViewer(
  source: Source,
  viewer: string,
  socket: string | null = null,
): Promise<void> {
  await source
    .tmux(tmuxArgs(socket, ["kill-session", "-t", `=${viewer}`]))
    .catch(() => undefined);
}

function tmuxArgs(socket: string | null, args: readonly string[]): readonly string[] {
  return socket === null ? args : ["-L", socket, ...args];
}

function windowOf(tmuxTarget: string): string | null {
  const at = tmuxTarget.indexOf(":");
  if (at <= 0 || at === tmuxTarget.length - 1) return null;
  return `=${tmuxTarget.slice(0, at)}:=${tmuxTarget.slice(at + 1)}`;
}

function ticketOf(url: string | undefined): string | null {
  if (url === undefined) return null;
  const path = url.split("?")[0] ?? "";
  if (!path.startsWith(TERMINAL_PREFIX)) return null;
  const ticket = path.slice(TERMINAL_PREFIX.length);
  return ticket === "" ? null : ticket;
}

function readScroll(text: string): number | null {
  const json = parseJson(text);
  if (!json.ok || !isPlainObject(json.value) || json.value.type !== "scroll")
    return null;
  const lines = json.value.lines;
  if (
    typeof lines !== "number" ||
    !Number.isInteger(lines) ||
    lines === 0 ||
    Math.abs(lines) > MAX_SCROLL_LINES
  )
    return null;
  return lines;
}

function readSize(text: string): TermSize | null {
  const json = parseJson(text);
  if (!json.ok || !isPlainObject(json.value)) return null;
  if (json.value.type !== "resize") return null;
  const cols = json.value.cols;
  const rows = json.value.rows;
  if (!isSize(cols) || !isSize(rows)) return null;
  return { cols, rows };
}

function isSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_SIZE &&
    value <= MAX_SIZE
  );
}

function bytesOf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function refuse(socket: Duplex, status: string): void {
  socket.once("finish", () => {
    socket.destroy();
  });
  socket.end(
    `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}
