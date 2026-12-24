import { describe, expect, it } from "vitest";
import { afterApps, afterWindows } from "./mac-resolve.js";

describe("cua-driver app lookup", () => {
  it("matches an app name and then its window", () => {
    const apps = afterApps(JSON.stringify({ apps: [{ name: "Finder", pid: 42 }] }), 0, "finder");
    expect(apps).toEqual({ kind: "call", pid: 42, input: { session: "classify", pid: 42 } });
    const windows = afterWindows(JSON.stringify({ windows: [{ window_id: 7, pid: 42 }] }), 0, "Finder", 42, false);
    expect(windows.kind).toBe("done");
    if (windows.kind !== "done") return;
    expect(windows.call).toEqual({
      tool: "get_window_state",
      input: { session: "classify", pid: 42, window_id: 7, include_screenshot: false },
    });
  });

  it("names a missing app and a missing window", () => {
    expect(afterApps(JSON.stringify({ apps: [] }), 0, "Finder")).toEqual({
      kind: "fail",
      text: "No running app matches Finder.",
    });
    expect(afterWindows(JSON.stringify({ windows: [] }), 0, "Finder", 42, false)).toEqual({
      kind: "fail",
      text: "Finder has no window.",
    });
  });
});
