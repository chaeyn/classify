import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Pty, TermSize } from "@chaeyn/classify-runner";
import { deviceAsks } from "../join/ask.js";
import type { TerminalGrant } from "./tickets.js";

export type SessionPty = Pick<Pty, "onData" | "onExit" | "write" | "resize" | "kill">;

const FAILED_EXIT_CODE = 1;

export function openRemotePty(db: DatabaseSync, grant: TerminalGrant, size: TermSize): SessionPty {
  const terminal = randomUUID();
  const asks = deviceAsks(db);
  const controller = new AbortController();
  const dataListeners = new Set<(data: string) => void>();
  const exitListeners = new Set<(event: { exitCode: number }) => void>();
  const pending: string[] = [];
  let exited = false;
  let exitCode = 0;
  let killed = false;

  const emitExit = (code: number): void => {
    if (exited) return;
    exited = true;
    exitCode = code;
    for (const listener of exitListeners) listener({ exitCode });
  };

  const asking = asks.ask(
    grant.device,
    "terminal.attach",
    { terminal, tmux: grant.tmuxTarget, mode: grant.mode, cols: size.cols, rows: size.rows },
    {
      timeoutMs: null,
      signal: controller.signal,
      onPart: (part) => {
        const text = Buffer.from(part.data, "base64").toString("utf8");
        if (dataListeners.size === 0) {
          pending.push(text);
          return;
        }
        for (const listener of dataListeners) listener(text);
      },
    },
  );

  asking.then(
    (answer) => {
      if (killed) return;
      emitExit(answer.exitCode ?? 0);
    },
    () => {
      if (killed) return;
      emitExit(FAILED_EXIT_CODE);
    },
  );

  return {
    onData(listener) {
      dataListeners.add(listener);
      for (const chunk of pending.splice(0)) listener(chunk);
      return { dispose: () => dataListeners.delete(listener) };
    },
    onExit(listener) {
      exitListeners.add(listener);
      if (exited) listener({ exitCode });
      return { dispose: () => exitListeners.delete(listener) };
    },
    write(text) {
      void asks
        .ask(grant.device, "terminal.write", { terminal, data: Buffer.from(text, "utf8").toString("base64") })
        .catch(() => undefined);
    },
    resize(cols, rows) {
      void asks.ask(grant.device, "terminal.resize", { terminal, cols, rows }).catch(() => undefined);
    },
    kill() {
      killed = true;
      controller.abort();
    },
  };
}
