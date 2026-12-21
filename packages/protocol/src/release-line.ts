export const RELEASE_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(beta|nightly|dev)\.(0|[1-9]\d*))?$/;

export const MIN_DESKTOP_VERSION = "0.1.0-beta.1";

export const MIN_SERVER_VERSION = "0.1.0-beta.0";

export type ReleaseChannel = "beta" | "dev" | "nightly";

export type ReleaseVersion = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly channel: ReleaseChannel | null;
  readonly prerelease: number;
};

const CHANNEL_RANK: Record<ReleaseChannel, number> = { beta: 0, dev: 1, nightly: 2 };

export function parseReleaseVersion(value: string): ReleaseVersion | null {
  const match = RELEASE_VERSION_PATTERN.exec(value);
  if (!match) return null;
  const major = match[1];
  const minor = match[2];
  const patch = match[3];
  if (major === undefined || minor === undefined || patch === undefined) return null;
  const channel = channelOf(match[4]);
  const prereleaseText = match[5];
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    channel,
    prerelease: channel === null || prereleaseText === undefined ? 0 : Number(prereleaseText),
  };
}

function channelOf(value: string | undefined): ReleaseChannel | null {
  if (value === "beta" || value === "dev" || value === "nightly") return value;
  return null;
}

export function compareReleaseVersions(left: string, right: string): -1 | 0 | 1 | null {
  const a = parseReleaseVersion(left);
  const b = parseReleaseVersion(right);
  if (!a || !b) return null;
  return compareParsed(a, b);
}

function compareParsed(left: ReleaseVersion, right: ReleaseVersion): -1 | 0 | 1 {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  if (left.channel === null && right.channel === null) return 0;
  if (left.channel === null) return 1;
  if (right.channel === null) return -1;
  if (left.channel !== right.channel) {
    return CHANNEL_RANK[left.channel] < CHANNEL_RANK[right.channel] ? -1 : 1;
  }
  if (left.prerelease === right.prerelease) return 0;
  return left.prerelease < right.prerelease ? -1 : 1;
}

const DATE_VERSION_PATTERN = /^(\d{8}\.(?:0|[1-9]\d*))\.0(-[a-z]+\.\d+)?$/;

export function displayVersion(version: string): string {
  const match = DATE_VERSION_PATTERN.exec(version);
  return match ? `${match[1] ?? ""}${match[2] ?? ""}` : version;
}

export function desktopUpdateText(minDesktop: string, desktop: string): string {
  return `Update Classify to ${displayVersion(minDesktop)} or newer. This app is ${displayVersion(desktop)}.`;
}

export function serverUpdateText(minServer: string, server: string): string {
  return `Update Classify Server to ${displayVersion(minServer)} or newer. This server is ${displayVersion(server)}.`;
}

export function missingServerText(minServer: string): string {
  return `Update Classify Server to ${displayVersion(minServer)} or newer. This server did not report a release version.`;
}

export type PeerCheck = {
  readonly desktop: string;
  readonly minServer: string;
  readonly server: string;
  readonly minDesktop: string;
};

export type PeerVerdict = { readonly kind: "ok" } | { readonly kind: "update"; readonly text: string };

export function checkPeers(input: PeerCheck): PeerVerdict {
  const desktop = parseReleaseVersion(input.desktop);
  const server = parseReleaseVersion(input.server);
  const minDesktop = parseReleaseVersion(input.minDesktop);
  const minServer = parseReleaseVersion(input.minServer);
  if (desktop && minDesktop && compareParsed(desktop, minDesktop) < 0) {
    return { kind: "update", text: desktopUpdateText(input.minDesktop, input.desktop) };
  }
  if (!server || !minServer || compareParsed(server, minServer) < 0) {
    return { kind: "update", text: serverUpdateText(input.minServer, input.server) };
  }
  if (!desktop || !minDesktop) {
    return { kind: "update", text: desktopUpdateText(input.minDesktop, input.desktop) };
  }
  return { kind: "ok" };
}
