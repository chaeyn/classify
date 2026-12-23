import { APPROVAL_MINUTES_DEFAULT, APPROVAL_MINUTES_MAX } from "@chaeyn/classify-protocol";

export const TURN_TOKEN_ENV = "MARU_TURN_TOKEN";

export const TURN_TOKEN_HEADER = "x-maru-turn-token";

export const APPROVAL_TTL_MS = APPROVAL_MINUTES_DEFAULT * 60 * 1000;

const APPROVAL_CLIENT_GRACE_MS = 15_000;

export const APPROVAL_WAIT_MS = APPROVAL_MINUTES_MAX * 60 * 1000 + APPROVAL_CLIENT_GRACE_MS;

export const APPROVAL_EXPIRED =
  "The approval expired before the person answered, so nothing ran. Tell them what was waiting, and ask again once they reply.";
