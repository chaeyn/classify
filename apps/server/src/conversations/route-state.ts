import {
  handoffChoice,
  handoffDefault,
  handoffSeconds,
  parse,
  ROUTE_PART_STATES,
  type HandoffChoice,
  type HandoffDefault,
  type HandoffRoute,
  type RoutePart,
  type RoutePartState,
} from "@chaeyn/classify-protocol";

export const SELF = "self";

export interface StoredPart {
  readonly target: string;
  readonly name: string;
  readonly text: string;
  readonly topic: string;
  readonly reason: string;
  readonly state: RoutePartState;
  readonly conversation?: string;
  readonly replied?: boolean;
}

export interface StoredRoute {
  readonly mode: HandoffDefault;
  readonly card: string;
  readonly hidden: boolean;
  readonly parts: readonly StoredPart[];
  readonly recommendation: HandoffChoice;
  readonly seconds: number | null;
  readonly expiresAt: string | null;
}

export function storedRoute(value: unknown): StoredRoute | null {
  const record = asRecord(value);
  if (record === null) return null;
  const mode = parse(handoffDefault, record["mode"]);
  const card = record["card"];
  const parts = Array.isArray(record["parts"]) ? record["parts"].map(storedPart) : [];
  if (!mode.ok || typeof card !== "string" || parts.length === 0 || parts.some((part) => part === null)) return null;
  const valid = parts.filter((part): part is StoredPart => part !== null);
  const recommendation = parse(handoffChoice, record["recommendation"]);
  const seconds = parse(handoffSeconds, record["seconds"]);
  const expiresAt = record["expiresAt"];
  return {
    mode: mode.value,
    card,
    hidden: isHidden(valid),
    parts: valid,
    recommendation: recommendation.ok ? recommendation.value : "hand",
    seconds: seconds.ok ? seconds.value : null,
    expiresAt: typeof expiresAt === "string" ? expiresAt : null,
  };
}

export function withParts(route: StoredRoute, parts: readonly StoredPart[]): StoredRoute {
  const open = parts.some((part) => part.target !== SELF && part.state === "offered");
  return { ...route, hidden: isHidden(parts), parts, expiresAt: open ? route.expiresAt : null };
}

export function withExpiry(route: StoredRoute, expiresAt: string | null): StoredRoute {
  const open = route.parts.some((part) => part.target !== SELF && part.state === "offered");
  return { ...route, expiresAt: open && route.seconds !== null ? expiresAt : null };
}

export function routedText(original: string, route: StoredRoute): string {
  if (!route.hidden) return original;
  return route.parts.map(partText).join("\n");
}

export function publicRoute(messageId: string, route: StoredRoute): HandoffRoute {
  const parts: RoutePart[] = route.parts
    .filter((part) => part.target !== SELF)
    .map((part) => ({
      bot: part.target,
      name: part.name,
      topic: part.topic,
      reason: part.reason,
      state: part.state,
      ...(part.conversation === undefined ? {} : { conversation: part.conversation }),
      ...(part.replied === true ? { replied: true } : {}),
    }));
  return {
    message: messageId,
    mode: route.mode,
    parts,
    recommendation: route.recommendation,
    ...(route.seconds === null ? {} : { seconds: route.seconds }),
    ...(route.expiresAt === null ? {} : { expiresAt: route.expiresAt }),
  };
}

export function cardText(route: StoredRoute): string {
  return route.parts
    .filter((part) => part.target !== SELF)
    .map((part) => {
      const reason = part.reason.length === 0 ? "" : `: ${part.reason}`;
      switch (part.state) {
        case "offered":
          return `This fits ${part.name} better${reason}`;
        case "handed":
          return `Handed to ${part.name}${reason}`;
        case "kept":
          return `Kept here instead of ${part.name}`;
        case "undone":
          return `Withdrawn from ${part.name}`;
        default: {
          const unreachable: never = part.state;
          return unreachable;
        }
      }
    })
    .join("\n");
}

function partText(part: StoredPart): string {
  if (part.target === SELF || part.state === "kept" || part.state === "undone") return part.text;
  if (part.state === "handed") return `Handed ${part.topic} to ${part.name}.`;
  return `(${part.topic}: waiting for the person to choose whether ${part.name} takes it.)`;
}

function isHidden(parts: readonly StoredPart[]): boolean {
  return parts.some((part) => part.target !== SELF && (part.state === "handed" || part.state === "offered"));
}

function storedPart(value: unknown): StoredPart | null {
  const record = asRecord(value);
  if (record === null) return null;
  const { target, name, text, topic, reason, state, conversation, replied } = record;
  if (
    typeof target !== "string" ||
    typeof name !== "string" ||
    typeof text !== "string" ||
    typeof topic !== "string" ||
    typeof reason !== "string" ||
    typeof state !== "string" ||
    !(ROUTE_PART_STATES as readonly string[]).includes(state)
  ) {
    return null;
  }
  return {
    target,
    name,
    text,
    topic,
    reason,
    state: state as RoutePartState,
    ...(typeof conversation === "string" ? { conversation } : {}),
    ...(replied === true ? { replied: true } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
