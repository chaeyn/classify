import { randomBytes } from "node:crypto";

export const TICKET_TTL_MS = 60_000;

export interface TerminalGrant {
  readonly mode: "watch" | "control";
  readonly device: string;
  readonly tmuxTarget: string;
  readonly sshAlias: string | null;
  readonly actor: string;
  readonly joined: boolean;
  readonly typed?: (text: string) => void;
  readonly state?: boolean;
}

export interface TicketStore<T = TerminalGrant> {
  issue(grant: T): { ticket: string; expiresAt: string };
  redeem(ticket: string): T | null;
}

interface TicketEntry<T> {
  readonly grant: T;
  readonly expiresAt: number;
}

export function createTicketStore<T = TerminalGrant>(now: () => Date, ttlMs = TICKET_TTL_MS): TicketStore<T> {
  const entries = new Map<string, TicketEntry<T>>();

  function dropExpired(at: number): void {
    for (const [ticket, entry] of entries) {
      if (entry.expiresAt <= at) entries.delete(ticket);
    }
  }

  return {
    issue(grant) {
      const issuedAt = now().getTime();
      dropExpired(issuedAt);
      const ticket = randomBytes(32).toString("base64url");
      const expiresAt = issuedAt + ttlMs;
      entries.set(ticket, { grant, expiresAt });
      return { ticket, expiresAt: new Date(expiresAt).toISOString() };
    },
    redeem(ticket) {
      const entry = entries.get(ticket);
      if (entry === undefined) return null;
      entries.delete(ticket);
      if (entry.expiresAt <= now().getTime()) return null;
      return entry.grant;
    },
  };
}
