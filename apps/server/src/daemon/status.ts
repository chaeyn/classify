export type JoinState = "connecting" | "connected" | "offline" | "revoked" | "unauthorized" | "version-mismatch" | "moved";

export const JOIN_STATES: readonly JoinState[] = ["connecting", "connected", "offline", "revoked", "unauthorized", "version-mismatch", "moved"];

interface JoinStatus {
  readonly primary: string;
  readonly device: string;
  readonly state: JoinState;
  readonly lastSeq: number | null;
  readonly movedTo?: string;
}

export interface DaemonStatus {
  readonly pid: number;
  readonly dataDir: string;
  readonly host: string;
  readonly port: number;
  readonly socketPath: string;
  readonly protocol: number;
  readonly schemaVersion: number;
  readonly startedAt: string;
  readonly join?: JoinStatus;
}
