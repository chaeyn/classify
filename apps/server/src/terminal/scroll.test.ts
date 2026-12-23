import { describe, expect, it } from "vitest";
import type { Tmux } from "@chaeyn/classify-runner";
import { scrollViewer, type Source } from "./attach.js";

function sourceWith(): { readonly source: Source; readonly calls: string[][] } {
  const calls: string[][] = [];
  const tmux = ((args: readonly string[]) => {
    calls.push([...args]);
    return Promise.resolve({ ok: true, stdout: "", stderr: "" });
  }) as unknown as Tmux;
  return { source: { tmux, ptyCommand: (args) => ["tmux", [...args]] }, calls };
}

describe("scrollViewer", () => {
  it("scrolls back through the viewer's history in copy mode, which ends at the bottom", async () => {
    const { source, calls } = sourceWith();
    await scrollViewer(source, "maru-view-1", -3);
    await scrollViewer(source, "maru-view-1", 2);
    expect(calls).toEqual([
      ["copy-mode", "-e", "-t", "=maru-view-1:"],
      ["send-keys", "-t", "=maru-view-1:", "-X", "-N", "3", "scroll-up"],
      ["send-keys", "-t", "=maru-view-1:", "-X", "-N", "2", "scroll-down"],
    ]);
  });

  it("never sends arrow keys to the program", async () => {
    const { source, calls } = sourceWith();
    await scrollViewer(source, "maru-view-1", -4);
    await scrollViewer(source, "maru-view-1", 4);
    expect(calls.some((args) => args.includes("Up") || args.includes("Down"))).toBe(false);
  });
});
