import { describe, expect, it } from "vitest";
import { planMacTool, type MacPlan } from "./mac-plan.js";

describe("mac tool plans", () => {
  it("snapshots Finder through a cua-driver app lookup", () => {
    const plan = planMacTool("snapshot", { app: "Finder" }, "cua-driver");
    expect(plan).toEqual({ kind: "cua-app", app: "Finder", includeScreenshot: false });
  });

  it("puts Hangul in the cua-driver payload and not in the tool name", () => {
    const plan = planMacTool("act", { action: "type", ref: "e3", text: "한글" }, "cua-driver");
    expect(plan.kind).toBe("cua");
    if (plan.kind !== "cua") return;
    expect(plan.call.tool).toBe("type_text");
    expect(plan.call.tool).not.toContain("한글");
    expect(plan.call.input["text"]).toBe("한글");
    expect(plan.call.input["session"]).toBe("classify");
    expect(plan.call.input["element_token"]).toBe("e3");
  });

  it("uses the desktop target for pointer actions and a background ref click", () => {
    const click = planMacTool("click", { x: 10, y: 20 }, "cua-driver");
    const drag = planMacTool("drag", { x: 1, y: 2, x2: 3, y2: 4 }, "cua-driver");
    const scroll = planMacTool("scroll", { x: 8, y: 9, dy: -3 }, "cua-driver");
    const ref = planMacTool("act", { action: "click", ref: "@snap:e1" }, "cua-driver");
    expect(call(click)?.tool).toBe("click");
    expect(call(click)?.input).toMatchObject({
      x: 10,
      y: 20,
      delivery_mode: "foreground",
      target: { kind: "desktop", display_id: "primary" },
    });
    expect(call(drag)?.input).toMatchObject({ from_x: 1, from_y: 2, to_x: 3, to_y: 4 });
    expect(call(scroll)?.input).toMatchObject({ direction: "up", amount: 3 });
    expect(call(ref)?.tool).toBe("click");
    expect(call(ref)?.input["element_token"]).toBe("snap:e1");
    expect(call(ref)?.input["delivery_mode"]).toBe("background");
  });

  it("sends a browser url to Aside when that backend is selected", () => {
    const plan = planMacTool("snapshot", { url: "https://example.com" }, "aside");
    expect(plan.kind).toBe("aside");
    if (plan.kind !== "aside") return;
    expect(plan.fields["url"]).toBe("https://example.com/");
  });

  it("sends Finder to Aside when that backend is selected", () => {
    const plan = planMacTool("snapshot", { app: "Finder" }, "aside");
    expect(plan.kind).toBe("aside");
    if (plan.kind !== "aside") return;
    expect(plan.fields["app"]).toBe("Finder");
  });

  it("refuses host shell and file copy", () => {
    expect(planMacTool("shell", { command: "ls" }, "cua-driver").kind).toBe("refuse");
    expect(planMacTool("file_put", {}, "cua-driver").kind).toBe("refuse");
    expect(planMacTool("file_get", {}, "aside").kind).toBe("refuse");
    const shell = planMacTool("shell", { command: "ls" }, "cua-driver");
    if (shell.kind === "refuse") expect(shell.text).toContain("not on this Mac");
  });

  it("refuses a non-http browser url on both backends", () => {
    expect(planMacTool("snapshot", { url: "javascript:alert(1)" }, "aside").kind).toBe("refuse");
    expect(planMacTool("snapshot", { url: "javascript:alert(1)" }, "cua-driver").kind).toBe("refuse");
  });
});

function call(plan: MacPlan): { readonly tool: string; readonly input: Record<string, unknown> } | null {
  return plan.kind === "cua" ? plan.call : null;
}
