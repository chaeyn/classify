import { randomBytes } from "node:crypto";
import type { DeviceParams, DeviceResult } from "@chaeyn/classify-protocol";
import { socketOfTmuxTarget, VIEWER_PREFIX, type Pty, type SpawnPty } from "@chaeyn/classify-runner";
import { MethodError } from "../protocol/errors.js";
import { killViewer, loadNodePty, localSource, openViewer, type Source } from "../terminal/attach.js";
import type { DeviceRequestContext, DeviceRequestHandlers } from "./requests.js";

interface TerminalRequestDeps {
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly loadPty?: () => Promise<SpawnPty>;
}

interface AttachedTerminal {
  readonly mode: "watch" | "control";
  readonly pty: Pty;
  readonly source: Source;
  readonly viewer: string;
  readonly socket: string | null;
}

export function terminalRequestHandlers(deps: TerminalRequestDeps): DeviceRequestHandlers {
  const loadPty = deps.loadPty ?? loadNodePty;
  const source = localSource(deps.runEnv);
  const attached = new Map<string, AttachedTerminal>();

  const attach = async (
    params: DeviceParams<"terminal.attach">,
    context: DeviceRequestContext<"terminal.attach">,
  ): Promise<DeviceResult<"terminal.attach">> => {
    if (attached.has(params.terminal)) throw new MethodError("conflict", "that terminal is already attached");
    const spawnPty = await loadPty();
    const viewer = `${VIEWER_PREFIX}${randomBytes(8).toString("hex")}`;
    const size = { cols: params.cols, rows: params.rows };
    const socket = socketOfTmuxTarget(params.tmux);
    const pty = await openViewer(
      source,
      { tmuxTarget: params.tmux, mode: params.mode },
      viewer,
      spawnPty,
      deps.runEnv,
      () => size,
    );
    attached.set(params.terminal, { mode: params.mode, pty, source, viewer, socket });
    return await new Promise<DeviceResult<"terminal.attach">>((resolve) => {
      let finished = false;
      const finish = (exitCode: number | null): void => {
        if (finished) return;
        finished = true;
        attached.delete(params.terminal);
        void killViewer(source, viewer, socket);
        resolve({ exitCode });
      };
      pty.onData((chunk) => {
        context.part({ data: Buffer.from(chunk, "utf8").toString("base64") });
      });
      pty.onExit((event) => {
        finish(event.exitCode);
      });
      context.signal.addEventListener(
        "abort",
        () => {
          pty.kill();
          finish(null);
        },
        { once: true },
      );
      if (context.signal.aborted) {
        pty.kill();
        finish(null);
      }
    });
  };

  const write = (params: DeviceParams<"terminal.write">): Record<string, never> => {
    const entry = attached.get(params.terminal);
    if (entry === undefined) throw new MethodError("not_found", "no terminal is attached under that id");
    if (entry.mode === "watch") throw new MethodError("forbidden", "the terminal is attached in watch mode");
    entry.pty.write(Buffer.from(params.data, "base64").toString("utf8"));
    return {};
  };

  const resize = (params: DeviceParams<"terminal.resize">): Record<string, never> => {
    const entry = attached.get(params.terminal);
    if (entry === undefined) throw new MethodError("not_found", "no terminal is attached under that id");
    entry.pty.resize(params.cols, params.rows);
    return {};
  };

  return {
    "terminal.attach": attach,
    "terminal.write": write,
    "terminal.resize": resize,
  };
}
