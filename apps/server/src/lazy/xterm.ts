import { createRequire } from "node:module";
import type * as Xterm from "@xterm/headless";

export type TerminalConstructor = new (options?: Xterm.ITerminalOptions & Xterm.ITerminalInitOnlyOptions) => Xterm.Terminal;

let loaded: TerminalConstructor | undefined;
let pending: Promise<TerminalConstructor> | undefined;

export async function loadXterm(): Promise<TerminalConstructor> {
  if (loaded !== undefined) return loaded;
  pending ??= import("@xterm/headless").then((module) => {
    const shape = module as unknown as { readonly Terminal?: TerminalConstructor; readonly default?: { readonly Terminal?: TerminalConstructor } };
    const ctor = shape.default?.Terminal ?? shape.Terminal;
    if (ctor === undefined) throw new Error("@xterm/headless has no Terminal");
    loaded = ctor;
    return ctor;
  });
  return pending;
}

export function xterm(): TerminalConstructor {
  if (loaded === undefined) {
    const required = createRequire(import.meta.url)("@xterm/headless") as { readonly Terminal: TerminalConstructor };
    loaded = required.Terminal;
  }
  return loaded;
}
