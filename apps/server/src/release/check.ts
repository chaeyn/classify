import {
  compareReleaseVersions,
  parseReleaseVersion,
} from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/index.js";

/** Same period as the desktop updater, so both sides learn of a release together. */
export const RELEASE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

const RELEASE_FEED_BASE = "https://releases.maru.chaeyn.com/desktop/0";

/** The desktop feed the server reads: `beta` when `MARU_CHANNEL` says so, otherwise stable. */
export function releaseFeedUrl(env: NodeJS.ProcessEnv): string {
  return env.MARU_CHANNEL === "beta"
    ? `${RELEASE_FEED_BASE}/beta`
    : `${RELEASE_FEED_BASE}/latest`;
}

type ReleaseCheckDeps = {
  readonly fetch: FetchLike;
  readonly feedUrl: string;
  readonly current: () => string;
  /** Called once for each newer `latest` the feed reports. */
  readonly onNewer: (latest: string) => void;
  readonly setIntervalFn?: typeof setInterval;
  readonly clearIntervalFn?: typeof clearInterval;
};

type ReleaseCheck = {
  /** The newest release the feed reported, or null before a good read. */
  latest(): string | null;
  check(): Promise<string | null>;
  stop(): void;
};

/** Reads `support.json` now and every 30 minutes. A failed read keeps the last answer. */
export function startReleaseCheck(deps: ReleaseCheckDeps): ReleaseCheck {
  const setIntervalFn = deps.setIntervalFn ?? setInterval;
  const clearIntervalFn = deps.clearIntervalFn ?? clearInterval;
  let latest: string | null = null;
  let announced: string | null = null;

  async function check(): Promise<string | null> {
    const read = await readLatest(deps.fetch, deps.feedUrl);
    if (read === null) return latest;
    latest = read;
    const order = compareReleaseVersions(deps.current(), read);
    if (order !== null && order < 0 && announced !== read) {
      announced = read;
      deps.onNewer(read);
    }
    return latest;
  }

  void check();
  const timer = setIntervalFn(() => void check(), RELEASE_CHECK_INTERVAL_MS);
  return {
    latest: () => latest,
    check,
    stop: () => {
      clearIntervalFn(timer);
    },
  };
}

export async function readLatest(
  fetch: FetchLike,
  feedUrl: string,
): Promise<string | null> {
  try {
    const response = await fetch(`${feedUrl.replace(/\/$/, "")}/support.json`, {
      cache: "no-store",
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("latest" in body))
      return null;
    const value = body.latest;
    return typeof value === "string" && parseReleaseVersion(value)
      ? value
      : null;
  } catch {
    return null;
  }
}
