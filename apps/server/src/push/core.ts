import type { Approval, EventData } from "@chaeyn/maru-protocol";
import { plainText } from "../documents/import/plaintext.js";
import type { PushTarget } from "./tokens.js";

export type PushEvent =
  | { readonly kind: "notice"; readonly notice: EventData<"notice"> }
  | { readonly kind: "approval"; readonly approval: Approval; readonly title: string };

export const DESKTOP_ACTIVITY_TTL_MS = 2 * 60 * 1000;

export interface PushContext {
  readonly targets: readonly PushTarget[];
  readonly viewing: readonly { readonly device: string; readonly conversation: string }[];
  readonly desktopActive: boolean;
  readonly badge: number;
}

export interface ApnsPayload {
  readonly aps: {
    readonly alert: { readonly title: string; readonly body: string };
    readonly "thread-id"?: string;
    readonly badge: number;
    readonly sound: "default";
  };
  readonly conversation?: string;
}

export interface PushMessage {
  readonly target: PushTarget;
  readonly payload: ApnsPayload;
}

const BODY_MAX = 100;

const GENERIC = {
  reply: "New message",
  failed: "Reply failed",
  input: "Needs your input",
  approval: "Needs your approval",
} as const;

type Pushed = keyof typeof GENERIC;

interface Alert {
  readonly kind: Pushed;
  readonly title: string;
  readonly preview: string;
  readonly conversation: string | null;
}

function alertOf(event: PushEvent): Alert | null {
  if (event.kind === "approval") {
    const { approval } = event;
    if (approval.state !== "pending") return null;
    return { kind: "approval", title: event.title, preview: approval.summary, conversation: approval.conversation };
  }
  const { notice } = event;
  if (notice.kind !== "reply" && notice.kind !== "failed" && notice.kind !== "input") return null;
  return { kind: notice.kind, title: notice.title, preview: notice.text, conversation: notice.conversation };
}

function bodyOf(alert: Alert, preview: boolean): string {
  const plain = preview ? plainText(alert.preview) : "";
  if (plain.length === 0) return GENERIC[alert.kind];
  const graphemes = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(plain), (part) => part.segment);
  return graphemes.length <= BODY_MAX ? plain : `${graphemes.slice(0, BODY_MAX - 1).join("")}…`;
}

export function pushFor(event: PushEvent, context: PushContext): PushMessage[] {
  if (context.desktopActive) return [];
  const alert = alertOf(event);
  if (alert === null) return [];
  const { conversation } = alert;
  return context.targets
    .filter((target) => !context.viewing.some((seen) => seen.device === target.device && seen.conversation === conversation))
    .map((target) => ({
      target,
      payload: {
        aps: {
          alert: { title: alert.title, body: bodyOf(alert, target.preview) },
          ...(conversation === null ? {} : { "thread-id": conversation }),
          badge: context.badge,
          sound: "default",
        },
        ...(conversation === null ? {} : { conversation }),
      },
    }));
}
