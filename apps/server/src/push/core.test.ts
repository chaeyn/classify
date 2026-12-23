import { describe, expect, it } from "vitest";
import type { Approval, EventData } from "@chaeyn/classify-protocol";
import { pushFor, type PushContext } from "./core.js";
import type { PushTarget } from "./tokens.js";

const phone: PushTarget = { device: "dev-phone", token: "a1".repeat(32), environment: "sandbox", topic: "com.example.app", preview: true };
const quiet: PushTarget = { ...phone, device: "dev-quiet", preview: false };
const context: PushContext = { targets: [phone, quiet], viewing: [], desktopActive: false, badge: 3 };

function notice(kind: EventData<"notice">["kind"], text: string): EventData<"notice"> {
  return { kind, bot: "bot-1", conversation: "conv-1", seq: 4, title: "Scout", text };
}

const approval: Approval = {
  kind: "ask",
  id: "appr-1",
  bot: "bot-1",
  conversation: null,
  tool: "mail",
  summary: "Send the weekly report",
  detail: "To: team@example.com",
  createdAt: "2026-12-13T09:00:00.000Z",
  expiresAt: "2026-12-13T09:10:00.000Z",
  state: "pending",
  decidedBy: null,
  decidedAt: null,
};

describe("pushFor", () => {
  it.each([
    ["reply", "New message"],
    ["failed", "Reply failed"],
    ["input", "Needs your input"],
  ] as const)("sends a %s notice with the preview or the generic body", (kind, generic) => {
    const bodies = pushFor({ kind: "notice", notice: notice(kind, "The `build` passed") }, context).map((push) => push.payload.aps.alert.body);
    expect(bodies).toEqual(["The build passed", generic]);
  });

  it("sends nothing for a Worker status notice", () => {
    expect(pushFor({ kind: "notice", notice: notice("worker", "Worker wrk-1 done. Build") }, context)).toEqual([]);
  });

  it("sends nothing for a backup notice or an approval that is no longer waiting", () => {
    expect(pushFor({ kind: "notice", notice: notice("backup", "Backed up") }, context)).toEqual([]);
    expect(pushFor({ kind: "approval", approval: { ...approval, state: "allowed" }, title: "Scout" }, context)).toEqual([]);
  });

  it("uses the generic body for a reply with no text", () => {
    expect(pushFor({ kind: "notice", notice: notice("reply", "") }, { ...context, targets: [phone] })[0]?.payload.aps.alert.body).toBe(
      "New message",
    );
  });

  it("leaves out the thread and the conversation for an approval outside a conversation", () => {
    expect(pushFor({ kind: "approval", approval, title: "Scout" }, context).map((push) => push.payload)).toEqual([
      { aps: { alert: { title: "Scout", body: "Send the weekly report" }, badge: 3, sound: "default" } },
      { aps: { alert: { title: "Scout", body: "Needs your approval" }, badge: 3, sound: "default" } },
    ]);
  });

  it("cuts a long preview at 100 characters without splitting an emoji", () => {
    const text = "🙂".repeat(150);
    const [push] = pushFor({ kind: "notice", notice: notice("reply", text) }, { ...context, targets: [phone] });
    expect(push?.payload.aps.alert.body).toBe(`${"🙂".repeat(99)}…`);
  });

  it("sends nothing to the phone while a desktop is active", () => {
    expect(pushFor({ kind: "notice", notice: notice("reply", "Hi") }, { ...context, desktopActive: true })).toEqual([]);
    expect(
      pushFor({ kind: "approval", approval, title: "Scout" }, { ...context, desktopActive: true }),
    ).toEqual([]);
  });

  it("skips only the device that shows the conversation", () => {
    const shown = pushFor({ kind: "notice", notice: notice("reply", "Hi") }, { ...context, viewing: [{ device: "dev-phone", conversation: "conv-1" }] });
    expect(shown.map((push) => push.target.device)).toEqual(["dev-quiet"]);
  });
});
